import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type AssistantMessage, createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { deepSeekModels, type MeterModel, type ModelRequest } from "../src/index.ts";
import { boundedModels, meteredModels } from "../src/models.ts";
import { call, closeServer, makeDataDir, openServer, say, shownTexts, until } from "./support.ts";

function meter(): { requests: ModelRequest[]; answers: AssistantMessage[]; meterModel: MeterModel } {
  const requests: ModelRequest[] = [];
  const answers: AssistantMessage[] = [];
  const meterModel: MeterModel = async (request, send) => {
    requests.push(request);
    const answer = await send();
    answers.push(answer);
    return answer;
  };
  return { requests, answers, meterModel };
}

describe("metering of model requests", () => {
  it("passes every answer of a Bot and of its sub-tasks, and says for whom each was", async () => {
    const { requests, answers, meterModel } = meter();
    const server = await openServer(
      (seen) => {
        if (seen.system.includes("You are the subagent")) return say("Seven.");
        if (seen.last.role === "toolResult") return say(`It says: ${seen.last.text.trim()}`);
        return call("subagent", { action: "run", name: "reader", task: "Count." });
      },
      { meterModel },
    );
    const { threadId } = await server.threads.send({ ownerId: "alice", askerId: "bob", text: "How many?" });
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    expect((await shownTexts(server, threadId)).at(-1)).toBe("It says: Seven.");
    expect(requests.map(({ scope }) => [scope.ownerId, scope.askerId, scope.threadId, scope.isSubagent])).toEqual([
      ["alice", "bob", threadId, false],
      ["alice", "bob", threadId, true],
      ["alice", "bob", threadId, false],
    ]);
    expect(answers.every((answer) => answer.usage.totalTokens > 0)).toBe(true);
  });

  it("passes the summary that shortens a long conversation, also after a restart", async () => {
    const dataDir = makeDataDir();
    const first = await openServer(() => say("A long answer. ".repeat(12_000)), { dataDir });
    const { threadId } = await first.threads.send({ ownerId: "alice", text: "Tell me everything." });
    await first.waitForThreadIdle(threadId);
    await first.threads.send({ ownerId: "alice", threadId, text: "Go on." });
    await first.waitForThreadIdle(threadId);
    await closeServer(first);
    const { requests, meterModel } = meter();
    const server = await openServer(() => say("In short: everything."), { dataDir, meterModel });
    const id = server.engine.collab.getContext(threadId, "alice", "demos")?.conversationId as ConversationId;
    const conversation = await server.engine.harness.conversation(id, BACKGROUND_CONTEXT);
    await conversation?.compact(undefined, BACKGROUND_CONTEXT);
    await until("the summary", () => requests.length > 0);
    expect(requests[0]?.scope).toMatchObject({ ownerId: "alice", threadId });
  });

  it("ends the run with the reason when a request is refused, sends nothing, and goes on once it may", async () => {
    let allowed = false;
    let sent = 0;
    const server = await openServer(
      (seen) => {
        sent += 1;
        return say(`Heard: ${seen.all.filter((text) => text.includes("Remember")).length}`);
      },
      {
        meterModel: async (_request, send) => {
          if (!allowed) throw new Error("the allowance for this period is used up; try again later");
          return await send();
        },
      },
    );
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Remember this." });
    expect(await server.waitForThreadIdle(threadId)).toBe("failed");
    expect(sent).toBe(0);
    const run = await server.engine.inspectThreadRun(threadId);
    expect(JSON.stringify(run)).toContain("the allowance for this period is used up");
    allowed = true;
    await server.threads.send({ ownerId: "alice", threadId, text: "And now?" });
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    expect((await shownTexts(server, threadId)).at(-1)).toBe("Heard: 1");
  });
});

it("reaches DeepSeek at the given address with the key as it is at that moment", async () => {
  const seen: (string | undefined)[] = [];
  const api = createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "no" } }));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  let key: string | undefined;
  const models = deepSeekModels({ baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}`, key: () => key });
  const model = models.getModel("deepseek", "deepseek-flash");
  if (!model) throw new Error("no model");
  const ask = () => models.completeSimple(model, { messages: [{ role: "user", content: "Hi", timestamp: 0 }] });
  try {
    expect((await ask()).stopReason).toBe("error");
    expect(seen).toEqual([]);
    key = "test-key";
    expect((await ask()).errorMessage).toContain("401");
    expect(seen).toEqual(["Bearer test-key"]);
  } finally {
    api.close();
  }
});

describe("completion maxTokens bounds", () => {
  it("applies resolveCompletionMaxTokens in boundedModels and meteredModels across reasoning, non-reasoning, and small windows", async () => {
    const seenMaxTokens: (number | undefined)[] = [];
    const faux = fauxProvider({
      models: [
        { id: "reasoner-1m", contextWindow: 1_000_000, maxTokens: 384_000, reasoning: true },
        { id: "plain-1m", contextWindow: 1_000_000, maxTokens: 128_000, reasoning: false },
        { id: "small-8k", contextWindow: 8_192, maxTokens: 8_192, reasoning: true },
      ],
    });
    faux.setResponses(
      Array.from({ length: 6 }, () => (_ctx, options) => {
        seenMaxTokens.push(options?.maxTokens);
        return fauxAssistantMessage(fauxText("ok"));
      }),
    );
    const rawModels = createModels();
    rawModels.setProvider(faux.provider);
    const bounded = boundedModels(rawModels);
    const userCtx = { messages: [{ role: "user" as const, content: "Hi", timestamp: 0 }] };

    const reasoner = bounded.getModel(faux.provider.id, "reasoner-1m");
    const plain = bounded.getModel(faux.provider.id, "plain-1m");
    const small = bounded.getModel(faux.provider.id, "small-8k");
    if (!reasoner || !plain || !small) throw new Error("missing test models");

    await bounded.completeSimple(reasoner, userCtx, { reasoning: "low" });
    await bounded.completeSimple(reasoner, userCtx);
    await bounded.completeSimple(plain, userCtx, { maxTokens: 200_000 });
    await bounded.completeSimple(small, userCtx, { reasoning: "high" });
    await bounded.completeSimple(reasoner, userCtx, { reasoning: "low", maxTokens: 1_024 });

    expect(seenMaxTokens).toEqual([32_768, 4_096, 4_096, 2_048, 1_024]);

    const seenRequests: ModelRequest[] = [];
    const metered = meteredModels(
      rawModels,
      async (req, send) => {
        seenRequests.push(req);
        return send();
      },
      async () => ({
        conversationId: 1,
        isSubagent: false,
        threadId: "thr_1",
        ownerId: "alice",
        askerId: "alice",
        forOwner: true,
        botId: "demos",
        botOnly: false,
        isGroupThread: false,
      }),
    );
    await metered.completeSimple(reasoner, userCtx, { reasoning: "high" });
    expect(seenRequests[0]?.maxTokens).toBe(32_768);
  });
});
