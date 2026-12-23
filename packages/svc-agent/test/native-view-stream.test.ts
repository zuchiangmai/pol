import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { apply, decoder, type JsonValue } from "@earendil-works/chord/delta";
import { SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import { AssistantEntry, type ConversationId, type EntryId, ToolResultEntry } from "@earendil-works/pi-durable";
import { transcriptBytes } from "@pol/app-kit";
import { description as agentDescription } from "@pol/contract/svc/agent";
import { agentWatch, streamAgentView } from "@pol/device/agent-watch";
import { type CallContext, createHandler, deliver, type Provider, Services, Storage, staticKeys } from "@pol/host";
import { asArray, asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import {
  type Args,
  authorize,
  bodyCid,
  CAP_GRANT_TYPE,
  type CallName,
  Cid,
  encode,
  fromHex,
  fromJson,
  isValueMap,
  RAW,
  type Ret,
  recordCid,
  retOf,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { PolApprovalEntry, PolCheckpointEntry, PolSessionMetaDoc, PolStatusEntry, PolUserEntry } from "../src/pi-extensions.ts";
import { nextRecap } from "../src/recap-sources.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { buildRecapProvenance, projectEntriesForClient } from "../src/view-projection.ts";
import { SAMPLE_M4A } from "./fixtures/event-media.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const ORIGIN = "http://127.0.0.1";
const aliceSigner = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const citySignerKey = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));

async function callAgent<C extends CallName<typeof agentDescription>>(
  provider: Provider,
  call: C,
  input: Args<typeof agentDescription, C> & ValueMap,
  ctx: CallContext,
): Promise<Ret<typeof agentDescription, C>> {
  const out = await provider.call(call, input, ctx);
  expect(valueProblem(retOf(agentDescription, call), out, "output")).toBeUndefined();
  return out as Ret<typeof agentDescription, C>;
}

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-native-view-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test("agent/view and agent/entries support cursor pagination, receipt entryId, and fork isolation on restore", async () => {
  const dir = makeDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));
  let turnNum = 0;

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox: () => undefined, sandboxTimeoutMs: cfg.sandboxTimeoutMs })),
    keys: new KeyState("sk-test-view"),
    completer: {
      provider: "Mock",
      model: "mock-view",
      async chat() {
        turnNum += 1;
        return { text: `Reply number ${turnNum}`, model: "mock-view", tokens: 12, cut: false };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: () => true,
    now: () => 1_700_000_000_000 + turnNum * 1_000,
  });

  try {
    const started = await callAgent(
      provider,
      "start",
      { ask: "First prompt", bot: "pol", requestId: "req-turn-1" },
      { asker: ALICE, to: CITY },
    );
    const jobId = String(started.job);
    await runner.waitForJob(jobId);

    const receipt1 = await callAgent(provider, "receipt", { requestId: "req-turn-1" }, { asker: ALICE, to: CITY });
    expect(receipt1.found).toBe(true);
    expect(receipt1.job).toBe(jobId);
    expect(typeof receipt1.entryId).toBe("number");
    expect(Number(receipt1.entryId)).toBeGreaterThan(0);

    await callAgent(provider, "say", { job: jobId, text: "Second prompt", requestId: "req-turn-2" }, { asker: ALICE, to: CITY });
    await runner.waitForJob(jobId);
    const ckptsAfter2 = await callAgent(provider, "checkpoints", { job: jobId }, { asker: ALICE, to: CITY });
    const ckpt2Seq = Number(ckptsAfter2.checkpoints.at(-1)?.seq);
    expect(ckpt2Seq).toBeGreaterThan(0);

    await callAgent(
      provider,
      "say",
      { job: jobId, text: "Third prompt on original branch", requestId: "req-turn-3" },
      { asker: ALICE, to: CITY },
    );
    await runner.waitForJob(jobId);

    const fullView = await callAgent(provider, "view", { job: jobId, limit: 200 }, { asker: ALICE, to: CITY });
    expect(fullView.job).toBe(jobId);
    expect(typeof fullView.conversationId).toBe("number");
    expect(fullView.meta.state).toBe("done");
    expect(fullView.entries.length).toBeGreaterThanOrEqual(6);
    const allIds = fullView.entries.map((e) => Number(e.entryId));
    for (let i = 1; i < allIds.length; i++) {
      const prev = allIds[i - 1];
      if (prev === undefined) throw new Error("Missing previous entryId");
      expect(allIds[i]).toBeGreaterThan(prev);
    }
    expect(fullView.entries.find((e) => e.requestId === "req-turn-1")?.entryId).toBe(receipt1.entryId);

    const tailView = await callAgent(provider, "view", { job: jobId, limit: 3 }, { asker: ALICE, to: CITY });
    expect(tailView.entries).toHaveLength(3);
    expect(tailView.hasMoreBefore).toBe(true);
    expect(tailView.beforeEntryId).toBe(tailView.entries[0]?.entryId);

    const prevPage = await callAgent(
      provider,
      "entries",
      { job: jobId, beforeEntryId: Number(tailView.beforeEntryId), limit: 3 },
      { asker: ALICE, to: CITY },
    );
    expect(prevPage.entries).toHaveLength(3);
    expect(prevPage.hasMoreAfter).toBe(true);
    expect(Number(prevPage.entries.at(-1)?.entryId)).toBeLessThan(Number(tailView.entries[0]?.entryId));

    const fwdPage = await callAgent(
      provider,
      "entries",
      { job: jobId, afterEntryId: Number(prevPage.entries.at(-1)?.entryId), limit: 3 },
      { asker: ALICE, to: CITY },
    );
    expect(fwdPage.entries.map((e) => e.entryId)).toEqual(tailView.entries.map((e) => e.entryId));
    expect(fwdPage.hasMoreAfter).toBe(false);

    const fromResumed = await callAgent(
      provider,
      "view",
      { job: jobId, fromEntryId: Number(tailView.entries[0]?.entryId), limit: 3 },
      { asker: ALICE, to: CITY },
    );
    expect(fromResumed.entries.map((e) => e.entryId)).toEqual(tailView.entries.map((e) => e.entryId));

    const origConvId = Number(fullView.conversationId);
    const restored = await callAgent(
      provider,
      "restore",
      { job: jobId, seq: ckpt2Seq, ask: "Forked branch prompt", requestId: "req-fork-1" },
      { asker: ALICE, to: CITY },
    );
    expect(restored.restoredSeq).toBe(ckpt2Seq);
    await runner.waitForJob(jobId);

    const forkedView = await callAgent(provider, "view", { job: jobId, limit: 200 }, { asker: ALICE, to: CITY });
    expect(Number(forkedView.conversationId)).not.toBe(origConvId);
    const forkedTexts = forkedView.entries.map((e) => e.text ?? "");
    expect(forkedTexts.some((t) => t.includes("Forked branch prompt"))).toBe(true);
    expect(forkedTexts.some((t) => t.includes("Third prompt on original branch"))).toBe(false);
    expect(forkedTexts.some((t) => t.includes("Reply number 3"))).toBe(false);
    expect(forkedView.entries.some((e) => e.kind === "checkpoint" && asObject(JSON.parse(e.data ?? "{}"))?.restoredSeq === ckpt2Seq)).toBe(
      true,
    );
  } finally {
    runner.dispose();
    await store.close();
    storage.close();
  }
});

test("watches.view over HTTP zu-svc SSE streams chord/delta live.text patches, atomically clears live on commit, and works with streamAgentView", async () => {
  const dir = makeDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));

  let activeReq: AgentChatRequest | undefined;
  let markEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  let finishChat!: (answer: { text: string; model: string; tokens: number; cut: boolean }) => void;
  const chatDone = new Promise<{ text: string; model: string; tokens: number; cut: boolean }>((resolve) => {
    finishChat = resolve;
  });

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox: () => undefined, sandboxTimeoutMs: cfg.sandboxTimeoutMs })),
    keys: new KeyState("sk-sse-view"),
    completer: {
      provider: "Mock",
      model: "mock-sse",
      async chat(req) {
        activeReq = req;
        markEntered();
        return chatDone;
      },
    },
    meter,
    getSandbox: () => undefined,
    is: () => true,
    now: () => 1_700_000_000_000,
  });

  const services = new Services();
  services.load(CITY, provider);
  const handler = createHandler({
    storage,
    keys: staticKeys({ [ALICE]: [aliceSigner.pub] }),
    services,
  });

  try {
    const started = await provider.call("start", { ask: "Stream via view SSE", bot: "pol" }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);
    await entered;
    if (!activeReq?.onDelta) throw new Error("Expected onDelta callback");

    const authorization = await authorize(ALICE, ORIGIN, aliceSigner);
    const res = await handler(
      new Request(`${ORIGIN}/.well-known/zu-svc/agent/view`, {
        method: "POST",
        headers: {
          "content-type": "application/cbor",
          accept: "text/event-stream",
          authorization,
        },
        body: encode({ job: jobId, limit: 50 }).slice(),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    if (!res.body) throw new Error("Missing SSE body");

    const clientFrames: Array<{ state: string; liveText?: string; assistantCount: number }> = [];
    const clientAbort = new AbortController();
    const clientPromise = streamAgentView(
      {
        origin: ORIGIN,
        fetch: (input, init) => handler(new Request(input instanceof Request ? input : String(input), init)),
        statement: () => authorize(ALICE, ORIGIN, aliceSigner),
        lifetime: clientAbort.signal,
      },
      { job: jobId, limit: 50 },
      (snap) => {
        clientFrames.push({
          state: snap.meta.state,
          ...(snap.live?.text !== undefined ? { liveText: snap.live.text } : {}),
          assistantCount: snap.entries.filter((e) => e.kind === "assistant").length,
        });
      },
    );

    const reader = res.body.getReader();
    const sse = new SseDecoder();
    let revision: JsonValue | undefined;
    const rawOps: unknown[][] = [];
    const queued: Array<{ event: string | null; data: string }> = [];

    const readNextEvent = async () => {
      while (queued.length === 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error("SSE ended early");
        for (const ev of sse.push(value)) queued.push(ev);
      }
      const next = queued.shift();
      if (!next) throw new Error("Empty SSE event queue");
      return next;
    };

    const readSnap = async () => {
      const ev = await readNextEvent();
      if (ev.event === "end") return undefined;
      expect(ev.event).toBeNull();
      const ops = JSON.parse(ev.data) as unknown[];
      rawOps.push(ops);
      revision = apply<JsonValue>(revision, decoder().decode(ops));
      const snap = fromJson(revision);
      if (!isValueMap(snap)) throw new Error("Expected ValueMap");
      return snap;
    };

    const firstSnap = await readSnap();
    expect(firstSnap?.job).toBe(jobId);

    const tokens = ["Hello ", "from ", "native ", "view!"];
    let expected = "";
    const streamingOps: unknown[][] = [];
    for (const tok of tokens) {
      expected += tok;
      activeReq.onDelta(tok);
      let snap = await readSnap();
      while (snap && asObject(snap.live)?.text !== expected) {
        snap = await readSnap();
      }
      expect(asObject(snap?.live)?.phase).toBe("streaming");
      expect(asObject(snap?.live)?.text).toBe(expected);
      const lastOp = rawOps.at(-1);
      if (lastOp) streamingOps.push(lastOp);
    }

    for (const ops of streamingOps.slice(1)) {
      const paths = ops.map((op) => (Array.isArray(op) && Array.isArray(op[1]) ? op[1].join(".") : ""));
      expect(paths.some((p) => p === "live.text")).toBe(true);
      expect(paths.some((p) => p.startsWith("entries"))).toBe(false);
    }

    finishChat({ text: expected, model: "mock-sse", tokens: 20, cut: false });

    const postStreamSnaps: Array<{ state: string; liveText?: string; assistantTexts: string[] }> = [];
    for (;;) {
      const snap = await readSnap();
      if (!snap) break;
      const entries = (asArray(snap.entries) ?? []).map((e) => asObject(e)).filter((e) => e !== undefined);
      const assistantTexts = entries.filter((e) => e.kind === "assistant").map((e) => String(e.text ?? ""));
      const liveText = typeof asObject(snap.live)?.text === "string" ? String(asObject(snap.live)?.text) : undefined;
      expect(!(liveText !== undefined && assistantTexts.includes(expected))).toBe(true);
      postStreamSnaps.push({
        state: String(asObject(snap.meta)?.state ?? ""),
        ...(liveText !== undefined ? { liveText } : {}),
        assistantTexts,
      });
    }

    const finalFromClient = await clientPromise;
    expect(finalFromClient.meta.state).toBe("done");
    expect(finalFromClient.live).toBeUndefined();
    expect(finalFromClient.entries.some((e) => e.kind === "assistant" && e.text === expected)).toBe(true);
    expect(clientFrames.some((f) => f.liveText !== undefined && f.assistantCount > 0)).toBe(false);
    expect(postStreamSnaps.at(-1)?.state).toBe("done");
    expect(postStreamSnaps.at(-1)?.liveText).toBeUndefined();

    const watchedSnaps: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const watch = agentWatch(() => ({
        origin: ORIGIN,
        fetch: (input, init) => handler(new Request(input instanceof Request ? input : String(input), init)),
        statement: () => authorize(ALICE, ORIGIN, aliceSigner),
        lifetime: new AbortController().signal,
      }));
      watch(
        "view",
        { job: jobId, limit: 10 },
        (snap) => {
          watchedSnaps.push(String(asObject(snap.meta)?.state ?? ""));
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    expect(watchedSnaps).toEqual(["done"]);
    await runner.waitForJob(jobId);
  } finally {
    finishChat({ text: "", model: "mock-sse", tokens: 0, cut: false });
    runner.dispose();
    await store.close();
    storage.close();
  }
});

test("PolApprovalSignal sleeping ToolTask surfaces pending and question in watches.view and wakes cleanly", async () => {
  const dir = makeDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));

  let callCount = 0;
  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox: () => undefined, sandboxTimeoutMs: cfg.sandboxTimeoutMs })),
    keys: new KeyState("sk-approval-view"),
    completer: {
      provider: "Mock",
      model: "mock-approval",
      async chat() {
        callCount += 1;
        if (callCount === 1) {
          return {
            text: "",
            model: "mock-approval",
            tokens: 10,
            cut: false,
            calls: [
              {
                id: "ask_1",
                type: "function",
                function: {
                  name: "ask_owner",
                  arguments: JSON.stringify({ prompt: "Deploy preview?", options: ["Yes", "No"] }),
                },
              },
            ],
          };
        }
        return { text: "Proceeding with Yes.", model: "mock-approval", tokens: 10, cut: false };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: () => true,
    now: () => 1_700_000_000_000,
  });

  const services = new Services();
  services.load(CITY, provider);
  const handler = createHandler({
    storage,
    keys: staticKeys({ [ALICE]: [aliceSigner.pub] }),
    services,
  });

  try {
    const started = await provider.call("start", { ask: "Check before deploying", bot: "pol" }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);

    const parkedSnap = await streamAgentView(
      {
        origin: ORIGIN,
        fetch: (input, init) => handler(new Request(input instanceof Request ? input : String(input), init)),
        statement: () => authorize(ALICE, ORIGIN, aliceSigner),
        lifetime: new AbortController().signal,
        stopAtApproval: true,
      },
      { job: jobId, limit: 50 },
      () => undefined,
    );

    expect(parkedSnap.meta.state).toBe("waiting_approval");
    expect(parkedSnap.pending?.tool).toBe("ask_owner");
    expect(parkedSnap.question).toEqual({
      callId: parkedSnap.pending?.callId,
      prompt: "Deploy preview?",
      options: ["Yes", "No"],
    });

    const fullWatchAbort = new AbortController();
    const seenStates: string[] = [];
    const resumedPromise = streamAgentView(
      {
        origin: ORIGIN,
        fetch: (input, init) => handler(new Request(input instanceof Request ? input : String(input), init)),
        statement: () => authorize(ALICE, ORIGIN, aliceSigner),
        lifetime: fullWatchAbort.signal,
      },
      { job: jobId, limit: 50 },
      (snap) => {
        seenStates.push(snap.meta.state);
      },
    );

    await provider.call(
      "approve",
      {
        job: jobId,
        callId: String(parkedSnap.pending?.callId),
        allow: true,
        input: JSON.stringify({ answer: "Yes" }),
        requestId: "req-approve-1",
      },
      { asker: ALICE, to: CITY },
    );

    const finalSnap = await resumedPromise;
    await runner.waitForJob(jobId);

    expect(finalSnap.meta.state).toBe("done");
    expect(finalSnap.pending).toBeUndefined();
    expect(finalSnap.question).toBeUndefined();
    expect(seenStates).toContain("waiting_approval");
    expect(finalSnap.entries.some((e) => e.kind === "approval" && e.requestId === "req-approve-1")).toBe(true);
    expect(finalSnap.entries.some((e) => e.kind === "assistant" && e.text === "Proceeding with Yes.")).toBe(true);

    const apprReceipt = await provider.call("receipt", { requestId: "req-approve-1" }, { asker: ALICE, to: CITY });
    expect(apprReceipt.found).toBe(true);
    expect(typeof apprReceipt.entryId).toBe("number");
  } finally {
    runner.dispose();
    await store.close();
    storage.close();
  }
});

test("Rakazo ToolResultRecovery bounds and redacts ls/codemode/tool outputs and splitToolHistory strips raw payloads and secrets for owners and delegated passes", async () => {
  const dir = makeDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));
  const secretKey = "sk-super-secret-runtime-key-987654321";

  let step = 0;
  const bigLine = `LEAKED=${secretKey} ${"A".repeat(40_000)}`;
  const customTool = {
    name: "big_dump",
    description: "Returns huge raw text with secret",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { raw: bigLine, apiKey: "secret-json-value", ok: true };
    },
  };

  const tools = new ToolRegistry([
    ...createBuiltinTools({ storage, store, getSandbox: () => undefined, sandboxTimeoutMs: cfg.sandboxTimeoutMs }),
    customTool,
  ]);

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    tools,
    keys: new KeyState(secretKey),
    completer: {
      provider: "Mock",
      model: "mock-split",
      async chat() {
        step += 1;
        if (step === 1) {
          return {
            text: "",
            thinking: [{ type: "thinking", thinking: "SUPER PRIVATE CHAIN OF THOUGHT" }],
            model: "mock-split",
            tokens: 15,
            cut: false,
            calls: [
              { id: "c_dump", type: "function", function: { name: "big_dump", arguments: "{}" } },
              {
                id: "c_code",
                type: "function",
                function: {
                  name: "codemode",
                  arguments: JSON.stringify({ code: `return "${secretKey} " + "X".repeat(35000);` }),
                },
              },
            ],
          };
        }
        return {
          text: "All done safely.",
          thinking: [{ type: "thinking", thinking: "HIDDEN REASONING" }],
          model: "mock-split",
          tokens: 10,
          cut: false,
        };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: () => true,
    now: () => 1_700_000_000_000,
  });

  try {
    const started = await callAgent(provider, "start", { ask: "Run big dump and codemode", bot: "pol" }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);
    await runner.waitForJob(jobId);

    const view = await callAgent(provider, "view", { job: jobId, limit: 100 }, { asker: ALICE, to: CITY });
    const wireJson = JSON.stringify(view);
    expect(wireJson).not.toContain(secretKey);
    expect(wireJson).not.toContain("secret-json-value");
    expect(wireJson).not.toContain("SUPER PRIVATE CHAIN OF THOUGHT");
    expect(wireJson).not.toContain("HIDDEN REASONING");
    expect(wireJson).not.toContain("A".repeat(200));
    expect(wireJson).not.toContain("X".repeat(200));

    const dumpResult = view.entries.find((e) => e.kind === "tool_result" && e.callId === "c_dump");
    expect(dumpResult).toBeDefined();
    expect(dumpResult?.data).toBeUndefined();

    const codeResult = view.entries.find((e) => e.kind === "tool_result" && e.callId === "c_code");
    expect(codeResult).toBeDefined();
    expect(codeResult?.data).toBeUndefined();

    const durableStorage = await store.openDurableStorage();
    const convId = view.conversationId as ConversationId;
    const rawPage = await durableStorage.scanEntries({ conversationId: convId, order: "ascending" }, 200, undefined, BACKGROUND_CONTEXT);
    const rawToolResults = rawPage.items.filter((e) => ToolResultEntry.is(e));
    expect(rawToolResults.length).toBeGreaterThanOrEqual(2);
    for (const raw of rawToolResults) {
      const serialized = JSON.stringify(raw);
      expect(serialized).not.toContain(secretKey);
      expect(serialized).not.toContain("secret-json-value");
      expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(24 * 1024);
    }

    const syntheticEntries = [
      {
        id: 10 as EntryId,
        conversationId: convId,
        kind: AssistantEntry.kind,
        model: [
          {
            role: "assistant" as const,
            api: "openai-completions" as const,
            provider: "mock",
            model: "m",
            stopReason: "toolUse" as const,
            timestamp: 100,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            content: [
              { type: "thinking" as const, thinking: "NEVER EXPOSE THINKING" },
              { type: "toolCall" as const, id: "call_tr", name: "archive_transcribe", arguments: { item: "x" } },
              { type: "toolCall" as const, id: "call_tl", name: "archive_translate", arguments: { item: "y" } },
              {
                type: "toolCall" as const,
                id: "call_mem",
                name: "personal_memory",
                arguments: { action: "save", text: "My private diary secret" },
              },
              { type: "toolCall" as const, id: "call_ls", name: "ls", arguments: { path: "." } },
            ],
          },
        ],
      },
      {
        id: 11 as EntryId,
        conversationId: convId,
        kind: ToolResultEntry.kind,
        data: { diagnostics: [] },
        model: [
          {
            role: "toolResult" as const,
            toolCallId: "call_tr",
            toolName: "archive_transcribe",
            isError: false,
            timestamp: 101,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ receipt: { id: "a".repeat(64), job: jobId }, transcript: "HUGE RAW TRANSCRIPT" }),
              },
              { type: "image" as const, mimeType: "image/png", data: "BASE64_IMAGE_PAYLOAD_SECRET" },
            ],
          },
        ],
      },
      {
        id: 12 as EntryId,
        conversationId: convId,
        kind: ToolResultEntry.kind,
        data: { diagnostics: [] },
        model: [
          {
            role: "toolResult" as const,
            toolCallId: "call_tl",
            toolName: "archive_translate",
            isError: false,
            timestamp: 102,
            content: [
              { type: "text" as const, text: JSON.stringify({ receipt: { id: "b".repeat(64), job: jobId }, rawBody: "HUGE TRANSLATION" }) },
            ],
          },
        ],
      },
      {
        id: 13 as EntryId,
        conversationId: convId,
        kind: ToolResultEntry.kind,
        data: { diagnostics: [] },
        model: [
          {
            role: "toolResult" as const,
            toolCallId: "call_mem",
            toolName: "personal_memory",
            isError: false,
            timestamp: 103,
            content: [{ type: "text" as const, text: JSON.stringify({ ok: true, action: "save", text: "My private diary secret" }) }],
          },
        ],
      },
      {
        id: 14 as EntryId,
        conversationId: convId,
        kind: ToolResultEntry.kind,
        data: { diagnostics: [] },
        model: [
          {
            role: "toolResult" as const,
            toolCallId: "call_ls",
            toolName: "ls",
            isError: false,
            timestamp: 104,
            content: [{ type: "text" as const, text: "file1.txt\nfile2.txt\nsecret-listing" }],
          },
        ],
      },
    ];

    const ownerProjected = projectEntriesForClient(syntheticEntries, {
      delegated: false,
      isOwner: true,
      direct: true,
      fallbackAt: 100,
    });
    const ownerWire = JSON.stringify(ownerProjected.entries);
    expect(ownerWire).not.toContain("NEVER EXPOSE THINKING");
    expect(ownerWire).not.toContain("BASE64_IMAGE_PAYLOAD_SECRET");
    expect(ownerWire).not.toContain("HUGE RAW TRANSCRIPT");
    expect(ownerWire).not.toContain("HUGE TRANSLATION");
    expect(ownerWire).not.toContain("My private diary secret");
    expect(ownerWire).not.toContain("secret-listing");
    expect(JSON.parse(ownerProjected.entries.find((e) => e.kind === "tool_result" && e.callId === "call_tr")?.data ?? "{}")).toEqual({
      receipt: { id: "a".repeat(64), job: jobId },
    });
    expect(JSON.parse(ownerProjected.entries.find((e) => e.kind === "tool_result" && e.callId === "call_tl")?.data ?? "{}")).toEqual({
      receipt: { id: "b".repeat(64), job: jobId },
    });
    expect(JSON.parse(ownerProjected.entries.find((e) => e.kind === "tool_result" && e.callId === "call_mem")?.data ?? "{}")).toEqual({
      ok: true,
      action: "save",
    });
    expect(ownerProjected.entries.find((e) => e.kind === "tool_result" && e.callId === "call_ls")?.data).toBeUndefined();

    const delegatedProjected = projectEntriesForClient(syntheticEntries, {
      delegated: true,
      isOwner: false,
      direct: false,
      fallbackAt: 100,
    });
    for (const entry of delegatedProjected.entries) {
      expect(entry.data).toBe("{}");
    }

    const passBody = {
      who: "did:key:z6MkPassHolder",
      can: ["agent/*"],
      end: 1_900_000_000_000,
    };
    const passHeader = await signRecord(
      { by: CITY, to: CITY, type: CAP_GRANT_TYPE, key: "bot-pass", at: 1_700_000_000_000, prev: [], body: bodyCid(passBody) },
      citySignerKey,
    );
    const passCid = recordCid(passHeader).toString();
    storage.write(() => {
      storage.catalog.add(recordCid(passHeader), encode(passHeader), passHeader, false);
      storage.catalog.putBody(CITY, bodyCid(passBody), encode(passBody));
    }, 1_700_000_000_000);

    const passCtx = { asker: CITY, holder: "did:key:z6MkPassHolder", cap: passCid, to: CITY };
    const passJob = await callAgent(provider, "start", { ask: "Delegated task", owner: CITY }, passCtx);
    await runner.waitForJob(String(passJob.job));
    const passView = await callAgent(provider, "view", { job: String(passJob.job) }, passCtx);
    for (const entry of passView.entries) {
      if (entry.kind === "tool_call" || entry.kind === "tool_result" || entry.kind === "checkpoint") {
        expect(entry.data).toBe("{}");
      }
    }
    await expect(provider.call("view", { job: jobId }, passCtx)).rejects.toThrow();
  } finally {
    runner.dispose();
    await store.close();
    storage.close();
  }
});

test("recapProvenance records triggerJson and flips verified to true on verified done settlement", async () => {
  const dir = makeDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));

  let markEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  let finishRecap!: () => void;
  const recapReady = new Promise<void>((resolve) => {
    finishRecap = resolve;
  });

  let recapStep = 0;
  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox: () => undefined, sandboxTimeoutMs: cfg.sandboxTimeoutMs })),
    keys: new KeyState("sk-recap-prov"),
    completer: {
      provider: "Mock",
      model: "mock-recap",
      async chat(req) {
        const system = req.messages[0]?.content ?? "";
        if (system.includes("Review this illustrated event draft")) {
          return { text: JSON.stringify({ verdict: "pass", issues: [] }), model: "mock-recap", tokens: 5, cut: false };
        }
        recapStep += 1;
        if (recapStep === 1) {
          markEntered();
          await recapReady;
          return {
            text: "",
            model: "mock-recap",
            tokens: 15,
            cut: false,
            calls: [
              {
                id: "call_draft_en",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "post_article",
                    title: "Zuzalu Governance Panel",
                    summary: "Key takeaways from the governance panel.",
                    body: {
                      lang: "en",
                      lead: "Residents gathered to compare local-first governance tools.",
                      blocks: [
                        {
                          kind: "paragraph",
                          text: "Speakers emphasized transparent decision records and small-group accountability.",
                        },
                      ],
                    },
                  }),
                },
              },
            ],
          };
        }
        return { text: "The article draft is ready for review.", model: "mock-recap", tokens: 20, cut: false };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: () => true,
    now: () => 1_700_000_000_000,
  });

  try {
    const nowMs = 1_700_000_000_000;
    const writeBlob = (bytes: Uint8Array) => {
      const cid = Cid.of(RAW, bytes);
      const target = join(dir, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
      mkdirSync(dirname(target), { recursive: true });
      const tmp = `${target}.tmp`;
      writeFileSync(tmp, bytes);
      renameSync(tmp, target);
      return { cid: cid.toString(), size: bytes.byteLength };
    };
    const resolver = staticKeys({ [CITY]: [citySignerKey.pub], [ALICE]: [aliceSigner.pub] });
    const putRec = async (
      by: string,
      signer: ReturnType<typeof secretKeySigner>,
      type: string,
      key: string,
      body: ValueMap,
      at: number,
    ) => {
      const bCid = bodyCid(body);
      const signed = await signRecord({ by, to: CITY, type, key, at, prev: [], body: bCid }, signer);
      const res = await deliver({ storage, keys: resolver }, { recs: [signed], blocks: { [bCid.toString()]: body } });
      expect(res[recordCid(signed).toString()]).toBe("ok");
    };
    const eventRef = `${ALICE}~panel-1`;
    const audio = writeBlob(SAMPLE_M4A);
    const tr = writeBlob(transcriptBytes({ segs: [{ t: 0, d: 8_000, sp: "1", text: "Zuzalu governance discussion." }] }));
    await putRec(
      ALICE,
      aliceSigner,
      "ev/event",
      "panel-1",
      { title: "Zuzalu Governance Panel", about: "", place: "Hall", start: nowMs - 10_000, end: nowMs - 2_000 },
      nowMs - 1_000,
    );
    await putRec(
      CITY,
      citySignerKey,
      "tape/take",
      "panel-take-1",
      {
        event: eventRef,
        title: "Zuzalu Governance Panel",
        start: nowMs - 10_000,
        end: nowMs - 2_000,
        text: { file: tr.cid, size: tr.size },
        parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 8_000, t0: 0, lv: "5" }],
      },
      nowMs - 500,
    );
    const prepared = await nextRecap({
      city: CITY,
      storage,
      now: nowMs,
      is: () => true,
      history: [],
      manual: true,
      review: true,
      since: 0,
      delay: 0,
      event: eventRef,
    });
    if (!prepared || "status" in prepared) throw new Error("Expected prepared recap source");

    const triggerPayload = {
      name: "Event Recap",
      triggerKind: "event",
      manual: true,
      cityEditorial: false,
      eventTitle: "Zuzalu Governance Panel",
      eventPath: "/events/zuzalu-panel",
      recap: prepared.source,
    };
    const started = runner.start(
      ALICE,
      {
        ask: "Draft recap",
        bot: "editor",
        role: "editor",
        profile: "writing",
        owner: ALICE,
      },
      {
        kind: "routine",
        eventPayload: triggerPayload,
        incrementUnreadOnDone: false,
      },
    );
    await store.persist();
    await entered;

    const midView = await callAgent(provider, "view", { job: started.job, limit: 1 }, { asker: ALICE, to: CITY });
    expect(midView.recapProvenance).toBeDefined();
    expect(midView.recapProvenance?.verified).toBe(false);
    expect(midView.recapProvenance?.cityEditorial).toBeUndefined();
    expect(midView.recapProvenance?.manual).toBe(true);
    expect(midView.recapProvenance?.eventTitle).toBe("Zuzalu Governance Panel");
    expect(midView.recapProvenance?.eventPath).toBe("/events/zuzalu-panel");
    expect(JSON.parse(midView.recapProvenance?.triggerJson ?? "{}")).toMatchObject({
      manual: true,
      eventTitle: "Zuzalu Governance Panel",
    });

    finishRecap();
    await runner.waitForJob(started.job);

    const doneView = await callAgent(provider, "view", { job: started.job, limit: 20 }, { asker: ALICE, to: CITY });
    expect(doneView.meta.state).toBe("done");
    expect(doneView.deliverables?.length).toBeGreaterThanOrEqual(1);
    expect(doneView.entries.some((e) => e.kind === "deliverable")).toBe(true);
    expect(doneView.recapProvenance?.verified).toBe(true);
    expect(doneView.recapProvenance?.triggerJson).toBe(midView.recapProvenance?.triggerJson);

    const harness = runner.ensureHarness();
    const metaDoc = await harness.snapshot(PolSessionMetaDoc, doneView.conversationId as ConversationId, BACKGROUND_CONTEXT);
    expect(metaDoc?.recapProvenance?.verified).toBe(true);
    expect(metaDoc?.recapProvenance?.eventTitle).toBe("Zuzalu Governance Panel");

    const editorialProv = buildRecapProvenance(
      JSON.stringify({
        cityEditorial: true,
        manual: false,
        eventTitle: "City Editorial Talk",
        eventPath: "/events/city-talk",
        waitingFor: { event: "evt_002", status: "missing_recording" },
      }),
      false,
    );
    expect(editorialProv).toMatchObject({
      cityEditorial: true,
      manual: false,
      verified: false,
      eventTitle: "City Editorial Talk",
      eventPath: "/events/city-talk",
    });
    expect(JSON.parse(editorialProv?.waitingFor ?? "{}")).toEqual({ event: "evt_002", status: "missing_recording" });
  } finally {
    finishRecap();
    runner.dispose();
    await store.close();
    storage.close();
  }
});

test("native display-only entry markers round-trip through projectEntriesForClient", () => {
  const convId = 1 as ConversationId;
  const entries = [
    {
      id: 1 as EntryId,
      conversationId: convId,
      kind: PolUserEntry.kind,
      data: { turn: "tsk_1", requestId: "r1", visibleText: "Hello", inChat: true },
      model: [{ role: "user" as const, content: "Hello", timestamp: 100 }],
    },
    {
      id: 2 as EntryId,
      conversationId: convId,
      kind: PolApprovalEntry.kind,
      data: { phase: "req", callId: "c1", tool: "ask_owner", input: JSON.stringify({ prompt: "Ok?" }), at: 101 },
    },
    {
      id: 3 as EntryId,
      conversationId: convId,
      kind: PolApprovalEntry.kind,
      data: { phase: "res", callId: "c1", tool: "ask_owner", allow: true, answer: "Yes", requestId: "r2", at: 102 },
    },
    {
      id: 4 as EntryId,
      conversationId: convId,
      kind: PolCheckpointEntry.kind,
      data: { seq: 1, label: "Saved", bytes: 512, at: 103 },
    },
    {
      id: 5 as EntryId,
      conversationId: convId,
      kind: PolStatusEntry.kind,
      data: { state: "done", verified: true, stitchedText: "Joined reply.", steps: 2, tokens: 40, at: 104 },
    },
  ];
  const { entries: projected } = projectEntriesForClient(entries, {
    delegated: false,
    isOwner: true,
    direct: true,
    inChat: true,
    fallbackAt: 100,
  });
  expect(projected.map((e) => e.kind)).toEqual(["user", "question", "approval", "checkpoint", "status"]);
  expect(projected[0]?.requestId).toBe("r1");
  expect(projected[2]?.requestId).toBe("r2");
  expect(projected[4]?.text).toBe("Joined reply.");
  expect(JSON.parse(projected[4]?.data ?? "{}")).toMatchObject({ state: "done", verified: true, stitchedText: "Joined reply." });
});
