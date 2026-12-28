import { join } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { cardPredicate, type DemosThreadMessage } from "../src/collab.ts";
import { DemosConnection } from "../src/connection.ts";
import { CollabStore, type MessageBlock, ROOM_DIGEST_MAX_CHARS } from "../src/index.ts";
import { type CardBatch, withCardTarget } from "../src/tool-gate.ts";
import { makeDataDir } from "./support.ts";

describe("CollabStore schema upgrade, pagination, events and room digest", () => {
  it("upgrades existing demos_threads and demos_messages tables with origin_* and event_seq columns", () => {
    const db = new DemosConnection(":memory:");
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
    const db = new DemosConnection(":memory:");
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
    const db = new DemosConnection(":memory:");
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
    const db = new DemosConnection(":memory:");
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
    const db = new DemosConnection(":memory:");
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
    const db = new DemosConnection(":memory:");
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

describe("updating earlier message blocks", () => {
  const question = { kind: "question", questionId: "q", prompt: "Choose", status: "pending" } as const;
  const approval = {
    kind: "device_work",
    workId: "w",
    connector: "ext",
    action: "publish",
    summary: "Publish",
    payloadJson: "{}",
    status: "pending",
  } as const;
  const text = { kind: "text", text: "More" } as const;

  function setup() {
    const db = new DemosConnection(":memory:");
    const store = new CollabStore(db);
    const { threadId } = store.createThread({ ownerId: "alice", botId: "demos" });
    const append = (blocks: MessageBlock[], id = threadId) =>
      store.appendMessage({ threadId: id, role: "bot", authorId: "alice", blocks }).message;
    const pad = (count: number) => {
      for (let i = 0; i < count; i++) append([text]);
    };
    const answer = () =>
      store.updateMessageBlock(
        threadId,
        (b) => b.kind === "question" && b.questionId === question.questionId,
        (b) => (b.kind === "question" ? { ...b, status: "answered", answer: "A" } : b),
      );
    return { db, store, threadId, append, pad, answer };
  }

  for (const card of [question, approval]) {
    it.each([50, 51, 151])(`updates the original ${card.kind} at position %i from the end once`, (position) => {
      const { db, store, threadId, append, pad, answer } = setup();
      append([text]);
      const original = append([card]);
      pad(position - 1);
      const cursor = store.latestEventSeq(threadId);
      const notifications: number[] = [];
      const off = store.onThreadEvent(threadId, (event) => notifications.push(event.eventSeq));
      const updated =
        card.kind === "question"
          ? answer()
          : store.updateMessageBlock(
              threadId,
              (b) => b.kind === "device_work" && b.workId === card.workId,
              (b) => (b.kind === "device_work" ? { ...b, status: "declined" } : b),
            );
      off();
      const block = card.kind === "question" ? { ...card, status: "answered", answer: "A" } : { ...card, status: "declined" };
      const expected = { ...original, eventSeq: cursor + 1, blocks: [block] };
      expect.soft(updated).toEqual(expected);
      expect.soft(store.listMessages(threadId, 1, 1).messages).toEqual([expected]);
      expect
        .soft(store.listThreadEvents(threadId, cursor))
        .toMatchObject([
          { eventType: "message.updated", eventSeq: cursor + 1, messageSeq: 2, messageId: original.messageId, message: expected },
        ]);
      expect.soft(notifications).toEqual([cursor + 1]);
      db.close();
    });
  }

  it("finds the newest match across gaps and updates only the first matching block in that thread", () => {
    const { db, store, threadId, append, pad, answer } = setup();
    const older = append([question]);
    pad(50);
    const target = append([text, question, approval, question]);
    db.prepare("UPDATE demos_threads SET next_seq = 500 WHERE thread_id = ?").run(threadId);
    pad(50);
    const other = store.createThread({ ownerId: "bob", botId: "demos" });
    const bait = append([question], other.threadId);
    expect(answer()).toMatchObject({
      messageId: target.messageId,
      blocks: [text, { ...question, status: "answered", answer: "A" }, approval, question],
    });
    expect(store.listMessages(threadId, 0, 1).messages).toEqual([older]);
    expect(store.listMessages(other.threadId).messages).toEqual([bait]);
    expect(store.listThreadEvents(other.threadId, bait.eventSeq)).toEqual([]);
    db.close();
  });

  it.each([0, 100, 117])("leaves %i messages untouched when only another thread matches", (count) => {
    const { db, store, threadId, append, pad, answer } = setup();
    pad(count);
    const other = store.createThread({ ownerId: "bob", botId: "demos" });
    const bait = append([question], other.threadId);
    const cursor = store.latestEventSeq(threadId);
    const changes = () => db.prepare("SELECT total_changes() AS n").get()?.n;
    const before = changes();
    const notifications: number[] = [];
    const off = store.onThreadEvent(threadId, (e) => notifications.push(e.eventSeq));
    expect(answer()).toBeUndefined();
    off();
    expect(changes()).toBe(before);
    expect(notifications).toEqual([]);
    expect(store.latestEventSeq(threadId)).toBe(cursor);
    expect(store.listThreadEvents(threadId, cursor)).toEqual([]);
    expect(store.listMessages(other.threadId).messages).toEqual([bait]);
    db.close();
  });

  it("rolls back the card, event and deferred notification together before a successful retry", async () => {
    const { db, store, threadId, append, pad, answer } = setup();
    const original = append([question]);
    pad(150);
    const cursor = store.latestEventSeq(threadId);
    const notifications: number[] = [];
    const off = store.onThreadEvent(threadId, (e) => notifications.push(e.eventSeq));
    await expect(
      store.runSerializedWrite(() => {
        expect(answer()?.eventSeq).toBe(cursor + 1);
        expect(notifications).toEqual([]);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(store.listMessages(threadId, 0, 1).messages).toEqual([original]);
    expect(store.latestEventSeq(threadId)).toBe(cursor);
    expect(store.listThreadEvents(threadId, cursor)).toEqual([]);
    expect(notifications).toEqual([]);
    await store.runSerializedWrite(answer);
    off();
    expect(notifications).toEqual([cursor + 1]);
    expect(store.listThreadEvents(threadId, cursor)).toHaveLength(1);
    db.close();
  });

  it("keeps private sibling data in storage but redacts it from group history and update events", () => {
    const { db, store, threadId, append, pad, answer } = setup();
    const detail = "tool-result://private-item";
    append([question, { kind: "tool", tool: "read", callId: "read", status: "done", detail }]);
    pad(51);
    store.addThreadMember({ threadId, memberKind: "user", ownerId: "bob" });
    const cursor = store.latestEventSeq(threadId);
    expect(answer()?.blocks[1]).toMatchObject({ detail });
    const history = store.listMessages(threadId, 0, 1).messages;
    const events = store.listThreadEvents(threadId, cursor);
    expect(events).toMatchObject([{ eventType: "message.updated", message: history[0] }]);
    expect(JSON.stringify([history, events])).not.toContain(detail);
    db.close();
  });
});

describe("append statement lifetime", () => {
  const targets = [
    "SELECT next_seq, next_event_seq, title FROM demos_threads",
    "INSERT INTO demos_messages (",
    "UPDATE demos_threads SET next_seq =",
    "INSERT OR REPLACE INTO demos_thread_events (",
  ];

  function fixture(failure?: { at: number; during: string }) {
    const db = new DemosConnection(":memory:");
    const store = new CollabStore(db);
    const { threadId } = store.createThread({ ownerId: "alice", botId: "demos", title: "Conversation" });
    const append = (text = "First", id = threadId) =>
      store.appendMessage({ threadId: id, role: "user", authorId: "alice", requestId: "r1", blocks: [{ kind: "text", text }] });
    const notifications: number[] = [];
    const messages: number[] = [];
    store.onThreadEvent(threadId, (e) => notifications.push(e.eventSeq));
    store.onThreadMessage(threadId, (msg) => messages.push(msg.seq));
    const trace: string[] = [];
    const prepare = db.prepare.bind(db);
    const primary = new Error("append operation failed");
    const secondary = new Error("statement close failed");
    const fault = (pos: number, phase: string) => {
      trace.push(phase + pos);
      if (failure?.at === pos && (failure.during === phase || (failure.during === "both" && phase !== "prepare"))) {
        throw phase === "close" ? secondary : primary;
      }
    };
    db.prepare = (sql) => {
      const pos = targets.findIndex((prefix) => sql.startsWith(prefix)) + 1;
      if (!pos) return prepare(sql);
      fault(pos, "prepare");
      const statement = prepare(sql);
      if (!("close" in statement) || typeof statement.close !== "function") throw new Error("StatementSync.close required");
      const close = statement.close.bind(statement);
      const operation = pos === 1 ? "get" : "run";
      const execute = statement[operation].bind(statement);
      Object.defineProperty(statement, operation, {
        value: (...params: SQLInputValue[]) => {
          const result = execute(...params);
          fault(pos, "execute");
          return result;
        },
      });
      Object.defineProperty(statement, "close", {
        value: () => {
          close();
          fault(pos, "close");
        },
      });
      return statement;
    };
    const state = () => prepare("SELECT next_seq, next_event_seq, title FROM demos_threads WHERE thread_id = ?").get(threadId);
    return {
      db,
      store,
      threadId,
      append,
      notifications,
      messages,
      trace,
      state,
      primary,
      secondary,
      retry: () => {
        failure = undefined;
      },
    };
  }

  const success = [1, 2, 3, 4].flatMap((n) => ["prepare" + n, "execute" + n, "close" + n]);

  it("closes each before the next statement or listener, preserving titles and request identity", () => {
    const { db, store, threadId, append, messages, notifications, trace, state } = fixture();
    try {
      const observed: string[][] = [];
      store.onThreadEvent(threadId, () => observed.push(trace.slice()));
      const result = append();
      expect(trace).toEqual(success);
      expect(observed).toEqual([success]);
      expect(state()).toEqual({ next_seq: 2, next_event_seq: 2, title: "First" });
      expect(append()).toEqual({ ...result, duplicate: true });
      expect(() => append("Changed")).toThrow(/requestId/);
      expect(trace).toEqual(success);
      expect(messages).toEqual([1]);
      expect(notifications).toEqual([1]);
      trace.length = 0;
      expect(() => append("First", "missing")).toThrow("not found");
      expect(trace).toEqual(success.slice(0, 3));
    } finally {
      db.close();
    }
  });

  for (const during of ["prepare", "execute", "close", "both"]) {
    it.each([1, 2, 3, 4])(`rolls back a ${during} failure at statement %i before one successful retry`, (at) => {
      const { db, store, threadId, append, messages, notifications, trace, state, retry, primary, secondary } = fixture({ at, during });
      try {
        let error: unknown;
        try {
          append();
        } catch (err) {
          error = err;
        }
        if (during === "both") {
          expect(error).toBeInstanceOf(AggregateError);
          expect(error).toMatchObject({ cause: primary, errors: [primary, secondary] });
        } else {
          expect(error).toBe(during === "close" ? secondary : primary);
        }
        expect(trace).toEqual(success.slice(0, at * 3 - (during === "prepare" ? 2 : 0)));
        expect(state()).toEqual({ next_seq: 1, next_event_seq: 1, title: "Conversation" });
        expect(store.listMessages(threadId).messages).toEqual([]);
        expect(store.listThreadEvents(threadId, 0)).toEqual([]);
        expect(messages).toEqual([]);
        expect(notifications).toEqual([]);
        retry();
        trace.length = 0;
        expect(db.prepare("SELECT * FROM demos_card_pending").all()).toEqual([]);
        expect(db.prepare("SELECT * FROM demos_card_locations").all()).toEqual([]);
        expect(append().message).toMatchObject({ seq: 1, eventSeq: 1 });
        expect(append().duplicate).toBe(true);
        expect(trace).toEqual(success);
        expect(messages).toEqual([1]);
        expect(notifications).toEqual([1]);
        expect(store.listThreadEvents(threadId, 0)).toHaveLength(1);
      } finally {
        db.close();
      }
    });
  }
});

describe("verified card locations", () => {
  const question = (questionId: string): MessageBlock => ({ kind: "question", questionId, status: "pending", prompt: "Choose" });
  const text: MessageBlock = { kind: "text", text: "Other" };
  const keep = (b: MessageBlock) => b;
  function fixture(db: DemosConnection) {
    const store = new CollabStore(db);
    const make = () => store.createThread({ ownerId: "alice", botId: "demos" }).threadId;
    const append = (threadId: string, blocks: MessageBlock[], requestId?: string) =>
      store.appendMessage({ threadId, role: "bot", blocks, ...(requestId ? { requestId } : {}) }).message;
    const find = (threadId: string, id: string, group?: CardBatch, update: (block: MessageBlock) => MessageBlock = keep) => {
      let result: DemosThreadMessage | undefined;
      withCardTarget("question", id, group, (test) => {
        result = store.updateMessageBlock(threadId, cardPredicate(test), update);
      });
      return result;
    };
    return { store, make, append, find };
  }

  it("retains the latest verified row across replay, reopen and a second writer, and blocks it on an unverified edit", async () => {
    const path = join(makeDataDir(), "probe.sqlite");
    const first = new DemosConnection(path);
    const original = fixture(first);
    const a = original.make(),
      b = original.make();
    original.append(a, [question("q")], "old");
    original.append(b, [question("q")]);
    original.append(a, [text, question("q"), question("q")]);
    original.append(a, [text]);
    expect(original.append(a, [question("q")], "old").seq).toBe(1);
    first.close();
    const db = new DemosConnection(path);
    const second = new DemosConnection(path);
    try {
      const { store, find } = fixture(db);
      const position = () =>
        db.prepare("SELECT seq FROM demos_card_locations WHERE thread_id=? AND kind='question' AND card_id='q'").get(a)?.seq;
      expect(position()).toBe(2);
      const changed = await store.runSerializedWrite(() =>
        find(a, "q", undefined, (b) => (b.kind === "question" ? { ...b, status: "answered", answer: "B" } : b)),
      );
      expect(changed).toMatchObject({ seq: 2, blocks: [text, { answer: "B" }, question("q")] });
      expect(db.prepare("SELECT * FROM demos_card_pending").all()).toEqual([]);
      second.prepare("UPDATE demos_messages SET blocks_json=? WHERE thread_id=? AND seq=3").run(JSON.stringify([question("q")]), a);
      for (let i = 0; i < 2; i++) expect((await store.runSerializedWrite(() => find(a, "q")))?.seq).toBe(3);
      expect(position()).toBe(2);
      expect(db.prepare("SELECT seq FROM demos_card_pending").all()).toEqual([{ seq: 3 }]);
      expect((await store.runSerializedWrite(() => find(b, "q")))?.seq).toBe(1);
      expect(
        store.updateMessageBlock(
          a,
          (b) => b.kind === "question",
          () => question("z"),
        )?.seq,
      ).toBe(3);
      expect((await store.runSerializedWrite(() => find(a, "q")))?.seq).toBe(2);
      expect((await store.runSerializedWrite(() => find(a, "z")))?.seq).toBe(3);
      expect(db.prepare("SELECT 1 FROM demos_card_locations WHERE card_id='z'").get()).toBeUndefined();
    } finally {
      second.close();
      db.close();
    }
  });

  it("marks both ends of a move and both identities of a replacement with recursive triggers off", async () => {
    const db = new DemosConnection(":memory:");
    try {
      const { make, append, find, store } = fixture(db);
      const a = make(),
        b = make();
      const displaced = append(a, [question("q")]);
      append(b, [question("q")]);
      append(b, [text]);
      db.exec("PRAGMA recursive_triggers=OFF");
      db.prepare(`INSERT OR REPLACE INTO demos_messages(thread_id,seq,message_id,role,sender_key,blocks_json,created_at)
          VALUES(?,2,?,'bot','s',?,0)`).run(b, displaced.messageId, JSON.stringify([question("q")]));
      const marks = () => db.prepare("SELECT thread_id,seq FROM demos_card_pending").all();
      expect(marks()).toEqual(
        expect.arrayContaining([
          { thread_id: a, seq: 1 },
          { thread_id: b, seq: 2 },
        ]),
      );
      expect(await store.runSerializedWrite(() => find(a, "q"))).toBeUndefined();
      expect((await store.runSerializedWrite(() => find(b, "q")))?.seq).toBe(2);
      db.prepare("UPDATE demos_messages SET thread_id=?,seq=4 WHERE thread_id=? AND seq=1").run(a, b);
      expect(marks()).toEqual(
        expect.arrayContaining([
          { thread_id: b, seq: 1 },
          { thread_id: a, seq: 4 },
        ]),
      );
      expect((await store.runSerializedWrite(() => find(a, "q")))?.seq).toBe(4);
      db.prepare("DELETE FROM demos_messages WHERE thread_id=? AND seq=4").run(a);
      expect(await store.runSerializedWrite(() => find(a, "q"))).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it.each(["older pointer", "missing metadata", "unsupported version", "recreated trigger", "dirty mark removed"])(
    "starts at the tail after %s",
    async (damage) => {
      const db = new DemosConnection(":memory:");
      try {
        const init = fixture(db);
        const a = init.make();
        init.append(a, [question("q")]);
        init.append(a, [question("q")]);
        init.append(a, [text]);
        let expected = 2;
        if (damage === "older pointer") db.exec("UPDATE demos_card_locations SET seq=1");
        else if (damage === "missing metadata") db.exec("DELETE FROM demos_card_state");
        else if (damage === "unsupported version") db.exec("UPDATE demos_card_state SET version=2");
        else {
          if (damage === "recreated trigger") {
            const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE name='demos_card_update'").get()?.sql;
            if (typeof sql !== "string") throw new Error("missing trigger");
            db.exec("DROP TRIGGER demos_card_update");
            db.prepare("UPDATE demos_messages SET blocks_json=? WHERE seq=3").run(JSON.stringify([question("q")]));
            db.exec(sql);
          } else {
            db.prepare("UPDATE demos_messages SET blocks_json=? WHERE seq=3").run(JSON.stringify([question("q")]));
            db.exec("DELETE FROM demos_card_pending");
          }
          expected = 3;
        }
        const { store, find } = fixture(db);
        let calls = 0;
        const msg = await store.runSerializedWrite(() =>
          find(a, "q", undefined, (b) => {
            calls++;
            return b;
          }),
        );
        expect(msg?.seq).toBe(expected);
        expect(calls).toBe(1);
        expect(store.listThreadEvents(a, 3).map((e) => e.messageSeq)).toEqual([expected]);
      } finally {
        db.close();
      }
    },
  );

  it("rolls back positions, uncertainty, messages and both notification streams before retry", async () => {
    const path = join(makeDataDir(), "rollback.sqlite");
    const db = new DemosConnection(path);
    const other = new DemosConnection(path);
    try {
      const { make, store, find, append } = fixture(db);
      const a = make();
      append(a, [question("a")]);
      const seen: number[] = [],
        events: number[] = [];
      store.onThreadMessage(a, (m) => seen.push(m.eventSeq));
      store.onThreadEvent(a, (e) => events.push(e.eventSeq));
      const locations = () => other.prepare("SELECT card_id,seq FROM demos_card_locations ORDER BY card_id").all();
      await expect(
        store.runSerializedWrite(() => {
          append(a, [question("a")]);
          find(a, "a", undefined, () => question("b"));
          throw new Error("abort");
        }),
      ).rejects.toThrow("abort");
      expect(locations()).toEqual([{ card_id: "a", seq: 1 }]);
      expect(other.prepare("SELECT * FROM demos_card_pending").all()).toEqual([]);
      expect([seen, events]).toEqual([[], []]);
      let inner: Promise<void> | undefined;
      await store.runSerializedWrite(() => {
        append(a, [question("b")]);
        inner = store.runSerializedWrite<void>(() => {
          append(a, [question("a")]);
          throw new Error("inner");
        });
        expect(find(a, "a")?.seq).toBe(1);
        expect(append(a, [question("a")]).seq).toBe(3);
        expect(locations()).toEqual([{ card_id: "a", seq: 1 }]);
      });
      await expect(inner).rejects.toThrow("inner");
      expect(locations()).toEqual([
        { card_id: "a", seq: 3 },
        { card_id: "b", seq: 2 },
      ]);
      expect(seen).toEqual([2, 3, 4]);
      expect(events).toEqual(seen);
    } finally {
      other.close();
      db.close();
    }
  });

  it.each([3, 50])("does not share progress across %i threads, even when all ids repeat", async (n) => {
    const db = new DemosConnection(":memory:");
    try {
      const { make, append, find, store } = fixture(db);
      const ids = Array.from({ length: n }, (_, i) => String(i));
      const threads = ids.map(() => make());
      const group = { kind: "question", ids: new Set(ids) } as const;
      for (const t of threads) {
        append(t, ids.map(question));
        append(t, [text]);
      }
      db.exec("DELETE FROM demos_card_locations");
      await store.runSerializedWrite(() => {
        for (let round = 0; round < 2; round++) {
          for (const [i, t] of threads.entries()) {
            const msg = find(t, String((i + round) % n), group);
            expect(msg).toMatchObject({ threadId: t, seq: 1 });
          }
        }
      });
      for (const t of threads) expect(store.listThreadEvents(t, 2).map((e) => e.messageSeq)).toEqual([1, 1]);
    } finally {
      db.close();
    }
  });

  it("invalidates an exhausted thread and remembered ids after an out-of-band write without cursor changes", async () => {
    const db = new DemosConnection(":memory:");
    try {
      const { store, find, append, make } = fixture(db);
      const a = make(),
        b = make();
      const g = { kind: "question", ids: new Set(["a", "b", "c"]) } as const;
      append(a, [question("a"), question("b")]);
      append(a, [text]);
      append(b, [question("c")]);
      db.exec("DELETE FROM demos_card_locations");
      const edit = db.prepare("UPDATE demos_messages SET blocks_json=? WHERE thread_id=? AND seq=2");
      await store.runSerializedWrite(() => {
        expect(find(a, "c", g)).toBeUndefined();
        expect(find(b, "c", g)?.seq).toBe(1);
        edit.run(JSON.stringify([question("c"), question("b")]), a);
        expect(find(a, "c", g)?.seq).toBe(2);
        expect(find(a, "b", g)?.seq).toBe(2);
        edit.run(JSON.stringify([text]), a);
        expect(find(a, "b", g)?.seq).toBe(1);
        expect(find(a, "c", g)).toBeUndefined();
      });
    } finally {
      db.close();
    }
  });
});

it("does not index existing messages on open or when an old card changes state", async () => {
  const db = new DemosConnection(":memory:");
  const origin = new DemosConnection(":memory:");
  try {
    new CollabStore(origin);
    for (const { sql } of origin
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name IN ('demos_messages','demos_threads')")
      .all()) {
      if (typeof sql !== "string") throw new Error("missing table");
      db.exec(sql);
    }
    db.exec(`INSERT INTO demos_threads(thread_id,owner_id,primary_bot_id,title,next_seq,next_event_seq,created_at,updated_at)
      VALUES('legacy','alice','demos','Conversation',2,2,0,0)`);
    db.prepare(`INSERT INTO demos_messages(thread_id,seq,event_seq,message_id,role,sender_key,blocks_json,created_at)
      VALUES('legacy',1,1,'old','bot','bot',?,0)`).run(
      JSON.stringify([{ kind: "question", questionId: "old", prompt: "Pick", status: "pending" }]),
    );
    const store = new CollabStore(db);
    expect(db.prepare("SELECT * FROM demos_card_locations").all()).toEqual([]);
    await store.runSerializedWrite(() =>
      withCardTarget("question", "old", undefined, (test) => {
        expect(
          store.updateMessageBlock("legacy", cardPredicate(test), (b) => (b.kind === "question" ? { ...b, status: "answered" } : b))?.seq,
        ).toBe(1);
      }),
    );
    expect(store.listThreadEvents("legacy", 1).map((e) => e.messageSeq)).toEqual([1]);
    expect(db.prepare("SELECT * FROM demos_card_locations").all()).toEqual([]);
  } finally {
    origin.close();
    db.close();
  }
});
