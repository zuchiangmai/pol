import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { type ConversationId, createSession, defineDocFamily, type JsonObject, StorageRequestError } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, onTestFinished, test, vi } from "vitest";
import { createControl, ThreadDoc } from "../src/pi-control.ts";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";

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
    expect(cold.eventsAfter(job.id, 0)).toHaveLength(1);
    const storage = await cold.openDurableStorage();
    expect((await storage.scanConversations({}, 20, undefined, ctx)).items).toHaveLength(1);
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
  b.appendEvent(job.id, "done", {}, 2);
  await b.close();
  const cold = await AgentStore.open(path);
  try {
    expect(cold.eventsAfter(job.id, 1).map((e) => e.kind)).toEqual(["done"]);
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
  store.close = async (ctx) => {
    notify();
    await promise;
    return close(ctx);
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

test("metadata and execution commits share the Pi allocator", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const { job } = store.createJob(input);
    const harness = store.runtime.harness;
    const home = await store.homeConversation(job.id);
    if (!home) throw new Error("Missing home.");
    const entry = await harness.commit(async (tx) => {
      const result = await tx.appendEntry(home, { kind: "note", data: "only in the transcript" });
      store.appendEvent(job.id, "done", {}, 2);
      return result;
    }, ctx);
    const storage = await store.openDurableStorage();
    expect((await storage.entry(home, entry.id, ctx))?.entry).toEqual(entry);
    expect(store.eventsAfter(job.id, 0).map((e) => e.kind)).toEqual(["user", "done"]);
    expect(await harness.snapshot(ThreadDoc, home, ctx)).toMatchObject({ key: job.id });
  } finally {
    await store.close();
  }
});
test("a paged Pi history resolves all delivery references without a separate read per entry", async () => {
  const path = database();
  const store = await AgentStore.open(path);
  const { job } = store.createJob(input);
  const deliveries = Array.from({ length: 140 }, (_, i) => ({
    id: String(i),
    kind: "report" as const,
    title: "Revision",
    summary: "Ready",
    body: `Content ${i}`,
    createdAt: 2 + i,
  }));
  try {
    store.transaction(() => {
      for (const item of deliveries) store.addDeliverable(job.id, item, item.createdAt);
      store.saveCheckpointState(job.id, 1, { plan: [], deliverables: deliveries, workspaceArchive: false });
    });
    await store.persist();
    const storage = await store.openDurableStorage();
    const read = vi.spyOn(storage, "entry");
    const pages = vi.spyOn(storage, "scanEntries");
    const projection = createControl(storage, store.runtime.harness);
    await projection.load();
    expect(read.mock.calls.length).toBe(0);
    expect(pages.mock.calls.length).toBe(2);
  } finally {
    await store.close();
  }
  const restored = await AgentStore.open(path);
  try {
    expect(restored.getJob(job.id)?.deliverables).toEqual(deliveries);
    expect(restored.getCheckpointState(job.id, 1)?.deliverables).toEqual(deliveries);
    expect(restored.eventsAfter(job.id, 128).map((e) => e.seq)).toEqual(Array.from({ length: 13 }, (_, i) => 129 + i));
  } finally {
    await restored.close();
  }
});

test.each(["another conversation", "another event kind"])("a display reference cannot read from %s", async (source) => {
  const path = database();
  const store = await AgentStore.open(path);
  try {
    const { job } = store.createJob(input);
    const other = store.createJob({ ...input, asker: "peer", clientId: "two", ask: "Private" }).job;
    store.savePlan(job.id, [], 3);
    await store.persist();
    const home = await store.homeConversation(job.id);
    const peer = await store.homeConversation(other.id);
    if (!home || !peer) throw new Error("Missing conversation.");
    await store.runtime.harness.commit(async (tx) => {
      const ref = await tx.latestEntryId(source === "another conversation" ? peer : home);
      if (!ref) throw new Error("Missing entry.");
      const doc = await tx.doc(ThreadDoc, home);
      const state = doc.state as JsonObject;
      (state.job as JsonObject).ask = ref;
    }, ctx);
  } finally {
    await store.close();
  }
  await expect(AgentStore.open(path).then((next) => next.close())).rejects.toThrow("Invalid Pi job reference.");
});

async function previousJob(broken?: string) {
  const path = database();
  mkdirSync(join(path, "..", "agent"), { recursive: true });
  const storage = await openNodeSqliteStorage(join(path, "..", "agent", "durable.sqlite"));
  const session = createSession(storage);
  const legacy = defineDocFamily<JsonObject, null>({
    kind: "pol.job",
    scope: "session",
    version: 1,
    family: true,
    initial: () => ({}),
    checkpointWhen: () => true,
  });
  const { home, archive, second } = await session.commit(async (tx) => {
    const archive = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
    const home = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
    if (broken !== "metadata") {
      const meta = await tx.doc(PolSessionMetaDoc, home);
      meta.jobId = broken === "job" ? "another" : "old";
      meta.city = broken === "city" ? "second" : input.city;
      meta.owner = broken === "owner" ? "another" : "owner";
      meta.asker = broken === "asker" ? "another" : input.asker;
    }
    const prompt = await tx.appendEntry(archive, { kind: "pol.job.event", data: { seq: 1, kind: "user", payload: { text: "Hi" }, at: 1 } });
    const doc = await tx.doc(legacy, "old", null);
    doc.timeline = archive;
    doc.state = {
      job: {
        ...input,
        id: "old",
        owner: "owner",
        conversationId: broken === "conversation" ? 927 : home,
        state: "done",
        ask: prompt.id,
        deliverables: [],
      },
      clients: [],
      checkpoints: [],
      restoreSeq: 0,
      approvalSeq: 0,
      seq: 1,
    };
    const second = broken === "interrupted" ? (await tx.createConversation({ ownership: { kind: "ownerless" } })).id : undefined;
    if (broken === "shared archive" || second) {
      const next = await tx.doc(legacy, "second", null);
      const log = second ? (await tx.createConversation({ ownership: { kind: "ownerless" } })).id : archive;
      if (second) await tx.appendEntry(log, { kind: "pol.job.event", data: { seq: 1, kind: "user", payload: { text: "Replay" }, at: 1 } });
      next.timeline = log;
      next.state = {
        job: {
          ...input,
          id: "second",
          owner: "another",
          state: "queued",
          ask: "Replay",
          deliverables: [],
          ...(second ? { conversationId: second } : {}),
        },
        clients: [],
        checkpoints: [],
        restoreSeq: 0,
        approvalSeq: 0,
        seq: 1,
      };
    }
    return { home, archive, second };
  }, ctx);
  await session.close(ctx);
  return { path, home, archive, second };
}

test.each(["owner", "asker", "city", "job", "metadata", "conversation", "shared archive"])(
  "legacy Pi refuses invalid %s before retiring its job",
  async (broken) => {
    const { path, home } = await previousJob(broken);
    await expect(AgentStore.open(path).then((store) => store.close())).rejects.toThrow();
    const storage = await openNodeSqliteStorage(join(path, "..", "agent", "durable.sqlite"));
    try {
      expect(await storage.findDocument({ kind: "pol.job", key: "old", scope: { kind: "session" } }, "current", ctx)).toBeDefined();
      expect(
        await storage.findDocument({ kind: "pol.thread", scope: { kind: "conversation", conversationId: home } }, "current", ctx),
      ).toBeUndefined();
    } finally {
      await storage.close(ctx);
    }
  },
);

test("a partially migrated Pi ledger resumes from the first unbound conversation", async () => {
  const { path, home, second } = await previousJob("interrupted");
  if (!second) throw new Error("Expected second conversation.");
  await expect(AgentStore.open(path).then((store) => store.close())).rejects.toThrow(/legacy Pi conversation/);
  const pi = createSession(await openNodeSqliteStorage(join(path, "..", "agent", "durable.sqlite")));
  try {
    expect((await pi.snapshot(ThreadDoc, home, ctx))?.key).toBe("old");
    expect(await pi.snapshot(ThreadDoc, second, ctx)).toBeUndefined();
    await pi.commit(async (tx) => {
      Object.assign(await tx.doc(PolSessionMetaDoc, second), { city: input.city, jobId: "second", owner: "another", asker: input.asker });
    }, ctx);
  } finally {
    await pi.close(ctx);
  }
  const store = await AgentStore.open(path);
  try {
    expect(await store.homeConversation("old")).toBe(home);
    expect(await store.homeConversation("second")).toBe(second);
    expect(store.eventsAfter("old", 0)).toHaveLength(1);
    expect(store.eventsAfter("second", 0)).toHaveLength(1);
  } finally {
    await store.close();
  }
});

test("the previous Pi timeline is archived once and further events use the live conversation", async () => {
  const { path, home, archive } = await previousJob();
  const store = await AgentStore.open(path);
  try {
    using host = new DatabaseSync(path, { readOnly: true });
    expect(host.prepare("select city from agent_history_reset").all()).toEqual([{ city: input.city }]);
    expect(await store.homeConversation("old")).toBe(home);
    expect(store.getJob("old")?.ask).toBe("Hi");
    store.appendEvent("old", "done", {}, 2);
    await store.persist();
    const db = await store.openDurableStorage();
    expect((await db.scanEntries({ conversationId: archive }, 10, undefined, ctx)).items).toHaveLength(1);
    expect((await db.scanEntries({ conversationId: home }, 10, undefined, ctx)).items).toHaveLength(1);
    expect(await db.findDocument({ kind: "pol.job", key: "old", scope: { kind: "session" } }, "current", ctx)).toBeUndefined();
  } finally {
    await store.close();
  }
  const cold = await AgentStore.open(path);
  try {
    expect(cold.eventsAfter("old", 0).map((e) => e.kind)).toEqual(["user", "done"]);
  } finally {
    await cold.close();
  }
  const backup = join(path, "..", "agent", "migrations", "pi-native-v1");
  const restored = database();
  for (const file of ["host.sqlite", "agent/durable.sqlite"]) {
    expect(statSync(join(backup, file)).mode & 0o777).toBe(0o600);
    cpSync(join(backup, file), join(restored, "..", file));
  }
  const copy = await AgentStore.open(restored);
  try {
    expect(await copy.homeConversation("old")).toBe(home);
    expect(copy.getJob("old")).toMatchObject({ state: "done", ask: "Hi" });
    expect(copy.eventsAfter("old", 0).map((e) => e.kind)).toEqual(["user"]);
  } finally {
    await copy.close();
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
  "missing",
  "shown",
  "result",
  "resultLive",
  "resultQueued",
  "resultShort",
  "resultShown",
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
      "resultShown",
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
    if (stage.startsWith("result")) {
      expect(result.events.filter((kind: string) => kind === "tool_result")).toHaveLength(1);
      expect(result.events.filter((kind: string) => kind === "assistant")).toHaveLength(stage === "resultQueued" ? 2 : 1);
    }
    if (!stopped)
      expect(result.text).toBe(["answer", "missing", "shown", "retry", "resume"].includes(stage) ? "Already answered." : "Combined.");
    if (["answer", "missing", "shown", "retry"].includes(stage)) {
      expect(result.events.filter((kind: string) => kind === "assistant")).toHaveLength(1);
      expect(result.events.filter((kind: string) => kind === "user")).toHaveLength(1);
    }
    expect(result.events.filter((kind: string) => kind === "approval_req")).toHaveLength(
      approved || stage === "stop" || stage === "skip" ? 1 : 0,
    );
    expect(result.events.filter((kind: string) => kind === "approval_res")).toHaveLength(approved || stage === "skip" ? 1 : 0);
    expect(result.queued).toEqual(stage === "retry" ? [0] : []);
    expect(invoke("resume")).toEqual({ ...result, queued: [] });
    if (stage === "unsafe") {
      expect(result.events).not.toContain("tool_call");
      expect(readFileSync(join(root, "receipts"), "utf8")).toBe("written\n");
    }
    if (stage === "sequential") {
      expect(result.events.filter((kind: string) => kind === "plan")).toHaveLength(1);
      expect(result.events.filter((kind: string) => kind === "tool_result")).toHaveLength(2);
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
