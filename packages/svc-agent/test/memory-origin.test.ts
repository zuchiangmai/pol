import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { AgentStore, agentDbPath, MAX_BOT_MEMORIES } from "../src/store.ts";

const scope = { city: "city", owner: "owner", bot: "editor" };
const article = { topic: "Style", text: "Lead with an example." };
const markdown = "# MEMORY.md\n\n## Style\n- Lead with an example.\n";

test("a workspace can repeat an approved fact but cannot transfer its approval to another text, topic, or scope", () => {
  const store = new AgentStore(":memory:");
  try {
    const saved = store.saveMemory({ ...scope, ...article, origin: "owner", kind: "article", now: 1 });
    expect(saved).toMatchObject({ origin: "owner", kind: "article" });
    const rewritten = store.setMemoryMarkdown({ ...scope, markdown: `${markdown}- Another fact.\n`, now: 2 });
    expect(rewritten[0]).toEqual(saved);
    expect(rewritten[1]?.origin).toBe("agent");
    for (const other of [{ owner: "other" }, { bot: "other" }, { city: "other" }]) {
      const [copy] = store.setMemoryMarkdown({ ...scope, ...other, markdown, now: 3 });
      expect(copy).toMatchObject({ id: saved.id, origin: "agent" });
      expect(copy?.kind ?? "general").toBe("general");
    }
    for (const [topic, text] of [
      ["News", article.text],
      [article.topic, "Use a quote."],
    ]) {
      store.saveMemory({ ...scope, ...article, id: saved.id, origin: "owner", kind: "article", now: 4 });
      const [edit] = store.setMemoryMarkdown({ ...scope, markdown: `- [${saved.id}] (${topic}): ${text}\n`, now: 4 });
      expect(edit).toMatchObject({ id: saved.id, origin: "agent", topic, text });
      expect(edit?.kind ?? "general").toBe("general");
    }
  } finally {
    store.close();
  }
});

test("legacy rows stay unattributed across migration and explicit classifications survive unrelated changes and restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-memory-origin-"));
  const path = agentDbPath(dir);
  const db = new DatabaseSync(path);
  db.exec(`create table agent_memories (
    city text, owner_did text, bot_id text, id text, topic text, text text, tainted integer, updated_at integer,
    primary key (city, owner_did, bot_id, id)
  ) strict;
  insert into agent_memories values ('city','owner','editor','old','Style','Lead with an example.',0,1)`);
  db.close();
  let store = new AgentStore(path);
  const read = () => store.listMemories(scope.city, scope.owner, scope.bot);
  try {
    expect(read()[0]).not.toHaveProperty("origin");
    const [same] = store.setMemoryMarkdown({ ...scope, markdown, now: 2 });
    expect(same?.origin ?? "unknown").toBe("unknown");
    const approved = store.saveMemory({ ...scope, ...article, origin: "owner", kind: "article", now: 3 });
    expect(approved).toMatchObject({ id: "old", kind: "article", origin: "owner" });
    const profile = store.saveMemory({ ...scope, origin: "owner", kind: "profile", text: "Prefer concise replies.", now: 4 });
    const extra = store.saveMemory({ ...scope, text: "Project notes.", now: 5 });
    expect(store.deleteMemory(scope.city, scope.owner, scope.bot, extra.id)).toBe(true);
    store.close();
    store = new AgentStore(path);
    expect(read()).toEqual([profile, approved]);
    const changed = store.saveMemory({ ...scope, ...article, id: "old", origin: "owner", kind: "project", now: 6 });
    expect(changed).toMatchObject({ id: "old", kind: "project", origin: "owner" });
    const edit = store.saveMemory({ ...scope, ...article, id: "old", text: "Lead with an anecdote.", origin: "owner", now: 7 });
    expect(edit.kind ?? "general").toBe("general");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deletion followed by a replay cannot resurrect an approval, even for the same deterministic ID", () => {
  const store = new AgentStore(":memory:");
  try {
    const saved = store.saveMemory({ ...scope, ...article, origin: "owner", kind: "article", now: 1 });
    expect(store.deleteMemory(scope.city, scope.owner, scope.bot, saved.id)).toBe(true);
    expect(store.getMemoryMarkdown(scope.city, scope.owner, scope.bot)).not.toContain(article.text);
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toEqual([]);
    const [copy] = store.setMemoryMarkdown({ ...scope, markdown, now: 2 });
    expect(copy).toMatchObject({ id: saved.id, origin: "agent" });
    expect(copy?.kind ?? "general").toBe("general");
    const unverified = store.saveMemory({ ...scope, ...article, kind: "article", now: 3 });
    expect(unverified.kind ?? "general").toBe("general");
    expect(unverified.origin).not.toBe("owner");
  } finally {
    store.close();
  }
});

test("a direct confirmation applies to the surviving row when identical text was seen under another ID or topic casing", () => {
  const store = new AgentStore(":memory:");
  try {
    for (const changes of [{ id: "explicit" }, { topic: "style" }]) {
      store.setMemoryMarkdown({ ...scope, markdown: "", now: 1 });
      store.setMemoryMarkdown({ ...scope, markdown, now: 2 });
      const saved = store.saveMemory({ ...scope, ...article, ...changes, origin: "owner", kind: "profile", now: 3 });
      expect(saved).toMatchObject({ origin: "owner", kind: "profile", updatedAt: 3 });
      expect(store.listMemories(scope.city, scope.owner, scope.bot)).toEqual([saved]);
    }
  } finally {
    store.close();
  }
});

test("only one confirmed opening survives a change, even when the workspace already suggested its replacement", () => {
  const store = new AgentStore(":memory:");
  const topic = "Article opening";
  const first = "Open with a question.";
  const second = "Open with a speaker example.";
  const read = () => store.listMemories(scope.city, scope.owner, scope.bot);
  try {
    store.setMemoryMarkdown({ ...scope, markdown: `## ${topic}\n- ${second}\n`, now: 1 });
    const previous = store.saveMemory({ ...scope, topic, text: first, origin: "owner", kind: "article", now: 2 });
    const changed = store.saveMemory({ ...scope, topic, text: second, origin: "owner", kind: "article", now: 3 });
    expect(changed).toMatchObject({ origin: "owner", kind: "article", id: previous.id, text: second });
    expect(read()).toEqual([changed]);
    expect(store.getMemoryMarkdown(scope.city, scope.owner, scope.bot)).not.toContain(first);
    const ordinary = store.saveMemory({ ...scope, topic, text: first, origin: "owner", now: 4 });
    expect(() => store.saveMemory({ ...scope, topic, text: first, origin: "owner", kind: "article", now: 5 })).toThrow();
    expect(read()).toEqual([ordinary, changed]);
  } finally {
    store.close();
  }
});

test("saving a multi-paragraph project note preserves the whole entry and rejects ambiguous legacy bullets atomically", () => {
  const store = new AgentStore(":memory:");
  try {
    const save = (text: string) => store.saveMemory({ ...scope, origin: "owner", kind: "project", topic: "Course", text, now: 1 });
    const first = save("Intro\r\n\r\nSecond paragraph\r\n  Indented detail");
    expect(first).toMatchObject({ origin: "owner", kind: "project", text: "Intro\n\nSecond paragraph\n  Indented detail" });
    expect(() => save("[test] (example): something else")).toThrow();
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toEqual([first]);
  } finally {
    store.close();
  }
});

test("a plain save cannot silently replace or declassify a confirmed opening with matching text", () => {
  const store = new AgentStore(":memory:");
  const note = { ...scope, topic: "Article opening", text: "Open with a question.", now: 7 };
  try {
    const first = store.saveMemory({ ...note, origin: "owner", kind: "article" });
    for (const change of [{}, { id: "other" }, { topic: "article OPENING" }]) {
      expect(() => store.saveMemory({ ...note, ...change })).toThrow();
      expect(() => store.saveMemory({ ...note, ...change, origin: "owner" })).toThrow();
    }
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toEqual([first]);
  } finally {
    store.close();
  }
});

test("ordinary notes do not evict the confirmed opening when memory is full", () => {
  const store = new AgentStore(":memory:");
  try {
    const saved = store.saveMemory({ ...scope, ...article, origin: "owner", kind: "article", now: 1 });
    for (let i = 1; i <= MAX_BOT_MEMORIES; i++) {
      store.saveMemory({ ...scope, text: `Item ${i}`, now: i + 1 });
    }
    const all = store.listMemories(scope.city, scope.owner, scope.bot);
    expect(all).toHaveLength(MAX_BOT_MEMORIES);
    expect(all).toContainEqual(saved);
  } finally {
    store.close();
  }
});

test.each(["profile", "project"] as const)("plain saves cannot implicitly reclassify a %s entry by text or field name", (kind) => {
  const store = new AgentStore(":memory:");
  const note = { ...scope, topic: "Notes", text: "Name: Example", now: 1 };
  try {
    const first = store.saveMemory({ ...note, origin: "owner", kind });
    for (const change of [{}, { id: "other" }, { topic: "NOTES" }]) {
      expect(() => store.saveMemory({ ...note, ...change })).toThrow();
      expect(() => store.saveMemory({ ...note, ...change, origin: "owner", kind: "general" })).toThrow();
    }
    const other = store.saveMemory({ ...note, text: "Name: Another", now: 2 });
    expect(other.id).not.toBe(first.id);
    expect(store.listMemories(scope.city, scope.owner, scope.bot)).toContainEqual(first);
    expect(store.saveMemory({ ...note, origin: "owner", kind, now: 3 })).toMatchObject({ id: first.id, kind });
  } finally {
    store.close();
  }
});
