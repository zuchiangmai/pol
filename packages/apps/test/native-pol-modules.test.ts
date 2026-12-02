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
