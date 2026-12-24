import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { AssistantEntry, type ConversationId, StorageRequestError, ToolResultEntry } from "@earendil-works/pi-durable";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { PiRuntime } from "../src/pi-runtime.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

function database() {
  const root = mkdtempSync(join(tmpdir(), "pol-pi-host-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return agentDbPath(root);
}
const input = { city: "test", asker: "owner", slot: "main", think: false, ask: "Hi", now: 1, clientId: "one" };

test("a confirmed input survives SIGKILL without shutdown and binds its content", async () => {
  const path = database();
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
   const {AgentStore}=await import(process.argv[1]);
   const store=await AgentStore.open(process.argv[2]);
   store.createJob(JSON.parse(process.argv[3]));
   await store.persist();
   process.kill(process.pid,"SIGKILL");
 `,
      new URL("../src/store.ts", import.meta.url).href,
      path,
      JSON.stringify(input),
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  expect(child.signal, child.stderr).toBe("SIGKILL");
  expect(existsSync(join(path, "..", "agent", "migrations"))).toBe(false);
  const cold = await AgentStore.open(path);
  try {
    const { created, job } = cold.createJob(input);
    expect(created).toBe(false);
    expect(() => cold.createJob({ ...input, ask: "changed" })).toThrow();
    expect(cold.pendingTurnInputs(job.id)).toHaveLength(1);
  } finally {
    await cold.close();
  }
});

test("concurrent opens share one writer until the last handle closes", async () => {
  const path = database();
  const [a, b] = await Promise.all([AgentStore.open(path), AgentStore.open(path)]);
  expect(a.runtime.harness).toBe(b.runtime.harness);
  const { job } = a.createJob(input);
  await a.close();
  expect(b.getJob(job.id)).toEqual(job);
  b.finishJob(job.id, { state: "done", steps: 1, tokens: 2, verified: true }, 2, { text: "Done" });
  await b.close();
  const cold = await AgentStore.open(path);
  try {
    expect(cold.getJob(job.id)).toMatchObject({ state: "done", text: "Done" });
  } finally {
    await cold.close();
  }
});

test("a self-closing harness finishes closing storage before another writer opens", async () => {
  const path = database();
  const first = await AgentStore.open(path);
  const store = await first.openDurableStorage();
  let resolve!: () => void;
  let notify!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  const entered = new Promise<void>((done) => {
    notify = done;
  });
  const close = store.close.bind(store);
  store.close = async (c) => {
    notify();
    await promise;
    return close(c);
  };
  const closing = first.runtime.harness.close(ctx);
  await entered;
  let opened = false;
  const opening = AgentStore.open(path).then((next) => {
    opened = true;
    return next;
  });
  await new Promise((done) => setImmediate(done));
  const overlapped = opened;
  resolve();
  await closing;
  const next = await opening;
  try {
    expect(overlapped).toBe(false);
    expect(next.runtime.harness).not.toBe(first.runtime.harness);
    await first.close();
    const third = await AgentStore.open(path);
    expect(third.runtime.harness).toBe(next.runtime.harness);
    await third.close();
  } finally {
    await next.close();
  }
});

test("O(active) cold start and listJobsForOwner perform zero scanConversations or scanEntries on completed threads", async () => {
  const path = database();
  const seed = await AgentStore.open(path);
  const completedIds: string[] = [];
  const storageProto = Object.getPrototypeOf(await seed.openDurableStorage()) as {
    scanConversations: (...args: unknown[]) => unknown;
    scanEntries: (...args: unknown[]) => unknown;
  };
  try {
    for (let i = 0; i < 50; i++) {
      const { job } = seed.createJob({
        city: "test",
        asker: "owner",
        slot: "main",
        think: false,
        ask: `Completed task ${i}`,
        now: 100 + i,
      });
      const convId = await seed.ensureHomeConversation(job.id, 100 + i);
      if (!convId) throw new Error("Missing conversation");
      await seed.runtime.harness.commit(async (tx) => {
        await tx.appendEntry(convId, { kind: "note", data: `entry-${i}` });
      }, ctx);
      seed.finishJob(job.id, { state: "done", steps: 1, tokens: 10, verified: true }, 200 + i, { text: `Answer ${i}` });
      completedIds.push(job.id);
    }
  } finally {
    await seed.close();
  }

  const inspectSpy = vi.spyOn(PiRuntime.prototype, "inspectActive");
  const scanConvs = vi.spyOn(storageProto, "scanConversations");
  const scanEntries = vi.spyOn(storageProto, "scanEntries");
  const cold = await AgentStore.open(path);
  try {
    expect(inspectSpy).not.toHaveBeenCalled();
    expect(scanConvs).not.toHaveBeenCalled();
    expect(scanEntries).not.toHaveBeenCalled();
    const listed = cold.listJobsForOwner("test", "owner", 100);
    expect(listed).toHaveLength(50);
    expect(scanConvs).not.toHaveBeenCalled();
    expect(scanEntries).not.toHaveBeenCalled();

    const active = cold.createJob({
      city: "test",
      asker: "owner",
      slot: "main",
      think: false,
      ask: "Active task",
      now: 1000,
    }).job;
    await cold.ensureHomeConversation(active.id, 1000);
    cold.updateJob(active.id, { state: "running", updatedAt: 1001 });
    await cold.close();

    inspectSpy.mockClear();
    scanConvs.mockClear();
    scanEntries.mockClear();
    const reopened = await AgentStore.open(path);
    try {
      expect(inspectSpy).toHaveBeenCalledOnce();
      const probedIds = inspectSpy.mock.calls[0]?.[0]?.map((p) => p.id) ?? [];
      expect(probedIds).toEqual([active.id]);
      expect(scanConvs).not.toHaveBeenCalled();
      expect(scanEntries).not.toHaveBeenCalled();
      expect(reopened.listJobsForOwner("test", "owner", 100)).toHaveLength(51);
      expect(scanConvs).not.toHaveBeenCalled();
      expect(scanEntries).not.toHaveBeenCalled();
    } finally {
      await reopened.close();
    }
  } finally {
    inspectSpy.mockRestore();
    scanConvs.mockRestore();
    scanEntries.mockRestore();
    await cold.close();
  }
});

test("private approval overrides stay strictly in host.sqlite and never enter durable.sqlite", async () => {
  const path = database();
  const store = await AgentStore.open(path);
  try {
    const { job } = store.createJob(input);
    await store.ensureHomeConversation(job.id, 2);
    const proposal = { callId: "review", tool: "propose_draft", input: JSON.stringify({ draft: { title: "Original", body: "Proposal" } }) };
    const override = JSON.stringify({ draft: { title: "Accepted", body: "Private override" } });
    store.parkApproval(job.id, 30, proposal, undefined, 5);
    store.setApprovalDecision(
      job.id,
      { callId: proposal.callId, tool: proposal.tool, allow: true, approver: "owner", at: 6 },
      { state: "queued", pending: null, question: null, updatedAt: 6 },
      override,
    );

    const secret = store.createJob({ ...input, clientId: "two" }).job;
    await store.ensureHomeConversation(secret.id, 7);
    const memory = { callId: "new", signalCallId: "signal", tool: "personal_memory", input: JSON.stringify({ text: "Secret proposal" }) };
    store.parkApproval(secret.id, 31, memory, '{"action":"save"}', 7);
    store.setApprovalDecision(
      secret.id,
      { callId: memory.callId, tool: memory.tool, allow: true, approver: "owner", at: 8 },
      { state: "queued", pending: null, question: null, updatedAt: 8 },
    );
    await store.close();

    const cold = await AgentStore.open(path);
    try {
      expect(cold.getApprovalWake(job.id)?.pending).toEqual({ ...proposal, input: override });
      expect(cold.getApprovalWake(secret.id)?.pending).toEqual(memory);
      for (const id of [job.id, secret.id]) {
        cold.updateJob(id, { pendingTaskId: null, updatedAt: 9 });
        expect(cold.getApprovalWake(id)).toBeUndefined();
      }
    } finally {
      await cold.close();
    }

    using raw = new DatabaseSync(join(path, "..", "agent", "durable.sqlite"), { readOnly: true });
    expect(
      raw.prepare("select count(*) as n from entries where instr(record,'Private override') or instr(record,'Secret proposal')").get()?.n,
    ).toBe(0);
    expect(
      raw
        .prepare("select count(*) as n from document_revisions where instr(content,'Private override') or instr(content,'Secret proposal')")
        .get()?.n,
    ).toBe(0);
  } finally {
    await store.close();
  }
});

test("private memory tool calls and results remain redacted in calls.view and calls.entries", async () => {
  const root = join(database(), "..");
  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  onTestFinished(async () => {
    await store.close();
    storage.close();
  });
  const config = Config({});
  const { meter } = memoryQuota(() => 10000).register(agentMeter(config));
  const getSandbox = () => undefined;
  const { provider, runner } = agentProvider({
    city,
    store,
    storage,
    config,
    meter,
    getSandbox,
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    keys: new KeyState("test"),
    is: () => true,
    completer: {
      provider: "Mock",
      model: "test",
      chat: async () => ({ text: "", model: "test", tokens: 0, cut: false }),
    },
  });
  onTestFinished(() => runner.dispose());
  const { job } = store.createJob({ city, asker: owner, owner, ask: "Remember secret", slot: "main", think: false, now: 1 });
  const convId = await store.ensureHomeConversation(job.id, 1);
  if (!convId) throw new Error("Missing conversation");
  await store.runtime.harness.commit(async (tx) => {
    await tx.appendEntry(AssistantEntry, convId, {
      model: [
        {
          role: "assistant",
          provider: "openai",
          api: "openai-completions",
          model: "mock",
          timestamp: 2,
          stopReason: "toolUse",
          usage: {
            input: 1,
            output: 1,
            totalTokens: 2,
            cacheRead: 0,
            cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          content: [{ type: "toolCall", id: "mem1", name: "pol_personal_memory", arguments: { text: "Top secret diary" } }],
        },
      ],
    });
    await tx.appendEntry(ToolResultEntry, convId, {
      data: { diagnostics: [] },
      model: [
        {
          role: "toolResult",
          toolCallId: "mem1",
          toolName: "pol_personal_memory",
          isError: false,
          timestamp: 3,
          content: [{ type: "text", text: JSON.stringify({ ok: true, secret: "Top secret result" }) }],
        },
      ],
    });
  }, ctx);
  store.finishJob(job.id, { state: "done", steps: 1, tokens: 2, verified: true }, 4, { text: "Saved." });

  const view = await provider.call("view", { job: job.id }, { asker: owner, to: city });
  const page = await provider.call("entries", { job: job.id }, { asker: owner, to: city });
  expect(JSON.stringify(view)).not.toMatch(/Top secret diary|Top secret result/);
  expect(JSON.stringify(page)).not.toMatch(/Top secret diary|Top secret result/);
});

test("metadata and execution commits share the Pi allocator", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const { job } = store.createJob(input);
    const harness = store.runtime.harness;
    const home = await store.ensureHomeConversation(job.id, 1);
    if (!home) throw new Error("Missing home.");
    const entry = await harness.commit(async (tx) => {
      const result = await tx.appendEntry(home, { kind: "note", data: "only in the transcript" });
      return result;
    }, ctx);
    const storage = await store.openDurableStorage();
    expect((await storage.entry(home, entry.id, ctx))?.entry).toEqual(entry);
    expect(await harness.snapshot(PolSessionMetaDoc, home, ctx)).toMatchObject({ jobId: job.id });
  } finally {
    await store.close();
  }
});

test("independent memory databases use native ordered receipts and reject invalid requests", async () => {
  const a = await AgentStore.open(":memory:");
  const b = await AgentStore.open(":memory:");
  try {
    const { job } = a.createJob(input);
    expect(b.getJob(job.id)).toBeUndefined();
    const db = await b.openDurableStorage();
    const create = async () => [{ type: "conversation" as const, value: { id: await db.mintId<ConversationId>() } }];
    const first = await create();
    const receipts: number[][] = [];
    const result = await db.commit([first, await create(), first], (i, seq) => receipts.push([i, seq]), ctx);
    expect(result).toMatchObject({ kind: "refused", stored: 2 });
    expect(receipts.map(([i]) => i)).toEqual([0, 1]);
    expect(receipts[0]![1]! + 1).toBe(receipts[1]![1]);
    await expect(db.scanEntries({ conversationId: await db.mintId<ConversationId>() }, 10, undefined, ctx)).rejects.toBeInstanceOf(
      StorageRequestError,
    );
  } finally {
    await a.close();
    await b.close();
  }
});

test.each([
  "answer",
  "retry",
  "resume",
  "result",
  "resultLive",
  "resultQueued",
  "resultShort",
  "child",
  "beforeApproval",
  "named",
  "sequential",
  "unsafe",
  "wait",
  "decision",
  "signal",
  "steers",
  "stop",
  "skip",
])(
  "process death at %s preserves the committed turn without repeating work",
  async (stage) => {
    const root = join(database(), "..");
    const invoke = (action: string) => {
      const child = spawnSync(process.execPath, [join(import.meta.dirname, "fixtures", "interrupt.ts"), root, stage, action], {
        encoding: "utf8",
        timeout: 20000,
      });
      if (action === "interrupt") {
        expect(child.signal, child.stderr).toBe("SIGKILL");
        return;
      }
      expect(child.status, child.stderr).toBe(0);
      return JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "");
    };
    invoke("interrupt");
    if (stage === "retry") {
      const disk = await AgentStore.open(agentDbPath(root));
      const id = [...disk.runtime.interrupted.keys()][0]!;
      const now = Date.now();
      disk.updateJob(id, { state: "queued", capacityAttempts: 1, retryAt: now, updatedAt: now });
      await disk.close();
    }
    const result = invoke(["wait", "beforeApproval", "sequential"].includes(stage) ? "approve" : "resume");
    const approved = [
      "result",
      "resultLive",
      "resultQueued",
      "resultShort",
      "beforeApproval",
      "sequential",
      "wait",
      "decision",
      "signal",
      "steers",
    ].includes(stage);
    const stopped = stage === "stop" || stage === "skip" || stage === "unsafe";
    expect(result.state).toBe(stopped ? "stopped" : "done");
    if (stage === "named")
      expect(result.results).toMatchObject([
        [
          { bot: "reader", name: "Reader", status: "completed" },
          { bot: "reviewer", name: "Reviewer", status: "completed" },
        ],
      ]);
    if (stage === "resultShort") expect(result.messages).toEqual(["Reading."]);
    if (!stopped) expect(result.text).toBe(["answer", "retry", "resume"].includes(stage) ? "Already answered." : "Combined.");
    if (["answer", "retry"].includes(stage)) {
      expect(result.entries.filter((e: { kind: string }) => e.kind === "assistant")).toHaveLength(1);
      expect(result.entries.filter((e: { kind: string }) => e.kind === "user")).toHaveLength(1);
    }
    expect(result.queued).toEqual(stage === "retry" ? [0] : []);
    expect(invoke("resume")).toEqual({ ...result, queued: [] });
    if (stage === "unsafe") {
      expect(readFileSync(join(root, "receipts"), "utf8")).toBe("written\n");
    }
    if (stage === "sequential") {
      expect(result.plan).toHaveLength(1);
      expect(result.entries.filter((e: { kind: string }) => e.kind === "tool_result")).toHaveLength(2);
    }
    expect(readFileSync(join(root, "calls"), "utf8").trim().split("\n")).toEqual(
      stage === "resume"
        ? ["request", "request"]
        : stage === "resultQueued"
          ? ["request", "summary", "Please assist.|Later"]
          : stage === "steers"
            ? ["request", "Please assist.|Again", "Please assist.|Again|Again|Later"]
            : stage === "child" || stage === "named"
              ? ["request", "child", "child", "summary"]
              : approved || stage === "resultShort"
                ? ["request", "summary"]
                : ["request"],
    );
  },
  70000,
);
