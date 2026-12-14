import { boot, type ModuleTable, type Profile, type Row } from "@pol/boot";
import type { AppCommandBus } from "@pol/contract/app";
import { LISTING_TYPE, type Listing, listingBody, parseListing } from "@pol/contract/market";
import { cell } from "@pol/contract/source";
import { deviceModules } from "@pol/device";
import { bodyCid, createGenesis, rotationKey, secretKeySigner, signRecord, verifyRecord } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AppsService } from "../src/index.ts";

const CITY_1 = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const CITY_2 = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

async function makeSignedListing(
  seed: number,
  options: {
    readonly city?: string;
    readonly name?: string;
    readonly version?: string;
    readonly grants?: Listing["grants"];
    readonly hasTile?: boolean;
  } = {},
): Promise<Listing> {
  const city = options.city ?? CITY_1;
  const name = options.name ?? "ledger";
  const version = options.version ?? "1.0.0";
  const grants = options.grants ?? {};
  const code = `() => ({ apply() {}, commands: { source: { doc: "Read source.", effect: "read", args: { type: "map" }, run() { return { ok: true, data: ${JSON.stringify(version)} }; } } } })`;
  const signer = secretKeySigner(new Uint8Array(32).fill(seed));
  const rotation = rotationKey("p256", new Uint8Array(32).fill(seed + 1));
  const { did } = await createGenesis({ rotation, zuKeys: [signer.pub] });
  const body = listingBody({
    name,
    version,
    title: `Ledger ${version}`,
    summary: "Ledger test listing",
    code,
    grants,
    category: "Tools",
  });
  const header = await signRecord({ by: did, to: city, type: LISTING_TYPE, key: name, at: 1, body: bodyCid(body) }, signer);
  const verdict = await verifyRecord(header, { isKeyOf: (by, pub) => by === did && pub === signer.pub });
  if (!verdict.ok) throw new Error(verdict.detail);
  const parsed = parseListing({ header, cid: verdict.cid, body });
  if (!parsed) throw new Error("Failed to parse test listing");
  return options.hasTile ? { ...parsed, hasTile: true } : parsed;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    await fn?.();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function bootHarness(
  modules: ModuleTable = {},
  options: {
    readonly appsConfig?: Row["config"];
    readonly extraRows?: readonly Row[];
  } = {},
) {
  const profile: Profile = {
    name: "apps-lifecycle-isolation",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "views", name: "@pol/views", config: { open: ["home.apps", "app.page"] } } },
          ...(options.extraRows ?? []).map((row) => ({ op: "insert" as const, row })),
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: options.appsConfig ?? { key: "" } } },
        ],
      },
    ],
  };
  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol/views": async () => (await import("@pol/views")).ViewService,
      ...modules,
    },
  });
  cleanups.push(() => running.dispose());
  await running.loader.await();
  return {
    ...running,
    apps: running.ctx.get("apps") as AppsService,
    bus: running.ctx.get("commandBus") as AppCommandBus,
  };
}

describe("AppsService lifecycle, slot scoping, and city isolation", () => {
  test("non-main keyed slot scopes keys per app id so two same-name publishers never collide", async () => {
    const pubA = await makeSignedListing(14, { grants: { slots: ["header.action"] } });
    const pubB = await makeSignedListing(16, { grants: { slots: ["header.action"] } });
    const registered: Array<{ readonly name: string; readonly id?: string; readonly key?: string }> = [];

    const fakeSlots = {
      inject(_slot: string, mount: () => () => void) {
        return mount();
      },
      register(options: { readonly name: string; readonly id?: string; readonly key?: string }) {
        if (options.key !== undefined && registered.some((e) => e.name === options.name && e.key === options.key)) {
          throw new Error(`keyed slot "${options.name}" already has an entry for key "${options.key}"`);
        }
        registered.push(options);
        return () => {
          const idx = registered.indexOf(options);
          if (idx >= 0) registered.splice(idx, 1);
        };
      },
    };

    const { apps, ctx } = await bootHarness({
      [`@pol-market/${pubA.id}/${pubA.cid}`]: async () => ({
        name: "ledger",
        version: "1.0.0",
        grants: { slots: ["header.action"] },
        apply(c: Context) {
          c.provide("model.ledger", { sources: {} });
        },
      }),
      [`@pol-market/${pubA.id}/${pubA.cid}/client`]: async () => ({
        name: "ledger",
        version: "1.0.0",
        inject: ["slots", "model.ledger"],
        grants: { slots: ["header.action"] },
        apply(c: Context & { readonly slots: typeof fakeSlots }) {
          c.slots.inject("header.action", () => c.slots.register({ name: "header.action", id: "ledger/btn", key: "shared-victim-key" }));
        },
      }),
      [`@pol-market/${pubB.id}/${pubB.cid}`]: async () => ({
        name: "ledger",
        version: "1.0.0",
        grants: { slots: ["header.action"] },
        apply(c: Context) {
          c.provide("model.ledger", { sources: {} });
        },
      }),
      [`@pol-market/${pubB.id}/${pubB.cid}/client`]: async () => ({
        name: "ledger",
        version: "1.0.0",
        inject: ["slots", "model.ledger"],
        grants: { slots: ["header.action"] },
        apply(c: Context & { readonly slots: typeof fakeSlots }) {
          c.slots.inject("header.action", () => c.slots.register({ name: "header.action", id: "ledger/btn", key: "shared-victim-key" }));
        },
      }),
    });

    ctx.provide("slots", fakeSlots as never);

    await apps.install(pubA, CITY_1, pubA.grants);
    await apps.install(pubB, CITY_1, pubB.grants);

    expect(apps.installed(pubA.id)?.error).toBeUndefined();
    expect(apps.installed(pubB.id)?.error).toBeUndefined();
    expect(registered).toHaveLength(2);
    expect(registered.map((e) => e.key)).toEqual([`${pubA.id}/shared-victim-key`, `${pubB.id}/shared-victim-key`]);
  });

  test("boot-mounted persisted Workshop apps emit apps/model once async module loading finishes", async () => {
    const listing = await makeSignedListing(18, { hasTile: true, grants: {} });
    const storageMap = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() {
        return storageMap.size;
      },
      key: (i: number) => [...storageMap.keys()][i] ?? null,
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
      removeItem: (k: string) => void storageMap.delete(k),
      clear: () => storageMap.clear(),
    });

    storageMap.set(
      "pol.apps:boot-model-event",
      JSON.stringify({
        apps: [
          {
            id: listing.id,
            city: CITY_1,
            publisher: listing.publisher,
            name: listing.name,
            title: listing.title,
            version: listing.version,
            listing: listing.cid,
            code: listing.code,
            grants: {},
            services: [],
            byDefault: false,
            icon: listing.icon,
            color: listing.color,
            enabled: true,
            hasTile: true,
          },
        ],
        removed: [],
        wanted: [],
        chosen: {},
      }),
    );

    const badgeCell = cell({ waiting: 7, label: "approvals", unread: true });
    let observedTile: unknown;

    const { apps } = await bootHarness(
      {
        "@test/tile-watcher": async () => ({
          name: "tile-watcher",
          apply(c: Context) {
            c.on("apps/model", (id: string) => {
              if (id !== listing.id) return;
              const model = (c.get("apps", false) as AppsService | undefined)?.modelOf(id) as
                | { readonly tile?: { getSnapshot(): unknown } }
                | undefined;
              observedTile = model?.tile?.getSnapshot();
            });
          },
        }),
        [`@pol-market/${listing.id}/${listing.cid}`]: async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
          return {
            name: "ledger",
            version: "1.0.0",
            apply(c: Context) {
              c.provide("model.ledger", { sources: {}, tile: badgeCell });
            },
          };
        },
      },
      {
        appsConfig: { key: "pol.apps:boot-model-event" },
        extraRows: [{ id: "tile-watcher", name: "@test/tile-watcher" }],
      },
    );

    await vi.waitFor(() => expect(apps.modelOf(listing.id)).toBeDefined(), { timeout: 2_000 });
    await vi.waitFor(() => expect(observedTile).toEqual({ waiting: 7, label: "approvals", unread: true }), { timeout: 2_000 });
  });

  test("rapid install followed by immediate uninstall during import leaves zero zombie rows or models", async () => {
    const listing = await makeSignedListing(20, { grants: {} });
    let releaseImport!: () => void;
    const importGate = new Promise<void>((resolve) => {
      releaseImport = resolve;
    });

    const { apps, bus, loader } = await bootHarness({
      [`@pol-market/${listing.id}/${listing.cid}`]: async () => {
        await importGate;
        return {
          name: "ledger",
          version: "1.0.0",
          apply(c: Context) {
            c.provide("model.ledger", {
              sources: {},
              commands: {
                ping: { doc: "Ping.", effect: "read", args: { type: "map" }, run: async () => ({ ok: true, data: "pong" }) },
              },
            });
          },
        };
      },
    });

    const pendingInstall = apps.install(listing, CITY_1, {});
    const pendingUninstall = apps.uninstall(listing.id);
    releaseImport();
    await Promise.allSettled([pendingInstall, pendingUninstall]);
    await loader.await();

    expect(apps.installed(listing.id)).toBeUndefined();
    expect(loader.store[`app-${listing.id}`]).toBeUndefined();
    expect(loader.store[`app-${listing.id}-ui`]).toBeUndefined();
    expect(await bus.invoke(listing.id, "ping")).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("concurrent installs during async unmount converge roster, grants, and live intercept to the latest install", async () => {
    const v1 = await makeSignedListing(24, { version: "1.0.0", grants: { keys: { types: ["ledger/change"] } } });
    const v2 = await makeSignedListing(24, { version: "2.0.0", grants: { keys: { types: ["ledger/admin"] } } });
    const v3 = await makeSignedListing(24, { version: "3.0.0", grants: {} });

    let releaseV1Cleanup!: () => void;
    const v1CleanupGate = new Promise<void>((resolve) => {
      releaseV1Cleanup = resolve;
    });

    const makeMod = (ver: string, gate?: Promise<void>) => async () => ({
      name: "ledger",
      version: ver,
      apply(c: Context) {
        if (gate) {
          c.effect(() => async () => {
            await gate;
          });
        }
        c.provide("model.ledger", {
          sources: {},
          commands: {
            ver: { doc: "Version.", effect: "read", args: { type: "map" }, run: async () => ({ ok: true, data: ver }) },
          },
        });
      },
    });

    const { apps, bus, loader } = await bootHarness({
      [`@pol-market/${v1.id}/${v1.cid}`]: makeMod("1.0.0", v1CleanupGate),
      [`@pol-market/${v2.id}/${v2.cid}`]: makeMod("2.0.0"),
      [`@pol-market/${v3.id}/${v3.cid}`]: makeMod("3.0.0"),
    });

    await apps.install(v1, CITY_1, v1.grants);
    expect(await bus.invoke(v1.id, "ver")).toEqual({ ok: true, data: "1.0.0" });

    const p2 = apps.install(v2, CITY_1, v2.grants);
    const p3 = apps.install(v3, CITY_1, v3.grants);
    setTimeout(() => releaseV1Cleanup(), 20);
    await Promise.all([p2, p3]);
    await loader.await();

    const installed = apps.installed(v1.id);
    const runningVer = await bus.invoke(v1.id, "ver");
    expect({
      rosterVersion: installed?.version,
      rosterGrants: installed?.grants,
      liveIntercept: loader.store[`app-${v1.id}`]?.options.intercept,
      liveRunningVersion: runningVer.ok ? runningVer.data : null,
    }).toEqual({
      rosterVersion: "3.0.0",
      rosterGrants: {},
      liveIntercept: {},
      liveRunningVersion: "3.0.0",
    });
  });

  test("third-party apps installed for another city are excluded from active-city resolution and command bus", async () => {
    const localApp = await makeSignedListing(40, { city: CITY_1, name: "localapp" });
    const foreignApp = await makeSignedListing(44, { city: CITY_2, name: "foreignapp" });

    const { apps, bus } = await bootHarness(
      {
        "@test/city": async () => ({
          name: "city",
          apply(c: Context) {
            c.provide("city", {
              now: () => ({ did: CITY_1, loaded: true, resident: true, roles: [] }),
            } as never);
          },
        }),
        [`@pol-market/${localApp.id}/${localApp.cid}`]: async () => ({
          name: "localapp",
          version: "1.0.0",
          apply(c: Context) {
            c.provide("model.localapp", {
              sources: {},
              commands: {
                ping: { doc: "Ping city 1.", effect: "read", args: { type: "map" }, run: async () => ({ ok: true, data: "city-1" }) },
              },
            });
          },
        }),
        [`@pol-market/${foreignApp.id}/${foreignApp.cid}`]: async () => ({
          name: "foreignapp",
          version: "1.0.0",
          apply(c: Context) {
            c.provide("model.foreignapp", {
              sources: {},
              commands: {
                secret: { doc: "Ping city 2.", effect: "read", args: { type: "map" }, run: async () => ({ ok: true, data: "city-2" }) },
              },
            });
          },
        }),
      },
      { extraRows: [{ id: "city", name: "@test/city" }] },
    );

    await apps.install(localApp, CITY_1, {});
    await apps.install(foreignApp, CITY_2, {});

    expect(apps.installedThirdPartyApps().map((a) => a.name)).toEqual(["localapp"]);
    expect(apps.resolveThirdPartyApp("foreignapp")).toEqual({ kind: "not_found" });
    expect(apps.resolveThirdPartyApp(foreignApp.id)).toEqual({ kind: "not_found" });
    expect((await bus.listApps()).map((a) => a.app)).toEqual(["localapp"]);
    expect(await bus.invoke("foreignapp", "secret")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await bus.invoke(foreignApp.id, "secret")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await bus.invoke("localapp", "ping")).toEqual({ ok: true, data: "city-1" });

    expect(apps.installedThirdPartyApps(CITY_2).map((a) => a.name)).toEqual(["foreignapp"]);
    expect(apps.resolveThirdPartyApp("foreignapp", undefined, CITY_2)).toMatchObject({
      kind: "ok",
      app: { id: foreignApp.id, city: CITY_2 },
    });
  });
});
