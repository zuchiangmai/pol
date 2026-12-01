import { expect, test } from "vitest";
import { roomFrom } from "../src/live.ts";
import type { Thought } from "../src/model.ts";
import * as data from "./screens/data.ts";

const MIN = 60_000;
const FAY = "did:zu:fayfayfayfayfayfayfay";
const TALK = { ...data.TALK, approved: data.TALK.approved + 1, here: data.TALK.here + 1, amApproved: true, amHere: true, canWrite: true };

const say = (id: string, by: string, at: number, likes: readonly string[] = [], over: Partial<Thought> = {}): Thought => ({
  id: `${by}~${id}`,
  by,
  at,
  text: id,
  likes: new Set(likes),
  ups: likes.length,
  state: "open",
  own: by !== data.HOST,
  pending: false,
  ...over,
});

const primerOf = (thoughts: readonly Thought[], me = FAY): string[] =>
  roomFrom(TALK, thoughts, null, me, "off", 0).primer.map((x) => x.text);

test("before someone first writes, the room puts its three most liked thoughts before them, the newer first among equals", () => {
  expect(primerOf(data.thoughtsOf(data.TALK))).toEqual(["欢迎大家，先说说你最关心的事", "先讲问题，再讲方案", "后半场留给提问"]);
  const thoughts = [
    say("a", data.ADA, data.NOW - 9 * MIN, [data.BOB]),
    say("b", data.BOB, data.NOW - 8 * MIN),
    say("c", data.CAROL, data.NOW - 7 * MIN),
    say("d", data.ADA, data.NOW - 6 * MIN),
    say("e", data.BOB, data.NOW - 5 * MIN, [data.ADA], { state: "hide" }),
  ];
  expect(primerOf(thoughts)).toEqual(["a", "d", "c"]);
});

test("a room with fewer than three thoughts shows them all; one with none, or only hidden ones, shows none", () => {
  expect(primerOf([say("a", data.ADA, data.NOW - MIN), say("b", data.BOB, data.NOW - 2 * MIN, [data.ADA])])).toEqual(["b", "a"]);
  expect(primerOf([])).toEqual([]);
  expect(primerOf([say("a", data.ADA, data.NOW - MIN, [], { state: "hide" })])).toEqual([]);
});

test("once the person has written in the room, or liked any thought in it, hidden or not, the room shows them none", () => {
  const others = [say("a", data.ADA, data.NOW - 3 * MIN), say("b", data.BOB, data.NOW - 2 * MIN)];
  expect(primerOf(others)).toHaveLength(2);
  expect(primerOf([...others, say("mine", FAY, data.NOW - MIN, [], { pending: true })])).toEqual([]);
  expect(primerOf([...others, say("gone", FAY, data.NOW - MIN, [], { state: "hide" })])).toEqual([]);
  expect(primerOf([say("a", data.ADA, data.NOW - 3 * MIN, [FAY]), say("b", data.BOB, data.NOW - 2 * MIN)])).toEqual([]);
  expect(primerOf([...others, say("c", data.CAROL, data.NOW - MIN, [FAY], { state: "hide" })])).toEqual([]);
  expect(primerOf(data.thoughtsOf(data.TALK), data.ME)).toEqual([]);
  expect(primerOf(others, "")).toEqual([]);
});
