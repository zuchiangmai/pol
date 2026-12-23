import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Storage } from "@pol/host";
import { expect, test } from "vitest";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";

const legacyTables = `
create table agent_jobs(id text primary key,city text,asker text,ask text,state text,slot text,think integer,steps_used integer,tokens_used integer,created_at integer,updated_at integer);
create table agent_events(job_id text,seq integer,kind text,payload_json text,at integer,primary key(job_id,seq));
`;

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

test("initialization upgrades new stores without migrating cities that still need the compatibility release", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-checkpoint-init-"));
  try {
    const old = agentDbPath(dir);
    await (await AgentStore.open(old, "preserve")).close();
    for (const [path, expected] of [
      [old, false],
      [agentDbPath(join(dir, "new")), true],
    ] as const) {
      const store = await AgentStore.open(path, "initialize");
      expect(store.workspaceReferences).toBe(expected);
      await store.close();
      const reopened = await AgentStore.open(path, "preserve");
      expect(reopened.workspaceReferences).toBe(expected);
      await reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkpoint migration preserves old archives and failures and blocks legacy writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-checkpoints-"));
  const path = agentDbPath(dir);
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(legacyTables);
    for (const id of ["a", "c"]) {
      legacy.prepare("insert into agent_jobs values (?, ?, ?, 'Task', 'done', 'main', 0, 0, 0, 1, 1)").run(id, CITY, ALICE);
      legacy.prepare("insert into agent_events values (?,1,'user','{}',1)").run(id);
    }
    legacy.exec(
      "create table agent_checkpoint_states (job_id text, seq integer, snapshot_json text not null, primary key(job_id,seq)) strict",
    );
    const sql = "insert or replace into agent_checkpoint_states (job_id, seq, snapshot_json) values (?, ?, ?)";
    const write = legacy.prepare(sql);
    write.run("a", 1, JSON.stringify({ workspaceArchive: true }));
    write.run("a", 2, JSON.stringify({ workspaceArchive: false, workspaceUnavailable: true }));
    const bridge = await AgentStore.open(path, "preserve");
    expect(bridge.workspaceReferences).toBe(false);
    bridge.saveCheckpointState("c", 1, { plan: [], deliverables: [], workspaceArchive: true });
    expect(() => bridge.saveCheckpointState("b", 1, { plan: [], deliverables: [], workspaceArchive: false, workspaceSeq: null })).toThrow();
    bridge.saveCheckpointState("c", 2, { plan: [], deliverables: [], workspaceArchive: true });
    await bridge.close();
    for (let i = 0; i < 2; i++) {
      const store = await AgentStore.open(path, i === 0 ? "upgrade" : "preserve");
      expect(store.workspaceReferences).toBe(true);
      expect(store.workspaceVersion("c", 1)).toBe(1);
      expect(store.workspaceVersion("c", 2)).toBe(2);
      try {
        expect(store.workspaceVersion("a", 1)).toBe(1);
        expect(store.workspaceVersion("a", 2)).toBeUndefined();
        expect(store.getCheckpointState("a", 2)?.workspaceUnavailable).toBe(true);
        if (i === 0) {
          store.saveCheckpointState("a", 3, { plan: [], deliverables: [], workspaceArchive: false, workspaceSeq: 1 });
          store.saveCheckpointState("b", 1, { plan: [], deliverables: [], workspaceArchive: false, workspaceSeq: null });
        }
        expect(store.workspaceVersion("a", 3)).toBe(1);
        expect(store.workspaceVersion("b", 1)).toBeNull();
        expect(() => write.run("a", 3, "{}")).toThrow(/no such table/);
        const restarted = new DatabaseSync(path);
        try {
          expect(() => restarted.prepare(sql)).toThrow(/no such table/);
        } finally {
          restarted.close();
        }
      } finally {
        await store.close();
      }
    }
  } finally {
    await legacy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentStore coexists in host.sqlite, deduplicates by clientId, isolates owners, and recovers interrupted runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-store-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  try {
    const first = store.createJob({
      city: CITY,
      asker: ALICE,
      clientId: "req-1",
      ask: "Summarize city events",
      slot: "main",
      think: false,
      now: 1_000,
    });
    expect(first.created).toBe(true);
    expect(first.job.state).toBe("queued");

    const dup = store.createJob({
      city: CITY,
      asker: ALICE,
      clientId: "req-1",
      ask: "Summarize city events",
      slot: "main",
      think: false,
      now: 1_010,
    });
    expect(dup.created).toBe(false);
    expect(dup.job.id).toBe(first.job.id);
    expect(() =>
      store.createJob({
        city: CITY,
        asker: ALICE,
        clientId: "req-1",
        ask: "Changed prompt",
        slot: "main",
        think: false,
        now: 1_011,
      }),
    ).toThrow(/conflict/i);

    expect(store.getOwnedJob(CITY, BOB, first.job.id)).toBeUndefined();
    expect(store.listJobsForOwner(CITY, BOB, 10)).toEqual([]);
    expect(store.listJobsForOwner(CITY, ALICE, 10).map((j) => j.id)).toEqual([first.job.id]);

    const ev2 = store.appendEvent(first.job.id, "assistant", { step: 1, text: "working" }, 1_020);
    expect(ev2.seq).toBe(2);
    expect(store.eventsAfter(first.job.id, 1).map((e) => e.seq)).toEqual([2]);

    const paused = store.createJob({
      city: CITY,
      asker: ALICE,
      ask: "Publish post",
      slot: "main",
      think: false,
      now: 1_030,
    });
    store.updateJob(paused.job.id, {
      state: "waiting_approval",
      pending: { callId: "c1", tool: "propose_draft", input: "{}" },
      updatedAt: 1_040,
    });

    store.updateJob(first.job.id, { state: "running", updatedAt: 1_050 });
    const recovered = store.recoverRunning(CITY, 2_000);
    expect(recovered).toEqual([first.job.id]);
    expect(store.getJob(first.job.id)?.state).toBe("queued");
    expect(store.getJob(first.job.id)?.stopReason).toBeUndefined();
    expect(store.eventsAfter(first.job.id, 2)).toEqual([]);
    expect(store.recoverRunning(CITY, 2_001)).toEqual([]);
    expect(store.getJob(paused.job.id)?.state).toBe("waiting_approval");
    expect(store.getJob(paused.job.id)?.pending?.callId).toBe("c1");
  } finally {
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent_computers and fenced per-bot execution leases support multi-bot team concurrency and single-bot mutual exclusion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-team-computer-store-"));
  const store = await AgentStore.open(agentDbPath(dir));
  try {
    const key = teamComputerKey(CITY, ALICE);
    expect(key).toBe(teamComputerKey(CITY, ALICE));
    expect(key).not.toBe(teamComputerKey("other-city", ALICE));
    expect(key).not.toBe(teamComputerKey(CITY, "other-owner"));

    const row = store.upsertComputer({
      computerKey: key,
      city: CITY,
      owner: ALICE,
      scope: "team",
      state: "booting",
      vmName: "vm-shared-1",
      homeSeq: 0,
      restorePending: false,
      updatedAt: 1_000,
    });
    expect(row.state).toBe("booting");
    expect(row.vmName).toBe("vm-shared-1");

    const running = store.setComputerState(key, {
      state: "running",
      homeSeq: 3,
      updatedAt: 1_100,
    });
    expect(running?.state).toBe("running");
    expect(running?.homeSeq).toBe(3);

    const leaseA = store.acquireComputerExecutionLease({
      computerKey: key,
      bot: "bot-a",
      jobId: "job-a",
      runId: "run-a1",
      ttlMs: 10_000,
      now: 2_000,
    });
    expect(leaseA.acquired).toBe(true);
    if (!leaseA.acquired) throw new Error("expected leaseA");
    expect(leaseA.lease.fence).toBe(1);

    const conflictA = store.acquireComputerExecutionLease({
      computerKey: key,
      bot: "bot-a",
      jobId: "job-a2",
      runId: "run-a2",
      ttlMs: 10_000,
      now: 3_000,
    });
    expect(conflictA.acquired).toBe(false);

    const leaseB = store.acquireComputerExecutionLease({
      computerKey: key,
      bot: "bot-b",
      jobId: "job-b",
      runId: "run-b1",
      ttlMs: 10_000,
      now: 3_000,
    });
    expect(leaseB.acquired).toBe(true);
    expect(store.hasOtherLiveComputerLeases(key, "bot-a", 3_000)).toBe(true);
    expect(store.hasOtherLiveComputerLeases(key, "bot-b", 3_000)).toBe(true);

    expect(
      store.renewComputerExecutionLease({
        computerKey: key,
        bot: "bot-a",
        runId: "run-a1",
        fence: leaseA.lease.fence,
        ttlMs: 20_000,
        now: 4_000,
      }),
    ).toBe(true);

    expect(
      store.releaseComputerExecutionLease({
        computerKey: key,
        bot: "bot-a",
        runId: "run-a1",
        fence: leaseA.lease.fence + 1,
      }),
    ).toBe(false);

    expect(
      store.releaseComputerExecutionLease({
        computerKey: key,
        bot: "bot-a",
        runId: "run-a1",
        fence: leaseA.lease.fence,
      }),
    ).toBe(true);

    expect(store.hasOtherLiveComputerLeases(key, "bot-b", 4_000)).toBe(false);
    expect(store.hasAnyLiveComputerLease(key, 4_000)).toBe(true);

    const takeoverA = store.acquireComputerExecutionLease({
      computerKey: key,
      bot: "bot-a",
      jobId: "job-a2",
      runId: "run-a2",
      ttlMs: 5_000,
      now: 5_000,
    });
    expect(takeoverA.acquired).toBe(true);
    if (!takeoverA.acquired) throw new Error("expected takeoverA");
    expect(takeoverA.lease.fence).toBe(2);

    expect(store.hasTeamBotSeed(CITY, ALICE, "bot-a")).toBe(false);
    store.markTeamBotSeeded(CITY, ALICE, "bot-a", "legacy-job-1", 6_000);
    expect(store.hasTeamBotSeed(CITY, ALICE, "bot-a")).toBe(true);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renewal accepts only an unexpired computer lease with the current run and fence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-team-lease-"));
  const store = await AgentStore.open(agentDbPath(dir));
  try {
    const input = { computerKey: teamComputerKey(CITY, ALICE), bot: "bot-a", jobId: "one", runId: "run", ttlMs: 100 };
    const first = store.acquireComputerExecutionLease({ ...input, now: 1000 });
    if (!first.acquired) throw new Error("expected first lease");
    const token = { ...input, fence: first.lease.fence };
    expect(store.renewComputerExecutionLease({ ...token, now: 1099 })).toBe(true);
    expect(store.renewComputerExecutionLease({ ...token, now: 1199 })).toBe(false);
    expect(store.renewComputerExecutionLease({ ...token, now: 1200 })).toBe(false);
    expect(store.hasAnyLiveComputerLease(input.computerKey, 1200)).toBe(false);

    const next = store.acquireComputerExecutionLease({ ...input, now: 1200 });
    if (!next.acquired) throw new Error("expected a new lease");
    expect(next.lease.fence).toBeGreaterThan(token.fence);
    expect(store.renewComputerExecutionLease({ ...token, now: 1201 })).toBe(false);
    expect(store.renewComputerExecutionLease({ ...next.lease, runId: "other", now: 1202 })).toBe(false);
    expect(store.releaseComputerExecutionLease(token)).toBe(false);
    expect(store.releaseComputerExecutionLease(next.lease)).toBe(true);
    expect(store.renewComputerExecutionLease({ ...next.lease, now: 1203 })).toBe(false);
    expect(store.hasAnyLiveComputerLease(input.computerKey, 1203)).toBe(false);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentStore upgrades purge retired 0207 taint, reflection, observation, scratchpad, and duplicate memory tables and triggers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-store-clean-"));
  const dbPath = agentDbPath(dir);
  const retiredTables = [
    "agent_turn_taints",
    "agent_handoffs",
    "agent_manuscripts",
    "agent_reflections",
    "agent_review_clock",
    "agent_reflection_exclusions",
    "agent_observations",
    "agent_observation_turns",
    "agent_observation_revisions",
    "agent_scratchpad_items",
    "agent_memory_heads",
    "agent_memory_revisions",
    "agent_memory_docs",
    "agent_shared_memories",
    "agent_shared_memory_docs",
    "agent_memory_archives",
  ] as const;
  const retiredTriggers = [
    "agent_turn_taints_job_removed",
    "agent_reflections_drop",
    "agent_reflections_paused_on_insert",
    "agent_reflections_pause",
    "agent_reflections_exclude_delete",
    "agent_reflections_exclude_update",
    "agent_observation_job_removed",
    "agent_observation_evidence",
    "agent_observation_projects_removed",
    "agent_observation_projects",
    "agent_observation_delete",
    "agent_observation_update",
  ] as const;
  const seed = await AgentStore.open(dbPath);
  seed.close();
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec(legacyTables);
    raw.exec(`
      create table agent_turn_taints (job_id text not null, reason text not null, created_at integer not null, primary key (job_id, reason)) strict;
      create trigger agent_turn_taints_job_removed after delete on agent_jobs begin delete from agent_turn_taints where job_id = old.id; end;
      create table agent_handoffs (target_job text primary key, task_id text not null, source_job text not null, source_seq integer not null, after_seq integer not null, state text not null) strict;
      create table agent_manuscripts (city text not null, deck text not null, source text not null, primary key (city, deck)) strict;
      create table agent_reflections (
        city text not null, owner text not null, bot text not null, project text not null,
        job text not null, seq integer not null, ready integer not null, attempts integer not null default 0,
        primary key(job,seq)
      ) strict;
      create table agent_review_clock (city text not null, owner text not null, next_at integer not null, primary key(city,owner)) strict;
      create table agent_reflection_exclusions (
        job text not null, seq integer not null, fingerprint text not null, source text not null, source_seq integer not null,
        primary key(job,seq,fingerprint),
        foreign key(job,seq) references agent_reflections(job,seq) on delete cascade
      ) strict;
      create table agent_observations (
        id text primary key, city text not null, owner_did text not null, bot_id text not null, project text not null,
        topic text not null, text text, fingerprint text not null, pinned integer not null default 0, updated_at integer not null,
        job text not null, seq integer not null, corroborating_job text, corroborating_seq integer
      ) strict;
      create table agent_observation_turns (job text primary key, seq integer not null) strict;
      create table agent_observation_revisions (
        city text not null, owner_did text not null, bot_id text not null, project text not null,
        revision text not null, primary key(city,owner_did,bot_id,project)
      ) strict;
      create table agent_scratchpad_items (
        id text primary key, city text not null, owner_did text not null, bot_id text not null,
        title text not null, status text not null, notes text not null, created_at integer not null, updated_at integer not null
      ) strict;
      create table agent_memory_heads (
        city text not null, owner_did text not null, scope text not null, bot_id text not null, path text not null,
        revision integer not null, content text not null, updated_at integer not null,
        primary key (city, owner_did, scope, bot_id, path)
      ) strict;
      create table agent_memory_revisions (
        revision_id integer primary key autoincrement, city text not null, owner_did text not null, scope text not null,
        bot_id text not null, path text not null, revision integer not null, content text not null, source_job_id text, created_at integer not null
      ) strict;
      create table agent_memory_docs (
        city text not null, owner_did text not null, bot_id text not null, markdown text not null, revision integer not null default 1, updated_at integer not null,
        primary key (city, owner_did, bot_id)
      ) strict;
      create table agent_shared_memories (
        city text not null, owner_did text not null, id text not null, topic text not null, text text not null, updated_at integer not null,
        primary key (city, owner_did, id)
      ) strict;
      create table agent_shared_memory_docs (
        city text not null, owner_did text not null, markdown text not null, revision integer not null default 1, updated_at integer not null,
        primary key (city, owner_did)
      ) strict;
      create table agent_memory_archives (
        city text not null, owner_did text not null, scope text not null, bot_id text not null, content text not null default '', revision integer not null default 0, updated_at integer not null,
        primary key (city, owner_did, scope, bot_id)
      ) strict;
      create index agent_studies_pending on agent_studies(city,updated_at) where pending=1;
      create trigger agent_reflections_drop after delete on agent_jobs begin delete from agent_reflections where job=old.id; end;
      create trigger agent_reflections_paused_on_insert after insert on agent_studies begin delete from agent_reflections where city=new.city; end;
      create trigger agent_reflections_pause after update of state on agent_studies begin delete from agent_reflections where city=new.city; end;
      create trigger agent_reflections_exclude_delete after delete on agent_observations begin delete from agent_reflection_exclusions where source=old.job; end;
      create trigger agent_reflections_exclude_update after update of fingerprint on agent_observations begin delete from agent_reflection_exclusions where source=old.job; end;
      create trigger agent_observation_job_removed after delete on agent_jobs begin delete from agent_observations where job=old.id; end;
      create trigger agent_observation_evidence after delete on agent_events begin delete from agent_observations where job=old.job_id; end;
      create trigger agent_observation_projects_removed after delete on agent_studies begin delete from agent_observations where city=old.city; end;
      create trigger agent_observation_projects after update of state on agent_studies begin delete from agent_observations where city=new.city; end;
      create trigger agent_observation_delete after delete on agent_observations begin delete from agent_observation_revisions where city=old.city; end;
      create trigger agent_observation_update after update on agent_observations begin delete from agent_observation_revisions where city=old.city; end;
      insert into agent_city_passes values ('${CITY}', 'pol', 'city-agent-pol', 'did:key:z6Mkleaked', 'deadbeef', 'bafy1', '["ai/*"]', null, 1, 1);
      insert into agent_jobs (id, city, asker, ask, state, slot, think, steps_used, tokens_used, created_at, updated_at)
        values ('ag_legacy00000001', '${CITY}', '${ALICE}', 'Legacy job', 'done', 'main', 0, 1, 10, 1, 1);
      insert into agent_events values ('ag_legacy00000001', 1, 'user', '{"text":"Legacy"}', 1);
      insert into agent_reflections values ('${CITY}', '${ALICE}', 'pol', '', 'ag_legacy00000001', 1, 100, 0);
      insert into agent_reflection_exclusions values ('ag_legacy00000001', 1, 'fp1', 'ag_legacy00000001', 1);
      insert into agent_observations values ('obs_1', '${CITY}', '${ALICE}', 'pol', '', 'Work habits', 'Old habit', 'fp1', 0, 1, 'ag_legacy00000001', 1, null, null);
      insert into agent_scratchpad_items values ('scr_1', '${CITY}', '${ALICE}', 'pol', 'Todo', 'open', 'Notes', 1, 1);
      insert into agent_memory_heads values ('${CITY}', '${ALICE}', 'bot', 'pol', 'MEMORY.md', 1, '# MEMORY.md\n', 1);
      insert into agent_memory_revisions (city, owner_did, scope, bot_id, path, revision, content, source_job_id, created_at) values ('${CITY}', '${ALICE}', 'bot', 'pol', 'MEMORY.md', 1, '# MEMORY.md\n', null, 1);
    `);
  } finally {
    raw.close();
  }

  const preserved = await AgentStore.open(dbPath, "preserve");
  preserved.close();
  const afterPreserve = new DatabaseSync(dbPath);
  try {
    const keptCount = afterPreserve
      .prepare(
        "select count(*) as c from sqlite_master where type = 'table' and name in ('agent_reflections', 'agent_observations', 'agent_scratchpad_items', 'agent_memory_heads')",
      )
      .get() as { c?: number };
    expect(Number(keptCount.c)).toBe(4);
  } finally {
    afterPreserve.close();
  }

  const store = await AgentStore.open(dbPath);
  try {
    expect(store.getCityPass(CITY, "pol")?.secretHex).toBe("");
    store.upsertCityPass({
      city: CITY,
      bot: "pol",
      key: "city-agent-pol",
      who: "did:key:z6Mkfresh",
      secretHex: "should-never-persist",
      cap: "bafy2",
      can: ["ai/*"],
      now: 2,
    });
    expect(store.getCityPass(CITY, "pol")?.secretHex).toBe("");

    for (const tool of ["apps", "describe", "call", "read_tool_result", "tool_search", "web_search", "web_fetch"]) {
      const created = store.createJob({
        city: CITY,
        asker: ALICE,
        ask: `Run ${tool}`,
        slot: "main",
        think: false,
        now: 10,
      });
      store.updateJob(created.job.id, { state: "running", updatedAt: 11 });
      store.appendEvent(created.job.id, "tool_call", { callId: `c_${tool}`, tool }, 12);
      store.recoverRunning(CITY, 20);
      expect(store.getJob(created.job.id)?.state).toBe("queued");
    }
  } finally {
    await store.close();
  }

  const inspect = new DatabaseSync(dbPath);
  try {
    const tablePlaceholders = retiredTables.map(() => "?").join(", ");
    const remainingTables = inspect
      .prepare(`select name from sqlite_master where type = 'table' and name in (${tablePlaceholders})`)
      .all(...retiredTables);
    expect(remainingTables).toEqual([]);

    const triggerPlaceholders = retiredTriggers.map(() => "?").join(", ");
    const remainingTriggers = inspect
      .prepare(`select name from sqlite_master where type = 'trigger' and name in (${triggerPlaceholders})`)
      .all(...retiredTriggers);
    expect(remainingTriggers).toEqual([]);

    const keptCoreTables = inspect
      .prepare(
        "select name from sqlite_master where type = 'table' and name in ('agent_memories', 'agent_bot_skills', 'agent_studies', 'agent_rosters') order by name asc",
      )
      .all() as Array<{ name: string }>;
    expect(keptCoreTables.map((r) => r.name)).toEqual(["agent_bot_skills", "agent_memories", "agent_rosters", "agent_studies"]);

    const pendingIdx = inspect.prepare("select name from sqlite_master where type = 'index' and name = 'agent_studies_pending'").all();
    expect(pendingIdx).toEqual([]);

    const secretRow = inspect.prepare("select secret_hex from agent_city_passes where city = ? and bot_id = 'pol'").get(CITY) as {
      secret_hex?: string;
    };
    expect(secretRow.secret_hex).toBe("");
  } finally {
    inspect.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
