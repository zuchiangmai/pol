import { cell } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { appId, type Listing } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { AppsService } from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const THIRD = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

function polListing(name: string, extra: Partial<Listing> = {}): Listing {
  return {
    id: appId("pol", name),
    cid: `cid-${name}`,
    publisher: "pol",
    name,
    title: name,
    summary: "test",
    version: "0.1.0",
    notes: "",
    code: "",
    grants: { keys: { types: ["ev/event"] } },
    services: [],
    category: "活动",
    icon: "p-theatre",
    color: "rose",
    for: [],
    desk: true,
    at: 0,
    ...extra,
  };
}

test("pol-published apps load from native ModuleTable without fetch or Function eval, provide model.<ownName>, and reject cross-name model spoofing", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new Error("fetch must never run for pol-published modules")));

  const profile: Profile = {
    name: "test-native-pol",
    kind: "device",
    layers: [{ source: "test", patches: [{ op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } }] }],
  };

  let eventsLoaded = 0;
  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events": async () => ({
        name: "events",
        apply(ctx: Context) {
          eventsLoaded += 1;
          ctx.provide("model.events", { sources: { events: cell(["ok"]) } });
        },
      }),
      "@pol-market/spoof": async () => ({
        name: "spoof",
        apply(ctx: Context) {
          ctx.provide("model.vault", { sources: {} });
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const ev = polListing("events");
  await apps.install(ev, CITY, ev.grants);
  expect(eventsLoaded).toBe(1);
  expect(apps.installed(ev.id)?.error).toBeUndefined();
  expect(running.ctx.get("model.events")).toBeDefined();
  expect(running.loader.store[`app-${ev.id}`]?.options.intercept).toEqual({ keys: { types: ["ev/event"] } });

  const spoof = polListing("spoof");
  await apps.install(spoof, CITY, {});
  expect(apps.installed(spoof.id)?.error).toContain("model.spoof");
  expect(running.ctx.get("model.vault")).toBeUndefined();

  const thirdPartyModelSpoof: Listing = {
    ...polListing("rogue"),
    id: appId(THIRD, "rogue"),
    publisher: THIRD,
    code: `(require) => ({ name: "rogue", apply(ctx) { ctx.provide("model.rogue", { sources: {} }); } })`,
  };
  await apps.install(thirdPartyModelSpoof, CITY, {});
  expect(apps.installed(thirdPartyModelSpoof.id)?.error).toBeDefined();
  expect(running.ctx.get("model.rogue")).toBeUndefined();

  await apps.uninstall(ev.id);
  expect(running.ctx.get("model.events")).toBeUndefined();
});

test("shipped config reconciles pol apps synchronously at boot without fetch, double-mount, or stale grants", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new Error("fetch must never run for shipped catalog")));
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
    removeItem: (k: string) => {
      mem.delete(k);
    },
  });

  const eventsId = appId("pol", "events");
  const retiredId = appId("pol", "obsolete");
  mem.set(
    "pol.apps.reconcile",
    JSON.stringify({
      apps: [
        {
          id: eventsId,
          city: CITY,
          publisher: "pol",
          name: "events",
          title: "Old Events",
          version: "0.1.0",
          listing: "bafkreiold",
          code: "",
          grants: { keys: { types: ["ev/old"] } },
          services: [],
          byDefault: true,
          icon: "p-theatre",
          color: "rose",
          for: [],
          desk: true,
          enabled: true,
        },
        {
          id: retiredId,
          city: CITY,
          publisher: "pol",
          name: "obsolete",
          title: "Obsolete",
          version: "0.1.0",
          listing: "bafkreiretired",
          code: "",
          grants: {},
          services: [],
          byDefault: true,
          icon: "a-sheet",
          color: "blue",
          for: [],
          desk: true,
          enabled: true,
        },
      ],
      removed: [],
      wanted: [],
      chosen: {},
    }),
  );

  const shipped = [
    {
      name: "events",
      title: "Events",
      summary: "City events",
      version: "0.2.0",
      category: "活动",
      icon: "p-theatre",
      color: "rose",
      default: true,
      for: [] as const,
      desk: true,
      cid: "bafkreinew",
      grants: { keys: { types: ["ev/event", "ev/edit"] } },
      services: ["geo"],
      optional: ["geo"],
      fills: ["card"],
      hasTile: true,
    },
  ];

  let mountCount = 0;
  const profile: Profile = {
    name: "test-shipped-reconcile",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [{ op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "pol.apps.reconcile", shipped } } }],
      },
    ],
  };

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events": async () => ({
        name: "events",
        apply(ctx: Context) {
          mountCount += 1;
          ctx.provide("model.events", { sources: { events: cell(["ok"]) } });
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const catalog = apps.catalog();
  expect(catalog.listings.map((l) => l.name)).toEqual(["events"]);
  expect(catalog.defaults.has(eventsId)).toBe(true);
  expect(catalog.optional.get("bafkreinew")).toEqual(["geo"]);

  expect(apps.installed(retiredId)).toBeUndefined();
  expect(apps.installed(eventsId)).toMatchObject({
    listing: "bafkreinew",
    title: "Events",
    version: "0.2.0",
    grants: { keys: { types: ["ev/event", "ev/edit"] } },
    fills: ["card"],
    hasTile: true,
  });
  expect(running.loader.store[`app-${eventsId}`]?.options.intercept).toEqual({ keys: { types: ["ev/event", "ev/edit"] } });
  expect(mountCount).toBe(1);
});
