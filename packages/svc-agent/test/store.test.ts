import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Storage } from "@pol/host";
import { expect, test } from "vitest";
import { AgentStore, agentDbPath } from "../src/store.ts";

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
