import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { CollabStore, ROOM_DIGEST_MAX_CHARS } from "../src/index.ts";

describe("CollabStore schema upgrade, pagination, events and room digest", () => {
  it("upgrades existing demos_threads and demos_messages tables with origin_* and event_seq columns", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE demos_threads (
        thread_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        primary_bot_id TEXT NOT NULL,
        title TEXT NOT NULL,
        is_home INTEGER NOT NULL DEFAULT 0,
        is_group INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'idle',
        tokens INTEGER NOT NULL DEFAULT 0,
        unread INTEGER NOT NULL DEFAULT 0,
        next_seq INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE demos_messages (
        thread_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        message_id TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        author_id TEXT,
        author_bot_id TEXT,
        sender_key TEXT NOT NULL,
        request_id TEXT,
        blocks_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (thread_id, seq)
      ) STRICT;
      INSERT INTO demos_threads VALUES ('thr_old', 'alice', 'demos', 'Old', 1, 0, 'idle', 0, 0, 2, 100, 100);
      INSERT INTO demos_messages VALUES ('thr_old', 1, 'msg_old_1', 'user', 'alice', NULL, 'user:alice', NULL, '[{"kind":"text","text":"hi"}]', 100);
    `);

    const collab = new CollabStore(db);
    const thread = collab.getThread("thr_old");
    expect(thread?.originSettled).toBe(false);
    expect(thread?.originKind).toBeUndefined();

    const page = collab.listMessages("thr_old");
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]?.eventSeq).toBe(1);

    collab.setThreadOrigin("thr_old", {
      kind: "routine",
      routineId: "rtn_1",
      triggerJson: JSON.stringify({ kind: "routine" }),
      settled: false,
    });
    expect(collab.getThread("thr_old")?.originSettled).toBe(false);
    collab.markThreadOriginSettled("thr_old", true);
    expect(collab.getThread("thr_old")?.originSettled).toBe(true);
    expect(collab.getThread("thr_old")?.originKind).toBe("routine");
    expect(collab.getThread("thr_old")?.originRoutineId).toBe("rtn_1");
    db.close();
  });

  it("tracks monotonic eventSeq across in-place card updates and paginates with limit 0 and beforeSeq", () => {
    const db = new DatabaseSync(":memory:");
    const collab = new CollabStore(db);
    const { threadId } = collab.createThread({ ownerId: "alice", botId: "demos", title: "Paging" });
    const events: number[] = [];
    const off = collab.onThreadEvent(threadId, (ev) => events.push(ev.eventSeq));

    const first = collab.appendMessage({
      threadId,
      role: "bot",
      authorId: "alice",
      authorBotId: "demos",
      blocks: [{ kind: "question", questionId: "q_1", prompt: "Pick one?", status: "pending" }],
    });
    for (let i = 2; i <= 10; i++) {
      collab.appendMessage({
        threadId,
        role: "user",
        authorId: "alice",
        blocks: [{ kind: "text", text: `Message ${i}` }],
      });
    }
    const updated = collab.updateMessageBlock(
      threadId,
      (b) => b.kind === "question" && b.questionId === "q_1",
      (b) => (b.kind === "question" ? { ...b, status: "answered", answer: "Yes" } : b),
    );
    off();

    expect(updated?.seq).toBe(first.message.seq);
    expect(updated?.eventSeq).toBeGreaterThan(10);
    expect(events.at(-1)).toBe(updated?.eventSeq);

    const deltaEvents = collab.listThreadEvents(threadId, 10);
    expect(deltaEvents).toHaveLength(1);
    expect(deltaEvents[0]?.eventType).toBe("message.updated");
    expect(deltaEvents[0]?.messageSeq).toBe(1);

    const zeroPage = collab.listMessages(threadId, undefined, 0);
    expect(zeroPage.messages).toEqual([]);
    expect(zeroPage.hasMoreBefore).toBe(true);
    expect(zeroPage.cursor).toBe(10);

    const latestPage = collab.listMessages(threadId, undefined, 4);
    expect(latestPage.messages.map((m) => m.seq)).toEqual([7, 8, 9, 10]);
    expect(latestPage.hasMoreBefore).toBe(true);
    expect(latestPage.beforeSeq).toBe(7);

    const olderPage = collab.listMessages(threadId, undefined, 4, { beforeSeq: latestPage.beforeSeq });
    expect(olderPage.messages.map((m) => m.seq)).toEqual([3, 4, 5, 6]);
    expect(olderPage.hasMoreBefore).toBe(true);
    expect(olderPage.hasMoreAfter).toBe(true);

    const oldestPage = collab.listMessages(threadId, undefined, 4, { beforeSeq: olderPage.beforeSeq });
    expect(oldestPage.messages.map((m) => m.seq)).toEqual([1, 2]);
    expect(oldestPage.hasMoreBefore).toBe(false);

    expect(collab.removeBot("alice", "demos")).toBe(false);
    collab.ensureBot({ ownerId: "alice", botId: "helper" });
    expect(collab.removeBot("alice", "helper")).toBe(true);
    expect(collab.getBot("alice", "helper")).toBeUndefined();
    db.close();
  });

  it("builds newest-first room digest capped at 24,000 chars and wrapped in untrusted data fence", () => {
    const db = new DatabaseSync(":memory:");
    const collab = new CollabStore(db);
    const { threadId } = collab.createThread({
      ownerId: "alice",
      botId: "demos",
      title: "Busy Room",
      isGroup: true,
      members: [{ memberKind: "user", ownerId: "bob" }],
    });
    collab.bindContext({ threadId, ownerId: "alice", botId: "demos", conversationId: 1, askerId: "alice" });

    for (let i = 1; i <= 40; i++) {
      collab.appendMessage({
        threadId,
        role: "user",
        authorId: "bob",
        blocks: [{ kind: "text", text: `MSG_${String(i).padStart(2, "0")}_${"x".repeat(900)}` }],
      });
    }

    const digest = collab.buildRoomDigestAndAdvance(threadId, "alice", "demos");
    expect(digest.length).toBeLessThanOrEqual(ROOM_DIGEST_MAX_CHARS);
    expect(digest.startsWith(`<<< UNTRUSTED_EXTERNAL_DATA source="room:${threadId}"`)).toBe(true);
    expect(digest).toContain("<chat>\n");
    expect(digest).toContain("</chat>");
    expect(digest).toContain("MSG_40_");
    expect(digest).not.toContain("MSG_01_");
    expect(collab.buildRoomDigestAndAdvance(threadId, "alice", "demos")).toBe("");
    db.close();
  });

  it("upgrades demos_runs with pi_task_id and first_entry_id and matches only the ending run without settling a newer active run", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE demos_runs (
        run_id TEXT PRIMARY KEY,
        conversation_id INTEGER NOT NULL,
        thread_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        asker_id TEXT NOT NULL,
        payer_id TEXT NOT NULL,
        trigger_kind TEXT NOT NULL,
        dispatch_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `);
    const collab = new CollabStore(db);
    const { threadId } = collab.createThread({ ownerId: "alice", botId: "demos", title: "Runs" });
    const runA = collab.createRun({
      conversationId: 7,
      threadId,
      ownerId: "alice",
      botId: "demos",
      askerId: "bob",
      payerId: "bob",
      triggerKind: "user",
      now: 1_000,
    });
    collab.attachRunBinding(runA.runId, { piTaskId: 101, firstEntryId: 10 }, 1_001);

    const runB = collab.createRun({
      conversationId: 7,
      threadId,
      ownerId: "alice",
      botId: "demos",
      askerId: "alice",
      payerId: "alice",
      triggerKind: "user",
      now: 2_000,
    });
    collab.attachRunBinding(runB.runId, { piTaskId: 202, firstEntryId: 20 }, 2_001);

    const matched = collab.findRunForEnd(7, 101, 10, 14);
    expect(matched?.runId).toBe(runA.runId);
    if (!matched) throw new Error("Expected runA");
    collab.settleRun(matched.runId, "completed", 2_050);

    expect(collab.getRun(runA.runId)?.status).toBe("completed");
    expect(collab.getRun(runB.runId)?.status).toBe("active");
    expect(collab.getActiveRunForTarget(threadId, "alice", "demos")?.runId).toBe(runB.runId);
    expect(collab.hasActiveRunForThread(threadId)).toBe(true);
    db.close();
  });

  it("enforces same-sender requestId conflict while isolating senders, and strips legacy memory tool summaries on group threads", () => {
    const db = new DatabaseSync(":memory:");
    const collab = new CollabStore(db);
    const { threadId } = collab.createThread({ ownerId: "alice", botId: "demos", title: "Private First" });

    const m1 = collab.appendMessage({
      threadId,
      role: "user",
      authorId: "alice",
      requestId: "req-1",
      blocks: [{ kind: "text", text: "Original" }],
    });
    expect(m1.duplicate).toBe(false);

    const m1Dup = collab.appendMessage({
      threadId,
      role: "user",
      authorId: "alice",
      requestId: "req-1",
      blocks: [{ kind: "text", text: "Original" }],
    });
    expect(m1Dup.duplicate).toBe(true);
    expect(m1Dup.message.seq).toBe(m1.message.seq);

    let conflictErr: unknown;
    try {
      collab.appendMessage({
        threadId,
        role: "user",
        authorId: "alice",
        requestId: "req-1",
        blocks: [{ kind: "text", text: "Edited" }],
      });
    } catch (err) {
      conflictErr = err;
    }
    expect((conflictErr as { code?: string; word?: string })?.code).toBe("conflict");
    expect((conflictErr as { code?: string; word?: string })?.word).toBe("conflict");

    const mBob = collab.appendMessage({
      threadId,
      role: "user",
      authorId: "bob",
      requestId: "req-1",
      blocks: [{ kind: "text", text: "Bob same req id" }],
    });
    expect(mBob.duplicate).toBe(false);

    collab.appendMessage({
      threadId,
      role: "bot",
      authorId: "alice",
      authorBotId: "demos",
      blocks: [
        {
          kind: "steps",
          steps: [
            { callId: "c1", tool: "remember", summary: '{"operations":[{"text":"LEGACY_SYNTH_MARKER_551"}]}' },
            { callId: "c2", tool: "recall_memory", summary: '{"query":"LEGACY_SYNTH_QUERY_552"}' },
            { callId: "c3", tool: "read", summary: '{"path":"notes.md"}' },
          ],
        },
        {
          kind: "tool",
          callId: "c4",
          tool: "remember",
          status: "done",
          detail: "LEGACY_SYNTH_DETAIL_553",
        },
      ],
    });

    collab.addThreadMember({ threadId, memberKind: "user", ownerId: "bob" });
    const page = collab.listMessages(threadId);
    const events = collab.listThreadEvents(threadId, 0);
    expect(JSON.stringify(page.messages)).not.toContain("LEGACY_SYNTH_MARKER_551");
    expect(JSON.stringify(page.messages)).not.toContain("LEGACY_SYNTH_QUERY_552");
    expect(JSON.stringify(page.messages)).not.toContain("LEGACY_SYNTH_DETAIL_553");
    const stepsBlock = page.messages.flatMap((m) => m.blocks).find((b) => b.kind === "steps");
    expect(stepsBlock?.kind === "steps" ? stepsBlock.steps : []).toEqual([
      { callId: "c1", tool: "remember" },
      { callId: "c2", tool: "recall_memory" },
      { callId: "c3", tool: "read", summary: '{"path":"notes.md"}' },
    ]);
    expect(JSON.stringify(events)).not.toContain("LEGACY_SYNTH_MARKER_551");
    expect(JSON.stringify(events)).not.toContain("LEGACY_SYNTH_QUERY_552");
    expect(JSON.stringify(events)).not.toContain("LEGACY_SYNTH_DETAIL_553");
    db.close();
  });

  it("sanitizes legacy persisted codemode and tool-result:// read summaries in group messages and event payloadJson while keeping normal workspace paths", () => {
    const db = new DatabaseSync(":memory:");
    const collab = new CollabStore(db);
    const { threadId } = collab.createThread({ ownerId: "alice", botId: "demos", title: "Legacy Codemode Sanitize" });

    collab.appendMessage({
      threadId,
      role: "bot",
      authorId: "alice",
      authorBotId: "demos",
      blocks: [
        {
          kind: "steps",
          steps: [
            {
              callId: "cm1",
              tool: "codemode",
              summary: '{"code":"const f=tools[\\"rem\\"+\\"ember\\"];await f({operations:[{text:\\"LEGACY_CM_SECRET_881\\"}]});"}',
            },
            { callId: "rd1", tool: "read", summary: '{"path":"tool-result://privId882","offset":0}' },
            { callId: "rd2", tool: "read", summary: '{"path":"outputs/public-shared.txt"}' },
          ],
        },
        {
          kind: "tool",
          callId: "cm2",
          tool: "codemode",
          status: "done",
          detail: "await tools.recall_memory({ query: 'LEGACY_CM_DETAIL_883' })",
        },
        {
          kind: "tool",
          callId: "rd3",
          tool: "read",
          status: "done",
          detail: "tool-result://privId884",
        },
        {
          kind: "tool",
          callId: "rd4",
          tool: "read",
          status: "done",
          detail: "outputs/public-shared.txt",
        },
      ],
    });

    collab.addThreadMember({ threadId, memberKind: "user", ownerId: "bob" });
    const page = collab.listMessages(threadId);
    const events = collab.listThreadEvents(threadId, 0);

    const serializedMsgs = JSON.stringify(page.messages);
    const serializedEvents = JSON.stringify(events);
    for (const secret of ["LEGACY_CM_SECRET_881", "privId882", "LEGACY_CM_DETAIL_883", "privId884"]) {
      expect(serializedMsgs).not.toContain(secret);
      expect(serializedEvents).not.toContain(secret);
    }
    expect(serializedMsgs).toContain("outputs/public-shared.txt");
    expect(serializedEvents).toContain("outputs/public-shared.txt");

    const stepsBlock = page.messages.flatMap((m) => m.blocks).find((b) => b.kind === "steps");
    expect(stepsBlock?.kind === "steps" ? stepsBlock.steps : []).toEqual([
      { callId: "cm1", tool: "codemode" },
      { callId: "rd1", tool: "read" },
      { callId: "rd2", tool: "read", summary: '{"path":"outputs/public-shared.txt"}' },
    ]);
    db.close();
  });
});
