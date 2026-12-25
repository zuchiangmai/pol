import { argsOf, changeProblem, type Description, descriptionProblem, type FieldDescription, retOf, valueProblem } from "@pol/zu";
import { expect, test } from "vitest";
import {
  AGENT_ATTACHMENT_CHUNK_BYTES,
  AGENT_ATTACHMENT_IMAGE_MAX_EDGE,
  AGENT_ATTACHMENT_IMAGE_QUALITY,
  AGENT_ATTACHMENT_INLINE_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_COUNT,
  AGENT_ATTACHMENT_MAX_TOTAL_BYTES,
  AGENT_ATTACHMENT_RECOMPRESS_BYTES,
  AGENT_SERVICE,
  agentAttachmentChunkBytes,
  agentAttachmentMaxBytes,
  agentAttachmentMaxCount,
  description,
} from "../src/svc/demos.ts";
import { description as workflowDescription } from "../src/svc/workflow.ts";

test("agent service contract omits retired handoff and get RPCs and tainted fields", () => {
  expect("handoff" in description.calls).toBe(false);
  expect("get" in description.calls).toBe(false);

  const startFields = (argsOf(description, "start").fields ?? {}) as Record<string, FieldDescription>;
  expect("tainted" in startFields).toBe(false);

  const viewFields = (retOf(description, "view").fields ?? {}) as Record<string, FieldDescription>;
  expect("tainted" in viewFields).toBe(false);

  const memoryShape = ((retOf(description, "memory-save").fields ?? {}) as Record<string, FieldDescription>).memory;
  expect(memoryShape?.req).toEqual(["id", "bot", "topic", "text", "updatedAt"]);
  expect("tainted" in ((memoryShape?.fields ?? {}) as Record<string, FieldDescription>)).toBe(false);

  expect(
    valueProblem(retOf(description, "memory-list"), {
      memories: [{ id: "m1", bot: "writer", topic: "style", text: "Concise", updatedAt: 1_000 }],
    }),
  ).toBeUndefined();
});

test("agent and workflow descriptions remain valid and expose backward-compatible requestId, conflict errs, and receipt calls", () => {
  expect(descriptionProblem(description)).toBeUndefined();
  expect(descriptionProblem(workflowDescription)).toBeUndefined();

  for (const call of ["start", "say", "approve", "stop", "restore", "mail-act"] as const) {
    const args = argsOf(description, call);
    const fields = (args.fields ?? {}) as Record<string, FieldDescription>;
    expect(fields.requestId?.type).toBe("string");
    expect(((args.req as string[] | undefined) ?? []).includes("requestId")).toBe(false);
    const errs = (description.calls[call]?.errs ?? {}) as Record<string, string>;
    expect(errs.conflict).toBe("The requestId was already used with different arguments.");
  }

  const startFields = (argsOf(description, "start").fields ?? {}) as Record<string, FieldDescription>;
  expect(startFields.id?.type).toBe("string");

  const viewEntries = ((retOf(description, "view").fields ?? {}) as Record<string, FieldDescription>).entries;
  const entryShape = viewEntries?.items as FieldDescription | undefined;
  expect(entryShape?.req).toEqual(["entryId", "kind", "at"]);
  expect(((entryShape?.fields ?? {}) as Record<string, FieldDescription>).requestId?.type).toBe("string");
  expect(
    valueProblem(retOf(description, "view"), {
      job: "j1",
      revision: 1,
      meta: {
        state: "done",
        owner: "did:zu:owner",
        role: "assistant",
        steps: 1,
        tokens: 10,
        createdAt: 100,
        updatedAt: 200,
      },
      hasMoreBefore: false,
      entries: [
        { entryId: 1, kind: "user", at: 100, text: "Hello" },
        { entryId: 2, kind: "user", at: 200, mode: "steer", text: "Wait", requestId: "req-1" },
      ],
    }),
  ).toBeUndefined();

  expect(valueProblem(argsOf(description, "receipt"), { requestId: "req-1" })).toBeUndefined();
  expect(valueProblem(argsOf(description, "receipt"), {})).toBe("input.requestId is missing");
  expect(valueProblem(retOf(description, "receipt"), { found: false })).toBeUndefined();
  expect(
    valueProblem(retOf(description, "receipt"), {
      found: true,
      operation: "say",
      job: "j1",
      state: "running",
      entryId: 3,
      createdAt: 1_000,
    }),
  ).toBeUndefined();

  for (const call of ["commission", "act"] as const) {
    const errs = (workflowDescription.calls[call]?.errs ?? {}) as Record<string, string>;
    expect(errs.conflict).toBe("The requestId was already used with different arguments.");
  }
  expect(valueProblem(argsOf(workflowDescription, "receipt"), { requestId: "req-wf-1" })).toBeUndefined();
  expect(valueProblem(retOf(workflowDescription, "receipt"), { found: false })).toBeUndefined();
});

test("agent attachment upload contract and limit helpers stay backward-compatible", () => {
  expect(AGENT_SERVICE).toBe(description);
  expect(AGENT_ATTACHMENT_MAX_BYTES).toBe(512 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_MAX_TOTAL_BYTES).toBe(1024 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_CHUNK_BYTES).toBe(4 * 1024 * 1024);
  expect(AGENT_ATTACHMENT_INLINE_MAX_BYTES).toBe(10 * 1024 * 1024);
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
    valueProblem(argsOf(description, "upload"), {
      name: "slide.png",
      mime: "image/png",
      bytes: new Uint8Array([137, 80, 78, 71]),
      clientNonce: "attachment:self:pol:att_1",
    }),
  ).toBeUndefined();
  expect(
    valueProblem(argsOf(description, "upload"), {
      name: "talk.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      bytes: new Uint8Array([80, 75, 3, 4]),
      uploadId: "upl_0123456789abcdef0123456789abcdef",
      offset: 4,
      totalSize: 16_000_000,
      done: false,
    }),
  ).toBeUndefined();
  expect(valueProblem(argsOf(description, "upload"), { name: "slide.png", mime: "image/png", bytes: "not-bytes" })).toBe(
    "input.bytes is not bytes",
  );
  expect(
    valueProblem(retOf(description, "upload"), {
      uploadId: "upl_0123456789abcdef0123456789abcdef",
      size: 4,
      mime: "image/png",
      offset: 4,
      complete: true,
    }),
  ).toBeUndefined();
  expect(
    valueProblem(argsOf(description, "start"), {
      ask: "Inspect slide",
      attachments: [{ name: "slide.png", mime: "image/png", uploadId: "upl_0123456789abcdef0123456789abcdef" }],
    }),
  ).toBeUndefined();
  expect(
    valueProblem(retOf(description, "state"), {
      key: "ok",
      provider: "DeepSeek",
      maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
      maxAttachmentChunkBytes: AGENT_ATTACHMENT_CHUNK_BYTES,
      maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
    }),
  ).toBeUndefined();
  expect(
    valueProblem(retOf(description, "bot-home"), {
      bot: "pol",
      owner: "did:zu:owner",
      unread: 0,
      memoryCount: 0,
      routineCount: 0,
      maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
      maxAttachmentChunkBytes: AGENT_ATTACHMENT_CHUNK_BYTES,
      maxAttachments: AGENT_ATTACHMENT_MAX_COUNT,
    }),
  ).toBeUndefined();

  const prevDescription = structuredClone(description) as Description;
  delete prevDescription.calls.upload;
  const priorStartArgs = prevDescription.calls.start?.args as
    | { fields?: { attachments?: { items?: { fields?: Record<string, unknown> } } } }
    | undefined;
  delete priorStartArgs?.fields?.attachments?.items?.fields?.uploadId;
  const priorBotHomeRet = prevDescription.calls["bot-home"]?.ret as { fields?: Record<string, unknown> } | undefined;
  delete priorBotHomeRet?.fields?.maxAttachmentBytes;
  delete priorBotHomeRet?.fields?.maxAttachmentChunkBytes;
  delete priorBotHomeRet?.fields?.maxAttachments;
  const priorStateRet = prevDescription.calls.state?.ret as { fields?: Record<string, unknown> } | undefined;
  delete priorStateRet?.fields?.maxAttachmentBytes;
  delete priorStateRet?.fields?.maxAttachmentChunkBytes;
  delete priorStateRet?.fields?.maxAttachments;
  expect(changeProblem(prevDescription, description)).toBeUndefined();
});
