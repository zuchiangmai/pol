import { cell } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { appId, type ShippedEntry } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import type { AppsService } from "../src/index.ts";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

function readOnly<T>(initial: T) {
  const state = cell(initial);
  return {
    getSnapshot: () => state.getSnapshot(),
    subscribe: (listener: () => void) => state.subscribe(listener),
  };
}

function shipped(name: string): ShippedEntry {
  return {
    name,
    title: name,
    summary: `${name} summary`,
    version: "0.1.0",
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    default: true,
    for: [],
    desk: true,
    cid: `cid-${name}`,
    grants: {},
    services: [],
  };
}

test("lazy mode skips eager app boot and activateTarget mounts only the target plus required domain.* dependencies", async () => {
  const loaded: string[] = [];
  const modules = {
    ...deviceModules,
    "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
    "@pol/views": async () => (await import("@pol/views")).ViewService,
    "@pol-market/events": async () => ({
      name: "events",
      apply(ctx: Context) {
        loaded.push("events");
        ctx.provide("model.events", { sources: {} });
        ctx.provide("domain.events", { calendar: readOnly({ ready: true, happenings: [] }) });
      },
    }),
    "@pol-market/digest": async () => ({
      name: "digest",
      inject: { required: ["domain.events"], optional: ["domain.archive"] },
      apply(ctx: Context) {
        loaded.push("digest");
        ctx.provide("model.digest", { sources: {} });
      },
    }),
    "@pol-market/archive": async () => ({
      name: "archive",
      apply(ctx: Context) {
        loaded.push("archive");
        ctx.provide("model.archive", { sources: {} });
        ctx.provide("domain.archive", { archive: readOnly([]) });
      },
    }),
    "@pol-market/unrelated": async () => ({
      name: "unrelated",
      apply(ctx: Context) {
        loaded.push("unrelated");
        ctx.provide("model.unrelated", { sources: {} });
      },
    }),
  };

  const profile: Profile = {
    name: "scoped-lazy",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          {
            op: "insert",
            row: {
              id: "apps",
              name: "@pol/apps",
              config: {
                key: "",
                lazy: true,
                shipped: [shipped("events"), shipped("digest"), shipped("archive"), shipped("unrelated")],
              },
            },
          },
        ],
      },
    ],
  };

  const running = await boot(profile, [], { modules });
  stop = running.dispose;
  await running.loader.await();
  expect(loaded).toEqual([]);

  const apps = running.ctx.get("apps") as AppsService;
  const status = await apps.activateTarget("digest");
  expect(status?.name).toBe("digest");
  expect(status?.error).toBeUndefined();
  expect(loaded).toEqual(["events", "digest"]);
  expect(running.ctx.get("model.digest")).toBeDefined();
  expect(running.ctx.get("domain.events")).toBeDefined();
  expect(running.ctx.get("model.archive")).toBeUndefined();
  expect(running.ctx.get("model.unrelated")).toBeUndefined();
  expect(running.loader.store[`app-${appId("pol", "unrelated")}`]).toBeUndefined();
});

test("activateTarget optionally includes optional domain.* dependencies when requested", async () => {
  const loaded: string[] = [];
  const modules = {
    ...deviceModules,
    "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
    "@pol/views": async () => (await import("@pol/views")).ViewService,
    "@pol-market/events": async () => ({
      name: "events",
      apply(ctx: Context) {
        loaded.push("events");
        ctx.provide("model.events", { sources: {} });
        ctx.provide("domain.events", { calendar: readOnly({ ready: true, happenings: [] }) });
      },
    }),
    "@pol-market/bulletin": async () => ({
      name: "bulletin",
      inject: { required: [], optional: ["domain.events"] },
      apply(ctx: Context) {
        loaded.push("bulletin");
        ctx.provide("model.bulletin", { sources: {} });
      },
    }),
  };

  const profile: Profile = {
    name: "scoped-opt",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          {
            op: "insert",
            row: {
              id: "apps",
              name: "@pol/apps",
              config: { key: "", lazy: true, shipped: [shipped("events"), shipped("bulletin")] },
            },
          },
        ],
      },
    ],
  };

  const running = await boot(profile, [], { modules });
  stop = running.dispose;
  const apps = running.ctx.get("apps") as AppsService;

  await apps.activateTarget("bulletin", { includeOptionalDomains: true });
  expect(loaded).toEqual(["events", "bulletin"]);
  expect(running.ctx.get("domain.events")).toBeDefined();
  expect(running.ctx.get("model.bulletin")).toBeDefined();
});

test("target config activates the single target app on init without starting sibling apps", async () => {
  const loaded: string[] = [];
  const modules = {
    ...deviceModules,
    "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
    "@pol/views": async () => (await import("@pol/views")).ViewService,
    "@pol-market/bulletin": async () => ({
      name: "bulletin",
      apply(ctx: Context) {
        loaded.push("bulletin");
        ctx.provide("model.bulletin", { sources: {} });
      },
    }),
    "@pol-market/other": async () => ({
      name: "other",
      apply(ctx: Context) {
        loaded.push("other");
        ctx.provide("model.other", { sources: {} });
      },
    }),
  };

  const profile: Profile = {
    name: "scoped-target",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          {
            op: "insert",
            row: {
              id: "apps",
              name: "@pol/apps",
              config: { key: "", target: "bulletin", shipped: [shipped("bulletin"), shipped("other")] },
            },
          },
        ],
      },
    ],
  };

  const running = await boot(profile, [], { modules });
  stop = running.dispose;
  const apps = running.ctx.get("apps") as AppsService;
  const status = await apps.activateTarget("bulletin");
  expect(status?.error).toBeUndefined();
  expect(loaded).toEqual(["bulletin"]);
  expect(running.ctx.get("model.bulletin")).toBeDefined();
  expect(running.ctx.get("model.other")).toBeUndefined();
});
