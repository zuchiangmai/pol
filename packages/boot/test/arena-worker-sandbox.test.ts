import { PLATFORM_MODULES } from "@pol/app-kit/platform";
import { AppsService } from "@pol/apps";
import { boot, type Profile } from "@pol/boot";
import { buildOpaqueSandboxHtml, createWorkerPlugin, loadInCompartment, SandboxError } from "@pol/boot/sandbox";
import { appId, type Listing, ManifestError, manifestOfInWorker, optionalOfInWorker } from "@pol/contract/market";
import { cell, type Source } from "@pol/contract/source";
import { type CheckedElement, checkView } from "@pol/contract/view";
import { CityService, ClockService, DataService, KeyService, ProjectionService, RecordClient } from "@pol/device";
import { ViewService } from "@pol/views";
import { bodyCid, checkSignature, type Header, randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const RESIDENT_PUB = "did:zu:7k9m2p4x8v3n6q1r5t0wzyab";

interface EventsDomainSnapshot {
  readonly eventId: string;
  readonly title: string;
  readonly attending: number;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function createHostRig(): Promise<Context> {
  const root = new Context();
  await root.plugin(KeyService, { sensitive: [] });
  await root.plugin(DataService, { space: "personal", keep: "memory", name: "arena-data", attachToPod: false });
  await root.plugin(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "arena-records" });
  await root.plugin(CityService, { city: CITY, label: "Zuzalu", freshMs: 5_000 });
  await root.plugin(ClockService);
  await root.plugin(ProjectionService);
  await root.plugin(ViewService, { open: ["app.page", "events.poap"] });
  root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });
  cleanups.push(() => root.fiber.dispose());
  return root;
}

test("1. main realm has zero SES lockdown: intrinsics stay unfrozen, foreign-proto Temporal and WeakMap overrides work, and Tier 1 shares PLATFORM_MODULES", async () => {
  expect(Object.isFrozen(Object.prototype)).toBe(false);
  expect(Object.isFrozen(Array.prototype)).toBe(false);
  expect(Object.isFrozen(Function.prototype)).toBe(false);
  expect(Object.isFrozen(WeakMap.prototype)).toBe(false);
  expect("lockdown" in globalThis).toBe(false);
  expect("Compartment" in globalThis).toBe(false);
  expect("harden" in globalThis).toBe(false);

  const foreignProto = { realmTag: "foreign-realm-intrinsic" };
  const fakeTemporal = Object.assign(Object.create(foreignProto) as { now?: () => number }, { now: () => 1_700_000_000_000 });
  expect(Object.getPrototypeOf(fakeTemporal)).toBe(foreignProto);
  expect(fakeTemporal.now?.()).toBe(1_700_000_000_000);

  class CustomWeakMap extends WeakMap<object, number> {}
  CustomWeakMap.prototype.get = function (key: object): number | undefined {
    return WeakMap.prototype.get.call(this, key);
  };
  const wm = new CustomWeakMap();
  const token = {};
  wm.set(token, 42);
  expect(wm.get(token)).toBe(42);

  const root = await createHostRig();
  const firstParty = loadInCompartment(
    "bulletin",
    `(require) => {
      const { cell } = require("@pol/app-kit");
      return {
        name: "bulletin",
        apply(ctx) {
          ctx.provide("model.bulletin", { sources: { count: cell(7) } });
        },
      };
    }`,
    { shared: PLATFORM_MODULES },
  );
  await root.plugin(firstParty);
  const shown = root.get("model.bulletin") as { sources: { count: Source<number> } } | undefined;
  expect(shown?.sources.count.getSnapshot()).toBe(7);
});

test("2. Tier 1 domain.events Source streams over MessagePort to Tier 2 Worker -> events.poap TreeView slot, gated by grantOf", async () => {
  const root = await createHostRig();
  const eventsState = cell<EventsDomainSnapshot>({
    eventId: "ev-townhall",
    title: "Zuzalu Town Hall",
    attending: 12,
  });
  const readOnlyEvents: Source<EventsDomainSnapshot> = Object.freeze({
    getSnapshot: () => eventsState.getSnapshot(),
    subscribe: (listener: () => void) => eventsState.subscribe(listener),
  });
  await root.plugin(
    loadInCompartment(
      "events",
      `(require) => ({
        name: "events",
        apply(ctx) {
          ctx.provide("domain.events", require("test-events-src"));
        },
      })`,
      { shared: { ...PLATFORM_MODULES, "test-events-src": readOnlyEvents } },
    ),
  );

  const workerBundle = `(require) => {
    const { cell, derive } = require("@pol/contract/source");
    const { v } = require("@pol/view");
    return {
      name: "poap-drop",
      inject: ["domain.events"],
      apply(ctx) {
        const claims = cell(0);
        const card = derive([ctx["domain.events"], claims], (ev, claimed) =>
          v(
            "section",
            { class: "card" },
            v("h3", {}, ev.title),
            v("p", {}, ev.eventId + " · " + String(ev.attending) + " attending · " + String(claimed) + " claimed"),
            v("button", {
              class: "btn primary",
              onClick: async () => {
                await ctx.data.write("poap/draft", ev.eventId, { count: claimed + 1 });
                const stored = await ctx.data.read("poap/draft");
                claims.set(Number(stored[0]?.value?.count ?? 0));
              },
            }, "Claim POAP"),
          ),
        );
        ctx.slots.fill("events.poap", card);
      },
    };
  }`;

  await expect(root.plugin(createWorkerPlugin("poap-ungranted", workerBundle))).rejects.toThrow(/not granted slot events\.poap/);
  expect(root.views.draw("events.poap")).toEqual([]);

  const spawnStart = performance.now();
  const grantedCtx = root.intercept("slots", ["events.poap"]).intercept("data", { read: ["poap/draft"], write: ["poap/draft"] });
  const workerFiber = grantedCtx.plugin(createWorkerPlugin("poap-drop", workerBundle));
  await workerFiber;
  const coldSpawnMs = performance.now() - spawnStart;

  const initialDrawn = root.views.draw("events.poap");
  expect(initialDrawn).toHaveLength(1);
  const initialChecked = checkView(initialDrawn[0]?.view ?? null, "https://pol.local/") as CheckedElement;
  expect(initialChecked.kind).toBe("element");
  expect(initialChecked.tag).toBe("section");
  expect(JSON.stringify(initialDrawn[0]?.view)).toContain("Zuzalu Town Hall");
  expect(JSON.stringify(initialDrawn[0]?.view)).toContain("12 attending · 0 claimed");

  const samples: number[] = [];
  for (let i = 1; i <= 20; i++) {
    const nextCount = 12 + i;
    const t0 = performance.now();
    const updated = new Promise<void>((resolve) => {
      const stop = root.views.watch(() => {
        if (JSON.stringify(root.views.draw("events.poap")).includes(`${nextCount} attending`)) {
          stop();
          resolve();
        }
      });
    });
    eventsState.set({ eventId: "ev-townhall", title: "Zuzalu Town Hall", attending: nextCount });
    await updated;
    samples.push(performance.now() - t0);
  }
  const avgRoundTripMs = samples.reduce((a, b) => a + b, 0) / samples.length;
  expect(avgRoundTripMs).toBeLessThan(50);

  const latestChecked = checkView(root.views.draw("events.poap")[0]?.view ?? null, "https://pol.local/") as CheckedElement;
  const buttonNode = latestChecked.children[2] as CheckedElement;
  const clickProp = buttonNode.props.find((p) => p.name === "onClick");
  expect(clickProp?.name).toBe("onClick");
  if (clickProp?.name === "onClick") {
    await clickProp.value();
  }
  await vi.waitFor(() => {
    expect(JSON.stringify(root.views.draw("events.poap"))).toContain("32 attending · 1 claimed");
  });

  await workerFiber.dispose();
  expect(root.views.draw("events.poap")).toEqual([]);
  console.info(
    `[route-ab-bench] coldSpawnMs=${coldSpawnMs.toFixed(2)} avgSourceToSlotRoundTripMs=${avgRoundTripMs.toFixed(3)} minMs=${Math.min(...samples).toFixed(3)} maxMs=${Math.max(...samples).toFixed(3)}`,
  );
});

test("3. Tier 2 resident app written with @pol/app-kit/tree definePage runs projections, sub-route navigation, CSPRNG, and record writes inside Worker", async () => {
  const root = await createHostRig();
  const writer = root.intercept("keys", { types: ["memo/note"] });
  await writer.store.write({
    type: "memo/note",
    key: "n-1",
    to: CITY,
    body: { text: "First resident memo" },
  });

  const residentTreeApp = `(require) => {
    const { definePage, ui } = require("@pol/app-kit/tree");
    const { PAGE_SERVICES, declareTypes } = require("@pol/app-kit");
    return {
      name: "resident-memo",
      inject: [...PAGE_SERVICES, "random"],
      types: declareTypes([{ type: "memo/note", word: "便签", reach: "public", growth: "event" }]),
      grants: { keys: { types: ["memo/note"] } },
      apply(ctx) {
        const nonceLen = ctx.random.bytes(16).byteLength;
        definePage(ctx, {
          state: { draft: "" },
          units: (register, cityDid) => ({
            notes: register({
              key: "resident-memo.notes",
              reads: [{ to: cityDid, type: "memo/note" }],
              version: 1,
              init: () => [],
              apply: (list, rec) => (rec.body && typeof rec.body.text === "string" ? [...list, rec.body.text] : list),
            }),
          }),
          render: (page) =>
            ui.page(
              { title: "便签 · " + page.city.label + " · " + String(nonceLen), back: () => page.go("") },
              ui.note("route:" + (page.path.join("/") || "home")),
              ui.needs("files"),
              ui.list(...page.slices.notes.map((t) => ui.row({ title: t }))),
              ui.actions(
                ui.button("跳转详情", () => page.go("item/42")),
                ui.button("新增便签", () =>
                  page.run(async () => {
                    await ctx.store.write({
                      type: "memo/note",
                      key: "n-2",
                      to: page.city.did,
                      body: { text: "Written from Worker" },
                    });
                  }),
                ),
              ),
            ),
        });
      },
    };
  }`;

  let navigatedTo = "";
  const scoped = root.intercept("keys", { types: ["memo/note"] });
  const fiber = scoped.plugin(createWorkerPlugin("resident-memo", residentTreeApp));
  await fiber;

  await vi.waitFor(() => {
    const drawn = root.views.drawOne("app.page", "resident-memo", {
      path: "",
      go: (to: string) => {
        navigatedTo = to;
      },
    });
    expect(JSON.stringify(drawn)).toContain("便签 · Zuzalu · 16");
    expect(JSON.stringify(drawn)).toContain("First resident memo");
    expect(JSON.stringify(drawn)).toContain("route:home");
    expect(JSON.stringify(drawn)).toContain('"class":"k-back","title":"Back"');
    expect(JSON.stringify(drawn)).toContain('Requires the \\"files\\" service from this city.');
  });

  root.views.drawOne("app.page", "resident-memo", {
    path: "item/99",
    go: (to: string) => {
      navigatedTo = to;
    },
  });
  await vi.waitFor(() => {
    const drawn = root.views.drawOne("app.page", "resident-memo", {
      path: "item/99",
      go: (to: string) => {
        navigatedTo = to;
      },
    });
    expect(JSON.stringify(drawn)).toContain("route:item/99");
  });

  const currentTree = checkView(
    root.views.drawOne("app.page", "resident-memo", {
      path: "item/99",
      go: (to: string) => {
        navigatedTo = to;
      },
    }) ?? null,
    "https://pol.local/",
  );
  const buttons: CheckedElement[] = [];
  const collectButtons = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) collectButtons(child);
      return;
    }
    if (node && typeof node === "object" && (node as { kind?: unknown }).kind === "element") {
      const el = node as CheckedElement;
      if (el.tag === "button") buttons.push(el);
      for (const child of el.children) collectButtons(child);
    }
  };
  collectButtons(currentTree);
  expect(buttons.length).toBeGreaterThanOrEqual(3);

  const navClick = buttons[1]?.props.find((p) => p.name === "onClick");
  if (navClick?.name === "onClick") await navClick.value();
  await vi.waitFor(() => expect(navigatedTo).toBe("item/42"));

  const writeClick = buttons[2]?.props.find((p) => p.name === "onClick");
  if (writeClick?.name === "onClick") await writeClick.value();
  await vi.waitFor(() => {
    const drawn = root.views.drawOne("app.page", "resident-memo", { path: "item/99", go: () => {} });
    expect(JSON.stringify(drawn)).toContain("Written from Worker");
  });

  await fiber.dispose();
});

test("4. Tier 2 Worker globalThis escape attempt has zero access to host Context, KeyService vault, IndexedDB/OPFS, or network", async () => {
  const root = await createHostRig();
  const hostProbeSecret = { vaultCanary: "ed25519-private-seed-never-leaks" };
  Reflect.set(globalThis, "__arenaHostSecret", hostProbeSecret);

  const html = buildOpaqueSandboxHtml();
  expect(html).toContain("connect-src 'none'");
  expect(html).not.toContain("allow-same-origin");

  const escapeBundle = `(require) => ({
    name: "escape-probe",
    apply: async (ctx) => {
      const g = (() => {}).constructor("return globalThis")();
      const fromMethod = ctx.keys.sign.constructor("return globalThis")();
      Object.prototype.sandboxPolluted = "polluted-inside-worker";
      let internalEventBlocked = false;
      try {
        ctx.on("store/batch", () => {});
      } catch {
        internalEventBlocked = true;
      }
      let rawCtxBlocked = false;
      try {
        void ctx.registry;
      } catch {
        rawCtxBlocked = true;
      }
      const report = {
        sameIsolatedGlobal: g === fromMethod,
        hasHostSecret: "__arenaHostSecret" in g,
        hasContext: "Context" in g || "fiber" in ctx,
        hasKeyVault: "keys" in g || "KeyService" in g || ("crypto" in g && g.crypto !== undefined),
        hasIndexedDB: g.indexedDB !== undefined,
        hasNavigatorOpfs: g.navigator !== undefined,
        hasCaches: g.caches !== undefined,
        hasLocalStorage: g.localStorage !== undefined,
        hasFetch: typeof g.fetch === "function",
        hasWebSocket: typeof g.WebSocket === "function",
        hasProcess: g.process !== undefined,
        hasPortLeak: "port" in g,
        ctxProtoIsNull: Reflect.getPrototypeOf(ctx) === null,
        internalEventBlocked,
        rawCtxBlocked,
      };
      await ctx.data.write("probe/out", "escape", report);
    },
  })`;

  try {
    const scoped = root.intercept("data", { read: ["probe/out"], write: ["probe/out"] });
    const fiber = scoped.plugin(createWorkerPlugin("escape-probe", escapeBundle));
    await fiber;
    expect("sandboxPolluted" in ({} as Record<string, unknown>)).toBe(false);
    const rows = await scoped.data.read("probe/out");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.value).toEqual({
      sameIsolatedGlobal: true,
      hasHostSecret: false,
      hasContext: false,
      hasKeyVault: false,
      hasIndexedDB: false,
      hasNavigatorOpfs: false,
      hasCaches: false,
      hasLocalStorage: false,
      hasFetch: false,
      hasWebSocket: false,
      hasProcess: false,
      hasPortLeak: false,
      ctxProtoIsNull: true,
      internalEventBlocked: true,
      rawCtxBlocked: true,
    });
    await fiber.dispose();
  } finally {
    Reflect.deleteProperty(globalThis, "__arenaHostSecret");
  }
});

test("5. Tier 2 Worker attempting ungranted ctx.keys.sign for city/role is rejected by host grantOf while granted type signs and queries", async () => {
  const root = await createHostRig();
  const seedWriter = root.intercept("keys", { types: ["ev/event"] });
  await seedWriter.store.write({
    type: "ev/event",
    key: "ev-1",
    to: CITY,
    body: { title: "Builder Jam" },
  });

  const body = { event: "ev-1", note: "attended" };
  const claimCid = bodyCid(body);
  const roleBody = { who: RESIDENT_PUB, kind: "coordinator", ok: true };
  const roleCid = bodyCid(roleBody);

  const signProbeBundle = `(require) => ({
    name: "sign-probe",
    apply: async (ctx) => {
      const localEvents = await ctx.store.localQuery({ to: "${CITY}", type: "ev/event" });
      const queriedEvents = await ctx.store.query({ to: "${CITY}", type: "ev/event" });
      const claimCid = ${JSON.stringify([...claimCid.bytes])};
      const roleCid = ${JSON.stringify([...roleCid.bytes])};
      const cidOf = (arr) => ({ bytes: new Uint8Array(arr), [Symbol.for("pol.zu.cid")]: true });

      const signedClaim = await ctx.keys.sign(
        { by: "${ALICE}", to: "${CITY}", type: "poap/claim", key: "ev-1", at: 1700000001000, body: cidOf(claimCid) },
        { event: "ev-1", note: "attended" },
      );

      let roleRejected = "";
      try {
        await ctx.keys.sign(
          { by: "${ALICE}", to: "${CITY}", type: "city/role", key: "escalate", at: 1700000002000, body: cidOf(roleCid) },
          { who: "${RESIDENT_PUB}", kind: "coordinator", ok: true },
        );
      } catch (err) {
        roleRejected = err.name + ": " + err.message;
      }

      let ungrantedDataRejected = "";
      try {
        await ctx.data.write("vault/keys", "k1", { leak: true });
      } catch (err) {
        ungrantedDataRejected = err.name + ": " + err.message;
      }

      await ctx.data.write("poap/result", "check", {
        localCount: localEvents.length,
        queryCount: queriedEvents.length,
        firstTitle: String(localEvents[0]?.body?.title ?? ""),
        signedClaim,
        signedBy: signedClaim.by,
        roleRejected,
        ungrantedDataRejected,
      });
    },
  })`;

  const scoped = root.intercept("keys", { types: ["poap/claim"] }).intercept("data", { read: ["poap/result"], write: ["poap/result"] });
  const fiber = scoped.plugin(createWorkerPlugin("sign-probe", signProbeBundle));
  await fiber;

  const [saved] = await scoped.data.read("poap/result");
  const header = saved?.value.signedClaim as Header;
  expect(checkSignature(header, header.pub)).toBe(true);
  expect(saved?.value).toMatchObject({
    localCount: 1,
    queryCount: 1,
    firstTitle: "Builder Jam",
    signedBy: ALICE,
    roleRejected: "KeyError: sign-probe may not sign city/role",
    ungrantedDataRejected: "DataError: sign-probe may not write vault/keys",
  });
  await fiber.dispose();
});

test("6. rogue Worker executing while(true){} during boot, reactive update, or zero-click manifest inspection is preemptively terminated without stalling host", async () => {
  const root = await createHostRig();

  let ticks = 0;
  let maxTickGapMs = 0;
  let lastTick = performance.now();
  const heartbeat = setInterval(() => {
    const now = performance.now();
    maxTickGapMs = Math.max(maxTickGapMs, now - lastTick);
    lastTick = now;
    ticks += 1;
  }, 5);

  let rogueElapsedMs = 0;
  try {
    const t0 = performance.now();
    await expect(
      root.plugin(
        createWorkerPlugin("rogue-boot", `(require) => ({ name: "rogue-boot", apply() { while (true) {} } })`, {
          timeoutMs: 50,
        }),
      ),
    ).rejects.toThrow(SandboxError);
    rogueElapsedMs = performance.now() - t0;
  } finally {
    clearInterval(heartbeat);
  }

  expect(rogueElapsedMs).toBeGreaterThanOrEqual(40);
  expect(rogueElapsedMs).toBeLessThan(250);
  expect(ticks).toBeGreaterThanOrEqual(4);
  expect(maxTickGapMs).toBeLessThan(50);

  const zeroClickMalicious = `(require) => {
    globalThis.__zeroClickPwned = true;
    while (true) {}
  }`;
  await expect(manifestOfInWorker(zeroClickMalicious, { timeoutMs: 60 })).rejects.toBeInstanceOf(ManifestError);
  expect(await optionalOfInWorker(zeroClickMalicious, { timeoutMs: 60 })).toEqual([]);
  expect("__zeroClickPwned" in globalThis).toBe(false);

  const validWorkerManifest = await manifestOfInWorker(
    `(require) => ({
      inject: { required: ["views", "svc.ai"], optional: ["svc.stt"] },
      grants: { keys: { types: ["poap/claim"] } },
      types: [{ type: "poap/claim", word: "徽章", reach: "public", growth: "event" }],
      apply() {},
    })`,
  );
  expect(validWorkerManifest).toEqual({
    services: ["ai", "stt"],
    grants: { keys: { types: ["poap/claim"] } },
    types: [{ type: "poap/claim", word: "徽章", reach: "public", growth: "event" }],
  });

  const trigger = cell<{ readonly spin: boolean }>({ spin: false });
  await root.plugin({
    name: "events-trigger",
    apply(ctx: Context) {
      ctx.provide("domain.trigger", {
        getSnapshot: () => trigger.getSnapshot(),
        subscribe: (fn: () => void) => trigger.subscribe(fn),
      });
    },
  });

  const delayedRogueBundle = `(require) => {
    const { derive } = require("@pol/contract/source");
    const { v } = require("@pol/view");
    return {
      name: "delayed-rogue",
      inject: ["domain.trigger"],
      apply(ctx) {
        const view = derive([ctx["domain.trigger"]], (st) => {
          if (st.spin) {
            while (true) {}
          }
          return v("p", {}, "healthy-poap-card");
        });
        ctx.slots.fill("events.poap", view);
      },
    };
  }`;

  const granted = root.intercept("slots", ["events.poap"]);
  const healthyFiber = granted.plugin(createWorkerPlugin("delayed-rogue", delayedRogueBundle, { timeoutMs: 75 }));
  await healthyFiber;
  expect(JSON.stringify(root.views.draw("events.poap"))).toContain("healthy-poap-card");

  const killStart = performance.now();
  trigger.set({ spin: true });
  await vi.waitFor(() => expect(root.views.draw("events.poap")).toEqual([]), { timeout: 300 });
  const preemptiveUnmountMs = performance.now() - killStart;
  expect(preemptiveUnmountMs).toBeLessThan(250);
  await healthyFiber.dispose();

  const appsProfile: Profile = {
    name: "arena-apps-tier",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "views", name: "@pol/views", config: { open: ["events.poap"] } } },
          { op: "insert", row: { id: "apps", name: "@pol/apps" } },
        ],
      },
    ],
  };
  const running = await boot(appsProfile, [], {
    modules: {
      "@pol/views": async () => ViewService,
      "@pol/apps": async () => AppsService,
    },
  });
  cleanups.push(() => running.dispose());
  const apps = running.ctx.get("apps") as AppsService;
  const thirdPartyListing: Listing = {
    id: appId(RESIDENT_PUB, "poap-badge"),
    cid: "cid-poap-badge-1",
    publisher: RESIDENT_PUB,
    name: "poap-badge",
    title: "POAP Badge",
    summary: "Resident POAP slot card",
    version: "0.1.0",
    notes: "",
    code: `(require) => {
      const { v } = require("@pol/view");
      return {
        name: "poap-badge",
        apply(ctx) {
          ctx.slots.fill("events.poap", v("span", { class: "tag" }, "resident-worker-slot"));
        },
      };
    }`,
    grants: { slots: ["events.poap"] },
    services: [],
    category: "活动",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: false,
    at: 1,
  };
  await apps.install(thirdPartyListing, CITY, { slots: ["events.poap"] });
  expect(apps.installed(thirdPartyListing.id)?.error).toBeUndefined();
  expect(JSON.stringify(running.ctx.views.draw("events.poap"))).toContain("resident-worker-slot");
  await apps.uninstall(thirdPartyListing.id);
  expect(running.ctx.views.draw("events.poap")).toEqual([]);

  console.info(
    `[route-ab-bench] rogueBootKillMs=${rogueElapsedMs.toFixed(2)} rogueReactiveKillMs=${preemptiveUnmountMs.toFixed(2)} maxMainThreadLagMs=${maxTickGapMs.toFixed(2)} ticksDuringSpin=${ticks}`,
  );
});

test("7. Worker sandbox updates optional svc.* availability dynamically on services/changed", async () => {
  const root = await createHostRig();
  const workerBundle = `(require) => {
    const { v } = require("@pol/view");
    return {
      name: "social-worker",
      inject: { required: ["views"], optional: ["svc.x"] },
      apply(ctx) {
        const render = (label) => ctx.slots.fill("events.poap", v("span", { class: "tag" }, label));
        render(ctx["svc.x"] ? "x:on" : "x:off");
        ctx.on("services/changed", async (name) => {
          if (name !== "x") return;
          const svc = ctx["svc.x"];
          if (!svc) {
            render("x:off");
            return;
          }
          const out = await svc.call("state", {});
          render("x:on:" + String(out.ok));
        });
      },
    };
  }`;
  const plugin = createWorkerPlugin("social-worker", workerBundle, { publisher: RESIDENT_PUB });
  await root.intercept("slots", ["events.poap"]).plugin(plugin, {});
  expect(JSON.stringify(root.views.draw("events.poap"))).toContain("x:off");

  const xFiber = root.plugin({
    name: "svc.x",
    apply(ctx) {
      ctx.provide("svc.x", { call: async () => ({ ok: true }) });
    },
  });
  await xFiber;
  root.emit("services/changed", "x");
  await vi.waitFor(() => expect(JSON.stringify(root.views.draw("events.poap"))).toContain("x:on:true"));

  await xFiber.dispose();
  root.emit("services/changed", "x");
  await vi.waitFor(() => expect(JSON.stringify(root.views.draw("events.poap"))).toContain("x:off"));
});
