import { expect, test } from "vitest";
import { demosUiStore, draftFor } from "../src/client/store.ts";
import { mergeListedJobSummary, mergeRemoteTaskSnapshot } from "../src/remote.ts";
import { needsRemoteHydration } from "../src/storage.ts";
import { projectHomeTurns } from "../src/turns.ts";

test("queue messages only survive a queued summary and never mask the final failure", () => {
  const cityDid = "did:zu:city";
  const error = "All cloud computers are busy. This task will retry automatically.";
  const existing = mergeRemoteTaskSnapshot({
    jobId: "chat",
    cityDid,
    now: 100,
    appendEvents: false,
    remote: { state: "queued", error, steps: 0, tokens: 0, events: [] },
  });
  const listed = (state: string) => mergeListedJobSummary({ cityDid, existing, summary: { ...existing, state } });
  expect(listed("queued").error).toBe(error);
  expect(listed("running").error).toBeUndefined();
  expect(listed("stopped").error).toBeUndefined();
  expect(needsRemoteHydration(listed("failed"))).toBe(true);
  const resumed = mergeRemoteTaskSnapshot({
    jobId: existing.job,
    cityDid,
    existing,
    now: 200,
    appendEvents: true,
    remote: { state: "running", error, steps: 1, tokens: 10, events: [] },
  });
  expect(resumed.error).toBeUndefined();
  expect(projectHomeTurns(resumed).some((turn) => turn.kind === "status")).toBe(false);
});

test("real owner question events show a single permanent choice or a skipped card, never a tool approval", () => {
  const question = { callId: "q1", prompt: "Which format?", options: ["Brief", "Table"] };
  const project = (response: object) =>
    projectHomeTurns(
      mergeRemoteTaskSnapshot({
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

test("late file reads, quotes and send receipts stay with their original bot", () => {
  const { actions, getSnapshot } = demosUiStore().create();
  const view = (id: string) => draftFor(getSnapshot(), id);
  actions.syncDraftBot("content");
  actions.setDraft("content", "First");
  actions.setIncludeLocalContext("content", true);
  actions.setReplyQuote("content", "Reading table");
  actions.addAttachments("content", [{ name: "notes.txt", mime: "text/plain", text: "old" }]);
  const sent = view("content");
  actions.setDraft("content", "Next");
  actions.syncDraftBot("pol");
  actions.setDraft("pol", "Separate");
  actions.setReplyQuote("pol", "Room schedule");
  actions.addAttachments("content", [{ name: "notes.txt", mime: "text/plain", text: "updated" }]);
  actions.setFileError("content", "File too large");
  actions.markSent("content", sent);
  expect(view("pol")).toMatchObject({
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
  const current = view("content");
  actions.markSent("content", current);
  expect(view("content")).toMatchObject({ draft: "", attachments: [], replyQuote: "", fileError: "" });
});

test("a question from an earlier request cannot replace an active tool review", () => {
  const snapshot = mergeRemoteTaskSnapshot({
    jobId: "chat",
    cityDid: "did:zu:city",
    now: 100,
    appendEvents: false,
    remote: {
      state: "waiting_approval",
      steps: 1,
      tokens: 10,
      question: { callId: "old", prompt: "Choose", options: ["A", "B"] },
      pending: { callId: "review", tool: "publish_city_notice", input: "{}" },
      events: [],
    },
  });
  expect(snapshot.question).toBeUndefined();
  expect(snapshot.pending?.callId).toBe("review");
});
