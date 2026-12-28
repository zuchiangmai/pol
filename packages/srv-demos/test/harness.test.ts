import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { DEVICE_WORK_TTL_MS, QUESTION_TTL_MS } from "../src/index.ts";
import { stripSenderEnvelope } from "../src/senders.ts";
import { dbFor } from "./connection-fixture.ts";
import { call, closeServer, failed, fakeConnector, makeDataDir, type obey, openServer, say, shownTexts, until } from "./support.ts";

describe("DemosHarness crash-safe dispatch ledger and recovery", () => {
  it("reconciles queued dispatch once after a crash between SAVEPOINT and submit, and wakes on duplicate requestId", async () => {
    const dataDir = makeDataDir();
    let modelCalls = 0;
    const first = await openServer(
      (seen) => {
        modelCalls += 1;
        return say(`Handled: ${stripSenderEnvelope(seen.last.text)}`);
      },
      { dataDir },
    );
    const { threadId } = first.threads.create({ ownerId: "alice" });
    await closeServer(first);

    const db = new DatabaseSync(join(dataDir, "demos.sqlite"));
    const now = Date.now();
    db.prepare(
      `INSERT INTO demos_messages (thread_id, seq, event_seq, message_id, role, author_id, sender_key, request_id, blocks_json, created_at)
       VALUES (?, 1, 1, 'msg_crash_1', 'user', 'alice', 'user:alice', 'req_crash_1', ?, ?)`,
    ).run(threadId, JSON.stringify([{ kind: "text", text: "Survive crash." }]), now);
    db.prepare("UPDATE demos_threads SET next_seq = 2, next_event_seq = 2, state = 'running' WHERE thread_id = ?").run(threadId);
    db.prepare(
      `INSERT INTO demos_dispatches (
         dispatch_id, request_id, thread_id, owner_id, bot_id, asker_id, payer_id,
         trigger_kind, source_seq, payload_json, status, created_at, updated_at
       ) VALUES ('dsp_crash_1', 'req_crash_1:alice:demos', ?, 'alice', 'demos', 'alice', 'alice', 'user', 1, ?, 'queued', ?, ?)`,
    ).run(threadId, JSON.stringify({ text: "Survive crash." }), now, now);
    db.close();

    const second = await openServer(
      (seen) => {
        modelCalls += 1;
        return say(`Handled: ${stripSenderEnvelope(seen.last.text)}`);
      },
      { dataDir },
    );
    await until("reconciled answer", async () => (await shownTexts(second, threadId)).includes("Handled: Survive crash."));
    await second.waitForThreadIdle(threadId);
    expect(modelCalls).toBe(1);

    await second.threads.send({ ownerId: "alice", threadId, text: "Survive crash.", requestId: "req_crash_1" });
    await second.waitForThreadIdle(threadId);
    expect(modelCalls).toBe(1);

    let legacyConflictErr: unknown;
    try {
      await second.threads.send({ ownerId: "alice", threadId, text: "Edited after crash.", requestId: "req_crash_1" });
    } catch (err) {
      legacyConflictErr = err;
    }
    expect((legacyConflictErr as { code?: string; word?: string })?.code).toBe("conflict");
    expect((legacyConflictErr as { code?: string; word?: string })?.word).toBe("conflict");
    expect(modelCalls).toBe(1);
    await closeServer(second);

    const db2 = new DatabaseSync(join(dataDir, "demos.sqlite"));
    db2.prepare("UPDATE demos_dispatches SET status = 'queued' WHERE dispatch_id = 'dsp_crash_1'").run();
    db2.close();

    const third = await openServer(
      (seen) => {
        modelCalls += 1;
        return say(`Handled: ${stripSenderEnvelope(seen.last.text)}`);
      },
      { dataDir },
    );
    await until("idempotent reconcile", () => third.engine.collab.getDispatch("dsp_crash_1")?.status === "submitted");
    await third.waitForThreadIdle(threadId);
    expect(modelCalls).toBe(1);
  });

  it("never replays migrated message history that has no demos_dispatches row", async () => {
    const dataDir = makeDataDir();
    let modelCalls = 0;
    const first = await openServer(
      () => {
        modelCalls += 1;
        return say("Unexpected.");
      },
      { dataDir },
    );
    const { threadId } = first.threads.create({ ownerId: "alice" });
    first.engine.collab.appendMessage({
      threadId,
      role: "user",
      authorId: "alice",
      blocks: [{ kind: "text", text: "Migrated summary from legacy archive." }],
    });
    await closeServer(first);

    const second = await openServer(
      () => {
        modelCalls += 1;
        return say("Unexpected.");
      },
      { dataDir },
    );
    const reconciled = await second.engine.reconcileDispatches();
    expect(reconciled).toBe(0);
    await new Promise((r) => setTimeout(r, 80));
    expect(modelCalls).toBe(0);
  });
});

describe("DemosHarness cross-user queuing, bare stop words, errors and question expiry", () => {
  it("queues interleaved messages from another person without mixing frozen run identity, and drains on run end", async () => {
    let releaseBob: () => void = () => {};
    const bobGate = new Promise<void>((resolve) => {
      releaseBob = resolve;
    });
    const observedRuns: { text: string; askerId: string; forOwner: boolean }[] = [];
    let serverRef!: Awaited<ReturnType<typeof openServer>>;

    const server = await openServer(async (seen) => {
      const text = stripSenderEnvelope(seen.last.text);
      const convId = serverRef.engine.collab.getContext(threadId, "alice", "demos")?.conversationId ?? 0;
      const scope = serverRef.engine.collab.resolveConversationScope(convId);
      observedRuns.push({ text, askerId: scope.askerId, forOwner: scope.forOwner });
      if (text.includes("From Bob")) {
        await Promise.race([bobGate, seen.hang()]);
        return say("Done for Bob.");
      }
      return say("Done for Alice.");
    });
    serverRef = server;

    const { threadId } = server.threads.create({
      ownerId: "alice",
      title: "Shared Room",
      members: [{ memberKind: "user", ownerId: "bob" }],
    });

    await server.threads.send({ ownerId: "alice", askerId: "bob", threadId, text: "From Bob." });
    await until("Bob run active", () => observedRuns.length === 1);
    expect(observedRuns[0]).toMatchObject({ askerId: "bob", forOwner: false });

    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "From Alice." });
    await new Promise((r) => setTimeout(r, 60));
    expect(observedRuns).toHaveLength(1);
    const convId = server.engine.collab.getContext(threadId, "alice", "demos")?.conversationId ?? 0;
    expect(server.engine.collab.resolveConversationScope(convId)).toMatchObject({ askerId: "bob", forOwner: false });
    expect(server.engine.collab.listQueuedDispatches({ threadId })).toHaveLength(1);

    releaseBob();
    await server.waitForThreadIdle(threadId);

    expect(observedRuns).toHaveLength(2);
    expect(observedRuns[1]).toMatchObject({ askerId: "alice", forOwner: true });
    expect(observedRuns[1]?.text).toContain("From Alice.");
    const texts = await shownTexts(server, threadId);
    expect(texts).toContain("Done for Bob.");
    expect(texts).toContain("Done for Alice.");
  });

  it("fast-stops an active run on bare Chinese or English stop words without attachments", async () => {
    let calls = 0;
    const server = await openServer(async (seen) => {
      calls += 1;
      if (calls === 1) await seen.hang();
      return say("Should not run for bare stop.");
    });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    await server.threads.send({ ownerId: "alice", threadId, text: "Start long work." });
    await until("first run active", () => calls === 1);

    const stopped = await server.threads.send({ ownerId: "alice", threadId, text: "停下来" });
    expect(stopped.state).toBe("stopped");
    expect((await server.threads.get({ threadId })).thread.state).toBe("stopped");
    expect(calls).toBe(1);
  });

  it("persists a visible sanitized error block on non-aborted failure without leaking secrets or paths", async () => {
    const server = await openServer(() =>
      failed("401 Unauthorized sk-proj-1234567890abcdefghijklmnop\n    at call (/private/secret/app.ts:42:9)"),
    );
    server.engine.vault.putSecret("alice", "demos", "API_KEY", "super-vault-secret-value");
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Trigger provider failure." });
    expect(await server.waitForThreadIdle(threadId)).toBe("failed");

    const { messages } = await server.threads.get({ threadId });
    const errBlock = messages.flatMap((m) => m.blocks).find((b) => b.kind === "error");
    expect(errBlock).toBeDefined();
    expect(JSON.stringify(errBlock)).not.toContain("sk-proj-1234567890abcdefghijklmnop");
    expect(JSON.stringify(errBlock)).not.toContain("/private/secret/app.ts");
    expect(errBlock?.kind === "error" ? errBlock.summary : "").toContain("rejected the API key");
  });

  it("expires pending ask_user questions after 7 days and unblocks the thread", async () => {
    let clock = 1_700_000_000_000;
    const server = await openServer(
      (seen) =>
        seen.last.text.includes("Ask me")
          ? call("ask_user", { question: "Pick a color?", options: ["Red", "Blue"] })
          : say("Moving forward."),
      { now: () => clock },
    );
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Ask me." });
    const [question] = await until("pending question", () => {
      const list = server.engine.artifactsAndQuestions.listPendingQuestions(threadId);
      return list.length > 0 && list;
    });
    if (!question) throw new Error("Expected pending question");

    clock += QUESTION_TTL_MS + 1_000;
    await expect(server.threads.answer({ threadId, questionId: question.questionId, answer: "Red" })).rejects.toThrow(
      "expired after 7 days",
    );
    expect(server.engine.artifactsAndQuestions.getQuestion(question.questionId)?.status).toBe("expired");
    const { messages } = await server.threads.get({ threadId });
    const qBlock = messages.flatMap((m) => m.blocks).find((b) => b.kind === "question" && b.questionId === question.questionId);
    expect(qBlock).toMatchObject({ kind: "question", questionId: question.questionId, status: "expired" });

    await server.threads.send({ ownerId: "alice", threadId, text: "Continue after expiry." });
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    expect(await shownTexts(server, threadId)).toContain("Moving forward.");
  });

  it("unblocks expired ask_user questions even when threads.get/list reads the thread before a new message is sent", async () => {
    let clock = 1_700_000_000_000;
    const server = await openServer(
      (seen) =>
        seen.last.text.includes("Ask me")
          ? call("ask_user", { question: "Pick a day?", options: ["Mon", "Tue"] })
          : say("Continued cleanly after read."),
      { now: () => clock },
    );
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Ask me." });
    const [question] = await until("pending question before read", () => {
      const list = server.engine.artifactsAndQuestions.listPendingQuestions(threadId);
      return list.length > 0 && list;
    });
    if (!question) throw new Error("Expected pending question");

    clock += QUESTION_TTL_MS + 1_000;
    const viewed = await server.threads.get({ threadId });
    expect(viewed.thread.state).toBe("idle");
    const qBlock = viewed.messages.flatMap((m) => m.blocks).find((b) => b.kind === "question" && b.questionId === question.questionId);
    expect(qBlock).toMatchObject({ kind: "question", questionId: question.questionId, status: "expired" });

    const listed = await server.threads.list({ ownerId: "alice" });
    expect(listed.find((t) => t.threadId === threadId)?.state).toBe("idle");

    await server.threads.send({ ownerId: "alice", threadId, text: "Resume after opening thread." });
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    expect(await shownTexts(server, threadId)).toContain("Continued cleanly after read.");

    await server.threads.send({ ownerId: "alice", threadId, text: "Ask me again." });
    const [secondQ] = await until("second pending question", () => {
      const list = server.engine.artifactsAndQuestions.listPendingQuestions(threadId);
      return list.length > 0 && list;
    });
    if (!secondQ) throw new Error("Expected second pending question");
    clock += QUESTION_TTL_MS + 1_000;
    server.engine.artifactsAndQuestions.expireStaleQuestions({ threadId, now: clock });
    const afterCrashSim = await server.threads.get({ threadId });
    expect(afterCrashSim.thread.state).toBe("idle");
    await server.threads.send({ ownerId: "alice", threadId, text: "Resume after pre-expired row." });
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    expect((await shownTexts(server, threadId)).filter((t) => t === "Continued cleanly after read.").length).toBe(2);
  });

  it("does not let a delayed onRunEnd from a previous run settle a newly started run or overwrite state to idle", async () => {
    let releaseTokens: () => void = () => {};
    const tokensPaused = new Promise<void>((resolve) => {
      releaseTokens = resolve;
    });
    let tokensEntered = false;
    let releaseAlice: () => void = () => {};
    const aliceGate = new Promise<void>((resolve) => {
      releaseAlice = resolve;
    });
    let aliceRunning = false;

    const server = await openServer(async (seen) => {
      const text = stripSenderEnvelope(seen.last.text);
      if (text.includes("From Alice")) {
        aliceRunning = true;
        await Promise.race([aliceGate, seen.hang()]);
        return say("Done for Alice.");
      }
      return say("Done for Bob.");
    });

    const { threadId } = server.threads.create({
      ownerId: "alice",
      title: "Handoff Race Room",
      members: [{ memberKind: "user", ownerId: "bob" }],
    });

    const origThreadTokens = server.engine.threadTokens.bind(server.engine);
    let interceptedOnce = false;
    server.engine.threadTokens = async (tid: string) => {
      if (!interceptedOnce && tid === threadId) {
        interceptedOnce = true;
        tokensEntered = true;
        await tokensPaused;
      }
      return await origThreadTokens(tid);
    };

    await server.threads.send({ ownerId: "alice", askerId: "bob", threadId, text: "From Bob." });
    await until("first onRunEnd waiting inside threadTokens", () => tokensEntered);

    const sendAlice = server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "From Alice." });
    await new Promise((r) => setTimeout(r, 50));
    expect(aliceRunning).toBe(false);

    releaseTokens();
    await sendAlice;
    await until("Alice run active", () => aliceRunning);

    const activeRun = server.engine.collab.getActiveRunForTarget(threadId, "alice", "demos");
    expect(activeRun?.status).toBe("active");
    expect(activeRun?.askerId).toBe("alice");
    expect(server.engine.collab.getThread(threadId)?.state).toBe("running");

    releaseAlice();
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    const texts = await shownTexts(server, threadId);
    expect(texts).toContain("Done for Bob.");
    expect(texts).toContain("Done for Alice.");
  });

  it("materializes inlineAttachments and cardFeedback in sendToThread", async () => {
    const seenInputs: string[] = [];
    const server = await openServer((seen) => {
      seenInputs.push(seen.last.text);
      return say("Received attachment and feedback.");
    });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    await server.engine.sendToThread({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      text: "Review the attached note.",
      inlineAttachments: [{ name: "notes.txt", mime: "text/plain", text: "Agenda item one." }],
      cardFeedback: "Please shorten paragraph 2.",
    });
    await server.waitForThreadIdle(threadId);

    expect(seenInputs[0]).toContain("inputs/art_");
    expect(seenInputs[0]).toContain("notes.txt");
    expect(seenInputs[0]).toContain("Please shorten paragraph 2.");
    const { messages } = await server.threads.get({ threadId });
    const blocks = messages[0]?.blocks ?? [];
    expect(blocks.some((b) => b.kind === "file" && b.name === "notes.txt")).toBe(true);
    expect(blocks.some((b) => b.kind === "card_feedback" && b.text === "Please shorten paragraph 2.")).toBe(true);
  });

  it("delivers cross-user same requestId once each, deduplicates identical retries, and rejects same-user edited payload with conflict", async () => {
    let releaseAlice: () => void = () => {};
    const aliceGate = new Promise<void>((resolve) => {
      releaseAlice = resolve;
    });
    const delivered: { askerId: string; text: string }[] = [];
    let serverRef!: Awaited<ReturnType<typeof openServer>>;

    const server = await openServer(async (seen) => {
      const text = stripSenderEnvelope(seen.last.text);
      const convId = serverRef.engine.collab.getContext(threadId, "alice", "demos")?.conversationId ?? 0;
      const scope = serverRef.engine.collab.resolveConversationScope(convId);
      delivered.push({ askerId: scope.askerId, text });
      if (text.includes("From Alice")) {
        await Promise.race([aliceGate, seen.hang()]);
        return say("Ack Alice.");
      }
      return say("Ack Bob.");
    });
    serverRef = server;

    const { threadId } = server.threads.create({
      ownerId: "alice",
      title: "Shared RequestId Room",
      members: [{ memberKind: "user", ownerId: "bob" }],
    });

    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      requestId: "1",
      text: "From Alice.",
    });
    await until("Alice run active", () => delivered.length === 1);

    await server.threads.send({
      ownerId: "alice",
      askerId: "bob",
      threadId,
      requestId: "1",
      text: "From Bob.",
    });
    expect(server.engine.collab.listQueuedDispatches({ threadId })).toHaveLength(1);

    releaseAlice();
    await server.waitForThreadIdle(threadId);

    expect(delivered).toHaveLength(2);
    expect(delivered[0]?.askerId).toBe("alice");
    expect(delivered[0]?.text).toContain("From Alice.");
    expect(delivered[1]?.askerId).toBe("bob");
    expect(delivered[1]?.text).toContain("From Bob.");

    const beforeRetryMessages = (await server.threads.get({ threadId })).messages.length;
    const beforeRetryDispatches = dbFor(server.engine)
      .prepare("SELECT COUNT(*) AS cnt FROM demos_dispatches WHERE thread_id = ?")
      .get(threadId) as { cnt: number };

    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      requestId: "1",
      text: "From Alice.",
    });
    await server.threads.send({
      ownerId: "alice",
      askerId: "bob",
      threadId,
      requestId: "1",
      text: "From Bob.",
    });
    await server.waitForThreadIdle(threadId);
    expect(delivered).toHaveLength(2);
    expect((await server.threads.get({ threadId })).messages).toHaveLength(beforeRetryMessages);

    let conflictErr: unknown;
    try {
      await server.threads.send({
        ownerId: "alice",
        askerId: "alice",
        threadId,
        requestId: "1",
        text: "From Alice edited.",
      });
    } catch (err) {
      conflictErr = err;
    }
    expect(conflictErr).toBeInstanceOf(Error);
    expect((conflictErr as { code?: string; word?: string }).code).toBe("conflict");
    expect((conflictErr as { code?: string; word?: string }).word).toBe("conflict");

    let stopConflictErr: unknown;
    try {
      await server.threads.send({
        ownerId: "alice",
        askerId: "alice",
        threadId,
        requestId: "1",
        text: "stop",
      });
    } catch (err) {
      stopConflictErr = err;
    }
    expect(stopConflictErr).toBeInstanceOf(Error);
    expect((stopConflictErr as { code?: string }).code).toBe("conflict");

    expect(delivered).toHaveLength(2);
    expect((await server.threads.get({ threadId })).messages).toHaveLength(beforeRetryMessages);
    const afterConflictDispatches = dbFor(server.engine)
      .prepare("SELECT COUNT(*) AS cnt FROM demos_dispatches WHERE thread_id = ?")
      .get(threadId) as { cnt: number };
    expect(Number(afterConflictDispatches.cnt)).toBe(Number(beforeRetryDispatches.cnt));
  });

  it("does not duplicate inline attachment versions on identical retry or conflict", async () => {
    let modelCalls = 0;
    const server = await openServer(() => {
      modelCalls += 1;
      return say("Reviewed.");
    });
    const { threadId } = server.threads.create({ ownerId: "alice" });

    await server.engine.sendToThread({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      requestId: "req-inline-1",
      text: "Check attachment.",
      inlineAttachments: [{ name: "brief.txt", mime: "text/plain", text: "Original content." }],
    });
    await server.waitForThreadIdle(threadId);
    expect(modelCalls).toBe(1);
    const firstArtifacts = server.artifacts.list({ ownerId: "alice", threadId });
    expect(firstArtifacts).toHaveLength(1);
    expect(firstArtifacts[0]?.version).toBe(1);

    await server.engine.sendToThread({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      requestId: "req-inline-1",
      text: "Check attachment.",
      inlineAttachments: [{ name: "brief.txt", mime: "text/plain", text: "Original content." }],
    });
    await server.waitForThreadIdle(threadId);
    expect(modelCalls).toBe(1);
    expect(server.artifacts.list({ ownerId: "alice", threadId })).toHaveLength(1);

    let errCaught: unknown;
    try {
      await server.engine.sendToThread({
        ownerId: "alice",
        askerId: "alice",
        threadId,
        requestId: "req-inline-1",
        text: "Check attachment.",
        inlineAttachments: [{ name: "brief.txt", mime: "text/plain", text: "Modified content." }],
      });
    } catch (err) {
      errCaught = err;
    }
    expect((errCaught as { code?: string; word?: string })?.code).toBe("conflict");
    expect((errCaught as { code?: string; word?: string })?.word).toBe("conflict");
    expect(modelCalls).toBe(1);
    expect(server.artifacts.list({ ownerId: "alice", threadId })).toHaveLength(1);
  });

  it("keeps routing follow-ups on a non-default bot thread to that bot when only threadId is passed, while preserving default and explicit targets", async () => {
    const handledBy: { bot: string; text: string }[] = [];
    const server = await openServer((seen) => {
      const bot = seen.system.includes("I am writer.") ? "writer" : seen.system.includes("I am editor.") ? "editor" : "demos";
      handledBy.push({ bot, text: stripSenderEnvelope(seen.last.text) });
      return say(`Reply from ${bot}.`);
    });
    server.bots.update({ ownerId: "alice", botId: "demos", soul: "I am demos." });
    server.bots.update({ ownerId: "alice", botId: "writer", soul: "I am writer." });
    server.bots.update({ ownerId: "alice", botId: "editor", soul: "I am editor." });

    const writerThread = server.threads.create({ ownerId: "alice", botId: "writer", title: "Writer Session" });
    await server.threads.send({
      ownerId: "alice",
      threadId: writerThread.threadId,
      text: "First follow-up without botId.",
      inlineAttachments: [{ name: "draft.txt", mime: "text/plain", text: "Draft body." }],
    });
    await server.waitForThreadIdle(writerThread.threadId);

    await server.threads.send({
      ownerId: "alice",
      threadId: writerThread.threadId,
      botId: "   ",
      text: "Second follow-up with blank botId.",
    });
    await server.waitForThreadIdle(writerThread.threadId);

    expect(handledBy.map((h) => h.bot)).toEqual(["writer", "writer"]);
    expect(server.engine.collab.listContextsForThread(writerThread.threadId).map((c) => c.botId)).toEqual(["writer"]);
    expect(server.artifacts.list({ ownerId: "alice", threadId: writerThread.threadId })[0]?.botId).toBe("writer");

    const stopRes = await server.engine.sendToThread({
      ownerId: "alice",
      askerId: "alice",
      threadId: writerThread.threadId,
      text: "stop",
    });
    expect(stopRes.state).toBe("stopped");
    expect(stopRes.conversationId).toBe(server.engine.collab.getContext(writerThread.threadId, "alice", "writer")?.conversationId);

    const defaultTurn = await server.threads.send({ ownerId: "alice", text: "Default bot turn." });
    await server.waitForThreadIdle(defaultTurn.threadId);
    expect(handledBy.at(-1)?.bot).toBe("demos");

    const explicitTurn = await server.threads.send({ ownerId: "alice", botId: "editor", text: "Explicit editor turn." });
    await server.waitForThreadIdle(explicitTurn.threadId);
    expect(handledBy.at(-1)?.bot).toBe("editor");

    await server.threads.send({
      ownerId: "alice",
      threadId: writerThread.threadId,
      botId: "editor",
      text: "Explicit override on writer thread.",
    });
    await server.waitForThreadIdle(writerThread.threadId);
    expect(handledBy.at(-1)?.bot).toBe("editor");
  });

  it("routes explicit botId in group threads with @mention > explicit botId > thread.botId priority and blocks non-owner members from waking uninvited owner bots", async () => {
    const handledBy: { owner: string; bot: string; text: string }[] = [];
    const server = await openServer((seen) => {
      const m = seen.system.match(/I am ([a-z]+):([a-z-]+)\./);
      const owner = m?.[1] ?? "unknown";
      const bot = m?.[2] ?? "unknown";
      handledBy.push({ owner, bot, text: stripSenderEnvelope(seen.last.text) });
      return say(`Reply from ${owner}:${bot}.`);
    });

    server.bots.update({ ownerId: "alice", botId: "writer", soul: "I am alice:writer." });
    server.bots.update({ ownerId: "alice", botId: "editor", soul: "I am alice:editor." });
    server.bots.update({ ownerId: "alice", botId: "helper", soul: "I am alice:helper." });
    server.bots.update({ ownerId: "alice", botId: "secret-diary", soul: "I am alice:secret-diary." });
    server.bots.update({ ownerId: "bob", botId: "helper", soul: "I am bob:helper." });

    const { threadId } = server.threads.create({
      ownerId: "alice",
      botId: "writer",
      title: "Multi-Bot Group",
      members: [
        { memberKind: "user", ownerId: "bob" },
        { memberKind: "bot", ownerId: "alice", botId: "editor" },
        { memberKind: "bot", ownerId: "alice", botId: "helper" },
        { memberKind: "bot", ownerId: "bob", botId: "helper" },
      ],
    });

    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      botId: "editor",
      text: "Review this draft without mention.",
      inlineAttachments: [{ name: "group-draft.txt", mime: "text/plain", text: "Group draft." }],
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "alice", bot: "editor" });
    expect(server.artifacts.list({ ownerId: "alice", threadId })[0]?.botId).toBe("editor");

    await server.threads.send({
      ownerId: "alice",
      askerId: "bob",
      threadId,
      botId: "editor",
      text: "Bob explicitly addresses invited editor.",
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "alice", bot: "editor" });

    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      botId: "editor",
      text: "@writer please handle this instead.",
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "alice", bot: "writer" });

    await server.threads.send({
      ownerId: "alice",
      askerId: "bob",
      threadId,
      text: "No mention and no botId falls back to thread.botId.",
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "alice", bot: "writer" });

    await server.threads.send({
      ownerId: "alice",
      askerId: "bob",
      threadId,
      botId: "helper",
      text: "Bob prefers own helper bot.",
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "bob", bot: "helper" });

    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      botId: "helper",
      text: "Alice prefers own helper bot.",
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "alice", bot: "helper" });

    await server.threads.send({
      ownerId: "alice",
      askerId: "bob",
      threadId,
      botId: "secret-diary",
      text: "Non-owner attempting to wake uninvited owner bot.",
      inlineAttachments: [{ name: "probe.txt", mime: "text/plain", text: "Probe." }],
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "alice", bot: "writer" });
    expect(server.engine.collab.getContext(threadId, "alice", "secret-diary")).toBeUndefined();
    const probeArt = server.artifacts.list({ ownerId: "alice", threadId }).find((a) => a.name === "probe.txt");
    expect(probeArt?.botId).toBe("writer");

    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId,
      botId: "secret-diary",
      text: "Owner explicitly targeting own bot.",
    });
    await server.waitForThreadIdle(threadId);
    expect(handledBy.at(-1)).toMatchObject({ owner: "alice", bot: "secret-diary" });
  });
});

describe("F8 approval revision rules in DemosHarness.sendToThread", () => {
  const publishCode = (day: string, extra = "") =>
    `return await mcp({ action: "call", server: "ext", tool: "publish_item", args: { day: ${JSON.stringify(day)}, title: "Notice"${extra} } });`;

  it("supersedes old card before and after new card generation, handles consecutive revisions and revise-back, restart recovery, and single wakeup", async () => {
    const dataDir = makeDataDir();
    const executed: { day: string }[] = [];
    let pauseNextSat = false;
    let satTurnEntered!: () => void;
    let releaseSatTurn!: () => void;
    const satEntered = new Promise<void>((r) => {
      satTurnEntered = r;
    });
    const satGate = new Promise<void>((r) => {
      releaseSatTurn = r;
    });
    let modelRuns = 0;

    const makeConnector = () =>
      fakeConnector((_tool, args) => {
        executed.push({ day: String(args.day) });
        return { published: true, day: args.day };
      });

    const script = async (seen: Parameters<typeof obey>[0]) => {
      if (seen.last.role === "toolResult") return say(`done: ${seen.last.text}`);
      if (seen.last.text.includes('kind="approval"')) return say(`Heard: ${seen.last.text}`);
      modelRuns += 1;
      const clean = stripSenderEnvelope(seen.last.text);
      if (clean.includes("周六") && pauseNextSat) {
        pauseNextSat = false;
        satTurnEntered();
        await satGate;
      }
      const day = clean.includes("改回周五")
        ? "周五"
        : clean.includes("周日")
          ? "周日"
          : clean.includes("周六")
            ? "周六"
            : clean.includes("周五")
              ? "周五"
              : undefined;
      if (day) return call("codemode", { code: publishCode(day) });
      return say(`reply: ${clean}`);
    };

    const server = await openServer(script, { dataDir, mcpServers: [makeConnector()] });
    const { threadId } = server.threads.create({ ownerId: "alice" });

    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "发周五活动通知", requestId: "req_fri" });
    await server.waitForThreadIdle(threadId);
    const [friCard] = server.devices.pending({ ownerId: "alice", threadId });
    expect(friCard).toBeDefined();
    if (!friCard) throw new Error("Expected Friday card");
    const runsAfterFri = modelRuns;

    pauseNextSat = true;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周六", requestId: "req_sat" });
    await satEntered;

    expect(server.devices.pending({ ownerId: "alice", threadId })).toEqual([]);
    const beforeNewMsgs = (await server.threads.get({ threadId })).messages;
    expect(beforeNewMsgs.flatMap((m) => m.blocks).find((b) => b.kind === "device_work" && b.workId === friCard.workId)).toMatchObject({
      status: "declined",
    });
    await expect(server.devices.submit({ workId: friCard.workId, approve: true })).rejects.toThrow("already declined");
    expect(executed).toEqual([]);

    releaseSatTurn();
    await server.waitForThreadIdle(threadId);
    expect(modelRuns).toBe(runsAfterFri + 1);
    const pendingSat = server.devices.pending({ ownerId: "alice", threadId });
    expect(pendingSat).toHaveLength(1);
    const satCard = pendingSat[0];
    if (!satCard) throw new Error("Expected Saturday card");
    expect(satCard.workId).not.toBe(friCard.workId);
    expect(JSON.parse(satCard.payloadJson)).toMatchObject({ args: { day: "周六" } });
    await expect(server.devices.submit({ workId: friCard.workId, approve: true })).rejects.toThrow("already declined");
    expect(executed).toEqual([]);

    const runsBeforeReplay = modelRuns;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周六", requestId: "req_sat" });
    await server.waitForThreadIdle(threadId);
    expect(modelRuns).toBe(runsBeforeReplay);
    expect(server.devices.pending({ ownerId: "alice", threadId }).map((w) => w.workId)).toEqual([satCard.workId]);

    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周日", requestId: "req_sun" });
    await server.waitForThreadIdle(threadId);
    const [sunCard] = server.devices.pending({ ownerId: "alice", threadId });
    expect(sunCard).toBeDefined();
    if (!sunCard) throw new Error("Expected Sunday card");
    expect(server.engine.toolGate.getDeviceWork(satCard.workId)?.status).toBe("declined");

    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "还是改回周五", requestId: "req_fri2" });
    await server.waitForThreadIdle(threadId);
    const [friCard2] = server.devices.pending({ ownerId: "alice", threadId });
    expect(friCard2).toBeDefined();
    if (!friCard2) throw new Error("Expected new Friday card");
    expect(friCard2.workId).not.toBe(friCard.workId);
    expect(server.engine.toolGate.getDeviceWork(sunCard.workId)?.status).toBe("declined");

    await closeServer(server);
    const reopened = await openServer(script, { dataDir, mcpServers: [makeConnector()] });
    await reopened.engine.toolGate.recoverDeviceWork();
    await reopened.engine.reconcileDispatches();

    expect(reopened.devices.pending({ ownerId: "alice", threadId }).map((w) => w.workId)).toEqual([friCard2.workId]);
    await reopened.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "发周五活动通知", requestId: "req_fri" });
    await reopened.waitForThreadIdle(threadId);
    expect(reopened.devices.pending({ ownerId: "alice", threadId }).map((w) => w.workId)).toEqual([friCard2.workId]);
    for (const oldId of [friCard.workId, satCard.workId, sunCard.workId]) {
      await expect(reopened.devices.submit({ workId: oldId, approve: true })).rejects.toThrow("already declined");
    }
    expect(executed).toEqual([]);

    await reopened.devices.submit({ workId: friCard2.workId, approve: true });
    await reopened.devices.submit({ workId: friCard2.workId, approve: true });
    expect(executed).toEqual([{ day: "周五" }]);
  });

  it("blocks late old-turn tool output from hanging a superseded Friday card back onto the thread", async () => {
    let friToolEntered!: () => void;
    let releaseFriTool!: () => void;
    const friEntered = new Promise<void>((r) => {
      friToolEntered = r;
    });
    const friGate = new Promise<void>((r) => {
      releaseFriTool = r;
    });
    const executed: { day: string }[] = [];

    const slowConnector = {
      name: "ext",
      description: "Slow Friday connector",
      transport: {
        kind: "custom" as const,
        open: async () => {
          const { createInMemoryTransportPair } = await import("@earendil-works/pi-mcp/testing");
          const { isJsonRpcRequest, LATEST_PROTOCOL_VERSION } = await import("@earendil-works/pi-mcp");
          const { server: srv, client } = createInMemoryTransportPair();
          srv.onMessage((message) => {
            if (!isJsonRpcRequest(message)) return;
            void (async () => {
              if (message.method === "initialize") {
                await srv.send({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: {
                    protocolVersion: LATEST_PROTOCOL_VERSION,
                    capabilities: { tools: {} },
                    serverInfo: { name: "ext", version: "1.0.0" },
                  },
                });
                return;
              }
              if (message.method === "tools/list") {
                await srv.send({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: {
                    tools: [
                      { name: "publish_item", description: "Write", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
                    ],
                  },
                });
                return;
              }
              const params = message.params as { arguments?: Record<string, unknown> };
              const ctx = params.arguments?._demosContext as { hasLocalGrant?: boolean } | undefined;
              const day = String(params.arguments?.day ?? "");
              if (ctx?.hasLocalGrant) {
                executed.push({ day });
                const structuredContent = { published: true, day };
                await srv.send({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent },
                });
                return;
              }
              if (day === "周五") {
                friToolEntered();
                await friGate;
              }
              const structuredContent = { requiresDeviceWork: { summary: `Publish ${day}`, payload: { day } } };
              await srv.send({
                jsonrpc: "2.0",
                id: message.id,
                result: { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent },
              });
            })();
          });
          await srv.start();
          return client;
        },
      },
    };

    const server = await openServer(
      (seen) => {
        if (seen.last.role === "toolResult") return say(`done: ${seen.last.text}`);
        if (seen.last.text.includes('kind="approval"')) return say(`Heard: ${seen.last.text}`);
        const clean = stripSenderEnvelope(seen.last.text);
        if (clean.includes("周六")) return call("codemode", { code: publishCode("周六") });
        if (clean.includes("周五")) return call("codemode", { code: publishCode("周五") });
        return say(`reply: ${clean}`);
      },
      { mcpServers: [slowConnector] },
    );

    const { threadId } = server.threads.create({ ownerId: "alice" });
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "发周五", requestId: "req_late_1" });
    await friEntered;

    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周六", requestId: "req_late_2" });
    releaseFriTool();
    await server.waitForThreadIdle(threadId);

    const pending = server.devices.pending({ ownerId: "alice", threadId });
    expect(pending).toHaveLength(1);
    const onlyPending = pending[0];
    if (!onlyPending) throw new Error("Expected Saturday card");
    expect(JSON.parse(onlyPending.payloadJson)).toEqual({ day: "周六" });
    const allWorks = dbFor(server.engine)
      .prepare("SELECT payload_json, status FROM demos_device_works WHERE thread_id = ?")
      .all(threadId) as {
      payload_json: string;
      status: string;
    }[];
    expect(allWorks.some((w) => w.payload_json.includes("周五"))).toBe(false);

    await server.devices.submit({ workId: onlyPending.workId, approve: true });
    expect(executed).toEqual([{ day: "周六" }]);
  });

  it("preserves original card on save failure, invalid attachments, same-requestId conflict, and keeps old card declined when new turn fails", async () => {
    let failNextTurn = false;
    const executed: { day: string }[] = [];
    const server = await openServer(
      (seen) => {
        if (seen.last.role === "toolResult") return say(`done: ${seen.last.text}`);
        if (seen.last.text.includes('kind="approval"')) return say(`Heard: ${seen.last.text}`);
        if (failNextTurn) {
          failNextTurn = false;
          return failed("synthetic revision model failure");
        }
        const clean = stripSenderEnvelope(seen.last.text);
        if (clean.includes("周五")) return call("codemode", { code: publishCode("周五") });
        return say(`reply: ${clean}`);
      },
      {
        mcpServers: [
          fakeConnector((_tool, args) => {
            executed.push({ day: String(args.day) });
            return { published: true };
          }),
        ],
      },
    );

    const { threadId } = server.threads.create({ ownerId: "alice" });
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "发周五", requestId: "req_base" });
    await server.waitForThreadIdle(threadId);
    const [friCard] = server.devices.pending({ ownerId: "alice", threadId });
    if (!friCard) throw new Error("Expected Friday card");

    await expect(
      server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周六", artifactIds: ["art_missing"] }),
    ).rejects.toThrow("not found");
    expect(server.devices.pending({ ownerId: "alice", threadId }).map((w) => w.workId)).toEqual([friCard.workId]);

    await expect(
      server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周六", requestId: "req_base" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(server.devices.pending({ ownerId: "alice", threadId }).map((w) => w.workId)).toEqual([friCard.workId]);

    const spy = vi.spyOn(server.engine.collab, "appendMessage").mockImplementationOnce(() => {
      throw new Error("disk full during save");
    });
    await expect(
      server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周六", requestId: "req_fail_save" }),
    ).rejects.toThrow("disk full during save");
    spy.mockRestore();
    expect(server.devices.pending({ ownerId: "alice", threadId }).map((w) => w.workId)).toEqual([friCard.workId]);
    expect(server.engine.toolGate.getDeviceWork(friCard.workId)?.status).toBe("pending");

    failNextTurn = true;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "改成周六", requestId: "req_rev_fail_turn" });
    await server.waitForThreadIdle(threadId);
    expect(server.devices.pending({ ownerId: "alice", threadId })).toEqual([]);
    expect(server.engine.toolGate.getDeviceWork(friCard.workId)?.status).toBe("declined");
    await expect(server.devices.submit({ workId: friCard.workId, approve: true })).rejects.toThrow("already declined");
    expect(executed).toEqual([]);
  });

  it("handles plain follow-up, attachment-only follow-up, single vs multi-card rejection without attachment side effects, and multi-target group rejection", async () => {
    const server = await openServer(
      (seen) => {
        if (seen.last.role === "toolResult") return say(`done: ${seen.last.text}`);
        if (seen.last.text.includes('kind="approval"')) return say(`Heard: ${seen.last.text}`);
        const clean = stripSenderEnvelope(seen.last.text);
        if (clean.includes("ONE_CARD")) return call("codemode", { code: publishCode("周五") });
        if (clean.includes("TWO_CARDS")) {
          return call("codemode", {
            code:
              `await mcp({ action: "call", server: "ext", tool: "publish_item", args: { day: "周五", title: "A" } });\n` +
              `return await mcp({ action: "call", server: "ext", tool: "publish_item", args: { day: "周六", title: "B" } });`,
          });
        }
        return say(`ok: ${clean}`);
      },
      { mcpServers: [fakeConnector(() => ({ published: true }))] },
    );

    const tPlain = server.threads.create({ ownerId: "alice" }).threadId;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tPlain, text: "ONE_CARD" });
    await server.waitForThreadIdle(tPlain);
    const [plainCard] = server.devices.pending({ ownerId: "alice", threadId: tPlain });
    if (!plainCard) throw new Error("Expected 1 card");
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tPlain, text: "普通追问一下细节" });
    await server.waitForThreadIdle(tPlain);
    expect(server.engine.toolGate.getDeviceWork(plainCard.workId)?.status).toBe("declined");

    const tAtt = server.threads.create({ ownerId: "alice" }).threadId;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tAtt, text: "ONE_CARD" });
    await server.waitForThreadIdle(tAtt);
    const [attCard] = server.devices.pending({ ownerId: "alice", threadId: tAtt });
    if (!attCard) throw new Error("Expected 1 card");
    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId: tAtt,
      text: "",
      inlineAttachments: [{ name: "brief.txt", mime: "text/plain", text: "updated brief" }],
    });
    await server.waitForThreadIdle(tAtt);
    expect(server.engine.toolGate.getDeviceWork(attCard.workId)?.status).toBe("declined");

    const tMulti = server.threads.create({ ownerId: "alice" }).threadId;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tMulti, text: "TWO_CARDS" });
    await server.waitForThreadIdle(tMulti);
    const twoCards = server.devices.pending({ ownerId: "alice", threadId: tMulti });
    expect(twoCards).toHaveLength(2);
    const msgCountBefore = (await server.threads.get({ threadId: tMulti })).messages.length;
    const artCountBefore = server.artifacts.list({ ownerId: "alice", threadId: tMulti }).length;

    await expect(
      server.threads.send({
        ownerId: "alice",
        askerId: "alice",
        threadId: tMulti,
        text: "改成周日",
        requestId: "req_multi_retry",
        inlineAttachments: [{ name: "rejected.txt", mime: "text/plain", text: "must not persist" }],
      }),
    ).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("multiple pending approvals") });

    expect(server.devices.pending({ ownerId: "alice", threadId: tMulti })).toHaveLength(2);
    expect((await server.threads.get({ threadId: tMulti })).messages).toHaveLength(msgCountBefore);
    expect(server.artifacts.list({ ownerId: "alice", threadId: tMulti })).toHaveLength(artCountBefore);

    const [cardA, cardB] = twoCards;
    if (!cardA || !cardB) throw new Error("Expected 2 cards");
    await server.devices.submit({ workId: cardA.workId, approve: false });
    await server.waitForThreadIdle(tMulti);
    await server.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId: tMulti,
      text: "改成周日",
      requestId: "req_multi_retry",
    });
    await server.waitForThreadIdle(tMulti);
    expect(server.engine.toolGate.getDeviceWork(cardB.workId)?.status).toBe("declined");
    expect(server.devices.pending({ ownerId: "alice", threadId: tMulti })).toEqual([]);

    const tGroup = server.threads.create({
      ownerId: "alice",
      botId: "botA",
      title: "Two Bots",
      members: [{ memberKind: "bot", ownerId: "alice", botId: "botB", displayName: "botB" }],
    }).threadId;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tGroup, botId: "botA", text: "@botA ONE_CARD" });
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tGroup, botId: "botB", text: "@botB ONE_CARD" });
    await server.waitForThreadIdle(tGroup);
    expect(server.devices.pending({ ownerId: "alice", threadId: tGroup })).toHaveLength(2);

    await expect(
      server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tGroup, text: "@botA @botB 一起改稿" }),
    ).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("multiple pending approvals") });
    expect(server.devices.pending({ ownerId: "alice", threadId: tGroup })).toHaveLength(2);
  });

  it("isolates permissions, scopes, delegated deciders, different bots/threads, questions, stops, routines, bot messages, and expired cards", async () => {
    let clock = 1_700_000_000_000;
    const server = await openServer(
      (seen) => {
        if (seen.last.role === "toolResult") return say(`done: ${seen.last.text}`);
        if (seen.last.text.includes('kind="approval"')) return say(`Heard: ${seen.last.text}`);
        const clean = stripSenderEnvelope(seen.last.text);
        if (clean.includes("ASK_Q")) return call("ask_user", { question: "Pick one?", options: ["A", "B"] });
        if (clean.includes("MAKE_CARD")) return call("codemode", { code: publishCode("周五") });
        return say(`reply: ${clean}`);
      },
      {
        now: () => clock,
        actsFor: (asker, owner) => owner === "city" && asker === "carol",
        mcpServers: [fakeConnector(() => ({ published: true }))],
      },
    );

    const tRoom = server.threads.create({
      ownerId: "alice",
      botId: "demos",
      title: "Team Room",
      members: [
        { memberKind: "user", ownerId: "bob" },
        { memberKind: "bot", ownerId: "alice", botId: "other", displayName: "other" },
      ],
    }).threadId;
    const tOther = server.threads.create({ ownerId: "alice", botId: "demos", title: "Other Thread" }).threadId;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tRoom, text: "@demos MAKE_CARD" });
    await server.waitForThreadIdle(tRoom);
    const [aliceCard] = server.devices.pending({ ownerId: "alice", threadId: tRoom });
    if (!aliceCard) throw new Error("Expected Alice card");

    await server.threads.send({ ownerId: "alice", askerId: "bob", threadId: tRoom, text: "@demos Bob suggests Saturday" });
    await server.waitForThreadIdle(tRoom);
    expect(server.engine.toolGate.getDeviceWork(aliceCard.workId)?.status).toBe("pending");

    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tRoom, text: "@other hello" });
    await server.waitForThreadIdle(tRoom);
    expect(server.engine.toolGate.getDeviceWork(aliceCard.workId)?.status).toBe("pending");

    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tOther, text: "unrelated thread" });
    await server.waitForThreadIdle(tOther);
    expect(server.engine.toolGate.getDeviceWork(aliceCard.workId)?.status).toBe("pending");

    await server.engine.sendToThread({
      ownerId: "alice",
      askerId: "alice",
      threadId: tRoom,
      text: "scheduled check",
      triggerKind: "routine",
    });
    await server.waitForThreadIdle(tRoom);
    expect(server.engine.toolGate.getDeviceWork(aliceCard.workId)?.status).toBe("pending");

    await server.engine.deliverBotMessage({
      from: { ownerId: "alice", botId: "other" },
      targets: [{ ownerId: "alice", botId: "demos" }],
      fromThreadId: tOther,
      targetThreadId: tRoom,
      askerId: "alice",
      text: "bot-to-bot note",
      requestId: "bot_msg_1",
      chain: [],
      isReply: false,
      expectReply: false,
    });
    await server.waitForThreadIdle(tRoom);
    expect(server.engine.toolGate.getDeviceWork(aliceCard.workId)?.status).toBe("pending");

    const tCity = server.threads.create({
      ownerId: "city",
      botId: "demos",
      title: "City Desk",
      members: [
        { memberKind: "user", ownerId: "carol" },
        { memberKind: "user", ownerId: "alice" },
      ],
    }).threadId;
    await server.threads.send({ ownerId: "city", askerId: "carol", threadId: tCity, text: "MAKE_CARD" });
    await server.waitForThreadIdle(tCity);
    const [cityCard] = server.devices.pending({ ownerId: "city", threadId: tCity });
    if (!cityCard) throw new Error("Expected City card");

    await server.threads.send({ ownerId: "city", askerId: "alice", threadId: tCity, text: "resident comment" });
    await server.waitForThreadIdle(tCity);
    expect(server.engine.toolGate.getDeviceWork(cityCard.workId)?.status).toBe("pending");

    await server.threads.send({ ownerId: "city", askerId: "carol", threadId: tCity, text: "coordinator revision" });
    await server.waitForThreadIdle(tCity);
    expect(server.engine.toolGate.getDeviceWork(cityCard.workId)?.status).toBe("declined");
    expect(server.engine.toolGate.getDeviceWork(aliceCard.workId)?.status).toBe("pending");

    const tQ = server.threads.create({ ownerId: "alice" }).threadId;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tQ, text: "ASK_Q" });
    const pendingQ = await until("pending question", () => {
      const qs = server.engine.artifactsAndQuestions.listPendingQuestions(tQ);
      return qs.length > 0 ? qs[0] : undefined;
    });
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tQ, text: "side note", whenBusy: "followUp" });
    expect(server.engine.artifactsAndQuestions.getQuestion(pendingQ.questionId)?.status).toBe("pending");
    await server.threads.answer({ threadId: tQ, questionId: pendingQ.questionId, answer: "A" });
    await server.waitForThreadIdle(tQ);
    expect(server.engine.artifactsAndQuestions.getQuestion(pendingQ.questionId)?.status).toBe("answered");

    const stopped = await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tRoom, text: "停止" });
    expect(stopped.state).toBe("stopped");
    expect(server.engine.toolGate.getDeviceWork(aliceCard.workId)?.status).toBe("declined");

    const tExp = server.threads.create({ ownerId: "alice" }).threadId;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tExp, text: "MAKE_CARD" });
    await server.waitForThreadIdle(tExp);
    const [expCard] = server.devices.pending({ ownerId: "alice", threadId: tExp });
    if (!expCard) throw new Error("Expected expiring card");
    clock += DEVICE_WORK_TTL_MS + 10_000;
    await server.threads.send({ ownerId: "alice", askerId: "alice", threadId: tExp, text: "follow up after 7 days" });
    await server.waitForThreadIdle(tExp);
    expect(server.engine.toolGate.getDeviceWork(expCard.workId)?.status).toBe("expired");
  });
});
