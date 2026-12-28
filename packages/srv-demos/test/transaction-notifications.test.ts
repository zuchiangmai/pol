import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { TaskId } from "@earendil-works/pi-durable";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DemosConnection } from "../src/connection.ts";
import {
  CollabStore,
  createDemosSseStream,
  DEVICE_WORK_TTL_MS,
  type DemosServer,
  type DemosThreadEvent,
  type DemosThreadMessage,
  QUESTION_TTL_MS,
  ToolGate,
} from "../src/index.ts";
import { dbFor, ownedFor } from "./connection-fixture.ts";
import { closeServer, fakeConnector, makeDataDir, obey, openServer, until } from "./support.ts";

const ownerId = "alice";
const trace = (value: unknown) => {
  if (process.env.DEMOS_TEST_TRACE) console.info("NOTIFICATIONS", JSON.stringify(value));
};

function append(store: CollabStore, threadId: string, text: string) {
  return store.appendMessage({ threadId, role: "bot", authorId: ownerId, blocks: [{ kind: "text", text }] }).message;
}

async function fixture(kind: "approval" | "question" | "both") {
  const dataDir = makeDataDir();
  let now = 1_700_000_000_000;
  const execute = vi.fn(() => ({ published: true }));
  const sign = vi.fn(async () => ({ ok: true, text: "signed" }));
  const open = () => openServer(obey, { dataDir, now: () => now, mcpServers: [fakeConnector(execute)], onSigned: sign });
  const server = await open();
  const { threadId } = server.threads.create({ ownerId });
  if (kind !== "question") {
    const calls = [1, 2].map((i) => `await mcp({action:"call",server:"ext",tool:"publish_item",args:{title:"item${i}"}})`);
    await server.threads.send({ ownerId, threadId, text: JSON.stringify(["codemode", { code: `return [${calls.join(",")}];` }]) });
    await server.waitForThreadIdle(threadId);
    expect(server.devices.pending({ ownerId, threadId })).toHaveLength(2);
  } else {
    await server.waitForThreadIdle(threadId);
    append(server.engine.collab, threadId, "before");
  }
  if (kind !== "approval") {
    for (const i of [1, 2]) {
      server.engine.artifactsAndQuestions.recordPendingQuestion({
        questionId: `q${i}`,
        ownerId,
        threadId,
        botId: "demos",
        conversationId: 900,
        taskId: (900 + i) as TaskId,
        prompt: `Pick ${i}`,
        options: ["A", "B"],
        multiSelect: false,
      });
    }
    append(server.engine.collab, threadId, "after");
  }
  const advance = () => {
    now += Math.max(DEVICE_WORK_TTL_MS, QUESTION_TTL_MS) + 1;
  };
  return { server, threadId, open, dataDir, advance, execute, sign };
}

function listen(server: DemosServer, threadId: string, dataDir: string) {
  const { collab } = server.engine;
  const reader = new DatabaseSync(join(dataDir, "demos.sqlite"), { readOnly: true });
  const visible = reader.prepare("SELECT payload_json FROM demos_thread_events WHERE thread_id = ? AND event_seq = ?");
  const events: DemosThreadEvent[] = [];
  const messages: DemosThreadMessage[] = [];
  const committed: boolean[] = [];
  const order: string[] = [];
  const offMessage = collab.onThreadMessage(threadId, (msg) => {
    messages.push(msg);
    order.push(`m${msg.eventSeq}`);
    committed.push(visible.get(threadId, msg.eventSeq)?.payload_json === JSON.stringify(msg));
  });
  const offEvent = collab.onThreadEvent(threadId, (ev) => {
    events.push(ev);
    order.push(`e${ev.eventSeq}`);
    committed.push(visible.get(threadId, ev.eventSeq)?.payload_json === ev.payloadJson);
  });
  onTestFinished(() => {
    offMessage();
    offEvent();
    reader.close();
  });
  const check = (cursor: number) => {
    const delta = collab.listThreadEvents(threadId, cursor);
    expect.soft(events).toEqual(delta);
    expect.soft(messages).toEqual(delta.map((e) => e.message));
    expect.soft(committed).toEqual(Array(delta.length * 2).fill(true));
  };
  return { events, messages, committed, order, check };
}

function failInsert(db: DatabaseSync, inspect: () => void = () => {}, at = 2) {
  const original = db.prepare.bind(db);
  const fault = new Error("synthetic second event failure");
  let inserts = 0;
  const spy = vi.spyOn(db, "prepare").mockImplementation((sql) => {
    if (sql.includes("INSERT OR REPLACE INTO demos_thread_events") && sql.includes("'message.updated'") && ++inserts === at) {
      inspect();
      throw fault;
    }
    return original(sql);
  });
  return { fault, count: () => inserts, restore: () => spy.mockRestore() };
}

describe.each(["approval", "question"] as const)("%s rollback", (kind) => {
  it.each(["outer", "action", "recovery", "caught", "direct"])("publishes only the committed retry via %s", async (route) => {
    const f = await fixture(kind);
    const { threadId } = f;
    const approval = kind === "approval";
    const startup = !approval && route === "recovery";
    const pending = f.server.devices.pending({ ownerId, threadId });
    const initial = f.server.engine.collab.listMessages(threadId);
    const originals = initial.messages.filter((m) => m.blocks.some((b) => b.kind === (approval ? "device_work" : "question")));
    expect(originals.map((m) => m.seq)).toEqual([2, 3]);
    const cursor = initial.eventCursor;
    expect(cursor).toBe(4);
    if (startup) {
      await closeServer(f.server);
      f.advance();
    }
    const server = startup ? await f.open() : f.server;
    const { engine } = server;
    const db = dbFor(engine);
    const { collab, toolGate, artifactsAndQuestions } = engine;
    const observer = listen(server, threadId, f.dataDir);
    const signal = vi.spyOn(engine.harness, "signal");
    const visiblePending = () =>
      approval ? server.devices.pending({ ownerId, threadId }).length : artifactsAndQuestions.listPendingQuestions(threadId).length;
    const state = () => {
      const business = originals.map((m) => {
        const b = m.blocks[0];
        if (b?.kind === "device_work")
          return db.prepare("SELECT status, reported FROM demos_device_works WHERE thread_id=? AND work_id=?").get(threadId, b.workId);
        if (b?.kind === "question")
          return db.prepare("SELECT status, answer FROM demos_questions WHERE thread_id=? AND question_id=?").get(threadId, b.questionId);
        throw new Error("Missing original card");
      });
      const cards = originals.map((m) => {
        const row = db
          .prepare("SELECT event_seq, blocks_json FROM demos_messages WHERE thread_id=? AND message_id=? AND seq=?")
          .get(threadId, m.messageId, m.seq);
        if (!row) throw new Error("Lost card");
        return { seq: m.seq, eventSeq: row.event_seq, blocks: JSON.parse(String(row.blocks_json)) };
      });
      return {
        business,
        cards,
        pending: visiblePending(),
        cursor: collab.latestEventSeq(threadId),
        delta: collab.listThreadEvents(threadId, cursor).map((event) => event.eventSeq),
        events: observer.events.map((e) => e.eventSeq),
        messages: observer.messages.map((m) => m.eventSeq),
        committed: [...observer.committed],
        dispatches: db.prepare("SELECT COUNT(*) AS n FROM demos_dispatches WHERE thread_id=?").get(threadId)?.n,
      };
    };
    const before = state();
    if (!startup) f.advance();
    let inside: ReturnType<typeof state> | undefined;
    const injection = failInsert(db);
    const owned = ownedFor(engine);
    const prepare = owned.prepare.bind(owned);
    let matches = 0;
    const observation = vi.spyOn(owned, "prepare").mockImplementation((sql) => {
      const isUpdate = sql.includes("INSERT OR REPLACE INTO demos_thread_events") && sql.includes("'message.updated'");
      if (isUpdate && ++matches === 2 && injection.count() === 1) inside = state();
      return prepare(sql);
    });
    const expire = () =>
      approval ? toolGate.expireStaleDeviceWork({ threadId }) : artifactsAndQuestions.expireStaleQuestions({ threadId });
    const answer = () => server.threads.answer({ threadId, questionId: "q1", answer: "A" });
    try {
      if (startup) {
        const boot = vi.spyOn(engine, "expireStaleWork");
        await nextTurn();
        expect(boot).toHaveBeenCalledTimes(1);
        await expect(boot.mock.results[0]?.value).rejects.toBe(injection.fault);
        boot.mockRestore();
      } else if (route === "caught") {
        await collab.runSerializedWrite(() => expect(expire).toThrow(injection.fault));
      } else if (route === "direct") {
        expect(expire).toThrow(injection.fault);
      } else {
        const action = () => {
          if (route === "outer") return engine.expireStaleWork(threadId);
          if (route === "recovery") return toolGate.recoverDeviceWork();
          if (!approval) return answer();
          const workId = pending[0]?.workId;
          if (!workId) throw new Error("Missing work");
          return server.devices.submit({ workId, approve: false });
        };
        await expect(action()).rejects.toBe(injection.fault);
      }
    } finally {
      observation.mockRestore();
      injection.restore();
    }
    expect(injection.count()).toBe(2);
    expect(inside?.delta).toEqual([5]);
    const rollback = state();
    observer.check(cursor);
    expect(rollback.business).toEqual(before.business);
    expect(rollback.cards).toEqual(before.cards);
    expect(rollback.cursor).toBe(cursor);
    expect(rollback.delta).toEqual([]);
    expect(rollback.pending).toBe(0);
    expect(before.business).toEqual(Array(2).fill(approval ? { status: "pending", reported: 0 } : { status: "pending", answer: null }));
    if (route === "direct") expect(expire()).toHaveLength(2);
    else await engine.expireStaleWork(threadId);
    const retry = state();
    expect(retry.business).toEqual(Array(2).fill(approval ? { status: "expired", reported: 1 } : { status: "expired", answer: null }));
    expect(retry.cursor).toBe(6);
    expect(retry.delta).toEqual([5, 6]);
    const delta = collab.listThreadEvents(threadId, cursor);
    for (const msg of originals) {
      const ev = delta.find((e) => e.messageId === msg.messageId);
      const blocks = msg.blocks.map((b) => ({ ...b, status: "expired" }));
      expect(ev).toMatchObject({
        threadId,
        eventType: "message.updated",
        messageSeq: msg.seq,
        message: { ...msg, blocks, eventSeq: ev?.eventSeq },
      });
      expect(retry.cards).toContainEqual({ seq: msg.seq, blocks, eventSeq: ev?.eventSeq });
      expect(JSON.parse(ev?.payloadJson ?? "null")).toEqual(ev?.message);
    }
    if (!approval && route === "action") await expect(answer()).rejects.toThrow("expired after 7 days");
    expect(await engine.expireStaleWork(threadId)).toEqual({ expiredDeviceWorks: 0, expiredQuestions: 0 });
    const again = state();
    const brief = (s: ReturnType<typeof state>) => ({ ...s, cards: s.cards.map((m) => [m.seq, m.eventSeq, m.blocks[0].status]) });
    trace({
      kind,
      route,
      before: brief(before),
      inside: inside && brief(inside),
      rollback: brief(rollback),
      retry: brief(retry),
      again: brief(again),
      executions: f.execute.mock.calls.length,
      signals: signal.mock.calls.length,
    });
    expect.soft(inside?.events).toEqual([]);
    expect.soft(inside?.messages).toEqual([]);
    expect(again).toEqual(retry);
    expect(again.dispatches).toBe(before.dispatches);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.sign).not.toHaveBeenCalled();
    expect(signal).not.toHaveBeenCalled();
    observer.check(cursor);
  });
});

describe("savepoint boundaries", () => {
  it.each(["approval", "question"] as const)(
    "keeps both outer writes around a failed %s batch, including reused event numbers",
    async (kind) => {
      const f = await fixture(kind);
      const { server, threadId } = f;
      const db = dbFor(server.engine);
      const { collab, toolGate, artifactsAndQuestions } = server.engine;
      const monitor = listen(server, threadId, f.dataDir);
      const cursor = collab.latestEventSeq(threadId);
      f.advance();
      const fail = failInsert(db);
      await collab.runSerializedWrite(() => {
        append(collab, threadId, "first");
        expect(() =>
          kind === "approval" ? toolGate.expireStaleDeviceWork({ threadId }) : artifactsAndQuestions.expireStaleQuestions({ threadId }),
        ).toThrow(fail.fault);
        append(collab, threadId, "last");
        expect(monitor.order).toEqual([]);
      });
      fail.restore();
      expect(fail.count()).toBe(2);
      expect(collab.listThreadEvents(threadId, cursor).map((e) => [e.eventSeq, e.message?.blocks[0]])).toEqual([
        [5, { kind: "text", text: "first" }],
        [6, { kind: "text", text: "last" }],
      ]);
      monitor.check(cursor);
      expect(monitor.order).toEqual(["m5", "m6", "e5", "e6"]);
    },
  );

  it("rolls back both kinds together and retries only the failed sibling inside the next write", async () => {
    const f = await fixture("both");
    const { server, threadId } = f;
    const db = dbFor(server.engine);
    const { collab, toolGate, artifactsAndQuestions: questions } = server.engine;
    const cursor = collab.latestEventSeq(threadId);
    const monitor = listen(server, threadId, f.dataDir);
    f.advance();
    const fail = failInsert(db, () => {}, 4);
    await expect(server.engine.expireStaleWork(threadId)).rejects.toBe(fail.fault);
    fail.restore();
    expect(fail.count()).toBe(4);
    expect(collab.latestEventSeq(threadId)).toBe(cursor);
    expect(monitor.order).toEqual([]);
    const inner = failInsert(db, () => {}, 4);
    await collab.runSerializedWrite(() => {
      expect(toolGate.expireStaleDeviceWork({ threadId })).toHaveLength(2);
      expect(() => questions.expireStaleQuestions({ threadId })).toThrow(inner.fault);
      expect(questions.expireStaleQuestions({ threadId })).toHaveLength(2);
      expect(monitor.order).toEqual([]);
    });
    inner.restore();
    expect(inner.count()).toBe(6);
    monitor.check(cursor);
    expect(monitor.events.map((e) => e.messageSeq)).toEqual([2, 3, 5, 6]);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("discards a successful child when the parent rolls back", async () => {
    const f = await fixture("approval");
    const { threadId, server } = f;
    const { collab, toolGate } = server.engine;
    const cursor = collab.latestEventSeq(threadId);
    const monitor = listen(server, threadId, f.dataDir);
    f.advance();
    await expect(
      collab.runSerializedWrite(() => {
        expect(toolGate.expireStaleDeviceWork({ threadId })).toHaveLength(2);
        expect(collab.listThreadEvents(threadId, cursor)).toHaveLength(2);
        throw new Error("outer failure");
      }),
    ).rejects.toThrow("outer failure");
    expect(monitor.order).toEqual([]);
    expect(collab.latestEventSeq(threadId)).toBe(cursor);
    await server.engine.expireStaleWork(threadId);
    monitor.check(cursor);
  });

  it("follows the ToolGate savepoint with no shared write gate", async () => {
    const f = await fixture("approval");
    const { server, threadId } = f;
    const db = dbFor(server.engine);
    const { collab, vault } = server.engine;
    const gate = new ToolGate({
      db: ownedFor(server.engine),
      vault,
      now: () => 1_700_000_000_000 + DEVICE_WORK_TTL_MS + 1,
      appendThreadBlock: () => {
        throw new Error("Unexpected append");
      },
      updateThreadBlock: (id, p, u) => collab.updateMessageBlock(id, p, u),
    });
    const monitor = listen(server, threadId, f.dataDir);
    const cursor = collab.latestEventSeq(threadId);
    const fail = failInsert(db);
    try {
      await expect(gate.recoverDeviceWork()).rejects.toBe(fail.fault);
      fail.restore();
      expect(fail.count()).toBe(2);
      expect.soft(monitor.order).toEqual([]);
      await gate.recoverDeviceWork();
      monitor.check(cursor);
      expect(monitor.events.map((e) => e.eventSeq)).toEqual([5, 6]);
    } finally {
      fail.restore();
      await gate.close();
    }
  });

  it("preserves both intermediate snapshots, isolates nested failures and drains reentrant writes last", async () => {
    const db = new DemosConnection(":memory:");
    try {
      const store = new CollabStore(db);
      const { threadId } = store.createThread({ ownerId, botId: "demos" });
      const initial = append(store, threadId, "initial");
      const calls: string[] = [];
      const numbers: number[] = [];
      const update = (text: string) =>
        store.updateMessageBlock(
          threadId,
          (b) => b.kind === "text",
          () => ({ kind: "text", text }),
        );
      const removed = vi.fn();
      const off = store.onThreadEvent(threadId, removed);
      store.onThreadMessage(threadId, (m) => {
        calls.push(`m${m.eventSeq}`);
        if (m.eventSeq === 2) append(store, threadId, "reentrant");
      });
      store.onThreadEvent(threadId, () => {
        throw new Error("observer");
      });
      store.onThreadEvent(threadId, (e) => {
        calls.push(`e${e.eventSeq}`);
        numbers.push(e.eventSeq);
      });
      let nested: Promise<void> | undefined;
      await store.runSerializedWrite(() => {
        update("first");
        nested = store.runSerializedWrite(() => {
          update("discard");
          throw new Error("discard child");
        });
        update("second");
        off();
        expect(calls).toEqual([]);
      });
      await expect(nested).rejects.toThrow("discard child");
      expect(removed).not.toHaveBeenCalled();
      const history = store.listThreadEvents(threadId, initial.eventSeq);
      expect(history.map((e) => [e.messageSeq, e.message?.blocks[0]])).toEqual(
        ["first", "second", "reentrant"].map((text, i) => [i === 2 ? 2 : 1, { kind: "text", text }]),
      );
      expect(numbers).toEqual([2, 3, 4]);
      expect(calls).toEqual(["m2", "m3", "e2", "e3", "m4", "e4"]);
      append(store, threadId, "ordinary");
      expect(calls.slice(-2)).toEqual(["m5", "e5"]);
    } finally {
      db.close();
    }
  });
});

describe("write queue commit", () => {
  it.each(["collab", "gate"] as const)("discards %s callbacks on COMMIT failure even after successful RELEASE", async (source) => {
    const f = await fixture("approval");
    const { server, threadId } = f;
    const db = dbFor(server.engine);
    const { collab, toolGate } = server.engine;
    const other = server.threads.create({ ownerId }).threadId;
    const here = listen(server, threadId, f.dataDir);
    const there = listen(server, other, f.dataDir);
    const cursor = collab.latestEventSeq(threadId);
    f.advance();
    const real = db.exec.bind(db);
    const fault = new Error("commit rejected");
    const lifecycle: string[] = [];
    const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
      if (sql.startsWith("RELEASE SAVEPOINT")) lifecycle.push(sql);
      if (sql === "ROLLBACK") lifecycle.push(sql);
      if (sql === "COMMIT") {
        lifecycle.push(sql);
        throw fault;
      }
      real(sql);
    });
    try {
      await expect(source === "collab" ? server.engine.expireStaleWork(threadId) : toolGate.recoverDeviceWork()).rejects.toBe(fault);
    } finally {
      spy.mockRestore();
    }
    expect(lifecycle).toContain("RELEASE SAVEPOINT demos_expire_dw");
    expect(lifecycle.slice(-2)).toEqual(["COMMIT", "ROLLBACK"]);
    expect(collab.latestEventSeq(threadId)).toBe(cursor);
    await collab.runSerializedWrite(() => append(collab, other, "new thread"));
    there.check(0);
    expect(here.order).toEqual([]);
    await server.engine.expireStaleWork(threadId);
    here.check(cursor);
  });

  it("keeps adjacent writes separate when a listener writes again", async () => {
    const f = await fixture("question");
    const { threadId, server } = f;
    const { collab } = server.engine;
    const monitor = listen(server, threadId, f.dataDir);
    const cursor = collab.latestEventSeq(threadId);
    const off = collab.onThreadEvent(threadId, (e) => {
      if (e.eventSeq === cursor + 1) append(collab, threadId, "third");
    });
    const a = collab.runSerializedWrite(() => append(collab, threadId, "first"));
    const b = collab.runSerializedWrite(() => append(collab, threadId, "second"));
    await Promise.all([a, b]);
    off();
    monitor.check(cursor);
    expect(monitor.events.map((e) => e.eventSeq)).toEqual([5, 6, 7]);
  });

  it("never flushes a second queued write before its own commit or mixes databases", async () => {
    const f = await fixture("approval");
    const other = await fixture("approval");
    const { server, threadId } = f;
    const db = dbFor(server.engine);
    const { collab } = server.engine;
    const cursor = collab.latestEventSeq(threadId);
    const a = listen(server, threadId, f.dataDir);
    const b = listen(other.server, other.threadId, other.dataDir);
    const execute = db.exec.bind(db);
    let commits = 0;
    const fault = new Error("second commit rejected");
    const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
      if (sql === "COMMIT" && ++commits === 2) throw fault;
      execute(sql);
    });
    try {
      const first = collab.runSerializedWrite(() => append(collab, threadId, "one"));
      const next = collab.runSerializedWrite(() => append(collab, threadId, "failed"));
      const independent = other.server.engine.collab.runSerializedWrite(() => append(other.server.engine.collab, other.threadId, "other"));
      await Promise.all([first, expect(next).rejects.toBe(fault), independent]);
    } finally {
      spy.mockRestore();
    }
    expect(commits).toBe(2);
    a.check(cursor);
    b.check(cursor);
    expect(a.events.map((e) => e.eventSeq)).toEqual([5]);
    expect(b.events.map((e) => e.eventSeq)).toEqual([5]);
  });
});

async function readThrough(reader: ReadableStreamDefaultReader<Uint8Array>, end: number) {
  const frames: (DemosThreadMessage & { eventType: string; cursor: number })[] = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error("Stream ended before the next committed message");
    const wire = new TextDecoder().decode(chunk.value);
    if (wire.startsWith(":")) continue;
    expect(wire).toMatch(/^event: message\ndata: /);
    const { state: _state, ...frame } = JSON.parse(wire.slice(wire.indexOf("data: ") + 6));
    frames.push(frame);
    if (frame.cursor >= end) return frames;
  }
}

it.each([false, true])(
  "keeps the SSE cursor on committed payloads when the rolled-back number is reused (different payload: %s)",
  async (replace) => {
    const f = await fixture("approval");
    const { server, threadId } = f;
    const db = dbFor(server.engine);
    const { collab } = server.engine;
    const cursor = collab.latestEventSeq(threadId);
    const work = server.devices.pending({ ownerId, threadId })[0];
    if (!work) throw new Error("Expected pending work");
    const observer = listen(server, threadId, f.dataDir);
    const sub = vi.spyOn(server.threads, "subscribe");
    const live = createDemosSseStream(server, threadId, cursor).getReader();
    try {
      expect(sub).toHaveBeenCalledTimes(1);
      await sub.mock.results[0]?.value;
      await nextTurn();
      f.advance();
      const fail = failInsert(db);
      try {
        await expect(server.devices.submit({ workId: work.workId, approve: false })).rejects.toBe(fail.fault);
      } finally {
        fail.restore();
      }
      expect(fail.count()).toBe(2);
      expect(collab.latestEventSeq(threadId)).toBe(cursor);
      expect.soft(observer.order).toEqual([]);
      if (replace) await collab.runSerializedWrite(() => append(collab, threadId, "replacement"));
      await server.engine.expireStaleWork(threadId);
      const end = await collab.runSerializedWrite(() => append(collab, threadId, "committed end"));
      const frames = await readThrough(live, end.eventSeq);
      expect(sub).toHaveBeenCalledTimes(1);
      const reconnect = createDemosSseStream(server, threadId, cursor).getReader();
      try {
        const replay = await readThrough(reconnect, end.eventSeq);
        const expected = collab
          .listThreadEvents(threadId, cursor)
          .map((e) => ({ ...e.message, eventType: e.eventType, cursor: e.eventSeq }));
        const brief = (arr: typeof frames) => arr.map((m) => [m.eventSeq, m.seq, m.eventType]);
        trace({ replace, live: brief(frames), replay: brief(replay) });
        observer.check(cursor);
        expect(replay).toEqual(expected);
        expect(frames).toEqual(expected);
      } finally {
        await reconnect.cancel();
      }
    } finally {
      sub.mockRestore();
      await live.cancel();
    }
  },
);

it.each(["answer", "stop", "expire"])("keeps a live ask_user consistent on %s", async (action) => {
  let now = 1_700_000_000_000;
  const dataDir = makeDataDir();
  const server = await openServer(obey, { dataDir, now: () => now });
  const { threadId } = await server.threads.send({
    ownerId,
    text: JSON.stringify(["ask_user", { question: "Choose", options: ["A", "B"] }]),
  });
  const { artifactsAndQuestions: questions, collab } = server.engine;
  const { questionId } = await until("question", () => questions.listPendingQuestions(threadId)[0]);
  const cursor = collab.latestEventSeq(threadId);
  const obs = listen(server, threadId, dataDir);
  const signal = vi.spyOn(server.engine.harness, "signal");
  if (action === "answer") await server.threads.answer({ threadId, questionId, answer: "A" });
  else if (action === "stop") await server.threads.stop({ threadId });
  else {
    now += QUESTION_TTL_MS + 1;
    await expect(server.threads.answer({ threadId, questionId, answer: "B" })).rejects.toThrow("expired after 7 days");
  }
  await server.waitForThreadIdle(threadId);
  const q = questions.getQuestion(questionId);
  expect(q?.status).toBe(action === "stop" ? "withdrawn" : action === "answer" ? "answered" : "expired");
  expect(q?.answer).toBe(action === "answer" ? "A" : undefined);
  const updates = obs.events.filter((e) => e.eventType === "message.updated");
  expect(updates).toHaveLength(1);
  const block = updates[0]?.message?.blocks[0];
  expect(block).toMatchObject({ questionId, status: action === "expire" ? "expired" : "answered" });
  expect(block?.kind === "question" && block.answer).toBe(q?.answer);
  expect(signal).toHaveBeenCalledTimes(action === "answer" ? 1 : 0);
  expect(questions.listPendingQuestions(threadId)).toEqual([]);
  obs.check(cursor);
});

it("does not repeat a settled decision or the execution on retry or reopen", async () => {
  const f = await fixture("approval");
  const { server, threadId } = f;
  const [first, second] = server.devices.pending({ ownerId, threadId });
  if (!first || !second) throw new Error("Missing work");
  const cursor = server.engine.collab.latestEventSeq(threadId);
  const obs = listen(server, threadId, f.dataDir);
  const decline = () => server.devices.submit({ workId: first.workId, approve: false });
  await decline();
  await decline();
  await expect(server.devices.submit({ workId: first.workId, approve: true })).rejects.toThrow("already declined");
  const approve = () => server.devices.submit({ workId: second.workId, approve: true });
  await Promise.all([approve(), approve()]);
  await approve();
  await server.waitForThreadIdle(threadId);
  expect(obs.events.filter((e) => e.eventType === "message.updated")).toHaveLength(2);
  obs.check(cursor);
  const final = server.engine.collab.latestEventSeq(threadId);
  await closeServer(server);
  const reopened = await f.open();
  await reopened.waitForThreadIdle(threadId);
  expect(reopened.engine.collab.latestEventSeq(threadId)).toBe(final);
  expect(reopened.devices.pending({ ownerId, threadId })).toEqual([]);
  expect(f.execute).toHaveBeenCalledTimes(1);
});

it("records the write queue wait and both notification channels relative to COMMIT", async () => {
  const f = await fixture("approval");
  const { server, threadId } = f;
  const db = dbFor(server.engine);
  const { collab } = server.engine;
  const other = server.threads.create({ ownerId }).threadId;
  const cursor = collab.latestEventSeq(threadId);
  const obs = listen(server, threadId, f.dataDir);
  const order: string[] = [];
  const off = collab.onThreadEvent(threadId, (e) => order.push(`e${e.eventSeq}`));
  const offMessage = collab.onThreadMessage(threadId, (m) => order.push(`m${m.eventSeq}`));
  f.advance();
  const exec = db.exec.bind(db);
  const spy = vi.spyOn(db, "exec").mockImplementation((sql) => {
    exec(sql);
    if (sql === "COMMIT" || sql === "BEGIN IMMEDIATE") order.push(sql);
  });
  try {
    const barrier = collab.runSerializedWrite(() => undefined);
    const start = performance.now();
    const expire = server.engine.expireStaleWork(threadId);
    const queued = performance.now();
    const inserted = collab.runSerializedWrite(() => {
      const wait = performance.now() - queued;
      append(collab, other, "next");
      return wait;
    });
    const [, , wait] = await Promise.all([barrier, expire, inserted]);
    trace({ order, wait, queuedAt: queued - start, committed: obs.committed });
    expect(order.filter((item) => item === "COMMIT")).toHaveLength(3);
    expect(order.filter((item) => item === "BEGIN IMMEDIATE")).toHaveLength(3);
    expect(order.slice(0, order.indexOf("m5")).filter((item) => item === "COMMIT").length).toBeGreaterThanOrEqual(2);
    obs.check(cursor);
  } finally {
    spy.mockRestore();
    off();
    offMessage();
  }
});

it("publishes a signed approval once and only after the signature succeeds", async () => {
  const dataDir = makeDataDir();
  const signed: string[] = [];
  const server = await openServer(obey, {
    dataDir,
    mcpServers: [fakeConnector(() => ({ requiresDeviceWork: { summary: "Sign", payload: {}, signature: true } }), {})],
    onSigned: async (_work, payload) => {
      signed.push(payload);
      return { ok: payload === "valid", text: payload === "valid" ? "submitted" : "Invalid signature" };
    },
  });
  const code = 'return await mcp({action:"call",server:"ext",tool:"publish_item",args:{title:"signed"}});';
  const { threadId } = await server.threads.send({ ownerId, text: JSON.stringify(["codemode", { code }]) });
  await server.waitForThreadIdle(threadId);
  const item = server.devices.pending({ ownerId, threadId })[0];
  if (!item) throw new Error("Missing signature card");
  const sign = (signedPayloadJson: string) => server.devices.submit({ workId: item.workId, approve: true, signedPayloadJson });
  const cursor = server.engine.collab.latestEventSeq(threadId);
  const observed = listen(server, threadId, dataDir);
  await expect(sign("bad")).rejects.toThrow("Invalid signature");
  expect(observed.order).toEqual([]);
  await sign("valid");
  await sign("valid");
  await server.waitForThreadIdle(threadId);
  expect(signed).toEqual(["bad", "valid"]);
  expect(observed.events.filter((e) => e.eventType === "message.updated")).toHaveLength(1);
  observed.check(cursor);
});

it.each(["approval", "question"] as const)("publishes %s expiry during a normal reopen exactly once", async (kind) => {
  const f = await fixture(kind);
  const cursor = f.server.engine.collab.latestEventSeq(f.threadId);
  await closeServer(f.server);
  f.advance();
  const reopened = await f.open();
  const observer = listen(reopened, f.threadId, f.dataDir);
  const startup = vi.spyOn(reopened.engine, "expireStaleWork");
  await nextTurn();
  expect(startup).toHaveBeenCalledTimes(1);
  await startup.mock.results[0]?.value;
  startup.mockRestore();
  await reopened.waitForThreadIdle(f.threadId);
  observer.check(cursor);
  expect(observer.events.map((e) => e.eventSeq)).toEqual([5, 6]);
  expect(f.execute).not.toHaveBeenCalled();
});
