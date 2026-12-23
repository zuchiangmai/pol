import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, decoder, type JsonValue } from "@earendil-works/chord/delta";
import { SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import { createHandler, type Provider, Services, Storage, staticKeys } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { authorize, encode, fromHex, fromJson, isValueMap, secretKeySigner } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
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

test("trunk baseline: streams 100 incremental draftText frames over SSE on a 200-event job", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-view-stream-bench-"));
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
    keys: new KeyState("sk-bench"),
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

  let pendingReadStart: number | undefined;
  let readJobTotalMs = 0;
  let yieldedFrames = 0;

  const baseWatchGet = baseProvider.watches?.get;
  if (!baseWatchGet) throw new Error("agent provider missing watches.get");

  const timedProvider: Provider = {
    description: baseProvider.description,
    ...(baseProvider.allows ? { allows: baseProvider.allows } : {}),
    ...(baseProvider.wards ? { wards: baseProvider.wards } : {}),
    call: (call, input, ctx) => baseProvider.call(call, input, ctx),
    watches: {
      ...baseProvider.watches,
      async *get(input, ctx, signal) {
        const iter = baseWatchGet(input, ctx, signal)[Symbol.asyncIterator]();
        for (;;) {
          if (yieldedFrames === 0 && pendingReadStart === undefined) {
            pendingReadStart = performance.now();
          }
          const step = await iter.next();
          if (pendingReadStart !== undefined) {
            readJobTotalMs += performance.now() - pendingReadStart;
            pendingReadStart = undefined;
          }
          if (step.done) break;
          yieldedFrames += 1;
          yield step.value;
        }
      },
    },
  };

  const services = new Services();
  services.load(CITY, timedProvider);
  const handler = createHandler({
    storage,
    keys: staticKeys({ [ALICE]: [aliceSigner.pub] }),
    services,
  });

  try {
    const started = await baseProvider.call("start", { ask: "Stream benchmark baseline", bot: "pol" }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);
    await entered;
    if (!activeReq?.onDelta) throw new Error("Expected streaming onDelta callback");

    const existingCount = store.eventsAfter(jobId, 0).length;
    const remaining = EVENT_COUNT - existingCount;
    for (let i = 0; i < remaining; i++) {
      const seqIndex = existingCount + i + 1;
      const at = 1_700_000_000_000 + seqIndex * 100;
      if (i === remaining - 1) {
        store.appendEvent(jobId, "user", { text: `Follow-up question ${seqIndex}` }, at);
      } else if (i % 4 === 0) {
        store.appendEvent(
          jobId,
          "tool_call",
          { callId: `call_${seqIndex}`, tool: "web_search", input: { query: `zuzalu topic ${seqIndex}` } },
          at,
        );
      } else if (i % 4 === 1) {
        store.appendEvent(
          jobId,
          "tool_result",
          {
            callId: `call_${seqIndex - 1}`,
            tool: "web_search",
            result: {
              results: [
                {
                  url: `https://example.org/topic-${seqIndex}`,
                  title: `Topic ${seqIndex}`,
                  snippet: `Empirical findings from session ${seqIndex}.`,
                },
              ],
            },
          },
          at,
        );
      } else if (i % 4 === 2) {
        store.appendEvent(jobId, "assistant", { text: `Summary paragraph for round ${seqIndex}.` }, at);
      } else {
        store.appendEvent(jobId, "user", { text: `Continue investigating item ${seqIndex}.` }, at);
      }
    }
    expect(store.eventsAfter(jobId, 0)).toHaveLength(EVENT_COUNT);

    const authorization = await authorize(ALICE, ORIGIN, aliceSigner);
    const res = await handler(
      new Request(`${ORIGIN}/.well-known/zu-svc/agent/get`, {
        method: "POST",
        headers: {
          "content-type": "application/cbor",
          accept: "text/event-stream",
          authorization,
        },
        body: encode({ job: jobId, after: 0 }).slice(),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    if (!res.body) throw new Error("Missing SSE body");

    const reader = res.body.getReader();
    const sse = new SseDecoder();
    let revision: JsonValue | undefined;
    let totalWireBytes = 0;
    const queued: { event: string | null; data: string }[] = [];

    const readNextEvent = async (): Promise<{ event: string | null; data: string }> => {
      while (queued.length === 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error("SSE stream closed prematurely");
        totalWireBytes += value.byteLength;
        for (const ev of sse.push(value)) queued.push(ev);
      }
      const next = queued.shift();
      if (!next) throw new Error("Empty SSE event queue");
      return next;
    };

    const readNextSnapshot = async () => {
      const ev = await readNextEvent();
      expect(ev.event).toBeNull();
      const ops: unknown = JSON.parse(ev.data);
      if (!Array.isArray(ops)) throw new Error("Expected chord delta array");
      revision = apply<JsonValue>(revision, decoder().decode(ops));
      const snap = fromJson(revision);
      if (!isValueMap(snap)) throw new Error("Expected ValueMap snapshot");
      return snap;
    };

    const initialSnap = await readNextSnapshot();
    expect(initialSnap.job).toBe(jobId);
    expect(initialSnap.state).toBe("running");
    expect(Array.isArray(initialSnap.events) ? initialSnap.events.length : 0).toBe(EVENT_COUNT);

    let expectedDraft = "";
    let observedFrames = 0;
    for (let i = 1; i <= FRAME_COUNT; i++) {
      const token = `tok${i} `;
      expectedDraft += token;
      pendingReadStart = performance.now();
      activeReq.onDelta(token);
      const snap = await readNextSnapshot();
      expect(snap.state).toBe("running");
      expect(snap.draftText).toBe(expectedDraft);
      expect(Array.isArray(snap.events) ? snap.events.length : 0).toBe(0);
      observedFrames += 1;
    }

    finishChat({ text: expectedDraft, model: "bench", tokens: FRAME_COUNT, cut: false });
    let finalSnap = initialSnap;
    for (;;) {
      const ev = await readNextEvent();
      if (ev.event === "end") break;
      expect(ev.event).toBeNull();
      const ops: unknown = JSON.parse(ev.data);
      if (!Array.isArray(ops)) throw new Error("Expected chord delta array");
      revision = apply<JsonValue>(revision, decoder().decode(ops));
      const snap = fromJson(revision);
      if (!isValueMap(snap)) throw new Error("Expected ValueMap snapshot");
      finalSnap = snap;
    }
    expect(finalSnap.state).toBe("done");
    expect(finalSnap.text).toBe(expectedDraft.trim());
    expect(finalSnap.draftText).toBeUndefined();
    await runner.waitForJob(jobId);

    const metrics = {
      events: EVENT_COUNT,
      frames: observedFrames,
      totalWireBytes,
      readJobTotalMs: Number(readJobTotalMs.toFixed(2)),
    };
    console.log(JSON.stringify({ bench: "svc-agent:view-stream", ...metrics }));

    expect(metrics.events).toBe(EVENT_COUNT);
    expect(metrics.frames).toBe(FRAME_COUNT);
    expect(metrics.totalWireBytes).toBeGreaterThan(0);
    expect(Number.isFinite(metrics.readJobTotalMs) && metrics.readJobTotalMs >= 0).toBe(true);
  } finally {
    finishChat({ text: "", model: "bench", tokens: 0, cut: false });
    runner.dispose();
    await store.close();
    storage.close();
  }
});
