import { describe, expect, it, vi } from "vitest";
import { DEVICE_WORK_TTL_MS, type DemosServer, type DemosThreadEvent, QUESTION_TTL_MS } from "../src/index.ts";
import { dbFor } from "./connection-fixture.ts";
import { call, closeServer, fakeConnector, makeDataDir, obey, openServer, say, until } from "./support.ts";

async function earlierCard(server: DemosServer, threadId: string, position: number, id: string) {
  const { collab } = server.engine;
  const { messages } = await server.threads.get({ threadId });
  const original = messages.find((m) =>
    m.blocks.some((b) => (b.kind === "question" && b.questionId === id) || (b.kind === "device_work" && b.workId === id)),
  );
  if (!original) throw new Error("Missing card");
  for (let i = messages.length - messages.indexOf(original); i < position; i++) {
    collab.appendMessage({ threadId, role: "bot", authorId: "alice", blocks: [{ kind: "text", text: "Later" }] });
  }
  const before = await server.threads.get({ threadId, limit: 500 });
  expect(before.messages.at(-position)).toEqual(original);
  const updates: DemosThreadEvent[] = [];
  const off = collab.onThreadEvent(threadId, (e) => {
    if (e.eventType === "message.updated" && e.messageId === original.messageId) updates.push(e);
  });

  return async (expected: { status: string; answer?: string; errorReason?: string }, reopen: () => Promise<DemosServer>) => {
    off();
    const blocks = original.blocks.map((b) => (b.kind === "question" || b.kind === "device_work" ? { ...b, ...expected } : b));
    const card = { ...original, blocks, eventSeq: before.eventCursor + 1 };
    expect.soft(updates).toMatchObject([{ messageSeq: original.seq, message: card }]);
    const restored = await reopen();
    let page = await restored.threads.get({ threadId, limit: 25 });
    while (page.beforeSeq && page.hasMoreBefore && page.beforeSeq > original.seq) {
      page = await restored.threads.get({ threadId, limit: 25, beforeSeq: page.beforeSeq });
    }
    expect.soft(page.messages.find((m) => m.messageId === original.messageId)).toEqual(card);
    const replay = async (afterEventSeq: number) => {
      const { events } = await restored.threads.subscribe({ threadId, afterEventSeq });
      expect(events).toEqual(restored.engine.collab.listThreadEvents(threadId, afterEventSeq));
      return events.filter((e) => e.messageId === original.messageId);
    };
    const delta = await replay(before.eventCursor);
    expect.soft(delta).toMatchObject([{ eventType: "message.updated", messageSeq: original.seq, message: card }]);
    expect(delta).toEqual(updates);
    expect(await replay(before.eventCursor)).toEqual(delta);
    expect(await replay(card.eventSeq)).toEqual([]);
    const later = await restored.threads.get({ threadId, afterSeq: before.cursor });
    expect(later.messages.every((m) => m.seq > before.cursor)).toBe(true);
    const zero = await restored.threads.get({ threadId, limit: 0 });
    expect(zero.messages).toEqual([]);
    expect.soft(zero.eventCursor).toBeGreaterThan(before.eventCursor);
    return restored;
  };
}

const ownerId = "alice";
function publish(title: string) {
  const code = `return await mcp({ action: "call", server: "ext", tool: "publish_item", args: { title: "${title}" } });`;
  return JSON.stringify(["codemode", { code }]);
}

describe.each([50, 51, 151])("card %i messages from the end", (position) => {
  it.each(["decline", "revise", "expire", "sign_failed", "approve", "sign"])("persists approval after %s", async (action) => {
    let now = 1_700_000_000_000;
    const dataDir = makeDataDir();
    const executions: string[] = [];
    const open = () =>
      openServer(obey, {
        dataDir,
        now: () => now,
        mcpServers: [
          action.startsWith("sign")
            ? fakeConnector(() => ({ requiresDeviceWork: { summary: "Sign", payload: {}, signature: true } }), {})
            : fakeConnector((_tool, args) => {
                executions.push(String(args.title));
                return { published: true };
              }),
        ],
        onSigned: async (_work, payload) => {
          if (payload !== "good") return { ok: false, text: "Invalid signature" };
          executions.push("signed");
          return { ok: true, text: "published" };
        },
      });
    const server = await open();
    const { threadId } = server.threads.create({ ownerId });
    const request = { threadId, ownerId, text: publish("original"), requestId: "first" };
    await server.threads.send(request);
    await server.waitForThreadIdle(threadId);
    const pending = (s: DemosServer) => s.devices.pending({ ownerId, threadId }).map((w) => w.workId);
    const [workId] = pending(server);
    if (!workId) throw new Error("Missing approval");
    expect(pending(server)).toEqual([workId]);
    const verify = await earlierCard(server, threadId, position, workId);
    const decide = (approve: boolean) => server.devices.submit({ workId, approve });
    const errorReason = "Signing cancelled";
    if (action === "revise") {
      const revision = { ...request, text: publish("revision"), requestId: "second" };
      await server.threads.send(revision);
      await server.waitForThreadIdle(threadId);
      const [next] = pending(server);
      if (!next || next === workId) throw new Error("Missing new approval");
      await server.threads.send(request);
      await server.threads.send(revision);
      await expect(server.devices.submit({ workId, approve: true, signedPayloadJson: "good" })).rejects.toThrow("already declined");
      await expect(server.devices.submit({ workId, approve: true, grantScope: "publish_item" })).rejects.toThrow("already declined");
      expect(server.devices.grants({ ownerId })).toEqual([]);
      expect(pending(server)).toEqual([next]);
      expect(executions).toEqual([]);
      await server.devices.submit({ workId: next, approve: true });
    } else if (action === "decline") {
      await decide(false);
      await decide(false);
      await expect(decide(true)).rejects.toThrow("already declined");
    } else if (action === "expire") {
      now += DEVICE_WORK_TTL_MS + 1;
      expect((await server.engine.expireStaleWork(threadId)).expiredDeviceWorks).toBe(1);
      expect((await server.engine.expireStaleWork(threadId)).expiredDeviceWorks).toBe(0);
      await expect(decide(true)).rejects.toThrow("expired");
    } else if (action === "sign_failed") {
      const result = await server.devices.submit({ workId, outcome: "sign_failed", errorReason });
      expect(result.errorReason).toBe(errorReason);
    } else if (action === "sign") {
      await expect(decide(true)).rejects.toThrow("needs a signature");
      const sign = (signedPayloadJson: string) => server.devices.submit({ workId, approve: true, signedPayloadJson });
      await expect(sign("bad")).rejects.toThrow("Invalid signature");
      expect(pending(server)).toEqual([workId]);
      expect(executions).toEqual([]);
      await sign("good");
    } else {
      const results = await Promise.all([decide(true), decide(true)]);
      expect(results.map((r) => r.status)).toEqual(["submitted", "submitted"]);
      await decide(true);
      await expect(decide(false)).rejects.toThrow("already approved");
    }
    await server.waitForThreadIdle(threadId);
    await server.engine.toolGate.recoverDeviceWork();
    const status = { decline: "declined", revise: "declined", expire: "expired", sign_failed: "sign_failed" }[action] ?? "submitted";
    expect(server.engine.toolGate.getDeviceWork(workId)?.status).toBe(status);
    expect(pending(server)).toEqual([]);
    const restored = await verify({ status, ...(action === "sign_failed" ? { errorReason } : {}) }, async () => {
      await closeServer(server);
      return open();
    });
    expect(restored.engine.toolGate.getDeviceWork(workId)?.status).toBe(status);
    expect(pending(restored)).toEqual([]);
    const executed = { approve: ["original"], revise: ["revision"], sign: ["signed"] }[action] ?? [];
    expect(executions).toEqual(executed);
  });

  it.each(["answer", "expire", "stop"])("persists the question after %s", async (action) => {
    let now = 1_700_000_000_000;
    const dataDir = makeDataDir();
    const open = () =>
      openServer((seen) => (seen.last.text.includes("Choose") ? call("ask_user", { question: "Pick?", options: ["A", "B"] }) : say("OK")), {
        dataDir,
        now: () => now,
      });
    const server = await open();
    const { threadId } = await server.threads.send({ ownerId, text: "Choose" });
    const pending = (s: DemosServer) => s.engine.artifactsAndQuestions.listPendingQuestions(threadId);
    const { questionId } = await until("pending question", () => pending(server)[0]);
    expect(pending(server)).toHaveLength(1);
    const verify = await earlierCard(server, threadId, position, questionId);
    if (action === "answer") await server.threads.answer({ threadId, questionId, answer: "A" });
    if (action === "expire") {
      now += QUESTION_TTL_MS + 1;
      expect((await server.engine.expireStaleWork(threadId)).expiredQuestions).toBe(1);
    }
    if (action === "stop") await server.threads.stop({ threadId });
    await server.waitForThreadIdle(threadId);
    const status = action === "expire" ? "expired" : "answered";
    const record = { status: action === "stop" ? "withdrawn" : status, ...(action === "answer" ? { answer: "A" } : {}) };
    expect(server.engine.artifactsAndQuestions.getQuestion(questionId)).toMatchObject(record);
    expect(pending(server)).toEqual([]);
    const restored = await verify({ ...record, status }, async () => {
      await closeServer(server);
      return open();
    });
    expect(restored.engine.artifactsAndQuestions.getQuestion(questionId)).toMatchObject(record);
    expect(pending(restored)).toEqual([]);
  });
});

describe.each(["unlocated", "verified"])("%s approval positions", (mode) => {
  function preparePositions(server: DemosServer, threadId: string) {
    const db = dbFor(server.engine);
    if (mode === "unlocated") db.prepare("DELETE FROM demos_card_locations WHERE thread_id = ?").run(threadId);
    const row = db.prepare("SELECT COUNT(*) AS n FROM demos_card_locations WHERE thread_id = ? AND kind = 'device_work'").get(threadId);
    expect(row?.n).toBe(mode === "unlocated" ? 0 : 4);
  }

  it("updates four earlier approvals in one expiration without rereading later text", async () => {
    let now = 1_700_000_000_000;
    const server = await openServer(obey, {
      now: () => now,
      mcpServers: [
        fakeConnector(() => {
          throw new Error("Unexpected execution");
        }),
      ],
    });
    const { threadId } = server.threads.create({ ownerId });
    const calls = [1, 2, 3, 4].map(
      (i) => `await mcp({ action: "call", server: "ext", tool: "publish_item", args: { title: "Item ${i}" } })`,
    );
    await server.threads.send({ ownerId, threadId, text: JSON.stringify(["codemode", { code: `return [${calls.join(",")}];` }]) });
    await server.waitForThreadIdle(threadId);
    const { collab } = server.engine;
    const pending = server.devices.pending({ ownerId, threadId });
    expect(pending).toHaveLength(4);
    const originals = collab.listMessages(threadId).messages.filter((m) => m.blocks.some((b) => b.kind === "device_work"));
    const blocks = [{ kind: "text", text: "Later message for the batch" }] as const;
    for (let i = 0; i < 151; i++) collab.appendMessage({ threadId, role: "bot", authorId: ownerId, blocks });
    preparePositions(server, threadId);
    const cursor = collab.latestEventSeq(threadId);
    const notices: DemosThreadEvent[] = [];
    const off = collab.onThreadEvent(threadId, (e) => notices.push(e));
    const later = JSON.stringify(blocks);
    const parse = JSON.parse;
    let reads = 0;
    const spy = vi.spyOn(JSON, "parse").mockImplementation((json, reviver) => {
      if (json === later) reads++;
      return parse(json, reviver);
    });
    now += DEVICE_WORK_TTL_MS + 1;
    try {
      expect((await server.engine.expireStaleWork(threadId)).expiredDeviceWorks).toBe(4);
    } finally {
      spy.mockRestore();
      off();
    }
    expect(server.devices.pending({ ownerId, threadId })).toEqual([]);
    const events = collab.listThreadEvents(threadId, cursor);
    expect(events).toHaveLength(4);
    expect(notices).toEqual(events);
    for (const msg of originals) {
      expect(events.filter((e) => e.messageId === msg.messageId)).toMatchObject([
        { eventType: "message.updated", messageSeq: msg.seq, message: { blocks: [{ ...msg.blocks[0], status: "expired" }] } },
      ]);
    }
    if (mode === "unlocated") expect(reads).toBe(151);
    else expect(reads).toBe(0);
  });

  it("updates four earlier approvals after 151 answered questions without decoding any question twice", async () => {
    let now = 1_700_000_000_000;
    const execute = vi.fn(() => ({ published: true }));
    const server = await openServer(obey, { now: () => now, mcpServers: [fakeConnector(execute)] });
    const { threadId } = server.threads.create({ ownerId });
    const calls = [1, 2, 3, 4].map((i) => `await mcp({ action:"call", server:"ext", tool:"publish_item", args:{title:"Item ${i}"} })`);
    await server.threads.send({ threadId, ownerId, text: JSON.stringify(["codemode", { code: `return [${calls.join(",")}];` }]) });
    await server.waitForThreadIdle(threadId);
    const { collab, toolGate } = server.engine;
    const works = server.devices.pending({ ownerId, threadId });
    expect(works).toHaveLength(4);
    const originals = collab.listMessages(threadId).messages.filter((m) => m.blocks.some((b) => b.kind === "device_work"));
    expect(originals).toHaveLength(4);
    const reads = new Map<string, number>();
    for (let i = 0; i < 151; i++) {
      const blocks = [{ kind: "question", prompt: "Pick", questionId: `fill-${i}`, status: "answered", answer: "A" }] as const;
      const msg = collab.appendMessage({ threadId, role: "bot", authorId: ownerId, blocks }).message;
      reads.set(JSON.stringify(msg.blocks), 0);
    }
    preparePositions(server, threadId);
    const cursor = collab.latestEventSeq(threadId);
    const notices: DemosThreadEvent[] = [];
    const off = collab.onThreadEvent(threadId, (event) => notices.push(event));
    const parse = JSON.parse;
    const spy = vi.spyOn(JSON, "parse").mockImplementation((json, reviver) => {
      const count = reads.get(json);
      if (count !== undefined) reads.set(json, count + 1);
      return parse(json, reviver);
    });
    now += DEVICE_WORK_TTL_MS + 1;
    try {
      expect((await server.engine.expireStaleWork(threadId)).expiredDeviceWorks).toBe(4);
    } finally {
      spy.mockRestore();
      off();
    }
    expect(execute).not.toHaveBeenCalled();
    expect(server.devices.pending({ ownerId, threadId })).toEqual([]);
    for (const work of works) expect(toolGate.getDeviceWork(work.workId)?.status).toBe("expired");
    const events = collab.listThreadEvents(threadId, cursor);
    expect(events).toHaveLength(4);
    expect(notices).toEqual(events);
    for (const msg of originals) {
      const updates = events.filter((e) => e.messageId === msg.messageId);
      const snapshot = { ...msg, eventSeq: updates[0]?.eventSeq, blocks: msg.blocks.map((b) => ({ ...b, status: "expired" })) };
      expect(updates).toMatchObject([{ eventType: "message.updated", messageSeq: msg.seq, message: snapshot }]);
      expect(collab.listMessages(threadId, msg.seq - 1, 1).messages).toEqual([updates[0]?.message]);
    }
    expect(reads.size).toBe(151);
    if (mode === "unlocated") {
      expect([...reads.values()].reduce((total, n) => total + n, 0)).toBe(151);
      expect(new Set(reads.values())).toEqual(new Set([1]));
    } else {
      expect([...reads.values()].reduce((total, n) => total + n, 0)).toBe(0);
      expect(new Set(reads.values())).toEqual(new Set([0]));
    }
  });
});

it("isolates appended requests across threads, connections, listener reentry and reopen", async () => {
  const dataDir = makeDataDir();
  const first = await openServer(obey, { dataDir });
  const other = await openServer(obey);
  const create = (server: DemosServer, threadId: string) =>
    server.engine.collab.createThread({ ownerId, botId: "demos", threadId, title: "Conversation" }).threadId;
  const a = create(first, "thread-a");
  const b = create(first, "thread-b");
  const twin = create(other, "thread-a");
  const append = (server: DemosServer, threadId: string, text: string, requestId = "same") =>
    server.engine.collab.appendMessage({ threadId, role: "user", authorId: ownerId, requestId, blocks: [{ kind: "text", text }] });
  const seen: number[] = [];
  const off = first.engine.collab.onThreadEvent(a, (event) => {
    seen.push(event.eventSeq);
    if (event.eventSeq === 1) append(first, a, "Second", "listener");
  });
  const original = append(first, a, "First");
  off();
  expect(seen).toEqual([1, 2]);
  expect(append(first, b, "Another").duplicate).toBe(false);
  expect(append(other, twin, "Other").duplicate).toBe(false);
  expect(other.engine.collab.listThreadEvents(twin, 0)).toHaveLength(1);
  expect(first.engine.collab.getThread(b)?.title).toBe("Another");
  expect(other.engine.collab.getThread(twin)?.title).toBe("Other");
  await closeServer(first);
  const reopened = await openServer(obey, { dataDir });
  expect(append(reopened, a, "First")).toEqual({ ...original, duplicate: true });
  expect(() => append(reopened, a, "Changed")).toThrow(/requestId/);
  expect(reopened.engine.collab.getThread(a)?.title).toBe("First");
  expect(reopened.engine.collab.listThreadEvents(a, 0).map((e) => e.eventSeq)).toEqual([1, 2]);
  expect(append(reopened, a, "Third", "next").message.seq).toBe(3);
});
