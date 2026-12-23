import { mkdtempSync, rmSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, onTestFinished, test } from "vitest";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";

const legacy = `
  create table agent_jobs(
    id text primary key, city text, asker text, owner_did text, ask text, state text, slot text,
    pending_task_id integer, approval_seq integer, approval_input text, outcome_seq integer, restore_seq integer,
    plan_json text, checkpoints_json text, created_at integer, updated_at integer
  ) strict;
  create table agent_events(job_id text, seq integer, kind text, payload_json text, at integer, primary key(job_id,seq)) strict;
  create table agent_client_requests(city text, asker text, client_id text, client_digest text, job_id text, created_at integer, primary key(city,asker,client_id)) strict;
  create table agent_checkpoint_states(job_id text, seq integer, snapshot_v2_json text, primary key(job_id,seq)) strict;
  create table agent_pending_bot_restores(job_id text primary key, seq integer, source_bot text, updated_at integer) strict;
  create table agent_turn_envelopes(job_id text,user_index integer,suffix text,created_at integer,primary key(job_id,user_index));
  insert into agent_turn_envelopes values ('a',1,'Saved context',1);
  insert into agent_jobs values
    ('a','first','caller','owner','','queued','main',7,3,'{"text":"Private change"}',null,1,'2','[{"seq":1,"label":"Draft","createdAt":2,"bytes":4}]',1,4),
    ('b','second','caller','other','','stopped','main',null,0,null,2,0,null,null,1,2);
  insert into agent_events values
    ('a',1,'user','{"text":"Edit"}',1),
    ('a',2,'plan','{"steps":[{"title":"Review","status":"in_progress"}]}',2),
    ('a',3,'approval_req','{"callId":"call","tool":"personal_memory","input":"{}"}',3),
    ('a',4,'approval_res','{"callId":"call","tool":"personal_memory","allow":true}',4),
    ('b',1,'user','{"text":"Other"}',1),
    ('b',2,'stopped','{"reason":"Cancelled"}',2);
  insert into agent_client_requests values ('first','caller','retry','one','a',1),('second','caller','retry','two','b',1);
  insert into agent_checkpoint_states values ('a',1,'{"plan":2,"deliverables":[],"workspaceArchive":true}');
  insert into agent_pending_bot_restores values ('a',1,'writer',2);
`;

function source() {
  const root = mkdtempSync(join(tmpdir(), "pol-legacy-upgrade-"));
  const path = agentDbPath(root);
  const db = new DatabaseSync(path);
  onTestFinished(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.exec(legacy);
  const count = db.prepare(`select count(*) n from sqlite_schema where type='table' and name in
    ('agent_jobs','agent_events','agent_client_requests','agent_checkpoint_states','agent_pending_bot_restores','agent_turn_envelopes')`);
  return { db, path, tables: () => count.get()?.n };
}

async function checkHistory(path: string) {
  const store = await AgentStore.open(path);
  try {
    const plan = [{ title: "Review", status: "in_progress" }];
    expect(store.getOwnedJob("first", "owner", "a")).toMatchObject({ state: "queued", ask: "Edit", plan, pendingTaskId: 7 });
    expect(store.getOwnedJob("first", "other", "a")).toBeUndefined();
    expect(store.getJobInCity("second", "a")).toBeUndefined();
    expect(store.getOwnedJob("second", "other", "b")).toMatchObject({ state: "stopped", ask: "Other", stopReason: "Cancelled" });
    expect(store.findJobByClientId("first", "caller", "retry", "one")?.id).toBe("a");
    expect(store.findJobByClientId("second", "caller", "retry", "two")?.id).toBe("b");
    expect(() => store.findJobByClientId("first", "caller", "retry", "two")).toThrow();
    expect(store.getCheckpointState("a", 1)).toMatchObject({ plan, workspaceArchive: true });
    expect(await store.getTurnEnvelope("a", 1)).toBe("Saved context");
    expect(store.selectedWorkspace("a")).toBe(1);
    expect(store.getPendingBotRestore("a")).toEqual({ seq: 1, sourceBot: "writer" });
    const events = store.eventsAfter("a", 0);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(store.eventsAfter("b", 0).map((e) => e.seq)).toEqual([1, 2]);
    expect(JSON.stringify(events)).not.toContain("Private change");
    expect(events.slice(2).map((e) => e.kind)).toEqual(["approval_req", "approval_res"]);
    const approval = store.activeApproval("a");
    expect(approval?.pending.input).toContain("Private change");
    expect(approval?.decision).toMatchObject({ callId: "call", allow: true });
  } finally {
    await store.close();
  }
}

test("AgentStore retires all six legacy tables and safely reopens a restored source against the same Pi ledger", async () => {
  const { db, path, tables } = source();
  await checkHistory(path);
  expect(tables()).toBe(0);
  db.exec(legacy);
  await checkHistory(path);
  expect(tables()).toBe(0);
  await checkHistory(path);
  expect(tables()).toBe(0);
});

test("an interrupted import preserves its source and can resume without duplicating the first job", async () => {
  const { db, path, tables } = source();
  db.exec("update agent_events set payload_json='incomplete' where job_id='b' and seq=2");
  await expect(AgentStore.open(path)).rejects.toThrow();
  expect(tables()).toBe(6);
  expect(db.prepare("select count(*) n from agent_events").get()?.n).toBe(6);
  db.exec(`update agent_events set payload_json='{"reason":"Cancelled"}' where job_id='b' and seq=2`);
  await checkHistory(path);
  expect(tables()).toBe(0);
});

test("an existing Pi job with different content blocks legacy source deletion", async () => {
  const { db, path, tables } = source();
  await checkHistory(path);
  db.exec(legacy);
  db.exec(`update agent_events set payload_json='{"text":"New edit"}' where job_id='a' and seq=1`);
  await expect(AgentStore.open(path)).rejects.toThrow();
  expect(tables()).toBe(6);
  expect(db.prepare("select payload_json from agent_events where job_id='a' and seq=1").get()?.payload_json).toContain("New edit");
  db.exec(`update agent_events set payload_json='{"text":"Edit"}' where job_id='a' and seq=1`);
  await checkHistory(path);
  expect(tables()).toBe(0);
});

async function executingJob() {
  const { path, db, tables } = source();
  const pi = createSession(await openNodeSqliteStorage(join(path, "..", "agent", "durable.sqlite")));
  const { home, marker } = await pi.commit(async (tx) => {
    const { id } = await tx.createConversation({ ownership: { kind: "ownerless" } });
    Object.assign(await tx.doc(PolSessionMetaDoc, id), { jobId: "b", city: "second", asker: "caller", owner: "other" });
    const entry = await tx.appendEntry(id, { kind: "pol.checkpoint", data: { seq: 1 } });
    return { home: id, marker: entry.id };
  }, ctx);
  await pi.close(ctx);
  db.exec("alter table agent_jobs add column conversation_id integer");
  db.prepare("update agent_jobs set conversation_id=? where id='b'").run(home);
  return { path, db, tables, home, marker };
}

test("legacy SQL binds to the original Pi conversation and preserves terminal state on cold start", async () => {
  const { path, home, db, tables } = await executingJob();
  db.exec("update agent_jobs set state='running' where id='a'");
  for (const state of ["running", "queued"]) {
    const store = await AgentStore.open(path);
    try {
      expect(await store.homeConversation("b")).toBe(home);
      expect(store.getJob("a")?.state).toBe(state);
      expect(store.recoverRunning("first", 5)).toEqual(state === "running" ? ["a"] : []);
      expect(store.recoverRunning("second", 5)).toEqual([]);
      expect(store.getJob("b")?.state).toBe("stopped");
      expect(store.eventsAfter("b", 0)).toHaveLength(2);
      expect(tables()).toBe(0);
    } finally {
      await store.close();
    }
  }
});

test.each([
  "update agent_jobs set owner_did='another' where id='b'",
  "update agent_jobs set conversation_id=927 where id='b'",
  "update agent_events set kind='assistant',payload_json=json_object('durableConversation',19,'entryId',97) where job_id='b' and seq=2",
])("legacy SQL leaves the source intact for invalid Pi references %s", async (statement) => {
  const { path, db, tables } = await executingJob();
  db.exec("update agent_jobs set outcome_seq=null where id='b'");
  db.exec(statement);
  await expect(AgentStore.open(path).then((store) => store.close())).rejects.toThrow();
  expect(tables()).toBe(6);
});

test("case-insensitive SQL sources receive private snapshots of both stores before cleanup", async () => {
  const { path, db } = source();
  db.exec("alter table agent_jobs rename to jobs; alter table jobs rename to AGENT_JOBS");
  await checkHistory(path);
  const backup = join(path, "..", "agent", "migrations", "pi-native-v1");
  for (const file of ["host.sqlite", "agent/durable.sqlite"]) expect(statSync(join(backup, file)).mode & 0o777).toBe(0o600);
  using before = new DatabaseSync(join(backup, "host.sqlite"), { readOnly: true });
  expect(before.prepare("select count(*) n from agent_jobs").get()?.n).toBe(2);
});

test.each([true, false])("a checkpoint branch requires the same city and owner, matching = %s", async (matching) => {
  const { path, db, tables, home, marker } = await executingJob();
  db.prepare("update agent_checkpoint_states set snapshot_v2_json=json_set(snapshot_v2_json,'$.conversationId',?,'$.entryId',?)").run(
    home,
    marker,
  );
  if (matching) {
    db.exec(
      "update agent_jobs set city='second', owner_did='other' where id='a'; update agent_client_requests set city='second', client_id='branch' where job_id='a'",
    );
    const store = await AgentStore.open(path);
    try {
      expect(store.getCheckpointState("a", 1)).toMatchObject({ conversationId: home, entryId: marker });
      expect(await store.homeConversation("a")).not.toBe(home);
    } finally {
      await store.close();
    }
  } else {
    await expect(AgentStore.open(path).then((store) => store.close())).rejects.toThrow();
    expect(tables()).toBe(6);
  }
});

test("a truncated backup blocks a retry before the original tables are removed", async () => {
  const { path, db, tables } = source();
  await checkHistory(path);
  db.exec(legacy);
  truncateSync(join(path, "..", "agent", "migrations", "pi-native-v1", "host.sqlite"));
  await expect(AgentStore.open(path).then((store) => store.close())).rejects.toThrow();
  expect(tables()).toBe(6);
});

test("checkpoint-branched legacy jobs clear or overwrite inherited PolSessionMetaDoc envelopes on fork", async () => {
  const { path, db, tables } = source();
  const pi = createSession(await openNodeSqliteStorage(join(path, "..", "agent", "durable.sqlite")));
  const { home, marker } = await pi.commit(async (tx) => {
    const { id } = await tx.createConversation({ ownership: { kind: "ownerless" } });
    Object.assign(await tx.doc(PolSessionMetaDoc, id), { jobId: "a", city: "first", asker: "caller", owner: "owner" });
    const entry = await tx.appendEntry(id, { kind: "pol.checkpoint", data: { seq: 1 } });
    return { home: id, marker: entry.id };
  }, ctx);
  await pi.close(ctx);

  db.exec("alter table agent_jobs add column conversation_id integer");
  db.prepare("update agent_jobs set conversation_id=? where id='a'").run(home);
  db.exec("insert into agent_turn_envelopes values ('a',3,'Parent turn 2',2)");

  db.exec(`
    update agent_jobs set city='first', owner_did='owner', restore_seq=1,
      checkpoints_json='[{"seq":1,"label":"Branched","createdAt":2,"bytes":4}]' where id='b';
    update agent_client_requests set city='first', client_id='branch-b' where job_id='b';
  `);
  db.prepare("insert into agent_checkpoint_states values ('b',1,?)").run(
    JSON.stringify({ plan: [], deliverables: [], workspaceArchive: true, conversationId: home, entryId: marker }),
  );

  db.exec(`
    insert into agent_jobs (
      id, city, asker, owner_did, ask, state, slot,
      pending_task_id, approval_seq, approval_input, outcome_seq, restore_seq,
      plan_json, checkpoints_json, created_at, updated_at, conversation_id
    ) values (
      'c', 'first', 'caller', 'owner', '', 'stopped', 'main',
      null, 0, null, 2, 1,
      null, '[{"seq":1,"label":"Branched C","createdAt":2,"bytes":4}]', 1, 2, null
    );
    insert into agent_events values
      ('c',1,'user','{"text":"Branch C"}',1),
      ('c',2,'stopped','{"reason":"Cancelled"}',2);
    insert into agent_turn_envelopes values ('c',1,'Child C envelope',3);
  `);
  db.prepare("insert into agent_checkpoint_states values ('c',1,?)").run(
    JSON.stringify({ plan: [], deliverables: [], workspaceArchive: true, conversationId: home, entryId: marker }),
  );

  const store = await AgentStore.open(path);
  try {
    expect(tables()).toBe(0);
    expect(await store.getTurnEnvelope("a", 1)).toBe("Saved context");
    expect(await store.getTurnEnvelope("a", 3)).toBe("Parent turn 2");
    expect(await store.getTurnEnvelope("b", 1)).toBeUndefined();
    expect(await store.getTurnEnvelope("b", 3)).toBeUndefined();
    expect(await store.getTurnEnvelope("c", 1)).toBe("Child C envelope");
    expect(await store.getTurnEnvelope("c", 3)).toBeUndefined();

    const homeB = await store.homeConversation("b");
    const homeC = await store.homeConversation("c");
    expect(homeB).toBeDefined();
    expect(homeB).not.toBe(home);
    expect(homeC).toBeDefined();
    expect(homeC).not.toBe(home);
    const metaB = await store.runtime.harness.snapshot(PolSessionMetaDoc, homeB!, ctx);
    const metaC = await store.runtime.harness.snapshot(PolSessionMetaDoc, homeC!, ctx);
    expect(metaB?.jobId).toBe("b");
    expect(metaB?.envelopes).toBeUndefined();
    expect(metaC?.jobId).toBe("c");
    expect(metaC?.envelopes).toEqual({ "1": "Child C envelope" });
  } finally {
    await store.close();
  }
});
