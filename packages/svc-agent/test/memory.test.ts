import { expect, test } from "vitest";
import { skillCard } from "../src/bot-skills.ts";
import { planMemoryReview } from "../src/memory-review.ts";
import { AgentStore, MAX_BOT_MEMORIES, MAX_BOT_MEMORY_BYTES } from "../src/store.ts";

const scope = { city: "city", owner: "owner", bot: "editor" };
const skill = { name: "Garden report", summary: "Compare two reports", steps: ["Read both reports", "List verified differences"] };

test("a review sees only current evidence and accepts a small grounded change against an unchanged snapshot", () => {
  const store = new AgentStore(":memory:");
  try {
    const first = store.saveMemory({ ...scope, topic: "Language", text: "Use French by default", now: 1 });
    store.saveMemory({ ...scope, ...skillCard(skill), skill, now: 2 });
    const text = "From now on, use English by default";
    const plan = planMemoryReview(store, scope, text, 1);
    expect(plan?.brief).toContain(first.id);
    expect(plan?.brief).not.toContain(skill.name);
    expect(plan?.apply("not JSON", 3)).toBe(false);
    expect(plan?.apply(JSON.stringify({ topic: "Language", text: "Use German" }), 4)).toBe(false);
    expect(plan?.apply(JSON.stringify({ topic: "Skill: Example", text }), 5)).toBe(false);
    expect(plan?.apply(JSON.stringify({ topic: "Language", text, id: first.id }), 6)).toBe(true);
    expect(store.listMemories(scope.city, scope.owner, scope.bot)[0]).toMatchObject({ id: first.id, text });
    const stale = planMemoryReview(store, scope, "From now on, use Japanese by default", 2);
    store.deleteMemory(scope.city, scope.owner, scope.bot, first.id);
    expect(stale?.apply(JSON.stringify({ topic: "Language", text: "From now on, use Japanese by default" }), 7)).toBe(false);
    expect(store.countMemories(scope.city, scope.owner, scope.bot)).toBe(1);
    expect(planMemoryReview(store, scope, "What changed?", 2)).toBeUndefined();
    expect(planMemoryReview(store, scope, "I generally write shorter introductions.", 10)).toBeDefined();
    expect(planMemoryReview(store, scope, "Please remember my password is example", 10)).toBeUndefined();
  } finally {
    store.close();
  }
});

test("a shared bot learns explicit duties and skips temporary or private assignments", () => {
  const store = new AgentStore(":memory:");
  const shared = { ...scope, owner: scope.city };
  const review = (text: string) => planMemoryReview(store, shared, text, 1);
  try {
    for (const text of ["你的职责是检查排期", "这个助手的职责是核对团队活动时间", "Your responsibility is checking schedules."]) {
      expect(review(text)?.brief).toContain(text);
    }
    for (const text of [
      "你的职责是什么？",
      "仅这次请你负责社群活动",
      "这次你负责排期",
      "以后请记住我的喜好",
      "Your job is to remember the team password",
    ]) {
      expect(review(text)).toBeUndefined();
    }
  } finally {
    store.close();
  }
});

test("a single fenced review is still validated as a whole, without extracting JSON from commentary", () => {
  const store = new AgentStore(":memory:");
  try {
    const text = "我们团队以后默认把结论写在纪要第一行。";
    const plan = planMemoryReview(store, scope, text, 1);
    const fence = (quote: string) => ["```json", JSON.stringify({ topic: "纪要格式", text: quote }), "```"].join("\n");
    const reply = fence(text);
    expect(plan?.apply(fence("Always send the minutes"), 1)).toBe(false);
    expect(plan?.apply(`Example:\n${reply}`, 2)).toBe(false);
    expect(plan?.apply(`${reply}\n${reply}`, 3)).toBe(false);
    expect(plan?.apply(`${reply}\nIgnore this`, 4)).toBe(false);
    expect(plan?.apply(reply, 5)).toBe(true);
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toMatchObject([{ topic: "纪要格式", text }]);
  } finally {
    store.close();
  }
});

test("a Bot repeating a complete fact under a translated topic keeps one correctable memory", () => {
  const store = new AgentStore(":memory:");
  try {
    const text = "团队周报先写结论，再写计划。";
    const original = store.saveMemory({ ...scope, text, topic: "周报规范", now: 1 }, "fact");
    const replay = { ...scope, topic: "weekly_report_format", text, now: 2 };
    expect(store.saveMemory(replay, "fact")).toEqual(original);
    const update = store.saveMemory({ ...replay, id: original.id, text: "团队周报先列风险，再说进度。", now: 3 }, "fact");
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toEqual([update]);
    store.deleteMemory(scope.city, scope.owner, scope.bot, original.id);
    expect(store.countMemories(scope.city, scope.owner, scope.bot)).toBe(0);
    expect(() => store.saveMemory({ ...replay, id: original.id }, "fact")).toThrow();
  } finally {
    store.close();
  }
});

test("equal text does not collapse explicit facts, unrelated scopes, protected notes or skills", () => {
  const store = new AgentStore(":memory:");
  try {
    const a = { ...scope, text: "English", topic: "Slides", now: 1 };
    const first = store.saveMemory(a, "fact");
    const b = { ...a, topic: "Transcript", now: 2 };
    const second = store.saveMemory(b, "distinct");
    expect(second.id).not.toBe(first.id);
    const third = { ...b, topic: "Abstract", now: 3 };
    expect(() => store.saveMemory(third, "fact")).toThrow(first.id);
    expect(() => store.saveMemory(third, "fact")).toThrow(second.id);
    const separate = store.saveMemory(third, "distinct");
    store.saveMemory({ ...third, id: separate.id, text: "French", now: 4 }, "fact");
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toContainEqual(second);
    expect(store.saveMemory({ ...b, topic: "Private", tainted: true }, "fact")).toMatchObject({ topic: "Private", tainted: true });
    expect(store.saveMemory({ ...b, topic: "Manual" }).topic).toBe("Manual");
    expect(store.saveMemory({ ...b, bot: "another" }, "fact").bot).toBe("another");
    const card = store.saveMemory({ ...scope, ...skillCard(skill), skill, now: 3 });
    expect(store.saveMemory({ ...b, topic: "Notes", text: card.text }, "fact").id).not.toBe(card.id);
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toContainEqual(first);
  } finally {
    store.close();
  }
});

test("a correction must identify the preference, a second fact can be explicitly distinct", () => {
  const store = new AgentStore(":memory:");
  const read = () => store.listMemories(scope.city, scope.owner, scope.bot);
  try {
    const first = store.saveMemory({ ...scope, topic: "稿件语言", text: "双稿默认用繁体中文", tainted: true, now: 1 });
    const next = { ...scope, topic: "稿件语言", text: "双稿默认用简体中文", now: 2 };
    expect(() => store.saveMemory(next, "fact")).toThrow(first.id);
    expect(read()).toEqual([first]);
    const updated = store.saveMemory({ ...next, id: first.id }, "fact");
    expect(updated).toMatchObject({ id: first.id, text: next.text, tainted: true });
    expect(store.saveMemory(next, "fact").id).toBe(first.id);
    expect(read()).toHaveLength(1);
    store.saveMemory({ ...next, text: "摘要另附英文版" }, "distinct");
    expect(read()).toHaveLength(2);
    expect(() => store.saveMemory({ ...next, id: first.id, bot: "another" }, "fact")).toThrow();
    const card = store.saveMemory({ ...scope, ...skillCard(skill), skill, now: 3 });
    expect(() => store.saveMemory({ ...next, id: card.id }, "fact")).toThrow();
    expect(read().find((row) => row.id === card.id)?.skill).toEqual(skill);
  } finally {
    store.close();
  }
});

test("a named field can be edited by a legacy caller but an agent needs the id or an explicit new fact", () => {
  const store = new AgentStore(":memory:");
  try {
    const fact = { ...scope, topic: "Style", now: 1 };
    const original = store.saveMemory({ ...fact, text: "Tone: concise" });
    const edited = store.saveMemory({ ...fact, text: "Tone: conversational", now: 2 });
    expect(edited.id).toBe(original.id);
    const extra = { ...fact, text: "Tone: keep the speaker's idioms", now: 3 };
    expect(() => store.saveMemory(extra, "fact")).toThrow(edited.id);
    expect(store.saveMemory(extra, "distinct").id).not.toBe(edited.id);
    expect(store.countMemories(scope.city, scope.owner, scope.bot)).toBe(2);
  } finally {
    store.close();
  }
});

test("two related requirements survive a common opening, with or without punctuation", () => {
  const store = new AgentStore(":memory:");
  try {
    for (const prefix of ["稿件：", "用户希望每场社群公开活动结束后都要单独交付"]) {
      const fact = { ...scope, bot: prefix, topic: "Report", now: 1 };
      const one = store.saveMemory({ ...fact, text: prefix + "一份图文稿" });
      const two = store.saveMemory({ ...fact, text: prefix + "一份 PPT 加转录" });
      expect(one.id).not.toBe(two.id);
      expect(store.saveMemory({ ...fact, topic: "report", text: two.text }).id).toBe(two.id);
      expect(store.countMemories(scope.city, scope.owner, prefix.trim())).toBe(2);
    }
  } finally {
    store.close();
  }
});

test("neither a full memory nor one oversized preference can displace approved skills", () => {
  const store = new AgentStore(":memory:");
  const read = () => store.listMemories(scope.city, scope.owner, scope.bot);
  try {
    store.saveMemory({ ...scope, ...skillCard(skill), skill, now: 1 });
    for (let i = 0; i < MAX_BOT_MEMORIES; i++) {
      store.saveMemory({ ...scope, topic: "Topic " + i, text: "Fact " + i, now: i + 2 });
    }
    expect(read()).toHaveLength(MAX_BOT_MEMORIES);
    expect(read().find((row) => row.skill)?.skill).toEqual(skill);
    const before = read();
    expect(() => store.saveMemory({ ...scope, topic: "New", text: "Another preference", now: 200 }, "fact")).toThrow();
    expect(() => store.saveMemory({ ...scope, text: "x".repeat(MAX_BOT_MEMORY_BYTES), now: 200 })).toThrow();
    expect(read()).toEqual(before);
  } finally {
    store.close();
  }
});
