// The apps pol no longer ships (apps.ts retire, zumind 0168). pol's catalogue,
// as the page serves it, stops listing an app pol published (友人 and 睡眠 on
// 2026-11-21, then 黑客松 and 助手); a device that has it, as a city default or as the person's
// choice, takes it off when the workshop next reads the catalogue: its row and
// its interface's go and it is not in the list the desktop draws its tiles
// from. That is no choice of the person's, so nothing goes to their other
// devices; a start afterwards does not bring it back, and a catalogue that
// lists it again does. A resident's app with the same name stays. Booted
// through the loader with the device's module table.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type App, boot, type Profile } from "@pol/boot";
import { appId, type Listing } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppsService } from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const RESIDENT = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const FRIENDS = appId("pol", "friends");
const SLEEP = appId("pol", "sleep");
const EVENTS = appId("pol", "events");
const THEIRS = appId(RESIDENT, "friends");

const profile: Profile = {
  name: "test-device",
  kind: "device",
  layers: [
    {
      source: "test",
      patches: [
        { op: "insert", row: { id: "apps", name: "@pol/apps" } },
        { op: "insert", row: { id: "views", name: "@pol/views" } },
      ],
    },
  ],
};

/** A listing whose app hands the page a model when pol published it; a resident's app may not, and hands nothing. */
function listing(publisher: string, name: string): Listing {
  const apply = publisher === "pol" ? `ctx.views.show("${name}", { sources: {} });` : "";
  return {
    id: appId(publisher, name),
    cid: `cid-${publisher}-${name}`,
    publisher,
    name,
    title: name,
    summary: "",
    version: "0.1.0",
    notes: "",
    code: `(require) => ({ name: "${name}", inject: ["views"], apply(ctx) { ${apply} } })`,
    grants: {},
    services: [],
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  };
}

// The roster keeps itself in localStorage: one storage for every start in a test, as a browser keeps it.
let kept = new Map<string, string>();
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
});

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

/** A device whose page has 睡眠's interface, as the page had it before 睡眠 went. */
async function start(): Promise<{ apps: AppsService; running: App; seen: { up: number; down: number }; chosen: () => number }> {
  await stop?.();
  const seen = { up: 0, down: 0 };
  const client = {
    inject: ["model.sleep"],
    apply(ctx: Context) {
      seen.up += 1;
      ctx.effect(() => () => {
        seen.down += 1;
      });
    },
  };
  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
      "@pol/views": async () => (await import("@pol/views")).ViewService,
      "@pol-market/sleep/client": async () => client,
    },
  });
  stop = running.dispose;
  await running.loader.await();
  let choices = 0;
  running.ctx.on("apps/chosen", () => {
    choices++;
  });
  return { apps: running.ctx.get("apps") as AppsService, running, seen, chosen: () => choices };
}

/** 友人 and 活动 as city defaults, 睡眠 installed by the person, and a resident's app also called friends. */
async function installed(apps: AppsService, running: App): Promise<void> {
  await apps.applyDefaults(CITY, [listing("pol", "friends"), listing("pol", "events")], new Set([FRIENDS, EVENTS]));
  await apps.install(listing("pol", "sleep"), CITY, {});
  await apps.install(listing(RESIDENT, "friends"), CITY, {});
  await running.loader.await();
}

test("an app pol no longer ships goes from the device with its interface, as no choice of the person's; a resident's of the same name stays", async () => {
  const { apps, running, seen, chosen } = await start();
  await installed(apps, running);
  expect(apps.list().map((a) => [a.name, a.publisher, a.byDefault, a.error])).toEqual([
    ["friends", "pol", true, undefined],
    ["events", "pol", true, undefined],
    ["sleep", "pol", false, undefined],
    ["friends", RESIDENT, false, undefined],
  ]);
  expect(running.loader.store[`app-${SLEEP}-ui`]).toBeDefined();
  expect(seen).toEqual({ up: 1, down: 0 });
  const choices = apps.choices();
  const said = chosen();

  // pol's catalogue lists 活动 and no longer 友人 or 睡眠.
  apps.retire(new Set([EVENTS]));
  await running.loader.await();

  expect(apps.list().map((a) => [a.name, a.publisher])).toEqual([
    ["events", "pol"],
    ["friends", RESIDENT],
  ]);
  for (const id of [FRIENDS, SLEEP]) {
    expect(apps.installed(id)).toBeUndefined();
    expect(running.loader.store[`app-${id}`]).toBeUndefined();
    expect(running.loader.store[`app-${id}-ui`]).toBeUndefined();
  }
  // 睡眠's interface stopped with its model.
  expect(seen).toEqual({ up: 1, down: 1 });
  expect(running.loader.store[`app-${EVENTS}`]?.innerFiber).toBeDefined();
  expect(running.loader.store[`app-${THEIRS}`]?.innerFiber).toBeDefined();
  // Not the person's choice: nothing is kept for it, and nothing is said to their other devices.
  expect(apps.choices()).toEqual(choices);
  expect(chosen()).toBe(said);

  // The same catalogue read again changes nothing.
  apps.retire(new Set([EVENTS]));
  expect(apps.list()).toHaveLength(2);
});

test("a start after it does not bring it back; a catalogue that lists it again does, as it was", async () => {
  const first = await start();
  await installed(first.apps, first.running);
  first.apps.retire(new Set([EVENTS]));

  // The page starts again on the same storage, with no network: neither row comes up.
  const again = await start();
  expect(again.apps.list().map((a) => a.name)).toEqual(["events", "friends"]);
  expect(again.running.loader.store[`app-${FRIENDS}`]).toBeUndefined();
  expect(again.running.loader.store[`app-${SLEEP}`]).toBeUndefined();
  expect(again.running.loader.store[`app-${SLEEP}-ui`]).toBeUndefined();
  expect(again.seen.up).toBe(0);

  // Should pol ship them again: 友人 comes back as the city's default (it was not marked as taken off), 睡眠 as the person's.
  await again.apps.applyDefaults(CITY, [listing("pol", "friends"), listing("pol", "sleep")], new Set([FRIENDS]));
  await again.running.loader.await();
  expect(again.apps.installed(FRIENDS)).toMatchObject({ byDefault: true, error: undefined });
  expect(again.apps.installed(SLEEP)).toMatchObject({ byDefault: false, error: undefined });
  expect(again.seen.up).toBe(1);
});

test("黑客松 and 助手 are not in the catalogue the page builds from market/, and go from a device that has them", async () => {
  // What build:market lists (scripts/build-market.ts): the short name in each market/ folder's package.json.
  const market = join(import.meta.dirname, "..", "..", "..", "market");
  const shipped = readdirSync(market, { withFileTypes: true }).flatMap((d) => {
    try {
      return [(JSON.parse(readFileSync(join(market, d.name, "package.json"), "utf8")) as { pol: { name: string } }).pol.name];
    } catch {
      return [];
    }
  });
  expect(shipped).toContain("events");
  expect(shipped).toContain("podcast");
  for (const name of ["hack", "aide"]) expect(shipped).not.toContain(name);

  // As before pol stopped shipping them: 黑客松 and 活动 as city defaults, 助手 and 播客 installed by the person.
  const { apps, running, chosen } = await start();
  await apps.applyDefaults(CITY, [listing("pol", "hack"), listing("pol", "events")], new Set([appId("pol", "hack"), EVENTS]));
  await apps.install(listing("pol", "aide"), CITY, {});
  await apps.install(listing("pol", "podcast"), CITY, {});
  await running.loader.await();
  const choices = apps.choices();
  const said = chosen();

  apps.retire(new Set(shipped.map((name) => appId("pol", name))));
  await running.loader.await();
  expect(apps.list().map((a) => a.name)).toEqual(["events", "podcast"]);
  for (const name of ["hack", "aide"]) expect(running.loader.store[`app-${appId("pol", name)}`]).toBeUndefined();
  expect(running.loader.store[`app-${appId("pol", "podcast")}`]).toBeDefined();
  expect(apps.choices()).toEqual(choices);
  expect(chosen()).toBe(said);
});
