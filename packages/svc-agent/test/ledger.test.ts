import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AssistantEntry, type ConversationId, type DocumentId, type EntryId, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import { expect, test } from "vitest";
import { DisplayEntry, ThreadDoc } from "../src/pi-control.ts";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { AgentStore, agentDbPath, type DeliverableItem, type PlanStepItem } from "../src/store.ts";

async function inspectJob(store: AgentStore, key: string) {
  const pi = await store.openDurableStorage();
  const timeline = await store.homeConversation(key);
  if (!timeline) throw new Error("No Pi conversation.");
  const record = await pi.findDocument(
    { kind: ThreadDoc.definition.kind, scope: { kind: "conversation", conversationId: timeline } },
    "current",
    BACKGROUND_CONTEXT,
  );
  const doc = record && (await pi.document(record.id, "current", BACKGROUND_CONTEXT))?.value;
  if (!doc) throw new Error("No Pi job document.");

  const entries = (await pi.scanEntries({ conversationId: timeline, order: "ascending" }, 64, undefined, BACKGROUND_CONTEXT)).items;
  expect(entries.every((e) => DisplayEntry.is(e) && !e.model)).toBe(true);
  const state = doc.state as { job: Record<string, unknown>; checkpoints: unknown[]; approvalInput?: string; approvalSeq: number };
  return { state, entries, job: state.job };
}

const start = { city: "city", asker: "owner", ask: "First ask", slot: "main", think: false, now: 1 };
const input = { kind: "post_article", body: { blocks: [{ text: "Native draft" }] } };

test("Pi is the sole assistant and tool input ledger across restart, restore and cursor reads", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-ledger-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = agentDbPath(dir);
  const store = await AgentStore.open(path);
  onTestFinished(() => store.close());
  const { job } = store.createJob(start);
  const pi = await store.openDurableStorage();
  const conversationId = await pi.mintId<ConversationId>();
  const id = await pi.mintId<DocumentId>();
  const userId = await pi.mintId<EntryId>();
  const entryId = await pi.mintId<EntryId>();
  const resultId = await pi.mintId<EntryId>();
  const textRef = { conversationId, entryId };
  await pi.commit(
    [
      [
        { type: "conversation", value: { id: conversationId } },
        {
          type: "document.create",
          record: {
            id,
            scope: { kind: "conversation", conversationId },
            kind: PolSessionMetaDoc.definition.kind,
            history: "latest",
            fork: "current",
          },
          content: { kind: "base", version: 1, value: { jobId: job.id, city: job.city, owner: job.owner, asker: job.asker } },
        },
        {
          type: "entry",
          value: { id: userId, conversationId, kind: UserEntry.kind, model: [{ role: "user", content: start.ask, timestamp: 1 }] },
        },
        {
          type: "entry",
          value: {
            id: entryId,
            conversationId,
            kind: AssistantEntry.kind,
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
                content: [
                  { type: "text", text: "Native answer" },
                  { type: "toolCall", name: "deliver_draft", id: "draft", arguments: input },
                  { type: "toolCall", name: "pol_personal_memory", id: "mem", arguments: { text: "Private" } },
                ],
              },
            ],
          },
        },
        {
          type: "entry",
          value: {
            id: resultId,
            conversationId,
            kind: ToolResultEntry.kind,
            model: [
              {
                role: "toolResult",
                toolCallId: "draft",
                toolName: "deliver_draft",
                isError: false,
                timestamp: 4,
                content: [
                  { type: "text", text: JSON.stringify({ title: "Native result" }) },
                  { type: "text", text: "<harness>private diagnostics</harness>" },
                ],
              },
            ],
            data: { diagnostics: [{ severity: "info", message: "private diagnostics" }] },
          },
        },
      ],
    ],
    () => {},
    BACKGROUND_CONTEXT,
  );
  const ref = { durableConversation: conversationId, entryId };
  store.appendEvent(job.id, "assistant", { text: "Legacy answer", entryId: "untrusted" }, 2);
  store.appendEvent(job.id, "assistant", ref, 3);
  store.appendEvent(job.id, "tool_call", { ...ref, tool: "deliver_draft", callId: "draft" }, 4);
  store.appendEvent(job.id, "tool_call", { ...ref, tool: "pol_personal_memory", callId: "mem" }, 5);
  store.appendEvent(job.id, "tool_result", { ...ref, entryId: resultId, tool: "deliver_draft", callId: "draft", published: true }, 6);
  store.saveCheckpointState(job.id, 1, { plan: [], deliverables: [], textRef, workspaceArchive: false });
  store.updateJob(job.id, { text: textRef, conversationId, updatedAt: 6 });
  const raw = new DatabaseSync(path, { readOnly: true });
  try {
    expect(
      raw
        .prepare(
          "select name from sqlite_schema where name in ('agent_jobs','agent_events','agent_checkpoint_states','agent_client_requests','agent_pending_bot_restores','agent_turn_envelopes')",
        )
        .all(),
    ).toEqual([]);
    const persisted = await inspectJob(store, job.id);
    expect(persisted.job.ask).toBe(persisted.entries[0]?.id);
    expect(persisted.job.textRef).toEqual(textRef);
    expect(JSON.stringify(persisted)).not.toMatch(/Native answer|Native draft|Native result|Private/);
  } finally {
    raw.close();
  }
  await store.close();

  const cold = await AgentStore.open(path);
  onTestFinished(() => cold.close());
  const current = cold.getJob(job.id);
  if (!current) throw new Error("Missing job");
  const result = await cold.transcript(current);
  expect(result.job).toMatchObject({ ask: start.ask, text: "Native answer" });
  expect(result.job).not.toHaveProperty("textRef");
  expect(result.events.map((event) => JSON.parse(event.data))).toEqual([
    expect.objectContaining({ text: start.ask }),
    { text: "Legacy answer", entryId: "untrusted" },
    { text: "Native answer", entryId },
    { tool: "deliver_draft", callId: "draft", input },
    { tool: "pol_personal_memory", callId: "mem", input: {} },
    { tool: "deliver_draft", callId: "draft", result: { title: "Native result" } },
  ]);
  expect((await cold.transcript(current, 2)).events.map((e) => [e.seq, e.at])).toEqual([
    [3, 3],
    [4, 4],
    [5, 5],
    [6, 6],
  ]);
  expect(await cold.draftAttempts(job.id)).toEqual([result.events[3]]);
  cold.appendEvent(job.id, "routine", {}, 7);
  expect(await cold.draftAttempts(job.id)).toEqual([]);
  cold.updateJob(job.id, { text: "Pol answer", updatedAt: 8 });
  expect(cold.getJob(job.id)).not.toHaveProperty("textRef");
  const snapshot = cold.getCheckpointState(job.id, 1);
  expect(snapshot?.textRef).toEqual(textRef);
  cold.updateJob(job.id, { text: snapshot?.textRef ?? null, conversationId: null, updatedAt: 9 });
  const restored = cold.getJob(job.id);
  if (!restored) throw new Error("Missing restored job");
  expect((await cold.transcript(restored, 6)).job.text).toEqual("Native answer");

  const { job: peer } = cold.createJob(start);
  cold.appendEvent(peer.id, "assistant", ref, 9);
  await expect(cold.transcript(peer)).rejects.toThrow(/Conversation unavailable/);
  await expect(cold.transcript({ ...current, owner: "other" })).rejects.toThrow(/Conversation unavailable/);
  const wrong = { conversationId, entryId: userId };
  expect((await cold.transcript({ ...current, textRef: wrong }, 6)).job.text).toBe("Native answer");
  cold.updateJob(job.id, { text: wrong, updatedAt: 9 });
  await expect(cold.transcript(current, 6)).rejects.toThrow(/Assistant reply unavailable/);
  cold.updateJob(job.id, { text: textRef, updatedAt: 9 });
  cold.appendEvent(job.id, "tool_result", { ...ref, entryId: resultId, tool: "different", callId: "draft" }, 10);
  await expect(cold.transcript(current, 7)).rejects.toThrow(/Tool result unavailable/);
  cold.appendEvent(job.id, "assistant", { ...ref, entryId: "123" }, 11);
  await expect(cold.transcript(current, 8)).rejects.toThrow(/Invalid conversation reference/);
});

test("observers see only committed changes to their job and unsubscribe synchronously", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const { job } = store.createJob(start);
    const { job: peer } = store.createJob(start);
    await store.persist();
    const seen: number[] = [];
    const off = store.onChange(job.id, () => seen.push(store.eventsAfter(job.id, 0).length));
    store.transaction(() => {
      store.updateJob(job.id, { state: "running", updatedAt: 2 });
      store.appendEvent(job.id, "assistant", { text: "Pol" }, 3);
      expect(seen).toEqual([]);
    });
    await store.persist();
    expect(seen).toEqual([2]);
    expect(() =>
      store.transaction(() => {
        store.appendEvent(job.id, "error", {}, 4);
        throw new Error("rollback");
      }),
    ).toThrow("rollback");
    store.notifyChange(peer.id);
    store.notifyChange(job.id);
    store.updateJob(job.id, { state: "done", updatedAt: 5 });
    await store.persist();
    off();
    store.appendEvent(job.id, "done", {}, 6);
    expect(seen).toEqual([2, 2, 2]);
  } finally {
    await store.close();
  }
});

test("approval, plan and deliveries survive a cold restore from job-local event references", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "pol-control-ledger-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = agentDbPath(dir);
  const legacy = await AgentStore.open(path);
  const plan: PlanStepItem[] = [{ title: "Design a poster", status: "done" }];
  const item: DeliverableItem = {
    id: "poster",
    kind: "report",
    title: "First version",
    summary: "Ready",
    body: "Unique result",
    createdAt: 2,
  };
  const previous = legacy.createJob({ ...start, plan, deliverables: [item] }).job;
  const pending = { callId: "owner", tool: "ask_owner", input: JSON.stringify({ prompt: "Accept?", options: ["Yes"] }) };
  const question = { callId: "owner", prompt: "Accept?", options: ["Yes"] };
  legacy.appendEvent(previous.id, "approval_req", { ...pending, question }, 2);
  legacy.updateJob(previous.id, { state: "waiting_approval", pending, question, updatedAt: 2 });
  legacy.saveCheckpointState(previous.id, 1, { plan, deliverables: [item], workspaceArchive: true });
  await legacy.close();
  const store = await AgentStore.open(path);
  onTestFinished(() => store.close());
  expect(store.getJob(previous.id)).toMatchObject({ plan, deliverables: [item], pending, question });
  expect(store.activeApproval(previous.id)).toMatchObject({ pending, decision: undefined });
  store.appendEvent(previous.id, "approval_res", { callId: pending.callId, allow: true }, 3);
  expect(store.activeApproval(previous.id)).toMatchObject({ pending, decision: { allow: true } });
  store.appendEvent(previous.id, "done", {}, 3);
  expect(store.activeApproval(previous.id)).toBeUndefined();
  expect(store.getCheckpointState(previous.id, 1)).toMatchObject({ plan, deliverables: [item] });
  const { job } = store.createJob(start);
  store.savePlan(job.id, plan, 2);
  store.addDeliverable(job.id, item, 3);
  store.saveCheckpointState(job.id, 1, { plan, deliverables: [item], workspaceArchive: false, workspaceSeq: null });
  store.parkApproval(job.id, 11, pending, undefined, 4);
  expect(JSON.parse(store.eventsAfter(job.id, 3)[0]?.data ?? "{}")).toEqual({ ...pending, question });
  const persisted = await inspectJob(store, job.id);
  expect(persisted.entries[3]?.data).toMatchObject({ payload: pending });
  expect(store.getJob(job.id)).toMatchObject({
    state: "waiting_approval",
    pendingTaskId: 11,
    pending,
    question,
    plan,
    deliverables: [item],
  });
  expect(persisted.state.approvalSeq).toBe(4);
  expect(persisted.job).toMatchObject({
    pending: persisted.entries[3]?.id,
    plan: persisted.entries[1]?.id,
    deliverables: [persisted.entries[2]?.id],
  });
  expect(JSON.stringify(persisted.state.checkpoints)).not.toMatch(/Design a poster|Unique result/);
  const privateJob = store.createJob(start).job;
  const secret = { callId: "mem", signalCallId: "signal", tool: "personal_memory", input: JSON.stringify({ text: "Private contents" }) };
  store.parkApproval(privateJob.id, 12, secret, undefined, 5);
  expect(JSON.stringify(store.eventsAfter(privateJob.id, 0))).not.toContain("Private contents");
  await store.close();
  const cold = await AgentStore.open(path);
  onTestFinished(() => cold.close());
  expect(cold.getJob(privateJob.id)?.pending).toEqual(secret);
  expect(cold.getJob(job.id)).toMatchObject({ pending, question, plan, deliverables: [item] });
  cold.updateJob(job.id, { pending: null, question: null, state: "running", updatedAt: 6 });
  expect(cold.getJob(job.id)?.pending).toBeUndefined();
  expect(cold.getJob(job.id)?.question).toBeUndefined();
  cold.addDeliverable(job.id, { ...item, id: "second", body: "New result" }, 7);
  cold.savePlan(job.id, [], 8);
  const snapshot = cold.getCheckpointState(job.id, 1);
  if (!snapshot) throw new Error("Missing checkpoint");
  expect(snapshot).toMatchObject({ plan, deliverables: [item] });
  cold.updateJob(job.id, { plan: snapshot.plan, deliverables: snapshot.deliverables, updatedAt: 9 });
  expect(cold.getJob(job.id)).toMatchObject({ plan, deliverables: [item] });
  expect((await inspectJob(cold, job.id)).job).toMatchObject({ plan: persisted.entries[1]?.id, deliverables: [persisted.entries[2]?.id] });
});

test("an accepted override is scoped to the native wait until wake, while ordinary history keeps the proposed input", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "pol-approval-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = agentDbPath(dir);
  const store = await AgentStore.open(path);
  onTestFinished(() => store.close());
  const { job } = store.createJob(start);
  const draft = { title: "Original", body: "Proposal" };
  const proposal = { callId: "review", tool: "propose_draft", input: JSON.stringify({ draft }) };
  const override = JSON.stringify({ draft: { title: "Accepted", body: "Private override" } });
  store.appendEvent(job.id, "done", {}, 2);
  store.updateJob(job.id, { ask: "Follow up", updatedAt: 3 });
  store.appendEvent(job.id, "user", { text: "Follow up" }, 3);
  store.appendEvent(job.id, "user", { text: "Separate input" }, 4);
  store.parkApproval(job.id, 30, proposal, undefined, 5);
  store.appendEvent(job.id, "approval_res", { callId: proposal.callId, tool: proposal.tool, allow: true }, 6);
  store.updateJob(job.id, { state: "queued", pending: null, approvalInput: override, updatedAt: 6 });
  const secret = store.createJob(start).job;
  const memory = { callId: "new", signalCallId: "signal", tool: "personal_memory", input: JSON.stringify({ text: "Secret proposal" }) };
  store.parkApproval(secret.id, 31, memory, '{"action":"save"}', 7);
  store.appendEvent(secret.id, "approval_res", { callId: memory.callId, tool: memory.tool, allow: true }, 8);
  store.updateJob(secret.id, { state: "queued", pending: null, updatedAt: 8 });
  await store.close();
  const cold = await AgentStore.open(path);
  onTestFinished(() => cold.close());
  const persisted = await inspectJob(cold, job.id);
  expect(persisted.job.ask).toBe(persisted.entries[2]?.id);
  expect(cold.getJob(job.id)?.ask).toBe("Follow up");
  expect(cold.activeApproval(job.id)?.decision).toMatchObject({ allow: true, callId: proposal.callId });
  expect(JSON.parse(cold.eventsAfter(job.id, 4)[0]?.data ?? "{}")).toEqual({ ...proposal, draft });
  expect(cold.activeApproval(job.id)?.pending).toEqual({ ...proposal, input: override });
  expect(cold.activeApproval(secret.id)?.pending).toEqual(memory);
  for (const id of [job.id, secret.id]) {
    expect(JSON.stringify(cold.eventsAfter(id, 0))).not.toMatch(/Private override|Secret proposal/);
    expect(cold.getJob(id)?.pending).toBeUndefined();
    cold.updateJob(id, { pendingTaskId: null, updatedAt: 9 });
    expect(cold.activeApproval(id)).toBeUndefined();
    expect((await inspectJob(cold, id)).state.approvalInput).toBeUndefined();
  }
  using raw = new DatabaseSync(join(dir, "agent", "durable.sqlite"), { readOnly: true });
  expect(
    raw
      .prepare("select count(*) as n from document_revisions where instr(content,'Private override') or instr(content,'Secret proposal')")
      .get()?.n,
  ).toBe(0);
});

test("a second approval cannot inherit a private decision from the first wait", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const { job } = store.createJob(start);
    store.parkApproval(job.id, 31, { callId: "one", tool: "personal_memory", input: '{"text":"Secret proposal"}' }, undefined, 1);
    store.appendEvent(job.id, "approval_res", { callId: "one", allow: true }, 2);
    store.updateJob(job.id, { pending: null, state: "queued", updatedAt: 3 });
    const next = { callId: "two", tool: "ask_owner", input: '{"prompt":"Confirm?"}' };
    store.parkApproval(job.id, 32, next, undefined, 4);
    expect(store.activeApproval(job.id)?.pending).toEqual(next);
    expect(JSON.stringify(store.eventsAfter(job.id, 0))).not.toContain("Secret proposal");
  } finally {
    await store.close();
  }
});

test("a crash between accepting and signalling wakes only the matching, unsettled native task", async () => {
  const store = await AgentStore.open(":memory:");
  try {
    const startApproval = () => {
      const { job } = store.createJob(start);
      store.parkApproval(job.id, 21, { callId: "review", signalCallId: "native", tool: "publish_city_notice", input: "{}" }, undefined, 2);
      store.updateJob(job.id, { state: "queued", pending: null, updatedAt: 3 });
      store.updateJob(job.id, { state: "running", updatedAt: 4 });
      return job.id;
    };
    const awaiting = startApproval();
    const settled = startApproval();
    const wrong = startApproval();
    const unrelated = startApproval();
    store.appendEvent(unrelated, "tool_call", { callId: "other", tool: "publish_city_archive" }, 4);
    for (const id of [awaiting, settled, wrong, unrelated]) {
      store.appendEvent(id, "approval_res", { callId: id === wrong ? "other" : "review", tool: "publish_city_notice", allow: true }, 5);
    }
    store.appendEvent(settled, "tool_result", { tool: "publish_city_notice", callId: "native" }, 6);
    store.recoverRunning(start.city, 7);
    expect(store.getJob(awaiting)).toMatchObject({ state: "queued", pendingTaskId: 21 });
    expect(store.activeApproval(awaiting)?.decision).toMatchObject({ allow: true, callId: "review" });
    expect(store.activeApproval(settled)).toBeUndefined();
    expect(store.activeApproval(wrong)).toBeUndefined();
    expect(store.getJob(wrong)?.state).toBe("stopped");
    expect(store.getJob(unrelated)).toMatchObject({ state: "stopped", stopReason: "interrupted" });
  } finally {
    await store.close();
  }
});

test("a single commit exposes the terminal event and job together and a new turn clears the reference", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "pol-outcome-"));
  const path = agentDbPath(dir);
  const store = await AgentStore.open(path);
  const raw = new DatabaseSync(path, { readOnly: true });
  onTestFinished(async () => {
    raw.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { job } = store.createJob(start);
  await store.persist();
  const changes: unknown[] = [];
  const unsubscribe = store.onChange(job.id, () => {
    const current = store.getJob(job.id);
    changes.push([current?.state, current?.stopReason, current?.error, store.eventsAfter(job.id, 0).at(-1)?.kind]);
  });
  store.finishJob(job.id, { state: "failed", word: "busy", error: "Interrupted" }, 2);
  await store.persist();
  unsubscribe();
  expect(changes).toEqual([["failed", "Interrupted", "Interrupted", "error"]]);
  const persisted = await inspectJob(store, job.id);
  expect(persisted.job).toMatchObject({ error: persisted.entries[1]?.id, stopReason: persisted.entries[1]?.id });
  store.updateJob(job.id, { state: "queued", updatedAt: 3 });
  expect(store.getJob(job.id)?.error).toBeUndefined();
  expect(store.getJob(job.id)?.stopReason).toBeUndefined();
  store.finishJob(job.id, { state: "stopped", reason: "Cancelled" }, 4);
  expect(store.getJob(job.id)).toMatchObject({ state: "stopped", stopReason: "Cancelled" });
});
