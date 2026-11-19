// Who sits where, and when to ask the city's AI: V0.2's rules, pure.

import type { Thought, ViewDoc } from "@pol/app-kit/views/live";
import { expect, test } from "vitest";
import { type Asked, nextAsk, place } from "../src/place.ts";

const thought = (id: string, by: string, likes: string[], anon = true): Thought => ({
  id,
  by,
  at: 0,
  text: id,
  named: !anon,
  likes: new Set(likes),
  ups: likes.length,
  state: "open",
  anon,
  marked: false,
  muted: false,
  pending: false,
});

test("people sit with the view they liked most; the rest are undecided, left of the rightmost view", () => {
  const says = [thought("x~aaaaaaaa", "a", ["b", "c"]), thought("x~bbbbbbbb", "d", ["c"]), thought("x~cccccccc", "e", [])];
  const view: ViewDoc = {
    t: 1,
    n: 3,
    agree: "",
    views: [
      { id: 0, name: "先讲问题", say: "", slot: 0, of: ["aaaaaaaa"] },
      { id: 1, name: "先讲方案", say: "", slot: 1, of: ["bbbbbbbb"] },
    ],
  };
  const placed = place(says, view, { here: 6, me: "c" });
  // c liked one of each: the lower view id wins. e wrote a thought no view rests on: undecided. One more was there.
  expect(placed.views).toEqual([
    { id: 0, slot: 0, n: 3 },
    { id: 1, slot: 1, n: 1 },
  ]);
  expect(placed).toMatchObject({ total: 6, people: 5, undecided: 2, mine: 0 });
  expect(placed.seats.map((b) => b.key)).toEqual([0, "u", 1]);
  // With no summary, everyone who took part is undecided.
  expect(place(says, null, { me: "z" })).toMatchObject({ total: 5, undecided: 5, mine: null });
});

test("the city is poked when there is new work, else fetched at most once a minute", () => {
  const never: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };
  const idle = { state: "idle", seen: 3, n: null, gone: 0 };
  expect(nextAsk(idle, { count: 3, miss: "" }, never, 0)).toBe("post");
  expect(nextAsk({ ...idle, state: "busy" }, { count: 3, miss: "" }, never, 0)).toBe("");
  expect(nextAsk({ state: "", seen: null, n: null, gone: 0 }, { count: 9, miss: "" }, { ...never, ask: 0 }, 30_000)).toBe("");
  expect(nextAsk({ state: "", seen: null, n: null, gone: 0 }, { count: 9, miss: "" }, { ...never, ask: 0 }, 60_000)).toBe("get");
});
