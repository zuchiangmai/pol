import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AssistantEntry, ToolResultEntry } from "@earendil-works/pi-durable";
import { expect, test } from "vitest";
import { AgentInterruption } from "../src/interruption.ts";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { AgentStore } from "../src/store.ts";

const title = "How we keep our balance";
const body = {
  lang: "en",
  lead: "A small step.",
  blocks: [
    { kind: "paragraph", text: "The group measured a step." },
    { kind: "image", caption: "A classroom demonstration.", mediaPath: "/workspace/private-slide.png" },
  ],
  captions: [{ text: "Private transcript" }],
};

async function fixture() {
  const store = await AgentStore.open(":memory:");
  const base = { city: "city", asker: "owner", bot: "author", ask: "A talk", slot: "0", think: false, now: 1 };
  const parent = store.createJob({ ...base, plugins: ["archive", "post"] }).job;
  const { id } = store.createJob({ ...base, role: "editor", profile: "writing" }).job;
  const trigger = { parentJob: parent.id, manual: true, article: { language: "en", subtitleLanguages: [] }, recap: { id: "b".repeat(32) } };
  store.appendEvent(id, "routine", trigger, 2);
  const submit = (error: string, content: unknown = body) => {
    const call = { tool: "deliver_draft", callId: String(store.maxEventSeq(id)) };
    store.appendEvent(id, "tool_call", { ...call, input: { kind: "post_article", title, body: content } }, 3);
    store.appendEvent(id, "tool_result", { ...call, isError: true, result: { ok: false, error } }, 4);
  };
  return { store, parent, id, trigger, submit };
}

test.for<[string, RegExp]>([
  ["Invalid fact review response. Retry the review before delivery.", /fact review.*invalid/i],
  ["Fact review reached its output limit. Stop and report the incomplete review.", /fact review.*limit/i],
])("an interrupted writer reports an existing unapproved draft and explains %s", async ([error, reason], { onTestFinished }) => {
  const { store, parent, id, submit } = await fixture();
  onTestFinished(() => store.close());
  submit(error);
  store.finishJob(id, { state: "stopped", reason: new AgentInterruption("no_progress").message }, 5);
  expect(store.recapsForChat(parent, id)[0]).toMatchObject({ state: "stopped", articleCount: 0, deliveryAttempted: true });
  const status = await store.reviewStatus(parent, id);
  expect(status).toMatchObject({
    job: id,
    state: "stopped",
    articleCount: 0,
    candidate: { title, approved: false, blockCount: 2 },
  });
  expect(status?.reason).toMatch(reason);
  expect(JSON.stringify(status)).not.toContain(body.lead);
  const text = (await store.readDraft(parent, id))?.text;
  expect(text).toContain(body.lead);
  expect(text).toContain("The group measured a step.");
  expect(text).toContain("A classroom demonstration.");
  expect(text).not.toMatch(/private-slide|Private transcript/);
  expect(await store.reviewStatus({ ...parent, id: "another-chat" }, id)).toBeUndefined();
  expect(await store.reviewStatus({ ...parent, plugins: ["post"] }, id)).toBeUndefined();
  expect(await store.reviewStatus({ ...parent, clientId: "dmr_group" }, id)).toBeUndefined();
  expect(await store.reviewStatus({ ...parent, bot: "other" }, id)).toBeUndefined();
  expect(await store.reviewStatus({ ...parent, cap: "pass" }, id)).toBeUndefined();
});

test("the writer reports connection failure without guessing about an earlier review or leaking diagnostics", async ({
  onTestFinished,
}) => {
  const { store, parent, id, submit } = await fixture();
  onTestFinished(() => store.close());
  submit("Invalid fact review response. Retry the review before delivery.");
  store.appendEvent(id, "user", { text: "continue", resumeSeq: 3 }, 6);
  const error = "The assistant took too long to connect. Try again.";
  store.finishJob(id, { state: "failed", word: "busy", error }, 7);
  expect(store.recapsForChat(parent, id)[0]?.reason).toBe(error);
  expect(await store.reviewStatus(parent, id)).toMatchObject({ reason: error, candidate: { title } });
  submit("secret diagnostic");
  store.finishJob(id, { state: "failed", word: "busy", error: "private error" }, 8);
  expect(JSON.stringify(await store.reviewStatus(parent, id))).not.toMatch(/private error|secret diagnostic/);
});

test("only complete prose from the current materials is supplied and a verified delivery takes priority", async ({ onTestFinished }) => {
  const { store, parent, id, submit, trigger } = await fixture();
  onTestFinished(() => store.close());
  submit("Invalid fact review response. Retry the review before delivery.");
  store.appendEvent(id, "routine", { ...trigger, recap: { id: "a".repeat(32) } }, 5);
  store.finishJob(id, { state: "failed", error: "private", word: "busy" }, 6);
  expect((await store.readDraft(parent, id))?.text).toBeUndefined();
  expect(await store.reviewStatus(parent, id)).not.toHaveProperty("candidate");
  submit("invalid", { blocks: [{ kind: "image", caption: "Unaccepted" }] });
  expect((await store.readDraft(parent, id))?.text).toBeUndefined();
  submit("invalid", { blocks: [{ kind: "paragraph", text: "x".repeat(100_000) }] });
  const preview = (await store.readDraft(parent, id))?.text;
  expect(preview?.length).toBeLessThanOrEqual(64_000);
  expect(preview).toMatch(/truncated/i);
  const article = { id: "accepted", title: "Revised" };
  const accepted = { blocks: [{ kind: "paragraph", text: "Final paragraph" }] };
  store.addDeliverable(id, { ...article, kind: "post_article", summary: "", body: JSON.stringify(accepted), createdAt: 8 }, 8);
  store.finishJob(id, { state: "done", steps: 3, tokens: 1, verified: true }, 9);
  const status = await store.reviewStatus(parent, id);
  expect(status).toMatchObject({ articleCount: 1, article });
  expect(status).not.toHaveProperty("candidate");
  expect(status).not.toHaveProperty("reason");
  expect((await store.readDraft(parent, id))?.text).toContain("Final paragraph");
});

test("reads the actual Pi draft and matching failed verdict without exposing diagnostics or foreign conversations", async ({
  onTestFinished,
}) => {
  const { store, parent, id } = await fixture();
  onTestFinished(() => store.close());
  const conversationId = await store.homeConversation(id);
  if (!conversationId) throw new Error("No writing conversation");
  const tool = "deliver_draft";
  const callId = "attempt";
  const { input, result } = await store.runtime.harness.commit(async (tx) => {
    const meta = await tx.doc(PolSessionMetaDoc, conversationId);
    meta.jobId = id;
    meta.owner = parent.owner;
    meta.city = parent.city;
    meta.asker = parent.asker;
    const input = await tx.appendEntry(AssistantEntry, conversationId, {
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
          content: [{ type: "toolCall", id: callId, name: tool, arguments: { kind: "post_article", title, body } }],
        },
      ],
    });
    const error = "Invalid fact review response. Retry the review before delivery.";
    const result = await tx.appendEntry(ToolResultEntry, conversationId, {
      data: { diagnostics: [{ severity: "info", message: "Provider details" }] },
      model: [
        {
          role: "toolResult",
          toolCallId: callId,
          toolName: tool,
          timestamp: 3,
          isError: true,
          content: [
            { type: "text", text: JSON.stringify({ ok: false, error }) },
            { type: "text", text: "<harness>Provider details</harness>" },
          ],
        },
      ],
    });
    return { input, result };
  }, BACKGROUND_CONTEXT);
  const ref = { durableConversation: conversationId, tool, callId };
  store.appendEvent(id, "tool_call", { ...ref, entryId: input.id }, 3);
  store.appendEvent(id, "tool_result", { ...ref, entryId: result.id, isError: true }, 4);
  store.finishJob(id, { state: "stopped", reason: new AgentInterruption("no_progress").message }, 5);
  expect(JSON.stringify(store.eventsAfter(id, 0))).not.toContain(body.lead);
  expect(await store.reviewStatus(parent, id)).toMatchObject({
    candidate: { title },
    reason: expect.stringMatching(/fact review.*invalid/i),
  });
  expect((await store.readDraft(parent, id))?.text).toContain(body.lead);
  await store.runtime.harness.commit(async (tx) => {
    const meta = await tx.doc(PolSessionMetaDoc, conversationId);
    meta.owner = "elsewhere";
  }, BACKGROUND_CONTEXT);
  expect(await store.reviewStatus(parent, id)).not.toHaveProperty("candidate");
  expect((await store.readDraft(parent, id))?.text).toBeUndefined();
});

test("a pending review cannot return private draft evidence after the owner removes Post access", async ({ onTestFinished }) => {
  const { store, parent, id, submit } = await fixture();
  onTestFinished(() => store.close());
  submit("Invalid fact review response. Retry the review before delivery.");
  store.finishJob(id, { state: "stopped", reason: new AgentInterruption("no_progress").message }, 5);
  const status = store.reviewStatus(parent, id);
  const draft = store.readDraft(parent, id);
  store.updateJob(parent.id, { plugins: ["archive"], updatedAt: 6 });
  expect(await status).toBeUndefined();
  expect(await draft).toBeUndefined();
  expect(await store.reviewStatus(parent, "missing")).toBeUndefined();
  expect(await store.readDraft(parent, "missing")).toBeUndefined();
});

test("a late visibility check cannot attach a new manuscript to an earlier notification", async ({ onTestFinished }) => {
  const { delegatedUpdate } = await import("../src/delegation.ts");
  const { store, parent, id, submit, trigger } = await fixture();
  onTestFinished(() => store.close());
  const link = { ...trigger, followUp: true };
  store.appendEvent(id, "routine", link, 2);
  submit("Invalid fact review response.");
  store.finishJob(id, { state: "failed", error: "private", word: "busy" }, 5);
  const ref = { job: id, seq: store.maxEventSeq(id) };
  expect(await delegatedUpdate(store, parent, ref, async () => true)).toMatchObject({ draft: expect.stringContaining(body.lead) });
  const report = await delegatedUpdate(store, parent, ref, async () => {
    store.updateJob(id, { state: "running", updatedAt: 6 });
    store.appendEvent(id, "routine", { ...link, recap: { id: "c".repeat(32) } }, 7);
    submit("Invalid fact review response.", { text: "Changed manuscript" });
    store.finishJob(id, { state: "failed", error: "private", word: "busy" }, 8);
    return true;
  });
  expect(report).toEqual({ job: id, unavailable: true });
});
