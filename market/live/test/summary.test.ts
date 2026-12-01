import { expect, test } from "vitest";
import type { Thought, ViewDoc } from "../src/model.ts";
import {
  FULL_MS,
  freshOf,
  learnIn,
  learnOf,
  learnPrompt,
  MIN_VOICES,
  merge,
  mostViews,
  outOf,
  sortIn,
  sortPrompt,
  stepOf,
  viewsPrompt,
  voicesOf,
} from "../src/summary.ts";

const END = 1_000_000;
const sent = (id: string, by: string, host = false, at = 0) => ({ id: `x~${id}`, by, host, at, text: id, likes: 0 });

test("the room waits for four people, hosts aside and what was set aside as chat, before it is summarised", () => {
  const three = [sent("aaaaaaaa", "a"), sent("bbbbbbbb", "b"), sent("cccccccc", "c"), sent("dddddddd", "a"), sent("hhhhhhhh", "h", true)];
  expect(MIN_VOICES).toBe(4);
  expect(voicesOf(three, null)).toBe(3);
  expect(stepOf(null, three, 0, END)).toBe("");
  const four = [...three, sent("eeeeeeee", "e")];
  expect(stepOf(null, four, 0, END)).toBe("whole");
  const chat: ViewDoc = { t: 1, n: 5, views: [], agree: "", off: ["eeeeeeee"] };
  expect(voicesOf(four, chat)).toBe(3);
  expect(stepOf(chat, four, 120_000, END)).toBe("");
});

test("a summary made after the event's end settles the room: no more are asked for", () => {
  const says = ["a", "b", "c", "d", "e", "f", "g"].map((k) => sent(k.repeat(8), k));
  const before: ViewDoc = { t: END - 1, n: 4, views: [], agree: "" };
  const after: ViewDoc = { ...before, t: END + 1 };
  expect(stepOf(before, says, END + 120_000, END)).toBe("whole");
  expect(stepOf(after, says, END + 120_000, END)).toBe("");
});

const MENU: ViewDoc = {
  t: 100,
  n: 5,
  agree: "aaaaaaaa",
  off: ["ffffffff"],
  loose: [],
  full: 100,
  most: 2,
  views: [
    { id: 0, name: "先问题", say: "先把问题讲清楚", slot: 0, of: ["aaaaaaaa", "cccccccc"] },
    { id: 3, name: "先方案", say: "直接给方案", slot: 1, of: ["bbbbbbbb", "dddddddd"] },
  ],
};
const READ = [sent("aaaaaaaa", "a"), sent("bbbbbbbb", "b"), sent("cccccccc", "c"), sent("dddddddd", "d"), sent("ffffffff", "a")];

test("once there are views, new thoughts are sorted into them; the whole room is regrouped when the views allowed grow, ten minutes after the last regrouping, at the end, or for a summary from before", () => {
  const three = [...READ, sent("gggggggg", "e"), sent("hhhhhhhh", "a"), sent("iiiiiiii", "b")];
  expect(freshOf(MENU, three).map((x) => x.id)).toEqual(["x~gggggggg", "x~hhhhhhhh", "x~iiiiiiii"]);
  expect(stepOf(MENU, three, 200, END)).toBe("sort");
  expect(stepOf(MENU, READ, 200, END)).toBe("");
  const one = [...READ, sent("gggggggg", "e")];
  expect(stepOf(MENU, one, 200, END)).toBe("");
  expect(stepOf(MENU, one, 100 + 60_000, END)).toBe("sort");
  expect(stepOf({ ...MENU, loose: ["gggggggg"] }, one, 100 + 60_000, END)).toBe("");
  expect(FULL_MS).toBe(10 * 60_000);
  expect(stepOf(MENU, three, 100 + FULL_MS, END)).toBe("whole");
  expect(stepOf({ ...MENU, t: 5000 }, three, 100 + FULL_MS - 1, END)).toBe("sort");
  expect(stepOf({ ...MENU, most: 1 }, three, 200, END)).toBe("whole");
  const { full: _f, most: _m, ...before } = MENU;
  expect(stepOf(before, three, 200, END)).toBe("whole");
  expect(stepOf({ ...MENU, views: [] }, three, 200, END)).toBe("whole");
  expect(stepOf(MENU, READ, END + 1, END)).toBe("whole");
  expect(stepOf(MENU, READ, 200, END, true)).toBe("whole");
  expect(stepOf({ ...MENU, last: true }, READ, 200, END, true)).toBe("");
  expect(stepOf({ ...MENU, last: true }, three, 200, END, false)).toBe("sort");
  expect(stepOf({ ...MENU, t: 300 }, READ, END + 1, END)).toBe("whole");
  expect(stepOf({ ...MENU, t: END + 1 }, three, END + 120_000, END)).toBe("");
  expect(stepOf(MENU, [...three.slice(1)], 200, END)).toBe("whole");
});

test("the prompt for sorting lists the views there are, with a few of their thoughts, and numbers the new thoughts alone", () => {
  const says = [
    sent("aaaaaaaa", "a"),
    sent("bbbbbbbb", "b"),
    { ...sent("cccccccc", "c"), likes: 3 },
    sent("dddddddd", "d"),
    sent("ffffffff", "a"),
    sent("gggggggg", "e", false, 1),
    { ...sent("hhhhhhhh", "a", false, 2), re: "x~gggggggg" },
    { ...sent("iiiiiiii", "f", false, 3), re: "x~aaaaaaaa" },
  ];
  const fresh = freshOf(MENU, says);
  const [system, user] = sortPrompt("圆桌", MENU, says, fresh);
  expect(system?.content.startsWith("你把一场活动里新写下的想法分进已有的观点。")).toBe(true);
  expect(system?.content).toContain('{"views":[{"id":0,"of":[1,2]}],"skip":[3]}');
  expect(system?.content).toContain("（回应第 k 条）");
  expect(user?.content).toBe(
    [
      "这一场活动：圆桌",
      "已有的观点：",
      "0 | 先问题 | 先把问题讲清楚",
      "  · cccccccc",
      "  · aaaaaaaa",
      "3 | 先方案 | 直接给方案",
      "  · bbbbbbbb",
      "  · dddddddd",
      "新想法（共 3 条）：",
      "1 | 0 | P1 | gggggggg",
      "2 | 0 | P2 | （回应第 1 条）hhhhhhhh",
      "3 | 0 | P3 | （回应：aaaaaaaa）iiiiiiii",
    ].join("\n"),
  );
});

test("a sorting answer puts new thoughts into the views there are and leaves the old where they were; a view not listed or a number not sent is passed over", () => {
  const fresh = [sent("gggggggg", "e"), sent("hhhhhhhh", "a"), sent("iiiiiiii", "b"), sent("jjjjjjjj", "f")];
  const answer = {
    views: [
      { id: 0, of: [1, 9] },
      { id: 9, of: [2] },
      { id: "3", of: [3, 1] },
    ],
    skip: [4, 1, 0],
  };
  const got = sortIn(MENU, answer, fresh, 9, 50);
  expect(got).toEqual({
    t: 101,
    n: 9,
    agree: "aaaaaaaa",
    off: ["ffffffff", "jjjjjjjj"],
    loose: ["hhhhhhhh"],
    full: 100,
    most: 2,
    views: [
      { id: 0, name: "先问题", say: "先把问题讲清楚", slot: 0, of: ["aaaaaaaa", "cccccccc", "gggggggg"] },
      { id: 3, name: "先方案", say: "直接给方案", slot: 1, of: ["bbbbbbbb", "dddddddd", "iiiiiiii"] },
    ],
  });
  expect(sortIn(MENU, { views: [], skip: [] }, fresh, 9, 200)?.loose).toEqual(["gggggggg", "hhhhhhhh", "iiiiiiii", "jjjjjjjj"]);
  expect(sortIn(MENU, {}, fresh, 9, 200)).toBeUndefined();
  expect(sortIn(MENU, { views: "0" }, fresh, 9, 200)).toBeUndefined();
});

test("new views are learnt from the thoughts fitting none once they are three or a quarter of those with a stance, whichever is more, by two people, while the room may take one more view", () => {
  const one: ViewDoc = { ...MENU, views: MENU.views.slice(0, 1) };
  const says = [...READ, sent("gggggggg", "e"), sent("hhhhhhhh", "e"), sent("iiiiiiii", "f"), sent("kkkkkkkk", "h", true)];
  const three: ViewDoc = { ...one, loose: ["gggggggg", "hhhhhhhh", "iiiiiiii", "kkkkkkkk"] };
  expect(learnOf(three, says, 2).map((x) => x.id)).toEqual(["x~gggggggg", "x~hhhhhhhh", "x~iiiiiiii"]);
  expect(learnOf(three, says, 1)).toEqual([]);
  expect(learnOf({ ...one, loose: ["gggggggg", "hhhhhhhh"] }, says, 2)).toEqual([]);
  const lone = [...READ, sent("gggggggg", "e"), sent("hhhhhhhh", "e"), sent("iiiiiiii", "e")];
  expect(learnOf(three, lone, 2)).toEqual([]);
  expect(learnOf(null, says, 2)).toEqual([]);
  const named = (k: number): string[] => Array.from({ length: k }, (_, i) => `n${String(i).padStart(7, "0")}`);
  const four = [...says, sent("jjjjjjjj", "f")];
  const crowd = (k: number): ViewDoc => ({
    ...three,
    loose: ["gggggggg", "hhhhhhhh", "iiiiiiii", "jjjjjjjj"],
    views: [{ id: 0, name: "先问题", say: "", slot: 0, of: named(k) }],
  });
  const room = (k: number) => [...four, ...named(k).map((t, i) => sent(t, `w${i}`))];
  expect(learnOf(crowd(12), room(12), 2)).toHaveLength(4);
  expect(learnOf(crowd(16), room(16), 2)).toEqual([]);
});

test("the prompt for learning holds the views there are as given and numbers only the thoughts fitting none", () => {
  const [system, user] = learnPrompt("圆桌", MENU, [sent("gggggggg", "e"), sent("hhhhhhhh", "f")], 1);
  expect(system?.content.startsWith("你从一场活动里还没归进任何观点的想法中找出新的观点。")).toBe(true);
  expect(system?.content).toContain("最多 1 种");
  expect(system?.content).toContain("不得重复或改写已有的观点");
  expect(user?.content).toBe(
    "这一场活动：圆桌\n已有的观点：\n先问题 | 先把问题讲清楚\n先方案 | 直接给方案\n还没归类的想法（共 2 条）：\n1 | 0 | P1 | gggggggg\n2 | 0 | P2 | hhhhhhhh",
  );
});

test("learnt views are added after the views there are, which keep their ids, names, colours and thoughts; a view by one writer, or named as one there is, is not", () => {
  const left = [sent("gggggggg", "e"), sent("hhhhhhhh", "e"), sent("iiiiiiii", "f")];
  const prev: ViewDoc = { ...MENU, loose: ["gggggggg", "hhhhhhhh", "iiiiiiii"] };
  const answer = {
    views: [
      { name: "先问题", say: "", of: [1, 3] },
      { name: "一个人", say: "", of: [1, 2] },
      { name: "先试点", say: "小范围先试", of: [1, 3, 7] },
      { name: "再一个", say: "", of: [2, 3] },
    ],
  };
  const got = learnIn(prev, answer, left, 8, 50, 3);
  expect(got?.views).toEqual([...MENU.views, { id: 4, name: "先试点", say: "小范围先试", slot: 2, of: ["gggggggg", "iiiiiiii"] }]);
  expect(got).toMatchObject({ t: 101, n: 8, loose: ["hhhhhhhh"], full: 100, most: 2, agree: "aaaaaaaa" });
  expect(learnIn(prev, { views: [] }, left, 8, 50, 3)).toBeUndefined();
  expect(learnIn(prev, answer, left, 8, 50, 2)).toBeUndefined();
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
  const says = [
    sent("aaaaaaaa", "a"),
    sent("bbbbbbbb", "a"),
    sent("cccccccc", "b"),
    sent("dddddddd", "c"),
    sent("eeeeeeee", "d"),
    sent("ffffffff", "e"),
    sent("gggggggg", "f"),
  ];
  const answer = {
    views: [
      { name: "一个人", say: "", of: [1, 2] },
      { name: "两个人", say: "", of: [2, 3] },
      { name: "又两个", say: "", of: [4, 1] },
      { name: "第三种", say: "", of: [4, 5] },
    ],
    skip: [5, 3, 9],
    agree: 9,
  };
  const got = merge(null, answer, says, 5, 10, 2);
  expect(got?.views.map((v) => [v.name, v.of])).toEqual([
    ["两个人", ["bbbbbbbb", "cccccccc"]],
    ["又两个", ["dddddddd", "aaaaaaaa"]],
  ]);
  expect(got?.off).toEqual(["eeeeeeee"]);
  expect(got?.agree).toBe("");
  expect(got).toMatchObject({ loose: ["ffffffff", "gggggggg"], full: 10, most: 2 });
  expect(merge(null, { views: [{ name: "一个人", of: [1, 2] }] }, says, 5, 10, 2)).toBeUndefined();
  expect(merge(null, { views: [], skip: [1] }, says, 5, 10, 2)).toMatchObject({
    views: [],
    off: ["aaaaaaaa"],
    loose: ["bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee", "ffffffff", "gggggggg"],
  });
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

test("a first summary keeps its views only while four people, hosts aside, are left with a stance once the chat is set aside", () => {
  const four = [sent("aaaaaaaa", "a"), sent("bbbbbbbb", "b"), sent("cccccccc", "c"), sent("dddddddd", "d"), sent("hhhhhhhh", "h", true)];
  const chat = merge(null, { views: [{ name: "先问题", say: "", of: [1, 3] }], skip: [2, 4] }, four, 5, 100, 2);
  expect(chat).toMatchObject({ t: 100, n: 5, views: [], agree: "", off: ["bbbbbbbb", "dddddddd"], loose: [] });
  const five = [...four, sent("eeeeeeee", "e")];
  const kept = merge(null, { views: [{ name: "先问题", say: "", of: [1, 3] }], skip: [2] }, five, 6, 100, 2);
  expect(kept?.views.map((v) => v.of)).toEqual([["aaaaaaaa", "cccccccc"]]);
  expect(kept?.off).toEqual(["bbbbbbbb"]);
  const hosts = [
    sent("aaaaaaaa", "a"),
    sent("bbbbbbbb", "b"),
    sent("cccccccc", "c"),
    sent("hhhhhhhh", "h", true),
    sent("iiiiiiii", "h", true),
  ];
  expect(merge(null, { views: [{ name: "先问题", say: "", of: [1, 4, 5] }], skip: [] }, hosts, 5, 100, 2)?.views).toEqual([]);
});

const FULL = Array.from({ length: 200 }, (_, i) => `f${i.toString(16).padStart(7, "0")}`);
const PACKED: ViewDoc = {
  t: 100,
  n: 201,
  agree: "",
  off: [],
  loose: [],
  full: 100,
  most: 5,
  views: [
    { id: 0, name: "先问题", say: "", slot: 0, of: FULL },
    { id: 1, name: "先方案", say: "", slot: 1, of: ["zzzzzzzz"] },
  ],
};

test("a new thought sorted into a view already resting on 200 is not left fitting none: the sorting is dropped and the room regrouped whole", () => {
  const fresh = [sent("aaaaaaaa", "a"), sent("bbbbbbbb", "b"), sent("cccccccc", "c")];
  expect(
    sortIn(
      PACKED,
      {
        views: [
          { id: 0, of: [1] },
          { id: 1, of: [2] },
        ],
        skip: [3],
      },
      fresh,
      204,
      200,
    ),
  ).toBeUndefined();
  const next = sortIn(PACKED, { views: [{ id: 1, of: [1, 2] }], skip: [3] }, fresh, 204, 200);
  expect(next?.views.map((v) => v.of.length)).toEqual([200, 3]);
  expect(next?.loose).toEqual([]);
  const roomy: ViewDoc = {
    ...PACKED,
    views: [
      { id: 0, name: "先问题", say: "", slot: 0, of: FULL.slice(1) },
      { id: 1, name: "先方案", say: "", slot: 1, of: ["zzzzzzzz"] },
    ],
  };
  expect(sortIn(roomy, { views: [{ id: 0, of: [1] }] }, fresh, 204, 200)?.views[0]?.of).toHaveLength(200);
  const says = [...FULL.map((k, i) => sent(k, `p${i % 9}`)), sent("zzzzzzzz", "z"), ...fresh];
  expect(stepOf(roomy, says, 200, END)).toBe("sort");
  expect(stepOf(PACKED, says, 200, END)).toBe("whole");
});

test("a new thought answering one not among those numbered carries a short quote of it, so the model reads what it answers", () => {
  const old = { ...sent("aaaaaaaa", "a"), text: "预算应该先给社区活动再给设备采购因为大家更需要见面的机会而不是新机器" };
  const short = { ...sent("cccccccc", "c"), text: "先讲问题" };
  const reply = { ...sent("bbbbbbbb", "b"), re: "x~aaaaaaaa", text: "我不同意" };
  const again = { ...sent("dddddddd", "d"), re: "x~cccccccc", text: "问题早讲清了" };
  const gone = { ...sent("eeeeeeee", "e"), re: "x~gone0000", text: "回应一条不见了的" };
  const all = [old, short, reply, again, gone];
  const quoted = `（回应：${old.text.slice(0, 30)}…）我不同意`;
  const [sortSystem, sortUser] = sortPrompt("圆桌", MENU, all, [reply, again, gone]);
  expect(sortSystem?.content).toContain("（回应：");
  expect(sortUser?.content.split("\n").slice(-3)).toEqual([
    `1 | 0 | P1 | ${quoted}`,
    "2 | 0 | P2 | （回应：先讲问题）问题早讲清了",
    "3 | 0 | P3 | 回应一条不见了的",
  ]);
  const [learnSystem, learnUser] = learnPrompt("圆桌", MENU, [reply, short, again], 1, all);
  expect(learnSystem?.content).toContain("（回应：");
  expect(learnUser?.content.split("\n").slice(-3)).toEqual([
    `1 | 0 | P1 | ${quoted}`,
    "2 | 0 | P2 | 先讲问题",
    "3 | 0 | P3 | （回应第 2 条）问题早讲清了",
  ]);
  const [wholeSystem, wholeUser] = viewsPrompt("圆桌", [reply, gone], [], 2, all);
  expect(wholeSystem?.content).toContain("（回应：");
  expect(wholeUser?.content.split("\n").slice(-2)).toEqual([`1 | 0 | P1 | ${quoted}`, "2 | 0 | P2 | 回应一条不见了的"]);
});
