// The space page's rows and materials (src/client/lib/shelf.ts): which events
// and topics each space lists and in what order (the most recently updated
// first, no months), which materials its 素材 wall holds (a block in no
// channel among the city's), how many cells a row shows, and which space the
// home opens on.

import { expect, test } from "vitest";
import { cityBlocks, cityRows, personBlocks, personRows, previewOf, restCount, rowOf, spaceOf } from "../src/client/lib/shelf.ts";
import type { ArcConn, ArcEvent, Block, BlockMay, Chan } from "../src/model.ts";

const CITY = "did:zu:city";
const ME = "did:zu:me";
const ADA = "did:zu:ada";
const HERE = { id: CITY, member: true };
const SEE: BlockMay = { see: true, talk: true, share: false, open: false, hide: false, drop: false, mine: false };

const block = (id: string, at: number, more: Partial<Block> = {}): Block => ({
  id,
  ref: `${ADA}~${id}`,
  by: ADA,
  at,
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
  in: [],
  state: "open",
  private: false,
  sharer: { by: ADA },
  pending: false,
  may: SEE,
  inCity: true,
  ...more,
});

const ev = (id: string, more: Partial<ArcEvent> = {}): ArcEvent => ({
  id,
  ref: `${ADA}~${id}`,
  host: ADA,
  at: 0,
  title: id,
  about: "",
  start: 0,
  end: 0,
  tz: "UTC",
  place: "",
  review: "ok",
  state: "",
  polis: CITY,
  going: new Set(),
  here: new Set(),
  ...more,
});

const conn = (chan: string, b: string, at: number): ArcConn => ({ chan, block: b, by: ADA, at, own: true });

const chan = (id: string, kind: Chan["kind"], list: readonly ArcConn[], more: Partial<Chan> = {}): Chan => ({
  id,
  ref: `${ADA}~${id}`,
  kind,
  by: ADA,
  at: 0,
  updated: 0,
  title: id,
  about: "",
  status: kind === "event" ? "event" : kind === "set" ? "closed" : "open",
  city: CITY,
  list,
  in: [],
  pending: false,
  may: { add: true, file: false },
  ...(kind === "event" ? { ev: ev(id) } : {}),
  ...more,
});

/* The world: placed into a channel, a block is in its `in` and the channel's `list`, the last placed first. */
function worldOf(chans: readonly Chan[], blocks: readonly Block[]) {
  const ins = new Map<string, ArcConn[]>();
  for (const c of chans) for (const x of c.list) if (x.block) ins.set(x.block, [...(ins.get(x.block) ?? []), x]);
  return {
    chans: new Map(chans.map((c) => [c.id, c])),
    blocks: new Map(blocks.map((b) => [b.id, { ...b, in: ins.get(b.id) ?? b.in }])),
  };
}

const hidden = { ...SEE, see: false };
// An event last added to at 50 (what was put in at 90 is not the person's to see); a topic updated at 70; an event
// last added to at 30; one with only a material the person may not see; a topic of no city; a set updated at 60; an
// empty topic of the person's and an empty one of someone else's.
const W = worldOf(
  [
    chan("ev-a", "event", [conn("ev-a", "h1", 90), conn("ev-a", "b1", 50), conn("ev-a", "b2", 10)], { updated: 95 }),
    chan("topic", "channel", [conn("topic", "b3", 40)], { updated: 70 }),
    chan("ev-b", "event", [conn("ev-b", "b4", 30)], { updated: 99 }),
    chan("ev-c", "event", [conn("ev-c", "h2", 80)]),
    chan("far", "channel", [conn("far", "b5", 20)], { city: "", updated: 85 }),
    chan("set", "set", [conn("set", "b6", 60)], { updated: 60 }),
    chan("mine", "channel", [], { by: ME, updated: 5 }),
    chan("theirs", "channel", [], { updated: 6 }),
    chan("link", "event", [conn("link", "b7", 15)], { ev: ev("link", { scope: "link" }) }),
  ],
  [
    block("h1", 90, { may: hidden }),
    block("b1", 50, { sharer: { by: ME } }),
    block("b2", 10),
    block("b3", 40, { by: ME, sharer: { who: "一位讲者" } }),
    block("b4", 30),
    block("h2", 80, { may: hidden }),
    block("b5", 20),
    block("b6", 60, { sharer: { by: ME } }),
    block("b7", 15),
    block("loose", 45, { sharer: { by: ME } }),
    block("gone", 99, { may: hidden }),
  ],
);

test("an event's row was updated when a material the person may see was last put into it; a topic's when it says", () => {
  expect(rowOf(W, W.chans.get("ev-a") as Chan)).toMatchObject({ topic: false, at: 50 });
  expect(rowOf(W, W.chans.get("ev-a") as Chan).items.map((b) => b.id)).toEqual(["b1", "b2"]);
  expect(rowOf(W, W.chans.get("topic") as Chan)).toMatchObject({ topic: true, at: 70 });
  // With nothing the person may see, an event's own `updated`.
  expect(rowOf(W, W.chans.get("ev-c") as Chan)).toMatchObject({ at: 0, items: [] });
});

test("the city's rows: its events with material and its topics and sets, the most recently updated first, in no months", () => {
  expect(cityRows(W, { here: HERE, me: ME }).map((r) => [r.chan.id, r.at])).toEqual([
    ["topic", 70],
    ["set", 60],
    ["ev-a", 50],
    ["ev-b", 30],
    ["mine", 5],
  ]);
  // An empty topic is listed for its owner only; an event of no material the person may see, a topic of no city and an
  // event only for those with its link are not.
  expect(cityRows(W, { here: HERE, me: ADA }).map((r) => r.chan.id)).toEqual(["topic", "set", "ev-a", "ev-b", "theirs"]);
  // The city's events with nothing the person may see, begun and not cancelled, are counted after the rows.
  expect(restCount(W, { here: HERE, now: 1 })).toBe(1);
});

test("a person's rows: the topics and sets they made, the most recently updated first; no events, no one else's", () => {
  expect(personRows(W, ADA).map((r) => r.chan.id)).toEqual(["far", "topic", "set", "theirs"]);
  expect(personRows(W, ME).map((r) => r.chan.id)).toEqual(["mine"]);
});

test("the city's materials: those in its events and topics and those in none, the latest added first, none hidden from the person", () => {
  expect(cityBlocks(W, HERE).map((b) => b.id)).toEqual(["b6", "b1", "loose", "b3", "b4", "b2"]);
  // In no city, every event on a calendar and every topic is the space's.
  expect(cityBlocks(W, null).map((b) => b.id)).toEqual(["b6", "b1", "loose", "b3", "b4", "b5", "b2"]);
});

test("a person's materials: those they shared, wherever they are or none, not those they added and someone else shared", () => {
  expect(personBlocks(W, ME).map((b) => b.id)).toEqual(["b6", "b1", "loose"]);
  expect(personBlocks(W, ADA).map((b) => b.id)).toEqual(["b4", "b5", "b7", "b2"]);
});

test("a row shows up to five cells, or four; when there are more, the last is 「+N」 for the rest", () => {
  const items = ["a", "b", "c", "d", "e", "f"].map((id, i) => block(id, i));
  const shown = (n: number, slots: number) => {
    const p = previewOf(items.slice(0, n), slots);
    return [p.cells.map((b) => b.id).join(""), p.more];
  };
  expect(shown(0, 5)).toEqual(["", 0]);
  expect(shown(3, 5)).toEqual(["abc", 0]);
  expect(shown(5, 5)).toEqual(["abcde", 0]);
  expect(shown(6, 5)).toEqual(["abcd", 2]);
  expect(shown(4, 4)).toEqual(["abcd", 0]);
  expect(shown(6, 4)).toEqual(["abc", 3]);
});

test("the home opens on the city's space unless 我的 was remembered and an identity is unlocked, in a city", () => {
  expect(spaceOf({}, ME, HERE)).toBe("city");
  expect(spaceOf({ space: "city" }, ME, HERE)).toBe("city");
  expect(spaceOf({ space: "me" }, ME, HERE)).toBe("me");
  expect(spaceOf({ space: "me" }, "", HERE)).toBe("city");
  expect(spaceOf({ space: "me" }, ME, null)).toBe("city");
});
