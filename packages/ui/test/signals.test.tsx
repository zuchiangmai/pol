// @vitest-environment happy-dom

import { cell, type Source, type Tile } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { tilesOf } from "../src/index.ts";
import * as renderer from "../src/renderer.ts";
import { type AppSignal, signalled, tileSignalOf } from "../src/tile.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;
let tileOf: (name: string) => Source<AppSignal | undefined>;

beforeEach(async () => {
  root = new Context();
  await root.use(renderer);
  await root.use(locale);
  await framed(root);
  tileOf = tilesOf(root);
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
  tileOf("curate").subscribe(() => {
    told += 1;
  });
  expect(tileOf("curate").getSnapshot()).toBeUndefined();
  const said = cell<Tile>({ waiting: 2, label: "2 场待审核" });
  const app = root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.curate", { sources: {}, tile: said }) }, "curate"));
  await app;
  expect(tileOf("curate").getSnapshot()).toEqual({ waiting: 2, label: "2 场待审核", unread: false });
  expect(told).toBe(1);
  said.set({ unread: true });
  expect(tileOf("curate").getSnapshot()).toEqual({ waiting: 0, label: "", unread: true });

  await app.dispose();
  await vi.waitFor(() => expect(tileOf("curate").getSnapshot()).toBeUndefined());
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
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.events", { sources: {}, tile }) }, "events"));
  expect(reads).toBe(0);

  const stop = tileOf("events").subscribe(() => {});
  expect(reads).toBeGreaterThan(0);
  expect(tileOf("events").getSnapshot()).toEqual({ waiting: 1, label: "1 人待审批", unread: false });

  stop();
  const after = reads;
  said.set({ waiting: 3, label: "3 人待审批" });
  expect(reads).toBe(after);
  expect(tileOf("events").getSnapshot()).toBeUndefined();

  tileOf("events").subscribe(() => {});
  expect(tileOf("events").getSnapshot()).toEqual({ waiting: 3, label: "3 人待审批", unread: false });
});

test("updating one watched app tile notifies its own subscriber once without waking sibling tile subscribers", async () => {
  const saidA = cell<Tile>({ waiting: 1, label: "初值" });
  const saidB = cell<Tile>({ waiting: 2, label: "两项" });
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.alpha", { sources: {}, tile: saidA }) }, "alpha"));
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.beta", { sources: {}, tile: saidB }) }, "beta"));

  let wakesA = 0;
  let wakesB = 0;
  const stopA = tileOf("alpha").subscribe(() => {
    wakesA += 1;
  });
  const stopB = tileOf("beta").subscribe(() => {
    wakesB += 1;
  });
  const snapB = tileOf("beta").getSnapshot();
  wakesA = 0;
  wakesB = 0;

  saidA.set({ waiting: 4, label: "待办", unread: true });

  expect(tileOf("alpha").getSnapshot()).toEqual({ waiting: 4, label: "待办", unread: true });
  expect(wakesA).toBe(1);
  expect(wakesB).toBe(0);
  expect(tileOf("beta").getSnapshot()).toBe(snapB);

  saidA.set({ waiting: 4, label: "待办", unread: true });
  expect(wakesA).toBe(1);

  stopA();
  stopB();
});

test("a Workshop tile follows the installed model and detaches when that app is removed", () => {
  const id = "dfbmtmog3yrdofxtudb6tcyzyx";
  const tile = cell<Tile>({ waiting: 4 });
  const model = { sources: {}, tile };
  let active = false;
  root.provide("apps", { list: () => [], modelOf: (key: string) => (active && key === id ? model : undefined) });
  const source = tileOf(id);
  const off = source.subscribe(() => {});
  expect(source.getSnapshot()).toBeUndefined();
  active = true;
  root.emit("apps/model", id);
  expect(source.getSnapshot()?.waiting).toBe(4);
  tile.set({ waiting: 9 });
  expect(source.getSnapshot()?.waiting).toBe(9);
  active = false;
  root.emit("apps/model", id);
  tile.set({ waiting: 10 });
  expect(source.getSnapshot()).toBeUndefined();
  off();
});
