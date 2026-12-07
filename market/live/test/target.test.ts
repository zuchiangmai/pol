import { ref, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as live from "../src/index.ts";
import { REFUSED } from "../src/live.ts";
import type { LiveModel, Room } from "../src/model.ts";

const NOW = Date.UTC(2026, 11, 8, 12, 0);
const HOUR = 3_600_000;
const CITY = "did:zu:city";
const HOST = "did:zu:host";
const OTHER = "did:zu:other";
const GUEST = "did:zu:guest";
const A = ref(HOST, "talk");
const B = ref(OTHER, "tea");
const MINE = ref(GUEST, "a1");
const THEIRS = ref(OTHER, "b1");

function rooms(me = HOST) {
  const device = start(live, { me, roles: [], residents: [HOST, OTHER, GUEST], now: NOW, offline: true });
  const event = { start: NOW - HOUR, end: NOW + HOUR, place: "", about: "", live: true, checkin: "host" };
  device.seed(HOST, { type: "ev/event", key: "talk", to: CITY, body: { title: "圆桌", ...event } });
  device.seed(OTHER, { type: "ev/event", key: "tea", to: CITY, body: { title: "茶会", ...event } });
  for (const e of [A, B]) device.seed(GUEST, { type: "ev/join", key: e, to: CITY, body: {} });
  device.seed(HOST, { type: "ev/seen", key: "talk~guest", to: CITY, at: NOW - HOUR, body: { who: GUEST, event: A } });
  device.seed(GUEST, { type: "live/say", key: "a1", to: CITY, at: NOW - 3000, body: { event: A, text: "甲场的想法" } });
  device.seed(GUEST, { type: "live/say", key: "a2", to: CITY, at: NOW - 2000, body: { event: A, text: "甲场的另一条" } });
  device.seed(OTHER, { type: "live/say", key: "b1", to: CITY, at: NOW - 1000, body: { event: B, text: "乙场的想法" } });
  const model = device.model<LiveModel>("live");
  const roomOf = (id: string): Room => {
    const r = model.sources.live.getSnapshot().rooms.get(id);
    if (!r) throw new Error("the room was not read");
    return r;
  };
  return { device, model, roomOf };
}

const written = (device: ReturnType<typeof start>): number[] =>
  ["live/lean", "live/hide", "live/mark"].map((type) => device.records(type).length);

test("a host likes, hides, restores, marks and unmarks a thought of the room they name, and of no other room", async () => {
  const { device, model, roomOf } = rooms();
  await device.settle();

  await expect(unwrapOutcome(model.commands.lean.run({ event: A, thought: THEIRS, on: true }))).rejects.toThrow(REFUSED.elsewhere);
  await expect(unwrapOutcome(model.commands.lean.run({ event: A, thought: THEIRS, on: false }))).rejects.toThrow(REFUSED.elsewhere);
  await expect(unwrapOutcome(model.commands.hide.run({ event: A, thought: THEIRS }))).rejects.toThrow(REFUSED.elsewhere);
  await expect(unwrapOutcome(model.commands.restore.run({ event: A, thought: THEIRS }))).rejects.toThrow(REFUSED.elsewhere);
  await expect(unwrapOutcome(model.commands.mark.run({ event: A, thought: THEIRS, as: "off" }))).rejects.toThrow(REFUSED.elsewhere);
  await expect(unwrapOutcome(model.commands.mark.run({ event: A, thought: THEIRS, as: "dup", of: MINE }))).rejects.toThrow(
    REFUSED.elsewhere,
  );
  await expect(unwrapOutcome(model.commands.unmark.run({ event: A, thought: THEIRS }))).rejects.toThrow(REFUSED.elsewhere);
  await expect(unwrapOutcome(model.commands.lean.run({ event: A, thought: ref(GUEST, "nowhere"), on: true }))).rejects.toThrow(
    REFUSED.elsewhere,
  );
  expect(written(device)).toEqual([0, 0, 0]);
  expect(roomOf(B).open.map((x) => [x.text, x.ups, x.mark])).toEqual([["乙场的想法", 0, undefined]]);

  await unwrapOutcome(model.commands.lean.run({ event: A, thought: MINE, on: true }));
  await unwrapOutcome(model.commands.hide.run({ event: A, thought: MINE }));
  expect(roomOf(A).hidden.map((x) => [x.text, x.ups])).toEqual([["甲场的想法", 1]]);
  await expect(unwrapOutcome(model.commands.lean.run({ event: A, thought: MINE, on: true }))).rejects.toThrow(
    "You cannot like a hidden thought.",
  );
  await unwrapOutcome(model.commands.restore.run({ event: A, thought: MINE }));
  await unwrapOutcome(model.commands.mark.run({ event: A, thought: MINE, as: "dup", of: ref(GUEST, "a2") }));
  expect(roomOf(A).flow.find((x) => x.id === MINE)).toMatchObject({ state: "open", mark: "dup", dupOf: ref(GUEST, "a2") });
  await unwrapOutcome(model.commands.unmark.run({ event: A, thought: MINE }));
  await unwrapOutcome(model.commands.lean.run({ event: A, thought: MINE, on: false }));
  expect(written(device)).toEqual([0, 0, 0]);
  expect(roomOf(A).flow.map((x) => [x.text, x.ups, x.mark])).toEqual([
    ["甲场的想法", 0, undefined],
    ["甲场的另一条", 0, undefined],
  ]);
});

test("a guest who may like in one room cannot like a thought of another room by naming the first", async () => {
  const { device, model, roomOf } = rooms(GUEST);
  await device.settle();
  await expect(unwrapOutcome(model.commands.lean.run({ event: A, thought: THEIRS, on: true }))).rejects.toThrow(REFUSED.elsewhere);
  await expect(unwrapOutcome(model.commands.lean.run({ event: B, thought: THEIRS, on: true }))).rejects.toThrow(REFUSED.liker);
  expect(written(device)).toEqual([0, 0, 0]);
  await expect(unwrapOutcome(model.commands.lean.run({ event: A, thought: ref(GUEST, "a2"), on: true }))).rejects.toThrow(
    "You cannot like your own thought.",
  );
  expect(written(device)).toEqual([0, 0, 0]);
  expect(roomOf(B).open[0]?.ups).toBe(0);
});

test("a mark is off the point or a repeat and nothing else, and a repeat that would run in a ring is refused where it is written", async () => {
  const { device, model, roomOf } = rooms();
  device.seed(GUEST, { type: "live/say", key: "a3", to: CITY, at: NOW - 1500, body: { event: A, text: "甲场第三条" } });
  await device.settle();
  const two = ref(GUEST, "a2");
  const three = ref(GUEST, "a3");
  const badMark = await model.commands.mark.run({ event: A, thought: MINE, as: "loop" as "off" });
  expect(badMark.ok).toBe(false);
  if (!badMark.ok) expect(badMark.error.code).toBe("invalid");
  expect(written(device)).toEqual([0, 0, 0]);

  await unwrapOutcome(model.commands.mark.run({ event: A, thought: MINE, as: "dup", of: two }));
  await unwrapOutcome(model.commands.mark.run({ event: A, thought: two, as: "dup", of: three }));
  await expect(unwrapOutcome(model.commands.mark.run({ event: A, thought: two, as: "dup", of: MINE }))).rejects.toThrow(REFUSED.ring);
  await expect(unwrapOutcome(model.commands.mark.run({ event: A, thought: three, as: "dup", of: MINE }))).rejects.toThrow(REFUSED.ring);
  expect(device.records("live/mark").map((r) => [r.header.key, r.body])).toEqual([
    [MINE, { as: "dup", of: two }],
    [two, { as: "dup", of: three }],
  ]);
  expect(roomOf(A).flow.map((x) => [x.text, x.mark, x.dupOf])).toEqual([
    ["甲场的想法", "dup", three],
    ["甲场的另一条", "dup", three],
    ["甲场第三条", undefined, undefined],
  ]);
  await unwrapOutcome(model.commands.mark.run({ event: A, thought: two, as: "off" }));
  await unwrapOutcome(model.commands.mark.run({ event: A, thought: three, as: "dup", of: MINE }));
  expect(roomOf(A).flow.find((x) => x.id === three)).toMatchObject({ mark: "dup", dupOf: two });
});

test("replies that run in a ring keep no reply; one answering a thought outside the ring keeps it", async () => {
  const { device, roomOf } = rooms();
  const reply = (key: string, at: number, re: string) =>
    device.seed(GUEST, { type: "live/say", key, to: CITY, at, body: { event: A, text: key, re } });
  reply("r1", NOW - 900, ref(GUEST, "r2"));
  reply("r2", NOW - 800, ref(GUEST, "r1"));
  reply("r3", NOW - 700, ref(GUEST, "r1"));
  reply("r4", NOW - 600, MINE);
  await device.settle();
  expect(
    roomOf(A)
      .flow.filter((x) => x.text.startsWith("r"))
      .map((x) => [x.text, x.re]),
  ).toEqual([
    ["r1", undefined],
    ["r2", undefined],
    ["r3", ref(GUEST, "r1")],
    ["r4", MINE],
  ]);
});

test("a long run of repeats all lean to its first thought; branches join it, and repeats leading into a ring count as no mark", async () => {
  const { device, roomOf } = rooms();
  const LONG = 400;
  const id = (i: number): string => ref(GUEST, `c${i}`);
  for (let i = 0; i < LONG; i++) {
    device.seed(GUEST, { type: "live/say", key: `c${i}`, to: CITY, at: NOW - 900 + i, body: { event: A, text: `第 ${i} 条` } });
    if (i > 0) device.seed(HOST, { type: "live/mark", key: id(i), to: CITY, body: { as: "dup", of: id(i - 1) } });
  }
  device.seed(GUEST, { type: "live/say", key: "branch", to: CITY, at: NOW - 400, body: { event: A, text: "分支" } });
  device.seed(HOST, { type: "live/mark", key: ref(GUEST, "branch"), to: CITY, body: { as: "dup", of: id(200) } });
  const ring: [string, string][] = [
    ["x", "y"],
    ["y", "x"],
    ["z", "x"],
  ];
  for (const [key, of] of ring) {
    device.seed(GUEST, { type: "live/say", key, to: CITY, at: NOW - 300, body: { event: A, text: key } });
    device.seed(HOST, { type: "live/mark", key: ref(GUEST, key), to: CITY, body: { as: "dup", of: ref(GUEST, of) } });
  }
  await device.settle();
  const flow = roomOf(A).flow;
  const chain = flow.filter((x) => x.text.startsWith("第"));
  expect(chain).toHaveLength(LONG);
  expect(chain[0]?.mark).toBeUndefined();
  expect(new Set(chain.slice(1).map((x) => x.dupOf))).toEqual(new Set([id(0)]));
  expect(flow.find((x) => x.text === "分支")?.dupOf).toBe(id(0));
  expect(flow.filter((x) => ["x", "y", "z"].includes(x.text)).map((x) => x.mark)).toEqual([undefined, undefined, undefined]);
});

test("a curator can hide, restore, mark and unmark offline after the event ends", async () => {
  const { device, model, roomOf } = rooms(OTHER);
  device.office("curator", [OTHER]);
  device.tick(2 * HOUR);
  await device.settle();
  await unwrapOutcome(model.commands.hide.run({ event: A, thought: MINE }));
  expect(roomOf(A).hidden[0]?.id).toBe(MINE);
  await unwrapOutcome(model.commands.restore.run({ event: A, thought: MINE }));
  expect(roomOf(A).hidden).toEqual([]);
  await unwrapOutcome(model.commands.mark.run({ event: A, thought: MINE, as: "off" }));
  expect(roomOf(A).off[0]?.id).toBe(MINE);
  await unwrapOutcome(model.commands.unmark.run({ event: A, thought: MINE }));
  expect(roomOf(A).off).toEqual([]);
});
