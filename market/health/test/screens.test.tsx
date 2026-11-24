// @vitest-environment happy-dom
//
// 健康's screens, each drawn as kept in screens/: the page's own (opened in an app's built-in browser, opening,
// failed to open) and, over a stand-in database (V0.2's handlers on node:sqlite, as in health.test.tsx), the
// screens that do not depend on the clock or on random keys. A change to how a screen looks shows here, and its kept
// HTML is changed with it, on purpose. Every value is invented.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Cell, cell } from "@pol/app-kit";
import { linkCode } from "@pol/health-kit/account";
import { domain, fmt } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { AppleState } from "../src/client/apple-state.ts";
import {
  type Controller,
  type ControllerSinks,
  createController,
  EMPTY_BOARD,
  EMPTY_REVIEW,
  EMPTY_SOURCES,
} from "../src/client/controller.ts";
import { createDbClient, type DbStatus } from "../src/client/db/client.ts";
import type { TakeState } from "../src/client/db/handoff.ts";
import { envOf } from "../src/client/env.ts";
import type { BoardSnap, HealthKit, HealthProps, ProfileSnap, ReviewSnap, SourcesSnap, SyncSnap, Wiring } from "../src/client/face.ts";
import type { InboxState } from "../src/client/lib/health/inbox.ts";
import type { Live as LanLive } from "../src/client/lib/health/sync/lan.ts";
import type { WhoopStatus } from "../src/client/lib/health/whoop/sync.ts";
import type { Listed } from "../src/client/link-log.ts";
import { HealthPage } from "../src/client/page.tsx";
import { createRuntime, type HealthRuntime } from "../src/client/runtime.ts";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WECHAT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40";
const agent = navigator.userAgent;
afterEach(() => {
  document.body.replaceChildren();
  Object.defineProperty(navigator, "userAgent", { value: agent, configurable: true });
});

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const settle = async (rounds = 5): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

async function draw(node: React.ReactNode): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  await settle();
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

function page(wiring: Wiring): Promise<string> {
  const props = {
    ...standardKit(),
    sub: "",
    t: domain("health"),
    useWiring: hookOf(wiring),
    env: envOf(navigator.userAgent, { standalone: false, search: location.search }),
    href: () => location.href,
    leave: () => {},
    reload: () => {},
    copy: async () => true,
    rewire: () => {},
    take: () => {},
  } as unknown as HealthProps;
  return draw(<HealthPage {...props} />);
}

/** The page's wiring over a stand-in database and backend: nothing leaves the test. */
async function wired(
  fetch: typeof globalThis.fetch = async () => new Response(JSON.stringify({ items: [], more: false })),
  clock?: () => number,
): Promise<HealthRuntime> {
  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {
      me: cell<string | undefined>("did:zu:test-person"),
      city: cell<{ id: string; name: string } | null>({ id: "did:zu:city", name: "测试城" }),
    },
    secret: async () => new Uint8Array(32).fill(5),
    scratch: { get: async (k) => kept.get(k), set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)) },
    load: () => {},
  };
  const backend = {
    base: "https://backend.test",
    aud: "backend.test",
    fetch,
  };
  const apple: Cell<AppleState> = cell<AppleState>({ s: "idle" });
  const rt = createRuntime(
    { me: () => ({ id: "did:zu:test-person", name: "" }), go: () => {}, toast: () => {} },
    model,
    { scan: cell<ScanAsk | null>(null), apple },
    backend,
  );
  rt.db = createDbClient({ os: rt.shell, spawn: () => loopback(clock ? { now: clock } : {}).w, storage: {}, hold: () => () => {} });
  await rt.db.open();
  return rt;
}

function makeKit(rt: HealthRuntime, lanOverride?: LanLive): { kit: HealthKit; ctrl: Controller } {
  const sinks: ControllerSinks = {
    db: cell<DbStatus>(rt.db.status()),
    inbox: cell<InboxState>(rt.inbox.state()),
    scan: cell<ScanAsk | null>(null),
    take: cell<TakeState>("idle"),
    apple: cell<AppleState>(rt.apple.getSnapshot()),
    lan: cell<LanLive>(lanOverride ?? rt.lan.live()),
    board: cell<BoardSnap>(EMPTY_BOARD),
    sources: cell<SourcesSnap>(EMPTY_SOURCES),
    profile: cell<ProfileSnap | null>(null),
    whoop: cell<WhoopStatus | null>(null),
    sync: cell<SyncSnap | null>(null),
    links: cell<Listed | null>(null),
    review: cell<ReviewSnap>(EMPTY_REVIEW),
    drops: cell<number>(0),
    clock: cell<number>(rt.now()),
  };
  const ctrl = createController(rt, sinks);
  if (lanOverride) sinks.lan.set(lanOverride);
  const kit: HealthKit = {
    useDb: hookOf(sinks.db),
    useInbox: hookOf(sinks.inbox),
    useScan: hookOf(sinks.scan),
    useTake: hookOf(sinks.take),
    useApple: hookOf(sinks.apple),
    useLan: hookOf(sinks.lan),
    useBoard: hookOf(sinks.board),
    useSources: hookOf(sinks.sources),
    useProfile: hookOf(sinks.profile),
    useWhoop: hookOf(sinks.whoop),
    useSync: hookOf(sinks.sync),
    useLinks: hookOf(sinks.links),
    useReview: hookOf(sinks.review),
    useDrops: hookOf(sinks.drops),
    useClock: hookOf(sinks.clock),
    a: ctrl.actions,
  };
  return { kit, ctrl };
}

const FIXED_NOW = Date.UTC(2026, 10, 22, 10, 0);

async function app(
  sub: string,
  seed?: (deps: HealthRuntime) => Promise<void> | void,
  fetch?: typeof globalThis.fetch,
  opts?: { lan?: LanLive; busy?: boolean; clock?: () => number },
): Promise<string> {
  const rt = await wired(fetch, opts?.clock);
  if (opts?.busy) {
    rt.db.close();
    const { w } = loopback({ fail: { evt: "fail", code: "busy" } });
    rt.db = createDbClient({ os: rt.shell, spawn: () => w, storage: {}, hold: () => () => {} });
    await rt.db.open();
  }
  await seed?.(rt);
  const { kit, ctrl } = makeKit(rt, opts?.lan);
  const html = await draw(<HealthApp sub={sub} k={kit} t={domain("health")} />);
  ctrl.stop();
  rt.db.close();
  return html;
}

const fullScan = (id: string, at: number, w: number, fmp: number, smm: number) => ({
  v: 1,
  id,
  uid: "did:zu:test-person",
  src: "lab:seca-mbca-01",
  at,
  tz: 0,
  obs: [
    { code: "loinc:29463-7", v: w, u: "kg" },
    { code: "loinc:8302-2", v: 1.75, u: "m" },
    { code: "loinc:39156-5", v: Number((w / (1.75 * 1.75)).toFixed(1)), u: "{#}" },
    { code: "loinc:41982-0", v: fmp, u: "%" },
    { code: "x:body_skeletal_muscle_mass", v: smm, u: "kg" },
    { code: "x:fat_mass_index", v: 4.5, u: "kg/m2" },
    { code: "x:fat_mass", v: Number(((w * fmp) / 100).toFixed(2)), u: "kg" },
    { code: "x:fat_free_mass_index", v: 18.4, u: "kg/m2" },
    { code: "x:fat_free_mass", v: 56.3, u: "kg" },
    { code: "x:seca/zsmi", v: 0.5, u: "{#}" },
    { code: "x:phase_angle", v: 6.2, u: "deg" },
    { code: "x:total_body_water", v: 41.2, u: "L" },
    { code: "x:extracellular_water", v: 16.5, u: "L" },
    { code: "x:ecw_tbw_ratio", v: 40.0, u: "%" },
    { code: "x:resting_energy_expenditure", v: 1680, u: "kcal/d" },
    { code: "x:seca/bcc", v: "Athletic" },
    { code: "x:seca/bcc_weight", v: "NormalWeight" },
    { code: "x:seca/bcc_muscle", v: "HighMuscle" },
  ],
});

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  inapp: () => {
    Object.defineProperty(navigator, "userAgent", { value: WECHAT, configurable: true });
    return page({ k: "idle" });
  },
  opening: () => page({ k: "opening" }),
  failed: () => page({ k: "failed" }),
  add: () => app("add"),
  more: () => app("more"),
  privacy: () => app("privacy"),
  licenses: () => app("licenses"),
  links: () => app("link/list", linked),
  "home-empty": () => app(""),
  "home-data": () =>
    app("", async (deps) => {
      await deps.db.rpc.enterManual({
        entries: [{ metric: "loinc:29463-7", value: 70.5, unit: "kg", at: { ms: Date.UTC(2026, 10, 21, 8, 0), tz_min: 0 } }],
      });
      await deps.db.rpc.importWhoop({
        userId: "w-1",
        rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 22, 6, 30), tz_min: 0, value: 58 }],
      });
      await deps.db.rpc.ingest({ doc: fullScan("scan-1", Date.UTC(2026, 10, 20, 9, 0), 70.2, 19.5, 32.1) });
      await deps.db.rpc.ingest({
        doc: {
          v: 1,
          id: "rev-1",
          uid: "did:zu:test-person",
          src: "lab:clinic-01",
          at: Date.UTC(2026, 10, 21, 10, 0),
          tz: 0,
          obs: [{ code: "x:unknown/test", v: 4.2, u: "ng/mL" }],
        },
      });
    }),
  "home-error": () =>
    app("", (deps) => {
      const orig = deps.db.rpc;
      deps.db.rpc = new Proxy(orig, {
        get(target, prop, receiver) {
          if (prop === "latest") return () => Promise.reject(new Error("read failed"));
          return Reflect.get(target, prop, receiver);
        },
      });
    }),
  identity: () =>
    app(
      "id",
      async (deps) => {
        await deps.account.adopt(new Uint8Array(32).fill(9));
      },
      async () => new Response(JSON.stringify({}), { status: 200 }),
    ),
  self: () =>
    app("d/bp-01", (deps) => {
      deps.now = () => FIXED_NOW;
      deps.keys = {
        ...deps.keys,
        register: async () => ({ ok: true as const, pk: "AAAA" }),
        post: async <T,>() => ({ ok: true as const, body: { code: "482910", until: FIXED_NOW + 15 * 60_000 } as T }),
      };
    }),
  "seca-self": () =>
    app("s/seca-mbca-01", (deps) => {
      deps.now = () => FIXED_NOW;
      deps.seca = { ...deps.seca, idp: async () => "IDP", pending: async () => false };
    }),
  "seca-self-form": () =>
    app("s/seca-mbca-01", (deps) => {
      deps.now = () => FIXED_NOW;
      deps.seca = { ...deps.seca, idp: async () => null, pending: async () => false };
    }),
  review: () =>
    app("review", async (deps) => {
      await deps.db.rpc.ingest({
        doc: {
          v: 1,
          id: "rev-lab-1",
          uid: "did:zu:test-person",
          src: "lab:clinic-01",
          at: Date.UTC(2026, 10, 21, 10, 0),
          tz: 0,
          obs: [
            { code: "x:unknown/ferritin", v: 85, u: "ng/mL" },
            { code: "loinc:2339-0", v: 5.4 },
          ],
        },
      });
    }),
  "review-ocr": () =>
    app("review", async (deps) => {
      await deps.db.rpc.ingestOcr({
        sha: "a".repeat(64),
        at: Date.UTC(2026, 10, 21, 8, 0),
        tz: 0,
        dated: true,
        text: "Glucose 5.2 mmol/L\nCustom Marker 12 U/L",
        items: [
          { name: "空腹血糖", v: 5.2, unit: "mmol/L", text: "空腹血糖 5.2 mmol/L", pre: "loinc:1558-6" },
          {
            name: "未知化验项",
            v: 12,
            unit: "U/L",
            ref: "0-40",
            text: "未知化验项 12 U/L",
            suggest: [{ code: "loinc:1742-6", score: 0.85 }],
          },
        ],
      });
    }),
  seca: () =>
    app("seca", async (deps) => {
      await deps.db.rpc.ingest({ doc: fullScan("s1", Date.UTC(2026, 10, 10, 9, 0), 71.0, 20.1, 31.5) });
      await deps.db.rpc.ingest({ doc: fullScan("s2", Date.UTC(2026, 10, 15, 9, 0), 70.6, 19.8, 31.8) });
      await deps.db.rpc.ingest({ doc: fullScan("s3", Date.UTC(2026, 10, 20, 9, 0), 70.2, 19.5, 32.1) });
      deps.seca = { ...deps.seca, pdfFor: async () => null };
    }),
  whoop: () =>
    app("whoop", (deps) => {
      deps.takeQuery = () => new URLSearchParams("code=abc&state=xyz");
      deps.whoop = { ...deps.whoop, complete: () => new Promise(() => {}) };
    }),
  share: () =>
    app("share", async (deps) => {
      deps.now = () => FIXED_NOW;
      await deps.shell.scratch.set("profile", await deps.shell.box.seal({ gender: "Male", birth: "1992-05" }));
      await deps.db.rpc.enterManual({
        entries: [
          { metric: "loinc:29463-7", value: 70.5, unit: "kg", at: { ms: Date.UTC(2026, 10, 21, 8, 0), tz_min: 0 } },
          { metric: "loinc:8867-4", value: 62, unit: "/min", at: { ms: Date.UTC(2026, 10, 21, 8, 5), tz_min: 0 } },
        ],
      });
    }),
  profile: () =>
    app("profile", async (deps) => {
      deps.now = () => FIXED_NOW;
      await deps.shell.scratch.set("profile", await deps.shell.box.seal({ gender: "Male", birth: "1992-05" }));
      await deps.db.rpc.enterManual({
        entries: [
          { metric: "loinc:8302-2", value: 175, unit: "cm", at: { ms: Date.UTC(2026, 10, 20, 8, 0), tz_min: 0 } },
          { metric: "loinc:29463-7", value: 70.5, unit: "kg", at: { ms: Date.UTC(2026, 10, 21, 8, 0), tz_min: 0 } },
        ],
      });
    }),
  sources: () => {
    let tick = FIXED_NOW;
    return app(
      "sources",
      async (deps) => {
        await deps.db.rpc.enterManual({
          entries: [{ metric: "loinc:29463-7", value: 70.5, unit: "kg", at: { ms: Date.UTC(2026, 10, 21, 8, 0), tz_min: 0 } }],
        });
        await deps.db.rpc.importWhoop({
          userId: "w-1",
          rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 22, 6, 30), tz_min: 0, value: 58 }],
        });
      },
      undefined,
      { clock: () => (tick += 1000) },
    );
  },
  "source-detail": () =>
    app(
      "sources/manual",
      async (deps) => {
        await deps.db.rpc.enterManual({
          entries: [{ metric: "loinc:29463-7", value: 70.5, unit: "kg", at: { ms: Date.UTC(2026, 10, 21, 8, 0), tz_min: 0 } }],
        });
        await deps.db.rpc.enterManual({
          entries: [{ metric: "loinc:8867-4", value: 64, unit: "/min", at: { ms: Date.UTC(2026, 10, 22, 8, 0), tz_min: 0 } }],
        });
      },
      undefined,
      { clock: () => FIXED_NOW },
    ),
  sync: () =>
    app("sync", undefined, undefined, {
      lan: {
        clock_off: false,
        peers: [
          { device: "a".repeat(32), name: "Health 0.4 · macos", state: "asking", asking: { ask: "join", imports: 3 } },
          { device: "b".repeat(32), name: "Health web · Chrome", state: "up_to_date", last_synced: Date.UTC(2026, 10, 22, 9, 0) },
        ],
      },
    }),
  link: () =>
    app("link", async (deps) => {
      await deps.account.adopt(new Uint8Array(32).fill(9));
    }),
  "link-join": () =>
    app("link/join", (deps) => {
      const text = linkCode("AAAAAAAAAAAAAAAAAAAAAAAAAA", new Uint8Array(32).fill(1));
      deps.link = {
        ...deps.link,
        join: async () => ({ channel: "AAAAAAAAAAAAAAAAAAAAAAAAAA", sk: new Uint8Array(32).fill(2), pk: new Uint8Array(32).fill(1), text }),
        wait: () => new Promise(() => {}),
      };
    }),
  "link-give": () => app("link/give"),
  "more-busy": () => app("more", undefined, undefined, { busy: true }),
  "more-apple": () => app("more", (deps) => deps.apple.set({ s: "running", pct: 42 })),
};

/** 连接记录 with two links, at fixed times, of a fixed account: one handed over from here, one received here */
async function linked(deps: HealthRuntime): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const amk = new Uint8Array(32).fill(9);
    await deps.account.adopt(amk);
    const account = (await deps.account.get(false))?.id ?? "";
    vi.setSystemTime(Date.UTC(2026, 10, 20, 6, 3));
    const code = deps.link.read(linkCode("AAAAAAAAAAAAAAAAAAAAAAAAAA", new Uint8Array(32).fill(1)));
    if (!code || !(await deps.link.give(code)).ok) throw new Error("give");
    vi.setSystemTime(Date.UTC(2026, 10, 22, 9, 30));
    await deps.link.adopt({ amk, account, check: "1234 5678" });
  } finally {
    vi.useRealTimers();
  }
}

test("连接记录 lists this device's records with the network down", async () => {
  let down = false;
  const fetch = async () => (down ? Promise.reject(new TypeError("offline")) : new Response(JSON.stringify({})));
  const html = await app(
    "link/list",
    async (deps) => {
      await linked(deps);
      down = true;
    },
    fetch,
  );
  expect(html).toContain("由这台交出");
  expect(html).toContain("从另一台接收");
  expect(html).toContain("1234 5678");
});

for (const [name, make] of Object.entries(SCREENS)) {
  test(`健康's screen ${name} is as kept`, async () => {
    const file = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await make();
    if (process.env.UPDATE_SCREENS === "1") {
      try {
        readFileSync(file, "utf8");
      } catch {
        writeFileSync(file, got, "utf8");
      }
    }
    expect(got).toBe(readFileSync(file, "utf8"));
  });
}

// After the kept screens: the ids React gives fields count up across the file.
/** HealthApp at the address in `sub`, so that deps.shell.go moves it */
function At({ sub, k }: { sub: Cell<string>; k: HealthKit }) {
  return <HealthApp sub={useSyncExternalStore(sub.subscribe, sub.getSnapshot)} k={k} t={domain("health")} />;
}

/** A seca measurement as the backend hands it over: two values, one of seca's own */
const scan = (id: string, at: number) => ({
  v: 1,
  id,
  uid: "did:zu:test-person",
  src: "lab:seca-mbca-01",
  at,
  tz: 0,
  obs: [
    { code: "loinc:29463-7", v: 70, u: "kg" },
    { code: "x:seca/zsmi", v: 0.5, u: "{#}" },
  ],
});

test("the report the self-service page opens shows the measurement it has just taken", async () => {
  const deps = await wired();
  await deps.db.rpc.ingest({ doc: scan("old", Date.UTC(2026, 10, 17, 9, 8)) });
  const newer = Date.UTC(2026, 10, 23, 6, 11);
  deps.seca = {
    ...deps.seca,
    idp: async () => "IDP",
    pending: async () => false,
    shouldWarn: async () => ({ warn: false, queue: 0 }),
    start: async () => ({ ok: true }),
    poll: async () => {
      await deps.db.rpc.ingest({ doc: scan("new", newer) });
      return { state: "ready", at: newer };
    },
    pdfFor: async () => null,
  } as HealthRuntime["seca"];
  const sub = cell("s/seca-mbca-01");
  deps.shell.go = (to: string) => sub.set(to.replace(/^health\//, ""));
  const { kit, ctrl } = makeKit(deps);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<At sub={sub} k={kit} />));
  await settle();
  const start = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("开始检测"));
  if (!start) throw new Error(box.innerHTML);
  await act(async () => start.click());
  await settle(10);
  expect(sub.getSnapshot()).toBe("seca");
  const top = box.querySelector(".h-top, header")?.textContent ?? box.textContent ?? "";
  expect(top).toContain(fmt.dateTime(newer, { dateStyle: "medium", timeStyle: "short" }));
  act(() => root.unmount());
  ctrl.stop();
  deps.db.close();
});
