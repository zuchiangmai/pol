import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { AgentDb, agentSqlitePath, PERSONAL_JOB_RETENTION_MS } from "../src/agent-db.ts";
import type { MemoryScope } from "../src/modules.ts";
import { agentDbPath } from "../src/store.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const alice = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const bob = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const cityScope: MemoryScope = { slot: "city", city, ownerDid: city };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pol-agent-db-"));
  let time = Date.UTC(2026, 11, 1);
  const open = () => new AgentDb(agentSqlitePath(root), () => time);
  const opened: AgentDb[] = [];
  const db = () => {
    const next = open();
    opened.push(next);
    return next;
  };
  onTestFinished(() => {
    for (const each of opened) {
      try {
        each.close();
      } catch {}
    }
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    db,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test("agent.sqlite is its own WAL file beside host.sqlite, with a 5s busy timeout and cascading keys", () => {
  const { root, db } = fixture();
  const a = db();
  expect(agentSqlitePath(root)).not.toBe(agentDbPath(root));
  expect(existsSync(agentSqlitePath(root))).toBe(true);
  expect(existsSync(agentDbPath(root))).toBe(false);
  expect(a.pragma("journal_mode")).toBe("wal");
  expect(a.pragma("busy_timeout")).toBe("5000");
  expect(a.pragma("foreign_keys")).toBe("1");
  const raw = new DatabaseSync(agentSqlitePath(root), { readOnly: true });
  const tables = raw
    .prepare(
      "select name from sqlite_master where type in ('table') and name not like 'memories_fts_%' and name not like 'history_fts_%' and name not like 'sqlite_%' order by name",
    )
    .all()
    .map((row) => row.name);
  raw.close();
  expect(tables).toEqual([
    "history_fts",
    "job_events",
    "job_inbox",
    "job_step_writes",
    "jobs",
    "memories",
    "memories_fts",
    "notice_outbox",
    "routines",
    "work_items",
  ]);
});

test("two coordinators claiming the same item at the same version: exactly one wins, the other gets a conflict", () => {
  const { db } = fixture();
  const first = db();
  const second = db();
  const { item, created } = first.ensureWorkItem({
    city,
    ownerDid: city,
    kind: "event_recap",
    dedupeKey: "event_recap:ev1",
    title: "Write the recap of the Chiang Mai meetup",
    aboutJson: JSON.stringify({ event: "ev1" }),
    sourceHash: "h1",
  });
  expect(created).toBe(true);
  expect(
    second.ensureWorkItem({
      city,
      ownerDid: city,
      kind: "event_recap",
      dedupeKey: "event_recap:ev1",
      title: "x",
      aboutJson: "{}",
      sourceHash: "h1",
    }),
  ).toEqual({
    item,
    created: false,
  });
  const read = [first.getWorkItem(item.id), second.getWorkItem(item.id)];
  expect(read.map((row) => row?.version)).toEqual([1, 1]);
  const won = first.actOnWorkItem(item.id, "claim", { actor: alice, expectedVersion: 1 });
  const lost = second.actOnWorkItem(item.id, "claim", { actor: bob, expectedVersion: 1 });
  expect(won).toMatchObject({ ok: true, value: { state: "doing", assigneeDid: alice, version: 2 } });
  expect(lost).toEqual({ ok: false, reason: "conflict" });
  expect(second.getWorkItem(item.id)).toMatchObject({ assigneeDid: alice, version: 2 });
  expect(second.actOnWorkItem(item.id, "claim", { actor: bob, expectedVersion: 2 })).toEqual({ ok: false, reason: "invalid" });
  expect(second.actOnWorkItem(item.id, "snooze", { actor: bob, expectedVersion: 2, remindAt: 99 })).toMatchObject({
    ok: true,
    value: { state: "snoozed", remindAt: 99, version: 3 },
  });
  expect(first.actOnWorkItem(item.id, "dismiss", { actor: alice, expectedVersion: 3 })).toMatchObject({
    ok: true,
    value: { state: "dismissed" },
  });
  expect(first.actOnWorkItem(item.id, "reopen", { actor: alice, expectedVersion: 4 })).toMatchObject({
    ok: true,
    value: { state: "new", version: 5 },
  });
  expect(first.getWorkItem(item.id)?.assigneeDid).toBeUndefined();
  expect(first.actOnWorkItem("wi_missing", "claim", { actor: alice, expectedVersion: 1 })).toEqual({ ok: false, reason: "missing" });
  expect(first.listWorkItems(city, city, ["new"], 10).map((row) => row.id)).toEqual([item.id]);
  expect(first.listWorkItems(city, city, ["doing"], 10)).toEqual([]);
  expect(first.listWorkItems(city, alice, undefined, 10)).toEqual([]);
});

test("two editors updating one memory at the same version: exactly one wins, the other gets a conflict", () => {
  const { db } = fixture();
  const first = db();
  const second = db();
  const saved = first.insertMemory(cityScope, { kind: "rule", text: "公众号标题不超过 20 字", sourceRef: `did:${alice}` });
  expect(saved.version).toBe(1);
  const won = first.updateMemory(cityScope, saved.id, 1, { text: "公众号标题不超过 18 字", confirmedBy: alice });
  const lost = second.updateMemory(cityScope, saved.id, 1, { text: "公众号标题不超过 30 字" });
  expect(won).toMatchObject({ ok: true, value: { text: "公众号标题不超过 18 字", confirmedBy: alice, version: 2 } });
  expect(lost).toEqual({ ok: false, reason: "conflict" });
  expect(second.deleteMemory(cityScope, saved.id, 1)).toEqual({ ok: false, reason: "conflict" });
  expect(second.updateMemory({ ...cityScope, ownerDid: alice }, saved.id, 2, { text: "x" })).toEqual({ ok: false, reason: "missing" });
  expect(second.hotChars(cityScope)).toBe(13);
  expect(second.deleteMemory(cityScope, saved.id, 2)).toMatchObject({ ok: true });
  expect(first.listMemories(cityScope)).toEqual([]);
  expect(() => first.insertMemory(cityScope, { kind: "fact", text: "长".repeat(241), sourceRef: "job:1" })).toThrow();
});

test("trigram search finds Chinese, English and mixed memories; one- and two-character words fall back to a substring scan", () => {
  const { db } = fixture();
  const store = db();
  const zh = store.insertMemory(cityScope, { kind: "fact", text: "清迈分享会每月第一个周六在古城举办", sourceRef: "job:1" });
  const en = store.insertMemory(cityScope, {
    kind: "preference",
    text: "ZuTalk recaps open with the speaker's main question",
    sourceRef: "job:2",
  });
  const mixed = store.insertMemory(cityScope, { kind: "rule", text: "ZuTalk 文章标题不超过 20 字", sourceRef: "job:3" });
  store.insertMemory({ ...cityScope, ownerDid: alice }, { kind: "fact", text: "清迈分享会 is private to alice", sourceRef: "job:4" });

  const ids = (query: string) => store.searchMemories(cityScope, query, 10).map((hit) => hit.id);
  expect(ids("清迈分享会")).toEqual([zh.id]);
  expect(ids("ZuTalk").sort()).toEqual([en.id, mixed.id].sort());
  expect(ids("zutalk").sort()).toEqual([en.id, mixed.id].sort());
  expect(ids("ZuTalk 文章标题")).toEqual([mixed.id]);
  expect(ids("清迈")).toEqual([zh.id]);
  expect(ids("标题").sort()).toEqual([mixed.id]);
  expect(ids("ZuTalk 字")).toEqual([mixed.id]);
  expect(ids("100%")).toEqual([]);
  expect(ids('"quoted')).toEqual([]);
  expect(ids("   ")).toEqual([]);

  const [hit] = store.searchMemories(cityScope, "分享会", 10);
  expect(hit).toMatchObject({ id: zh.id, source: "memory" });
  expect(hit?.snippet).toContain("分享会");
  expect(hit?.score).toBeGreaterThan(0);
  expect(hit?.score).toBeLessThanOrEqual(1000);

  store.updateMemory(cityScope, zh.id, 1, { text: "清迈读书会改到周日" });
  expect(ids("分享会")).toEqual([]);
  expect(ids("读书会")).toEqual([zh.id]);
  store.deleteMemory(cityScope, zh.id);
  expect(ids("读书会")).toEqual([]);
});

test("an executing write is listed after a restart, and expired personal jobs are purged with everything they own", () => {
  const { db, advance } = fixture();
  const before = db();
  const personal = before.createJob({ city, ownerDid: alice, askerDid: alice, payerDid: alice, scope: "self", botId: "mine" });
  const shared = before.createJob({ city, ownerDid: city, askerDid: alice, payerDid: city, scope: "city", botId: "city-default" });
  const child = before.createJob({
    city,
    ownerDid: alice,
    askerDid: alice,
    payerDid: alice,
    scope: "self",
    botId: "mine",
    parentJobId: personal.id,
  });
  expect(personal.expiresAt).toBe(personal.createdAt + PERSONAL_JOB_RETENTION_MS);
  expect(shared.expiresAt).toBeUndefined();

  expect(before.moveJob(personal.id, ["queued"], "running")).toMatchObject({ ok: true, value: { state: "running" } });
  expect(before.moveJob(personal.id, ["queued"], "running")).toEqual({ ok: false, reason: "conflict" });
  expect(before.moveJob("job_missing", ["queued"], "running")).toEqual({ ok: false, reason: "missing" });
  expect(before.appendEvent(personal.id, "user", '{"text":"post it"}')).toBe(1);
  expect(before.appendEvent(personal.id, "assistant", '{"text":"ok"}')).toBe(2);
  before.pushInbox(personal.id, "steer", alice, '{"text":"shorter"}');
  before.pushInbox(personal.id, "followup", alice, '{"text":"then translate"}');
  before.pushInbox(personal.id, "steer", alice, '{"text":"and warmer"}');
  const started = before.beginWrite(personal.id, "call_1", "idem-1", "bulletin.post");
  expect(started).toMatchObject({ fresh: true, row: { phase: "executing" } });
  before.beginWrite(shared.id, "call_2", "idem-2", "archive.publish");
  expect(before.finishWrite(shared.id, "call_2", "committed", '{"cid":"bafy"}')).toBe(true);
  before.close();

  const after = db();
  expect(after.listInflightWrites()).toEqual([
    {
      jobId: personal.id,
      callId: "call_1",
      idempotencyKey: "idem-1",
      toolName: "bulletin.post",
      phase: "executing",
      updatedAt: started.row.updatedAt,
    },
  ]);
  expect(after.beginWrite(personal.id, "call_1", "idem-1", "bulletin.post")).toMatchObject({ fresh: false, row: { phase: "executing" } });
  expect(after.finishWrite(shared.id, "call_2", "aborted")).toBe(false);
  expect(after.getJob(personal.id)?.state).toBe("running");
  expect(after.takeInbox(personal.id, "steer").map((row) => row.payloadJson)).toEqual(['{"text":"shorter"}', '{"text":"and warmer"}']);
  expect(after.takeInbox(personal.id, "steer")).toEqual([]);
  expect(after.eventsAfter(personal.id, 1).map((row) => row.kind)).toEqual(["assistant"]);

  advance(PERSONAL_JOB_RETENTION_MS - 1);
  expect(after.purgeExpiredJobs()).toBe(0);
  advance(2);
  expect(after.purgeExpiredJobs()).toBe(2);
  expect(after.getJob(personal.id)).toBeUndefined();
  expect(after.getJob(child.id)).toBeUndefined();
  expect(after.getJob(shared.id)).toBeDefined();
  expect(after.eventsAfter(personal.id)).toEqual([]);
  expect(after.takeInbox(personal.id, "followup")).toEqual([]);
  expect(after.listInflightWrites()).toEqual([]);
});

test("leftover rows: none of an expired personal job remain in any table", () => {
  const { root, db, advance } = fixture();
  const store = db();
  const job = store.createJob({ city, ownerDid: bob, askerDid: bob, payerDid: bob, scope: "self", botId: "mine" });
  store.appendEvent(job.id, "user", '{"text":"private plan"}');
  store.pushInbox(job.id, "followup", bob, '{"text":"private follow-up"}');
  store.beginWrite(job.id, "call_9", "idem-9", "post.publish");
  advance(PERSONAL_JOB_RETENTION_MS + 1);
  expect(store.purgeExpiredJobs()).toBe(1);
  const raw = new DatabaseSync(agentSqlitePath(root), { readOnly: true });
  const counts = ["jobs", "job_events", "job_inbox", "job_step_writes"].map((table) =>
    Number(raw.prepare(`select count(*) as n from ${table} where ${table === "jobs" ? "id" : "job_id"} = ?`).get(job.id)?.n),
  );
  raw.close();
  expect(counts).toEqual([0, 0, 0, 0]);
});
