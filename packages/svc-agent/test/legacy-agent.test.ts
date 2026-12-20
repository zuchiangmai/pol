import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { dropLegacyJobs, readLegacyJobs } from "../src/legacy-agent.ts";

const plan = [{ title: "Review", status: "done" }];
const delivery = { id: "draft", kind: "report", title: "Garden", summary: "For review", body: "Original", createdAt: 2 };
const ref = { conversationId: 12, entryId: 31 };

function legacy() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table agent_jobs(
      id text primary key, city text, asker text, owner_did text, payer_did text, task_id text, conversation_id integer,
      pending_task_id integer, role_id text, client_id text, client_digest text, uses_json text, plugins_json text,
      ask text, state text, slot text, think integer, steps_used integer, tokens_used integer, submitted_event_seq integer,
      ask_seq integer, outcome_seq integer, approval_seq integer, approval_input text, restore_seq integer,
      plan_json text, deliverables_json text, checkpoints_json text, text_ref text, pending_json text,
      created_at integer, updated_at integer
    ) strict;
    create table agent_events(job_id text, seq integer, kind text, payload_json text, at integer,primary key(job_id,seq)) strict;
    create table agent_checkpoint_states(job_id text,seq integer,snapshot_v2_json text,primary key(job_id,seq)) strict;
    create table agent_pending_bot_restores(job_id text primary key,seq integer,source_bot text,updated_at integer) strict;
    create table agent_client_requests(city text,asker text,client_id text,client_digest text,job_id text,created_at integer,primary key(city,asker,client_id)) strict;
    create table agent_turn_envelopes(job_id text,user_index integer,suffix text,created_at integer);
    insert into agent_turn_envelopes values('j',0,'Saved context',2);
    create trigger agent_turn_envelopes_job_removed after delete on agent_jobs begin delete from agent_turn_envelopes where job_id=old.id; end;
    insert into agent_jobs(id,city,asker,owner_did,payer_did,task_id,conversation_id,pending_task_id,role_id,
      ask,state,slot,think,steps_used,tokens_used,submitted_event_seq,ask_seq,approval_seq,approval_input,restore_seq,
      plan_json,deliverables_json,checkpoints_json,text_ref,created_at,updated_at)
      values('j','city-a','author','owner','payer','bill',12,32,'editor','','queued','main',1,6,920,4,4,5,
        '{"title":"Private override"}',1,'2','[3]','[{"seq":1,"label":"v1","bytes":3,"createdAt":2,"sha256":"digest"}]',
        '{"conversationId":12,"entryId":31}',1,9);
    insert into agent_jobs(id,city,asker,ask,state,slot,outcome_seq,created_at,updated_at)
      values('k','city-b','owner','Draft','failed','main',2,3,5);
    insert into agent_client_requests values('city-a','author','one','hash','j',1),('city-a','helper','two','next','j',2);
    insert into agent_pending_bot_restores values('j',1,'writer',2);
  `);
  const write = db.prepare("insert into agent_events values(?,?,?,?,?)");
  const add = (job: string, seq: number, kind: string, payload: unknown) => write.run(job, seq, kind, JSON.stringify(payload), seq);
  add("j", 1, "user", { text: "First" });
  add("j", 2, "plan", { steps: plan });
  add("j", 3, "deliverable", delivery);
  add("j", 4, "user", { text: "Next" });
  add("j", 5, "approval_req", { tool: "propose_draft", callId: "review", input: "{}" });
  add("j", 6, "approval_res", { tool: "propose_draft", callId: "review", allow: true });
  add("k", 1, "user", { text: "Draft" });
  add("k", 2, "error", { error: "Offline" });
  db.prepare("insert into agent_checkpoint_states values('j',1,?)").run(
    JSON.stringify({ plan: 2, deliverables: [3], textRef: ref, workspaceArchive: false, workspaceSeq: null }),
  );
  return db;
}

test("renders job-local references and keeps unconsumed approval inputs out of history", () => {
  const db = legacy();
  onTestFinished(() => db.close());
  const [a, b] = [...readLegacyJobs(db)];
  expect(a).toMatchObject({
    job: {
      id: "j",
      city: "city-a",
      owner: "owner",
      asker: "author",
      payer: "payer",
      taskId: "bill",
      role: "editor",
      think: true,
      ask: "Next",
      plan,
      deliverables: [delivery],
      textRef: ref,
      pendingTaskId: 32,
      submittedEventSeq: 4,
      checkpoints: [{ seq: 1, label: "v1", sha256: "digest" }],
    },
    checkpoints: [{ seq: 1, state: { plan, deliverables: [delivery], workspaceArchive: false, workspaceSeq: null, textRef: ref } }],
    envelopes: { "0": "Saved context" },
    restoreSeq: 1,
    pendingRestore: { seq: 1, sourceBot: "writer" },
    approvalSeq: 5,
    approvalInput: '{"title":"Private override"}',
  });
  expect(a?.clients).toEqual(
    expect.arrayContaining([
      { city: "city-a", asker: "author", clientId: "one", digest: "hash", createdAt: 1 },
      { city: "city-a", asker: "helper", clientId: "two", digest: "next", createdAt: 2 },
    ]),
  );
  expect(a?.job.pending).toBeUndefined();
  expect(a?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(JSON.stringify(a?.events)).not.toContain("Private override");
  expect(b?.job).toMatchObject({
    id: "k",
    city: "city-b",
    owner: "owner",
    payer: "owner",
    state: "failed",
    error: "Offline",
    stopReason: "Offline",
  });
});

test("imports the inline pre-reference schema and v1 checkpoints without upgrading the source", () => {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  db.exec(`
    create table agent_jobs(id text primary key,city text,asker text,ask text,state text,slot text,pending_json text,plan_json text,deliverables_json text,created_at integer,updated_at integer);
    create table agent_events(job_id text,seq integer,kind text,payload_json text,at integer);
    create table agent_checkpoint_states(job_id text,seq integer,snapshot_json text);
    insert into agent_events values('before',1,'user','{"text":"Ask"}',1),
      ('before',2,'approval_req','{"callId":"p","tool":"personal_memory","input":"{}"}',2);
  `);
  const pending = { callId: "p", signalCallId: "original", tool: "personal_memory", input: JSON.stringify({ text: "Owner only" }) };
  db.prepare("insert into agent_jobs values('before','city','owner','Ask','waiting_approval','main',?,?,?,1,2)").run(
    JSON.stringify(pending),
    JSON.stringify(plan),
    JSON.stringify([delivery]),
  );
  db.prepare("insert into agent_checkpoint_states values('before',1,?)").run(
    JSON.stringify({ plan, deliverables: [delivery], workspaceArchive: true, text: "Result" }),
  );
  const [old] = [...readLegacyJobs(db)];
  expect(old).toMatchObject({
    job: { pending, plan, deliverables: [delivery], turnStartSteps: 0, turnStartTokens: 0, role: "general" },
    approvalSeq: 2,
    restoreSeq: 0,
    checkpoints: [{ seq: 1, state: { plan, deliverables: [delivery], workspaceArchive: true, text: "Result" } }],
  });
  expect(JSON.stringify(old?.events)).not.toContain("Owner only");
  expect(db.prepare("select snapshot_json from agent_checkpoint_states").get()).toBeDefined();
});

test("a cancelled import and rolled back cleanup leave the same history for retry", () => {
  const db = legacy();
  onTestFinished(() => db.close());
  const iterator = readLegacyJobs(db);
  const first = iterator.next().value;
  iterator.return(undefined);
  const rows = [...readLegacyJobs(db)];
  expect(rows[0]).toEqual(first);
  db.exec("begin immediate");
  dropLegacyJobs(db);
  expect([...readLegacyJobs(db)]).toEqual([]);
  db.exec("rollback");
  expect([...readLegacyJobs(db)]).toEqual(rows);
  dropLegacyJobs(db);
  dropLegacyJobs(db);
  expect([...readLegacyJobs(db)]).toEqual([]);
  expect(db.prepare("select name from sqlite_schema where name='agent_turn_envelopes'").get()).toBeUndefined();
});

test.each([
  "update agent_jobs set submitted_event_seq=98 where id='j'",
  "update agent_jobs set plan_json='3' where id='j'",
  "update agent_jobs set text_ref='broken' where id='j'",
  "update agent_jobs set approval_seq=2 where id='j'",
  "update agent_events set payload_json='bad' where job_id='j' and seq=1",
  "update agent_client_requests set city='other'",
  "update agent_pending_bot_restores set job_id='missing'",
  "update agent_checkpoint_states set snapshot_v2_json='not json'",
])("refuses incomplete data without altering its source %s", (sql) => {
  const db = legacy();
  onTestFinished(() => db.close());
  db.exec(sql);
  expect(() => [...readLegacyJobs(db)]).toThrow();
  expect(db.prepare("select count(*) n from agent_jobs").get()?.n).toBe(2);
});

test("cleanup refuses to cascade into a different host table", () => {
  const db = legacy();
  onTestFinished(() => db.close());
  db.exec("create table linked(job text references AGENT_JOBS(id) on delete cascade); insert into linked values('j')");
  expect(() => dropLegacyJobs(db)).toThrow(/referenced/);
  expect(db.prepare("select job from linked").get()).toEqual({ job: "j" });
  expect([...readLegacyJobs(db)]).toHaveLength(2);
});

test("SQLite case-insensitive table names are included before cleanup", () => {
  const db = legacy();
  onTestFinished(() => db.close());
  db.exec("alter table agent_pending_bot_restores rename to restores; alter table restores rename to AGENT_PENDING_BOT_RESTORES");
  expect([...readLegacyJobs(db)][0]?.pendingRestore).toEqual({ seq: 1, sourceBot: "writer" });
});
