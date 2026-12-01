import { expect, test } from "vitest";
import { roomFrom } from "../src/live.ts";
import type { Thought, ViewDoc } from "../src/model.ts";
import { type Asked, agreed, nextAsk, place } from "../src/place.ts";
import { outOf } from "../src/summary.ts";
import { TALK as EVENT } from "./screens/data.ts";

const thought = (id: string, by: string, likes: string[], own = true): Thought => ({
  id,
  by,
  at: 0,
  text: id,
  likes: new Set(likes),
  ups: likes.length,
  state: "open",
  own,
  pending: false,
});

test("people sit with the view they liked most; a tie and the rest are undecided, left of the rightmost view", () => {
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
  expect(placed.views).toEqual([
    { id: 0, slot: 0, n: 2 },
    { id: 1, slot: 1, n: 1 },
  ]);
  expect(placed).toMatchObject({ total: 6, people: 5, undecided: 3, mine: "u" });
  expect(placed.seats.map((b) => b.key)).toEqual([0, "u", 1]);
  expect(place(says, null, { me: "z" })).toMatchObject({ total: 5, undecided: 5, mine: null });
});

test("what a person wrote decides their view before what they liked; likes break a tie and seat those who wrote none", () => {
  const view: ViewDoc = {
    t: 1,
    n: 4,
    agree: "",
    views: [
      { id: 0, name: "先定场地", say: "", slot: 0, of: ["aaaaaaaa", "dddddddd"] },
      { id: 1, name: "先搭组织", say: "", slot: 1, of: ["bbbbbbbb", "eeeeeeee"] },
      { id: 2, name: "先理账目", say: "", slot: 2, of: ["cccccccc"] },
    ],
  };
  const says = [
    thought("x~aaaaaaaa", "a", ["d"]),
    thought("x~bbbbbbbb", "b", ["a", "d"]),
    thought("x~cccccccc", "c", ["a"]),
    thought("x~dddddddd", "d", []),
    thought("x~eeeeeeee", "e", ["f", "g"]),
    thought("x~ffffffff", "e", []),
  ];
  const placed = place(says, view);
  expect(placed.of.get("a")).toBe(0);
  expect(placed.of.get("d")).toBe(0);
  expect(placed.of.get("f")).toBe(1);
  expect(Object.fromEntries(placed.views.map((v) => [v.id, v.n]))).toEqual({ 0: 2, 1: 4, 2: 1 });
  const twoWays = place([...says, thought("x~gggggggg", "a", [])], {
    ...view,
    views: view.views.map((v) => (v.id === 1 ? { ...v, of: [...v.of, "gggggggg"] } : v)),
  });
  expect(twoWays.of.get("a")).toBe(1);
  const even = place([thought("x~aaaaaaaa", "h", []), thought("x~bbbbbbbb", "h", [])], view);
  expect(even.of.has("h")).toBe(false);
});

test("what all agree on is backed from two views at least, or from the one there is", () => {
  const view: ViewDoc = {
    t: 1,
    n: 3,
    agree: "cccccccc",
    views: [
      { id: 0, name: "先定场地", say: "", slot: 0, of: ["aaaaaaaa"] },
      { id: 1, name: "先搭组织", say: "", slot: 1, of: ["bbbbbbbb", "cccccccc"] },
    ],
  };
  const lone = [thought("x~aaaaaaaa", "a", []), thought("x~bbbbbbbb", "b", []), thought("x~cccccccc", "c", ["b"])];
  expect(agreed(lone, view, place(lone, view).of)).toBeNull();
  const across = [...lone.slice(0, 2), thought("x~cccccccc", "c", ["a", "b"])];
  expect(agreed(across, view, place(across, view).of)?.text).toBe("x~cccccccc");
  const one: ViewDoc = { ...view, views: [{ id: 0, name: "先定场地", say: "", slot: 0, of: ["aaaaaaaa", "cccccccc"] }] };
  expect(agreed(lone, one, place(lone, one).of)?.text).toBe("x~cccccccc");
  expect(agreed(lone, null, new Map())).toBeNull();
});

test("the city is poked when there is new work, else fetched at most once a minute", () => {
  const never: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };
  const idle = { state: "idle", seen: 3, n: null, gone: 0 };
  expect(nextAsk(idle, { count: 3, miss: "" }, never, 0)).toBe("post");
  expect(nextAsk({ ...idle, state: "busy" }, { count: 3, miss: "" }, never, 0)).toBe("");
  expect(nextAsk({ state: "", seen: null, n: null, gone: 0 }, { count: 9, miss: "" }, { ...never, ask: 0 }, 30_000)).toBe("");
  expect(nextAsk({ state: "", seen: null, n: null, gone: 0 }, { count: 9, miss: "" }, { ...never, ask: 0 }, 60_000)).toBe("get");
});

test("a person's mark beats the city's AI: one marked off leans nowhere and sits with the chat, one marked a repeat leans with the one it repeats", () => {
  const offMarked: Thought = { ...thought("x~bbbbbbbb", "b", ["c"]), mark: "off" };
  const repeat: Thought = { ...thought("x~cccccccc", "d", ["e"]), mark: "dup", dupOf: "x~aaaaaaaa" };
  const says = [thought("x~aaaaaaaa", "a", []), offMarked, repeat, thought("x~dddddddd", "f", [])];
  const view: ViewDoc = {
    t: 1,
    n: 4,
    agree: "bbbbbbbb",
    off: ["cccccccc"],
    views: [
      { id: 0, name: "先讲问题", say: "", slot: 0, of: ["aaaaaaaa"] },
      { id: 1, name: "先讲方案", say: "", slot: 1, of: ["bbbbbbbb", "dddddddd"] },
    ],
  };
  const placed = place(says, view);
  expect([...placed.of.entries()].sort()).toEqual([
    ["a", 0],
    ["d", 0],
    ["e", 0],
    ["f", 1],
  ]);
  const e = { ...EVENT, here: 0 };
  const r = roomFrom(e, says, view, "", "off", 0);
  expect(r.views.map((v) => [v.name, v.n, v.says.map((x) => x.id)])).toEqual([
    ["先讲问题", 3, ["x~aaaaaaaa"]],
    ["先讲方案", 1, ["x~dddddddd"]],
  ]);
  expect(r.off.map((x) => x.id)).toEqual(["x~bbbbbbbb"]);
  expect(r.loose).toEqual([]);
  expect(r.agree).toBeNull();
});

test("a person who liked a thought and its repeat leans to it once, as the summary counts them; liking another view as well leaves them undecided", () => {
  const voter = "v";
  const root = thought("x~aaaaaaaa", "a", [voter]);
  const repeat: Thought = { ...thought("x~bbbbbbbb", "b", [voter, "a"]), mark: "dup", dupOf: "x~aaaaaaaa" };
  const other = thought("x~cccccccc", "c", [voter]);
  const view: ViewDoc = {
    t: 1,
    n: 3,
    agree: "",
    views: [
      { id: 0, name: "一", say: "", slot: 0, of: ["aaaaaaaa"] },
      { id: 1, name: "二", say: "", slot: 1, of: ["cccccccc"] },
    ],
  };
  const placed = place([root, repeat, other], view, { me: voter });
  expect(placed.mine).toBe("u");
  expect([...placed.of.entries()].sort()).toEqual([
    ["a", 0],
    ["b", 0],
    ["c", 1],
  ]);
  expect(outOf([root, repeat, other]).map((x) => [x.id, x.likes])).toEqual([
    ["x~aaaaaaaa", 2],
    ["x~cccccccc", 1],
  ]);
});
