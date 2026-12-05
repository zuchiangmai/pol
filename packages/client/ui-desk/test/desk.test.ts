import { cell } from "@pol/app-kit/source";
import type { AppStatus } from "@pol/apps";
import { v } from "@pol/contract/view";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { choicesOf, HOME_APPS, looksOf, widgetsOf } from "../src/desk.ts";
import type { WidgetOffer, WidgetOption } from "../src/model.ts";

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

  root.emit("apps/changed");
  expect(told).toBe(0);
  expect(looks.getSnapshot()).toBe(first);

  apps = [status("events"), status("clock", { icon: "a-clock", color: "teal", for: ["coordinator"], error: "did not load" })];
  root.emit("apps/changed");
  expect(told).toBe(1);
  const second = looks.getSnapshot();
  expect(second.events).toBe(first.events);
  expect(second.clock).not.toBe(first.clock);
  expect(second.clock?.error).toBe("did not load");

  apps = [status("events")];
  root.emit("apps/changed");
  expect(Object.keys(looks.getSnapshot())).toEqual(["events"]);
});

test("the options of the widgets that may be set are read again when the widgets change and when one's app has others, and no longer once the desktop goes", async () => {
  root = new Context();
  const topics = cell<readonly WidgetOption[]>([{ value: "all", label: "全城" }]);
  const plain: WidgetOffer = { id: "events/today", app: "events", name: "今天", order: 0, shape: "small", what: () => "" };
  const set: WidgetOffer = { ...plain, id: "archive/latest", app: "archive", choose: { question: () => "放哪个专题", options: topics } };
  const offers = cell<readonly WidgetOffer[]>([plain]);
  const choices = choicesOf(root, offers);
  expect(choices.getSnapshot()).toEqual({});

  offers.set([plain, set]);
  expect(choices.getSnapshot()).toEqual({ "archive/latest": [{ value: "all", label: "全城" }] });
  const was = choices.getSnapshot();
  offers.set([set, plain]);
  expect(choices.getSnapshot()).toBe(was);

  topics.set([...topics.getSnapshot(), { value: "topic-1", label: "共享厨房", note: "3 件" }]);
  expect(choices.getSnapshot()["archive/latest"]?.map((one) => one.value)).toEqual(["all", "topic-1"]);

  await root.fiber.dispose();
  topics.set([]);
  expect(choices.getSnapshot()["archive/latest"]).toHaveLength(2);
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
  expect(widgets.source.getSnapshot()).toEqual([]);

  shown = true;
  widgets.read();
  expect(widgets.source.getSnapshot()).toEqual([{ key: "weather#0", plugin: "weather", view: v("p", {}, "晴") }]);

  word = "雨";
  root.views.refresh();
  expect(widgets.source.getSnapshot()).toEqual([{ key: "weather#0", plugin: "weather", view: v("p", {}, "雨") }]);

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
