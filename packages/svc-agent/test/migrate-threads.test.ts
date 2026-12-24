import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { AssistantEntry, createSession, defineDoc, defineDocFamily, defineEntry, type JsonObject } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { PolCheckpointEntry, PolSessionMetaDoc, PolStatusEntry, PolUserEntry } from "../src/pi-extensions.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

const LegacyThreadDoc = defineDoc<JsonObject>({
  kind: "pol.thread",
  scope: "conversation",
  history: "latest",
  fork: "initial",
  version: 1,
  initial: () => ({}),
  checkpointWhen: () => true,
});

const LegacyJobDoc = defineDocFamily<JsonObject, null>({
  kind: "pol.job",
  version: 1,
  family: true,
  scope: "session",
  initial: () => ({}),
  checkpointWhen: () => true,
});

const LegacyDisplayEntry = defineEntry<{
  key: string;
  seq: number;
  kind: string;
  at: number;
  requestId?: string;
  payload: JsonObject;
}>("pol.display");

const LegacyJobEventEntry = defineEntry<{
  seq: number;
  kind: string;
  at: number;
  payload: JsonObject;
}>("pol.job.event");

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pol-migrate-threads-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("migrates v0.3.228 pol.thread with compacted pol.display references so view and follow-up say continue seamlessly", async () => {
  const root = makeRoot();
  mkdirSync(join(root, "agent"), { recursive: true });
  const jobId = "ag_hist_chat_0001";
  const diskCkpt = new LocalDiskCheckpointStore(root).save(CITY, ALICE, jobId, "Turn complete", new Uint8Array(), 1_250);

  const durableStorage = await openNodeSqliteStorage(join(root, "agent", "durable.sqlite"));
  const session = createSession(durableStorage);
  let convNum = 0;
  let assistantEntryNum = 0;

  await session.commit(async (tx) => {
    const conv = await tx.createConversation({ ownership: { kind: "ownerless" } });
    convNum = Number(conv.id);

    const meta = await tx.doc(PolSessionMetaDoc, conv.id);
    meta.jobId = jobId;
    meta.city = CITY;
    meta.asker = ALICE;
    meta.owner = ALICE;
    meta.payer = ALICE;
    meta.bot = "demos";

    await tx.appendEntry(PolUserEntry, conv.id, {
      data: { turn: "tsk_hist_1", requestId: "req-u1", visibleText: "帮我检查一下昨天的部署记录" },
      model: [{ role: "user", content: "帮我检查一下昨天的部署记录", timestamp: 1_000 }],
    });

    const assistantEntry = await tx.appendEntry(AssistantEntry, conv.id, {
      model: [
        {
          role: "assistant",
          provider: "openai",
          api: "openai-completions",
          model: "mock-model",
          timestamp: 1_200,
          stopReason: "stop",
          usage: {
            input: 10,
            output: 15,
            totalTokens: 25,
            cacheRead: 0,
            cacheWrite: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          content: [{ type: "text", text: "昨天的部署记录一切正常。" }],
        },
      ],
    });
    assistantEntryNum = Number(assistantEntry.id);

    const ckptMarker = await tx.appendEntry(PolCheckpointEntry, conv.id, {
      data: { seq: 1, label: "Turn complete", bytes: 0, at: 1_250 },
    });

    await tx.appendEntry(PolStatusEntry, conv.id, {
      data: { state: "done", verified: true, steps: 1, tokens: 25, at: 1_300 },
    });

    const ev1 = await tx.appendEntry(LegacyDisplayEntry, conv.id, {
      data: {
        key: jobId,
        seq: 1,
        kind: "user",
        at: 1_000,
        requestId: "req-u1",
        payload: { text: "帮我检查一下昨天的部署记录", owner: ALICE, role: "general", bot: "demos" },
      },
    });
    const ev2 = await tx.appendEntry(LegacyDisplayEntry, conv.id, {
      data: {
        key: jobId,
        seq: 2,
        kind: "plan",
        at: 1_100,
        payload: { steps: [{ title: "核查部署日志", status: "done" }] },
      },
    });
    const ev3 = await tx.appendEntry(LegacyDisplayEntry, conv.id, {
      data: {
        key: jobId,
        seq: 3,
        kind: "deliverable",
        at: 1_150,
        payload: {
          id: "del_1",
          kind: "report",
          title: "部署报告",
          summary: "全部正常",
          body: '{"ok":true}',
          createdAt: 1_150,
        },
      },
    });
    await tx.appendEntry(LegacyDisplayEntry, conv.id, {
      data: {
        key: jobId,
        seq: 4,
        kind: "checkpoint",
        at: 1_250,
        payload: { seq: 1, label: "Turn complete", bytes: 0 },
      },
    });
    await tx.appendEntry(LegacyDisplayEntry, conv.id, {
      data: {
        key: jobId,
        seq: 5,
        kind: "done",
        at: 1_300,
        payload: { steps: 1, tokens: 25, verified: true },
      },
    });

    const thread = await tx.doc(LegacyThreadDoc, conv.id);
    thread.key = jobId;
    thread.state = {
      seq: 5,
      restoreSeq: 1,
      approvalSeq: 0,
      envelopes: { "0": "\n\n[sealed-memory-v1]" },
      clients: [
        {
          city: CITY,
          asker: ALICE,
          clientId: "dm_alias_2",
          digest: "digest_alias_2",
          createdAt: 1_050,
        },
      ],
      checkpoints: [
        {
          seq: 1,
          state: {
            conversationId: convNum,
            entryId: Number(ckptMarker.id),
            plan: Number(ev2.id),
            deliverables: [Number(ev3.id)],
            textRef: { conversationId: convNum, entryId: assistantEntryNum },
            workspaceArchive: false,
            workspaceSeq: null,
          },
        },
      ],
      job: {
        id: jobId,
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        payer: ALICE,
        bot: "demos",
        taskId: "tsk_hist_1",
        conversationId: convNum,
        role: "general",
        profile: "assistant",
        slot: "main",
        think: false,
        clientId: "dm_primary_1",
        clientDigest: "digest_primary_1",
        ask: Number(ev1.id),
        state: "done",
        stepsUsed: 1,
        tokensUsed: 25,
        turnStartSteps: 0,
        turnStartTokens: 0,
        capacityAttempts: 0,
        retryAt: 0,
        queuedRoutine: false,
        submittedEventSeq: 1,
        textRef: { conversationId: convNum, entryId: assistantEntryNum },
        plan: Number(ev2.id),
        deliverables: [Number(ev3.id)],
        checkpoints: [
          { seq: diskCkpt.seq, label: diskCkpt.label, createdAt: diskCkpt.createdAt, bytes: diskCkpt.bytes, sha256: diskCkpt.sha256 },
        ],
        createdAt: 1_000,
        updatedAt: 1_300,
      },
    };
  }, ctx);
  await session.close(ctx);

  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  onTestFinished(async () => {
    await store.close();
    storage.close();
  });

  store.upsertBotHead({
    city: CITY,
    owner: ALICE,
    bot: "demos",
    homeJobId: jobId,
    updatedAt: 1_300,
  });

  const migratedJob = store.getJob(jobId);
  expect(migratedJob).toBeDefined();
  expect(migratedJob?.ask).toBe("帮我检查一下昨天的部署记录");
  expect(migratedJob?.conversationId).toBe(convNum);
  expect(migratedJob?.inputSeq).toBe(5);
  expect(migratedJob?.admittedInputSeq).toBe(1);
  expect(migratedJob?.plan).toEqual([{ title: "核查部署日志", status: "done" }]);
  expect(migratedJob?.deliverables).toHaveLength(1);
  expect(migratedJob?.deliverables[0]?.title).toBe("部署报告");
  expect(await store.resolveJobText(migratedJob!)).toBe("昨天的部署记录一切正常。");
  expect(store.findJobByClientId(CITY, ALICE, "dm_primary_1", "digest_primary_1")?.id).toBe(jobId);
  expect(store.findJobByClientId(CITY, ALICE, "dm_alias_2", "digest_alias_2")?.id).toBe(jobId);
  expect(await store.getTurnEnvelope(jobId, 0)).toBe("\n\n[sealed-memory-v1]");
  expect(store.getCheckpointState(jobId, 1)).toMatchObject({
    conversationId: convNum,
    plan: [{ title: "核查部署日志", status: "done" }],
  });

  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const getSandbox = () => undefined;
  const { provider, runner } = agentProvider({
    city: CITY,
    store,
    storage,
    config,
    meter,
    getSandbox,
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    keys: new KeyState("test-key"),
    is: () => true,
    completer: {
      provider: "Mock",
      model: "mock-model",
      chat: async () => ({ text: "现在也一切正常，迁移已完成。", model: "mock-model", tokens: 12, cut: false }),
    },
  });
  onTestFinished(() => runner.dispose());

  const initialView = await provider.call("view", { job: jobId }, { asker: ALICE, to: CITY });
  expect(initialView.meta.state).toBe("done");
  expect(initialView.meta.text).toBe("昨天的部署记录一切正常。");
  expect(initialView.entries.some((e) => e.kind === "user" && e.text?.includes("昨天的部署记录"))).toBe(true);
  expect(initialView.entries.some((e) => e.kind === "assistant" && e.text?.includes("一切正常"))).toBe(true);

  const sayInput = { job: jobId, text: "现在呢，检查一下。", requestId: "req-u2" };
  const sayRes = await provider.call("say", sayInput, { asker: ALICE, to: CITY });
  expect(sayRes).toMatchObject({ job: jobId });
  await runner.waitForJob(jobId);

  const finalView = await provider.call("view", { job: jobId }, { asker: ALICE, to: CITY });
  expect(finalView.meta.state).toBe("done");
  expect(finalView.meta.text).toBe("现在也一切正常，迁移已完成。");
  const userTexts = finalView.entries.filter((e) => e.kind === "user").map((e) => e.text);
  expect(userTexts).toEqual(["帮我检查一下昨天的部署记录", "现在呢，检查一下。"]);
});

test("migrates pol.thread and pol.job alongside existing v0.3.229 rows and skips rescanning on reopen", async () => {
  const root = makeRoot();
  mkdirSync(join(root, "agent"), { recursive: true });
  const stoppedJobId = "ag_hist_stopped_01";
  const legacySessionJobId = "ag_legacy_pol_job_02";
  const existingV229JobId = "ag_v229_already_created";

  let stoppedStatusEntryId = 0;
  let stoppedConvNum = 0;

  const durableStorage = await openNodeSqliteStorage(join(root, "agent", "durable.sqlite"));
  const session = createSession(durableStorage);
  await session.commit(async (tx) => {
    const conv1 = await tx.createConversation({ ownership: { kind: "ownerless" } });
    stoppedConvNum = Number(conv1.id);
    const meta1 = await tx.doc(PolSessionMetaDoc, conv1.id);
    meta1.jobId = stoppedJobId;
    meta1.city = CITY;
    meta1.asker = ALICE;
    meta1.owner = ALICE;

    await tx.appendEntry(PolUserEntry, conv1.id, {
      data: { visibleText: "长任务分析" },
      model: [{ role: "user", content: "长任务分析", timestamp: 2_000 }],
    });
    const statusEntry = await tx.appendEntry(PolStatusEntry, conv1.id, {
      data: { state: "stopped", stopReason: "interrupted", at: 2_500 },
    });
    stoppedStatusEntryId = Number(statusEntry.id);

    await tx.appendEntry(LegacyDisplayEntry, conv1.id, {
      data: {
        key: stoppedJobId,
        seq: 1,
        kind: "user",
        at: 2_000,
        payload: { text: "长任务分析", owner: ALICE, role: "general", bot: "pol" },
      },
    });
    await tx.appendEntry(LegacyDisplayEntry, conv1.id, {
      data: {
        key: stoppedJobId,
        seq: 2,
        kind: "stopped",
        at: 2_500,
        payload: { reason: "interrupted" },
      },
    });

    const t1 = await tx.doc(LegacyThreadDoc, conv1.id);
    t1.key = stoppedJobId;
    t1.state = {
      seq: 2,
      restoreSeq: 0,
      approvalSeq: 0,
      clients: [],
      checkpoints: [],
      job: {
        id: stoppedJobId,
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        payer: ALICE,
        bot: "pol",
        taskId: "tsk_stopped_1",
        conversationId: stoppedConvNum,
        role: "general",
        slot: "main",
        think: false,
        ask: "长任务分析",
        state: "stopped",
        stopReason: "interrupted",
        stepsUsed: 1,
        tokensUsed: 10,
        turnStartSteps: 0,
        turnStartTokens: 0,
        capacityAttempts: 0,
        retryAt: 0,
        queuedRoutine: false,
        submittedEventSeq: 1,
        plan: [],
        deliverables: [],
        checkpoints: [],
        createdAt: 2_000,
        updatedAt: 2_500,
      },
    };

    const conv2 = await tx.createConversation({ ownership: { kind: "ownerless" } });
    await tx.appendEntry(LegacyJobEventEntry, conv2.id, {
      data: {
        seq: 1,
        kind: "user",
        at: 1_500,
        payload: { text: "早期会话记录", owner: ALICE, role: "general", bot: "pol" },
      },
    });
    await tx.appendEntry(LegacyJobEventEntry, conv2.id, {
      data: {
        seq: 2,
        kind: "done",
        at: 1_600,
        payload: { steps: 1, tokens: 5, verified: true },
      },
    });
    const legacyDoc = await tx.doc(LegacyJobDoc, legacySessionJobId, null);
    legacyDoc.timeline = conv2.id;
    legacyDoc.state = {
      seq: 2,
      restoreSeq: 0,
      approvalSeq: 0,
      clients: [],
      checkpoints: [],
      job: {
        id: legacySessionJobId,
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        payer: ALICE,
        bot: "pol",
        role: "general",
        slot: "main",
        think: false,
        ask: "早期会话记录",
        text: "早期回复",
        state: "done",
        stepsUsed: 1,
        tokensUsed: 5,
        turnStartSteps: 0,
        turnStartTokens: 0,
        capacityAttempts: 0,
        retryAt: 0,
        queuedRoutine: false,
        submittedEventSeq: 1,
        plan: [],
        deliverables: [],
        checkpoints: [],
        createdAt: 1_500,
        updatedAt: 1_600,
      },
    };
  }, ctx);
  await session.close(ctx);

  {
    const hostDb = new DatabaseSync(agentDbPath(root));
    hostDb.exec(`
      create table if not exists agent_threads (
        id                    text primary key,
        city                  text not null,
        owner_did             text not null,
        asker_did             text not null,
        payer_did             text not null,
        bot_id                text,
        holder                text not null default '',
        cap                   text not null default '',
        client_id             text,
        client_digest         text,
        dispatch_kind         text,
        parent_job_id         text,
        state                 text not null,
        conversation_id       integer,
        task_id               text,
        pending_task_id       integer,
        role_id               text not null,
        profile_id            text,
        slot                  text not null,
        think                 integer not null default 0,
        reply_mode            text,
        ui_lang               text,
        model                 text,
        ask                   text not null,
        text                  text,
        text_conv_id          integer,
        text_entry_id         integer,
        stop_reason           text,
        error                 text,
        error_kind            text,
        steps_used            integer not null default 0,
        tokens_used           integer not null default 0,
        turn_start_steps      integer not null default 0,
        turn_start_tokens     integer not null default 0,
        capacity_attempts     integer not null default 0,
        retry_at              integer not null default 0,
        queued_routine        integer not null default 0,
        has_background_origin integer not null default 0,
        input_seq             integer not null default 0,
        admitted_input_seq    integer not null default 0,
        restore_seq           integer not null default 0,
        recap_revision        integer not null default 0,
        recap_verified        integer not null default 0,
        stopped_by_user_at    integer,
        created_at            integer not null,
        updated_at            integer not null,
        meta_json             text not null default '{}'
      ) strict;
    `);
    hostDb
      .prepare(
        `insert into agent_threads (
          id, city, owner_did, asker_did, payer_did, bot_id, role_id, slot, state, ask, text, input_seq, admitted_input_seq, created_at, updated_at
        ) values (?, ?, ?, ?, ?, 'demos', 'general', 'main', 'done', 'v229 新建对话', 'v229 回复', 2, 1, 3000, 3100)`,
      )
      .run(existingV229JobId, CITY, ALICE, ALICE, ALICE);
    hostDb.close();
  }

  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  try {
    expect(store.getJob(existingV229JobId)?.text).toBe("v229 回复");
    const migratedStopped = store.getJob(stoppedJobId);
    expect(migratedStopped?.bot).toBe("demos");
    expect(migratedStopped?.state).toBe("stopped");
    expect(store.getLastTerminal(stoppedJobId)).toMatchObject({
      state: "stopped",
      resumable: true,
      entryId: stoppedStatusEntryId,
    });

    const migratedLegacy = store.getJob(legacySessionJobId);
    expect(migratedLegacy?.bot).toBe("demos");
    expect(migratedLegacy?.text).toBe("早期回复");
    expect(store.listJobsForOwner(CITY, ALICE, 10, "demos").map((j) => j.id)).toEqual([
      existingV229JobId,
      stoppedJobId,
      legacySessionJobId,
    ]);

    const config = Config({});
    const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
    const getSandbox = () => undefined;
    const { provider, runner } = agentProvider({
      city: CITY,
      store,
      storage,
      config,
      meter,
      getSandbox,
      tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
      keys: new KeyState("test-key"),
      is: () => true,
      completer: {
        provider: "Mock",
        model: "mock-model",
        chat: async () => ({ text: "中断任务已恢复完成。", model: "mock-model", tokens: 8, cut: false }),
      },
    });
    try {
      const resumeInput = { job: stoppedJobId, text: `/resume ${stoppedStatusEntryId}` };
      const resumeRes = await provider.call("say", resumeInput, { asker: ALICE, to: CITY });
      expect(resumeRes).toMatchObject({ job: stoppedJobId, state: "queued" });
      await runner.waitForJob(stoppedJobId);
      expect(store.getJob(stoppedJobId)?.state).toBe("done");
    } finally {
      runner.dispose();
    }
  } finally {
    const storageProto = Object.getPrototypeOf(await store.openDurableStorage()) as {
      scanConversations: (...args: unknown[]) => unknown;
      scanEntries: (...args: unknown[]) => unknown;
    };
    await store.close();

    const scanConvs = vi.spyOn(storageProto, "scanConversations");
    const scanEntries = vi.spyOn(storageProto, "scanEntries");
    const reopened = await AgentStore.open(agentDbPath(root));
    try {
      expect(scanConvs).not.toHaveBeenCalled();
      expect(scanEntries).not.toHaveBeenCalled();
      expect(reopened.listJobsForOwner(CITY, ALICE, 10, "demos")).toHaveLength(3);
    } finally {
      scanConvs.mockRestore();
      scanEntries.mockRestore();
      await reopened.close();
      storage.close();
    }
  }
});
