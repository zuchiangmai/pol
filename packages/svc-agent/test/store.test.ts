import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { hashCommandInput } from "@pol/app-kit";
import { Storage } from "@pol/host";
import { expect, test } from "vitest";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { packTarDirectory } from "../src/testing.ts";
import { scopeBotWorkspaceArchive } from "../src/workspace-transfer.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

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

    const steer = store.recordTurnInput(first.job.id, {
      kind: "steer",
      text: "Focus on afternoon sessions",
      at: 1_020,
    });
    expect(steer.seq).toBe(2);
    expect(store.pendingTurnInputs(first.job.id).map((i) => i.seq)).toEqual([1, 2]);

    const paused = store.createJob({
      city: CITY,
      asker: ALICE,
      ask: "Publish post",
      slot: "main",
      think: false,
      now: 1_030,
    });
    store.parkApproval(paused.job.id, 42, { callId: "c1", tool: "propose_draft", input: "{}" }, undefined, 1_040);

    store.updateJob(first.job.id, { state: "running", updatedAt: 1_050 });
    const recovered = store.recoverRunning(CITY, 2_000);
    expect(recovered).toEqual([first.job.id]);
    expect(store.getJob(first.job.id)?.state).toBe("queued");
    expect(store.getJob(first.job.id)?.stopReason).toBeUndefined();
    expect(store.recoverRunning(CITY, 2_001)).toEqual([]);
    expect(store.getJob(paused.job.id)?.state).toBe("waiting_approval");
    expect(store.getJob(paused.job.id)?.pending?.callId).toBe("c1");
  } finally {
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent_threads persists workspace checkpoints, recap revisions, draft attempts, and approval wake across restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-threads-"));
  const dbPath = agentDbPath(dir);
  const store = await AgentStore.open(dbPath);
  try {
    const { job } = store.createJob({
      city: CITY,
      asker: ALICE,
      bot: "pol",
      ask: "Write weekly digest",
      slot: "main",
      think: false,
      now: 1_000,
    });
    store.saveCheckpointState(job.id, 1, { plan: [], deliverables: [], workspaceArchive: true });
    store.saveCheckpointState(job.id, 2, { plan: [], deliverables: [], workspaceArchive: false, workspaceSeq: 1 });
    store.saveCheckpointState(job.id, 3, { plan: [], deliverables: [], workspaceArchive: false, workspaceSeq: null });
    expect(store.workspaceVersion(job.id, 1)).toBe(1);
    expect(store.workspaceVersion(job.id, 2)).toBe(1);
    expect(store.workspaceVersion(job.id, 3)).toBeNull();

    store.recordDraftAttempt(job.id, {
      callId: "d1",
      inputKind: "post_article",
      title: "Draft 1",
      body: { lang: "en", blocks: [{ kind: "paragraph", text: "Hello" }] },
      at: 1_100,
    });
    expect(await store.draftAttempts(job.id)).toHaveLength(1);
    expect(store.supersededRecapCheckpoint(job.id, 1)).toBe(false);

    store.recordRoutineTrigger(job.id, { manual: true, recap: { id: "recap-1", from: ["a"] } }, 1_200);
    expect(store.supersededRecapCheckpoint(job.id, 1)).toBe(true);
    expect(await store.draftAttempts(job.id)).toEqual([]);

    store.parkApproval(job.id, 55, { callId: "call_1", tool: "propose_draft", input: '{"title":"Orig"}' }, undefined, 1_300);
    store.setApprovalDecision(
      job.id,
      { callId: "call_1", tool: "propose_draft", allow: true, approver: ALICE, at: 1_350 },
      { state: "queued", pending: null, question: null, updatedAt: 1_350 },
      '{"title":"Edited"}',
    );
    await store.close();

    const reopened = await AgentStore.open(dbPath);
    try {
      expect(reopened.workspaceVersion(job.id, 2)).toBe(1);
      expect(reopened.supersededRecapCheckpoint(job.id, 1)).toBe(true);
      expect(reopened.getApprovalWake(job.id)).toMatchObject({
        pending: { callId: "call_1", input: '{"title":"Edited"}' },
        decision: { allow: true, callId: "call_1" },
      });
      reopened.updateJob(job.id, { pendingTaskId: null, updatedAt: 1_400 });
      expect(reopened.getApprovalWake(job.id)).toBeUndefined();
    } finally {
      await reopened.close();
    }
  } finally {
    await store.close();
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
    "agent_memories",
    "agent_shared_memories",
    "agent_shared_memory_docs",
    "agent_memory_archives",
    "agent_studies",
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
  await seed.close();
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec(`
      create table agent_turn_taints (job_id text not null, reason text not null, created_at integer not null, primary key (job_id, reason)) strict;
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
      drop table if exists agent_memory_docs;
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
      create table agent_studies (
        city text not null, owner_did text not null, bot_id text not null, revision text not null, state text not null,
        learned text not null default '[]', pending integer not null default 0, updated_at integer not null,
        primary key (city, owner_did, bot_id)
      ) strict;
      create index agent_studies_pending on agent_studies(city,updated_at) where pending=1;
      create trigger agent_reflections_paused_on_insert after insert on agent_studies begin delete from agent_reflections where city=new.city; end;
      create trigger agent_reflections_pause after update of state on agent_studies begin delete from agent_reflections where city=new.city; end;
      create trigger agent_reflections_exclude_delete after delete on agent_observations begin delete from agent_reflection_exclusions where source=old.job; end;
      create trigger agent_reflections_exclude_update after update of fingerprint on agent_observations begin delete from agent_reflection_exclusions where source=old.job; end;
      create trigger agent_observation_projects_removed after delete on agent_studies begin delete from agent_observations where city=old.city; end;
      create trigger agent_observation_projects after update of state on agent_studies begin delete from agent_observations where city=new.city; end;
      create trigger agent_observation_delete after delete on agent_observations begin delete from agent_observation_revisions where city=old.city; end;
      create trigger agent_observation_update after update on agent_observations begin delete from agent_observation_revisions where city=old.city; end;
      insert into agent_city_passes values ('${CITY}', 'pol', 'city-agent-pol', 'did:key:z6Mkleaked', 'deadbeef', 'bafy1', '["ai/*"]', null, 1, 1);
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
        "select name from sqlite_master where type = 'table' and name in ('agent_memories', 'agent_memory_docs', 'agent_bot_skills', 'agent_studies', 'agent_rosters', 'agent_threads', 'agent_thread_clients') order by name asc",
      )
      .all() as Array<{ name: string }>;
    expect(keptCoreTables.map((r) => r.name)).toEqual([
      "agent_bot_skills",
      "agent_memory_docs",
      "agent_rosters",
      "agent_thread_clients",
      "agent_threads",
    ]);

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

test("AgentStore reopen losslessly migrates legacy personal pol primary bot data and Team VM archive roots to demos", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-primary-demos-migrate-"));
  const dbPath = agentDbPath(dir);
  const prevVaultKey = process.env.POL_AGENT_IM_VAULT_KEY;
  process.env.POL_AGENT_IM_VAULT_KEY = "a".repeat(64);

  let homeJobId = "";
  let cityJobId = "";
  let cityReplyJobId = "";
  let seededAliceRevision = "";
  try {
    const seed = await AgentStore.open(dbPath);
    try {
      const createdHome = seed.createJob({
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        bot: "pol",
        ask: "Legacy primary conversation",
        slot: "main",
        think: false,
        now: 100,
      });
      homeJobId = createdHome.job.id;

      const createdCity = seed.createJob({
        city: CITY,
        asker: CITY,
        owner: CITY,
        bot: "pol",
        ask: "City-owned bot stays pol",
        slot: "main",
        think: false,
        now: 101,
      });
      cityJobId = createdCity.job.id;

      const createdReply = seed.createJob({
        city: CITY,
        asker: CITY,
        owner: CITY,
        bot: "materials",
        dispatch: { kind: "evidence", agentId: "materials", room: true, replyBot: "pol" },
        ask: "City work reply to coordinator primary",
        slot: "operations",
        think: false,
        now: 102,
      });
      cityReplyJobId = createdReply.job.id;

      seed.upsertBotHead({
        city: CITY,
        owner: ALICE,
        bot: "pol",
        homeJobId,
        soul: "Direct answers first.",
        latestCkptJobId: homeJobId,
        latestCkptSeq: 3,
        latestCkptBytes: 4096,
        unreadDelta: 2,
        lastSummary: "Checked harbor schedule.",
        updatedAt: 110,
      });

      seed.saveMemory({
        city: CITY,
        owner: ALICE,
        bot: "pol",
        id: "mem_legacy_1",
        topic: "Preferences",
        text: "Use 24-hour timestamps.",
        origin: "owner",
        kind: "profile",
        now: 120,
      });
      seed.saveBotSkill({
        city: CITY,
        owner: ALICE,
        bot: "pol",
        origin: "owner",
        skill: { name: "Audit Checklist", summary: "Verify source totals.", steps: ["Check row counts."] },
        now: 125,
      });

      seed.saveRoutine({
        id: "rt_legacy_1",
        city: CITY,
        owner: ALICE,
        asker: ALICE,
        bot: "pol",
        role: "general",
        name: "Morning Digest",
        prompt: "Summarize today.",
        enabled: true,
        triggerKind: "schedule",
        schedule: "daily:08:00",
        plugins: ["events"],
        now: 130,
      });

      seed.im.upsertChannel({
        channelId: "ch_legacy_pol",
        hookId: "hk_legacy_pol",
        city: CITY,
        owner: ALICE,
        bot: "pol",
        platform: "telegram",
        enabled: true,
        status: "connected",
        botToken: "123456:LEGACY_POL_TELEGRAM_TOKEN",
        webhookSecret: "wh_legacy_pol_secret",
        botUsername: "zcm_alice_bot",
        targetChatId: "77001",
        createdAt: 100,
        updatedAt: 135,
      });
      seed.im.upsertChannel({
        channelId: "ch_writer",
        hookId: "hk_writer",
        city: CITY,
        owner: ALICE,
        bot: "writer",
        platform: "telegram",
        enabled: true,
        status: "connected",
        webhookSecret: "wh_writer_secret",
        createdAt: 100,
        updatedAt: 136,
      });
      seed.im.updateChannel("ch_writer", { routedBots: ["pol", "ops"], updatedAt: 137 });

      seededAliceRevision = seed.rosters.save(
        { city: CITY, owner: ALICE },
        "",
        JSON.stringify({
          main: "pol",
          groups: { pol: "Core", writer: "Editorial" },
          bots: [
            { id: "pol", name: "Pol", icon: "tholos:emerald", prompt: "Direct answers first.", removed: false, updatedAt: 140 },
            { id: "writer", name: "Writer", icon: "stylus:terracotta", prompt: "", removed: false, updatedAt: 140 },
          ],
        }),
      ).revision;
      seed.rosters.save({ city: CITY, owner: BOB }, "", JSON.stringify({ main: "pol", groups: {}, bots: [] }));

      const aliceOldMain = { id: "pol", name: "Pol", prompt: "Direct answers first." };
      const bobOldMain = { id: "pol", name: "Pol", prompt: "" };
      seed.mail.save({
        city: CITY,
        id: "mail_legacy_1",
        from: ALICE,
        to: BOB,
        kind: "ask",
        text: "Confirm pier power",
        state: "pending",
        job: "",
        bot: "pol",
        reply: "",
        createdAt: 145,
        updatedAt: 145,
        digest: hashCommandInput({ to: BOB, kind: "ask", text: "Confirm pier power", bot: "pol" }),
        origin: hashCommandInput({ city: CITY, owner: ALICE, main: aliceOldMain, assigned: aliceOldMain }),
        target: hashCommandInput({ city: CITY, owner: BOB, main: bobOldMain, assigned: bobOldMain }),
        delivered: true,
      });

      const compKey = teamComputerKey(CITY, ALICE);
      seed.upsertComputer({ computerKey: compKey, city: CITY, owner: ALICE, scope: "team", state: "running", updatedAt: 150 });
      expect(
        seed.acquireComputerExecutionLease({
          computerKey: compKey,
          bot: "pol",
          jobId: homeJobId,
          runId: "run_legacy_pol",
          ttlMs: 60_000,
          now: 150,
        }).acquired,
      ).toBe(true);
      seed.markTeamBotSeeded(CITY, ALICE, "pol", homeJobId, 151);
    } finally {
      await seed.close();
    }

    const upgraded = await AgentStore.open(dbPath);
    try {
      expect(upgraded.getBotHead(CITY, ALICE, "pol")).toBeUndefined();
      expect(upgraded.getBotHead(CITY, ALICE, "demos")).toMatchObject({
        city: CITY,
        owner: ALICE,
        bot: "demos",
        homeJobId,
        soul: "Direct answers first.",
        latestCkptJobId: homeJobId,
        latestCkptSeq: 3,
        latestCkptBytes: 4096,
        unread: 2,
        lastSummary: "Checked harbor schedule.",
      });

      expect(upgraded.getJob(homeJobId)?.bot).toBe("demos");
      expect(upgraded.listJobsForOwner(CITY, ALICE, 10, "pol")).toEqual([]);
      expect(upgraded.listJobsForOwner(CITY, ALICE, 10, "demos").map((j) => j.id)).toEqual([homeJobId]);
      expect(upgraded.getJob(cityJobId)?.bot).toBe("pol");
      expect(upgraded.getJob(cityReplyJobId)?.dispatch).toMatchObject({ kind: "evidence", replyBot: "demos" });

      expect(upgraded.listMemories(CITY, ALICE, "pol")).toEqual([]);
      expect(
        upgraded
          .listMemories(CITY, ALICE, "demos")
          .map((m) => m.id)
          .sort(),
      ).toEqual(["mem_legacy_1"]);
      expect(upgraded.listBotSkillFiles(CITY, ALICE, "pol")).toEqual([]);
      expect(upgraded.listBotSkillFiles(CITY, ALICE, "demos").map((s) => s.slug)).toEqual(["audit-checklist"]);

      expect(upgraded.listRoutines(CITY, ALICE, "pol")).toEqual([]);
      expect(upgraded.listRoutines(CITY, ALICE, "demos")).toMatchObject([
        { id: "rt_legacy_1", bot: "demos", name: "Morning Digest", schedule: "daily:08:00" },
      ]);

      expect(upgraded.im.getChannel(CITY, ALICE, "pol", "telegram")).toBeUndefined();
      expect(upgraded.im.getChannel(CITY, ALICE, "demos", "telegram")).toMatchObject({
        channelId: "ch_legacy_pol",
        bot: "demos",
        botToken: "123456:LEGACY_POL_TELEGRAM_TOKEN",
        webhookSecret: "wh_legacy_pol_secret",
        botUsername: "zcm_alice_bot",
      });
      expect(upgraded.im.getChannel(CITY, ALICE, "writer", "telegram")?.routedBots).toEqual(["demos", "ops"]);

      const aliceRosterRead = upgraded.rosters.read({ city: CITY, owner: ALICE });
      expect(aliceRosterRead.revision).toBe(seededAliceRevision);
      const aliceRoster = JSON.parse(aliceRosterRead.state);
      expect(aliceRoster).toEqual({
        main: "demos",
        groups: { demos: "Core", writer: "Editorial" },
        bots: [
          { id: "demos", name: "Demos", icon: "tholos:emerald", prompt: "Direct answers first.", removed: false, updatedAt: 140 },
          { id: "writer", name: "Writer", icon: "stylus:terracotta", prompt: "", removed: false, updatedAt: 140 },
        ],
      });

      const migratedLetter = upgraded.mail.read(CITY, ALICE, "mail_legacy_1");
      const aliceNewMain = { id: "demos", name: "Demos", prompt: "Direct answers first." };
      const bobNewMain = { id: "demos", name: "Demos", prompt: "" };
      expect(migratedLetter).toMatchObject({
        bot: "demos",
        digest: hashCommandInput({ to: BOB, kind: "ask", text: "Confirm pier power", bot: "demos" }),
        origin: hashCommandInput({ city: CITY, owner: ALICE, main: aliceNewMain, assigned: aliceNewMain }),
        target: hashCommandInput({ city: CITY, owner: BOB, main: bobNewMain, assigned: bobNewMain }),
      });

      const compKey = teamComputerKey(CITY, ALICE);
      expect(upgraded.hasTeamBotSeed(CITY, ALICE, "pol")).toBe(false);
      expect(upgraded.hasTeamBotSeed(CITY, ALICE, "demos")).toBe(true);
      expect(
        upgraded.acquireComputerExecutionLease({
          computerKey: compKey,
          bot: "demos",
          jobId: "other-job",
          runId: "other-run",
          ttlMs: 10_000,
          now: 160,
        }).acquired,
      ).toBe(false);

      const legacyWsDir = join(dir, "legacy-team-ws");
      mkdirSync(join(legacyWsDir, "bots", "pol"), { recursive: true });
      mkdirSync(join(legacyWsDir, "shared"), { recursive: true });
      writeFileSync(join(legacyWsDir, "bots", "pol", "notes.txt"), "legacy pol workspace file");
      const teamArchive = new Uint8Array(zstdCompressSync(packTarDirectory(legacyWsDir)));
      const scopedDemosArchive = scopeBotWorkspaceArchive(teamArchive, "bots/demos");
      const unpackedTar = Buffer.from(zstdDecompressSync(scopedDemosArchive)).toString("utf8");
      expect(unpackedTar).toContain("notes.txt");
      expect(unpackedTar).toContain("legacy pol workspace file");
    } finally {
      await upgraded.close();
    }
  } finally {
    if (prevVaultKey === undefined) delete process.env.POL_AGENT_IM_VAULT_KEY;
    else process.env.POL_AGENT_IM_VAULT_KEY = prevVaultKey;
    rmSync(dir, { recursive: true, force: true });
  }
});
