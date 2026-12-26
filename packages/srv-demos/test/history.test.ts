import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { BotHistoryIndex } from "../src/index.ts";

const scope = { ownerId: "alice", botId: "demos", threadId: "thr_a" };

function add(index: BotHistoryIndex, entryId: number, text: string): void {
  index.indexEntry({ ...scope, conversationId: 1, entryId, role: "user", text, createdAt: entryId });
}

describe("history search", () => {
  it("finds Chinese words, words beside Latin ones, and the start of a word", () => {
    const db = new DatabaseSync(":memory:");
    const index = new BotHistoryIndex(db);
    const texts = ["明天下午三点开筹备会，地点改到二楼", "把 SQLite 索引重建一遍", "先解压，缩小图片", "Schedule the rehearsal"];
    texts.forEach((text, at) => {
      add(index, at + 1, text);
    });
    const found = (query: string) => index.search({ ...scope, query }).map((hit) => hit.snippet);
    expect(found("筹备")).toEqual([texts[0]]);
    expect(found("地点 二楼")).toEqual([texts[0]]);
    expect(found("sqlite索引")).toEqual([texts[1]]);
    expect(found("压缩")).toEqual([]);
    expect(found("rehears")).toEqual([texts[3]]);
    expect(found("筹备 rehearsal")).toEqual([]);
    expect(found('"NEAR( *')).toEqual([]);
    expect(found("  ").length).toBe(4);
    db.close();
  });

  it("builds the new index once from the messages an older one held", () => {
    const db = new DatabaseSync(":memory:");
    add(new BotHistoryIndex(db), 1, "会议纪要发给大家");
    db.exec("DROP TABLE demos_bot_history_terms; CREATE VIRTUAL TABLE demos_bot_history_fts USING fts5(text)");
    const index = new BotHistoryIndex(db);
    expect(index.search({ ...scope, query: "纪要" })).toHaveLength(1);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'demos_bot_history_fts'").get()).toBeUndefined();
    add(index, 1, "会议纪要发给大家");
    add(new BotHistoryIndex(db), 2, "纪要第二版");
    expect(index.search({ ...scope, query: "纪要" })).toHaveLength(2);
    db.close();
  });
});
