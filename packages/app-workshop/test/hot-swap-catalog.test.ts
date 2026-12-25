import { cell, unwrapOutcome } from "@pol/app-kit";
import type { AppsService } from "@pol/apps";
import { boot, type Profile } from "@pol/boot";
import { appId, type ShippedEntry } from "@pol/contract/market";
import type { ProjectionSource, ProjectionUnit } from "@pol/contract/projection";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import type { WorkshopModel } from "../src/model.ts";

const HOME = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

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
    category: "Events",
    icon: "a-cal",
    color: "blue",
    default: false,
    for: [],
    desk: true,
    cid,
    grants: {},
    services: [],
    ...extra,
  };
}

function makeStubServices() {
  return {
    name: "test-env",
    apply(ctx: Context) {
      ctx.provide("store", {
        query: async () => [],
        localQuery: async () => [],
        want: async () => {},
        write: async () => ({ cid: "cid-w" }),
        remove: async () => {},
        verify: async () => true,
      });
      ctx.provide("projections", {
        register<S, V>(unit: ProjectionUnit<S, V>): ProjectionSource<V> {
          const value = cell(unit.view(unit.init()));
          const status = cell({ ready: true, syncing: false, stale: false, error: undefined });
          return {
            getSnapshot: () => value.getSnapshot(),
            subscribe: (fn: () => void) => value.subscribe(fn),
            status,
            settled: async () => {},
            dispose: () => {},
          };
        },
      });
      ctx.provide("services", {
        list: () => [],
      });
    },
  };
}

test("workshop syncs live shipped catalog across syncCatalog hot-swaps without stale errors or false retirement", async () => {
  const eventsV1 = shippedOf("events", "1.0.0", "cid-events-v1", { default: true });
  const eventsV2 = shippedOf("events", "1.1.0", "cid-events-v2", { default: true });
  const pollV1 = shippedOf("poll", "1.0.0", "cid-poll-v1", { default: false });

  const profile: Profile = {
    name: "test-workshop-hot-swap",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "env", name: "@test/env" } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "", shipped: [eventsV1] } } },
          { op: "insert", row: { id: "app-workshop", name: "@pol/app-workshop", config: { city: HOME, label: "ZuChiangMai" } } },
        ],
      },
    ],
  };

  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@test/env": async () => makeStubServices(),
      "@pol/apps": async () => (await import("@pol/apps")).AppsService,
      "@pol/apps/files": async () => ({
        prefetch: async () => {},
        remove: async () => {},
      }),
      "@pol/app-workshop": async () => await import("../src/index.ts"),
      "@pol-market/events": async () => ({
        name: "events",
        apply(ctx: Context) {
          ctx.provide("model.events", { sources: {} });
        },
      }),
      "@pol-market/poll": async () => ({
        name: "poll",
        apply(ctx: Context) {
          ctx.provide("model.poll", { sources: {} });
        },
      }),
    },
  });
  stop = running.dispose;
  await running.loader.await();

  const apps = running.ctx.get("apps") as AppsService;
  const workshop = running.ctx.get("model.workshop") as WorkshopModel;

  await workshop.open();
  expect(workshop.sources.market.getSnapshot().error).toBeUndefined();
  expect(apps.installed(appId("pol", "events"))).toMatchObject({ version: "1.0.0", listing: "cid-events-v1" });

  await apps.syncCatalog([eventsV2, pollV1]);
  await workshop.open();

  const afterSwap = workshop.sources.market.getSnapshot();
  expect(afterSwap.error).toBeUndefined();
  expect(afterSwap.listings.find((l) => l.name === "events")).toMatchObject({ version: "1.1.0", cid: "cid-events-v2" });
  expect(afterSwap.listings.find((l) => l.name === "poll")).toMatchObject({ version: "1.0.0", cid: "cid-poll-v1" });

  const pollId = appId("pol", "poll");
  await unwrapOutcome(workshop.commands.install.run({ app: pollId }));
  expect(apps.installed(pollId)).toMatchObject({ version: "1.0.0", listing: "cid-poll-v1", error: undefined });

  await workshop.open();
  expect(workshop.sources.market.getSnapshot().error).toBeUndefined();
  expect(apps.installed(pollId)).toMatchObject({ version: "1.0.0", listing: "cid-poll-v1", error: undefined });
});
