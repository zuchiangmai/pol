import { expect, test } from "vitest";
import { demosUiStore, draftFor, outgoingDraft } from "../src/client/store.ts";
import {
  mergeListedThreadSummary,
  mergeRemoteThreadSnapshot,
  subscribeSnapshotToThreadSnapshot,
  type WireMessageLike,
} from "../src/remote.ts";
import { needsRemoteHydration } from "../src/storage.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { makeWireMessage, mergeTestSnapshot } from "./test-entries.ts";

test("queue messages only survive a queued summary and never mask the final failure", () => {
  const cityDid = "did:zu:city";
  const error = "All cloud computers are busy. This task will retry automatically.";
  const summaryBase = {
    threadId: "chat",
    botId: "demos",
    ownerDid: "",
    title: "chat",
    tokens: 0,
    artifactCount: 0,
    createdAt: 100,
    updatedAt: 100,
  };
  const existing = mergeListedThreadSummary({ cityDid, summary: { ...summaryBase, state: "queued", error } });
  const listed = (state: string) => mergeListedThreadSummary({ cityDid, existing, summary: { ...summaryBase, state } });
  expect(listed("queued").error).toBe(error);
  expect(listed("running").error).toBeUndefined();
  expect(listed("stopped").error).toBeUndefined();
  expect(needsRemoteHydration(listed("failed"))).toBe(true);
  const resumed = mergeRemoteThreadSnapshot({
    jobId: existing.job,
    cityDid,
    existing,
    now: 200,
    snapshot: {
      thread: { ...summaryBase, state: "running", error, tokens: 10, updatedAt: 200 },
      messages: [],
      cursor: 0,
      hasMoreBefore: false,
      queued: [],
    },
  });
  expect(resumed.error).toBeUndefined();
  expect(projectHomeTurns(resumed).some((turn) => turn.kind === "status")).toBe(false);
});

test("streamed text stays until the message that replaces it arrives", () => {
  const cityDid = "did:zu:city";
  const threadBase = {
    threadId: "chat",
    botId: "demos",
    ownerDid: "",
    title: "Hi",
    tokens: 10,
    artifactCount: 0,
    createdAt: 1,
    updatedAt: 100,
  };
  const user = makeWireMessage({ threadId: "chat", seq: 1, role: "user", at: 1, blocks: [{ kind: "text", text: "Hi" }] });
  const streaming = mergeRemoteThreadSnapshot({
    jobId: "chat",
    cityDid,
    now: 100,
    replaceEntries: true,
    snapshot: {
      thread: { ...threadBase, state: "running" },
      messages: [user],
      cursor: 1,
      hasMoreBefore: false,
      queued: [],
      live: { phase: "streaming", text: "Checking now." },
    },
  });
  const after = (remote: { state: string; messages: readonly WireMessageLike[] }) =>
    mergeRemoteThreadSnapshot({
      jobId: "chat",
      cityDid,
      existing: streaming,
      now: 100,
      snapshot: {
        thread: { ...threadBase, state: remote.state },
        messages: remote.messages,
        cursor: Number(remote.messages.at(-1)?.seq ?? 1),
        hasMoreBefore: false,
        queued: [],
      },
    }).draftText;
  expect(after({ state: "running", messages: [] })).toBe("Checking now.");
  expect(
    after({
      state: "running",
      messages: [
        makeWireMessage({
          threadId: "chat",
          seq: 2,
          role: "bot",
          at: 2,
          blocks: [{ kind: "tool", callId: "c1", tool: "search", status: "done" }],
        }),
      ],
    }),
  ).toBeUndefined();
  expect(after({ state: "failed", messages: [] })).toBeUndefined();
});

test("real owner question events show a single permanent choice or a skipped card, never a tool approval", () => {
  const question = { callId: "q1", prompt: "Which format?", options: ["Brief", "Table"] };
  const project = (response: object) =>
    projectHomeTurns(
      mergeTestSnapshot({
        jobId: "chat",
        cityDid: "did:zu:city",
        now: 100,
        appendEvents: false,
        remote: {
          state: "done",
          steps: 1,
          tokens: 100,
          events: [
            { seq: 1, kind: "question", at: 5, data: JSON.stringify(question) },
            { seq: 2, kind: "approval_req", at: 5, data: JSON.stringify({ tool: "ask_owner", question }) },
            { seq: 3, kind: "approval_res", at: 10, data: JSON.stringify({ callId: "q1", ...response }) },
            { seq: 4, kind: "approval_res", at: 10, data: JSON.stringify({ callId: "q1", ...response }) },
          ],
        },
      }),
    ).filter((t) => t.kind === "ask_card");
  expect(project({ tool: "ask_owner", allow: true, answer: "Table" })).toMatchObject([{ ...question, answer: "Table" }]);
  expect(project({ tool: "ask_owner", allow: false, skipped: true })).toMatchObject([{ ...question, skipped: true }]);
  expect(project({ tool: "publish_city_notice", allow: false })).toEqual([]);
});

test("a late send cannot clear or restore a draft for another account with the same bot", () => {
  const { actions, getSnapshot } = demosUiStore().create();
  const view = () => draftFor(getSnapshot(), "demos");
  actions.openAccount("first");
  actions.setDraft("demos", "Send to @Team ");
  const sent = outgoingDraft(getSnapshot(), "demos");
  actions.openAccount("second");
  actions.setDraft("demos", "Other draft");
  actions.markSent("demos", sent);
  expect(view().draft).toBe("Other draft");
  actions.setDraft("demos", "");
  actions.restoreDraft("demos", sent);
  expect(view().draft).toBe("");
});

test("late file reads, quotes and send receipts stay with their original bot", () => {
  const { actions, getSnapshot } = demosUiStore().create();
  const view = (id: string) => draftFor(getSnapshot(), id);
  actions.syncDraftBot("content");
  actions.setDraft("content", "First");
  actions.setIncludeLocalContext("content", true);
  actions.setReplyQuote("content", "Reading table");
  actions.addAttachments("content", [{ name: "notes.txt", mime: "text/plain", text: "old" }]);
  const sent = outgoingDraft(getSnapshot(), "content");
  actions.setDraft("content", "Next");
  actions.syncDraftBot("demos");
  actions.setDraft("demos", "Separate");
  actions.setReplyQuote("demos", "Room schedule");
  actions.addAttachments("content", [{ name: "notes.txt", mime: "text/plain", text: "updated" }]);
  actions.setFileError("content", "File too large");
  actions.markSent("content", sent);
  expect(view("demos")).toMatchObject({
    draft: "Separate",
    attachments: [],
    replyQuote: "Room schedule",
    includeLocalContext: false,
    fileError: "",
  });
  actions.syncDraftBot("content");
  expect(view("content")).toMatchObject({
    draft: "Next",
    replyQuote: "",
    attachments: [{ text: "updated" }],
    includeLocalContext: false,
    fileError: "File too large",
  });
  const current = outgoingDraft(getSnapshot(), "content");
  actions.markSent("content", current);
  expect(view("content")).toMatchObject({ draft: "", attachments: [], replyQuote: "", fileError: "" });
});

test("a failed send only restores its own untouched draft", () => {
  const { actions, getSnapshot } = demosUiStore().create();
  const draft = () => draftFor(getSnapshot(), "demos");
  actions.openAccount("first");
  actions.setDraft("demos", "Private");
  actions.addAttachments("demos", [{ name: "notes.txt", mime: "text/plain", text: "Private notes" }]);
  const sent = outgoingDraft(getSnapshot(), "demos");
  actions.markSent("demos", sent);
  actions.restoreDraft("demos", sent);
  expect(draft()).toMatchObject({ draft: "Private", attachments: sent.attachments });
  const next = outgoingDraft(getSnapshot(), "demos");
  actions.markSent("demos", next);
  actions.setDraft("demos", "Another idea");
  actions.setDraft("demos", "");
  actions.restoreDraft("demos", next);
  expect(draft()).toMatchObject({ draft: "", attachments: [] });
});

test("late send receipts cannot restore or clear another account’s draft", () => {
  const { actions, getSnapshot } = demosUiStore().create();
  const draft = () => draftFor(getSnapshot(), "demos");
  actions.openAccount("first");
  actions.setDraft("demos", "Private");
  const sent = outgoingDraft(getSnapshot(), "demos");
  actions.markSent("demos", sent);
  actions.openAccount("second");
  actions.setDraft("demos", "Mine");
  actions.markSent("demos", sent);
  expect(draft().draft).toBe("Mine");
  actions.setDraft("demos", "");
  actions.restoreDraft("demos", sent);
  expect(draft().draft).toBe("");
});

test("a question from an earlier request cannot replace an active tool review", () => {
  const snapshot = mergeRemoteThreadSnapshot({
    jobId: "chat",
    cityDid: "did:zu:city",
    now: 100,
    replaceEntries: true,
    snapshot: {
      thread: {
        threadId: "chat",
        botId: "demos",
        ownerDid: "",
        title: "chat",
        state: "waiting_input",
        tokens: 10,
        artifactCount: 0,
        createdAt: 1,
        updatedAt: 100,
      },
      messages: [
        makeWireMessage({
          threadId: "chat",
          seq: 1,
          role: "bot",
          at: 10,
          blocks: [{ kind: "question", questionId: "old", prompt: "Choose", options: ["A", "B"], status: "pending" }],
        }),
        makeWireMessage({
          threadId: "chat",
          seq: 2,
          role: "bot",
          at: 20,
          blocks: [
            {
              kind: "device_work",
              workId: "review",
              connector: "device",
              action: "publish_city_notice",
              summary: "Publish",
              payloadJson: "{}",
              status: "pending",
            },
          ],
        }),
      ],
      cursor: 2,
      hasMoreBefore: false,
      queued: [],
    },
  });
  expect(snapshot.question).toBeUndefined();
  expect(snapshot.pending?.callId).toBe("review");
});

test("historical error events stay visible beneath their user turn when a follow-up message runs or fails", () => {
  const cityDid = "did:zu:city";
  const events = [
    { seq: 1, kind: "user", at: 1_000, data: JSON.stringify({ text: "最近有一个录音，您能找到吗" }) },
    {
      seq: 2,
      kind: "error",
      at: 2_000,
      data: JSON.stringify({ word: "busy", error: "The assistant took too long to connect. Try again." }),
    },
    { seq: 3, kind: "user", at: 3_000, data: JSON.stringify({ text: "你能看到一个录音吗。" }) },
  ];

  const running = mergeTestSnapshot({
    jobId: "ag_city_comms",
    cityDid,
    now: 3_500,
    appendEvents: false,
    remote: { state: "running", steps: 0, tokens: 0, events },
  });
  const runningTurns = projectHomeTurns(running);
  expect(runningTurns.map((turn) => turn.kind)).toEqual(["user", "status", "user"]);
  const firstStatus = runningTurns[1];
  expect(firstStatus).toMatchObject({
    kind: "status",
    status: "failed",
    message: "The assistant took too long to connect. Try again.",
    historical: true,
  });

  const failedAgain = mergeTestSnapshot({
    jobId: "ag_city_comms",
    cityDid,
    now: 5_000,
    appendEvents: false,
    remote: {
      state: "failed",
      error: "The assistant took too long to connect. Try again.",
      steps: 0,
      tokens: 0,
      events: [
        ...events,
        {
          seq: 4,
          kind: "error",
          at: 4_500,
          data: JSON.stringify({ word: "busy", error: "The assistant took too long to connect. Try again." }),
        },
      ],
    },
  });
  const failedTurns = projectHomeTurns(failedAgain);
  expect(failedTurns.map((turn) => turn.kind)).toEqual(["user", "status", "user", "status"]);
  expect(failedTurns[1]).toMatchObject({ kind: "status", historical: true });
  expect(failedTurns[3]).toMatchObject({ kind: "status" });
  expect(failedTurns[3]?.kind === "status" ? failedTurns[3].historical : undefined).toBeUndefined();
});

test("single AssistantEntry projection upserts by entryId, accepts text-free done events, and deduplicates legacy dual-event transcripts", () => {
  const cityDid = "did:zu:city";

  const singleEntrySnapshot = mergeTestSnapshot({
    jobId: "ag_durable_1",
    cityDid,
    now: 2_000,
    appendEvents: false,
    remote: {
      state: "done",
      steps: 2,
      tokens: 64,
      text: "在，有什么需要处理的？",
      checkpoints: [{ seq: 1, label: "Turn complete", bytes: 312, createdAt: 1_800 }],
      events: [
        { seq: 1, kind: "user", at: 1_000, data: JSON.stringify({ text: "在吗" }) },
        {
          seq: 2,
          kind: "assistant",
          at: 1_500,
          data: JSON.stringify({ entryId: 12, text: "在，有什么需要", calls: 0, verified: true }),
        },
        {
          seq: 3,
          kind: "assistant",
          at: 1_600,
          data: JSON.stringify({ entryId: 12, text: "在，有什么需要处理的？", calls: 0, verified: true }),
        },
        { seq: 4, kind: "checkpoint", at: 1_800, data: JSON.stringify({ seq: 1, label: "Turn complete" }) },
        { seq: 5, kind: "done", at: 1_900, data: JSON.stringify({ steps: 2, tokens: 64, verified: true }) },
      ],
    },
  });
  const singleEntryTurns = projectHomeTurns(singleEntrySnapshot);
  const singleEntryAssistants = singleEntryTurns.filter((turn) => turn.kind === "assistant");
  expect(singleEntryAssistants).toHaveLength(1);
  expect(singleEntryAssistants[0]).toMatchObject({
    id: "assistant-entry-12",
    text: "在，有什么需要处理的？",
    streaming: false,
  });

  const legacyDualSnapshot = mergeTestSnapshot({
    jobId: "ag_93ae552133ec4ff2",
    cityDid,
    now: 5_000,
    appendEvents: false,
    remote: {
      state: "done",
      steps: 2,
      tokens: 80,
      text: "在，有什么需要处理的？",
      checkpoints: [
        { seq: 4, label: "Turn complete", bytes: 420, createdAt: 1_700 },
        { seq: 5, label: "Turn complete", bytes: 420, createdAt: 3_700 },
      ],
      events: [
        { seq: 165, kind: "user", at: 1_000, data: JSON.stringify({ text: "在吗" }) },
        { seq: 166, kind: "assistant", at: 1_500, data: JSON.stringify({ text: "在，有什么需要处理的？", calls: 0 }) },
        { seq: 167, kind: "checkpoint", at: 1_700, data: JSON.stringify({ seq: 4, label: "Turn complete" }) },
        { seq: 168, kind: "done", at: 1_900, data: JSON.stringify({ text: "在，有什么需要处理的？", verified: true }) },
        { seq: 178, kind: "user", at: 3_000, data: JSON.stringify({ text: "在吗" }) },
        { seq: 179, kind: "assistant", at: 3_500, data: JSON.stringify({ text: "在，有什么需要处理的？", calls: 0 }) },
        { seq: 180, kind: "checkpoint", at: 3_700, data: JSON.stringify({ seq: 5, label: "Turn complete" }) },
        { seq: 181, kind: "done", at: 3_900, data: JSON.stringify({ text: "在，有什么需要处理的？", verified: true }) },
      ],
    },
  });
  const legacyTurns = projectHomeTurns(legacyDualSnapshot);
  expect(legacyTurns.filter((turn) => turn.kind === "assistant").map((turn) => turn.text)).toEqual([
    "在，有什么需要处理的？",
    "在，有什么需要处理的？",
  ]);
});

test("file reads cannot cross accounts and colliding names stay individually removable", () => {
  const { actions, getSnapshot } = demosUiStore().create();
  const file = { name: `${"a".repeat(196)}.png`, mime: "image/png", base64: "AQ==" };
  const draft = () => draftFor(getSnapshot(), "demos");
  actions.openAccount("first");
  actions.setReadingFiles("demos", true);
  actions.openAccount("second");
  actions.addAttachments("demos", [file], { account: "first", error: "old error" });
  expect(draft()).toMatchObject({ attachments: [], fileError: "", readingFiles: false });
  actions.addAttachments("demos", [file, file]);
  const renamed = `${"a".repeat(192)} (2).png`;
  expect(draft().attachments.map((a) => a.name)).toEqual([file.name, renamed]);
  actions.removeAttachment("demos", file.name);
  expect(draft().attachments.map((a) => a.name)).toEqual([renamed]);
});

test("subscribeSnapshotToThreadSnapshot uses injected clock timestamp when subscribe frame omits thread summary", () => {
  const withNow = subscribeSnapshotToThreadSnapshot(
    {
      threadId: "thr_clock",
      state: "running",
      cursor: 2,
      messages: [],
      events: [],
    },
    undefined,
    1_700_000_123_456,
  );
  expect(withNow.thread.updatedAt).toBe(1_700_000_123_456);

  const fallbackExisting = subscribeSnapshotToThreadSnapshot(
    {
      threadId: "thr_clock",
      state: "running",
      cursor: 2,
      messages: [],
      events: [],
    },
    mergeListedThreadSummary({
      cityDid: "did:zu:city",
      summary: {
        threadId: "thr_clock",
        botId: "demos",
        ownerDid: "did:zu:owner",
        title: "Clock check",
        state: "running",
        tokens: 5,
        artifactCount: 0,
        createdAt: 100,
        updatedAt: 250,
      },
    }),
  );
  expect(fallbackExisting.thread.updatedAt).toBe(250);
  expect(
    subscribeSnapshotToThreadSnapshot({
      threadId: "thr_clock",
      state: "running",
      cursor: 2,
      messages: [],
      events: [],
    }).thread.updatedAt,
  ).toBe(0);
});
