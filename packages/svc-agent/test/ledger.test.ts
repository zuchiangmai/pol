import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AssistantEntry, type ConversationId, type DocumentId, type EntryId, UserEntry } from "@earendil-works/pi-durable";
import { expect, test } from "vitest";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";

const start = { city: "city", asker: "owner", ask: "First ask", slot: "main", think: false, now: 1 };
const input = { kind: "post_article", body: { blocks: [{ text: "Native draft" }] } };

test("Pi is the sole assistant and tool input ledger across restart, restore and cursor reads", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-ledger-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = agentDbPath(dir);
  const store = new AgentStore(path);
  onTestFinished(() => store.close());
  const { job } = store.createJob(start);
  const pi = await store.openDurableStorage();
  const conversationId = await pi.mintId<ConversationId>();
  const id = await pi.mintId<DocumentId>();
  const userId = await pi.mintId<EntryId>();
  const entryId = await pi.mintId<EntryId>();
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
  store.saveCheckpointState(job.id, 1, { plan: [], deliverables: [], textRef, workspaceArchive: false });
  store.updateJob(job.id, { text: textRef, conversationId, updatedAt: 6 });
  const raw = new DatabaseSync(path, { readOnly: true });
  try {
    expect(raw.prepare("select ask, text from agent_jobs").get()).toEqual({ ask: "", text: null });
    const events = raw.prepare("select payload_json from agent_events").all();
    expect(JSON.stringify(events)).not.toMatch(/Native answer|Native draft|Private/);
    expect(JSON.stringify(raw.prepare("select snapshot_v2_json from agent_checkpoint_states").get())).not.toContain("Native answer");
  } finally {
    raw.close();
  }
  store.close();

  const cold = new AgentStore(path);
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
  ]);
  expect((await cold.transcript(current, 2)).events.map((e) => [e.seq, e.at])).toEqual([
    [3, 3],
    [4, 4],
    [5, 5],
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
  await expect(cold.transcript({ ...current, textRef: { conversationId, entryId: userId } }, 6)).rejects.toThrow(
    /Assistant reply unavailable/,
  );
  cold.appendEvent(job.id, "assistant", { ...ref, entryId: "123" }, 10);
  await expect(cold.transcript(current, 6)).rejects.toThrow(/Invalid conversation reference/);
});

test("observers see only committed changes to their job and unsubscribe synchronously", () => {
  const store = new AgentStore(":memory:");
  try {
    const { job } = store.createJob(start);
    const { job: peer } = store.createJob(start);
    const seen: number[] = [];
    const off = store.onChange(job.id, () => seen.push(store.eventsAfter(job.id, 0).length));
    store.transaction(() => {
      store.updateJob(job.id, { state: "running", updatedAt: 2 });
      store.appendEvent(job.id, "assistant", { text: "Pol" }, 3);
      expect(seen).toEqual([]);
    });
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
    off();
    store.appendEvent(job.id, "done", {}, 6);
    expect(seen).toEqual([2, 2, 2]);
  } finally {
    store.close();
  }
});
