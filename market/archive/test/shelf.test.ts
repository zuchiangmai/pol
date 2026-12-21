import { expect, test } from "vitest";
import { cityBlocks, cityRows, personBlocks, personRows, previewOf, restCount, rowOf, spaceOf } from "../src/client/lib/shelf.ts";
import { cityWall } from "../src/client/lib/wall.ts";
import type { ArcConn, ArcEvent, Block, BlockMay, Chan } from "../src/model.ts";

const CITY = "did:zu:city";
const ME = "did:zu:me";
const ADA = "did:zu:ada";
const HERE = { id: CITY, name: "City", member: true, steward: false };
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
  creator: [{ did: ADA }],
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

function worldOf(chans: readonly Chan[], blocks: readonly Block[]) {
  const ins = new Map<string, ArcConn[]>();
  for (const c of chans) for (const x of c.list) if (x.block) ins.set(x.block, [...(ins.get(x.block) ?? []), x]);
  return {
    chans: new Map(chans.map((c) => [c.id, c])),
    blocks: new Map(blocks.map((b) => [b.id, { ...b, in: ins.get(b.id) ?? b.in }])),
  };
}

const hidden = { ...SEE, see: false };
const W = worldOf(
  [
    chan("ev-a", "event", [conn("ev-a", "h1", 90), conn("ev-a", "b1", 50), conn("ev-a", "b2", 10)], { updated: 95 }),
    chan("topic", "channel", [conn("topic", "b3", 40)], { owner: CITY, updated: 70 }),
    chan("ev-b", "event", [conn("ev-b", "b4", 30)], { updated: 99 }),
    chan("ev-c", "event", [conn("ev-c", "h2", 80)]),
    chan("far", "channel", [conn("far", "b5", 20)], { city: "", updated: 85 }),
    chan("set", "set", [conn("set", "b6", 60)], { owner: CITY, updated: 60 }),
    chan("mine", "channel", [], { by: ME, updated: 5 }),
    chan("theirs", "channel", [], { updated: 6 }),
    chan("link", "event", [conn("link", "b7", 15)], { ev: ev("link", { scope: "link" }) }),
  ],
  [
    block("h1", 90, { may: hidden }),
    block("b1", 50, { creator: [{ did: ME }] }),
    block("b2", 10),
    block("b3", 40, { by: ME, sharer: { who: "Desk" }, creator: [{ name: "一位讲者" }] }),
    block("b4", 30),
    block("h2", 80, { may: hidden }),
    block("b5", 20),
    block("b6", 60, { creator: [{ did: ME }] }),
    block("b7", 15),
    block("loose", 45, { creator: [{ did: ME }] }),
    block("gone", 99, { may: hidden }),
  ],
);

test("an event's row was updated when a material the person may see was last put into it; a topic's when it says", () => {
  expect(rowOf(W, W.chans.get("ev-a") as Chan)).toMatchObject({ topic: false, at: 50 });
  expect(rowOf(W, W.chans.get("ev-a") as Chan).items.map((b) => b.id)).toEqual(["b1", "b2"]);
  expect(rowOf(W, W.chans.get("topic") as Chan)).toMatchObject({ topic: true, at: 70 });
  expect(rowOf(W, W.chans.get("ev-c") as Chan)).toMatchObject({ at: 0, items: [] });
});

test("the city's rows: its events with material and its topics and sets, the most recently updated first, in no months", () => {
  expect(cityRows(W, { here: HERE, me: ME }).map((r) => [r.chan.id, r.at])).toEqual([
    ["topic", 70],
    ["set", 60],
    ["ev-a", 50],
    ["ev-b", 30],
  ]);
  expect(cityRows(W, { here: HERE, me: ADA }).map((r) => r.chan.id)).toEqual(["topic", "set", "ev-a", "ev-b"]);
  expect(restCount(W, { here: HERE, now: 1 })).toBe(1);
});

test("a person's rows: the topics and sets they own, the most recently updated first; no events, no one else's", () => {
  expect(personRows(W, ADA).map((r) => r.chan.id)).toEqual(["far", "theirs"]);
  expect(personRows(W, ME).map((r) => r.chan.id)).toEqual(["mine"]);
});

test("community and personal collections stay separate for the author, another resident and a guest", () => {
  const w = worldOf(
    [
      chan("shared", "channel", [conn("shared", "one", 1)], { owner: CITY, by: ADA }),
      chan("personal", "channel", [conn("personal", "one", 1)], { by: ADA }),
      chan("other", "channel", [conn("other", "one", 1)], { owner: "did:zu:other" }),
      chan("empty", "channel", [], { by: ADA }),
      chan("private-set", "set", [conn("private-set", "one", 1)], { by: ADA }),
    ],
    [block("one", 1)],
  );
  for (const me of [ADA, ME, ""]) {
    expect(cityRows(w, { here: HERE, me }).map((r) => r.chan.id)).toEqual(["shared"]);
  }
  expect(personRows(w, ADA).map((r) => r.chan.id)).toEqual(["empty", "personal", "private-set"]);
  expect(cityRows(w, { here: null, me: ADA })).toEqual(personRows(w, ADA));
});

test("the city's materials: those in its events and topics and those in none, the latest added first, none hidden from the person", () => {
  expect(cityBlocks(W, HERE).map((b) => b.id)).toEqual(["b6", "b1", "loose", "b3", "b4", "b2"]);
  expect(cityBlocks(W, null).map((b) => b.id)).toEqual(["b6", "b1", "loose", "b3", "b4", "b5", "b2"]);
});

test("simultaneous events stay separate and loose materials use their own time regardless of kind", () => {
  const events = ["b", "a"].map((id) => chan(id, "event", [], { ev: ev(id, { start: 30 }) }));
  const blocks = [
    block("late-photo", 40, { kind: "image" }),
    block("b-recap", 12, { kind: "recap", event: "b" }),
    block("a-photo", 60, { kind: "image", event: "a" }),
    block("b-file", 50, { kind: "file", event: "b" }),
    block("a-replay", 10, { kind: "audio", transcribed: true, event: "a" }),
    block("early-recap", 20, { kind: "recap" }),
  ];
  const wall = cityWall({ ...worldOf(events, blocks), here: HERE }, blocks);
  expect(wall.map((x) => x.b.id)).toEqual(["late-photo", "a-replay", "a-photo", "b-recap", "b-file", "early-recap"]);
});

test("the city uses the original event, then the latest listed connection, ignoring topics and link-only events", () => {
  const w = worldOf(
    [
      chan("hidden", "event", [conn("hidden", "loose", 1)], { ev: ev("hidden", { start: 90, scope: "link" }) }),
      chan("topic", "channel", [conn("topic", "loose", 1)], { updated: 99 }),
      chan("first", "event", [conn("first", "origin", 2), conn("first", "linked", 3)], { ev: ev("first", { start: 10 }) }),
      chan("last", "event", [conn("last", "origin", 4), conn("last", "linked", 5)], { ev: ev("last", { start: 30 }) }),
    ],
    [block("origin", 80, { event: "first" }), block("linked", 1), block("loose", 20, { event: "hidden" })],
  );
  const wall = cityWall({ ...w, here: HERE }, cityBlocks(w, HERE));
  expect(wall.map((x) => x.b.id)).toEqual(["linked", "loose", "origin"]);
});

test("a person's materials: those they shared, wherever they are or none, not those they added and someone else shared; Mine also includes their own uploads", () => {
  expect(personBlocks(W, ME).map((b) => b.id)).toEqual(["b6", "b1", "loose"]);
  expect(personBlocks(W, ME, true).map((b) => b.id)).toEqual(["b6", "b1", "loose", "b3"]);
  expect(personBlocks(W, ADA).map((b) => b.id)).toEqual(["b4", "b5", "b7", "b2"]);
});

test("an unordered collection or event row showcases recaps and replays ahead of raw camera photos", () => {
  const photo1 = block("dsc001", 90, { kind: "image" });
  const photo2 = block("dsc002", 85, { kind: "image" });
  const replay = block("replay1", 50, { kind: "deck" });
  const recap = block("recap1", 40, { kind: "recap" });
  const topic = chan(
    "longevity",
    "channel",
    [conn("longevity", "dsc001", 90), conn("longevity", "dsc002", 85), conn("longevity", "replay1", 50), conn("longevity", "recap1", 40)],
    { owner: CITY, updated: 90 },
  );
  const w = worldOf([topic], [photo1, photo2, replay, recap]);
  expect(rowOf(w, w.chans.get("longevity") as Chan).items.map((b) => b.id)).toEqual(["recap1", "replay1", "dsc001", "dsc002"]);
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
