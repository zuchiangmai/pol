// @vitest-environment happy-dom
//
// What an app says on its desktop tile: its model's tile (app-kit Model.tile),
// kept by the React layer under the app's name as the source the root's
// useTile reads, told to whoever watches, and gone when the app unloads.

import { cell, type Tile } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UiService } from "../src/index.ts";
import * as renderer from "../src/renderer.ts";
import { signalled, tileSignalOf } from "../src/tile.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await framed(root);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

test("a count that is no count is none, a long line is cut, and saying the same again changes nothing", () => {
  expect(signalled(undefined, { waiting: -2, label: "x" })).toEqual({ waiting: 0, label: "", unread: false });
  expect(signalled(undefined, { waiting: Number.NaN })).toEqual({ waiting: 0, label: "", unread: false });
  expect(signalled(undefined, { waiting: 2.7 })).toEqual({ waiting: 2, label: "", unread: false });
  expect(signalled(undefined, { waiting: 33, label: "33 场待审核，还有更多更多更多更多更多的字" })).toEqual({
    waiting: 33,
    label: "33 场待审核，还有更多更多更多更多更多",
    unread: false,
  });
  const was = signalled(undefined, { unread: true });
  expect(signalled(was, { waiting: 5, label: "待办" })).toEqual({ waiting: 5, label: "待办", unread: true });
  expect(signalled(was, { unread: false })).toEqual({ waiting: 0, label: "", unread: false });
  expect(tileSignalOf({ waiting: 4, label: "待办", unread: true })).toEqual({ waiting: 4, label: "待办", unread: true });
  expect(tileSignalOf({ waiting: -1, label: "忽略", unread: false })).toEqual({ waiting: 0, label: "", unread: false });
});

test("an app whose model has a tile says on it what the model says, told to whoever watches; unloaded, it says nothing", async () => {
  let told = 0;
  root.ui.tile("curate").subscribe(() => {
    told += 1;
  });
  expect(root.ui.tile("curate").getSnapshot()).toBeUndefined();
  const said = cell<Tile>({ waiting: 2, label: "2 场待审核" });
  const app = root.plugin(
    guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("curate", { sources: {}, tile: said }) }, "curate"),
  );
  await app;
  expect(root.ui.tile("curate").getSnapshot()).toEqual({ waiting: 2, label: "2 场待审核", unread: false });
  expect(told).toBe(1);
  said.set({ unread: true });
  expect(root.ui.tile("curate").getSnapshot()).toEqual({ waiting: 0, label: "", unread: true });

  await app.dispose();
  await vi.waitFor(() => expect(root.ui.tile("curate").getSnapshot()).toBeUndefined());
});

test("an app's tile is not read until something watches it, and is let go when nothing does", async () => {
  let reads = 0;
  const said = cell<Tile>({ waiting: 1, label: "1 人待审批" });
  const tile = {
    getSnapshot: () => {
      reads += 1;
      return said.getSnapshot();
    },
    subscribe: (listener: () => void) => {
      reads += 1;
      return said.subscribe(listener);
    },
  };
  await root.plugin(
    guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("events", { sources: {}, tile }) }, "events"),
  );
  expect(reads).toBe(0);

  const stop = root.ui.tile("events").subscribe(() => {});
  expect(reads).toBeGreaterThan(0);
  expect(root.ui.tile("events").getSnapshot()).toEqual({ waiting: 1, label: "1 人待审批", unread: false });

  stop();
  const after = reads;
  said.set({ waiting: 3, label: "3 人待审批" });
  expect(reads).toBe(after);
  expect(root.ui.tile("events").getSnapshot()).toBeUndefined();

  root.ui.tile("events").subscribe(() => {});
  expect(root.ui.tile("events").getSnapshot()).toEqual({ waiting: 3, label: "3 人待审批", unread: false });
});

test("updating one watched app tile notifies its own subscriber once without waking sibling tile subscribers", async () => {
  const saidA = cell<Tile>({ waiting: 1, label: "初值" });
  const saidB = cell<Tile>({ waiting: 2, label: "两项" });
  await root.plugin(
    guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("alpha", { sources: {}, tile: saidA }) }, "alpha"),
  );
  await root.plugin(
    guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("beta", { sources: {}, tile: saidB }) }, "beta"),
  );

  let wakesA = 0;
  let wakesB = 0;
  const stopA = root.ui.tile("alpha").subscribe(() => {
    wakesA += 1;
  });
  const stopB = root.ui.tile("beta").subscribe(() => {
    wakesB += 1;
  });
  const snapB = root.ui.tile("beta").getSnapshot();
  wakesA = 0;
  wakesB = 0;

  saidA.set({ waiting: 4, label: "待办", unread: true });

  expect(root.ui.tile("alpha").getSnapshot()).toEqual({ waiting: 4, label: "待办", unread: true });
  expect(wakesA).toBe(1);
  expect(wakesB).toBe(0);
  expect(root.ui.tile("beta").getSnapshot()).toBe(snapB);

  saidA.set({ waiting: 4, label: "待办", unread: true });
  expect(wakesA).toBe(1);

  stopA();
  stopB();
});
