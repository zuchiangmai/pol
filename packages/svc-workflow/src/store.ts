import { DatabaseSync } from "node:sqlite";
import type { BoardAgent, BoardRule, BoardTask, Method, WorkRoom } from "@pol/contract/svc/workflow";
import { type Release, seedAgents, seedMethod } from "./rules.ts";
export type Consent = { bot: string; revision: string };
export interface Work {
  key: string;
  task: BoardTask;
  release: Release;
  source: string;
  selected: string;
  question: string;
  rounds: number;
  binding: string;
  pendingReply: string;
  pausedByHuman: boolean;
  reviewed: boolean;
  revoked: boolean;
  completedWrite: boolean;
}
export interface Registry {
  agent: BoardAgent;
  method: Method;
  rule: Release;
  history: Release;
  live: Release;
  consent: Consent;
  work: Work;
  room: WorkRoom;
  receipt: string;
  dispatch: string;
}
export class RegistryStore {
  readonly db: DatabaseSync;
  constructor(path: string, city: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS board(kind TEXT,id TEXT,body TEXT NOT NULL, PRIMARY KEY(kind,id)) STRICT; CREATE INDEX IF NOT EXISTS board_work ON board(json_extract(body,'$.task.ruleId')) WHERE kind='work';",
    );
    if (!this.get("receipt", "city")) {
      this.atomic(() => {
        this.put("receipt", "city", city);
        for (const a of seedAgents) this.put("agent", a.id, a);
        this.put("method", seedMethod.id, { ...seedMethod, contributor: city });
      });
    }
    if (this.get("receipt", "city") !== city) {
      this.close();
      throw new Error("Wrong city for this board.");
    }
  }
  atomic<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  get<K extends keyof Registry>(kind: K, id: string): Registry[K] | undefined {
    const row = this.db.prepare("SELECT body FROM board WHERE kind=? AND id=?").get(kind, id);
    return row ? JSON.parse(String(row.body)) : undefined;
  }
  all<K extends keyof Registry>(kind: K, limit = 1000): Registry[K][] {
    return this.db
      .prepare("SELECT body FROM board WHERE kind=? ORDER BY rowid DESC LIMIT ?")
      .all(kind, limit)
      .map((r) => JSON.parse(String(r.body)));
  }
  put<K extends keyof Registry>(kind: K, id: string, value: Registry[K]) {
    this.db
      .prepare("INSERT INTO board VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body")
      .run(kind, id, JSON.stringify(value));
  }
  drop(kind: keyof Registry, id: string) {
    this.db.prepare("DELETE FROM board WHERE kind=? AND id=?").run(kind, id);
  }
  pending(): Work[] {
    return this.db
      .prepare(
        "SELECT body FROM board WHERE kind='work' AND json_extract(body,'$.task.status') NOT IN ('completed','terminated') ORDER BY rowid",
      )
      .all()
      .map((r) => JSON.parse(String(r.body)));
  }
  cost(rule: BoardRule, start: number) {
    const row = this.db
      .prepare(
        "SELECT sum(case when json_extract(body,'$.task.createdAt')>=? then json_extract(body,'$.task.spent') else 0 end) spent,sum(json_extract(body,'$.task.held')+json_extract(body,'$.task.pending')) held FROM board WHERE kind='work' AND json_extract(body,'$.task.ruleId')=?",
      )
      .get(start, rule.id);
    return { spent: Number(row?.spent ?? 0), held: Number(row?.held ?? 0) };
  }
  purge(now: number) {
    this.db
      .prepare(
        "UPDATE board SET body=json_set(body,'$.messages',json(COALESCE((SELECT json_group_array(json(value)) FROM json_each(board.body,'$.messages') WHERE json_extract(value,'$.at')>?), '[]'))) WHERE kind='room' AND json_extract(body,'$.messages[0].at')<=?",
      )
      .run(now, now);
  }
  close() {
    this.db.close();
  }
}
