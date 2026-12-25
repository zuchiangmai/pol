import { cell, derive } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { appId, type ShippedEntry } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import type { AppsService } from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

function shippedOf(name: string, version: string, cid: string, extra: Partial<ShippedEntry> = {}): ShippedEntry {
  return {
    name,
    title: name,
    summary: `${name} summary`,
    version,
    category: "活动",
    icon: "p-theatre",
    color: "rose",
    default: true,
    for: [],
    desk: true,
    cid,
    grants: {},
    services: [],
    ...extra,
  };
}

function makeLayout(initial: { activePanelId: string | null; app: string | null; path: string }) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    plugin: {
      name: "layout",
      apply(ctx: Context) {
        ctx.provide("layout", {
          panelInfo: {
            getSnapshot: () => snapshot,
            subscribe: (fn: () => void) => {
              listeners.add(fn);
              return () => listeners.delete(fn);
            },
          },
        });
      },
    },
    navigate(next: { activePanelId: string | null; app: string | null; path: string }) {
      snapshot = next;
      for (const listener of listeners) listener();
    },
  };
}

function readModelRev(ctx: Context, name: string): number | undefined {
  const model = ctx.get(`model.${name}`, false) as { sources?: { rev?: { getSnapshot(): number } } } | undefined;
  return model?.sources?.rev?.getSnapshot();
}

test("syncCatalog hot-swaps updated built-in plugins in place and preserves downstream domain dependents", async () => {
  let eventsRev = 1;
  let eventsUnmounts = 0;
  let eventsClientRev = 0;
  let plazaObservedRev = 0;

  const eventsV1 = shippedOf("events", "1.0.0", "cid-events-v1");
  const eventsV2 = shippedOf("events", "2.0.0", "cid-events-v2", { grants: { keys: { types: ["ev/event"] } } });
  const plazaV1 = shippedOf("plaza", "1.0.0", "cid-plaza-v1");

  const profile: Profile = {
    name: "test-hot-swap",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [{ op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "", shipped: [eventsV1, plazaV1] } } }],
      },
    ],
  };

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events": async () => {
        const rev = eventsRev;
        return {
          name: "events",
          apply(ctx: Context) {
            const revCell = cell(rev);
            ctx.provide("model.events", { sources: { rev: revCell } });
            ctx.provide("domain.events", { rev: derive([revCell], (v) => v) });
            ctx.effect(() => () => {
              eventsUnmounts += 1;
            });
          },
        };
      },
      "@pol-market/events/client": async () => {
        const rev = eventsRev;
        return {
          name: "events-ui",
          inject: ["model.events"],
          apply() {
            eventsClientRev = rev;
          },
        };
      },
      "@pol-market/plaza": async () => ({
        name: "plaza",
        inject: ["domain.events"],
        apply(ctx: Context) {
          const dom = (ctx as unknown as Record<string, { rev: { getSnapshot(): number } }>)["domain.events"];
          if (!dom) throw new Error("missing domain.events");
          plazaObservedRev = dom.rev.getSnapshot();
          ctx.provide("model.plaza", { sources: { eventsRev: cell(dom.rev.getSnapshot()) } });
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const catalog1 = apps.catalog();
  await apps.applyDefaults(CITY, catalog1.listings, catalog1.defaults);

  const eventsId = appId("pol", "events");
  expect(readModelRev(running.ctx, "events")).toBe(1);
  expect(eventsClientRev).toBe(1);
  expect(plazaObservedRev).toBe(1);

  eventsRev = 2;
  const swapped = await apps.syncCatalog([eventsV2, plazaV1]);
  expect(swapped).toEqual(["events"]);
  expect(eventsUnmounts).toBe(1);
  expect(readModelRev(running.ctx, "events")).toBe(2);
  expect(eventsClientRev).toBe(2);
  expect(plazaObservedRev).toBe(2);
  expect(apps.installed(eventsId)).toMatchObject({
    version: "2.0.0",
    listing: "cid-events-v2",
    grants: { keys: { types: ["ev/event"] } },
  });
});

test("syncCatalog defers hot-swap while user is busy on the app's active route and flushes on navigation away or idle flush", async () => {
  let eventsRev = 1;
  const eventsId = appId("pol", "events");
  const layout = makeLayout({ activePanelId: "events.main", app: eventsId, path: "/events/new" });

  const eventsV1 = shippedOf("events", "1.0.0", "cid-events-v1");
  const eventsV2 = shippedOf("events", "2.0.0", "cid-events-v2");
  const eventsV3 = shippedOf("events", "3.0.0", "cid-events-v3");

  const profile: Profile = {
    name: "test-hot-swap-defer",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "layout", name: "@test/layout" } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "", shipped: [eventsV1] } } },
        ],
      },
    ],
  };

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@test/layout": async () => layout.plugin,
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events": async () => {
        const rev = eventsRev;
        return {
          name: "events",
          apply(ctx: Context) {
            ctx.provide("model.events", { sources: { rev: cell(rev) } });
          },
        };
      },
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const catalog1 = apps.catalog();
  await apps.applyDefaults(CITY, catalog1.listings, catalog1.defaults);
  expect(readModelRev(running.ctx, "events")).toBe(1);

  eventsRev = 2;
  expect(await apps.syncCatalog([eventsV2], { isBusy: () => true })).toEqual([]);
  expect(readModelRev(running.ctx, "events")).toBe(1);
  expect(await apps.flushHotSwaps({ isBusy: () => true })).toEqual([]);
  expect(readModelRev(running.ctx, "events")).toBe(1);

  layout.navigate({ activePanelId: "shell.settings", app: null, path: "/settings" });
  await new Promise((r) => setTimeout(r, 30));
  expect(readModelRev(running.ctx, "events")).toBe(2);

  layout.navigate({ activePanelId: "events.main", app: eventsId, path: "/events/new" });
  eventsRev = 3;
  expect(await apps.syncCatalog([eventsV3], { isBusy: () => true })).toEqual([]);
  expect(readModelRev(running.ctx, "events")).toBe(2);
  expect(await apps.flushHotSwaps({ isBusy: () => false })).toEqual(["events"]);
  expect(readModelRev(running.ctx, "events")).toBe(3);
});

test("syncCatalog rolls back to previous version when remounting the updated plugin fails and retires removed built-ins", async () => {
  let eventsRev = 1;
  let failNext = false;
  const eventsId = appId("pol", "events");
  const clockId = appId("pol", "clock");

  const eventsV1 = shippedOf("events", "1.0.0", "cid-events-v1");
  const eventsV2 = shippedOf("events", "2.0.0", "cid-events-v2");
  const clockV1 = shippedOf("clock", "1.0.0", "cid-clock-v1");

  const profile: Profile = {
    name: "test-hot-swap-rollback",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [{ op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "", shipped: [eventsV1, clockV1] } } }],
      },
    ],
  };

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol-market/events": async () => {
        if (failNext) {
          failNext = false;
          eventsRev = 1;
          throw new Error("broken v2 bundle");
        }
        const rev = eventsRev;
        return {
          name: "events",
          apply(ctx: Context) {
            ctx.provide("model.events", { sources: { rev: cell(rev) } });
          },
        };
      },
      "@pol-market/clock": async () => ({
        name: "clock",
        apply(ctx: Context) {
          ctx.provide("model.clock", { sources: {} });
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const catalog1 = apps.catalog();
  await apps.applyDefaults(CITY, catalog1.listings, catalog1.defaults);
  expect(readModelRev(running.ctx, "events")).toBe(1);
  expect(apps.installed(clockId)).toBeDefined();

  failNext = true;
  eventsRev = 2;
  const swapped = await apps.syncCatalog([eventsV2]);
  expect(swapped).toEqual([]);
  expect(apps.installed(clockId)).toBeUndefined();
  expect(apps.installed(eventsId)).toMatchObject({
    version: "1.0.0",
    listing: "cid-events-v1",
    error: undefined,
  });
  expect(readModelRev(running.ctx, "events")).toBe(1);
});
