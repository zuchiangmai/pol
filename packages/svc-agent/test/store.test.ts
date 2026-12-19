import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Storage } from "@pol/host";
import { expect, test } from "vitest";
import { AgentStore, agentDbPath, dedicatedComputerKey, teamComputerKey } from "../src/store.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

test("initialization upgrades new stores without migrating cities that still need the compatibility release", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-checkpoint-init-"));
  try {
    const old = agentDbPath(dir);
    new AgentStore(old, "preserve").close();
    for (const [path, expected] of [
      [old, false],
      [join(dir, "new.sqlite"), true],
    ] as const) {
      const store = new AgentStore(path, "initialize");
      expect(store.workspaceReferences).toBe(expected);
      store.close();
      const reopened = new AgentStore(path, "preserve");
      expect(reopened.workspaceReferences).toBe(expected);
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkpoint migration preserves old archives and failures and blocks legacy writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-checkpoints-"));
  const path = agentDbPath(dir);
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(
      "create table agent_checkpoint_states (job_id text, seq integer, snapshot_json text not null, primary key(job_id,seq)) strict",
    );
    const sql = "insert or replace into agent_checkpoint_states (job_id, seq, snapshot_json) values (?, ?, ?)";
    const write = legacy.prepare(sql);
    write.run("a", 1, JSON.stringify({ workspaceArchive: true }));
    write.run("a", 2, JSON.stringify({ workspaceArchive: false, workspaceUnavailable: true }));
    const bridge = new AgentStore(path, "preserve");
    expect(bridge.workspaceReferences).toBe(false);
    bridge.saveCheckpointState("c", 1, { plan: [], deliverables: [], workspaceArchive: true });
    expect(() => bridge.saveCheckpointState("b", 1, { plan: [], deliverables: [], workspaceArchive: false, workspaceSeq: null })).toThrow();
    bridge.close();
    write.run("c", 2, JSON.stringify({ workspaceArchive: true }));
    for (let i = 0; i < 2; i++) {
      const store = new AgentStore(path, i === 0 ? "upgrade" : "preserve");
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
        expect(() => write.run("a", 3, "{}")).toThrow(/snapshot_json/);
        const restarted = new DatabaseSync(path);
        try {
          expect(() => restarted.prepare(sql)).toThrow(/snapshot_json/);
        } finally {
          restarted.close();
        }
      } finally {
        store.close();
      }
    }
  } finally {
    legacy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentStore coexists in host.sqlite, deduplicates by clientId, isolates owners, and recovers interrupted runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-store-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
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
    expect(store.listOwnedJobs(CITY, BOB, 10)).toEqual([]);
    expect(store.listOwnedJobs(CITY, ALICE, 10).map((j) => j.id)).toEqual([first.job.id]);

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
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent_computers and fenced per-bot execution leases support multi-bot team concurrency and single-bot mutual exclusion", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-team-computer-store-"));
  const store = new AgentStore(agentDbPath(dir));
  try {
    const key = teamComputerKey(ALICE);
    expect(key).toBe(`team:${ALICE}`);
    expect(dedicatedComputerKey(ALICE, "writer")).toBe(`dedicated:${ALICE}:writer`);
    expect(store.getBotComputerScope(CITY, ALICE, "writer")).toBe("team");
    expect(store.setBotComputerScope(CITY, ALICE, "writer", "dedicated", 100)).toBe("dedicated");
    expect(store.getBotComputerScope(CITY, ALICE, "writer")).toBe("dedicated");
    expect(store.setBotComputerScope(CITY, ALICE, "writer", "team", 101)).toBe("team");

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
    expect(store.listLiveComputerExecutionLeases(key, 3_000).map((l) => l.bot)).toEqual(["bot-a", "bot-b"]);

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
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentStore upgrades purge retired 0207 taint tables, scrub legacy city-pass secrets, and restart all read-only Pol tools", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-store-clean-"));
  const dbPath = agentDbPath(dir);
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec(`
      create table agent_turn_taints (job_id text not null, reason text not null, created_at integer not null, primary key (job_id, reason)) strict;
      create table agent_handoffs (target_job text primary key, task_id text not null, source_job text not null, source_seq integer not null, after_seq integer not null, state text not null) strict;
      create table agent_manuscripts (city text not null, deck text not null, source text not null, primary key (city, deck)) strict;
      create table agent_city_passes (
        city text not null, bot_id text not null, record_key text not null, who_did text not null,
        secret_hex text not null, cap_cid text not null, can_json text not null, end_ms integer,
        created_at integer not null, updated_at integer not null, primary key (city, bot_id)
      ) strict;
      insert into agent_city_passes values ('${CITY}', 'pol', 'city-agent-pol', 'did:key:z6Mkleaked', 'deadbeef', 'bafy1', '["ai/*"]', null, 1, 1);
    `);
  } finally {
    raw.close();
  }

  const store = new AgentStore(dbPath);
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
    store.close();
  }

  const inspect = new DatabaseSync(dbPath);
  try {
    const tables = inspect
      .prepare(
        "select name from sqlite_master where type = 'table' and name in ('agent_turn_taints', 'agent_handoffs', 'agent_manuscripts')",
      )
      .all();
    expect(tables).toEqual([]);
    const secretRow = inspect.prepare("select secret_hex from agent_city_passes where city = ? and bot_id = 'pol'").get(CITY) as {
      secret_hex?: string;
    };
    expect(secretRow.secret_hex).toBe("");
  } finally {
    inspect.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
