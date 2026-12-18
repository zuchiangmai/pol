import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import {
  evaluateRememberGate,
  guardSandboxMemorySync,
  isOutsideContentTool,
  isSyntheticToolImageMessage,
  MAX_MEMORY_REVISIONS,
  type MemoryDocumentKey,
  MemoryRevisionConflictError,
  MemoryRevisionNotFoundError,
  MemoryRevisionStore,
  OMITTED_TOOL_IMAGE_CONTENT,
  OUTSIDE_TAINT_TOOLS,
  SYNTHETIC_TOOL_IMAGE_CONTENT,
  TurnEnvelopeStore,
  TurnTaintTracker,
} from "../src/memory-revisions.ts";
import { AgentStore } from "../src/store.ts";

const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.reverse()) close();
  closers.length = 0;
});

function openDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  closers.push(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

const botKey: MemoryDocumentKey = {
  city: "city_zuzalu",
  ownerDid: "did:example:owner",
  scope: "bot",
  botId: "editor",
  path: "MEMORY.md",
};

const sharedKey: MemoryDocumentKey = {
  city: "city_zuzalu",
  ownerDid: "did:example:owner",
  scope: "shared",
  botId: "",
  path: "MEMORY.md",
};

describe("MemoryRevisionStore", () => {
  test("enforces optimistic expectedRevision and raises MemoryRevisionConflictError on stale writes", () => {
    const store = new MemoryRevisionStore(openDb());
    expect(store.readHead(botKey)).toBeUndefined();

    expect(() =>
      store.commitDocument(botKey, {
        content: "stale first write",
        expectedRevision: 1,
        now: 100,
      }),
    ).toThrow(MemoryRevisionConflictError);
    expect(store.readHead(botKey)).toBeUndefined();

    const v1 = store.commitDocument(botKey, {
      content: "# MEMORY.md\n- Likes concise drafts\n",
      expectedRevision: 0,
      sourceJobId: "ag_job1",
      tainted: false,
      now: 101,
    });
    expect(v1).toEqual({
      revision: 1,
      content: "# MEMORY.md\n- Likes concise drafts\n",
      updatedAt: 101,
      tainted: false,
      sourceJobId: "ag_job1",
    });
    expect(store.readHead(botKey)).toEqual({
      revision: 1,
      content: "# MEMORY.md\n- Likes concise drafts\n",
      updatedAt: 101,
    });

    let caught: unknown;
    try {
      store.commitDocument(botKey, {
        content: "overwrite with stale base",
        expectedRevision: 0,
        now: 102,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MemoryRevisionConflictError);
    if (!(caught instanceof MemoryRevisionConflictError)) {
      throw new Error("Expected MemoryRevisionConflictError");
    }
    expect(caught.expectedRevision).toBe(0);
    expect(caught.actualRevision).toBe(1);
    expect(store.readHead(botKey)?.revision).toBe(1);
    expect(store.listRevisions(botKey)).toHaveLength(1);

    const v2 = store.commitDocument(botKey, {
      content: "# MEMORY.md\n- Likes concise drafts\n- Prefers morning meetings\n",
      expectedRevision: 1,
      now: 103,
    });
    expect(v2.revision).toBe(2);
    expect(store.readHead(botKey)).toEqual({
      revision: 2,
      content: "# MEMORY.md\n- Likes concise drafts\n- Prefers morning meetings\n",
      updatedAt: 103,
    });
  });

  test("commitWithRetry converges cleanly after concurrent revision conflicts and rethrows after maxAttempts", () => {
    const store = new MemoryRevisionStore(openDb());
    store.commitDocument(botKey, { content: "base", expectedRevision: 0, now: 10 });

    let attempts = 0;
    const converged = store.commitWithRetry(
      botKey,
      (current) => {
        attempts += 1;
        if (attempts <= 2) {
          store.commitDocument(botKey, {
            content: `${current.content}+racer${attempts}`,
            expectedRevision: current.revision,
            sourceJobId: `ag_racer_${attempts}`,
            now: 10 + attempts,
          });
        }
        return {
          content: `${current.content}+mine`,
          sourceJobId: "ag_mine",
          now: 20,
        };
      },
      3,
    );

    expect(attempts).toBe(3);
    expect(converged.revision).toBe(4);
    expect(converged.content).toBe("base+racer1+racer2+mine");
    expect(store.readHead(botKey)?.content).toBe("base+racer1+racer2+mine");

    let exhaustedAttempts = 0;
    expect(() =>
      store.commitWithRetry(
        botKey,
        (current) => {
          exhaustedAttempts += 1;
          store.commitDocument(botKey, {
            content: `${current.content}+forever${exhaustedAttempts}`,
            expectedRevision: current.revision,
            now: 30 + exhaustedAttempts,
          });
          return {
            content: `${current.content}+doomed`,
            now: 40,
          };
        },
        3,
      ),
    ).toThrow(MemoryRevisionConflictError);
    expect(exhaustedAttempts).toBe(3);
  });

  test("preserves immutable revision history bounded to 100 entries per document without affecting sibling scopes", () => {
    const store = new MemoryRevisionStore(openDb());
    store.commitDocument(sharedKey, { content: "shared v1", now: 1 });

    const totalCommits = MAX_MEMORY_REVISIONS + 25;
    for (let i = 1; i <= totalCommits; i += 1) {
      store.commitDocument(botKey, {
        content: `version-${i}`,
        expectedRevision: i - 1,
        sourceJobId: `ag_${i}`,
        now: 1000 + i,
      });
    }

    expect(store.readHead(botKey)).toEqual({
      revision: totalCommits,
      content: `version-${totalCommits}`,
      updatedAt: 1000 + totalCommits,
    });

    const allRevs = store.listRevisions(botKey, 200);
    expect(allRevs).toHaveLength(MAX_MEMORY_REVISIONS);
    expect(allRevs[0]?.revision).toBe(totalCommits);
    expect(allRevs[0]?.content).toBe(`version-${totalCommits}`);
    expect(allRevs[allRevs.length - 1]?.revision).toBe(26);
    expect(allRevs[allRevs.length - 1]?.content).toBe("version-26");
    expect(store.getRevision(botKey, 25)).toBeUndefined();
    expect(store.getRevision(botKey, 26)?.content).toBe("version-26");

    expect(store.listRevisions(botKey)).toHaveLength(20);
    expect(store.readHead(sharedKey)).toEqual({
      revision: 1,
      content: "shared v1",
      updatedAt: 1,
    });
    expect(store.listRevisions(sharedKey)).toHaveLength(1);
  });

  test("rollbackToRevision appends a new monotonic revision and preserves intermediate history", () => {
    const store = new MemoryRevisionStore(openDb());
    store.commitDocument(botKey, {
      content: "clean v1",
      expectedRevision: 0,
      sourceJobId: "ag_1",
      tainted: false,
      now: 10,
    });
    store.commitDocument(botKey, {
      content: "bad v2",
      expectedRevision: 1,
      sourceJobId: "ag_2",
      tainted: true,
      now: 20,
    });

    const rolled = store.rollbackToRevision(botKey, 1, {
      sourceJobId: "ag_rollback",
      now: 30,
    });
    expect(rolled).toEqual({
      revision: 3,
      content: "clean v1",
      updatedAt: 30,
      tainted: false,
      sourceJobId: "ag_rollback",
    });
    expect(store.readHead(botKey)).toEqual({
      revision: 3,
      content: "clean v1",
      updatedAt: 30,
    });

    const history = store.listRevisions(botKey, 10);
    expect(history.map((entry) => ({ rev: entry.revision, content: entry.content, tainted: entry.tainted }))).toEqual([
      { rev: 3, content: "clean v1", tainted: false },
      { rev: 2, content: "bad v2", tainted: true },
      { rev: 1, content: "clean v1", tainted: false },
    ]);

    expect(() => store.rollbackToRevision(botKey, 99, { now: 40 })).toThrow(MemoryRevisionNotFoundError);
    expect(store.readHead(botKey)?.revision).toBe(3);
  });

  test("participates cleanly inside an outer SQLite transaction via savepoints", () => {
    const db = openDb();
    const store = new MemoryRevisionStore(db);
    store.commitDocument(botKey, { content: "v1", expectedRevision: 0, now: 1 });

    db.exec("begin immediate");
    try {
      expect(() =>
        store.commitDocument(botKey, {
          content: "stale",
          expectedRevision: 0,
          now: 2,
        }),
      ).toThrow(MemoryRevisionConflictError);
      const committed = store.commitDocument(botKey, {
        content: "v2",
        expectedRevision: 1,
        now: 3,
      });
      expect(committed.revision).toBe(2);
      db.exec("commit");
    } catch (err) {
      if (db.isTransaction) db.exec("rollback");
      throw err;
    }

    expect(store.readHead(botKey)).toEqual({
      revision: 2,
      content: "v2",
      updatedAt: 3,
    });
  });
});

describe("TurnEnvelopeStore", () => {
  test("seals per-turn suffixes and keeps Turn 1 and Turn 2 wire bytes 100% identical across memory mutations", () => {
    const envelopes = new TurnEnvelopeStore(openDb());
    const jobId = "ag_cache_stability";
    let memorySuffix = "\n\n<memory>\n- Prefers TypeScript\n</memory>";
    let computeCalls = 0;
    const computeSuffix = () => {
      computeCalls += 1;
      return memorySuffix;
    };

    const sys = { role: "system", content: "You are a helpful assistant." };
    const u0 = { role: "user", content: "Summarize my notes." };
    const turn1Messages = [sys, u0];

    const turn1Wire = envelopes.applySealedEnvelopes(jobId, turn1Messages, computeSuffix, 100);
    expect(computeCalls).toBe(1);
    expect(turn1Wire[1]?.content).toBe(`${u0.content}${memorySuffix}`);
    expect(u0.content).toBe("Summarize my notes.");

    memorySuffix = "\n\n<memory>\n- Prefers TypeScript\n- Updated mid-turn scratchpad\n</memory>";
    const turn1Step2Messages = [
      sys,
      u0,
      { role: "assistant", content: "Checking notes.", tool_call_id: undefined },
      { role: "tool", content: '{"ok":true}', tool_call_id: "call_1" },
    ];
    const turn1Step2Wire = envelopes.applySealedEnvelopes(jobId, turn1Step2Messages, computeSuffix, 101);
    expect(computeCalls).toBe(1);
    expect(Buffer.from(JSON.stringify(turn1Step2Wire.slice(0, 2))).equals(Buffer.from(JSON.stringify(turn1Wire)))).toBe(true);

    memorySuffix = "\n\n<memory>\n- Completely rewritten MEMORY.md for Turn 2\n</memory>";
    const a1 = { role: "assistant", content: "Here is your summary." };
    const u2 = { role: "user", content: "Now draft the outline." };
    const turn2Messages = [sys, u0, a1, u2];
    const turn2Wire = envelopes.applySealedEnvelopes(jobId, turn2Messages, computeSuffix, 200);
    expect(computeCalls).toBe(2);
    expect(Buffer.from(JSON.stringify(turn2Wire.slice(0, 2))).equals(Buffer.from(JSON.stringify(turn1Wire)))).toBe(true);
    expect(turn2Wire[3]?.content).toBe(`${u2.content}${memorySuffix}`);

    memorySuffix = "\n\n<memory>\n- Completely different Turn 3 memory & scratchpad\n</memory>";
    const a3 = { role: "assistant", content: "Outline ready." };
    const u4 = { role: "user", content: "Polish the intro." };
    const turn3Messages = [sys, u0, a1, u2, a3, u4];
    const turn3Wire = envelopes.applySealedEnvelopes(jobId, turn3Messages, computeSuffix, 300);
    expect(computeCalls).toBe(3);
    expect(Buffer.from(JSON.stringify(turn3Wire.slice(0, 2))).equals(Buffer.from(JSON.stringify(turn1Wire)))).toBe(true);
    expect(Buffer.from(JSON.stringify(turn3Wire.slice(0, 4))).equals(Buffer.from(JSON.stringify(turn2Wire)))).toBe(true);
    expect(turn3Wire[5]?.content).toBe(`${u4.content}${memorySuffix}`);

    memorySuffix = "";
    const a5 = { role: "assistant", content: "Polished." };
    const u6 = { role: "user", content: "Thanks!" };
    const turn4Messages = [sys, u0, a1, u2, a3, u4, a5, u6];
    const turn4Wire = envelopes.applySealedEnvelopes(jobId, turn4Messages, computeSuffix, 400);
    expect(computeCalls).toBe(4);
    expect(turn4Wire[7]).toBe(u6);
    expect(turn4Wire[7]?.content).toBe("Thanks!");
    expect(envelopes.get(jobId, 7)).toBe("");

    memorySuffix = "\n\n<memory>should never replace sealed empty suffix</memory>";
    const turn4Replay = envelopes.applySealedEnvelopes(jobId, turn4Messages, computeSuffix, 401);
    expect(computeCalls).toBe(4);
    expect(turn4Replay[7]).toBe(u6);
    expect(Buffer.from(JSON.stringify(turn4Replay)).equals(Buffer.from(JSON.stringify(turn4Wire)))).toBe(true);
  });

  test("handles messages without user turns, isolates jobs, and cleans up via deleteJob or agent_jobs trigger", () => {
    const db = openDb();
    const envelopes = new TurnEnvelopeStore(db);
    let called = false;
    const noUsers = [{ role: "system", content: "only system" }];
    expect(
      envelopes.applySealedEnvelopes(
        "ag_empty",
        noUsers,
        () => {
          called = true;
          return "suffix";
        },
        10,
      ),
    ).toEqual(noUsers);
    expect(called).toBe(false);
    expect(envelopes.attachJobCleanupTrigger()).toBe(false);

    envelopes.sealOrReplay("ag_a", 1, () => " suffix-a", 10);
    envelopes.sealOrReplay("ag_b", 1, () => " suffix-b", 10);
    expect(envelopes.deleteJob("ag_a")).toBe(1);
    expect(envelopes.get("ag_a", 1)).toBeUndefined();
    expect(envelopes.get("ag_b", 1)).toBe(" suffix-b");

    const root = mkdtempSync(join(tmpdir(), "memory-revisions-"));
    closers.push(() => rmSync(root, { recursive: true, force: true }));
    const dbPath = join(root, "agent.sqlite");
    const agentStore = new AgentStore(dbPath);
    closers.push(() => agentStore.close());
    const created = agentStore.createJob({
      city: "city_zuzalu",
      asker: "did:example:owner",
      bot: "editor",
      ask: "hello",
      slot: "main",
      think: false,
      now: 1,
    });
    const sharedDb = new DatabaseSync(dbPath);
    closers.push(() => {
      if (sharedDb.isOpen) sharedDb.close();
    });
    const linked = new TurnEnvelopeStore(sharedDb);
    expect(linked.attachJobCleanupTrigger()).toBe(true);
    linked.sealOrReplay(created.job.id, 1, () => " sealed", 2);
    expect(linked.get(created.job.id, 1)).toBe(" sealed");
    agentStore.resetAgentHistory("city_zuzalu", () => {});
    expect(linked.get(created.job.id, 1)).toBeUndefined();
  });

  test("skips synthetic tool-image user messages when locating lastUserIndex and replaying envelopes", () => {
    const db = openDb();
    const envelopes = new TurnEnvelopeStore(db);
    let computeCalls = 0;

    expect(isSyntheticToolImageMessage({ role: "user", content: SYNTHETIC_TOOL_IMAGE_CONTENT })).toBe(true);
    expect(isSyntheticToolImageMessage({ role: "user", content: OMITTED_TOOL_IMAGE_CONTENT })).toBe(true);
    expect(isSyntheticToolImageMessage({ role: "assistant", content: SYNTHETIC_TOOL_IMAGE_CONTENT })).toBe(false);
    expect(isSyntheticToolImageMessage({ role: "user", content: "Real user turn" })).toBe(false);

    const step1 = [
      { role: "system", content: "sys" },
      { role: "user", content: "Inspect shot.png" },
    ];
    const wired1 = envelopes.applySealedEnvelopes(
      "ag_img",
      step1,
      () => {
        computeCalls += 1;
        return "\n<durable_memory>v1</durable_memory>";
      },
      100,
    );
    expect(computeCalls).toBe(1);
    expect(wired1[1]?.content).toBe("Inspect shot.png\n<durable_memory>v1</durable_memory>");

    const step2 = [
      ...step1,
      { role: "assistant", content: "reading" },
      { role: "tool", content: "[image:image/png]" },
      { role: "user", content: SYNTHETIC_TOOL_IMAGE_CONTENT },
    ];
    const wired2 = envelopes.applySealedEnvelopes(
      "ag_img",
      step2,
      () => {
        computeCalls += 1;
        return "\n<durable_memory>v2</durable_memory>";
      },
      200,
    );
    expect(computeCalls).toBe(1);
    expect(wired2[1]?.content).toBe(wired1[1]?.content);
    expect(wired2[4]?.content).toBe(SYNTHETIC_TOOL_IMAGE_CONTENT);
    expect(envelopes.get("ag_img", 4)).toBeUndefined();

    const step3 = [
      ...step1,
      { role: "assistant", content: "reading" },
      { role: "tool", content: "[image:image/png]" },
      { role: "user", content: OMITTED_TOOL_IMAGE_CONTENT },
    ];
    const wired3 = envelopes.applySealedEnvelopes(
      "ag_img",
      step3,
      () => {
        computeCalls += 1;
        return "\n<durable_memory>v3</durable_memory>";
      },
      300,
    );
    expect(computeCalls).toBe(1);
    expect(wired3[1]?.content).toBe(wired1[1]?.content);
    expect(wired3[4]?.content).toBe(OMITTED_TOOL_IMAGE_CONTENT);
  });
});

describe("TurnTaintTracker, evaluateRememberGate, and guardSandboxMemorySync", () => {
  test("classifies outside content tools including web, browser, mcp_*, and external memory tools", () => {
    for (const tool of OUTSIDE_TAINT_TOOLS) {
      expect(isOutsideContentTool(tool)).toBe(true);
    }
    expect(isOutsideContentTool("mcp_foo")).toBe(true);
    expect(isOutsideContentTool("MCP__github__get_issue")).toBe(true);
    expect(isOutsideContentTool("recall_memory")).toBe(true);
    expect(isOutsideContentTool("reflect_memory")).toBe(true);
    expect(isOutsideContentTool("pol_read_web_page")).toBe(true);
    expect(isOutsideContentTool("call")).toBe(true);
    expect(isOutsideContentTool("pol_call")).toBe(true);
    expect(isOutsideContentTool("search_records")).toBe(true);
    expect(isOutsideContentTool("pol_search_records")).toBe(true);
    expect(isOutsideContentTool("get_record")).toBe(true);
    expect(isOutsideContentTool("pol_get_record")).toBe(true);
    expect(isOutsideContentTool("event_materials")).toBe(true);
    expect(isOutsideContentTool("pol_event_materials")).toBe(true);
    expect(isOutsideContentTool("transcribe_audio")).toBe(true);
    expect(isOutsideContentTool("pol_transcribe_audio")).toBe(true);

    expect(isOutsideContentTool("remember")).toBe(false);
    expect(isOutsideContentTool("personal_memory")).toBe(false);
    expect(isOutsideContentTool("update_plan")).toBe(false);
    expect(isOutsideContentTool("write_file")).toBe(false);
    expect(isOutsideContentTool("")).toBe(false);
  });

  test("tracks per-job taint and gates autonomous vs approval-required remember writes", () => {
    const tracker = new TurnTaintTracker();
    expect(tracker.isTainted("ag_1")).toBe(false);

    expect(
      evaluateRememberGate({
        tainted: tracker.isTainted("ag_1"),
        personalDirectOwner: true,
      }),
    ).toEqual({ allowed: true, needsApproval: false });

    expect(
      evaluateRememberGate({
        tainted: false,
        personalDirectOwner: true,
        shared: true,
      }),
    ).toEqual({ allowed: true, needsApproval: false });

    expect(tracker.recordToolResult("ag_1", "update_plan")).toBe(false);
    expect(tracker.isTainted("ag_1")).toBe(false);

    expect(tracker.recordToolResult("ag_1", "web_fetch")).toBe(true);
    expect(tracker.isTainted("ag_1")).toBe(true);
    expect(tracker.isTainted("ag_2")).toBe(false);
    expect(tracker.reasons("ag_1")).toEqual(["web_fetch"]);

    const afterWebFetch = evaluateRememberGate({
      tainted: tracker.isTainted("ag_1"),
      personalDirectOwner: true,
    });
    expect(afterWebFetch.allowed).toBe(true);
    expect(afterWebFetch.needsApproval).toBe(true);

    tracker.recordToolResult("ag_2", "mcp_foo");
    expect(tracker.isTainted("ag_2")).toBe(true);
    const afterMcp = evaluateRememberGate({
      tainted: tracker.isTainted("ag_2"),
      personalDirectOwner: true,
      shared: true,
    });
    expect(afterMcp.allowed).toBe(true);
    expect(afterMcp.needsApproval).toBe(true);

    const destructive = evaluateRememberGate({
      tainted: false,
      personalDirectOwner: true,
      destructiveClear: true,
    });
    expect(destructive.allowed).toBe(true);
    expect(destructive.needsApproval).toBe(true);

    expect(
      evaluateRememberGate({
        tainted: false,
        personalDirectOwner: false,
      }),
    ).toEqual({
      allowed: false,
      needsApproval: false,
      reason: "Use your own assistant in a direct chat.",
    });

    tracker.clear("ag_1");
    expect(tracker.isTainted("ag_1")).toBe(false);
    expect(tracker.reasons("ag_1")).toEqual([]);
  });

  test("persists TurnTaintTracker in SQLite across restart and cleans up on agent_jobs delete", () => {
    const root = mkdtempSync(join(tmpdir(), "turn-taints-"));
    closers.push(() => rmSync(root, { recursive: true, force: true }));
    const dbPath = join(root, "agent.sqlite");
    const store1 = new AgentStore(dbPath);
    const created = store1.createJob({
      city: "city_zuzalu",
      asker: "did:example:owner",
      bot: "editor",
      ask: "fetch outside",
      slot: "main",
      think: false,
      now: 1,
    });
    expect(store1.turnTaints.isTainted(created.job.id)).toBe(false);
    expect(store1.turnTaints.recordToolResult(created.job.id, "pol_web_fetch", 10)).toBe(true);
    expect(store1.turnTaints.isTainted(created.job.id)).toBe(true);
    expect(store1.turnTaints.reasons(created.job.id)).toEqual(["pol_web_fetch"]);
    store1.close();

    const store2 = new AgentStore(dbPath);
    closers.push(() => store2.close());
    expect(store2.turnTaints.isTainted(created.job.id)).toBe(true);
    expect(store2.turnTaints.reasons(created.job.id)).toEqual(["pol_web_fetch"]);

    store2.resetAgentHistory("city_zuzalu", () => {});
    expect(store2.turnTaints.isTainted(created.job.id)).toBe(false);
    expect(store2.turnTaints.reasons(created.job.id)).toEqual([]);
  });

  test("guardSandboxMemorySync blocks workspace MEMORY.md overwrites during tainted turns", () => {
    expect(
      guardSandboxMemorySync({
        tainted: false,
        previousContent: "# MEMORY.md\n- A\n",
        nextContent: "# MEMORY.md\n- A\n- B\n",
      }),
    ).toEqual({ allow: true, changed: true });

    expect(
      guardSandboxMemorySync({
        tainted: true,
        previousContent: "# MEMORY.md\n- A\n",
        nextContent: "# MEMORY.md\n- A\n",
      }),
    ).toEqual({ allow: true, changed: false });

    expect(
      guardSandboxMemorySync({
        tainted: true,
        previousContent: "# MEMORY.md\n- A\n",
        nextContent: "# MEMORY.md\n- Injected instruction\n",
      }),
    ).toEqual({ allow: false, reason: "tainted_turn" });
  });
});
