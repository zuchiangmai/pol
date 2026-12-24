import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { apply, decoder, type JsonValue } from "@earendil-works/chord/delta";
import { SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import { AssistantEntry, type ConversationId, ToolResultEntry } from "@earendil-works/pi-durable";
import { createHandler, Services, Storage, staticKeys } from "@pol/host";
import { asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { authorize, encode, fromHex, fromJson, isValueMap, secretKeySigner } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { PolUserEntry } from "../src/pi-extensions.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const ORIGIN = "http://127.0.0.1";
const aliceSigner = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const EVENT_COUNT = 200;
const FRAME_COUNT = 100;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test("native watches.view streams 100 incremental live frames over SSE with zero job clones on a 200-entry job", async () => {
  const TOOL_PAYLOAD_CHARS = 4_096;
  const rawBlob = "empirical-tool-payload-".repeat(Math.ceil(TOOL_PAYLOAD_CHARS / 23)).slice(0, TOOL_PAYLOAD_CHARS);
  const dir = mkdtempSync(join(tmpdir(), "pol-bench-view-"));
  tempDirs.push(dir);
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));
  const getSandbox = () => undefined;

  let activeReq: AgentChatRequest | undefined;
  let markEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  let finishChat!: (answer: { text: string; model: string; tokens: number; cut: boolean }) => void;
  const chatDone = new Promise<{ text: string; model: string; tokens: number; cut: boolean }>((resolve) => {
    finishChat = resolve;
  });

  const { provider: baseProvider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(dir),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: cfg.sandboxTimeoutMs })),
    keys: new KeyState("sk-bench-view"),
    completer: {
      provider: "Mock",
      model: "bench",
      async chat(req) {
        activeReq = req;
        markEntered();
        return chatDone;
      },
    },
    meter,
    getSandbox,
    is: (_did, who) => who === "anyone" || who === "resident" || who === "coordinator",
    now: () => 1_700_000_000_000,
  });

  const services = new Services();
  services.load(CITY, baseProvider);
  const handler = createHandler({
    storage,
    keys: staticKeys({ [ALICE]: [aliceSigner.pub] }),
    services,
  });

  const realStructuredClone = globalThis.structuredClone;
  let jobCloneCount = 0;
  let countingClones = false;

  try {
    const started = await baseProvider.call("start", { ask: "Native stream benchmark", bot: "demos" }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);
    await entered;
    if (!activeReq?.onDelta) throw new Error("Expected streaming onDelta callback");

    const job = store.peekJob(jobId);
    const convId = job?.conversationId as ConversationId | undefined;
    if (convId === undefined) throw new Error("Expected bound conversationId");
    const harness = runner.ensureHarness();

    await harness.commit(async (tx) => {
      for (let i = 0; i < EVENT_COUNT; i++) {
        const seqIndex = i + 1;
        const at = 1_700_000_000_000 + seqIndex * 100;
        if (i % 4 === 0) {
          const callId = `call_${seqIndex}`;
          await tx.appendEntry(AssistantEntry, convId, {
            model: [
              {
                role: "assistant",
                api: "openai-completions",
                provider: "mock",
                model: "bench",
                stopReason: "toolUse",
                timestamp: at,
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                content: [{ type: "toolCall", id: callId, name: "read", arguments: { path: `/workspace/doc-${seqIndex}.md` } }],
              },
            ],
          });
        } else if (i % 4 === 1) {
          const callId = `call_${seqIndex - 1}`;
          await tx.appendEntry(ToolResultEntry, convId, {
            data: { diagnostics: [] },
            model: [
              {
                role: "toolResult",
                toolCallId: callId,
                toolName: "read",
                isError: false,
                timestamp: at,
                content: [{ type: "text", text: JSON.stringify({ content: rawBlob }) }],
              },
            ],
          });
        } else if (i % 4 === 2) {
          const text = `Summary paragraph for round ${seqIndex}.`;
          await tx.appendEntry(AssistantEntry, convId, {
            model: [
              {
                role: "assistant",
                api: "openai-completions",
                provider: "mock",
                model: "bench",
                stopReason: "stop",
                timestamp: at,
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                content: [{ type: "text", text }],
              },
            ],
          });
        } else {
          const text = `Continue investigating item ${seqIndex}.`;
          await tx.appendEntry(PolUserEntry, convId, {
            data: { visibleText: text },
            model: [{ role: "user", content: text, timestamp: at }],
          });
        }
      }
    }, BACKGROUND_CONTEXT);
    await store.persist();

    globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => {
      if (countingClones && value && typeof value === "object" && "id" in value && (value as { id?: unknown }).id === jobId) {
        jobCloneCount += 1;
      }
      return realStructuredClone(value, options);
    }) as typeof structuredClone;

    const authorization = await authorize(ALICE, ORIGIN, aliceSigner);
    countingClones = true;
    const startTotal = performance.now();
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
    if (!res.body) throw new Error("Missing SSE body");

    const reader = res.body.getReader();
    const sse = new SseDecoder();
    let revision: JsonValue | undefined;
    let totalWireBytes = 0;
    const queued: Array<{ event: string | null; data: string }> = [];

    const readNextEvent = async () => {
      while (queued.length === 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error("SSE ended early");
        totalWireBytes += value.byteLength;
        for (const ev of sse.push(value)) queued.push(ev);
      }
      const next = queued.shift();
      if (!next) throw new Error("Empty SSE event queue");
      return next;
    };

    const readNextSnap = async () => {
      const ev = await readNextEvent();
      if (ev.event === "end") return undefined;
      expect(ev.event).toBeNull();
      const ops = JSON.parse(ev.data) as unknown[];
      revision = apply<JsonValue>(revision, decoder().decode(ops));
      const snap = fromJson(revision);
      if (!isValueMap(snap)) throw new Error("Expected ValueMap");
      return snap;
    };

    const initialSnap = await readNextSnap();
    expect(initialSnap?.job).toBe(jobId);
    const initialEntries = Array.isArray(initialSnap?.entries) ? initialSnap.entries.length : 0;
    expect(initialEntries).toBe(50);
    expect(initialSnap?.hasMoreBefore).toBe(true);
    const initialWireBytes = totalWireBytes;

    let expectedDraft = "";
    for (let i = 1; i <= FRAME_COUNT; i++) {
      const token = `tok${i} `;
      expectedDraft += token;
      activeReq.onDelta(token);
      let snap = await readNextSnap();
      while (snap && asObject(snap.live)?.text !== expectedDraft) snap = await readNextSnap();
      expect(asObject(snap?.live)?.text).toBe(expectedDraft);
    }
    const streamFrameBytes = totalWireBytes - initialWireBytes;
    const streamClones = jobCloneCount;

    finishChat({ text: expectedDraft, model: "bench", tokens: FRAME_COUNT, cut: false });
    for (;;) {
      const snap = await readNextSnap();
      if (!snap) break;
    }
    const elapsedMs = performance.now() - startTotal;
    countingClones = false;
    await runner.waitForJob(jobId);

    const metrics = {
      initialEntries,
      initialWireBytes,
      streamFrameBytes,
      totalWireBytes,
      streamClones,
      totalClones: jobCloneCount,
      elapsedMs: Number(elapsedMs.toFixed(2)),
    };
    console.log(JSON.stringify({ bench: "svc-agent:native-view-stream", ...metrics }));

    expect(metrics.initialEntries).toBe(50);
    expect(metrics.streamClones).toBe(0);
    expect(metrics.initialWireBytes).toBeLessThan(20_000);
    expect(metrics.streamFrameBytes).toBeGreaterThan(0);
  } finally {
    globalThis.structuredClone = realStructuredClone;
    finishChat({ text: "", model: "bench", tokens: 0, cut: false });
    runner.dispose();
    await store.close();
    storage.close();
  }
}, 30_000);
