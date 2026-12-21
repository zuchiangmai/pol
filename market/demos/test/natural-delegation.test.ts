import { expect, test } from "vitest";
import { naturalDelegation } from "../src/natural-delegation.ts";

const bots = [
  { id: "trad", name: "閱讀助手" },
  { id: "read", name: "阅读助手" },
  { id: "review", name: "审稿助手" },
  { id: "en", name: "Reader" },
  { id: "edit", name: "Review Bot" },
  { id: "short", name: "Review" },
  { id: "code", name: "Code (v2)" },
];

test.each([
  ["请让阅读助手在后台核对费用，不用等", ["read"]],
  ["请让阅读助手在后台核对费用，不必等。", ["read"]],
  ["請讓閱讀助手在後台核對費用，不必等。", ["trad"]],
  ["请让阅读助手帮我写一句简介", ["read"]],
  ["请让阅读助手在后台帮我写一句简介，写好后告诉我", ["read"]],
  ["让 Reader 后台检查报名规则", ["en"]],
  ["请让阅读助手和审稿助手分别帮我核对时间和座位，完成后回复我", ["read", "review"]],
  ["麻烦阅读助手和审稿助手各自在后台给出一个建议", ["read", "review"]],
  ["请让 Reader 在后台统计报名人数，稍后提醒我", ["en"]],
  ["请让阅读助手帮我写一段不会超过五十字的介绍", ["read"]],
  ["请阅读助手和审稿助手分别写一句简介", ["read", "review"]],
  ["让 Reader 稍后整理会议记录", ["en"]],
  ["帮我请审稿助手、阅读助手和 Reader 一起分析这份报告。", ["review", "read", "en"]],
  ["麻烦让审稿助手审核活动文案", ["review"]],
  ["請讓 Reader 幫我寫摘要", ["en"]],
  ["Ask Review Bot to proofread the invitation.", ["edit"]],
  ["  Please ask   READER and Review Bot to check the event time ", ["en", "edit"]],
  ["Ask Review, Code (v2), and Reader to compare the drafts", ["short", "code", "en"]],
] as const)("resolves an explicit private request in addressee order: %s", (ask, ids) => {
  expect(naturalDelegation(ask, bots)).toEqual(ids);
});

test.each([
  "请让@阅读助手写简介",
  "请让阅读助手和＠审稿助手一起写简介",
  "请让阅读助手告诉 @Reader",
  "阅读助手帮我写过一段话",
  "请阅读助手的简介并分析",
  "介绍一下阅读助手和审稿助手",
  "让阅读助手知道这件事了吗？",
  "假如请阅读助手帮我写简介会怎样",
  "请让阅读助手不用核对费用",
  "请让阅读助手不用在后台核对费用",
  "请让阅读助手核对费用，不用等我确认",
  "请让阅读助手别核对费用，不用等",
  "请让阅读助手不要帮我写简介",
  "请让阅读助手先别写简介",
  "例如：让阅读助手写一句简介",
  "“请让阅读助手写简介”",
  "请让阅读助手写简介，只是举例",
  "请让阅读助手写简介，这只是一个例子",
  "请让阅读助手帮我",
  "请让阅读助手在后台帮我",
  "请让阅读助手在后台，等我确认",
  "让阅读助手在后台是否可以",
  "请让阅读助手在后台先不要做",
  "请让阅读助手",
  "让阅读助手二号帮我写简介",
  "让阅读助手和陌生助手写简介",
  "让阅读助手写简介，再让陌生助手润色",
  "请阅读助手或审稿助手帮我写简介",
  "让阅读助手、审稿助手、Reader、Review 分别写简介",
  "请阅读助手和阅读助手分别写简介",
  "Ask ReaderOne to review the invitation",
  "Ask Readerto review the invitation",
  "Ask Readerand Review Bot to review the invitation",
  "Ask Reader and another bot to review the invitation",
  "Ask Reader to draft it and ask Writer to edit it",
  "Ask Reader to draft it. Ask Writer to edit it",
  "Ask Reader to draft it and Writer to edit it",
  "Ask Reader to draft it, Writer to edit it",
  "Ask Review Bot or Reader to review it",
  "I could ask Reader to summarize it",
  "Don't ask Reader to write this",
  "Ask Reader not to write this",
  "Ask Reader to maybe write this",
  "Ask Reader to write this?",
  "Ask Reader to write this, for example",
  "Ask Reader to 'write this'",
  "Ask Reader to",
  "Ask Reader to ...",
  "Ask Reader about the event",
  "Ask Reader to write this\n> Ask Review Bot to proofread it",
  "Ask Code v2 to review",
])("does not route an incomplete, ambiguous, or indirect request: %s", (ask) => {
  expect(naturalDelegation(ask, bots)).toEqual([]);
});

test("ambiguous display names invalidate the entire selection", () => {
  expect(naturalDelegation("Ask Reader and Review Bot to write it", [...bots, { id: "other", name: "review  bot" }])).toEqual([]);
  expect(naturalDelegation("请审稿助手和阅读助手帮我写简介", [...bots, { id: "other", name: "阅读助手" }])).toEqual([]);
  expect(naturalDelegation("Ask Reader to write it", [])).toEqual([]);
});
