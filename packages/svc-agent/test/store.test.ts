import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { expect, test } from "vitest";
import { AgentStore, agentDbPath } from "../src/store.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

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
      messages: [{ role: "user", content: "Summarize city events" }],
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
      messages: [],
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
        messages: [],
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
      messages: [{ role: "user", content: "Publish post" }],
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
    expect(store.getJob(first.job.id)?.state).toBe("stopped");
    expect(store.getJob(first.job.id)?.stopReason).toContain("review");
    expect(store.eventsAfter(first.job.id, 2).map((e) => e.kind)).toEqual(["stopped"]);
    expect(store.getJob(paused.job.id)?.state).toBe("waiting_approval");
    expect(store.getJob(paused.job.id)?.pending?.callId).toBe("c1");
  } finally {
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
