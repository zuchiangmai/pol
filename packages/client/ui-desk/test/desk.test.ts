// What the desktop reads beside the standard kit (src/desk.ts): how each
// installed app looks on its tile, kept object for object while it does not
// change; and what apps published by others draw into home.apps, drawn only
// while the desktop is shown, again when an app asks, and a tree the kernel
// does not draw as what is wrong with it. Both from this device alone.

import type { AppStatus } from "@pol/apps";
import { v } from "@pol/contract/view";
import { ViewService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { HOME_APPS, looksOf, widgetsOf } from "../src/desk.ts";

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
});

const status = (id: string, more: Partial<AppStatus> = {}): AppStatus =>
  ({
    id,
    name: id,
    title: id,
    publisher: "pol",
    byDefault: true,
    icon: "p-theatre",
    color: "rose",
    enabled: true,
    error: undefined,
    waiting: undefined,
    ...more,
  }) as AppStatus;

test("each app's look is read from the device's apps, and keeps its object while it does not change", () => {
  root = new Context();
  let apps = [status("events"), status("clock", { icon: "a-clock", color: "teal", for: ["coordinator"] })];
  root.provide("apps");
  root.set("apps", { list: () => apps });
  const looks = looksOf(root);
  const first = looks.getSnapshot();
  expect(first).toEqual({
    events: { icon: "p-theatre", color: "rose", error: undefined, for: [], desk: true },
    clock: { icon: "a-clock", color: "teal", error: undefined, for: ["coordinator"], desk: true },
  });
  let told = 0;
  looks.subscribe(() => told++);

  // Nothing changed: nothing is told, the same snapshot.
  root.emit("apps/changed");
  expect(told).toBe(0);
  expect(looks.getSnapshot()).toBe(first);

  // One app did not come up: its look is new, the other's is the same object.
  apps = [status("events"), status("clock", { icon: "a-clock", color: "teal", for: ["coordinator"], error: "did not load" })];
  root.emit("apps/changed");
  expect(told).toBe(1);
  const second = looks.getSnapshot();
  expect(second.events).toBe(first.events);
  expect(second.clock).not.toBe(first.clock);
  expect(second.clock?.error).toBe("did not load");

  // One removed: it is gone from the looks.
  apps = [status("events")];
  root.emit("apps/changed");
  expect(Object.keys(looks.getSnapshot())).toEqual(["events"]);
});

test("a listing that says nothing of its tile or whom it is for: a tile, for everyone", () => {
  root = new Context();
  root.provide("apps");
  root.set("apps", { list: () => [status("live", { desk: false }), status("old")] });
  expect(looksOf(root).getSnapshot()).toMatchObject({ live: { desk: false, for: [] }, old: { desk: true, for: [] } });
});

test("with no roster yet the looks are empty, and are read again when it comes and when the page starts listening", () => {
  root = new Context();
  const looks = looksOf(root);
  expect(looks.getSnapshot()).toEqual({});
  root.provide("apps");
  root.set("apps", { list: () => [status("events")] });
  looks.subscribe(() => {});
  expect(Object.keys(looks.getSnapshot())).toEqual(["events"]);
});

test("what apps draw into home.apps is drawn while the desktop is shown, again when an app asks, and a broken tree is said", async () => {
  root = new Context();
  await root.plugin(ViewService, { open: [HOME_APPS] });
  let shown = false;
  let word = "晴";
  const widgets = widgetsOf(
    root,
    () => shown,
    () => "https://city.example/",
  );
  await root.plugin({
    name: "weather",
    inject: ["views"],
    apply: (c: Context) => void c.views.register(HOME_APPS, () => v("p", {}, word)),
  });
  // Not shown: nothing is drawn, the apps' code is not run.
  expect(widgets.source.getSnapshot()).toEqual([]);

  shown = true;
  widgets.read();
  expect(widgets.source.getSnapshot()).toEqual([{ key: "weather#0", plugin: "weather", view: v("p", {}, "晴") }]);

  // The app asks to be drawn again.
  word = "雨";
  root.views.refresh();
  expect(widgets.source.getSnapshot()).toEqual([{ key: "weather#0", plugin: "weather", view: v("p", {}, "雨") }]);

  // A tree the kernel does not draw is drawn as what is wrong with it; the others are drawn as they are.
  await root.plugin({
    name: "broken",
    inject: ["views"],
    apply: (c: Context) => void c.views.register(HOME_APPS, () => v("script" as "p", {}, "x")),
  });
  const [weather, broken] = widgets.source.getSnapshot();
  expect(weather).toEqual({ key: "weather#0", plugin: "weather", view: v("p", {}, "雨") });
  expect(broken?.plugin).toBe("broken");
  expect(typeof broken?.view).toBe("string");
  expect(String(broken?.view)).toMatch(/^broken: /);
});

test("a drawing that says its tree changed as it is drawn is drawn twice, not forever", async () => {
  root = new Context();
  await root.plugin(ViewService, { open: [HOME_APPS] });
  let drawn = 0;
  await root.plugin({
    name: "restless",
    inject: ["views"],
    apply: (c: Context) =>
      void c.views.register(HOME_APPS, () => {
        drawn += 1;
        c.views.refresh();
        return v("p", {}, String(drawn));
      }),
  });
  const widgets = widgetsOf(
    root,
    () => true,
    () => "https://city.example/",
  );
  drawn = 0;
  widgets.read();
  expect(drawn).toBe(2);
});

test("an app that draws two parts into home.apps has each drawn as its own", async () => {
  root = new Context();
  await root.plugin(ViewService, { open: [HOME_APPS] });
  await root.plugin({
    name: "weather",
    inject: ["views"],
    apply: (c: Context) => {
      c.views.register(HOME_APPS, () => v("p", {}, "晴"));
      c.views.register(HOME_APPS, () => v("p", {}, "21°"));
    },
  });
  const widgets = widgetsOf(
    root,
    () => true,
    () => "https://city.example/",
  );
  widgets.read();
  expect(widgets.source.getSnapshot().map((w) => w.key)).toEqual(["weather#0", "weather#1"]);
});
