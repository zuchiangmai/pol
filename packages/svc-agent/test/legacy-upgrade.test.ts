import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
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
    expect(store.turnEnvelopes.get("a", 1)).toBe("Saved context");
    expect(store.selectedWorkspace("a")).toBe(1);
    expect(store.getPendingBotRestore("a")).toEqual({ seq: 1, sourceBot: "writer" });
    const events = store.eventsAfter("a", 0);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(store.eventsAfter("b", 0).map((e) => e.seq)).toEqual([1, 2]);
    expect(JSON.stringify(events)).not.toContain("Private change");
    const approvals = store.approvalEvents("a");
    expect(approvals.map((e) => e.seq)).toEqual([3, 4]);
    expect(approvals[0]?.data).toContain("Private change");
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
