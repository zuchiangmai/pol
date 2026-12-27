import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argsOf, descriptionProblem, type FieldDescription, retOf, valueProblem } from "@pol/zu";
import { expect, test } from "vitest";
import * as demosContract from "../src/svc/demos.ts";
import {
  AGENT_ATTACHMENT_CHUNK_BYTES,
  AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES,
  AGENT_ATTACHMENT_IMAGE_MAX_EDGE,
  AGENT_ATTACHMENT_IMAGE_QUALITY,
  AGENT_ATTACHMENT_INLINE_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  AGENT_ATTACHMENT_MAX_TOTAL_BYTES,
  AGENT_ATTACHMENT_RECOMPRESS_BYTES,
  agentAttachmentChunkBytes,
  agentAttachmentMaxBytes,
  agentAttachmentMaxCount,
  DEMOS_SERVICE,
  description,
  normalizeDemosMessageBlocks,
} from "../src/svc/demos.ts";
import { description as workflowDescription } from "../src/svc/workflow.ts";

const EXPECTED_CALLS = [
  "threads-list",
  "threads-create",
  "threads-get",
  "threads-send",
  "threads-stop",
  "threads-answer",
  "threads-members",
  "threads-subscribe",
  "bots-list",
  "bots-get",
  "bots-save",
  "bots-remove",
  "bots-promote",
  "skills-list",
  "skills-save",
  "skills-remove",
  "memory-list",
  "memory-save",
  "memory-remove",
  "artifacts-list",
  "artifacts-get",
  "artifacts-content",
  "artifacts-upload",
  "routines-list",
  "routines-save",
  "routines-remove",
  "routines-run",
  "devices-pending",
  "devices-submit",
  "devices-grants",
  "devices-revoke",
  "settings-get",
  "settings-save",
] as const;

const RETIRED_CALLS = [
  "start",
  "say",
  "view",
  "entries",
  "approve",
  "stop",
  "list",
  "upload",
  "checkpoints",
  "restore",
  "receipt",
  "bot-home",
  "bots-status",
  "mail-list",
  "mail-act",
  "roster-read",
  "roster-save",
  "study-read",
  "study-save",
  "skill-list",
  "skill-change",
  "memory-delete",
  "routine-list",
  "routine-save",
  "routine-delete",
  "routine-run",
  "bots-update",
  "routines-upsert",
  "pass-grant",
  "pass-list",
  "pass-revoke",
  "publish-notice",
  "publish-archive",
  "im-guide",
  "im-confirm",
  "im-list",
  "im-connect",
  "im-toggle",
  "im-disconnect",
  "state",
  "key",
  "handoff",
  "get",
] as const;

test("demos service contract converges strictly to 8 groups / 33 calls with zero legacy RPC methods", () => {
  expect(descriptionProblem(description)).toBeUndefined();
  expect(descriptionProblem(workflowDescription)).toBeUndefined();
  expect(DEMOS_SERVICE).toBe(description);

  const actualCalls = Object.keys(description.calls).sort();
  expect(actualCalls).toEqual([...EXPECTED_CALLS].sort());
  expect(actualCalls).toHaveLength(33);

  for (const retired of RETIRED_CALLS) {
    expect(retired in description.calls, `retired call ${retired} must be absent`).toBe(false);
  }

  expect("AGENT_SERVICE" in demosContract).toBe(false);
  const src = readFileSync(join(import.meta.dirname, "../src/svc/demos.ts"), "utf8");
  for (const sym of [
    "AGENT_SERVICE",
    "PolTurnEntry",
    "PolTurnEntryKind",
    "AgentViewSnapshot",
    "AgentViewMeta",
    "AgentEntriesPage",
    "RecapProvenance",
    "AgentImPlatformId",
    "AgentImChannelStatus",
    "AgentMail",
    "AgentSkill",
    "LiveToolSlot",
    "AgentLiveState",
    "QueuedInputItem",
  ]) {
    expect(src, `retired symbol ${sym} must be absent from contract/src/svc/demos.ts`).not.toMatch(new RegExp(`\\b${sym}\\b`));
  }
});

test("unified threads-get, threads-send, threads-subscribe, and devices-submit schemas validate v2 message semantics", () => {
  const sendArgs = argsOf(description, "threads-send");
  const sendFields = (sendArgs.fields ?? {}) as Record<string, FieldDescription>;
  expect(sendFields.requestId?.type).toBe("string");
  expect(sendFields.artifactIds?.type).toBe("list");
  expect(sendFields.inlineAttachments?.type).toBe("list");
  expect(sendFields.cardFeedback?.type).toBe("string");
  expect("tainted" in sendFields).toBe(false);
  expect(((description.calls["threads-send"]?.errs ?? {}) as Record<string, string>).conflict).toBe(
    "The requestId was already used with different arguments.",
  );

  expect(
    valueProblem(argsOf(description, "threads-send"), {
      text: "Inspect slide",
      artifactIds: ["art_1"],
      inlineAttachments: [{ name: "notes.md", mime: "text/markdown", text: "# Notes" }],
      cardFeedback: JSON.stringify({ rating: "good" }),
      requestId: "req-1",
    }),
  ).toBeUndefined();

  expect(
    valueProblem(argsOf(description, "threads-get"), {
      threadId: "thr_1",
      limit: 0,
      beforeSeq: 400,
    }),
  ).toBeUndefined();

  expect(
    valueProblem(retOf(description, "threads-get"), {
      thread: {
        threadId: "thr_1",
        botId: "demos",
        ownerDid: "did:zu:owner",
        title: "Recap",
        state: "idle",
        tokens: 120,
        artifactCount: 1,
        origin: { kind: "routine", routineId: "rtn_1", triggerJson: "{}", verified: false },
        createdAt: 100,
        updatedAt: 200,
      },
      messages: [
        {
          seq: 1,
          eventSeq: 2,
          messageId: "msg_thr_1_1",
          threadId: "thr_1",
          role: "user",
          createdAt: 100,
          blocksJson: JSON.stringify([{ kind: "text", text: "Hello" }]),
        },
      ],
      cursor: 2,
      hasMoreBefore: true,
      hasMoreAfter: false,
      beforeSeq: 1,
      queued: [],
      deliverables: [
        {
          id: "dlv_1",
          kind: "post_article",
          title: "Summary",
          summary: "Draft",
          body: "{}",
          createdAt: 200,
        },
      ],
    }),
  ).toBeUndefined();

  expect(
    valueProblem(retOf(description, "threads-subscribe"), {
      threadId: "thr_1",
      state: "running",
      cursor: 5,
      messages: [],
      events: [{ eventSeq: 5, type: "thread.state", threadId: "thr_1", state: "running", at: 300 }],
    }),
  ).toBeUndefined();

  expect(
    valueProblem(argsOf(description, "devices-submit"), {
      workId: "dw_1",
      outcome: "sign_failed",
      errorReason: "User cancelled Passkey prompt",
    }),
  ).toBeUndefined();

  const getFields = (retOf(description, "threads-get").fields ?? {}) as Record<string, FieldDescription>;
  expect("tainted" in getFields).toBe(false);
  const threadShape = getFields.thread;
  expect("tainted" in ((threadShape?.fields ?? {}) as Record<string, FieldDescription>)).toBe(false);

  const memorySaveArgs = argsOf(description, "memory-save");
  const memorySaveArgsFields = (memorySaveArgs.fields ?? {}) as Record<string, FieldDescription>;
  expect(memorySaveArgs.req).toEqual(["bot", "text"]);
  expect("tainted" in memorySaveArgsFields).toBe(false);
  expect(valueProblem(memorySaveArgs, { bot: "writer", text: "Concise" })).toBeUndefined();
  expect(valueProblem(memorySaveArgs, { bot: "writer" })).toBeDefined();
  expect(valueProblem(memorySaveArgs, { text: "Concise" })).toBeDefined();

  const memoryShape = ((retOf(description, "memory-save").fields ?? {}) as Record<string, FieldDescription>).memory;
  expect(memoryShape?.req).toEqual(["id", "bot", "topic", "text", "updatedAt"]);
  expect("tainted" in ((memoryShape?.fields ?? {}) as Record<string, FieldDescription>)).toBe(false);

  expect(
    valueProblem(retOf(description, "memory-list"), {
      memories: [{ id: "m1", bot: "writer", topic: "style", text: "Concise", updatedAt: 1_000 }],
    }),
  ).toBeUndefined();

  for (const call of ["commission", "act"] as const) {
    const errs = (workflowDescription.calls[call]?.errs ?? {}) as Record<string, string>;
    expect(errs.conflict).toBe("The requestId was already used with different arguments.");
  }
  expect(valueProblem(argsOf(workflowDescription, "receipt"), { requestId: "req-wf-1" })).toBeUndefined();
  expect(valueProblem(retOf(workflowDescription, "receipt"), { found: false })).toBeUndefined();
});

test("normalizeDemosMessageBlocks converts legacy steps and bot_message losslessly into canonical blocks", () => {
  const normalized = normalizeDemosMessageBlocks([
    { kind: "text", text: "Hi" },
    { kind: "steps", steps: [{ callId: "c1", tool: "read", summary: "README.md", failed: true }] },
    { kind: "bot_message", direction: "sent", peerBotId: "editor", peerOwnerId: "did:zu:a", text: "Draft ready" },
    {
      kind: "device_work",
      workId: "dw_1",
      connector: "pol",
      action: "records_publish",
      summary: "Sign",
      payloadJson: "{}",
      status: "sign_failed",
      errorReason: "cancelled",
    },
    { kind: "question", questionId: "q_1", prompt: "Pick one", status: "expired" },
  ]);
  expect(normalized).toEqual([
    { kind: "text", text: "Hi" },
    { kind: "tool", callId: "c1", tool: "read", summary: "README.md", status: "error", failed: true },
    {
      kind: "card_feedback",
      summary: "To editor",
      payloadJson: JSON.stringify({
        kind: "bot_message",
        direction: "sent",
        peerBotId: "editor",
        peerOwnerDid: "did:zu:a",
        text: "Draft ready",
      }),
    },
    {
      kind: "device_work",
      workId: "dw_1",
      connector: "pol",
      action: "records_publish",
      summary: "Sign",
      payloadJson: "{}",
      status: "sign_failed",
      errorReason: "cancelled",
    },
    { kind: "question", questionId: "q_1", prompt: "Pick one", status: "expired" },
  ]);
});

test("attachment upload contract and four-layer limit constants stay aligned", () => {
  expect(AGENT_ATTACHMENT_MAX_BYTES).toBe(512 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_MAX_TOTAL_BYTES).toBe(1024 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_CHUNK_BYTES).toBe(4 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_INLINE_MAX_BYTES).toBe(10 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES).toBe(32 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_MAX_COUNT).toBe(20);
  expect(AGENT_ATTACHMENT_IMAGE_MAX_EDGE).toBe(1_600);
  expect(AGENT_ATTACHMENT_IMAGE_QUALITY).toBe(0.7);
  expect(AGENT_ATTACHMENT_RECOMPRESS_BYTES).toBe(5 * 1024 * 1024);

  expect(agentAttachmentMaxBytes()).toBe(AGENT_ATTACHMENT_MAX_BYTES);
  expect(agentAttachmentMaxBytes(null)).toBe(AGENT_ATTACHMENT_MAX_BYTES);
  expect(agentAttachmentMaxBytes({ maxAttachmentBytes: 0 })).toBe(AGENT_ATTACHMENT_MAX_BYTES);
  expect(agentAttachmentMaxBytes({ maxAttachmentBytes: 3 * 1024 * 1024 * 1024 })).toBe(AGENT_ATTACHMENT_MAX_BYTES);
  expect(agentAttachmentMaxBytes({ maxAttachmentBytes: 8 * 1024 * 1024 })).toBe(8 * 1024 * 1024);
  expect(agentAttachmentMaxBytes({ maxAttachmentBytes: 512 * 1024 * 1024 })).toBe(512 * 1024 * 1024);

  expect(agentAttachmentChunkBytes()).toBe(AGENT_ATTACHMENT_CHUNK_BYTES);
  expect(agentAttachmentChunkBytes(null)).toBe(AGENT_ATTACHMENT_CHUNK_BYTES);
  expect(agentAttachmentChunkBytes({ maxAttachmentChunkBytes: 0 })).toBe(AGENT_ATTACHMENT_CHUNK_BYTES);
  expect(agentAttachmentChunkBytes({ maxAttachmentChunkBytes: 64 * 1024 * 1024 })).toBe(AGENT_ATTACHMENT_CHUNK_BYTES);
  expect(agentAttachmentChunkBytes({ maxAttachmentChunkBytes: 2 * 1024 * 1024 })).toBe(2 * 1024 * 1024);

  expect(agentAttachmentMaxCount()).toBe(AGENT_ATTACHMENT_MAX_COUNT);
  expect(agentAttachmentMaxCount(null)).toBe(AGENT_ATTACHMENT_MAX_COUNT);
  expect(agentAttachmentMaxCount({ maxAttachments: 0 })).toBe(AGENT_ATTACHMENT_MAX_COUNT);
  expect(agentAttachmentMaxCount({ maxAttachments: 101 })).toBe(AGENT_ATTACHMENT_MAX_COUNT);
  expect(agentAttachmentMaxCount({ maxAttachments: 12 })).toBe(12);

  expect(
    valueProblem(argsOf(description, "artifacts-upload"), {
      name: "slide.png",
      mime: "image/png",
      bytes: new Uint8Array([137, 80, 78, 71]),
      clientNonce: "attachment:self:pol:att_1",
    }),
  ).toBeUndefined();
  expect(
    valueProblem(argsOf(description, "artifacts-upload"), {
      name: "talk.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes: new Uint8Array([80, 75, 3, 4]),
      uploadId: "upl_0123456789abcdef0123456789abcdef",
      offset: 4,
      totalSize: 16_000_000,
      done: false,
    }),
  ).toBeUndefined();
  expect(valueProblem(argsOf(description, "artifacts-upload"), { name: "slide.png", mime: "image/png", bytes: "not-bytes" })).toBe(
    "input.bytes is not bytes",
  );
  expect(
    valueProblem(retOf(description, "artifacts-upload"), {
      uploadId: "upl_0123456789abcdef0123456789abcdef",
      artifactId: "art_1",
      size: 4,
      mime: "image/png",
      offset: 4,
      complete: true,
    }),
  ).toBeUndefined();
  expect(
    valueProblem(retOf(description, "settings-get"), {
      key: "ok",
      provider: "DeepSeek",
      maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
      maxAttachmentChunkBytes: AGENT_ATTACHMENT_CHUNK_BYTES,
      maxAttachmentHttpStreamBytes: AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES,
      maxAttachmentInlineBytes: AGENT_ATTACHMENT_INLINE_MAX_BYTES,
      maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
    }),
  ).toBeUndefined();
});
