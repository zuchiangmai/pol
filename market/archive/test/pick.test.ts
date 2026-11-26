// Choosing several materials and adding them at once (src/client/lib/pick.ts):
// who is offered 选择, what a click and a Shift-click select in the wall's
// order, the 添加到… sheet's three groups, and how each place's checkbox stands
// for the blocks being added (ticked, a dash, empty; the event a block came
// from cannot be unticked).

import { expect, test } from "vitest";
import { canSelect, markOf, picked, placesOf, rangeOf } from "../src/client/lib/pick.ts";
import type { ArcConn, ArcDest, Block, BlockMay, Chan } from "../src/model.ts";

const ME = "did:zu:me";
const ADA = "did:zu:ada";
const SEE: BlockMay = { see: true, talk: true, share: false, open: false, hide: false, drop: false, mine: false };

const conn = (chan: string, block: string, by: string): ArcConn => ({ chan, block, by, at: 0, own: by === ME });

const block = (id: string, inside: readonly ArcConn[], more: Partial<Block> = {}): Block => ({
  id,
  ref: `${ME}~${id}`,
  by: ME,
  at: 0,
  kind: "text",
  title: id,
  body: "",
  url: "",
  pic: "",
  picType: "",
  desc: "",
  site: "",
  w: 0,
  h: 0,
  ups: 0,
  done: false,
  take: "",
  dur: 0,
  from: [],
  in: inside,
  state: "open",
  private: false,
  sharer: { by: ME },
  pending: false,
  may: SEE,
  inCity: true,
  ...more,
});

const chan = (id: string, kind: Chan["kind"], by: string, title = id): Chan => ({
  id,
  ref: `${by}~${id}`,
  kind,
  by,
  at: 0,
  updated: 0,
  title,
  about: "",
  status: kind === "event" ? "event" : kind === "set" ? "closed" : "open",
  city: "did:zu:city",
  list: [],
  in: [],
  pending: false,
  may: { add: true, file: false },
});

test("选择 is offered when something is on the wall and the person may add here or has somewhere to add to", () => {
  expect(canSelect({ cells: 3, add: true, dests: 0 })).toBe(true);
  expect(canSelect({ cells: 3, add: false, dests: 2 })).toBe(true);
  expect(canSelect({ cells: 3, add: false, dests: 0 })).toBe(false);
  // Nothing on the wall: no 选择.
  expect(canSelect({ cells: 0, add: true, dests: 2 })).toBe(false);
});

test("a range runs from the cell clicked last to this one in the wall's order, either way, both included", () => {
  const order = ["a", "b", "c", "d", "e"];
  expect(rangeOf(order, "b", "d")).toEqual(["b", "c", "d"]);
  expect(rangeOf(order, "d", "b")).toEqual(["b", "c", "d"]);
  expect(rangeOf(order, "c", "c")).toEqual(["c"]);
  // No cell clicked before, or one the wall no longer shows: just this one.
  expect(rangeOf(order, null, "c")).toEqual(["c"]);
  expect(rangeOf(order, "x", "c")).toEqual(["c"]);
  expect(rangeOf(order, "a", "x")).toEqual([]);
});

test("a click selects a cell or lets it go; a Shift-click adds the range and lets nothing go", () => {
  const order = ["a", "b", "c", "d", "e"];
  const one = picked(new Set(), order, null, "b", false);
  expect([...one]).toEqual(["b"]);
  expect([...picked(one, order, "b", "b", false)]).toEqual([]);
  // From b to e, in the wall's order; d was selected and stays.
  const range = picked(new Set(["b", "d"]), order, "b", "e", true);
  expect([...range].sort()).toEqual(["b", "c", "d", "e"]);
  // Backwards from e to a.
  expect([...picked(new Set(["e"]), order, "e", "a", true)].sort()).toEqual(["a", "b", "c", "d", "e"]);
  // A Shift-click with nothing clicked before is a click.
  expect([...picked(new Set(), order, null, "c", true)]).toEqual(["c"]);
  expect([...picked(new Set(["c"]), order, null, "c", true)]).toEqual([]);
});

test("the sheet lists where the person may add in three groups, each in the order of dests, and what was typed narrows them", () => {
  const ev1 = chan("ev1", "event", ADA, "开幕夜");
  const ev2 = chan("ev2", "event", ADA, "读书会");
  const own = chan("own", "channel", ME, "城史");
  const theirs = chan("theirs", "channel", ADA, "海报与视觉");
  const set = chan("set", "set", ADA, "精选");
  const mineToo = chan("mine2", "channel", ME, "读书摘录");
  const all = [ev1, ev2, own, theirs, set, mineToo];
  const dests: ArcDest[] = all.map((c) => ({
    id: c.id,
    kind: c.kind === "event" ? "event" : "topic",
    title: c.title,
    files: false,
    open: true,
  }));
  const w = { me: ME, dests, chans: new Map(all.map((c) => [c.id, c])) };
  const ids = (p: ReturnType<typeof placesOf>) => [p.mine.map((c) => c.id), p.events.map((c) => c.id), p.others.map((c) => c.id)];
  expect(ids(placesOf(w, ""))).toEqual([
    ["own", "mine2"],
    ["ev1", "ev2"],
    ["theirs", "set"],
  ]);
  expect(ids(placesOf(w, " 读书"))).toEqual([["mine2"], ["ev2"], []]);
  // A place gone from the archive is not listed.
  expect(ids(placesOf({ ...w, chans: new Map([[own.id, own]]) }, ""))).toEqual([["own"], [], []]);
});

test("a place's checkbox: ticked when every block is there, a dash when some are, empty when none is", () => {
  const topic = chan("t", "channel", ME);
  const a = block("a", [conn("t", "a", ME)]);
  const b = block("b", [conn("t", "b", ME)]);
  const c = block("c", []);
  expect(markOf([a, b], topic, ME)).toEqual({ on: "true", add: [], out: ["a", "b"], locked: false });
  expect(markOf([a, b, c], topic, ME)).toEqual({ on: "mixed", add: ["c"], out: ["a", "b"], locked: false });
  expect(markOf([c], topic, ME)).toEqual({ on: "false", add: ["c"], out: [], locked: false });
});

test("unticking takes out only what the person may take out: hers, any in her own topic, a set's as a coordinator", () => {
  // Ada's topic: what Ada placed there stays; what the person placed comes out.
  const theirs = chan("t", "channel", ADA);
  const mine = block("m", [conn("t", "m", ME)]);
  const ada = block("x", [conn("t", "x", ADA)], { by: ADA });
  expect(markOf([mine, ada], theirs, ME)).toEqual({ on: "true", add: [], out: ["m"], locked: false });
  // Only what someone else placed in someone else's topic: it stays ticked and cannot be changed.
  expect(markOf([ada], theirs, ME)).toEqual({ on: "true", add: [], out: [], locked: true });
  // Her own topic: she takes out what anyone placed.
  expect(markOf([ada], chan("t", "channel", ME), ME).out).toEqual(["x"]);
  // A set she may add to (a coordinator): she takes out what another coordinator placed.
  expect(markOf([ada], chan("t", "set", ADA), ME).out).toEqual(["x"]);
});

test("a block stays in the event it came from: alone, that row is ticked and locked; among others, it is left there", () => {
  const ev = chan("ev", "event", ME);
  const origin = block("o", [conn("ev", "o", ME)], { event: "ev" });
  const later = block("l", [conn("ev", "l", ME)]);
  const none = block("n", []);
  // Alone, even for the event's own host.
  expect(markOf([origin], ev, ME)).toEqual({ on: "true", add: [], out: [], locked: true });
  // With one placed there later: unticking takes that one out and leaves the first, which then shows a dash.
  expect(markOf([origin, later], ev, ME)).toEqual({ on: "true", add: [], out: ["l"], locked: false });
  expect(markOf([origin, none], ev, ME)).toEqual({ on: "mixed", add: ["n"], out: [], locked: false });
  // Another event it was never in: an empty box.
  expect(markOf([origin], chan("ev2", "event", ME), ME)).toEqual({ on: "false", add: ["o"], out: [], locked: false });
});
