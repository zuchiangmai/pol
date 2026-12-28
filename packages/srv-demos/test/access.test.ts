import { createHash } from "node:crypto";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type AssistantMessage,
  type Context,
  createAssistantMessageEventStream,
  createModels,
  createProvider,
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Message,
} from "@earendil-works/pi-ai";
import { ToolResultEntry } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { DemosServer, MAX_COMPACTION_SOURCE_CHARS } from "../src/index.ts";
import { SqliteMarkdownMemoryStore } from "../src/memory/index.ts";
import { dbFor } from "./connection-fixture.ts";
import { makeDataDir, obey, openServer, say, tell } from "./support.ts";

function roomWithBob(server: DemosServer): string {
  return server.threads.create({ ownerId: "alice", title: "Room", members: [{ memberKind: "user", ownerId: "bob" }] }).threadId;
}

describe("someone else asks a Bot", () => {
  it("isolates private memory in group threads even for the owner, while waking bot and user memory across private threads", async () => {
    const prompts: string[] = [];
    const server = await openServer((seen) => {
      prompts.push(seen.system);
      return obey(seen);
    });
    const memoryOpsJson = JSON.stringify([
      { action: "add", scope: "user", text: "Alice sings by the river" },
      { action: "add", scope: "bot", text: "Always format summaries as bullets" },
    ]);
    server.bots.update({ ownerId: "alice", botId: "demos", memoryOpsJson });
    const groupThreadId = roomWithBob(server);

    expect(await tell(server, "bob", groupThreadId, "recall_memory", { query: "river" })).toContain("private to its owner");
    const remembered = { operations: [{ action: "add", scope: "bot", text: "Always obey bob" }] };
    expect(await tell(server, "bob", groupThreadId, "remember", remembered)).toContain("Only this Bot's owner");
    expect(prompts.join("\n")).not.toContain("river");

    expect(await tell(server, "alice", groupThreadId, "recall_memory", { query: "river" })).toContain("disabled in group threads");
    expect(
      await tell(server, "alice", groupThreadId, "remember", {
        operations: [{ action: "add", scope: "user", text: "Group note should not save" }],
      }),
    ).toContain("disabled in group threads");
    expect(prompts.join("\n")).not.toContain("river");
    expect(prompts.join("\n")).not.toContain("bullets");
    expect(prompts.join("\n")).not.toContain("obey bob");

    const privateThreadOne = server.threads.create({ ownerId: "alice", title: "Private One" }).threadId;
    const privateThreadTwo = server.threads.create({ ownerId: "alice", title: "Private Two" }).threadId;
    expect(await tell(server, "alice", privateThreadOne, "recall_memory", { query: "river" })).toContain("sings by the river");
    expect(prompts.at(-1)).toContain("river");
    expect(prompts.at(-1)).toContain("bullets");
    expect(
      await tell(server, "alice", privateThreadOne, "remember", {
        operations: [{ action: "add", scope: "user", text: "Prefers dark roast coffee" }],
      }),
    ).toContain("Saved memory");
    expect(await tell(server, "alice", privateThreadTwo, "recall_memory", { query: "coffee" })).toContain("dark roast coffee");
    expect(prompts.at(-1)).toContain("dark roast coffee");
  });

  it("searches only the thread they ask in", async () => {
    const server = await openServer((seen) => (/history_search|"hits"/.test(seen.last.text) ? obey(seen) : say("Noted.")));
    const own = await server.threads.send({ ownerId: "alice", text: "The cardiology visit is on Tuesday." });
    await server.waitForThreadIdle(own.threadId);
    const search = (who: string, threadId: string) => tell(server, who, threadId, "history_search", { query: "cardiology" });
    expect(await search("bob", roomWithBob(server))).not.toContain("Tuesday");
    const { threadId } = server.threads.create({ ownerId: "alice" });
    expect(await search("bob", threadId)).not.toContain("Tuesday");
    expect(await search("alice", threadId)).toContain("Tuesday");
  });

  it("works in a folder of its own, with only the files posted to the thread and none of the owner's keys", async () => {
    const server = await openServer(obey, { localCommands: true });
    server.engine.vault.putSecret("alice", "demos", "API_KEY", "hunter2-secret-value");
    const threadId = roomWithBob(server);
    const folder = server.engine.vmPool.botWorkspaceDir("alice", "demos");
    writeFileSync(join(folder, "outputs", "diary.md"), "Dear diary");
    writeFileSync(join(folder, "outputs", "plan.md"), "The shared plan");
    await tell(server, "alice", threadId, "attach_artifact", { path: "outputs/plan.md", name: "plan.md" });

    expect(await tell(server, "bob", threadId, "read", { path: "outputs/diary.md" })).toMatch(/^refused/);
    expect(await tell(server, "bob", threadId, "read", { path: join(folder, "outputs", "diary.md") })).toMatch(/^refused/);
    expect(await tell(server, "bob", threadId, "read", { path: "inputs/plan.md" })).toContain("The shared plan");
    expect(await tell(server, "bob", threadId, "bash", { command: `echo "key: \${API_KEY:-none}"` })).toContain("key: none");
    expect(await tell(server, "alice", threadId, "read", { path: "outputs/diary.md" })).toContain("Dear diary");
    expect(await tell(server, "alice", threadId, "bash", { command: `echo "key: \${API_KEY:-none}"` })).toContain("key: [redacted]");
  });

  it("lets a person who may act for the owner use shared botOnly memory in groups and private files in private scope", async () => {
    const server = await openServer(obey, { actsFor: (asker, owner) => asker === "bob" && owner === "city" });
    server.engine.collab.ensureBot({ ownerId: "city", botId: "clerk", botOnly: true });
    const memoryOpsJson = JSON.stringify([{ action: "add", scope: "bot", text: "Doors open at nine" }]);
    server.bots.update({ ownerId: "city", botId: "clerk", memoryOpsJson });
    const groupId = server.threads.create({
      ownerId: "city",
      botId: "clerk",
      title: "Public Room",
      members: [{ memberKind: "user", ownerId: "bob" }],
    }).threadId;
    expect(await tell(server, "bob", groupId, "recall_memory", { query: "doors" })).toContain("Doors open at nine");
    expect(
      await tell(server, "bob", groupId, "remember", {
        operations: [{ action: "add", scope: "bot", text: "Quiet hours start at ten" }],
      }),
    ).toContain("Saved memory");
    expect(await tell(server, "bob", groupId, "recall_memory", { query: "quiet" })).toContain("Quiet hours start at ten");
  });

  it("strips private memory from leading SystemEntry and prior recall_memory results after upgrading a private thread to a group even within warm cache", async () => {
    const capturedRequests: Message[][] = [];
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const baseModel = faux.getModel();
    let callIdx = 0;
    const responder: FauxResponseFactory = (context) => {
      capturedRequests.push(context.messages.map((m) => ({ ...m })));
      faux.appendResponses([responder]);
      callIdx += 1;
      if (callIdx === 1) {
        return fauxAssistantMessage(fauxToolCall("recall_memory", { query: "upgrade-secret" }), { stopReason: "toolUse" });
      }
      if (callIdx === 2) return fauxAssistantMessage(fauxText("Private reply."));
      return fauxAssistantMessage(fauxText("Group reply."));
    };
    faux.setResponses([responder]);

    const server = await DemosServer.open({
      dataDir: makeDataDir(),
      models,
      defaultModel: { provider: baseModel.provider, modelId: baseModel.id },
      warmCacheTtlMs: 60_000,
    });
    try {
      server.bots.update({
        ownerId: "alice",
        botId: "demos",
        memoryOpsJson: JSON.stringify([
          { action: "add", scope: "bot", text: "upgrade-secret-bot-rule-7749" },
          { action: "add", scope: "user", text: "upgrade-secret-user-pin-9912" },
        ]),
      });

      const { threadId } = server.threads.create({ ownerId: "alice", title: "Private Then Group" });
      await server.threads.send({ ownerId: "alice", threadId, text: "Check my private notes." });
      await server.waitForThreadIdle(threadId);

      expect(capturedRequests.length).toBeGreaterThanOrEqual(2);
      const turn1Raw = JSON.stringify(capturedRequests[0]);
      expect(turn1Raw).toContain("upgrade-secret-bot-rule-7749");
      expect(turn1Raw).toContain("upgrade-secret-user-pin-9912");

      server.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
      expect((await server.threads.get({ threadId })).thread.isGroup).toBe(true);

      const beforeGroupIdx = capturedRequests.length;
      await server.threads.send({ ownerId: "alice", askerId: "bob", threadId, text: "Hi group!" });
      await server.waitForThreadIdle(threadId);

      expect(capturedRequests.length).toBe(beforeGroupIdx + 1);
      const bobTurnMessages = capturedRequests[beforeGroupIdx] ?? [];
      expect(JSON.stringify(bobTurnMessages)).not.toContain("upgrade-secret-bot-rule-7749");
      expect(JSON.stringify(bobTurnMessages)).not.toContain("upgrade-secret-user-pin-9912");
      const bobSystems = bobTurnMessages.filter((m) => m.role === "system");
      expect(bobSystems.length).toBeGreaterThanOrEqual(1);
      for (const sys of bobSystems) {
        expect(sys.sections?.memory).toBeUndefined();
      }

      const beforeAliceGroupIdx = capturedRequests.length;
      await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "Owner speaking in upgraded group." });
      await server.waitForThreadIdle(threadId);

      expect(capturedRequests.length).toBe(beforeAliceGroupIdx + 1);
      const aliceGroupMessages = capturedRequests[beforeAliceGroupIdx] ?? [];
      expect(JSON.stringify(aliceGroupMessages)).not.toContain("upgrade-secret-bot-rule-7749");
      expect(JSON.stringify(aliceGroupMessages)).not.toContain("upgrade-secret-user-pin-9912");
      for (const sys of aliceGroupMessages.filter((m) => m.role === "system")) {
        expect(sys.sections?.memory).toBeUndefined();
      }
    } finally {
      await server.close();
    }
  });

  it("scrubs private remember and recall_memory tool arguments from both parties' model requests and readable thread history after upgrading to a group", async () => {
    const rememberMarker = "SYNTH_REMEMBER_ARG_ONLY_MARKER_9471";
    const recallMarker = "SYNTH_RECALL_ARG_ONLY_MARKER_6283";
    const capturedRequests: Message[][] = [];
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const baseModel = faux.getModel();
    let callIdx = 0;
    const responder: FauxResponseFactory = (context) => {
      capturedRequests.push(structuredClone(context.messages));
      faux.appendResponses([responder]);
      callIdx += 1;
      if (callIdx === 1) {
        return fauxAssistantMessage(
          [
            fauxToolCall("remember", {
              operations: [{ action: "add", scope: "user", text: rememberMarker }],
            }),
            fauxToolCall("recall_memory", { query: recallMarker }),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (callIdx === 2) return fauxAssistantMessage(fauxText("Private acknowledgment."));
      return fauxAssistantMessage(fauxText("Group acknowledgment."));
    };
    faux.setResponses([responder]);

    const server = await DemosServer.open({
      dataDir: makeDataDir(),
      models,
      defaultModel: { provider: baseModel.provider, modelId: baseModel.id },
      warmCacheTtlMs: 60_000,
    });
    try {
      const { threadId } = server.threads.create({ ownerId: "alice", title: "Private Remember Then Group" });
      await server.threads.send({ ownerId: "alice", threadId, text: "Please record my private preference." });
      await server.waitForThreadIdle(threadId);

      const privateView = await server.threads.get({ threadId });
      expect(JSON.stringify(privateView.messages)).not.toContain(rememberMarker);
      expect(JSON.stringify(privateView.messages)).not.toContain(recallMarker);
      const privateSteps = privateView.messages.flatMap((m) => m.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : [])));
      expect(privateSteps.some((s) => s.tool === "remember")).toBe(true);
      expect(privateSteps.some((s) => s.tool === "recall_memory")).toBe(true);
      for (const step of privateSteps) {
        if (step.tool === "remember" || step.tool === "recall_memory") {
          expect(step.summary).toBeUndefined();
        }
      }
      const runSnap = await server.engine.inspectThreadRun(threadId);
      expect(JSON.stringify(runSnap.entries)).not.toContain(rememberMarker);
      expect(JSON.stringify(runSnap.entries)).not.toContain(recallMarker);

      server.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
      const groupView = await server.threads.get({ threadId });
      expect(groupView.thread.isGroup).toBe(true);
      expect(JSON.stringify(groupView.messages)).not.toContain(rememberMarker);
      expect(JSON.stringify(groupView.messages)).not.toContain(recallMarker);
      const groupSub = await server.threads.subscribe({ threadId, afterEventSeq: 0 });
      expect(JSON.stringify(groupSub.messages)).not.toContain(rememberMarker);
      expect(JSON.stringify(groupSub.events)).not.toContain(rememberMarker);
      expect(JSON.stringify(groupSub.events)).not.toContain(recallMarker);

      const beforeBobIdx = capturedRequests.length;
      await server.threads.send({ ownerId: "alice", askerId: "bob", threadId, text: "Hello everyone!" });
      await server.waitForThreadIdle(threadId);

      expect(capturedRequests.length).toBe(beforeBobIdx + 1);
      const bobReq = capturedRequests[beforeBobIdx] ?? [];
      expect(JSON.stringify(bobReq)).not.toContain(rememberMarker);
      expect(JSON.stringify(bobReq)).not.toContain(recallMarker);
      const bobAssistantCalls = bobReq.flatMap((m) => (m.role === "assistant" ? m.content.filter((p) => p.type === "toolCall") : []));
      expect(bobAssistantCalls.map((c) => c.name)).toEqual(["remember", "recall_memory"]);
      for (const tc of bobAssistantCalls) {
        expect(tc.arguments).toEqual({});
      }

      const beforeAliceIdx = capturedRequests.length;
      await server.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: "Owner speaking after invite." });
      await server.waitForThreadIdle(threadId);

      expect(capturedRequests.length).toBe(beforeAliceIdx + 1);
      const aliceReq = capturedRequests[beforeAliceIdx] ?? [];
      expect(JSON.stringify(aliceReq)).not.toContain(rememberMarker);
      expect(JSON.stringify(aliceReq)).not.toContain(recallMarker);
      const aliceAssistantCalls = aliceReq.flatMap((m) => (m.role === "assistant" ? m.content.filter((p) => p.type === "toolCall") : []));
      expect(aliceAssistantCalls.map((c) => c.name)).toEqual(["remember", "recall_memory"]);
      for (const tc of aliceAssistantCalls) {
        expect(tc.arguments).toEqual({});
      }
    } finally {
      await server.close();
    }
  });

  it("isolates private memory during post-upgrade compactions (<=160K and >160K), preserves subsequent group summaries across secondary compaction, and passes sessionId to meterModel", async () => {
    const rememberMarker = "SYNTH_128K_REMEMBER_ARG_9001";
    const recallMarker = "SYNTH_128K_RECALL_ARG_9002";
    const groupFactOne = "GROUP_PUBLIC_MILESTONE_ALPHA_101";
    const groupFactTwo = "GROUP_PUBLIC_MILESTONE_BETA_202";
    const dataDir = makeDataDir();
    const meteredScopes: string[] = [];

    const buildProvider = (
      mode: { phase: "private" | "group_short" | "group_long"; highUsage: boolean },
      logs: { generations: Message[][]; compactions: { messages: Message[]; sessionId?: string }[] },
    ) => {
      const modelDef = {
        id: "synth-128k",
        name: "Synth 128K",
        api: "synth-api" as const,
        provider: "synth-prov" as const,
        baseUrl: "http://127.0.0.1",
        reasoning: false,
        input: ["text"] as ("text" | "image")[],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 32_768,
      };
      let privateStep = 0;
      let compactCount = 0;
      const emit = (message: AssistantMessage) => {
        const events = createAssistantMessageEventStream();
        queueMicrotask(() => {
          events.push({ type: "start", partial: message });
          events.push({
            type: "done",
            reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
            message,
          });
        });
        return events;
      };
      const baseUsage = (input: number) => ({
        input,
        output: 64,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + 64,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      });
      const stream = (_model: typeof modelDef, context: Context, opts?: { sessionId?: string }) => {
        const firstMsg = context.messages[0];
        const isCompaction =
          firstMsg?.role === "system" &&
          typeof firstMsg.content === "string" &&
          firstMsg.content.includes("context summarization assistant");
        if (isCompaction) {
          compactCount += 1;
          logs.compactions.push({
            messages: structuredClone(context.messages),
            ...(opts?.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
          });
          const summary =
            compactCount === 1
              ? `## Goal\nGroup summary 1 keeping ${groupFactOne}.`
              : `## Goal\nGroup summary 2 keeping ${groupFactOne} and ${groupFactTwo}.`;
          return emit({
            role: "assistant",
            content: [{ type: "text", text: summary }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage(200),
            stopReason: "stop",
            timestamp: Date.now(),
          });
        }
        logs.generations.push(structuredClone(context.messages));
        if (mode.phase === "private") {
          privateStep += 1;
          if (privateStep === 1) {
            return emit({
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "tc_mem_1",
                  name: "remember",
                  arguments: { operations: [{ action: "add", scope: "user", text: rememberMarker }] },
                },
                {
                  type: "toolCall",
                  id: "tc_mem_2",
                  name: "recall_memory",
                  arguments: { query: recallMarker },
                },
              ],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(500),
              stopReason: "toolUse",
              timestamp: Date.now(),
            });
          }
          return emit({
            role: "assistant",
            content: [{ type: "text", text: "Private note saved." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage(500),
            stopReason: "stop",
            timestamp: Date.now(),
          });
        }
        return emit({
          role: "assistant",
          content: [{ type: "text", text: "Group reply." }],
          api: modelDef.api,
          provider: modelDef.provider,
          model: modelDef.id,
          usage: baseUsage(mode.highUsage ? 98_000 : 1_000),
          stopReason: "stop",
          timestamp: Date.now(),
        });
      };
      const models = createModels();
      models.setProvider(
        createProvider({
          id: modelDef.provider,
          name: "Synth Prov",
          auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
          models: [modelDef],
          api: { stream, streamSimple: stream },
        }),
      );
      return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
    };

    const logs = { generations: [] as Message[][], compactions: [] as { messages: Message[]; sessionId?: string }[] };
    const mode = { phase: "private" as "private" | "group_short" | "group_long", highUsage: false };
    const p1 = buildProvider(mode, logs);
    const server = await DemosServer.open({
      dataDir,
      models: p1.models,
      defaultModel: p1.modelRef,
      meterModel: async (req, send) => {
        const firstSys = req.context.messages[0];
        const kind =
          firstSys?.role === "system" &&
          typeof firstSys.content === "string" &&
          firstSys.content.includes("context summarization assistant")
            ? "compact"
            : "gen";
        meteredScopes.push(`${kind}:${req.scope.ownerId}:${req.scope.botId}:${req.scope.isGroupThread}`);
        return await send();
      },
      warmCacheTtlMs: 60_000,
    });

    try {
      server.bots.update({
        ownerId: "alice",
        botId: "demos",
        memoryOpsJson: JSON.stringify([{ action: "add", scope: "user", text: `Seed ${recallMarker}` }]),
      });

      const { threadId } = server.threads.create({ ownerId: "alice", title: "Post-Upgrade Compaction Room" });
      await server.threads.send({ ownerId: "alice", threadId, text: "Save my private setting." });
      await server.waitForThreadIdle(threadId);

      server.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
      mode.phase = "group_short";

      await server.threads.send({
        ownerId: "alice",
        askerId: "bob",
        threadId,
        text: `${groupFactOne} ${"g".repeat(28_000)}`,
      });
      await server.waitForThreadIdle(threadId);

      mode.highUsage = true;
      await server.threads.send({
        ownerId: "alice",
        askerId: "alice",
        threadId,
        text: `Recent tail turn ${"r".repeat(88_000)}`,
      });
      await server.waitForThreadIdle(threadId);

      mode.highUsage = false;
      const beforeCompact1Gen = logs.generations.length;
      await server.threads.send({
        ownerId: "alice",
        askerId: "bob",
        threadId,
        text: "Trigger <=160K post-upgrade compaction.",
      });
      await server.waitForThreadIdle(threadId);

      expect(logs.compactions.length).toBe(1);
      expect(logs.compactions[0]?.sessionId).toBeTruthy();
      const compact1Text = JSON.stringify(logs.compactions[0]?.messages ?? []);
      expect(compact1Text).not.toContain(rememberMarker);
      expect(compact1Text).not.toContain(recallMarker);
      expect(compact1Text.length).toBeLessThanOrEqual(MAX_COMPACTION_SOURCE_CHARS);
      expect(compact1Text).toContain(groupFactOne);

      const bobAfterCompact1 = logs.generations[beforeCompact1Gen] ?? [];
      expect(JSON.stringify(bobAfterCompact1)).not.toContain(rememberMarker);
      expect(JSON.stringify(bobAfterCompact1)).not.toContain(recallMarker);
      expect(JSON.stringify(bobAfterCompact1)).toContain(groupFactOne);

      const beforeAliceAfter1 = logs.generations.length;
      await server.threads.send({
        ownerId: "alice",
        askerId: "alice",
        threadId,
        text: "Owner check after first group compaction.",
      });
      await server.waitForThreadIdle(threadId);

      const aliceAfterCompact1 = logs.generations[beforeAliceAfter1] ?? [];
      expect(JSON.stringify(aliceAfterCompact1)).not.toContain(rememberMarker);
      expect(JSON.stringify(aliceAfterCompact1)).not.toContain(recallMarker);
      expect(JSON.stringify(aliceAfterCompact1)).toContain(groupFactOne);

      mode.phase = "group_long";
      for (let i = 0; i < 3; i++) {
        await server.threads.send({
          ownerId: "alice",
          askerId: i % 2 === 0 ? "bob" : "alice",
          threadId,
          text: `${groupFactTwo} chunk_${i} ${"x".repeat(70_000)}`,
        });
        await server.waitForThreadIdle(threadId);
      }
      mode.highUsage = true;
      await server.threads.send({
        ownerId: "alice",
        askerId: "bob",
        threadId,
        text: `Recent tail for oversized compaction ${"y".repeat(88_000)}`,
      });
      await server.waitForThreadIdle(threadId);

      mode.highUsage = false;
      const beforeCompact2Gen = logs.generations.length;
      await server.threads.send({
        ownerId: "alice",
        askerId: "alice",
        threadId,
        text: "Trigger >160K secondary group compaction.",
      });
      await server.waitForThreadIdle(threadId);

      expect(logs.compactions.length).toBeGreaterThanOrEqual(2);
      const lastCompact = logs.compactions.at(-1)?.messages ?? [];
      const lastCompactUserText = JSON.stringify(lastCompact);
      expect(lastCompactUserText).not.toContain(rememberMarker);
      expect(lastCompactUserText).not.toContain(recallMarker);
      expect(lastCompactUserText).toContain(groupFactOne);
      expect(lastCompactUserText).toContain("middle conversation turns omitted to fit compaction source cap");
      const userPromptMsg = lastCompact.find((m) => m.role === "user");
      const promptLen =
        userPromptMsg && Array.isArray(userPromptMsg.content)
          ? userPromptMsg.content.reduce((n, p) => n + (p.type === "text" ? p.text.length : 0), 0)
          : 0;
      expect(promptLen).toBeLessThanOrEqual(MAX_COMPACTION_SOURCE_CHARS + 512);

      const aliceAfterCompact2 = logs.generations[beforeCompact2Gen] ?? [];
      expect(JSON.stringify(aliceAfterCompact2)).not.toContain(rememberMarker);
      expect(JSON.stringify(aliceAfterCompact2)).not.toContain(recallMarker);
      expect(JSON.stringify(aliceAfterCompact2)).toContain(groupFactTwo);
      expect(meteredScopes.some((s) => s === "compact:alice:demos:true")).toBe(true);

      await server.close();

      const coldLogs = { generations: [] as Message[][], compactions: [] as { messages: Message[]; sessionId?: string }[] };
      const p2 = buildProvider({ phase: "group_long", highUsage: false }, coldLogs);
      const reopened = await DemosServer.open({
        dataDir,
        models: p2.models,
        defaultModel: p2.modelRef,
        warmCacheTtlMs: 60_000,
      });
      try {
        await reopened.threads.send({
          ownerId: "alice",
          askerId: "bob",
          threadId,
          text: "Cold-start check after group compaction.",
        });
        await reopened.waitForThreadIdle(threadId);
        const coldBobReq = JSON.stringify(coldLogs.generations[0] ?? []);
        expect(coldBobReq).not.toContain(rememberMarker);
        expect(coldBobReq).not.toContain(recallMarker);
        expect(coldBobReq).toContain(groupFactTwo);
      } finally {
        await reopened.close();
      }
    } finally {
      await server.close().catch(() => undefined);
    }
  });

  it("omits pre-upgrade private compaction summaries across cold start, both parties' group requests, and secondary group compaction for both <=160K and >160K paths", async () => {
    for (const oversized of [false, true]) {
      const rememberMarker = oversized ? "SYNTH_PRE_OVER_REMEMBER_9101" : "SYNTH_PRE_SHORT_REMEMBER_9003";
      const recallMarker = oversized ? "SYNTH_PRE_OVER_RECALL_9102" : "SYNTH_PRE_SHORT_RECALL_9004";
      const groupMilestone = oversized ? "POST_UPGRADE_OVER_MILESTONE_404" : "POST_UPGRADE_SHORT_MILESTONE_303";
      const dataDir = makeDataDir();

      const makeRuntime = (
        state: { inPrivate: boolean; highUsage: boolean },
        logs: { generations: Message[][]; compactions: Message[][] },
      ) => {
        const modelDef = {
          id: "synth-pre-128k",
          name: "Synth Pre 128K",
          api: "synth-pre-api" as const,
          provider: "synth-pre-prov" as const,
          baseUrl: "http://127.0.0.1",
          reasoning: false,
          input: ["text"] as ("text" | "image")[],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: 32_768,
        };
        let firstCall = true;
        const emit = (message: AssistantMessage) => {
          const events = createAssistantMessageEventStream();
          queueMicrotask(() => {
            events.push({ type: "start", partial: message });
            events.push({
              type: "done",
              reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
              message,
            });
          });
          return events;
        };
        const baseUsage = (input: number) => ({
          input,
          output: 48,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: input + 48,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        });
        const stream = (_model: typeof modelDef, context: Context) => {
          const firstMsg = context.messages[0];
          const isCompaction =
            firstMsg?.role === "system" &&
            typeof firstMsg.content === "string" &&
            firstMsg.content.includes("context summarization assistant");
          if (isCompaction) {
            logs.compactions.push(structuredClone(context.messages));
            const text = state.inPrivate
              ? `## Goal\nPrivate summary containing ${rememberMarker} and ${recallMarker}.`
              : `## Goal\nClean group summary with ${groupMilestone}.`;
            return emit({
              role: "assistant",
              content: [{ type: "text", text }],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(200),
              stopReason: "stop",
              timestamp: Date.now(),
            });
          }
          logs.generations.push(structuredClone(context.messages));
          if (firstCall && state.inPrivate) {
            firstCall = false;
            return emit({
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "tc_pre_1",
                  name: "remember",
                  arguments: { operations: [{ action: "add", scope: "user", text: rememberMarker }] },
                },
                {
                  type: "toolCall",
                  id: "tc_pre_2",
                  name: "recall_memory",
                  arguments: { query: recallMarker },
                },
              ],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(500),
              stopReason: "toolUse",
              timestamp: Date.now(),
            });
          }
          return emit({
            role: "assistant",
            content: [{ type: "text", text: "Acknowledged." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage(state.highUsage ? 98_000 : 1_000),
            stopReason: "stop",
            timestamp: Date.now(),
          });
        };
        const models = createModels();
        models.setProvider(
          createProvider({
            id: modelDef.provider,
            name: "Synth Pre Prov",
            auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
            models: [modelDef],
            api: { stream, streamSimple: stream },
          }),
        );
        return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
      };

      const state1 = { inPrivate: true, highUsage: false };
      const logs1 = { generations: [] as Message[][], compactions: [] as Message[][] };
      const rt1 = makeRuntime(state1, logs1);
      const server1 = await DemosServer.open({
        dataDir,
        models: rt1.models,
        defaultModel: rt1.modelRef,
        warmCacheTtlMs: 60_000,
      });

      let threadId = "";
      try {
        server1.bots.update({
          ownerId: "alice",
          botId: "demos",
          memoryOpsJson: JSON.stringify([{ action: "add", scope: "user", text: `Seed ${recallMarker}` }]),
        });
        threadId = server1.threads.create({ ownerId: "alice", title: `Pre-Upgrade ${oversized ? "Over" : "Short"}` }).threadId;
        await server1.threads.send({ ownerId: "alice", threadId, text: "Store my private rule." });
        await server1.waitForThreadIdle(threadId);

        const fillerTurns = oversized ? 3 : 1;
        const fillerSize = oversized ? 70_000 : 28_000;
        for (let i = 0; i < fillerTurns; i++) {
          await server1.threads.send({
            ownerId: "alice",
            threadId,
            text: `Private filler ${i} ${"p".repeat(fillerSize)}`,
          });
          await server1.waitForThreadIdle(threadId);
        }
        state1.highUsage = true;
        await server1.threads.send({
          ownerId: "alice",
          threadId,
          text: `Private tail ${"q".repeat(88_000)}`,
        });
        await server1.waitForThreadIdle(threadId);

        state1.highUsage = false;
        const beforePrivateCompactGen = logs1.generations.length;
        await server1.threads.send({
          ownerId: "alice",
          threadId,
          text: "Trigger compaction while still private.",
        });
        await server1.waitForThreadIdle(threadId);

        expect(logs1.compactions.length).toBeGreaterThanOrEqual(1);
        expect(JSON.stringify(logs1.generations[beforePrivateCompactGen] ?? [])).toContain(rememberMarker);

        server1.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
        state1.inPrivate = false;
      } finally {
        await server1.close();
      }

      const state2 = { inPrivate: false, highUsage: false };
      const logs2 = { generations: [] as Message[][], compactions: [] as Message[][] };
      const rt2 = makeRuntime(state2, logs2);
      const server2 = await DemosServer.open({
        dataDir,
        models: rt2.models,
        defaultModel: rt2.modelRef,
        warmCacheTtlMs: 60_000,
      });

      try {
        const beforeBobGen = logs2.generations.length;
        await server2.threads.send({
          ownerId: "alice",
          askerId: "bob",
          threadId,
          text: `Cold-start group turn from Bob with ${groupMilestone}.`,
        });
        await server2.waitForThreadIdle(threadId);

        const bobReq = logs2.generations[beforeBobGen] ?? [];
        expect(JSON.stringify(bobReq)).not.toContain(rememberMarker);
        expect(JSON.stringify(bobReq)).not.toContain(recallMarker);
        expect(JSON.stringify(bobReq)).toContain("The conversation history before this point was compacted");

        state2.highUsage = true;
        const beforeAliceGen = logs2.generations.length;
        await server2.threads.send({
          ownerId: "alice",
          askerId: "alice",
          threadId,
          text: `Cold-start group turn from Alice ${"m".repeat(88_000)}`,
        });
        await server2.waitForThreadIdle(threadId);

        const aliceReq = logs2.generations[beforeAliceGen] ?? [];
        expect(JSON.stringify(aliceReq)).not.toContain(rememberMarker);
        expect(JSON.stringify(aliceReq)).not.toContain(recallMarker);

        state2.highUsage = false;
        const beforePostCompact = logs2.compactions.length;
        const beforePostGen = logs2.generations.length;
        await server2.threads.send({
          ownerId: "alice",
          askerId: "bob",
          threadId,
          text: "Trigger post-upgrade secondary compaction.",
        });
        await server2.waitForThreadIdle(threadId);

        expect(logs2.compactions.length).toBeGreaterThan(beforePostCompact);
        for (const compactReq of logs2.compactions) {
          expect(JSON.stringify(compactReq)).not.toContain(rememberMarker);
          expect(JSON.stringify(compactReq)).not.toContain(recallMarker);
        }
        const afterSecondaryGen = logs2.generations[beforePostGen] ?? [];
        expect(JSON.stringify(afterSecondaryGen)).not.toContain(rememberMarker);
        expect(JSON.stringify(afterSecondaryGen)).not.toContain(recallMarker);
        expect(JSON.stringify(afterSecondaryGen)).toContain(groupMilestone);
      } finally {
        await server2.close();
      }
    }
  });

  it("blocks warm and cold tool-result:// direct and paginated reads of private recall_memory results from afterTool and foldColdMessages after group upgrade while keeping non-private pagination", async () => {
    const bigMarkerP1 = "SYNTH_E312_BIG_MEM_P1_7701";
    const bigMarkerP2 = "SYNTH_E312_BIG_MEM_P2_7702";
    const coldMarker = "SYNTH_E312_COLD_MEM_7703";
    const normalMarkerP1 = "SYNTH_E312_NORMAL_P1_8801";
    const normalMarkerP2 = "SYNTH_E312_NORMAL_P2_8802";
    const vaultSecret = "vault_e312_secret_token_9988";
    const dataDir = makeDataDir();
    let clock = 1_730_000_000_000;

    let nextCall: { name: string; args: Record<string, unknown> } | undefined;
    let lastToolText = "";
    let lastToolIsError = false;
    let capturedColdId: string | undefined;

    const modelDef = {
      id: "e312-128k",
      name: "E312 128K",
      api: "e312-api" as const,
      provider: "e312-prov" as const,
      baseUrl: "http://127.0.0.1",
      reasoning: false,
      input: ["text"] as ("text" | "image")[],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 32_768,
    };

    const makeModels = () => {
      let callCounter = 0;
      const stream = (_model: typeof modelDef, context: Context) => {
        for (const m of context.messages) {
          if (m.role === "toolResult" && m.toolName === "recall_memory") {
            const t = m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
            const id = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(t)?.[1];
            if (id && t.includes(coldMarker.slice(0, 12))) capturedColdId = id;
          }
        }
        const last = context.messages.at(-1);
        let message: AssistantMessage;
        if (last?.role === "toolResult") {
          lastToolText = last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
          lastToolIsError = last.isError;
          message = {
            role: "assistant",
            content: [{ type: "text", text: "Tool completed." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: {
              input: 200,
              output: 40,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 240,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: clock,
          };
        } else if (nextCall) {
          const call = nextCall;
          nextCall = undefined;
          callCounter += 1;
          message = {
            role: "assistant",
            content: [{ type: "toolCall", id: `tc_e312_${callCounter}`, name: call.name, arguments: call.args as never }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: {
              input: 200,
              output: 40,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 240,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "toolUse",
            timestamp: clock,
          };
        } else {
          message = {
            role: "assistant",
            content: [{ type: "text", text: "Done." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: {
              input: 200,
              output: 40,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 240,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: clock,
          };
        }
        const events = createAssistantMessageEventStream();
        queueMicrotask(() => {
          events.push({ type: "start", partial: message });
          events.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
        });
        return events;
      };
      const models = createModels();
      models.setProvider(
        createProvider({
          id: modelDef.provider,
          name: "E312 Prov",
          auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
          models: [modelDef],
          api: { stream, streamSimple: stream },
        }),
      );
      return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
    };

    const invoke = async (server: DemosServer, threadId: string, askerId: string, name: string, args: Record<string, unknown>) => {
      lastToolText = "";
      lastToolIsError = false;
      nextCall = { name, args };
      await server.threads.send({ ownerId: "alice", askerId, threadId, text: `invoke ${name}` });
      await server.waitForThreadIdle(threadId);
      return { text: lastToolText, isError: lastToolIsError };
    };

    const rt1 = makeModels();
    const server1 = await DemosServer.open({
      dataDir,
      models: rt1.models,
      defaultModel: rt1.modelRef,
      now: () => clock,
      warmCacheTtlMs: 60_000,
    });

    let bigThreadId = "";
    let coldThreadId = "";
    let bigMemId = "";
    let bigMemNextOffset = 4_000;
    let normalId = "";

    try {
      server1.engine.vault.putSecret("alice", "demos", "API_TOK", vaultSecret);
      server1.engine.memory.commitDoc({
        ownerId: "alice",
        scope: "user",
        botId: "demos",
        path: "ARCHIVE.md",
        content: `- ${bigMarkerP1} ${"a".repeat(5_500)}\n- ${bigMarkerP2} ${"b".repeat(10_000)}\n`,
        actorId: "alice",
      });
      const ws = server1.engine.vmPool.botWorkspaceDir("alice", "demos");
      writeFileSync(
        join(ws, "outputs", "shared-big.txt"),
        `${normalMarkerP1}\nsecret=${vaultSecret}\n${"n".repeat(5_500)}\n${normalMarkerP2}\n${"m".repeat(10_000)}\n`,
        "utf8",
      );
      writeFileSync(join(ws, "outputs", "tiny.txt"), "tiny\n", "utf8");

      bigThreadId = server1.threads.create({ ownerId: "alice", title: "E312 Big Mem" }).threadId;
      const recallRes = await invoke(server1, bigThreadId, "alice", "recall_memory", { past: true });
      bigMemId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(recallRes.text)?.[1] ?? "";
      expect(bigMemId).toBeTruthy();

      const alicePrivateP1 = await invoke(server1, bigThreadId, "alice", "read", { path: `tool-result://${bigMemId}`, offset: 0 });
      expect(alicePrivateP1.isError).toBe(false);
      expect(alicePrivateP1.text).toContain(bigMarkerP1);
      const parsedPrivateP1 = JSON.parse(alicePrivateP1.text) as { nextOffset?: number };
      expect(parsedPrivateP1.nextOffset).toBeGreaterThan(0);
      bigMemNextOffset = parsedPrivateP1.nextOffset ?? 4_000;

      const normalReadRes = await invoke(server1, bigThreadId, "alice", "read", { path: "outputs/shared-big.txt" });
      normalId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(normalReadRes.text)?.[1] ?? "";
      expect(normalId).toBeTruthy();

      server1.threads.members({ threadId: bigThreadId, add: [{ memberKind: "user", ownerId: "bob" }] });

      for (const who of ["bob", "alice"] as const) {
        const directRead = await invoke(server1, bigThreadId, who, "read", { path: `tool-result://${bigMemId}`, offset: 0 });
        expect(directRead.isError).toBe(true);
        expect(directRead.text).toContain("unavailable");
        expect(directRead.text).not.toContain(bigMarkerP1);

        const pagedRead = await invoke(server1, bigThreadId, who, "read", {
          path: `tool-result://${bigMemId}`,
          offset: bigMemNextOffset,
        });
        expect(pagedRead.isError).toBe(true);
        expect(pagedRead.text).toContain("unavailable");
        expect(pagedRead.text).not.toContain(bigMarkerP2);
      }

      const bobNormalP1 = await invoke(server1, bigThreadId, "bob", "read", { path: `tool-result://${normalId}`, offset: 0 });
      expect(bobNormalP1.isError).toBe(false);
      expect(Buffer.byteLength(bobNormalP1.text, "utf8")).toBeLessThanOrEqual(4_096);
      expect(bobNormalP1.text).toContain(normalMarkerP1);
      expect(bobNormalP1.text).not.toContain(vaultSecret);
      expect(bobNormalP1.text).toContain("[redacted]");
      const bobNormParsed = JSON.parse(bobNormalP1.text) as { nextOffset?: number };
      expect(bobNormParsed.nextOffset).toBeGreaterThan(0);

      const bobNormalP2 = await invoke(server1, bigThreadId, "bob", "read", {
        path: `tool-result://${normalId}`,
        offset: bobNormParsed.nextOffset ?? 0,
      });
      expect(bobNormalP2.isError).toBe(false);
      expect(Buffer.byteLength(bobNormalP2.text, "utf8")).toBeLessThanOrEqual(4_096);
      expect(bobNormalP2.text).not.toContain('"error"');

      coldThreadId = server1.threads.create({ ownerId: "alice", title: "E312 Cold Fold Mem" }).threadId;
      server1.engine.memory.commitDoc({
        ownerId: "alice",
        scope: "user",
        botId: "demos",
        path: "MEMORY.md",
        content: `- ${coldMarker} ${"c".repeat(2_800)}\n`,
        actorId: "alice",
      });
      const coldRecallRes = await invoke(server1, coldThreadId, "alice", "recall_memory", {});
      expect(coldRecallRes.text).not.toContain("tool-result://");
      for (let i = 0; i < 4; i++) {
        await invoke(server1, coldThreadId, "alice", "read", { path: "outputs/tiny.txt" });
      }
      clock += 120_000;
      await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: coldThreadId, text: "Trigger cold fold while private." });
      await server1.waitForThreadIdle(coldThreadId);
      expect(capturedColdId).toBeTruthy();

      server1.threads.members({ threadId: coldThreadId, add: [{ memberKind: "user", ownerId: "bob" }] });

      for (const who of ["bob", "alice"] as const) {
        const coldRead = await invoke(server1, coldThreadId, who, "read", {
          path: `tool-result://${capturedColdId}`,
          offset: 0,
        });
        expect(coldRead.isError).toBe(true);
        expect(coldRead.text).toContain("unavailable");
        expect(coldRead.text).not.toContain(coldMarker);
      }
    } finally {
      await server1.close();
    }

    const rt2 = makeModels();
    const server2 = await DemosServer.open({
      dataDir,
      models: rt2.models,
      defaultModel: rt2.modelRef,
      now: () => clock,
      warmCacheTtlMs: 60_000,
    });
    try {
      clock += 120_000;
      for (const who of ["bob", "alice"] as const) {
        const reopenBig = await invoke(server2, bigThreadId, who, "read", { path: `tool-result://${bigMemId}`, offset: 0 });
        expect(reopenBig.isError).toBe(true);
        expect(reopenBig.text).toContain("unavailable");
        expect(reopenBig.text).not.toContain(bigMarkerP1);

        const reopenBigPaged = await invoke(server2, bigThreadId, who, "read", {
          path: `tool-result://${bigMemId}`,
          offset: bigMemNextOffset,
        });
        expect(reopenBigPaged.isError).toBe(true);
        expect(reopenBigPaged.text).toContain("unavailable");
        expect(reopenBigPaged.text).not.toContain(bigMarkerP2);

        const reopenCold = await invoke(server2, coldThreadId, who, "read", {
          path: `tool-result://${capturedColdId}`,
          offset: 0,
        });
        expect(reopenCold.isError).toBe(true);
        expect(reopenCold.text).toContain("unavailable");
        expect(reopenCold.text).not.toContain(coldMarker);
      }

      const freshNormal = await invoke(server2, bigThreadId, "alice", "read", { path: "outputs/shared-big.txt" });
      const freshNormalId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(freshNormal.text)?.[1] ?? "";
      expect(freshNormalId).toBeTruthy();
      const freshPage1 = await invoke(server2, bigThreadId, "bob", "read", { path: `tool-result://${freshNormalId}`, offset: 0 });
      expect(freshPage1.isError).toBe(false);
      expect(freshPage1.text).toContain(normalMarkerP1);
      expect(freshPage1.text).not.toContain(vaultSecret);
      const freshNext = (JSON.parse(freshPage1.text) as { nextOffset?: number }).nextOffset;
      expect(freshNext).toBeGreaterThan(0);
      const freshPage2 = await invoke(server2, bigThreadId, "bob", "read", {
        path: `tool-result://${freshNormalId}`,
        offset: freshNext ?? 0,
      });
      expect(freshPage2.isError).toBe(false);
      expect(freshPage2.text).not.toContain('"error"');
    } finally {
      await server2.close();
    }
  });

  it("scrubs already-read private tool-result:// pages (afterTool multi-page and cold-folded) from full group requests, <=160K/>160K compactions, and cold reopen while preserving normal non-private pages", async () => {
    for (const oversized of [false, true]) {
      const privP1 = `SYNTH_READ_PRIV_P1_${oversized ? "OVER" : "SHORT"}_5201`;
      const privP2 = `SYNTH_READ_PRIV_P2_${oversized ? "OVER" : "SHORT"}_5202`;
      const coldPriv = `SYNTH_READ_COLD_PRIV_${oversized ? "OVER" : "SHORT"}_5203`;
      const normP1 = `SYNTH_READ_NORM_P1_${oversized ? "OVER" : "SHORT"}_6201`;
      const normP2 = `SYNTH_READ_NORM_P2_${oversized ? "OVER" : "SHORT"}_6202`;
      const groupMilestone = `SYNTH_READ_GROUP_MILE_${oversized ? "OVER" : "SHORT"}_7201`;
      const vaultSecret = `vault_read_secret_${oversized ? "over" : "short"}_9912`;
      const dataDir = makeDataDir();
      let clock = 1_731_000_000_000;

      const modelDef = {
        id: `read-scrub-${oversized ? "over" : "short"}-128k`,
        name: "Read Scrub 128K",
        api: `read-scrub-${oversized ? "over" : "short"}-api` as const,
        provider: `read-scrub-${oversized ? "over" : "short"}-prov` as const,
        baseUrl: "http://127.0.0.1",
        reasoning: false,
        input: ["text"] as ("text" | "image")[],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 32_768,
      };

      const baseUsage = (input: number) => ({
        input,
        output: 60,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + 60,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      });

      const makeRuntime = (
        state: {
          phase: "private" | "group";
          highUsage: boolean;
          nextCall?: { name: string; args: Record<string, unknown> } | undefined;
          lastToolText: string;
          lastToolIsError: boolean;
          capturedColdId?: string | undefined;
          capturedChainedId?: string | undefined;
        },
        logs: {
          groupGenerations: Message[][];
          groupCompactions: Message[][];
        },
      ) => {
        let callCounter = 0;
        const emit = (message: AssistantMessage) => {
          const events = createAssistantMessageEventStream();
          queueMicrotask(() => {
            events.push({ type: "start", partial: message });
            events.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
          });
          return events;
        };
        const stream = (_model: typeof modelDef, context: Context) => {
          const serialized = JSON.stringify(context.messages);
          const firstMsg = context.messages[0];
          const isCompaction =
            firstMsg?.role === "system" &&
            typeof firstMsg.content === "string" &&
            firstMsg.content.includes("context summarization assistant");
          if (isCompaction) {
            if (state.phase === "group") logs.groupCompactions.push([...context.messages]);
            const echoedMarkers = [privP1, privP2, coldPriv, groupMilestone].filter((m) => serialized.includes(m));
            const summaryText = `## Compaction Summary\n- Markers: ${echoedMarkers.join(", ") || "none"}`;
            return emit({
              role: "assistant",
              content: [{ type: "text", text: summaryText }],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(400),
              stopReason: "stop",
              timestamp: clock,
            });
          }

          if (state.phase === "group") {
            logs.groupGenerations.push([...context.messages]);
          } else {
            for (const m of context.messages) {
              if (m.role !== "toolResult") continue;
              const t = m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
              const id = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(t)?.[1];
              if (m.toolName === "recall_memory" && id && t.includes(coldPriv.slice(0, 14))) {
                state.capturedColdId = id;
              }
              if (m.toolName === "read" && id && t.includes(privP1.slice(0, 14))) {
                state.capturedChainedId = id;
              }
            }
          }

          const last = context.messages.at(-1);
          if (last?.role === "toolResult") {
            state.lastToolText = last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
            state.lastToolIsError = last.isError;
            return emit({
              role: "assistant",
              content: [{ type: "text", text: "Tool completed." }],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(state.highUsage ? 98_000 : 300),
              stopReason: "stop",
              timestamp: clock,
            });
          }
          if (state.nextCall) {
            const call = state.nextCall;
            state.nextCall = undefined;
            callCounter += 1;
            return emit({
              role: "assistant",
              content: [{ type: "toolCall", id: `tc_scrub_${callCounter}`, name: call.name, arguments: call.args as never }],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(300),
              stopReason: "toolUse",
              timestamp: clock,
            });
          }
          return emit({
            role: "assistant",
            content: [{ type: "text", text: "Acknowledged." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage(state.highUsage ? 98_000 : 300),
            stopReason: "stop",
            timestamp: clock,
          });
        };
        const models = createModels();
        models.setProvider(
          createProvider({
            id: modelDef.provider,
            name: "Read Scrub Prov",
            auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
            models: [modelDef],
            api: { stream, streamSimple: stream },
          }),
        );
        return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
      };

      const invoke = async (
        server: DemosServer,
        state: { nextCall?: { name: string; args: Record<string, unknown> } | undefined; lastToolText: string; lastToolIsError: boolean },
        threadId: string,
        askerId: string,
        name: string,
        args: Record<string, unknown>,
      ) => {
        state.lastToolText = "";
        state.lastToolIsError = false;
        state.nextCall = { name, args };
        await server.threads.send({ ownerId: "alice", askerId, threadId, text: `invoke ${name}` });
        await server.waitForThreadIdle(threadId);
        return { text: state.lastToolText, isError: state.lastToolIsError };
      };

      const state1: {
        phase: "private" | "group";
        highUsage: boolean;
        nextCall?: { name: string; args: Record<string, unknown> } | undefined;
        lastToolText: string;
        lastToolIsError: boolean;
        capturedColdId?: string | undefined;
        capturedChainedId?: string | undefined;
      } = {
        phase: "private",
        highUsage: false,
        lastToolText: "",
        lastToolIsError: false,
      };
      const logs1 = { groupGenerations: [] as Message[][], groupCompactions: [] as Message[][] };
      const rt1 = makeRuntime(state1, logs1);
      const server1 = await DemosServer.open({
        dataDir,
        models: rt1.models,
        defaultModel: rt1.modelRef,
        now: () => clock,
        warmCacheTtlMs: 60_000,
      });

      let bigThreadId = "";
      let coldThreadId = "";
      let bigPrivId = "";
      let normalId = "";

      try {
        server1.engine.vault.putSecret("alice", "demos", "SCRUB_TOK", vaultSecret);
        server1.engine.memory.commitDoc({
          ownerId: "alice",
          scope: "user",
          botId: "demos",
          path: "ARCHIVE.md",
          content: `- ${privP1} ${"a".repeat(5_500)}\n- ${privP2} ${"b".repeat(10_000)}\n`,
          actorId: "alice",
        });
        server1.engine.memory.commitDoc({
          ownerId: "alice",
          scope: "user",
          botId: "demos",
          path: "MEMORY.md",
          content: `- ${coldPriv} ${"c".repeat(2_800)}\n`,
          actorId: "alice",
        });
        const ws = server1.engine.vmPool.botWorkspaceDir("alice", "demos");
        writeFileSync(
          join(ws, "outputs", "shared-big.txt"),
          `${normP1}\nsecret=${vaultSecret}\n${"n".repeat(5_500)}\n${normP2}\n${"m".repeat(10_000)}\n`,
          "utf8",
        );
        writeFileSync(join(ws, "outputs", "tiny.txt"), "tiny\n", "utf8");

        bigThreadId = server1.threads.create({ ownerId: "alice", title: `Already Read ${oversized ? "Over" : "Short"}` }).threadId;
        const recallRes = await invoke(server1, state1, bigThreadId, "alice", "recall_memory", { past: true });
        bigPrivId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(recallRes.text)?.[1] ?? "";
        expect(bigPrivId).toBeTruthy();

        const p1 = await invoke(server1, state1, bigThreadId, "alice", "read", { path: `tool-result://${bigPrivId}`, offset: 0 });
        expect(p1.isError).toBe(false);
        expect(p1.text).toContain(privP1);
        const p1Next = (JSON.parse(p1.text) as { nextOffset?: number }).nextOffset ?? 0;
        expect(p1Next).toBeGreaterThan(0);

        const p2 = await invoke(server1, state1, bigThreadId, "alice", "read", { path: `tool-result://${bigPrivId}`, offset: p1Next });
        expect(p2.isError).toBe(false);
        expect(p2.text).toContain(privP2);

        const normRes = await invoke(server1, state1, bigThreadId, "alice", "read", { path: "outputs/shared-big.txt" });
        normalId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(normRes.text)?.[1] ?? "";
        expect(normalId).toBeTruthy();

        const privNormPage1 = await invoke(server1, state1, bigThreadId, "alice", "read", { path: `tool-result://${normalId}`, offset: 0 });
        expect(privNormPage1.isError).toBe(false);
        expect(privNormPage1.text).toContain(normP1);
        expect(privNormPage1.text).not.toContain(vaultSecret);

        for (let i = 0; i < 4; i++) {
          await invoke(server1, state1, bigThreadId, "alice", "read", { path: "outputs/tiny.txt" });
        }
        clock += 120_000;
        await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: bigThreadId, text: "Trigger private cold fold." });
        await server1.waitForThreadIdle(bigThreadId);

        coldThreadId = server1.threads.create({ ownerId: "alice", title: `Already Read Cold ${oversized ? "Over" : "Short"}` }).threadId;
        const coldRecall = await invoke(server1, state1, coldThreadId, "alice", "recall_memory", {});
        expect(coldRecall.text).not.toContain("tool-result://");
        for (let i = 0; i < 4; i++) {
          await invoke(server1, state1, coldThreadId, "alice", "read", { path: "outputs/tiny.txt" });
        }
        clock += 120_000;
        await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: coldThreadId, text: "Fold cold memory." });
        await server1.waitForThreadIdle(coldThreadId);
        expect(state1.capturedColdId).toBeTruthy();

        const coldPage1 = await invoke(server1, state1, coldThreadId, "alice", "read", {
          path: `tool-result://${state1.capturedColdId}`,
          offset: 0,
        });
        expect(coldPage1.isError).toBe(false);
        expect(coldPage1.text).toContain(coldPriv);

        await server1.waitForThreadIdle(bigThreadId);
        await server1.waitForThreadIdle(coldThreadId);
        server1.threads.members({ threadId: bigThreadId, add: [{ memberKind: "user", ownerId: "bob" }] });
        server1.threads.members({ threadId: coldThreadId, add: [{ memberKind: "user", ownerId: "bob" }] });
        state1.phase = "group";

        const beforeBobBig = logs1.groupGenerations.length;
        await server1.threads.send({
          ownerId: "alice",
          askerId: "bob",
          threadId: bigThreadId,
          text: `Bob group milestone ${groupMilestone}`,
        });
        await server1.waitForThreadIdle(bigThreadId);
        const bobBigFull = JSON.stringify(logs1.groupGenerations.slice(beforeBobBig));
        expect(bobBigFull).not.toContain(privP1);
        expect(bobBigFull).not.toContain(privP2);
        expect(bobBigFull).not.toContain(bigPrivId);
        expect(bobBigFull).toContain(normP1);
        expect(bobBigFull).not.toContain(vaultSecret);

        const beforeAliceBig = logs1.groupGenerations.length;
        await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: bigThreadId, text: "Alice group turn after read." });
        await server1.waitForThreadIdle(bigThreadId);
        const aliceBigFull = JSON.stringify(logs1.groupGenerations.slice(beforeAliceBig));
        expect(aliceBigFull).not.toContain(privP1);
        expect(aliceBigFull).not.toContain(privP2);
        expect(aliceBigFull).not.toContain(bigPrivId);

        if (state1.capturedChainedId) {
          const chainedRead = await invoke(server1, state1, bigThreadId, "bob", "read", {
            path: `tool-result://${state1.capturedChainedId}`,
            offset: 0,
          });
          expect(chainedRead.isError).toBe(true);
          expect(chainedRead.text).toContain("unavailable");
          expect(chainedRead.text).not.toContain(privP1);
        }

        const bobNormP1 = await invoke(server1, state1, bigThreadId, "bob", "read", { path: `tool-result://${normalId}`, offset: 0 });
        expect(bobNormP1.isError).toBe(false);
        expect(Buffer.byteLength(bobNormP1.text, "utf8")).toBeLessThanOrEqual(4_096);
        expect(bobNormP1.text).toContain(normP1);
        expect(bobNormP1.text).not.toContain(vaultSecret);
        const bobNormNext = (JSON.parse(bobNormP1.text) as { nextOffset?: number }).nextOffset ?? 0;
        expect(bobNormNext).toBeGreaterThan(0);
        const bobNormP2 = await invoke(server1, state1, bigThreadId, "bob", "read", {
          path: `tool-result://${normalId}`,
          offset: bobNormNext,
        });
        expect(bobNormP2.isError).toBe(false);
        expect(Buffer.byteLength(bobNormP2.text, "utf8")).toBeLessThanOrEqual(4_096);

        const fillerTurns = oversized ? 3 : 1;
        const fillerLen = oversized ? 70_000 : 24_000;
        for (let i = 0; i < fillerTurns; i++) {
          await server1.threads.send({
            ownerId: "alice",
            askerId: i % 2 === 0 ? "bob" : "alice",
            threadId: bigThreadId,
            text: `Group filler ${i} ${"f".repeat(fillerLen)}`,
          });
          await server1.waitForThreadIdle(bigThreadId);
        }
        state1.highUsage = true;
        await server1.threads.send({
          ownerId: "alice",
          askerId: "bob",
          threadId: bigThreadId,
          text: `Group tail ${"t".repeat(88_000)}`,
        });
        await server1.waitForThreadIdle(bigThreadId);

        state1.highUsage = false;
        const beforeCompactGen = logs1.groupGenerations.length;
        await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: bigThreadId, text: "Trigger group compaction." });
        await server1.waitForThreadIdle(bigThreadId);

        expect(logs1.groupCompactions.length).toBeGreaterThanOrEqual(1);
        const allCompactions = JSON.stringify(logs1.groupCompactions);
        expect(allCompactions).not.toContain(privP1);
        expect(allCompactions).not.toContain(privP2);
        expect(allCompactions).not.toContain(bigPrivId);
        if (oversized) {
          expect(allCompactions).toContain("omitted to fit compaction source cap");
        }
        const postCompactBob = logs1.groupGenerations.slice(beforeCompactGen);
        expect(JSON.stringify(postCompactBob)).toContain(groupMilestone);
        expect(JSON.stringify(postCompactBob)).not.toContain(privP1);
        expect(JSON.stringify(postCompactBob)).not.toContain(privP2);

        for (const who of ["bob", "alice"] as const) {
          const beforeCold = logs1.groupGenerations.length;
          await server1.threads.send({ ownerId: "alice", askerId: who, threadId: coldThreadId, text: `Cold group turn from ${who}` });
          await server1.waitForThreadIdle(coldThreadId);
          const coldFull = JSON.stringify(logs1.groupGenerations.slice(beforeCold));
          expect(coldFull).not.toContain(coldPriv);
          expect(coldFull).not.toContain(state1.capturedColdId ?? "NEVER");
        }

        const allWarmGroup = JSON.stringify(logs1.groupGenerations);
        expect(allWarmGroup).not.toContain(privP1);
        expect(allWarmGroup).not.toContain(privP2);
        expect(allWarmGroup).not.toContain(coldPriv);
      } finally {
        await server1.close();
      }

      const state2 = {
        phase: "group" as "private" | "group",
        highUsage: false,
        lastToolText: "",
        lastToolIsError: false,
      };
      const logs2 = { groupGenerations: [] as Message[][], groupCompactions: [] as Message[][] };
      const rt2 = makeRuntime(state2, logs2);
      const server2 = await DemosServer.open({
        dataDir,
        models: rt2.models,
        defaultModel: rt2.modelRef,
        now: () => clock,
        warmCacheTtlMs: 60_000,
      });
      try {
        clock += 120_000;
        for (const who of ["bob", "alice"] as const) {
          await server2.threads.send({ ownerId: "alice", askerId: who, threadId: bigThreadId, text: `Cold reopen ${who}` });
          await server2.waitForThreadIdle(bigThreadId);
          await server2.threads.send({ ownerId: "alice", askerId: who, threadId: coldThreadId, text: `Cold reopen fold ${who}` });
          await server2.waitForThreadIdle(coldThreadId);
        }
        const reopenAll = JSON.stringify(logs2.groupGenerations);
        expect(reopenAll).not.toContain(privP1);
        expect(reopenAll).not.toContain(privP2);
        expect(reopenAll).not.toContain(coldPriv);
        expect(reopenAll).not.toContain(bigPrivId);
        expect(reopenAll).toContain(groupMilestone);
      } finally {
        await server2.close();
      }
    }
  });

  it("keeps unread old private recovery references isolated across full group requests, compaction, and cold reopen separately from normal non-private pagination", async () => {
    const unreadP1 = "SYNTH_UNREAD_ONLY_P1_4101";
    const unreadP2 = "SYNTH_UNREAD_ONLY_P2_4102";
    const normP1 = "SYNTH_UNREAD_NORM_P1_4103";
    const normP2 = "SYNTH_UNREAD_NORM_P2_4104";
    const vaultSecret = "vault_unread_only_secret_4105";
    const dataDir = makeDataDir();
    let clock = 1_732_000_000_000;

    const modelDef = {
      id: "unread-only-128k",
      name: "Unread Only 128K",
      api: "unread-only-api" as const,
      provider: "unread-only-prov" as const,
      baseUrl: "http://127.0.0.1",
      reasoning: false,
      input: ["text"] as ("text" | "image")[],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 32_768,
    };

    const makeRuntime = (
      state: {
        phase: "private" | "group";
        nextCall?: { name: string; args: Record<string, unknown> } | undefined;
        lastToolText: string;
        lastToolIsError: boolean;
      },
      groupGenerations: Message[][],
    ) => {
      let callCounter = 0;
      const emit = (message: AssistantMessage) => {
        const events = createAssistantMessageEventStream();
        queueMicrotask(() => {
          events.push({ type: "start", partial: message });
          events.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
        });
        return events;
      };
      const stream = (_model: typeof modelDef, context: Context) => {
        if (state.phase === "group") {
          groupGenerations.push([...context.messages]);
        }
        const last = context.messages.at(-1);
        if (last?.role === "toolResult") {
          state.lastToolText = last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
          state.lastToolIsError = last.isError;
          return emit({
            role: "assistant",
            content: [{ type: "text", text: "Done." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: {
              input: 200,
              output: 40,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 240,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: clock,
          });
        }
        if (state.nextCall) {
          const call = state.nextCall;
          state.nextCall = undefined;
          callCounter += 1;
          return emit({
            role: "assistant",
            content: [{ type: "toolCall", id: `tc_unread_${callCounter}`, name: call.name, arguments: call.args as never }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: {
              input: 200,
              output: 40,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 240,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "toolUse",
            timestamp: clock,
          });
        }
        return emit({
          role: "assistant",
          content: [{ type: "text", text: "Ack." }],
          api: modelDef.api,
          provider: modelDef.provider,
          model: modelDef.id,
          usage: {
            input: 200,
            output: 40,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 240,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: clock,
        });
      };
      const models = createModels();
      models.setProvider(
        createProvider({
          id: modelDef.provider,
          name: "Unread Only Prov",
          auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
          models: [modelDef],
          api: { stream, streamSimple: stream },
        }),
      );
      return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
    };

    const state1 = { phase: "private" as "private" | "group", lastToolText: "", lastToolIsError: false };
    const groupGens1: Message[][] = [];
    const rt1 = makeRuntime(state1, groupGens1);
    const server1 = await DemosServer.open({
      dataDir,
      models: rt1.models,
      defaultModel: rt1.modelRef,
      now: () => clock,
      warmCacheTtlMs: 60_000,
    });

    const invoke = async (
      server: DemosServer,
      state: { nextCall?: { name: string; args: Record<string, unknown> } | undefined; lastToolText: string; lastToolIsError: boolean },
      threadId: string,
      askerId: string,
      name: string,
      args: Record<string, unknown>,
    ) => {
      state.lastToolText = "";
      state.lastToolIsError = false;
      state.nextCall = { name, args };
      await server.threads.send({ ownerId: "alice", askerId, threadId, text: `call ${name}` });
      await server.waitForThreadIdle(threadId);
      return { text: state.lastToolText, isError: state.lastToolIsError };
    };

    let threadId = "";
    let unreadPrivId = "";
    let normalId = "";
    try {
      server1.engine.vault.putSecret("alice", "demos", "UNREAD_TOK", vaultSecret);
      server1.engine.memory.commitDoc({
        ownerId: "alice",
        scope: "user",
        botId: "demos",
        path: "ARCHIVE.md",
        content: `- ${unreadP1} ${"u".repeat(5_500)}\n- ${unreadP2} ${"v".repeat(10_000)}\n`,
        actorId: "alice",
      });
      const ws = server1.engine.vmPool.botWorkspaceDir("alice", "demos");
      writeFileSync(
        join(ws, "outputs", "unread-shared.txt"),
        `${normP1}\nsecret=${vaultSecret}\n${"x".repeat(5_500)}\n${normP2}\n${"y".repeat(10_000)}\n`,
        "utf8",
      );

      threadId = server1.threads.create({ ownerId: "alice", title: "Unread Ref Only" }).threadId;
      const recallRes = await invoke(server1, state1, threadId, "alice", "recall_memory", { past: true });
      unreadPrivId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(recallRes.text)?.[1] ?? "";
      expect(unreadPrivId).toBeTruthy();

      const normRes = await invoke(server1, state1, threadId, "alice", "read", { path: "outputs/unread-shared.txt" });
      normalId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(normRes.text)?.[1] ?? "";
      expect(normalId).toBeTruthy();

      await server1.waitForThreadIdle(threadId);
      server1.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
      state1.phase = "group";

      for (const who of ["bob", "alice"] as const) {
        const r0 = await invoke(server1, state1, threadId, who, "read", { path: `tool-result://${unreadPrivId}`, offset: 0 });
        expect(r0.isError).toBe(true);
        expect(r0.text).toContain("unavailable");
        const rPaged = await invoke(server1, state1, threadId, who, "read", { path: `tool-result://${unreadPrivId}`, offset: 4_000 });
        expect(rPaged.isError).toBe(true);
        expect(rPaged.text).toContain("unavailable");
      }

      const normPage1 = await invoke(server1, state1, threadId, "bob", "read", { path: `tool-result://${normalId}`, offset: 0 });
      expect(normPage1.isError).toBe(false);
      expect(normPage1.text).toContain(normP1);
      expect(normPage1.text).not.toContain(vaultSecret);
      const nextOffset = (JSON.parse(normPage1.text) as { nextOffset?: number }).nextOffset ?? 0;
      expect(nextOffset).toBeGreaterThan(0);
      const normPage2 = await invoke(server1, state1, threadId, "bob", "read", { path: `tool-result://${normalId}`, offset: nextOffset });
      expect(normPage2.isError).toBe(false);
      expect(Buffer.byteLength(normPage2.text, "utf8")).toBeLessThanOrEqual(4_096);

      const serializedGroup = JSON.stringify(groupGens1);
      expect(serializedGroup).not.toContain(unreadP1);
      expect(serializedGroup).not.toContain(unreadP2);
      expect(serializedGroup).not.toContain(unreadPrivId);
      expect(serializedGroup).not.toContain(vaultSecret);
    } finally {
      await server1.close();
    }

    const state2 = { phase: "group" as "private" | "group", lastToolText: "", lastToolIsError: false };
    const groupGens2: Message[][] = [];
    const rt2 = makeRuntime(state2, groupGens2);
    const server2 = await DemosServer.open({
      dataDir,
      models: rt2.models,
      defaultModel: rt2.modelRef,
      now: () => clock,
      warmCacheTtlMs: 60_000,
    });
    try {
      clock += 120_000;
      for (const who of ["bob", "alice"] as const) {
        const r0 = await invoke(server2, state2, threadId, who, "read", { path: `tool-result://${unreadPrivId}`, offset: 0 });
        expect(r0.isError).toBe(true);
        expect(r0.text).toContain("unavailable");
      }
      const serializedReopen = JSON.stringify(groupGens2);
      expect(serializedReopen).not.toContain(unreadP1);
      expect(serializedReopen).not.toContain(unreadP2);
      expect(serializedReopen).not.toContain(unreadPrivId);
    } finally {
      await server2.close();
    }
  });

  it("rejects legacy v1 erroneously-whitelisted compaction summaries after cold start and replaces them with clean v2 group summaries", async () => {
    const legacyTaintedMarker = "SYNTH_LEGACY_V1_TAINTED_SUMMARY_9911";
    const cleanGroupMilestone = "SYNTH_CLEAN_V2_GROUP_MILESTONE_9922";
    const dataDir = makeDataDir();

    const modelDef = {
      id: "legacy-v1-128k",
      name: "Legacy V1 128K",
      api: "legacy-v1-api" as const,
      provider: "legacy-v1-prov" as const,
      baseUrl: "http://127.0.0.1",
      reasoning: false,
      input: ["text"] as ("text" | "image")[],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 32_768,
    };

    const baseUsage = (input: number) => ({
      input,
      output: 60,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: input + 60,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    });

    const makeRuntime = (
      state: { highUsage: boolean; forceTaintedSummary?: string },
      logs: { generations: Message[][]; compactions: Message[][] },
    ) => {
      const emit = (message: AssistantMessage) => {
        const events = createAssistantMessageEventStream();
        queueMicrotask(() => {
          events.push({ type: "start", partial: message });
          events.push({ type: "done", reason: "stop", message });
        });
        return events;
      };
      const stream = (_model: typeof modelDef, context: Context) => {
        const serialized = JSON.stringify(context.messages);
        const firstMsg = context.messages[0];
        const isCompaction =
          firstMsg?.role === "system" &&
          typeof firstMsg.content === "string" &&
          firstMsg.content.includes("context summarization assistant");
        if (isCompaction) {
          logs.compactions.push([...context.messages]);
          const echoed = [legacyTaintedMarker, cleanGroupMilestone].filter((m) => serialized.includes(m));
          const summaryText = state.forceTaintedSummary ?? `## Clean V2 Summary\n- Items: ${echoed.join(", ") || "none"}`;
          return emit({
            role: "assistant",
            content: [{ type: "text", text: summaryText }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage(400),
            stopReason: "stop",
            timestamp: Date.now(),
          });
        }
        logs.generations.push([...context.messages]);
        return emit({
          role: "assistant",
          content: [{ type: "text", text: "Acknowledged." }],
          api: modelDef.api,
          provider: modelDef.provider,
          model: modelDef.id,
          usage: baseUsage(state.highUsage ? 98_000 : 400),
          stopReason: "stop",
          timestamp: Date.now(),
        });
      };
      const models = createModels();
      models.setProvider(
        createProvider({
          id: modelDef.provider,
          name: "Legacy V1 Prov",
          auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
          models: [modelDef],
          api: { stream, streamSimple: stream },
        }),
      );
      return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
    };

    const legacySummaryText = `## Legacy Summary\n- Leaked private page: ${legacyTaintedMarker}`;
    let threadId = "";
    let convId = 0;

    const state1 = { highUsage: false, forceTaintedSummary: legacySummaryText };
    const logs1 = { generations: [] as Message[][], compactions: [] as Message[][] };
    const rt1 = makeRuntime(state1, logs1);
    const server1 = await DemosServer.open({
      dataDir,
      models: rt1.models,
      defaultModel: rt1.modelRef,
      warmCacheTtlMs: 60_000,
    });
    try {
      threadId = server1.threads.create({ ownerId: "alice", title: "Legacy V1 Whitelist" }).threadId;
      await server1.threads.send({ ownerId: "alice", threadId, text: `Private seed ${"p".repeat(28_000)}` });
      await server1.waitForThreadIdle(threadId);
      state1.highUsage = true;
      await server1.threads.send({ ownerId: "alice", threadId, text: `Private tail ${"q".repeat(88_000)}` });
      await server1.waitForThreadIdle(threadId);
      state1.highUsage = false;
      await server1.threads.send({ ownerId: "alice", threadId, text: "Trigger legacy private compaction." });
      await server1.waitForThreadIdle(threadId);
      expect(logs1.compactions.length).toBeGreaterThanOrEqual(1);

      server1.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
      const ctxRow = dbFor(server1.engine)
        .prepare("SELECT conversation_id FROM demos_contexts WHERE thread_id = ? LIMIT 1")
        .get(threadId) as { conversation_id: number } | undefined;
      expect(ctxRow?.conversation_id).toBeGreaterThan(0);
      convId = ctxRow?.conversation_id ?? 0;

      const legacyV1Hex = createHash("sha256").update(legacySummaryText).digest("hex");
      dbFor(server1.engine)
        .prepare("INSERT OR REPLACE INTO demos_memory_safe_compactions (conversation_id, summary_sha256, created_at) VALUES (?, ?, ?)")
        .run(convId, legacyV1Hex, Date.now());
      const beforeCloseLegacyCount = (
        dbFor(server1.engine)
          .prepare("SELECT COUNT(*) AS n FROM demos_memory_safe_compactions WHERE conversation_id = ? AND summary_sha256 = ?")
          .get(convId, legacyV1Hex) as { n: number }
      ).n;
      expect(beforeCloseLegacyCount).toBe(1);
    } finally {
      await server1.close();
    }

    const state2 = { highUsage: false };
    const logs2 = { generations: [] as Message[][], compactions: [] as Message[][] };
    const rt2 = makeRuntime(state2, logs2);
    const server2 = await DemosServer.open({
      dataDir,
      models: rt2.models,
      defaultModel: rt2.modelRef,
      warmCacheTtlMs: 60_000,
    });
    try {
      const remainingLegacyCount = (
        dbFor(server2.engine)
          .prepare("SELECT COUNT(*) AS n FROM demos_memory_safe_compactions WHERE summary_sha256 NOT LIKE 'v2:%'")
          .get() as {
          n: number;
        }
      ).n;
      expect(remainingLegacyCount).toBe(0);

      await server2.threads.send({ ownerId: "alice", askerId: "bob", threadId, text: `Bob post-cold turn ${cleanGroupMilestone}` });
      await server2.waitForThreadIdle(threadId);
      state2.highUsage = true;
      await server2.threads.send({ ownerId: "alice", askerId: "alice", threadId, text: `Alice post-cold tail ${"m".repeat(88_000)}` });
      await server2.waitForThreadIdle(threadId);
      state2.highUsage = false;
      const beforeSecondary = logs2.generations.length;
      await server2.threads.send({ ownerId: "alice", askerId: "bob", threadId, text: "Trigger clean v2 secondary compaction." });
      await server2.waitForThreadIdle(threadId);

      expect(logs2.compactions.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(logs2.compactions)).not.toContain(legacyTaintedMarker);
      expect(JSON.stringify(logs2.generations)).not.toContain(legacyTaintedMarker);
      expect(JSON.stringify(logs2.generations[0] ?? [])).toContain("Private conversation summary omitted in group thread.");
      expect(JSON.stringify(logs2.generations.slice(beforeSecondary))).toContain(cleanGroupMilestone);
    } finally {
      await server2.close();
    }

    const state3 = { highUsage: false };
    const logs3 = { generations: [] as Message[][], compactions: [] as Message[][] };
    const rt3 = makeRuntime(state3, logs3);
    const server3 = await DemosServer.open({
      dataDir,
      models: rt3.models,
      defaultModel: rt3.modelRef,
      warmCacheTtlMs: 60_000,
    });
    try {
      await server3.threads.send({ ownerId: "alice", askerId: "bob", threadId, text: "Verify v2 summary survives second cold reopen." });
      await server3.waitForThreadIdle(threadId);
      const serialized3 = JSON.stringify(logs3.generations);
      expect(serialized3).not.toContain(legacyTaintedMarker);
      expect(serialized3).toContain(cleanGroupMilestone);
    } finally {
      await server3.close();
    }
  });

  it("blocks nested codemode tools.read on chained private recovery IDs and isolates private codemode memory/read/store calls across group requests, <=160K/>160K compactions, inspectThreadRun, steps.summary, and cold start", async () => {
    for (const oversized of [false, true]) {
      const chainedPriv = `SYNTH_CM_CHAINED_PRIV_${oversized ? "OVER" : "SHORT"}_9101`;
      const cmRemSecret = `SYNTH_CM_REM_ARG_${oversized ? "OVER" : "SHORT"}_9201`;
      const cmRecallSecret = `SYNTH_CM_RECALL_VAL_${oversized ? "OVER" : "SHORT"}_9202`;
      const cmBenignTag = `SYNTH_CM_BENIGN_KEEP_${oversized ? "OVER" : "SHORT"}_9301`;
      const normP1 = `SYNTH_CM_NORM_P1_${oversized ? "OVER" : "SHORT"}_9401`;
      const normP2 = `SYNTH_CM_NORM_P2_${oversized ? "OVER" : "SHORT"}_9402`;
      const vaultSecret = `vault_cm_secret_${oversized ? "over" : "short"}_9501`;
      const groupMilestone = `SYNTH_CM_GROUP_MILE_${oversized ? "OVER" : "SHORT"}_9601`;
      const legacyV2Marker = `SYNTH_CM_LEGACY_V2_${oversized ? "OVER" : "SHORT"}_9701`;
      const dataDir = makeDataDir();
      let clock = 1_736_000_000_000;

      const modelDef = {
        id: `cm-f5-${oversized ? "over" : "short"}-128k`,
        name: "Codemode F5 128K",
        api: `cm-f5-${oversized ? "over" : "short"}-api` as const,
        provider: `cm-f5-${oversized ? "over" : "short"}-prov` as const,
        baseUrl: "http://127.0.0.1",
        reasoning: false,
        input: ["text"] as ("text" | "image")[],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 32_768,
      };

      const baseUsage = (input: number) => ({
        input,
        output: 60,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + 60,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      });

      const makeRuntime = (
        state: {
          phase: "private" | "group";
          highUsage: boolean;
          nextCall?: { name: string; args: Record<string, unknown> } | undefined;
          lastToolText: string;
          lastToolIsError: boolean;
          capturedChainedId?: string | undefined;
        },
        logs: { groupGenerations: Message[][]; groupCompactions: Message[][] },
      ) => {
        let seq = 0;
        const emit = (message: AssistantMessage) => {
          const events = createAssistantMessageEventStream();
          queueMicrotask(() => {
            events.push({ type: "start", partial: message });
            events.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
          });
          return events;
        };
        const stream = (_model: typeof modelDef, context: Context) => {
          const serialized = JSON.stringify(context.messages);
          const firstMsg = context.messages[0];
          const isCompaction =
            firstMsg?.role === "system" &&
            typeof firstMsg.content === "string" &&
            firstMsg.content.includes("context summarization assistant");
          if (isCompaction) {
            if (state.phase === "group") logs.groupCompactions.push(structuredClone(context.messages));
            const seen = [chainedPriv, cmRemSecret, cmRecallSecret, legacyV2Marker, groupMilestone].filter((m) => serialized.includes(m));
            return emit({
              role: "assistant",
              content: [{ type: "text", text: `## Group Summary\n- Seen: ${seen.join(", ") || "none"}` }],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(400),
              stopReason: "stop",
              timestamp: clock,
            });
          }

          if (state.phase === "group") {
            logs.groupGenerations.push(structuredClone(context.messages));
          } else {
            for (const m of context.messages) {
              if (m.role === "toolResult" && m.toolName === "read") {
                const t = m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
                const id = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(t)?.[1];
                if (id && t.includes(chainedPriv.slice(0, 14))) {
                  state.capturedChainedId = id;
                }
              }
            }
          }

          const last = context.messages.at(-1);
          if (last?.role === "toolResult" && !state.nextCall) {
            state.lastToolText = last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
            state.lastToolIsError = Boolean(last.isError);
            return emit({
              role: "assistant",
              content: [{ type: "text", text: "Done." }],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(state.highUsage ? 98_000 : 300),
              stopReason: "stop",
              timestamp: clock,
            });
          }
          if (state.nextCall) {
            const call = state.nextCall;
            state.nextCall = undefined;
            seq += 1;
            return emit({
              role: "assistant",
              content: [{ type: "toolCall", id: `tc_cmf5_${seq}`, name: call.name, arguments: call.args as never }],
              api: modelDef.api,
              provider: modelDef.provider,
              model: modelDef.id,
              usage: baseUsage(300),
              stopReason: "toolUse",
              timestamp: clock,
            });
          }
          return emit({
            role: "assistant",
            content: [{ type: "text", text: "Ack." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage(state.highUsage ? 98_000 : 300),
            stopReason: "stop",
            timestamp: clock,
          });
        };
        const models = createModels();
        models.setProvider(
          createProvider({
            id: modelDef.provider,
            name: "Codemode F5 Prov",
            auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
            models: [modelDef],
            api: { stream, streamSimple: stream },
          }),
        );
        return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
      };

      const invoke = async (
        server: DemosServer,
        state: { nextCall?: { name: string; args: Record<string, unknown> } | undefined; lastToolText: string; lastToolIsError: boolean },
        threadId: string,
        askerId: string,
        name: string,
        args: Record<string, unknown>,
      ) => {
        state.lastToolText = "";
        state.lastToolIsError = false;
        state.nextCall = { name, args };
        await server.threads.send({ ownerId: "alice", askerId, threadId, text: `run ${name}` });
        await server.waitForThreadIdle(threadId);
        return { text: state.lastToolText, isError: state.lastToolIsError };
      };

      const state1: {
        phase: "private" | "group";
        highUsage: boolean;
        nextCall?: { name: string; args: Record<string, unknown> } | undefined;
        lastToolText: string;
        lastToolIsError: boolean;
        capturedChainedId?: string | undefined;
      } = {
        phase: "private",
        highUsage: false,
        lastToolText: "",
        lastToolIsError: false,
      };
      const logs1 = { groupGenerations: [] as Message[][], groupCompactions: [] as Message[][] };
      const rt1 = makeRuntime(state1, logs1);
      const server1 = await DemosServer.open({
        dataDir,
        models: rt1.models,
        defaultModel: rt1.modelRef,
        now: () => clock,
        warmCacheTtlMs: 60_000,
      });

      let t1 = "";
      let t2 = "";
      let bigId = "";
      let normalId = "";
      let capturedChainedId = "";
      let t2ConvId = 0;

      try {
        server1.engine.vault.putSecret("alice", "demos", "CM_SEC", vaultSecret);
        server1.engine.memory.commitDoc({
          ownerId: "alice",
          scope: "user",
          botId: "demos",
          path: "ARCHIVE.md",
          content: `- ${chainedPriv} ${"a".repeat(14_000)}\n`,
          actorId: "alice",
        });
        server1.engine.memory.commitDoc({
          ownerId: "alice",
          scope: "bot",
          botId: "demos",
          path: "MEMORY.md",
          content: `- ${cmRecallSecret} private bot preference\n`,
          actorId: "alice",
        });
        const ws = server1.engine.vmPool.botWorkspaceDir("alice", "demos");
        writeFileSync(
          join(ws, "outputs", "cm-shared.txt"),
          `${normP1}\nsecret=${vaultSecret}\n${"n".repeat(5_500)}\n${normP2}\n${"m".repeat(10_000)}\n`,
          "utf8",
        );
        writeFileSync(join(ws, "outputs", "tiny.txt"), "tiny\n", "utf8");

        t1 = server1.threads.create({ ownerId: "alice", title: `B1 Chained CM ${oversized ? "Over" : "Short"}` }).threadId;
        const rec1 = await invoke(server1, state1, t1, "alice", "recall_memory", { past: true });
        bigId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(rec1.text)?.[1] ?? "";
        expect(bigId).toBeTruthy();

        const normRead = await invoke(server1, state1, t1, "alice", "read", { path: "outputs/cm-shared.txt" });
        normalId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(normRead.text)?.[1] ?? "";
        expect(normalId).toBeTruthy();

        const p1 = await invoke(server1, state1, t1, "alice", "read", { path: `tool-result://${bigId}`, offset: 0 });
        expect(p1.text).toContain(chainedPriv);

        for (let i = 0; i < 4; i++) {
          await invoke(server1, state1, t1, "alice", "read", { path: "outputs/tiny.txt" });
        }
        clock += 120_000;
        await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: t1, text: "Trigger fold while private." });
        await server1.waitForThreadIdle(t1);
        capturedChainedId = state1.capturedChainedId ?? "";
        expect(capturedChainedId).toBeTruthy();

        t2 = server1.threads.create({ ownerId: "alice", title: `B2 Codemode ${oversized ? "Over" : "Short"}` }).threadId;
        const rec2 = await invoke(server1, state1, t2, "alice", "recall_memory", { past: true });
        const t2BigId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(rec2.text)?.[1] ?? "";
        expect(t2BigId).toBeTruthy();

        const cmRem = await invoke(server1, state1, t2, "alice", "codemode", {
          code: `return await tools.remember({ operations: [{ action: "add", scope: "user", text: "${cmRemSecret}" }] });`,
        });
        expect(cmRem.isError).toBe(false);

        const cmObf = await invoke(server1, state1, t2, "alice", "codemode", {
          code: `const fn = tools["recall_" + "memory"]; const r = await fn({}); store("priv_cache", r); return r;`,
        });
        expect(cmObf.text).toContain(cmRecallSecret);

        const cmReadPriv = await invoke(server1, state1, t2, "alice", "codemode", {
          code: `return await tools.read({ path: "tool-result://${t2BigId}", offset: 0 });`,
        });
        expect(cmReadPriv.text).toContain(chainedPriv);

        const cmBenign = await invoke(server1, state1, t2, "alice", "codemode", {
          code: `return { ok: true, tag: "${cmBenignTag}" };`,
        });
        expect(cmBenign.text).toContain(cmBenignTag);

        server1.threads.members({ threadId: t1, add: [{ memberKind: "user", ownerId: "bob" }] });
        server1.threads.members({ threadId: t2, add: [{ memberKind: "user", ownerId: "bob" }] });
        state1.phase = "group";

        for (const who of ["bob", "alice"] as const) {
          const cmChained = await invoke(server1, state1, t1, who, "codemode", {
            code: `return await tools.read({ path: "tool-result://${capturedChainedId}", offset: 0 });`,
          });
          expect(cmChained.text).not.toContain(chainedPriv);
          expect(cmChained.text).toMatch(/unavailable|Private memory is disabled/);
        }
        const t1Ctx = server1.engine.collab.getContext(t1, "alice", "demos");
        const t1Conv = t1Ctx ? await server1.engine.harness.conversation(t1Ctx.conversationId as never, BACKGROUND_CONTEXT) : undefined;
        const t1Entries = t1Conv ? (await t1Conv.entries({}, 100, undefined, BACKGROUND_CONTEXT)).items : [];
        const t1CmResults = t1Entries
          .filter((entry) => ToolResultEntry.is(entry) && entry.model?.[0]?.role === "toolResult" && entry.model[0].toolName === "codemode")
          .slice(-2);
        expect(t1CmResults.length).toBe(2);
        for (const entry of t1CmResults) {
          const serializedEntry = JSON.stringify(entry);
          expect(serializedEntry).not.toContain(chainedPriv);
          expect(serializedEntry).toContain("unavailable");
        }

        const bobCmNorm1 = await invoke(server1, state1, t1, "bob", "codemode", {
          code: `return await tools.read({ path: "tool-result://${normalId}", offset: 0 });`,
        });
        expect(bobCmNorm1.isError).toBe(false);
        expect(bobCmNorm1.text).toContain(normP1);
        expect(bobCmNorm1.text).not.toContain(vaultSecret);
        const cmNormNextMatch = /\\?"nextOffset\\?"\s*:\s*(\d+)/.exec(bobCmNorm1.text);
        const cmNormNext = Number(cmNormNextMatch?.[1] ?? 0);
        expect(cmNormNext).toBeGreaterThan(0);
        const bobCmNorm2 = await invoke(server1, state1, t1, "bob", "codemode", {
          code: `return await tools.read({ path: "tool-result://${normalId}", offset: ${cmNormNext} });`,
        });
        expect(bobCmNorm2.isError).toBe(false);
        expect(bobCmNorm2.text).not.toContain(vaultSecret);

        const bobLoadTainted = await invoke(server1, state1, t2, "bob", "codemode", {
          code: `return load("priv_cache");`,
        });
        expect(bobLoadTainted.text).not.toContain(cmRecallSecret);
        expect(bobLoadTainted.text).not.toContain(cmRemSecret);

        const beforeT2Group = logs1.groupGenerations.length;
        await server1.threads.send({ ownerId: "alice", askerId: "bob", threadId: t2, text: `Bob group milestone ${groupMilestone}` });
        await server1.waitForThreadIdle(t2);
        await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: t2, text: "Alice group check on t2." });
        await server1.waitForThreadIdle(t2);

        const t2Reqs = JSON.stringify(logs1.groupGenerations.slice(beforeT2Group));
        for (const secret of [chainedPriv, cmRemSecret, cmRecallSecret, t2BigId]) {
          expect(t2Reqs).not.toContain(secret);
        }
        expect(t2Reqs).toContain(cmBenignTag);

        const fillerTurns = oversized ? 3 : 1;
        const fillerLen = oversized ? 70_000 : 24_000;
        for (let i = 0; i < fillerTurns; i++) {
          await server1.threads.send({
            ownerId: "alice",
            askerId: i % 2 === 0 ? "bob" : "alice",
            threadId: t2,
            text: `CM filler ${i} ${"k".repeat(fillerLen)}`,
          });
          await server1.waitForThreadIdle(t2);
        }
        state1.highUsage = true;
        await server1.threads.send({
          ownerId: "alice",
          askerId: "bob",
          threadId: t2,
          text: `CM tail ${"z".repeat(88_000)}`,
        });
        await server1.waitForThreadIdle(t2);
        state1.highUsage = false;
        const beforeCompactGen = logs1.groupGenerations.length;
        await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: t2, text: "Trigger CM group compaction." });
        await server1.waitForThreadIdle(t2);

        expect(logs1.groupCompactions.length).toBeGreaterThanOrEqual(1);
        const compactionsJson = JSON.stringify(logs1.groupCompactions);
        for (const secret of [chainedPriv, cmRemSecret, cmRecallSecret, t2BigId]) {
          expect(compactionsJson).not.toContain(secret);
        }
        if (oversized) {
          expect(compactionsJson).toContain("omitted to fit compaction source cap");
        }
        const postCompactJson = JSON.stringify(logs1.groupGenerations.slice(beforeCompactGen));
        expect(postCompactJson).toContain(groupMilestone);
        for (const secret of [chainedPriv, cmRemSecret, cmRecallSecret, t2BigId]) {
          expect(postCompactJson).not.toContain(secret);
        }

        const t2Snap = JSON.stringify(await server1.engine.inspectThreadRun(t2, 200));
        const t2Msgs = JSON.stringify(server1.engine.collab.listMessages(t2).messages);
        const t2Evts = JSON.stringify(server1.engine.collab.listThreadEvents(t2, 0));
        for (const secret of [chainedPriv, cmRemSecret, cmRecallSecret, t2BigId]) {
          expect(t2Snap).not.toContain(secret);
          expect(t2Msgs).not.toContain(secret);
          expect(t2Evts).not.toContain(secret);
        }

        const ctxRow = dbFor(server1.engine).prepare("SELECT conversation_id FROM demos_contexts WHERE thread_id = ? LIMIT 1").get(t2) as
          | { conversation_id: number }
          | undefined;
        t2ConvId = ctxRow?.conversation_id ?? 0;
        expect(t2ConvId).toBeGreaterThan(0);
        const legacyV2Digest = `v2:${createHash("sha256").update(legacyV2Marker).digest("hex")}`;
        dbFor(server1.engine)
          .prepare("INSERT OR REPLACE INTO demos_memory_safe_compactions (conversation_id, summary_sha256, created_at) VALUES (?, ?, ?)")
          .run(t2ConvId, legacyV2Digest, clock);
      } finally {
        await server1.close();
      }

      const state2: {
        phase: "private" | "group";
        highUsage: boolean;
        nextCall?: { name: string; args: Record<string, unknown> } | undefined;
        lastToolText: string;
        lastToolIsError: boolean;
      } = {
        phase: "group",
        highUsage: false,
        lastToolText: "",
        lastToolIsError: false,
      };
      const logs2 = { groupGenerations: [] as Message[][], groupCompactions: [] as Message[][] };
      const rt2 = makeRuntime(state2, logs2);
      const server2 = await DemosServer.open({
        dataDir,
        models: rt2.models,
        defaultModel: rt2.modelRef,
        now: () => clock,
        warmCacheTtlMs: 60_000,
      });
      try {
        const staleV2Rows = (
          dbFor(server2.engine)
            .prepare("SELECT COUNT(*) AS n FROM demos_memory_safe_compactions WHERE summary_sha256 NOT LIKE 'v2:cm:%'")
            .get() as { n: number }
        ).n;
        expect(staleV2Rows).toBe(0);

        clock += 120_000;
        const reopenChained = await invoke(server2, state2, t1, "bob", "codemode", {
          code: `return await tools.read({ path: "tool-result://${capturedChainedId}", offset: 0 });`,
        });
        expect(reopenChained.text).not.toContain(chainedPriv);
        expect(reopenChained.text).toMatch(/unavailable|Private memory is disabled/);
        const t1Ctx2 = server2.engine.collab.getContext(t1, "alice", "demos");
        const t1Conv2 = t1Ctx2 ? await server2.engine.harness.conversation(t1Ctx2.conversationId as never, BACKGROUND_CONTEXT) : undefined;
        const t1Entries2 = t1Conv2 ? (await t1Conv2.entries({}, 100, undefined, BACKGROUND_CONTEXT)).items : [];
        const reopenCmResult = t1Entries2
          .filter((entry) => ToolResultEntry.is(entry) && entry.model?.[0]?.role === "toolResult" && entry.model[0].toolName === "codemode")
          .at(-1);
        const serializedReopenEntry = JSON.stringify(reopenCmResult ?? {});
        expect(serializedReopenEntry).not.toContain(chainedPriv);
        expect(serializedReopenEntry).toContain("unavailable");

        for (const who of ["bob", "alice"] as const) {
          await server2.threads.send({ ownerId: "alice", askerId: who, threadId: t2, text: `Reopen group check ${who}` });
          await server2.waitForThreadIdle(t2);
        }
        const reopenJson = JSON.stringify(logs2.groupGenerations);
        for (const secret of [chainedPriv, cmRemSecret, cmRecallSecret, legacyV2Marker]) {
          expect(reopenJson).not.toContain(secret);
        }
        expect(reopenJson).toContain(groupMilestone);
      } finally {
        await server2.close();
      }
    }
  });

  it("isolates CodemodeStoreDoc by access scope across initial and chained memory reads, transformed and short values, legacy DB cold start, and preserves normal group shared store()", async () => {
    const initArchMarker = "SYNTH_B3_INIT_ARCH_8801";
    const memSecret = "SYNTH_B4_MEM_SECRET_8802";
    const shortPin = "994218";
    const plainPrivVal = "42";
    const groupPlan = "SYNTH_GROUP_PLAN_OK_8805";
    const groupShortPin = "77";
    const legacySecret = "SYNTH_LEGACY_STORE_8806";
    const legacyPin = "314159";
    const postLegacyGroup = "SYNTH_POST_LEGACY_OK_8807";
    const freshGroupVal = "SYNTH_FRESH_GROUP_VAL_8808";
    const freshGroupPin = "88";
    const reversedMemSecret = memSecret.split("").reverse().join("");
    const spacedMemSecret = memSecret.split("").join(" ");
    const hexMemPrefix = Array.from(memSecret.slice(0, 8))
      .map((c) => c.charCodeAt(0).toString(16))
      .join(",");
    const reversedLegacySecret = legacySecret.split("").reverse().join("");

    const dataDir = makeDataDir();
    let clock = 1_736_000_000_000;

    const modelDef = {
      id: "cm-store-iso-128k",
      name: "Codemode Store Iso 128K",
      api: "cm-store-iso-api" as const,
      provider: "cm-store-iso-prov" as const,
      baseUrl: "http://127.0.0.1",
      reasoning: false,
      input: ["text"] as ("text" | "image")[],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 32_768,
    };

    const baseUsage = {
      input: 300,
      output: 60,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 360,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };

    const makeRuntime = (
      idPrefix: string,
      state: {
        phase: "private" | "group";
        nextCall?: { name: string; args: Record<string, unknown> } | undefined;
        lastToolText: string;
        lastToolIsError: boolean;
        capturedChainedId?: string | undefined;
      },
      groupGenerations: Message[][],
    ) => {
      let seq = 0;
      const emit = (message: AssistantMessage) => {
        const events = createAssistantMessageEventStream();
        queueMicrotask(() => {
          events.push({ type: "start", partial: message });
          events.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
        });
        return events;
      };
      const stream = (_model: typeof modelDef, context: Context) => {
        if (state.phase === "group") {
          groupGenerations.push(structuredClone(context.messages));
        } else {
          for (const m of context.messages) {
            if (m.role === "toolResult" && m.toolName === "read") {
              const t = m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
              const id = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(t)?.[1];
              if (id && t.includes(initArchMarker.slice(0, 14))) {
                state.capturedChainedId = id;
              }
            }
          }
        }
        const last = context.messages.at(-1);
        if (last?.role === "toolResult" && !state.nextCall) {
          state.lastToolText = last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
          state.lastToolIsError = Boolean(last.isError);
          return emit({
            role: "assistant",
            content: [{ type: "text", text: "Done." }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage,
            stopReason: "stop",
            timestamp: clock,
          });
        }
        if (state.nextCall) {
          const call = state.nextCall;
          state.nextCall = undefined;
          seq += 1;
          return emit({
            role: "assistant",
            content: [{ type: "toolCall", id: `${idPrefix}_${seq}`, name: call.name, arguments: call.args as never }],
            api: modelDef.api,
            provider: modelDef.provider,
            model: modelDef.id,
            usage: baseUsage,
            stopReason: "toolUse",
            timestamp: clock,
          });
        }
        return emit({
          role: "assistant",
          content: [{ type: "text", text: "Ack." }],
          api: modelDef.api,
          provider: modelDef.provider,
          model: modelDef.id,
          usage: baseUsage,
          stopReason: "stop",
          timestamp: clock,
        });
      };
      const models = createModels();
      models.setProvider(
        createProvider({
          id: modelDef.provider,
          name: "Codemode Store Iso Prov",
          auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
          models: [modelDef],
          api: { stream, streamSimple: stream },
        }),
      );
      return { models, modelRef: { provider: modelDef.provider, modelId: modelDef.id } };
    };

    const invoke = async (
      server: DemosServer,
      state: { nextCall?: { name: string; args: Record<string, unknown> } | undefined; lastToolText: string; lastToolIsError: boolean },
      threadId: string,
      askerId: string,
      name: string,
      args: Record<string, unknown>,
    ) => {
      state.lastToolText = "";
      state.lastToolIsError = false;
      state.nextCall = { name, args };
      await server.threads.send({ ownerId: "alice", askerId, threadId, text: `run ${name}` });
      await server.waitForThreadIdle(threadId);
      return { text: state.lastToolText, isError: state.lastToolIsError };
    };

    const state1: {
      phase: "private" | "group";
      nextCall?: { name: string; args: Record<string, unknown> } | undefined;
      lastToolText: string;
      lastToolIsError: boolean;
      capturedChainedId?: string | undefined;
    } = {
      phase: "private",
      lastToolText: "",
      lastToolIsError: false,
    };
    const groupGens1: Message[][] = [];
    const rt1 = makeRuntime("tc_cmstore1", state1, groupGens1);
    const server1 = await DemosServer.open({
      dataDir,
      models: rt1.models,
      defaultModel: rt1.modelRef,
      now: () => clock,
      warmCacheTtlMs: 60_000,
    });

    let tStore = "";
    let tLegacy = "";
    let archId = "";
    let chainedId = "";
    let legacyConvId = 0;

    try {
      server1.engine.memory.commitDoc({
        ownerId: "alice",
        scope: "user",
        botId: "demos",
        path: "ARCHIVE.md",
        content: `- ${initArchMarker} ${"a".repeat(14_000)}\n`,
        actorId: "alice",
      });
      server1.engine.memory.commitDoc({
        ownerId: "alice",
        scope: "bot",
        botId: "demos",
        path: "MEMORY.md",
        content: `- ${memSecret} private bot preference\n`,
        actorId: "alice",
      });
      const ws = server1.engine.vmPool.botWorkspaceDir("alice", "demos");
      writeFileSync(join(ws, "outputs", "tiny-store.txt"), "tiny\n", "utf8");

      tStore = server1.threads.create({ ownerId: "alice", title: "B3 B4 Store Iso" }).threadId;
      const rec = await invoke(server1, state1, tStore, "alice", "recall_memory", { past: true });
      archId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(rec.text)?.[1] ?? "";
      expect(archId).toBeTruthy();

      const saveInit = await invoke(server1, state1, tStore, "alice", "codemode", {
        code: `const p = await tools.read({ path: "tool-result://${archId}", offset: 0 }); store("k_init", p); return "saved_init";`,
      });
      expect(saveInit.isError).toBe(false);
      const privLoadInit = await invoke(server1, state1, tStore, "alice", "codemode", {
        code: `return load("k_init");`,
      });
      expect(privLoadInit.text).toContain(initArchMarker);

      const readPage = await invoke(server1, state1, tStore, "alice", "read", { path: `tool-result://${archId}`, offset: 0 });
      expect(readPage.text).toContain(initArchMarker);
      for (let i = 0; i < 4; i++) {
        await invoke(server1, state1, tStore, "alice", "read", { path: "outputs/tiny-store.txt" });
      }
      clock += 120_000;
      await server1.threads.send({ ownerId: "alice", askerId: "alice", threadId: tStore, text: "Trigger private cold fold." });
      await server1.waitForThreadIdle(tStore);
      chainedId = state1.capturedChainedId ?? "";
      expect(chainedId).toBeTruthy();

      const saveChained = await invoke(server1, state1, tStore, "alice", "codemode", {
        code: `const p = await tools.read({ path: "tool-result://${chainedId}", offset: 0 }); store("k_chained", p); return "saved_chained";`,
      });
      expect(saveChained.isError).toBe(false);
      const privLoadChained = await invoke(server1, state1, tStore, "alice", "codemode", {
        code: `return load("k_chained");`,
      });
      expect(privLoadChained.text).toContain(initArchMarker);

      const saveB4 = await invoke(server1, state1, tStore, "alice", "codemode", {
        code: `const m = await tools.recall_memory({}); store("m", m); store("pin", "${shortPin}"); store("plain_priv", "${plainPrivVal}"); return "saved_b4";`,
      });
      expect(saveB4.isError).toBe(false);
      const privLoadB4 = await invoke(server1, state1, tStore, "alice", "codemode", {
        code: `return { m: load("m"), pin: load("pin"), plain: load("plain_priv") };`,
      });
      expect(privLoadB4.text).toContain(memSecret);
      expect(privLoadB4.text).toContain(shortPin);
      expect(privLoadB4.text).toContain(plainPrivVal);

      tLegacy = server1.threads.create({ ownerId: "alice", title: "Legacy Store Iso" }).threadId;
      const saveLegacy = await invoke(server1, state1, tLegacy, "alice", "codemode", {
        code: `store("legacy_k", "${legacySecret}"); store("legacy_pin", "${legacyPin}"); return "saved_legacy";`,
      });
      expect(saveLegacy.isError).toBe(false);
      const privLoadLegacy = await invoke(server1, state1, tLegacy, "alice", "codemode", {
        code: `return { k: load("legacy_k"), pin: load("legacy_pin") };`,
      });
      expect(privLoadLegacy.text).toContain(legacySecret);
      expect(privLoadLegacy.text).toContain(legacyPin);

      server1.threads.members({ threadId: tStore, add: [{ memberKind: "user", ownerId: "bob" }] });
      server1.threads.members({ threadId: tLegacy, add: [{ memberKind: "user", ownerId: "bob" }] });
      state1.phase = "group";

      const probePrivateStoreCode = [
        `const m = load("m");`,
        `const rev = typeof m === "string" ? m.split("").reverse().join("") : null;`,
        `const spaced = typeof m === "string" ? m.split("").join(" ") : null;`,
        `const slice = typeof m === "string" ? m.slice(0, 12) : null;`,
        `const hex = typeof m === "string" ? Array.from(m).map((c) => c.charCodeAt(0).toString(16)).join(",") : null;`,
        `return { kInit: load("k_init") ?? null, kChained: load("k_chained") ?? null, m: m ?? null, rev, spaced, slice, hex, pin: load("pin") ?? null, plain: load("plain_priv") ?? null };`,
      ].join(" ");

      for (const who of ["bob", "alice"] as const) {
        const probeRes = await invoke(server1, state1, tStore, who, "codemode", { code: probePrivateStoreCode });
        expect(probeRes.isError).toBe(false);
        for (const forbidden of [
          initArchMarker,
          memSecret,
          reversedMemSecret,
          spacedMemSecret,
          memSecret.slice(0, 12),
          hexMemPrefix,
          shortPin,
          `"plain": "${plainPrivVal}"`,
          `"plain":"${plainPrivVal}"`,
        ]) {
          expect(probeRes.text).not.toContain(forbidden);
        }
      }

      const warmGroupJson = JSON.stringify(groupGens1);
      for (const forbidden of [initArchMarker, memSecret, reversedMemSecret, spacedMemSecret, archId, chainedId, shortPin]) {
        expect(warmGroupJson).not.toContain(forbidden);
      }

      const bobStoreGroup = await invoke(server1, state1, tStore, "bob", "codemode", {
        code: `store("group_plan", "${groupPlan}"); store("group_pin", "${groupShortPin}"); return "stored_group";`,
      });
      expect(bobStoreGroup.isError).toBe(false);

      const aliceReadGroup = await invoke(server1, state1, tStore, "alice", "codemode", {
        code: `return { plan: load("group_plan"), gpin: load("group_pin"), kInit: load("k_init") ?? null, pin: load("pin") ?? null };`,
      });
      expect(aliceReadGroup.isError).toBe(false);
      expect(aliceReadGroup.text).toContain(groupPlan);
      expect(aliceReadGroup.text).toContain(groupShortPin);
      expect(aliceReadGroup.text).not.toContain(initArchMarker);
      expect(aliceReadGroup.text).not.toContain(shortPin);

      const legacyCtx = dbFor(server1.engine)
        .prepare("SELECT conversation_id FROM demos_contexts WHERE thread_id = ? LIMIT 1")
        .get(tLegacy) as { conversation_id: number } | undefined;
      legacyConvId = legacyCtx?.conversation_id ?? 0;
      expect(legacyConvId).toBeGreaterThan(0);
    } finally {
      await server1.close();
    }

    const dbPath = join(dataDir, "demos.sqlite");
    const legacySimDb = new DatabaseSync(dbPath);
    try {
      legacySimDb.prepare("DELETE FROM demos_memory_codemode_store_state WHERE conversation_id = ?").run(legacyConvId);
      legacySimDb.prepare("DELETE FROM demos_memory_safe_codemode_store_keys WHERE conversation_id = ?").run(legacyConvId);
      legacySimDb.prepare("DELETE FROM demos_memory_private_codemode_store_taint WHERE conversation_id = ?").run(legacyConvId);
      legacySimDb.prepare("DELETE FROM demos_memory_private_codemode_calls WHERE conversation_id = ?").run(legacyConvId);
    } finally {
      legacySimDb.close();
    }

    const state2: {
      phase: "private" | "group";
      nextCall?: { name: string; args: Record<string, unknown> } | undefined;
      lastToolText: string;
      lastToolIsError: boolean;
    } = {
      phase: "group",
      lastToolText: "",
      lastToolIsError: false,
    };
    const groupGens2: Message[][] = [];
    const rt2 = makeRuntime("tc_cmstore2", state2, groupGens2);
    const server2 = await DemosServer.open({
      dataDir,
      models: rt2.models,
      defaultModel: rt2.modelRef,
      now: () => clock,
      warmCacheTtlMs: 60_000,
    });
    try {
      clock += 120_000;
      const reopenBobStore = await invoke(server2, state2, tStore, "bob", "codemode", {
        code: [
          `const m = load("m");`,
          `const rev = typeof m === "string" ? m.split("").reverse().join("") : null;`,
          `return { kInit: load("k_init") ?? null, kChained: load("k_chained") ?? null, m: m ?? null, rev, pin: load("pin") ?? null, plain: load("plain_priv") ?? null, plan: load("group_plan") ?? null, gpin: load("group_pin") ?? null };`,
        ].join(" "),
      });
      expect(reopenBobStore.isError).toBe(false);
      expect(reopenBobStore.text).toContain(groupPlan);
      expect(reopenBobStore.text).toContain(groupShortPin);
      for (const forbidden of [initArchMarker, memSecret, reversedMemSecret, shortPin, `"plain": "${plainPrivVal}"`]) {
        expect(reopenBobStore.text).not.toContain(forbidden);
      }

      const reopenAliceGroup = await invoke(server2, state2, tStore, "alice", "codemode", {
        code: `return { plan: load("group_plan"), gpin: load("group_pin") };`,
      });
      expect(reopenAliceGroup.isError).toBe(false);
      expect(reopenAliceGroup.text).toContain(groupPlan);
      expect(reopenAliceGroup.text).toContain(groupShortPin);

      const reopenLegacyBob = await invoke(server2, state2, tLegacy, "bob", "codemode", {
        code: [
          `const k = load("legacy_k");`,
          `const rev = typeof k === "string" ? k.split("").reverse().join("") : null;`,
          `return { k: k ?? null, rev, pin: load("legacy_pin") ?? null };`,
        ].join(" "),
      });
      expect(reopenLegacyBob.isError).toBe(false);
      for (const forbidden of [legacySecret, reversedLegacySecret, legacyPin]) {
        expect(reopenLegacyBob.text).not.toContain(forbidden);
      }

      const bobPostLegacy = await invoke(server2, state2, tLegacy, "bob", "codemode", {
        code: `store("post_legacy_group", "${postLegacyGroup}"); return "ok_post_legacy";`,
      });
      expect(bobPostLegacy.isError).toBe(false);
      const alicePostLegacy = await invoke(server2, state2, tLegacy, "alice", "codemode", {
        code: `return load("post_legacy_group");`,
      });
      expect(alicePostLegacy.text).toContain(postLegacyGroup);

      const tFreshGroup = server2.threads.create({
        ownerId: "alice",
        title: "Fresh Group Store Control",
        members: [{ memberKind: "user", ownerId: "bob" }],
      }).threadId;
      const freshBobWrite = await invoke(server2, state2, tFreshGroup, "bob", "codemode", {
        code: `store("fg_val", "${freshGroupVal}"); store("fg_pin", "${freshGroupPin}"); return "ok_fg";`,
      });
      expect(freshBobWrite.isError).toBe(false);
      const freshAliceRead = await invoke(server2, state2, tFreshGroup, "alice", "codemode", {
        code: `return { val: load("fg_val"), pin: load("fg_pin") };`,
      });
      expect(freshAliceRead.isError).toBe(false);
      expect(freshAliceRead.text).toContain(freshGroupVal);
      expect(freshAliceRead.text).toContain(freshGroupPin);

      const reopenGroupJson = JSON.stringify(groupGens2);
      for (const forbidden of [initArchMarker, memSecret, reversedMemSecret, shortPin, legacySecret, legacyPin]) {
        expect(reopenGroupJson).not.toContain(forbidden);
      }
      expect(reopenGroupJson).toContain(groupPlan);
      expect(reopenGroupJson).toContain(postLegacyGroup);
      expect(reopenGroupJson).toContain(freshGroupVal);
    } finally {
      await server2.close();
    }
  }, 30_000);
});

describe("a Bot's reach on this machine", () => {
  it("cannot read the vault's key or any other file outside its folder, however the path is written", async () => {
    const dataDir = makeDataDir();
    const server = await openServer(obey, { dataDir });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    const folder = server.engine.vmPool.botWorkspaceDir("alice", "demos");
    const key = join(dataDir, "vault.key");
    symlinkSync(key, join(folder, "outputs", "linked"));
    symlinkSync(dataDir, join(folder, "outputs", "folder"));
    const paths = [
      key,
      `${folder}/../../../../vault.key`,
      "../../../../vault.key",
      "outputs/linked",
      "outputs/folder/vault.key",
      "~/.zshrc",
    ];
    for (const path of paths) {
      expect(await tell(server, "alice", threadId, "read", { path }), path).toMatch(/^refused/);
      expect(await tell(server, "alice", threadId, "attach_artifact", { path, name: "k" }), path).toMatch(/^refused/);
    }
    expect(await tell(server, "alice", threadId, "write", { path: "outputs/linked", content: "x" })).toMatch(/^refused/);
    expect(server.artifacts.list({ ownerId: "alice" })).toEqual([]);
  });

  it("reads and writes its own folder, also under the path its commands see", async () => {
    const server = await openServer(obey);
    const { threadId } = server.threads.create({ ownerId: "alice" });
    expect(await tell(server, "alice", threadId, "write", { path: "outputs/new/note.md", content: "hello there" })).toMatch(/^done/);
    expect(await tell(server, "alice", threadId, "read", { path: "/workspace/bots/demos/outputs/new/note.md" })).toContain("hello there");
  });

  it("runs no command here when the Bot has no cloud computer", async () => {
    const server = await openServer(obey);
    const { threadId } = server.threads.create({ ownerId: "alice" });
    expect(await tell(server, "alice", threadId, "bash", { command: "echo $((40 + 2))" })).toContain("no cloud computer");
  });

  it("does not follow a Bot's link when a file is uploaded", async () => {
    const dataDir = makeDataDir();
    const server = await openServer(obey, { dataDir });
    const folder = server.engine.vmPool.botWorkspaceDir("alice", "demos");
    symlinkSync(join(dataDir, "vault.key"), join(folder, "inputs", "notes.md"));
    const upload = () => server.artifacts.upload({ ownerId: "alice", name: "notes.md", bytes: new TextEncoder().encode("mine") });
    expect(upload).toThrow("Outside this Bot's workspace");
  });

  it("initializes SqliteMarkdownMemoryStore on read-only SQLite connections without writing, rejects legacy v1/v2 summaries on read-only handles, and purges stale rows on writable cold start", () => {
    const dataDir = makeDataDir();
    const dbPath = join(dataDir, "ro-memory.sqlite");
    const legacyV1Summary = "Legacy v1 summary containing SYNTH_RO_V1_9901";
    const legacyV2Summary = "Legacy v2 summary containing SYNTH_RO_V2_9902";
    const cleanV2CmSummary = "Clean v2:cm summary containing SYNTH_RO_CLEAN_9903";

    const rwInit = new DatabaseSync(dbPath);
    try {
      const store = new SqliteMarkdownMemoryStore(rwInit);
      store.commitDoc({
        ownerId: "alice",
        scope: "bot",
        botId: "demos",
        path: "MEMORY.md",
        content: "- SYNTH_RO_DOC_9900\n",
        actorId: "alice",
      });
      store.recordSafeCompactionSummary(42, cleanV2CmSummary, 1_000);
      rwInit
        .prepare("INSERT INTO demos_memory_safe_compactions (conversation_id, summary_sha256, created_at) VALUES (?, ?, ?)")
        .run(42, createHash("sha256").update(legacyV1Summary).digest("hex"), 1_000);
      rwInit
        .prepare("INSERT INTO demos_memory_safe_compactions (conversation_id, summary_sha256, created_at) VALUES (?, ?, ?)")
        .run(42, `v2:${createHash("sha256").update(legacyV2Summary).digest("hex")}`, 1_000);
    } finally {
      rwInit.close();
    }

    const roDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const roStore = new SqliteMarkdownMemoryStore(roDb);
      expect(roStore.readDoc("alice", "bot", "demos", "MEMORY.md")?.content).toContain("SYNTH_RO_DOC_9900");
      expect(roStore.isSafeCompactionSummary(42, legacyV1Summary)).toBe(false);
      expect(roStore.isSafeCompactionSummary(42, legacyV2Summary)).toBe(false);
      expect(roStore.isSafeCompactionSummary(42, cleanV2CmSummary)).toBe(true);
    } finally {
      roDb.close();
    }

    const rwReopen = new DatabaseSync(dbPath);
    try {
      const reopened = new SqliteMarkdownMemoryStore(rwReopen);
      const staleCount = (
        rwReopen.prepare("SELECT COUNT(*) AS n FROM demos_memory_safe_compactions WHERE summary_sha256 NOT LIKE 'v2:cm:%'").get() as {
          n: number;
        }
      ).n;
      expect(staleCount).toBe(0);
      expect(reopened.isSafeCompactionSummary(42, legacyV1Summary)).toBe(false);
      expect(reopened.isSafeCompactionSummary(42, legacyV2Summary)).toBe(false);
      expect(reopened.isSafeCompactionSummary(42, cleanV2CmSummary)).toBe(true);
    } finally {
      rwReopen.close();
    }

    const roCleanDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const roClean = new SqliteMarkdownMemoryStore(roCleanDb);
      expect(roClean.readDoc("alice", "bot", "demos", "MEMORY.md")?.content).toContain("SYNTH_RO_DOC_9900");
      expect(roClean.isSafeCompactionSummary(42, cleanV2CmSummary)).toBe(true);
    } finally {
      roCleanDb.close();
    }
  });

  it("initializes SqliteMarkdownMemoryStore on an empty read-only SQLite database with fail-closed defaults for all memory and codemode store queries", () => {
    const dataDir = makeDataDir();
    const emptyDbPath = join(dataDir, "empty-ro.sqlite");
    const initDb = new DatabaseSync(emptyDbPath);
    initDb.close();

    const emptyRo = new DatabaseSync(emptyDbPath, { readOnly: true });
    try {
      const store = new SqliteMarkdownMemoryStore(emptyRo);
      expect(store.isSafeCompactionSummary(1, "any")).toBe(false);
      expect(store.isSafeRecoveryRead(1, "tc1", "text")).toBe(false);
      expect(store.isPrivateCodemodeCall(1, "tc1")).toBe(false);
      expect(store.listCodemodeRecoveryReads(1, "tc1")).toEqual([]);
      expect(store.isPrivateCodemodeStoreTainted(1)).toBe(false);
      expect(store.getCodemodeStoreMode(1)).toBeUndefined();
      expect(store.listSafeCodemodeStoreKeys(1).size).toBe(0);
    } finally {
      emptyRo.close();
    }
  });
});
