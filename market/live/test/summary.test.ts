import { expect, test } from "vitest";
import type { Thought, ViewDoc } from "../src/model.ts";
import { MIN_VOICES, merge, mostViews, outOf, stale, viewsPrompt, voicesOf } from "../src/summary.ts";

const END = 1_000_000;
const sent = (id: string, by: string, host = false) => ({ id: `x~${id}`, by, host, at: 0, text: id, likes: 0 });

test("the room waits for four people, hosts aside and what was set aside as chat, before it is summarised", () => {
  const three = [sent("aaaaaaaa", "a"), sent("bbbbbbbb", "b"), sent("cccccccc", "c"), sent("dddddddd", "a"), sent("hhhhhhhh", "h", true)];
  expect(MIN_VOICES).toBe(4);
  expect(voicesOf(three, null)).toBe(3);
  expect(stale(null, three, 0, END)).toBe(false);
  const four = [...three, sent("eeeeeeee", "e")];
  expect(stale(null, four, 0, END)).toBe(true);
  const chat: ViewDoc = { t: 1, n: 5, views: [], agree: "", off: ["eeeeeeee"] };
  expect(voicesOf(four, chat)).toBe(3);
  expect(stale(chat, four, 120_000, END)).toBe(false);
});

test("a summary made after the event's end settles the room: no more are asked for", () => {
  const says = ["a", "b", "c", "d", "e", "f", "g"].map((k) => sent(k.repeat(8), k));
  const before: ViewDoc = { t: END - 1, n: 4, views: [], agree: "" };
  const after: ViewDoc = { ...before, t: END + 1 };
  expect(stale(before, says, END + 120_000, END)).toBe(true);
  expect(stale(after, says, END + 120_000, END)).toBe(false);
});

test("one view more for every four people, up to five; the prompt says so and gives each writer a code, hosts by name", () => {
  expect([1, 4, 7, 8, 12, 16, 40].map(mostViews)).toEqual([1, 2, 2, 3, 4, 5, 5]);
  const [system, user] = viewsPrompt("圆桌", [sent("aaaaaaaa", "a"), sent("bbbbbbbb", "h", true), sent("cccccccc", "a")], [], 2);
  expect(system?.content).toContain("最多 2 种");
  expect(system?.content).toContain("不要为了分而分");
  expect(user?.content).toBe(
    "这一场活动：圆桌\n想法（共 3 条）：\n1 | 0 | P1 | aaaaaaaa\n2 | 0 | 发起人 | bbbbbbbb\n3 | 0 | P1 | cccccccc",
  );
});

test("a view resting on one writer is dropped, its thoughts left unsorted; no more views than allowed; chat is kept apart", () => {
  const says = [sent("aaaaaaaa", "a"), sent("bbbbbbbb", "a"), sent("cccccccc", "b"), sent("dddddddd", "c"), sent("eeeeeeee", "d")];
  const answer = {
    views: [
      { name: "一个人", say: "", of: [1, 2] },
      { name: "两个人", say: "", of: [2, 3] },
      { name: "又两个", say: "", of: [4, 1] },
      { name: "第三种", say: "", of: [4, 5] },
    ],
    skip: [5, 3, 9],
    agree: 7,
  };
  const got = merge(null, answer, says, 5, 10, 2);
  expect(got?.views.map((v) => [v.name, v.of])).toEqual([
    ["两个人", ["bbbbbbbb", "cccccccc"]],
    ["又两个", ["dddddddd", "aaaaaaaa"]],
  ]);
  expect(got?.off).toEqual(["eeeeeeee"]);
  expect(got?.agree).toBe("");
  expect(merge(null, { views: [{ name: "一个人", of: [1, 2] }] }, says, 5, 10, 2)).toBeUndefined();
  expect(merge(null, { views: [], skip: [1] }, says, 5, 10, 2)).toMatchObject({ views: [], off: ["aaaaaaaa"] });
});

test("a reply is read as any thought, and the prompt says which one it answers by its number there", () => {
  const says = [sent("aaaaaaaa", "a"), { ...sent("bbbbbbbb", "b"), re: "x~aaaaaaaa" }, { ...sent("cccccccc", "c"), re: "x~gone0000" }];
  const [system, user] = viewsPrompt("圆桌", says, [], 2);
  expect(system?.content).toContain("（回应第 k 条）");
  expect(user?.content).toBe(
    "这一场活动：圆桌\n想法（共 3 条）：\n1 | 0 | P1 | aaaaaaaa\n2 | 0 | P2 | （回应第 1 条）bbbbbbbb\n3 | 0 | P3 | cccccccc",
  );
  const thought = {
    id: "x~bbbbbbbb",
    by: "b",
    at: 1,
    text: "b",
    likes: new Set<string>(),
    ups: 0,
    state: "open",
    own: true,
    pending: false,
  } as const;
  expect(
    outOf([
      { ...thought, re: "x~aaaaaaaa" },
      { ...thought, id: "x~cccccccc", at: 2 },
    ]).map((x) => x.re),
  ).toEqual(["x~aaaaaaaa", undefined]);
});

test("what goes out leaves the marked behind: a repeat's writer and likers count as likes of the one it repeats, each person once", () => {
  const x = (id: string, by: string, likes: string[], at: number, more: Partial<Thought> = {}): Thought => ({
    id,
    by,
    at,
    text: id,
    likes: new Set(likes),
    ups: likes.length,
    state: "open",
    own: true,
    pending: false,
    ...more,
  });
  const out = outOf([
    x("x~aaaaaaaa", "a", ["b"], 1),
    x("x~bbbbbbbb", "b", ["a", "c"], 2, { mark: "dup", dupOf: "x~aaaaaaaa" }),
    x("x~cccccccc", "c", ["d"], 3, { mark: "off" }),
    x("x~dddddddd", "d", [], 4),
  ]);
  expect(out.map((s) => [s.id, s.likes])).toEqual([
    ["x~aaaaaaaa", 2],
    ["x~dddddddd", 0],
  ]);
});
