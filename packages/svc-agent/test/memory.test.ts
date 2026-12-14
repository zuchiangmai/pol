import { expect, test } from "vitest";
import { skillCard } from "../src/bot-skills.ts";
import { AgentStore, MAX_BOT_MEMORIES, MAX_BOT_MEMORY_BYTES } from "../src/store.ts";

const scope = { city: "city", owner: "owner", bot: "editor" };
const skill = { name: "Garden report", summary: "Compare two reports", steps: ["Read both reports", "List verified differences"] };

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

test("equal text does not collapse explicit facts, unrelated scopes or skills", () => {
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
    expect(store.saveMemory({ ...b, topic: "Private", text: "Spanish", tainted: true }, "fact")).toMatchObject({
      topic: "Private",
      tainted: false,
    });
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
    expect(updated).toMatchObject({ id: first.id, text: next.text, tainted: false });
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
