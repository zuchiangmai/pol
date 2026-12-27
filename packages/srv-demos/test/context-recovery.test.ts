import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Context,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { obj } from "@earendil-works/pi-schema";
import { TOOL_RESULT_BAD_OFFSET, TOOL_RESULT_UNAVAILABLE } from "rakazo-context";
import { describe, expect, it } from "vitest";
import type { ConversationScope } from "../src/collab.ts";
import {
  ConversationRecoveryStore,
  createContextPolicyExtension,
  RECOVERY_CONVERSATION_MAX_BYTES,
  TOP_LEVEL_TOOL_RESULT_MAX_CHARS,
} from "../src/context-policy.ts";
import { DemosServer } from "../src/server.ts";
import { EXPECTED_TWELVE_PRIMITIVES } from "../src/tools.ts";
import { makeDataDir } from "./support.ts";

function isWellFormedUtf16(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function fakeScope(conversationId: number): ConversationScope {
  return {
    conversationId,
    isSubagent: false,
    threadId: `thr_${conversationId}`,
    ownerId: "alice",
    askerId: "alice",
    forOwner: true,
    botId: "demos",
    botOnly: false,
    isGroupThread: false,
  };
}

describe("tool-result:// and skill:// recovery via wrapped read tool", () => {
  it("redacts secrets, pages at <= 4096 UTF-8 bytes with surrogate-pair safety, isolates conversations, and enforces 4 MiB FIFO cap", () => {
    const store = new ConversationRecoveryStore();
    const vaultSecret = "vault_super_secret_9876543210";
    const chunk = `Line 😀 中文条目 secret=${vaultSecret} token=Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig1234567890 sk-proj-abcdef12345678901234567890\n`;
    const bigText = chunk.repeat(150);

    const retained1 = store.retain(1, "call_a", bigText, [vaultSecret]);
    const retained2 = store.retain(1, "call_a", bigText, [vaultSecret]);
    expect(retained1).toBeDefined();
    expect(retained2?.id).toBe(retained1?.id);
    expect(retained1?.notice).toContain(`tool-result://${retained1?.id}`);

    const crossConv = JSON.parse(store.read(2, retained1?.id ?? "", 0)) as { error?: string };
    expect(crossConv.error).toBe(TOOL_RESULT_UNAVAILABLE);

    const badOffset = JSON.parse(store.read(1, retained1?.id ?? "", -1)) as { error?: string };
    expect(badOffset.error).toBe(TOOL_RESULT_BAD_OFFSET);

    let offset: number | undefined = 0;
    let reconstructed = "";
    let pages = 0;
    while (offset !== undefined) {
      const rawPage = store.read(1, retained1?.id ?? "", offset);
      expect(Buffer.byteLength(rawPage, "utf8")).toBeLessThanOrEqual(4_096);
      const parsed = JSON.parse(rawPage) as { untrusted: boolean; text: string; offset: number; nextOffset?: number };
      expect(parsed.untrusted).toBe(true);
      expect(parsed.offset).toBe(offset);
      expect(parsed.text).not.toContain(vaultSecret);
      expect(parsed.text).not.toContain("sk-proj-abcdef12345678901234567890");
      expect(parsed.text).not.toContain("eyJhbGciOiJIUzI1NiJ9");
      expect(parsed.text).toContain("[redacted]");
      expect(isWellFormedUtf16(parsed.text)).toBe(true);
      reconstructed += parsed.text;
      offset = parsed.nextOffset;
      pages += 1;
      expect(pages).toBeLessThan(100);
    }
    expect(pages).toBeGreaterThan(2);
    expect(reconstructed.length).toBeGreaterThan(8_000);

    const smallCapStore = new ConversationRecoveryStore(30_000);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = smallCapStore.retain(9, `call_${i}`, `entry_${i}_${"z".repeat(9_000)}`);
      expect(r).toBeDefined();
      if (r) ids.push(r.id);
    }
    expect(smallCapStore.bytesUsed(9)).toBeLessThanOrEqual(30_000);
    expect(JSON.parse(smallCapStore.read(9, ids[0] ?? "", 0))).toEqual({ error: TOOL_RESULT_UNAVAILABLE });
    expect((JSON.parse(smallCapStore.read(9, ids[4] ?? "", 0)) as { text?: string }).text).toContain("entry_4_");
    expect(RECOVERY_CONVERSATION_MAX_BYTES).toBe(4 * 1024 * 1024);
  });

  it("shortens top-level >12k results via afterTool, skips nested calls, supports tool-result:// and skill:// via read without opening env", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const model = faux.getModel();

    const secret = "TOP_SECRET_API_VAL_XYZ987654";
    const bigPayload = `${"HEADER_LINE\n"}secret=${secret}\n${"body_record_条目_".repeat(1_200)}TAIL_SENTINEL`;
    expect(bigPayload.length).toBeGreaterThan(TOP_LEVEL_TOOL_RESULT_MAX_CHARS);

    const nestedSeen: number[] = [];
    let envCalls = 0;

    const produceHuge = defineTool({
      name: "produce_huge",
      description: "Returns a large output",
      parameters: obj({}),
      replay: "safe",
      async execute() {
        return { output: [{ type: "text", text: bigPayload }] };
      },
    });

    const callNested = defineTool({
      name: "call_nested",
      description: "Calls produce_huge as a nested call",
      parameters: obj({}),
      replay: "safe",
      async execute(_args, api, ctx) {
        const nested = await api.executeTool("produce_huge", {}, ctx);
        const text = typeof nested.structuredOutput === "string" ? nested.structuredOutput : "";
        nestedSeen.push(text.length);
        return { output: [{ type: "text", text: `nested_len=${text.length}` }] };
      },
    });

    const registry = createRegistry();
    registry.install(createCodingTools());
    registry.install(defineExtension({ name: "test.tools", tools: [produceHuge, callNested] }));
    const store = new ConversationRecoveryStore();
    registry.install(
      createContextPolicyExtension({
        resolveScope: fakeScope,
        secretsOf: () => [secret],
        readSkill: (_scope, slug) => (slug === "writing" ? "# Writing Skill\nLine 2\nLine 3\nLine 4" : undefined),
        store,
      }),
    );

    const harness = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry,
        env: () => {
          envCalls += 1;
          return undefined;
        },
      },
      BACKGROUND_CONTEXT,
    );

    let extractedId = "";
    const toolResultsSeen: ToolResultMessage[] = [];

    try {
      const convA = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: { model: { provider: model.provider, modelId: model.id } },
        },
        BACKGROUND_CONTEXT,
      );
      const agentA = await convA.agent(BACKGROUND_CONTEXT);
      const readTool = agentA.tools.find((t) => t.name === "read");
      expect(readTool?.replay).toBe("safe");
      expect(readTool?.description).toContain("tool-result://");
      expect(readTool?.description).toContain("skill://");
      expect(agentA.tools.some((t) => t.name === "read_tool_result")).toBe(false);

      let step = 0;
      faux.setResponses([
        (_ctx: Context) => {
          const next = (nextCtx: Context) => {
            const last = nextCtx.messages.at(-1);
            if (last?.role === "toolResult") toolResultsSeen.push(last);
            step += 1;
            if (step === 2) {
              const lastText =
                last?.role === "toolResult" ? last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n") : "";
              const match = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(lastText);
              extractedId = match?.[1] ?? "";
              return fauxAssistantMessage(fauxToolCall("read", { path: `tool-result://${extractedId}`, offset: 0 }), {
                stopReason: "toolUse",
              });
            }
            if (step === 3) {
              return fauxAssistantMessage(fauxToolCall("read", { path: "skill://writing", offset: 2, limit: 2 }), {
                stopReason: "toolUse",
              });
            }
            if (step === 4) {
              return fauxAssistantMessage(fauxToolCall("call_nested", {}), { stopReason: "toolUse" });
            }
            return fauxAssistantMessage(fauxText("All checks completed."));
          };
          faux.appendResponses([next, next, next, next]);
          step += 1;
          return fauxAssistantMessage(fauxToolCall("produce_huge", {}), { stopReason: "toolUse" });
        },
      ]);

      const settledA = await (await convA.submit({ type: "input", content: "Run checks" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
      expect(settledA.status).toBe("done");
      expect(extractedId).toBeTruthy();

      const hugeResultText = toolResultsSeen[0]?.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n") ?? "";
      expect(hugeResultText.length).toBeLessThanOrEqual(TOP_LEVEL_TOOL_RESULT_MAX_CHARS);
      expect(hugeResultText).not.toContain(secret);
      expect(hugeResultText).toContain("[redacted]");
      expect(hugeResultText).toContain(`tool-result://${extractedId}`);

      const readPageText = toolResultsSeen[1]?.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n") ?? "";
      expect(Buffer.byteLength(readPageText, "utf8")).toBeLessThanOrEqual(4_096);
      const parsedPage = JSON.parse(readPageText) as { untrusted: boolean; text: string; nextOffset?: number };
      expect(parsedPage.untrusted).toBe(true);
      expect(parsedPage.text).toContain("HEADER_LINE");
      expect(parsedPage.text).not.toContain(secret);
      expect(parsedPage.nextOffset).toBeGreaterThan(0);

      const skillText = toolResultsSeen[2]?.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n") ?? "";
      expect(skillText).toBe("Line 2\nLine 3");

      expect(nestedSeen).toEqual([bigPayload.length]);

      const convB = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: { model: { provider: model.provider, modelId: model.id } },
        },
        BACKGROUND_CONTEXT,
      );
      let convBReadError = false;
      let convBReadText = "";
      faux.setResponses([
        () => fauxAssistantMessage(fauxToolCall("read", { path: `tool-result://${extractedId}` }), { stopReason: "toolUse" }),
        (ctx: Context) => {
          const last = ctx.messages.at(-1);
          if (last?.role === "toolResult") {
            convBReadError = last.isError;
            convBReadText = last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
          }
          return fauxAssistantMessage(fauxText("Done B."));
        },
      ]);
      await (await convB.submit({ type: "input", content: "Try cross-conv read" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
      expect(convBReadError).toBe(true);
      expect(convBReadText).toContain(TOOL_RESULT_UNAVAILABLE);
      expect(envCalls).toBeGreaterThan(0);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it("serves skill:// and vault-redacted tool-result:// through DemosServer while preserving the 12 fixed primitives", async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const model = faux.getModel();

    const server = await DemosServer.open({
      dataDir: makeDataDir(),
      models,
      defaultModel: { provider: model.provider, modelId: model.id },
    });
    try {
      expect(server.engine.registeredToolNames()).toEqual([...EXPECTED_TWELVE_PRIMITIVES]);

      const secretValue = "VAULT_DEMOS_SECRET_1122334455";
      server.engine.vault.putSecret("alice", "demos", "MY_TOKEN", secretValue);
      const ws = server.engine.vmPool.botWorkspaceDir("alice", "demos");
      const { writeFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      writeFileSync(join(ws, "big.txt"), `START_MARKER\nkey=${secretValue}\n${"data_row_内容_".repeat(1_500)}END_MARKER`, "utf8");

      let recoveredId = "";
      let skillRead = "";
      let pageRead = "";
      let step = 0;
      const responder = (ctx: Context) => {
        faux.appendResponses([responder]);
        const last = ctx.messages.at(-1);
        const lastText = last?.role === "toolResult" ? last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n") : "";
        step += 1;
        if (step === 1) {
          return fauxAssistantMessage(fauxToolCall("read", { path: "skill://writing", offset: 1, limit: 5 }), {
            stopReason: "toolUse",
          });
        }
        if (step === 2) {
          skillRead = lastText;
          return fauxAssistantMessage(fauxToolCall("read", { path: "big.txt" }), { stopReason: "toolUse" });
        }
        if (step === 3) {
          recoveredId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(lastText)?.[1] ?? "";
          expect(lastText).not.toContain(secretValue);
          expect(lastText).toContain("[redacted]");
          return fauxAssistantMessage(fauxToolCall("read", { path: `tool-result://${recoveredId}`, offset: 0 }), {
            stopReason: "toolUse",
          });
        }
        pageRead = lastText;
        return fauxAssistantMessage(fauxText("Verified skill and recovery."));
      };
      faux.setResponses([responder]);

      const sent = await server.threads.send({ ownerId: "alice", text: "Read skill and large file." });
      expect(await server.waitForThreadIdle(sent.threadId)).toBe("idle");
      expect(skillRead.length).toBeGreaterThan(10);
      expect(recoveredId).toBeTruthy();
      expect(Buffer.byteLength(pageRead, "utf8")).toBeLessThanOrEqual(4_096);
      const parsed = JSON.parse(pageRead) as { untrusted: boolean; text: string; nextOffset?: number };
      expect(parsed.untrusted).toBe(true);
      expect(parsed.text).toContain("START_MARKER");
      expect(parsed.text).not.toContain(secretValue);
      expect(parsed.text).toContain("[redacted]");
      expect(parsed.nextOffset).toBeGreaterThan(0);

      let crossThreadText = "";
      let crossThreadErr = false;
      const responderB = (ctx: Context) => {
        faux.appendResponses([responderB]);
        const last = ctx.messages.at(-1);
        if (last?.role === "toolResult") {
          crossThreadErr = last.isError;
          crossThreadText = last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
          return fauxAssistantMessage(fauxText("Isolated."));
        }
        return fauxAssistantMessage(fauxToolCall("read", { path: `tool-result://${recoveredId}` }), { stopReason: "toolUse" });
      };
      faux.setResponses([responderB]);
      const other = server.threads.create({ ownerId: "alice", title: "Other Thread" });
      await server.threads.send({ ownerId: "alice", threadId: other.threadId, text: "Try reading other thread result." });
      expect(await server.waitForThreadIdle(other.threadId)).toBe("idle");
      expect(crossThreadErr).toBe(true);
      expect(crossThreadText).toContain(TOOL_RESULT_UNAVAILABLE);
    } finally {
      await server.close();
    }
  });
});
