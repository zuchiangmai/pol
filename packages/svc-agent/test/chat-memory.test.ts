import { expect, test } from "vitest";
import { applyMemoryChange, prepareMemoryChange, readChatMemories } from "../src/chat-memory.ts";
import { AgentStore, MAX_BOT_MEMORIES } from "../src/store.ts";

const scope = { city: "room", owner: "reader", bot: "notes" };
const article = { action: "save", kind: "article", text: "Open with a question." };
const profile = { action: "save", kind: "profile", topic: "Style", text: "Start with a summary." };

test("confirmation binds the exact note, reports its channel and never turns a skill or workspace edit into a confirmed fact", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const change = prepareMemoryChange(store, scope, profile);
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toEqual([]);
    applyMemoryChange(store, scope, change, "conversation", 10);
    const recall = () => readChatMemories(store, scope, {}, "conversation").memories;
    expect(recall()).toMatchObject([{ id: change.id, text: profile.text, source: "confirmed in this chat", origin: "owner" }]);
    const correction = prepareMemoryChange(store, scope, { ...profile, id: change.id, text: "Start with an example." });
    expect(correction.previous).toBe(profile.text);
    store.saveMemory({ ...scope, topic: "New", text: "Another note", now: 12 });
    applyMemoryChange(store, scope, correction, "conversation", 13);
    expect(recall()).toContainEqual(expect.objectContaining({ id: change.id, text: correction.text, source: "confirmed in this chat" }));
    expect(() => applyMemoryChange(store, scope, correction, "conversation", 14)).toThrow();
    store.saveMemory({ ...scope, topic: "Style", text: "A new fact", origin: "agent", now: 15 });
    expect(recall()).toContainEqual(expect.objectContaining({ text: "A new fact", origin: "agent", source: "assistant workspace" }));
    expect(readChatMemories(store, { ...scope, bot: "other" }, {}, "conversation").memories).toEqual([]);
  } finally {
    await store.close();
  }
});

test("opening replacement and removal are scoped to the reviewed version, including stale creates", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const first = prepareMemoryChange(store, scope, article);
    const second = prepareMemoryChange(store, scope, { ...article, text: "Open with the main idea." });
    applyMemoryChange(store, scope, first, "conversation", 1);
    expect(() => applyMemoryChange(store, scope, second, "conversation", 2)).toThrow();
    const remove = prepareMemoryChange(store, scope, { action: "forget", kind: "article" });
    const change = prepareMemoryChange(store, scope, { ...article, text: "Open with the main idea." });
    expect(change).toMatchObject({ id: first.id, previous: first.text });
    applyMemoryChange(store, scope, change, "conversation", 3);
    expect(() => applyMemoryChange(store, scope, remove, "conversation", 4)).toThrow();
    const latest = prepareMemoryChange(store, scope, { action: "forget", kind: "article" });
    expect(latest.text).toBe(change.text);
    applyMemoryChange(store, scope, latest, "conversation", 5);
    expect(() => applyMemoryChange(store, scope, change, "conversation", 6)).toThrow();
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toEqual([]);
    expect(() => prepareMemoryChange(store, scope, { ...article, text: "Publish this." })).toThrow();
    expect(() => prepareMemoryChange(store, scope, { action: "forget" })).toThrow();
  } finally {
    await store.close();
  }
});

test("one approval cannot remove another entry by implicit matching or eviction", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    for (let i = 0; i < MAX_BOT_MEMORIES; i++) store.saveMemory({ ...scope, text: "Note " + i, now: i + 1 });
    const rows = () => store.listMemories(scope.city, scope.owner, scope.bot);
    const before = rows();
    expect(() => applyMemoryChange(store, scope, prepareMemoryChange(store, scope, article), "conversation", 100)).toThrow();
    expect(rows()).toEqual(before);
    expect(() => prepareMemoryChange(store, scope, { ...profile, text: "Note 0", topic: "General" })).toThrow();
    expect(() => prepareMemoryChange(store, scope, { ...profile, id: "unknown" })).toThrow();
  } finally {
    await store.close();
  }
});
