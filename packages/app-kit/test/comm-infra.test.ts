import { evaluateBundle } from "@pol/boot/sandbox";
import type { AppData } from "@pol/contract/app";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import {
  type AppContext,
  cell,
  classifyServiceFailure,
  createOutboxIdempotencyStore,
  createReliableOutbox,
  createServiceClient,
  createStreamSubscription,
  DEFAULT_OUTBOX_TTL_MS,
  defineCommands,
  deliveryStatusCopy,
  formatOutboxScope,
  isServiceScopeChangedError,
  MAX_OUTBOX_ENTRY_BYTES,
  newRequestId,
  normalizeStreamEvents,
  type OutboxEntry,
  type ServiceClientCitySlice,
  ServiceClientError,
  type ServiceDirectorySnapshot,
  type ServiceReadinessState,
  ServiceScopeChangedError,
  type StreamApplyInfo,
  s,
} from "../src/index.ts";
import { MARKET_SHARED } from "../src/platform.ts";
import { failure, start } from "../src/testing.ts";

interface ManualTimer {
  readonly ms: number;
  resolve(): void;
}

function createFakeClock(initialNow = 10_000): {
  now(): number;
  advance(deltaMs: number): void;
  pause(ms?: number): Promise<void>;
  readonly timers: ManualTimer[];
  flushNextTimer(): ManualTimer | undefined;
  flushAllTimers(): number;
  advanceTimersByMs(targetMs: number): Promise<void>;
} {
  let current = initialNow;
  const timers: ManualTimer[] = [];
  return {
    now: () => current,
    advance(deltaMs: number): void {
      current += deltaMs;
    },
    pause(ms = 0): Promise<void> {
      const clamped = Math.max(0, Math.min(1_000, Number.isFinite(ms) ? ms : 0));
      return new Promise<void>((resolve) => {
        timers.push({
          ms: clamped,
          resolve: () => {
            current += clamped;
            resolve();
          },
        });
      });
    },
    timers,
    flushNextTimer(): ManualTimer | undefined {
      const timer = timers.shift();
      timer?.resolve();
      return timer;
    },
    flushAllTimers(): number {
      let count = 0;
      while (timers.length > 0) {
        const timer = timers.shift();
        timer?.resolve();
        count += 1;
      }
      return count;
    },
    async advanceTimersByMs(targetMs: number): Promise<void> {
      const end = current + Math.max(0, targetMs);
      while (current < end && timers.length > 0) {
        const next = timers[0];
        if (!next || current + next.ms > end) break;
        timers.shift()?.resolve();
        await flushMicrotasks();
      }
    },
  };
}

function createDeterministicRandom(seed = 7): { bytes(count: number): Uint8Array } {
  let state = seed;
  return {
    bytes(count: number): Uint8Array {
      const out = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        state = (state * 1_664_525 + 1_013_904_223) >>> 0;
        out[i] = (state >>> 16) & 0xff;
      }
      return out;
    },
  };
}

function createFakeAppData(options?: { readonly failWritesAfter?: number }): {
  readonly data: AppData;
  readonly store: Map<string, Map<string, ValueMap>>;
  setFailWrites(fail: boolean): void;
} {
  const store = new Map<string, Map<string, ValueMap>>();
  let writeCount = 0;
  let forceFail = false;

  const bucketOf = (type: string): Map<string, ValueMap> => {
    let bucket = store.get(type);
    if (!bucket) {
      bucket = new Map<string, ValueMap>();
      store.set(type, bucket);
    }
    return bucket;
  };

  return {
    store,
    setFailWrites(fail: boolean): void {
      forceFail = fail;
    },
    data: {
      async read(type: string): Promise<{ key: string; value: ValueMap }[]> {
        const bucket = store.get(type);
        if (!bucket) return [];
        return [...bucket.entries()].map(([key, value]) => ({
          key,
          value: structuredClone(value),
        }));
      },
      async write(type: string, key: string, value: ValueMap): Promise<void> {
        writeCount += 1;
        if (forceFail || (options?.failWritesAfter !== undefined && writeCount > options.failWritesAfter)) {
          throw new Error("QuotaExceededError: device storage full");
        }
        bucketOf(type).set(key, structuredClone(value));
      },
      async remove(type: string, key: string): Promise<void> {
        store.get(type)?.delete(key);
      },
    },
  };
}

function createFakeCity(initial: ServiceClientCitySlice = { did: "did:zu:city-a", me: "did:zu:alice" }) {
  const cityCell = cell<ServiceClientCitySlice>(initial);
  return {
    cell: cityCell,
    city: {
      now: () => cityCell.getSnapshot(),
      source: cityCell,
    },
  };
}

function makeDirectorySnapshot(overrides: Partial<ServiceDirectorySnapshot> = {}): ServiceDirectorySnapshot {
  return {
    phase: "ready",
    directoryMode: "authenticated",
    authState: "authenticated",
    did: "did:zu:alice",
    city: "did:zu:city-a",
    ownerEpoch: 1,
    credentialGeneration: 1,
    services: ["agent", "ai", "workflow"],
    active: { demos: "cid-demos", ai: "cid-ai" },
    updatedAt: 1_000,
    ...overrides,
  };
}

async function flushMicrotasks(turns = 20): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe("PLATFORM_MODULES['@pol/app-kit'] compartment exposure", () => {
  test("exposes service-client, outbox, and subscription factories cleanly inside workshop sandbox bundles", () => {
    const bundleCode = `(require) => {
      const kit = require("@pol/app-kit");
      return {
        check: () => ({
          hasClient: typeof kit.createServiceClient === "function",
          hasClassify: typeof kit.classifyServiceFailure === "function",
          hasOutbox: typeof kit.createReliableOutbox === "function",
          hasIdemStore: typeof kit.createOutboxIdempotencyStore === "function",
          hasStream: typeof kit.createStreamSubscription === "function",
          hasNormalize: typeof kit.normalizeStreamEvents === "function",
          normalized: kit.normalizeStreamEvents([{ seq: 3 }, { seq: 1 }, { seq: 2 }, { seq: 2 }], 0),
        }),
      };
    }`;
    const evaluated = evaluateBundle("comm-probe", bundleCode, {
      shared: MARKET_SHARED,
      print: () => {},
    }) as {
      check(): {
        hasClient: boolean;
        hasClassify: boolean;
        hasOutbox: boolean;
        hasIdemStore: boolean;
        hasStream: boolean;
        hasNormalize: boolean;
        normalized: { events: readonly { seq: number }[]; nextCursor: number; hasGap: boolean };
      };
    };
    const result = evaluated.check();
    expect(result).toEqual({
      hasClient: true,
      hasClassify: true,
      hasOutbox: true,
      hasIdemStore: true,
      hasStream: true,
      hasNormalize: true,
      normalized: {
        events: [{ seq: 1 }, { seq: 2 }, { seq: 3 }],
        nextCursor: 3,
        hasGap: false,
      },
    });
  });

  test("wires directly into real AppContext via start() across offline/online transitions", async () => {
    const inject = {
      required: ["city", "clock", "data", "random"],
      optional: ["svc.demos", "domain.services"],
    } as const;
    type PluginCtx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

    let pluginCtx!: PluginCtx;
    const device = start(
      {
        inject,
        apply(ctx: never): void {
          pluginCtx = ctx;
        },
      },
      {
        city: "did:zu:city-int",
        me: "did:zu:ada",
        offline: false,
        services: {
          demos: async (call, input) => {
            if (call === "threads-send") {
              return { threadId: "thr_int_1", state: "running" };
            }
            if (call === "threads-get") {
              return {
                thread: {
                  threadId: String(input.threadId),
                  botId: "demos",
                  ownerDid: "did:zu:ada",
                  title: "Solar logs",
                  isHome: false,
                  state: "idle",
                  unread: 0,
                  artifactCount: 0,
                  updatedAt: 1_000,
                },
                messages: [
                  {
                    seq: 1,
                    role: "bot",
                    senderName: "Demos",
                    blocksJson: JSON.stringify([{ kind: "text", text: "Checked" }]),
                    createdAt: 1_000,
                  },
                ],
                cursor: 1,
                hasMoreBefore: false,
                hasMoreAfter: false,
              };
            }
            throw failure("none");
          },
        },
      },
    );

    const svc = createServiceClient(pluginCtx, "svc.demos", { requiresAuth: true });
    const outbox = createReliableOutbox(pluginCtx);
    const idemStore = createOutboxIdempotencyStore(pluginCtx);
    expect(svc.status().ready).toBe(true);
    expect(idemStore.hasUnsaved()).toBe(false);

    const scope = formatOutboxScope("did:zu:city-int", "did:zu:ada", "pol");
    const submitted = await outbox.submit({
      scope,
      operation: "demos.threads-send",
      idempotent: true,
      payload: { text: "Check solar logs" },
      meta: { text: "Check solar logs" },
      preflight: () => {
        if (!svc.status().ready) throw failure("offline");
      },
      send: (requestId) => svc.call("threads-send", { text: "Check solar logs", requestId }),
      initialExecution: "running",
    });
    expect(submitted.entry.delivery).toBe("accepted");
    expect(submitted.value?.threadId).toBe("thr_int_1");

    const seenEntries: number[] = [];
    const sub = createStreamSubscription(pluginCtx, {
      serviceClient: svc,
      fetchSnapshot: (after) => svc.call("threads-get", { threadId: "thr_int_1", ...(after > 0 ? { afterSeq: after } : {}) }),
      eventsOf: (snap) =>
        snap.messages.map((msg) => ({ seq: Number(msg.seq), kind: msg.role, at: Number(msg.createdAt), data: msg.blocksJson })),
      withEvents: (snap) => snap,
      isActive: (snap) => snap.thread.state === "running",
      ownerOf: (snap) => snap.thread.ownerDid,
      applySnapshot: (snap) => {
        for (const msg of snap.messages) seenEntries.push(Number(msg.seq));
      },
    });
    const finalSnap = await sub.start();
    expect(finalSnap?.thread.state).toBe("idle");
    expect(seenEntries).toEqual([1]);

    device.dispose();
    expect(svc.status().ready).toBe(true);
    await expect(svc.call("threads-send", { text: "after unload" })).rejects.toThrow(ServiceScopeChangedError);
  });
});

describe("Layer 4 — classifyServiceFailure & SharedServiceClient", () => {
  test("classifies pre-admission rejections, preflight offline, transport uncertain, unavailable, and cancelled failures", () => {
    expect(classifyServiceFailure({ word: "auth", status: 401 })).toMatchObject({
      kind: "auth_expired",
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
    });
    expect(classifyServiceFailure({ word: "unregistered" })).toMatchObject({
      kind: "auth_expired",
      retryable: false,
      definiteRejection: true,
    });
    expect(classifyServiceFailure({ word: "deny", status: 403 })).toMatchObject({
      kind: "forbidden",
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
    });
    expect(classifyServiceFailure({ word: "closed" })).toMatchObject({
      kind: "forbidden",
      retryable: false,
      definiteRejection: true,
    });
    expect(classifyServiceFailure({ word: "conflict", status: 409 })).toMatchObject({
      kind: "conflict",
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
    });
    expect(classifyServiceFailure({ word: "full", status: 429, retryAfterMs: 4_000 })).toMatchObject({
      kind: "rate_limited",
      retryable: true,
      definiteRejection: true,
      uncertainDelivery: false,
      retryAfterMs: 4_000,
    });
    expect(classifyServiceFailure({ word: "bad", status: 400 })).toMatchObject({
      kind: "invalid",
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
    });
    expect(classifyServiceFailure({ word: "big", status: 413 })).toMatchObject({
      kind: "invalid",
      retryable: false,
      definiteRejection: true,
    });
    expect(classifyServiceFailure({ word: "none", status: 404 })).toMatchObject({
      kind: "not_found_object",
      retryable: false,
      definiteRejection: true,
      uncertainDelivery: false,
    });

    expect(classifyServiceFailure({ word: "offline", status: 0 }, { dispatched: false })).toMatchObject({
      kind: "preflight_offline",
      retryable: true,
      definiteRejection: true,
      uncertainDelivery: false,
    });

    for (const err of [
      { word: "offline", status: 0 },
      { word: "timeout", status: 408 },
      { word: "busy", status: 503 },
      { word: "broken", status: 500 },
      new TypeError("Failed to fetch"),
    ]) {
      expect(classifyServiceFailure(err, { dispatched: true })).toMatchObject({
        kind: "transport_uncertain",
        retryable: true,
        definiteRejection: false,
        uncertainDelivery: true,
      });
    }

    expect(classifyServiceFailure({ word: "busy", status: 503 })).toMatchObject({
      kind: "unavailable",
      retryable: true,
      uncertainDelivery: false,
    });
    expect(classifyServiceFailure({ word: "registering" })).toMatchObject({
      kind: "unavailable",
      retryable: true,
    });

    expect(classifyServiceFailure(new ServiceScopeChangedError("a", "b", true))).toMatchObject({
      kind: "cancelled",
      retryable: false,
      uncertainDelivery: true,
    });
  });

  test("tracks all 8 ServiceReadinessState values reactively and freezes snapshots", () => {
    const dirCell = cell<ServiceDirectorySnapshot>(makeDirectorySnapshot({ phase: "discovering", services: [], active: {} }));
    const { city } = createFakeCity();
    let permitted = true;
    const bridge = {
      call: (async () => ({ text: "ok" })) as never,
    };
    const seenStates: ServiceReadinessState[] = [];

    const client = createServiceClient(
      {
        city,
        "domain.services": dirCell,
        "svc.ai": bridge,
      },
      "svc.ai",
      {
        requiresAuth: true,
        hasPermission: () => permitted,
      },
    );

    const stop = client.source.subscribe(() => {
      seenStates.push(client.status().readiness);
    });

    expect(Object.isFrozen(client.status())).toBe(true);
    expect(client.status().readiness).toBe("discovering");
    expect(client.status().ready).toBe(false);
    expect(client.status().recovering).toBe(true);
    expect(client.bridge()).toBeUndefined();

    dirCell.set(makeDirectorySnapshot({ phase: "discovering", authState: "authenticating", services: [], active: {} }));
    expect(client.status().readiness).toBe("authenticating");
    expect(client.status().recovering).toBe(true);

    dirCell.set(makeDirectorySnapshot({ phase: "ready", active: { ai: "cid-ai" } }));
    expect(client.status().readiness).toBe("ready");
    expect(client.status().ready).toBe(true);
    expect(client.status().recovering).toBe(false);
    expect(client.status().message).toBe("");
    expect(client.bridge()).toBe(bridge);

    const readyRef = client.status();
    expect(client.status()).toBe(readyRef);

    permitted = false;
    dirCell.set(makeDirectorySnapshot({ phase: "ready", active: { ai: "cid-ai" }, updatedAt: 2_000 }));
    expect(client.status().readiness).toBe("forbidden");
    expect(client.status().ready).toBe(false);
    expect(client.status().recovering).toBe(false);
    expect(client.bridge()).toBeUndefined();

    permitted = true;
    dirCell.set(makeDirectorySnapshot({ phase: "offline", active: {} }));
    expect(client.status().readiness).toBe("offline");
    expect(client.status().recovering).toBe(true);

    dirCell.set(makeDirectorySnapshot({ phase: "ready", authState: "auth_failed", directoryMode: "anonymous", active: {} }));
    expect(client.status().readiness).toBe("auth_expired");
    expect(client.status().recovering).toBe(false);

    dirCell.set(makeDirectorySnapshot({ phase: "unavailable", active: {} }));
    expect(client.status().readiness).toBe("unavailable");
    expect(client.status().recovering).toBe(true);

    dirCell.set(makeDirectorySnapshot({ phase: "ready", services: ["agent"], active: {} }));
    expect(client.status().readiness).toBe("not_found");
    expect(client.status().recovering).toBe(false);

    stop();
    expect(seenStates).toEqual(["authenticating", "ready", "forbidden", "offline", "auth_expired", "unavailable", "not_found"]);
  });

  test("falls back cleanly without domain.services and never spams city.refresh({ force: true })", async () => {
    const { cell: cityCell } = createFakeCity({ did: "did:zu:city-a", me: undefined });
    let refreshCalls = 0;
    let hasBridge = false;
    let permitted = true;
    const listeners: ((name: string) => void)[] = [];

    const ctx = {
      get "svc.ai"() {
        return hasBridge ? ({ call: async () => ({ text: "hi" }) } as never) : undefined;
      },
      city: {
        now: () => cityCell.getSnapshot(),
        source: cityCell,
        async refresh(): Promise<ServiceClientCitySlice> {
          refreshCalls += 1;
          return cityCell.getSnapshot();
        },
      },
      on(_name: "services/changed", fn: (svc: string) => void): () => void {
        listeners.push(fn);
        return () => {};
      },
    };

    const client = createServiceClient(ctx, "svc.ai", {
      requiresAuth: true,
      hasPermission: () => permitted,
    });

    expect(client.status().readiness).toBe("auth_expired");
    await client.refresh();
    expect(refreshCalls).toBe(0);

    cityCell.set({ did: "did:zu:city-a", me: "did:zu:alice" });
    expect(client.status().readiness).toBe("unavailable");

    hasBridge = true;
    for (const notify of listeners) notify("ai");
    expect(client.status().readiness).toBe("ready");

    permitted = false;
    expect(client.status().readiness).toBe("forbidden");
  });

  test("waitForReady resolves when recovering becomes ready and rejects immediately on terminal states, timeout, or scope change", async () => {
    const clock = createFakeClock();
    const dirCell = cell<ServiceDirectorySnapshot>(makeDirectorySnapshot({ phase: "discovering", services: [], active: {} }));
    const { cell: cityCell, city } = createFakeCity();

    const client = createServiceClient(
      {
        city,
        clock,
        "domain.services": dirCell,
      },
      "svc.demos",
      { requiresAuth: true },
    );

    const readyWait = client.waitForReady({ timeoutMs: 5_000 });
    dirCell.set(makeDirectorySnapshot({ phase: "offline", active: {} }));
    dirCell.set(makeDirectorySnapshot({ phase: "ready", active: { demos: "cid-demos" } }));
    await expect(readyWait).resolves.toMatchObject({ readiness: "ready", ready: true });

    await expect(client.waitForReady()).resolves.toMatchObject({ readiness: "ready" });

    dirCell.set(makeDirectorySnapshot({ phase: "discovering", active: {} }));
    const terminalWait = client.waitForReady();
    dirCell.set(makeDirectorySnapshot({ phase: "ready", services: ["ai"], active: {} }));
    await expect(terminalWait).rejects.toMatchObject({ kind: "not_found_service", dispatched: false });

    dirCell.set(makeDirectorySnapshot({ phase: "offline", active: {} }));
    clock.flushAllTimers();
    let timeoutSettled = false;
    const timeoutWait = client.waitForReady({ timeoutMs: 1_500 }).finally(() => {
      timeoutSettled = true;
    });
    await clock.advanceTimersByMs(1_000);
    expect(timeoutSettled).toBe(false);
    await clock.advanceTimersByMs(500);
    await expect(timeoutWait).rejects.toMatchObject({ kind: "preflight_offline", dispatched: false });

    const scopeWait = client.waitForReady();
    cityCell.set({ did: "did:zu:city-a", me: "did:zu:bob" });
    await expect(scopeWait).rejects.toThrow(ServiceScopeChangedError);
  });

  test("Fault #12: fences in-flight call() across DID, city, or subScope switch so late responses are cancelled", async () => {
    const { cell: cityCell, city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    let resolveWire!: (out: { text: string }) => void;
    let wireCount = 0;

    const client = createServiceClient(
      {
        city,
        "svc.ai": {
          call: () => {
            wireCount += 1;
            return new Promise<{ text: string }>((resolve) => {
              resolveWire = resolve;
            });
          },
        } as never,
      },
      "svc.ai",
      { requiresAuth: true },
    );

    const inFlight = client.call("chat", { messages: [{ role: "user", content: "hello" }] });
    expect(wireCount).toBe(1);

    cityCell.set({ did: "did:zu:city-a", me: "did:zu:bob" });
    resolveWire({ text: "alice private response" });

    let caught: unknown;
    try {
      await inFlight;
    } catch (err) {
      caught = err;
    }
    expect(isServiceScopeChangedError(caught)).toBe(true);
    expect(classifyServiceFailure(caught)).toMatchObject({
      kind: "cancelled",
      retryable: false,
      uncertainDelivery: true,
    });
  });

  test("call() throws preflight_offline with 0 wire calls when status is offline", async () => {
    const dirCell = cell<ServiceDirectorySnapshot>(makeDirectorySnapshot({ phase: "offline", active: {} }));
    let wireCount = 0;
    const client = createServiceClient(
      {
        "domain.services": dirCell,
        "svc.ai": {
          call: async () => {
            wireCount += 1;
            return { text: "unexpected" };
          },
        } as never,
      },
      "svc.ai",
    );

    let err: unknown;
    try {
      await client.call("chat", { messages: [{ role: "user", content: "test" }] });
    } catch (caught) {
      err = caught;
    }
    expect(wireCount).toBe(0);
    expect(err).toBeInstanceOf(ServiceClientError);
    expect(classifyServiceFailure(err)).toMatchObject({
      kind: "preflight_offline",
      definiteRejection: true,
      uncertainDelivery: false,
    });
  });
});

describe("Layer 5 — ReliableOutbox & createOutboxIdempotencyStore", () => {
  test("generates 32-char lowercase hex requestIds and renders all 7 Section 六 UX status strings", () => {
    const random = createDeterministicRandom(42);
    const id1 = newRequestId(random);
    const id2 = newRequestId(random);
    expect(id1).toMatch(/^[0-9a-f]{32}$/);
    expect(id2).toMatch(/^[0-9a-f]{32}$/);
    expect(id1).not.toBe(id2);

    expect(deliveryStatusCopy({ delivery: "sending", execution: "idle" }, "offline")).toBe("Reconnecting…");
    expect(deliveryStatusCopy({ delivery: "unsent", execution: "idle" }, "offline")).toBe("Message not sent");
    expect(deliveryStatusCopy({ delivery: "unknown", execution: "idle" })).toBe("Checking delivery…");
    expect(deliveryStatusCopy({ delivery: "accepted", execution: "running" }, "ready")).toBe("Delivered · Working…");
    expect(deliveryStatusCopy({ delivery: "rejected", execution: "idle", errorCode: "auth_expired" })).toBe("Sign in again");
    expect(deliveryStatusCopy({ delivery: "rejected", execution: "idle", errorCode: "forbidden" })).toBe("No permission");
    expect(deliveryStatusCopy({ delivery: "sending", execution: "idle" }, "unavailable")).toBe("Service temporarily unavailable");
    expect(deliveryStatusCopy({ delivery: "accepted", execution: "completed" }, "ready")).toBe("");
  });

  test("Fault #6: preflight offline failure records unsent in memory with 0 wire calls and 0 orphaned disk receipts", async () => {
    const { data, store } = createFakeAppData();
    const clock = createFakeClock();
    const random = createDeterministicRandom(10);
    const outbox = createReliableOutbox({ data, clock, random });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "bot-1");
    let wireCalls = 0;

    await expect(
      outbox.submit({
        scope,
        requestId: "req-preflight-1",
        operation: "agent.start",
        idempotent: true,
        payload: { ask: "draft agenda" },
        meta: { preview: "draft agenda" },
        preflight: () => {
          throw new ServiceClientError({
            kind: "preflight_offline",
            word: "offline",
            status: 0,
            service: "agent",
            call: "start",
            message: "Reconnecting…",
            dispatched: false,
          });
        },
        send: async () => {
          wireCalls += 1;
          return { job: "job-1", state: "queued" };
        },
      }),
    ).rejects.toMatchObject({ kind: "preflight_offline" });

    expect(wireCalls).toBe(0);
    const memEntry = outbox.getEntry(scope, "req-preflight-1");
    expect(memEntry?.delivery).toBe("unsent");
    expect(store.get("app/outbox")?.size ?? 0).toBe(0);
  });

  test("Fault #7: lost response -> unknown -> lookupReceipt hit promotes to accepted with 0 resends", async () => {
    const { data } = createFakeAppData();
    const clock = createFakeClock();
    const outbox = createReliableOutbox({ data, clock, random: createDeterministicRandom(11) });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "bot-1");

    let wireCalls = 0;
    let resendCalls = 0;

    await expect(
      outbox.submit({
        scope,
        requestId: "req-lost-1",
        operation: "agent.start",
        idempotent: true,
        payload: { ask: "summarize town hall" },
        meta: { preview: "summarize town hall" },
        send: async () => {
          wireCalls += 1;
          throw { word: "timeout", status: 408, message: "Timed out" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });

    expect(wireCalls).toBe(1);
    expect(outbox.getEntry(scope, "req-lost-1")?.delivery).toBe("unknown");

    const outcomes = await outbox.reconcile(scope, {
      lookupReceipt: async (entry) => {
        expect(entry.requestId).toBe("req-lost-1");
        return {
          found: true,
          receipt: { job: "job-recovered", state: "running" },
          execution: "running",
        };
      },
      resend: async () => {
        resendCalls += 1;
        return { job: "job-duplicate", state: "queued" };
      },
    });

    expect(resendCalls).toBe(0);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      requestId: "req-lost-1",
      status: "accepted",
      recovered: true,
      resent: false,
      receipt: { job: "job-recovered", state: "running" },
    });
    expect(outbox.getEntry(scope, "req-lost-1")).toMatchObject({
      delivery: "accepted",
      execution: "running",
      receipt: { job: "job-recovered", state: "running" },
    });
  });

  test("immediate lookupReceipt probe on submit timeout recovers accepted receipt directly", async () => {
    const { data } = createFakeAppData();
    const outbox = createReliableOutbox({ data, clock: createFakeClock(), random: createDeterministicRandom(12) });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "bot-1");

    const result = await outbox.submit({
      scope,
      requestId: "req-probe-hit",
      operation: "agent.say",
      idempotent: true,
      payload: { job: "job-1", text: "add budget slide" },
      meta: { text: "add budget slide" },
      send: async () => {
        throw new TypeError("network socket closed after write");
      },
      lookupReceipt: async () => ({
        found: true,
        receipt: { job: "job-1", state: "running" },
        execution: "running",
      }),
    });

    expect(result.recovered).toBe(true);
    expect(result.receipt).toEqual({ job: "job-1", state: "running" });
    expect(result.entry.delivery).toBe("accepted");
    expect(result.entry.execution).toBe("running");
  });

  test("lost response -> lookupReceipt miss resends idempotent request with original requestId, while holding non-idempotent as unknown", async () => {
    const { data } = createFakeAppData();
    const clock = createFakeClock();
    const outbox = createReliableOutbox({ data, clock, random: createDeterministicRandom(13) });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "bot-2");

    await expect(
      outbox.submit({
        scope,
        requestId: "req-idem",
        operation: "agent.say",
        idempotent: true,
        payload: { job: "j1", text: "idempotent msg" },
        meta: { label: "idem" },
        send: async () => {
          throw { word: "offline", status: 0, message: "Connection dropped" };
        },
      }),
    ).rejects.toMatchObject({ word: "offline" });

    await expect(
      outbox.submit({
        scope,
        requestId: "req-non-idem",
        operation: "legacy.fire",
        idempotent: false,
        payload: { text: "non-idempotent msg" },
        meta: { label: "non-idem" },
        send: async () => {
          throw { word: "offline", status: 0, message: "Connection dropped" };
        },
      }),
    ).rejects.toMatchObject({ word: "offline" });

    const resentIds: string[] = [];
    const outcomes = await outbox.reconcile(scope, {
      lookupReceipt: async () => ({ found: false }),
      resend: async (requestId) => {
        resentIds.push(requestId);
        return { job: "j1", state: "running" };
      },
      initialExecution: "running",
    });

    expect(resentIds).toEqual(["req-idem"]);
    expect(outcomes.find((o) => o.requestId === "req-idem")).toMatchObject({
      status: "accepted",
      recovered: false,
      resent: true,
    });
    expect(outcomes.find((o) => o.requestId === "req-non-idem")).toMatchObject({
      status: "unknown",
      recovered: false,
      resent: false,
    });
    expect(outbox.getEntry(scope, "req-non-idem")?.delivery).toBe("unknown");
  });

  test("Fault #9 & Fault #15: coalesces concurrent double-submits to 1 wire call and rejects payload hash conflicts with 0 wire calls", async () => {
    const { data } = createFakeAppData();
    const outbox = createReliableOutbox({ data, clock: createFakeClock(), random: createDeterministicRandom(14) });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "composer");

    let sendCalls = 0;
    let releaseSend!: (val: { job: string; state: string }) => void;

    const p1 = outbox.submit({
      scope,
      dedupeSlot: "composer-send",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "hello world" },
      meta: { ask: "hello world" },
      send: (reqId) => {
        sendCalls += 1;
        return new Promise((resolve) => {
          releaseSend = (val) => resolve({ ...val, echoId: reqId });
        });
      },
    });

    const p2 = outbox.submit({
      scope,
      dedupeSlot: "composer-send",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "hello world" },
      meta: { ask: "hello world" },
      send: async () => {
        sendCalls += 1;
        return { job: "duplicate", state: "queued" };
      },
    });

    await flushMicrotasks();
    expect(sendCalls).toBe(1);
    releaseSend({ job: "job-shared", state: "queued" });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(sendCalls).toBe(1);
    expect(r1.requestId).toBe(r2.requestId);
    expect(r1.receipt).toEqual(r2.receipt);

    let conflictWireCalls = 0;
    await expect(
      outbox.submit({
        scope,
        requestId: r1.requestId,
        operation: "agent.start",
        idempotent: true,
        payload: { ask: "DIFFERENT PAYLOAD" },
        meta: { ask: "DIFFERENT PAYLOAD" },
        send: async () => {
          conflictWireCalls += 1;
          return { job: "bad", state: "queued" };
        },
      }),
    ).rejects.toMatchObject({ kind: "conflict", status: 409 });
    expect(conflictWireCalls).toBe(0);
  });

  test("Fault #10: crash during sending normalizes persisted entry monotonically to unknown on reload", async () => {
    const { data } = createFakeAppData();
    const clock = createFakeClock(50_000);
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "bot-crash");

    const crashingOutbox = createReliableOutbox({ data, clock, random: createDeterministicRandom(21) });
    let hungResolve!: () => void;
    const hungSubmit = crashingOutbox.submit({
      scope,
      requestId: "req-crashed-mid-send",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "before tab crash" },
      meta: { title: "before tab crash" },
      send: () =>
        new Promise<{ job: string }>((resolve) => {
          hungResolve = () => resolve({ job: "never-seen" });
        }),
    });

    await flushMicrotasks();
    expect(crashingOutbox.getEntry(scope, "req-crashed-mid-send")?.delivery).toBe("sending");

    clock.advance(5_000);
    const reloadedOutbox = createReliableOutbox({ data, clock, random: createDeterministicRandom(22) });
    const hydrated = await reloadedOutbox.loadScope(scope);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]).toMatchObject({
      requestId: "req-crashed-mid-send",
      delivery: "unknown",
      meta: { title: "before tab crash" },
    });

    hungResolve();
    await hungSubmit;
  });

  test("Fault #18: storage quota failure keeps entry in memory with unsaved: true without crashing", async () => {
    const { data, setFailWrites } = createFakeAppData();
    setFailWrites(true);
    const outbox = createReliableOutbox({ data, clock: createFakeClock(), random: createDeterministicRandom(30) });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "quota-bot");

    const outcome = await outbox.submit({
      scope,
      requestId: "req-quota-1",
      operation: "agent.say",
      idempotent: true,
      payload: { job: "j-quota", text: "still works" },
      meta: { text: "still works" },
      send: async (id) => ({ job: "j-quota", acceptedId: id }),
      initialExecution: "running",
    });

    expect(outcome.requestId).toBe("req-quota-1");
    expect(outcome.entry.delivery).toBe("accepted");
    expect(outcome.entry.unsaved).toBe(true);
    expect(outbox.hasUnsaved(scope)).toBe(true);
    expect(outbox.hasUnsaved()).toBe(true);
  });

  test("Fault #18: >64 capacity eviction evicts oldest terminal entries while preserving unknown user messages, and completes unknown retry under quota failure with 1 server execution", async () => {
    const { data, setFailWrites } = createFakeAppData();
    const clock = createFakeClock(200_000);
    const outbox = createReliableOutbox({ data, clock, random: createDeterministicRandom(35) });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "cap-bot");

    for (let i = 0; i < 3; i += 1) {
      await expect(
        outbox.submit({
          scope,
          requestId: `req-cap-unknown-${i}`,
          operation: "agent.say",
          idempotent: true,
          payload: { text: `unknown msg ${i}` },
          meta: { text: `unknown msg ${i}` },
          send: async () => {
            throw { word: "timeout", status: 408, message: "Timed out" };
          },
        }),
      ).rejects.toMatchObject({ word: "timeout" });
      clock.advance(10);
    }

    for (let i = 0; i < 70; i += 1) {
      await outbox.submit({
        scope,
        requestId: `req-cap-done-${i}`,
        operation: "agent.say",
        idempotent: true,
        payload: { text: `done msg ${i}` },
        meta: { text: `done msg ${i}` },
        send: async () => ({ ok: true }),
        initialExecution: "completed",
      });
      clock.advance(10);
    }

    await outbox.prune(scope);
    const retained = outbox.entries(scope);
    expect(retained).toHaveLength(64);
    for (let i = 0; i < 3; i += 1) {
      expect(outbox.getEntry(scope, `req-cap-unknown-${i}`)?.delivery).toBe("unknown");
    }
    expect(outbox.getEntry(scope, "req-cap-done-0")).toBeUndefined();
    expect(outbox.getEntry(scope, "req-cap-done-8")).toBeUndefined();
    expect(outbox.getEntry(scope, "req-cap-done-9")?.delivery).toBe("accepted");
    expect(outbox.getEntry(scope, "req-cap-done-69")?.delivery).toBe("accepted");

    setFailWrites(true);
    let serverExecutions = 0;
    const acceptedOnServer = new Set<string>();
    let dropFirstWire = true;

    await expect(
      outbox.submit({
        scope,
        requestId: "req-quota-unknown",
        operation: "agent.say",
        idempotent: true,
        payload: { job: "j-cap", text: "must survive quota failure" },
        meta: { text: "must survive quota failure" },
        send: async (id) => {
          if (!acceptedOnServer.has(id)) {
            acceptedOnServer.add(id);
            serverExecutions += 1;
          }
          if (dropFirstWire) {
            dropFirstWire = false;
            throw { word: "timeout", status: 408, message: "Lost response" };
          }
          return { job: "j-cap", state: "done" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });

    expect(outbox.getEntry(scope, "req-quota-unknown")).toMatchObject({
      delivery: "unknown",
      unsaved: true,
    });
    expect(serverExecutions).toBe(1);

    const retried = await outbox.retry(scope, "req-quota-unknown", {
      lookupReceipt: async (entry) => ({
        found: acceptedOnServer.has(entry.requestId),
        receipt: { job: "j-cap", state: "done" },
        execution: "completed",
      }),
    });
    expect(retried).toMatchObject({ status: "accepted", recovered: true, resent: false });
    expect(outbox.getEntry(scope, "req-quota-unknown")).toMatchObject({
      delivery: "accepted",
      execution: "completed",
      unsaved: true,
    });
    expect(serverExecutions).toBe(1);
  });

  test("TTL eviction removes expired terminal entries while preserving unknown and unsent entries, and isolates scopes", async () => {
    const { data } = createFakeAppData();
    const clock = createFakeClock(100_000);
    const outbox = createReliableOutbox({ data, clock, random: createDeterministicRandom(40) });
    const scopeAlice = formatOutboxScope("did:zu:city-a", "did:zu:alice", "bot-1");
    const scopeBob = formatOutboxScope("did:zu:city-a", "did:zu:bob", "bot-1");

    await outbox.submit({
      scope: scopeAlice,
      requestId: "req-done",
      operation: "agent.say",
      idempotent: true,
      payload: { text: "done item" },
      meta: { tag: "done" },
      send: async () => ({ ok: true }),
      initialExecution: "completed",
    });

    await expect(
      outbox.submit({
        scope: scopeAlice,
        requestId: "req-rejected",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "bad item" },
        meta: { tag: "rejected" },
        send: async () => {
          throw { word: "bad", status: 400, message: "Invalid input" };
        },
      }),
    ).rejects.toMatchObject({ word: "bad" });

    await expect(
      outbox.submit({
        scope: scopeAlice,
        requestId: "req-unknown",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "uncertain item" },
        meta: { tag: "unknown" },
        send: async () => {
          throw { word: "timeout", status: 408, message: "Timeout" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });

    await expect(
      outbox.submit({
        scope: scopeAlice,
        requestId: "req-unsent",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "offline item" },
        meta: { tag: "unsent" },
        preflight: () => {
          throw { word: "offline", status: 0, message: "Offline" };
        },
        send: async () => ({ ok: true }),
      }),
    ).rejects.toMatchObject({ word: "offline" });

    await outbox.submit({
      scope: scopeBob,
      requestId: "req-bob",
      operation: "agent.say",
      idempotent: true,
      payload: { text: "bob item" },
      meta: { tag: "bob" },
      send: async () => ({ ok: true }),
    });

    expect(outbox.entries(scopeAlice).map((e: OutboxEntry) => e.requestId)).toEqual([
      "req-done",
      "req-rejected",
      "req-unknown",
      "req-unsent",
    ]);
    expect(outbox.entries(scopeBob).map((e: OutboxEntry) => e.requestId)).toEqual(["req-bob"]);

    clock.advance(DEFAULT_OUTBOX_TTL_MS + 1_000);
    await outbox.loadScope(scopeAlice);

    expect(outbox.entries(scopeAlice).map((e: OutboxEntry) => e.requestId)).toEqual(["req-unknown", "req-unsent"]);
    expect(outbox.getEntry(scopeAlice, "req-unknown")?.delivery).toBe("unknown");
    expect(outbox.getEntry(scopeAlice, "req-unsent")?.delivery).toBe("unsent");

    await outbox.observeEcho(scopeAlice, "req-unknown", "running", { job: "j-echo" });
    expect(outbox.getEntry(scopeAlice, "req-unknown")).toMatchObject({
      delivery: "accepted",
      execution: "running",
      receipt: { job: "j-echo" },
    });

    await outbox.updateExecution(scopeAlice, "req-unknown", "completed");
    expect(outbox.getEntry(scopeAlice, "req-unknown")?.execution).toBe("completed");

    await expect(outbox.dismiss(scopeAlice, "req-unsent")).resolves.toBe(true);
    expect(outbox.getEntry(scopeAlice, "req-unsent")).toBeUndefined();

    const oversizedMeta = { huge: "x".repeat(MAX_OUTBOX_ENTRY_BYTES + 128) };
    await expect(
      outbox.submit({
        scope: scopeAlice,
        operation: "agent.start",
        idempotent: true,
        payload: { ask: "tiny" },
        meta: oversizedMeta,
        send: async () => ({ ok: true }),
      }),
    ).rejects.toMatchObject({ word: "big", status: 413 });
  });

  test("createOutboxIdempotencyStore persists defineCommands outcomes per DID/city scope and survives storage quota errors", async () => {
    const { data, setFailWrites } = createFakeAppData();
    const clock = createFakeClock(20_000);
    const { cell: cityCell, city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    const store = createOutboxIdempotencyStore({ data, clock, city });

    let executions = 0;
    const buildCommands = (idemStore: ReturnType<typeof createOutboxIdempotencyStore>) =>
      defineCommands(
        {
          postItem: {
            doc: "Post a board notice with durable idempotency.",
            effect: "write",
            args: s.object({ title: s.string(80) }),
            ret: s.object({ id: s.string(40), actor: s.string(64) }),
            run: async ({ title }) => {
              executions += 1;
              return {
                ok: true,
                data: {
                  id: `item-${executions}`,
                  actor: `${city.now().me}:${title}`,
                },
              };
            },
          },
        },
        { app: "board", idempotencyStore: idemStore, now: () => clock.now() },
      );

    const cmds1 = buildCommands(store);
    const first = await cmds1.postItem.run({ title: "Hello" }, { idempotencyKey: "idem-1" });
    expect(first).toEqual({ ok: true, data: { id: "item-1", actor: "did:zu:alice:Hello" } });
    expect(executions).toBe(1);

    const reloadedStore = createOutboxIdempotencyStore({ data, clock, city });
    const cmdsReloaded = buildCommands(reloadedStore);
    const replayed = await cmdsReloaded.postItem.run({ title: "Hello" }, { idempotencyKey: "idem-1" });
    expect(replayed).toEqual(first);
    expect(executions).toBe(1);

    const conflict = await cmdsReloaded.postItem.run({ title: "Different" }, { idempotencyKey: "idem-1" });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.error.code).toBe("conflict");
    }

    cityCell.set({ did: "did:zu:city-a", me: "did:zu:bob" });
    const bobRun = await cmdsReloaded.postItem.run({ title: "Different" }, { idempotencyKey: "idem-1" });
    expect(bobRun).toEqual({ ok: true, data: { id: "item-2", actor: "did:zu:bob:Different" } });
    expect(executions).toBe(2);

    setFailWrites(true);
    const quotaRun = await cmdsReloaded.postItem.run({ title: "Quota fallback" }, { idempotencyKey: "idem-quota" });
    expect(quotaRun.ok).toBe(true);
    expect(reloadedStore.hasUnsaved()).toBe(true);
    const quotaReplay = await cmdsReloaded.postItem.run({ title: "Quota fallback" }, { idempotencyKey: "idem-quota" });
    expect(quotaReplay).toEqual(quotaRun);
    expect(executions).toBe(3);
  });
});

describe("Layer 7 — normalizeStreamEvents & StreamSubscription", () => {
  interface FakeEvent {
    readonly seq: number;
    readonly text: string;
  }

  interface FakeSnapshot {
    readonly job: string;
    readonly owner: string;
    readonly state: "queued" | "running" | "done" | "failed";
    readonly pollMs?: number | undefined;
    readonly events: readonly FakeEvent[];
  }

  test("normalizeStreamEvents filters duplicates, sorts out-of-order batches, deduplicates identical seq, and detects gaps", () => {
    const clean = normalizeStreamEvents(
      [
        { seq: 2, text: "old" },
        { seq: 5, text: "five" },
        { seq: 3, text: "three-first" },
        { seq: 4, text: "four" },
        { seq: 3, text: "three-dup" },
      ],
      2,
    );
    expect(clean).toEqual({
      events: [
        { seq: 3, text: "three-first" },
        { seq: 4, text: "four" },
        { seq: 5, text: "five" },
      ],
      nextCursor: 5,
      hasGap: false,
    });

    const initialGap = normalizeStreamEvents([{ seq: 4, text: "four" }], 2);
    expect(initialGap.hasGap).toBe(true);
    expect(initialGap.nextCursor).toBe(4);

    const internalGap = normalizeStreamEvents(
      [
        { seq: 3, text: "three" },
        { seq: 5, text: "five" },
      ],
      2,
    );
    expect(internalGap.hasGap).toBe(true);
    expect(internalGap.nextCursor).toBe(5);
  });

  test("deduplicates and orders events across live watch frames", async () => {
    const { city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    const applied: { readonly events: readonly FakeEvent[]; readonly info: StreamApplyInfo<FakeEvent> }[] = [];

    let pushFrame!: (snap: FakeSnapshot) => void | Promise<void>;
    const sub = createStreamSubscription<FakeSnapshot, FakeEvent>(
      { city, clock: createFakeClock(), random: createDeterministicRandom(50) },
      {
        fetchSnapshot: async () => ({
          job: "j1",
          owner: "did:zu:alice",
          state: "running",
          events: [],
        }),
        watch: (_after, onSnap) => {
          pushFrame = onSnap;
          return () => {};
        },
        applySnapshot: (snap, info) => {
          applied.push({ events: snap.events, info });
        },
      },
    );

    const run = sub.start();
    await flushMicrotasks();

    await pushFrame({
      job: "j1",
      owner: "did:zu:alice",
      state: "running",
      events: [
        { seq: 2, text: "two" },
        { seq: 1, text: "one" },
        { seq: 2, text: "two-dup" },
      ],
    });
    expect(sub.getCursor()).toBe(2);

    await pushFrame({
      job: "j1",
      owner: "did:zu:alice",
      state: "running",
      events: [
        { seq: 1, text: "one" },
        { seq: 2, text: "two" },
      ],
    });
    expect(applied).toHaveLength(1);

    await pushFrame({
      job: "j1",
      owner: "did:zu:alice",
      state: "done",
      events: [
        { seq: 2, text: "two" },
        { seq: 3, text: "three" },
      ],
    });

    const finalSnap = await run;
    expect(finalSnap?.state).toBe("done");
    expect(sub.getCursor()).toBe(3);
    expect(sub.phase()).toBe("stopped");
    expect(applied.map((a) => a.events.map((e) => e.seq))).toEqual([[1, 2], [3]]);
  });

  test("Fault #17: heals event sequence gap via Stage 1 incremental catch-up and Stage 2 full snapshot fallback without aborting", async () => {
    const { city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:city-a-coord" });
    const fetchCalls: number[] = [];
    const appliedInfos: StreamApplyInfo<FakeEvent>[] = [];

    const watchCallbacks: {
      after: number;
      onSnap: (snap: FakeSnapshot) => void | Promise<void>;
    }[] = [];

    const sub = createStreamSubscription<FakeSnapshot, FakeEvent>(
      { city, clock: createFakeClock(), random: createDeterministicRandom(60) },
      {
        fetchSnapshot: async (afterCursor) => {
          fetchCalls.push(afterCursor);
          if (afterCursor === 2) {
            return {
              job: "j-gap",
              owner: "did:zu:city-a",
              state: "running",
              events: [
                { seq: 3, text: "caught-up-3" },
                { seq: 4, text: "caught-up-4" },
              ],
            };
          }
          if (afterCursor === 4) {
            return {
              job: "j-gap",
              owner: "did:zu:city-a",
              state: "running",
              events: [{ seq: 7, text: "pruned-5-and-6" }],
            };
          }
          return {
            job: "j-gap",
            owner: "did:zu:city-a",
            state: "running",
            events: [
              { seq: 1, text: "full-1" },
              { seq: 2, text: "full-2" },
              { seq: 3, text: "caught-up-3" },
              { seq: 4, text: "caught-up-4" },
              { seq: 7, text: "pruned-5-and-6" },
            ],
          };
        },
        watch: (after, onSnap) => {
          watchCallbacks.push({ after, onSnap });
          return () => {};
        },
        applySnapshot: (_snap, info) => {
          appliedInfos.push(info);
        },
      },
    );

    const run = sub.start();
    await flushMicrotasks();
    expect(watchCallbacks[0]?.after).toBe(0);

    await watchCallbacks[0]?.onSnap({
      job: "j-gap",
      owner: "did:zu:city-a",
      state: "running",
      events: [
        { seq: 1, text: "full-1" },
        { seq: 2, text: "full-2" },
      ],
    });
    expect(sub.getCursor()).toBe(2);

    await watchCallbacks[0]?.onSnap({
      job: "j-gap",
      owner: "did:zu:city-a",
      state: "running",
      events: [{ seq: 4, text: "caught-up-4" }],
    });
    await flushMicrotasks();

    expect(fetchCalls).toEqual([2]);
    expect(sub.getCursor()).toBe(4);
    expect(watchCallbacks[1]?.after).toBe(4);

    await watchCallbacks[1]?.onSnap({
      job: "j-gap",
      owner: "did:zu:city-a",
      state: "running",
      events: [{ seq: 7, text: "pruned-5-and-6" }],
    });
    await flushMicrotasks();

    expect(fetchCalls).toEqual([2, 4, 0]);
    expect(sub.getCursor()).toBe(7);
    expect(appliedInfos[appliedInfos.length - 1]).toMatchObject({
      isFullSnapshot: true,
      previousCursor: 4,
      nextCursor: 7,
    });
    expect(watchCallbacks[2]?.after).toBe(7);

    await watchCallbacks[2]?.onSnap({
      job: "j-gap",
      owner: "did:zu:city-a",
      state: "done",
      events: [{ seq: 8, text: "final-8" }],
    });

    await expect(run).resolves.toMatchObject({ state: "done" });
  });

  test("handles SSE disconnect with Retry-After backoff, generation fencing, and serviceClient auto-wake", async () => {
    const clock = createFakeClock();
    const { city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    const dirCell = cell<ServiceDirectorySnapshot>(makeDirectorySnapshot({ phase: "ready", active: { demos: "cid-demos" } }));
    const svcClient = createServiceClient({ city, clock, "domain.services": dirCell }, "svc.demos");

    const watches: {
      after: number;
      onSnap: (snap: FakeSnapshot) => void | Promise<void>;
      onEnd: (err?: unknown) => void;
    }[] = [];
    const seenSeqs: number[] = [];

    const sub = createStreamSubscription<FakeSnapshot, FakeEvent>(
      { city, clock, random: createDeterministicRandom(70) },
      {
        serviceClient: svcClient,
        fetchSnapshot: async () => ({
          job: "j-sse",
          owner: "did:zu:alice",
          state: "running",
          events: [],
        }),
        watch: (after, onSnap, onEnd) => {
          watches.push({ after, onSnap, onEnd });
          return () => {};
        },
        applySnapshot: (snap) => {
          for (const ev of snap.events) seenSeqs.push(ev.seq);
        },
      },
    );

    const run = sub.start();
    await flushMicrotasks();
    expect(watches).toHaveLength(1);

    await watches[0]?.onSnap({
      job: "j-sse",
      owner: "did:zu:alice",
      state: "running",
      events: [{ seq: 1, text: "one" }],
    });
    expect(sub.phase()).toBe("live");

    watches[0]?.onEnd({ word: "full", status: 429, retryAfterMs: 2_500, message: "Rate limited" });
    await flushMicrotasks();
    expect(sub.phase()).toBe("paused");
    expect(clock.timers[0]?.ms).toBe(1_000);

    await watches[0]?.onSnap({
      job: "j-sse",
      owner: "did:zu:alice",
      state: "running",
      events: [{ seq: 99, text: "stale-from-closed-watch" }],
    });
    expect(seenSeqs).toEqual([1]);

    await clock.advanceTimersByMs(2_000);
    expect(watches).toHaveLength(1);
    await clock.advanceTimersByMs(500);
    expect(watches).toHaveLength(2);
    expect(watches[1]?.after).toBe(1);

    dirCell.set(makeDirectorySnapshot({ phase: "offline", active: {} }));
    watches[1]?.onEnd({ word: "offline", status: 0, message: "Offline" });
    await flushMicrotasks();
    expect(sub.phase()).toBe("paused");

    dirCell.set(makeDirectorySnapshot({ phase: "ready", active: { demos: "cid-demos" } }));
    await flushMicrotasks();
    expect(watches).toHaveLength(3);
    expect(watches[2]?.after).toBe(1);

    await watches[2]?.onSnap({
      job: "j-sse",
      owner: "did:zu:alice",
      state: "done",
      events: [{ seq: 2, text: "two" }],
    });
    await expect(run).resolves.toMatchObject({ state: "done" });
    expect(seenSeqs).toEqual([1, 2]);
  });

  test("continues polling mode across multiple intervals until inactive and persists bounded LRU cursors", async () => {
    const clock = createFakeClock();
    const { data } = createFakeAppData();
    const { city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    const pollCursors: number[] = [];
    const appliedEvents: number[] = [];

    const frames: readonly FakeSnapshot[] = [
      {
        job: "j-poll",
        owner: "did:zu:alice",
        state: "running",
        pollMs: 600,
        events: [{ seq: 1, text: "p1" }],
      },
      {
        job: "j-poll",
        owner: "did:zu:alice",
        state: "running",
        pollMs: 750,
        events: [{ seq: 2, text: "p2" }],
      },
      {
        job: "j-poll",
        owner: "did:zu:alice",
        state: "done",
        events: [{ seq: 3, text: "p3" }],
      },
    ];

    const sub = createStreamSubscription<FakeSnapshot, FakeEvent>(
      { city, clock, data, random: createDeterministicRandom(80) },
      {
        cursorStore: { streamKey: "j-poll", maxEntries: 2 },
        fetchSnapshot: async (after) => {
          const idx = pollCursors.length;
          pollCursors.push(after);
          return frames[Math.min(idx, frames.length - 1)] as FakeSnapshot;
        },
        applySnapshot: (snap) => {
          for (const ev of snap.events) appliedEvents.push(ev.seq);
        },
      },
    );

    const run = sub.start();
    await flushMicrotasks();
    expect(pollCursors).toEqual([0]);
    expect(clock.timers[0]?.ms).toBe(600);

    clock.flushNextTimer();
    await flushMicrotasks();
    expect(pollCursors).toEqual([0, 1]);
    expect(clock.timers[0]?.ms).toBe(750);

    clock.flushNextTimer();
    await flushMicrotasks();
    await expect(run).resolves.toMatchObject({ state: "done" });
    expect(pollCursors).toEqual([0, 1, 2]);
    expect(appliedEvents).toEqual([1, 2, 3]);
    expect(sub.getCursor()).toBe(3);

    const resumed = createStreamSubscription<FakeSnapshot, FakeEvent>(
      { city, clock, data, random: createDeterministicRandom(81) },
      {
        cursorStore: { streamKey: "j-poll", maxEntries: 2 },
        fetchSnapshot: async (after) => ({
          job: "j-poll",
          owner: "did:zu:alice",
          state: "done",
          events: after >= 3 ? [] : [{ seq: 3, text: "p3" }],
        }),
        applySnapshot: () => {},
      },
    );
    await resumed.start();
    expect(resumed.getCursor()).toBe(3);
  });

  test("isolates scope switches mid-stream and rejects unauthorized snapshot owners", async () => {
    const { cell: cityCell, city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    const applied: FakeSnapshot[] = [];
    let pushFrame!: (snap: FakeSnapshot) => void | Promise<void>;

    const sub = createStreamSubscription<FakeSnapshot, FakeEvent>(
      { city, clock: createFakeClock(), random: createDeterministicRandom(90) },
      {
        fetchSnapshot: async () => ({
          job: "j-scope",
          owner: "did:zu:alice",
          state: "running",
          events: [],
        }),
        watch: (_after, onSnap) => {
          pushFrame = onSnap;
          return () => {};
        },
        applySnapshot: (snap) => {
          applied.push(snap);
        },
      },
    );

    const run = sub.start();
    await flushMicrotasks();
    cityCell.set({ did: "did:zu:city-b", me: "did:zu:bob" });

    await expect(run).rejects.toThrow(ServiceScopeChangedError);
    await pushFrame({
      job: "j-scope",
      owner: "did:zu:alice",
      state: "running",
      events: [{ seq: 1, text: "leaked" }],
    });
    expect(applied).toHaveLength(0);

    const foreignSub = createStreamSubscription<FakeSnapshot, FakeEvent>(
      { city, clock: createFakeClock(), random: createDeterministicRandom(91) },
      {
        fetchSnapshot: async () => ({
          job: "j-foreign",
          owner: "did:zu:mallory",
          state: "running",
          events: [{ seq: 1, text: "hijack" }],
        }),
        applySnapshot: (snap) => {
          applied.push(snap);
        },
      },
    );
    await expect(foreignSub.start()).rejects.toMatchObject({ kind: "forbidden", status: 403 });
    expect(applied).toHaveLength(0);
  });
});

describe("Red-Team Adversary A (C1–C10, C13, L515) regressions", () => {
  test("C1, C5 & C6: offline/auth priority over mounted city bridges, static-clock sleep safeguard, and zero leaked fallback setTimeout handles", async () => {
    const { data, store } = createFakeAppData();
    const clock = createFakeClock();
    const { city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    const dirCell = cell<ServiceDirectorySnapshot>(
      makeDirectorySnapshot({
        phase: "offline",
        authState: "authenticated",
        active: { agent: "city" },
      }),
    );

    let wireCalls = 0;
    const svc = createServiceClient(
      {
        city,
        clock,
        "domain.services": dirCell,
        "svc.demos": {
          call: async () => {
            wireCalls += 1;
            return { threadId: "thr_1", state: "running" };
          },
        } as never,
      },
      "svc.demos",
      { requiresAuth: true },
    );
    expect(svc.status().readiness).toBe("offline");
    expect(svc.bridge()).toBeUndefined();

    const outbox = createReliableOutbox({ data, clock, city, random: createDeterministicRandom(101) });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "agent");
    await expect(
      outbox.submit({
        scope,
        requestId: "req-offline-mounted",
        operation: "demos.threads-send",
        idempotent: true,
        payload: { text: "test while offline" },
        meta: { text: "test while offline" },
        send: (requestId) => svc.call("threads-send", { text: "test while offline", requestId }),
      }),
    ).rejects.toMatchObject({ kind: "preflight_offline", dispatched: false });

    expect(wireCalls).toBe(0);
    expect(outbox.getEntry(scope, "req-offline-mounted")?.delivery).toBe("unsent");
    expect(store.get("app/outbox")?.size ?? 0).toBe(0);

    dirCell.set(
      makeDirectorySnapshot({
        phase: "ready",
        authState: "auth_failed",
        active: { agent: "city" },
      }),
    );
    expect(svc.status().readiness).toBe("auth_expired");

    let staticPauseSteps = 0;
    const staticClockSvc = createServiceClient(
      {
        "domain.services": cell<ServiceDirectorySnapshot>(makeDirectorySnapshot({ phase: "discovering", services: [], active: {} })),
        clock: {
          now: () => 50_000,
          pause: async (ms = 0) => {
            staticPauseSteps += Math.max(0, ms);
          },
        },
      },
      "svc.demos",
    );
    await expect(staticClockSvc.waitForReady({ timeoutMs: 2_300 })).rejects.toMatchObject({
      kind: "unavailable",
      word: "timeout",
    });
    expect(staticPauseSteps).toBe(2_300);

    const activeTimers = new Set<unknown>();
    let unrefCount = 0;
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) => {
      const raw = origSetTimeout(() => {
        activeTimers.delete(wrapped);
        fn();
      }, ms);
      const wrapped = {
        raw,
        unref() {
          unrefCount += 1;
        },
      };
      activeTimers.add(wrapped);
      return wrapped as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((handle: unknown) => {
      if (handle && typeof handle === "object" && "raw" in handle) {
        activeTimers.delete(handle);
        origClearTimeout((handle as { raw: ReturnType<typeof setTimeout> }).raw);
      } else {
        origClearTimeout(handle as ReturnType<typeof setTimeout>);
      }
    }) as typeof clearTimeout;

    try {
      const timerDir = cell<ServiceDirectorySnapshot>(makeDirectorySnapshot({ phase: "discovering", services: [], active: {} }));
      const noClockClient = createServiceClient({ "domain.services": timerDir }, "svc.demos");

      const earlyReady = noClockClient.waitForReady({ timeoutMs: 60_000 });
      expect(activeTimers.size).toBe(1);
      expect(unrefCount).toBe(1);
      timerDir.set(makeDirectorySnapshot({ phase: "ready", active: { demos: "city" } }));
      await expect(earlyReady).resolves.toMatchObject({ ready: true });
      expect(activeTimers.size).toBe(0);

      timerDir.set(makeDirectorySnapshot({ phase: "discovering", services: [], active: {} }));
      const abortCtrl = new AbortController();
      const abortedWait = noClockClient.waitForReady({ timeoutMs: 60_000, signal: abortCtrl.signal });
      expect(activeTimers.size).toBe(1);
      abortCtrl.abort();
      await expect(abortedWait).rejects.toMatchObject({ kind: "cancelled" });
      expect(activeTimers.size).toBe(0);

      const disposedWait = noClockClient.waitForReady({ timeoutMs: 60_000 });
      expect(activeTimers.size).toBe(1);
      noClockClient.dispose();
      await expect(disposedWait).rejects.toThrow(ServiceScopeChangedError);
      expect(activeTimers.size).toBe(0);

      const noClockSub = createStreamSubscription(
        {},
        {
          defaultPollMs: 60_000,
          fetchSnapshot: async () => ({ state: "running", events: [{ seq: 1 }] }),
          applySnapshot: () => {},
        },
      );
      const subPromise = noClockSub.start();
      await flushMicrotasks();
      expect(activeTimers.size).toBe(1);
      noClockSub.stop();
      await subPromise;
      expect(activeTimers.size).toBe(0);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  test("L515 & C7: rejects stale scope at submit entry, serializes submit/reconcile/retry per key, and makes accepted strictly absorbing under concurrent observeEcho and dismiss", async () => {
    const { data, store } = createFakeAppData();
    const clock = createFakeClock();
    const { cell: cityCell, city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:bob" });
    let activeScope = formatOutboxScope("did:zu:city-a", "did:zu:bob", "bot-1");
    const staleAliceScope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "bot-1");

    const fencedByCallback = createReliableOutbox({ data, clock }, { activeScopeOf: () => activeScope });
    let staleSends = 0;
    await expect(
      fencedByCallback.submit({
        scope: staleAliceScope,
        requestId: "req-stale-cb",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "wrong user" },
        meta: { text: "wrong user" },
        send: async () => {
          staleSends += 1;
          return { ok: true };
        },
      }),
    ).rejects.toThrow(ServiceScopeChangedError);
    expect(staleSends).toBe(0);
    expect(fencedByCallback.getEntry(staleAliceScope, "req-stale-cb")).toBeUndefined();

    const fencedByCity = createReliableOutbox({ data, clock, city });
    await expect(
      fencedByCity.submit({
        scope: staleAliceScope,
        requestId: "req-stale-city",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "wrong city user" },
        meta: { text: "wrong city user" },
        send: async () => {
          staleSends += 1;
          return { ok: true };
        },
      }),
    ).rejects.toThrow(ServiceScopeChangedError);
    expect(staleSends).toBe(0);
    expect(store.get("app/outbox")?.size ?? 0).toBe(0);

    cityCell.set({ did: "did:zu:city-a", me: "did:zu:alice" });
    activeScope = staleAliceScope;

    const outbox = createReliableOutbox({ data, clock, city }, { activeScopeOf: () => activeScope });
    let wireCount = 0;
    let releaseFirstSend!: (res: ValueMap) => void;

    const inFlightSubmit = outbox.submit({
      scope: activeScope,
      requestId: "req-lock-1",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "serialize me" },
      meta: { ask: "serialize me" },
      send: () => {
        wireCount += 1;
        return new Promise<ValueMap>((resolve) => {
          releaseFirstSend = resolve;
        });
      },
    });
    await flushMicrotasks();
    expect(outbox.getEntry(activeScope, "req-lock-1")?.delivery).toBe("sending");

    let retryResendCalls = 0;
    const concurrentRetry = outbox.retry(activeScope, "req-lock-1", {
      lookupReceipt: async () => ({ found: false }),
      resend: async () => {
        retryResendCalls += 1;
        return { job: "dup" };
      },
    });
    await flushMicrotasks();
    expect(wireCount).toBe(1);
    expect(retryResendCalls).toBe(0);

    releaseFirstSend({ job: "job-1", state: "running" });
    const [subRes, retryRes] = await Promise.all([inFlightSubmit, concurrentRetry]);
    expect(subRes.entry.delivery).toBe("accepted");
    expect(retryRes).toMatchObject({ status: "accepted", recovered: true, resent: false });
    expect(retryResendCalls).toBe(0);

    await expect(
      outbox.submit({
        scope: activeScope,
        requestId: "req-echo-race",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "race with echo" },
        meta: { text: "race with echo" },
        send: async () => {
          throw { word: "timeout", status: 408, message: "Timed out" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });
    expect(outbox.getEntry(activeScope, "req-echo-race")?.delivery).toBe("unknown");

    let releaseLookup!: (res: { readonly found: false }) => void;
    let resendAfterEchoCalls = 0;
    const recPromise = outbox.reconcile(activeScope, {
      lookupReceipt: () =>
        new Promise<{ readonly found: false }>((resolve) => {
          releaseLookup = resolve;
        }),
      resend: async () => {
        resendAfterEchoCalls += 1;
        throw { word: "bad", status: 400, message: "Should never run" };
      },
    });
    await flushMicrotasks();

    await outbox.observeEcho(activeScope, "req-echo-race", "running", { job: "job-echo" });
    expect(outbox.getEntry(activeScope, "req-echo-race")?.delivery).toBe("accepted");

    let submitWhileReconcilingSends = 0;
    const submitWaitingOnReconcile = outbox.submit({
      scope: activeScope,
      requestId: "req-echo-race",
      operation: "agent.say",
      idempotent: true,
      payload: { text: "race with echo" },
      meta: { text: "race with echo" },
      send: async () => {
        submitWhileReconcilingSends += 1;
        return { job: "dup" };
      },
    });

    releaseLookup({ found: false });
    const [recOutcomes, waitedSubmit] = await Promise.all([recPromise, submitWaitingOnReconcile]);
    expect(resendAfterEchoCalls).toBe(0);
    expect(submitWhileReconcilingSends).toBe(0);
    expect(recOutcomes[0]).toMatchObject({ status: "accepted", recovered: true, resent: false });
    expect(waitedSubmit).toMatchObject({ recovered: true });
    expect(outbox.getEntry(activeScope, "req-echo-race")?.delivery).toBe("accepted");
  });

  test("C8, C9, C13 & durable deletion hydration: retries transient data.read failure, adopts hydrated dedupeSlot requestId with receipt-first recovery, transitions passive { found: false } to unsent and terminal resend errors to rejected, retries rate_limited rejections, and durably deletes dismissed entries", async () => {
    const { data } = createFakeAppData();
    const clock = createFakeClock(20_000);
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "composer");

    const crashOutbox = createReliableOutbox({ data, clock, random: createDeterministicRandom(202) });
    let releaseHung!: () => void;
    const hung = crashOutbox.submit({
      scope,
      dedupeSlot: "send-btn",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "hydrate my slot" },
      meta: { ask: "hydrate my slot" },
      send: () =>
        new Promise<ValueMap>((resolve) => {
          releaseHung = () => resolve({ job: "late" });
        }),
    });
    await flushMicrotasks();
    const persistedEntries = crashOutbox.entries(scope);
    expect(persistedEntries).toHaveLength(1);
    const originalSlotId = persistedEntries[0]?.requestId ?? "";
    expect(originalSlotId).not.toBe("");

    let failNextRead = true;
    const flakyData: AppData = {
      async read(type) {
        if (failNextRead) {
          failNextRead = false;
          throw new Error("SQLite busy");
        }
        return data.read(type);
      },
      write: (type, key, val) => data.write(type, key, val),
      remove: (type, key) => data.remove(type, key),
    };

    const bootedOutbox = createReliableOutbox({ data: flakyData, clock, random: createDeterministicRandom(999) });
    const firstFailedLoad = await bootedOutbox.loadScope(scope);
    expect(firstFailedLoad).toEqual([]);

    let postBootSends = 0;
    const recoveredViaSlot = await bootedOutbox.submit({
      scope,
      dedupeSlot: "send-btn",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "hydrate my slot" },
      meta: { ask: "hydrate my slot" },
      lookupReceipt: async (entry) => {
        expect(entry.requestId).toBe(originalSlotId);
        return {
          found: true,
          receipt: { job: "job-from-receipt", state: "running" },
          value: { job: "job-from-receipt", state: "running" },
          execution: "running",
        };
      },
      send: async () => {
        postBootSends += 1;
        return { job: "duplicate-job", state: "queued" };
      },
    });
    expect(postBootSends).toBe(0);
    expect(recoveredViaSlot.requestId).toBe(originalSlotId);
    expect(recoveredViaSlot.recovered).toBe(true);
    expect(recoveredViaSlot.entry.delivery).toBe("accepted");
    releaseHung();
    await hung;

    let nonIdemSends = 0;
    await expect(
      bootedOutbox.submit({
        scope,
        requestId: "req-non-idem-c8",
        operation: "legacy.transfer",
        idempotent: false,
        payload: { amount: 1 },
        meta: { amount: 1 },
        send: async () => {
          nonIdemSends += 1;
          throw { word: "timeout", status: 408, message: "Timeout" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });
    expect(nonIdemSends).toBe(1);
    expect(bootedOutbox.getEntry(scope, "req-non-idem-c8")?.delivery).toBe("unknown");

    await expect(
      bootedOutbox.submit({
        scope,
        requestId: "req-non-idem-c8",
        operation: "legacy.transfer",
        idempotent: false,
        payload: { amount: 1 },
        meta: { amount: 1 },
        lookupReceipt: async () => ({ found: false }),
        send: async () => {
          nonIdemSends += 1;
          return { ok: true };
        },
      }),
    ).rejects.toMatchObject({ kind: "transport_uncertain" });
    expect(nonIdemSends).toBe(1);
    expect(bootedOutbox.getEntry(scope, "req-non-idem-c8")?.delivery).toBe("unknown");

    await expect(
      bootedOutbox.submit({
        scope,
        requestId: "req-passive-miss",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "passive miss" },
        meta: { text: "passive miss" },
        send: async () => {
          throw { word: "timeout", status: 408, message: "Timeout" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });

    const passiveRes = await bootedOutbox.retry(scope, "req-passive-miss", {
      lookupReceipt: async () => ({ found: false }),
    });
    expect(passiveRes).toMatchObject({ status: "unsent", resent: false, recovered: false });
    const unsentAfterPassive = bootedOutbox.getEntry(scope, "req-passive-miss");
    expect(unsentAfterPassive).toMatchObject({
      delivery: "unsent",
      errorCode: "not_delivered",
      errorMessage: "Message not sent",
    });
    if (unsentAfterPassive) {
      expect(deliveryStatusCopy(unsentAfterPassive)).toBe("Message not sent");
    }

    await expect(
      bootedOutbox.submit({
        scope,
        requestId: "req-bad-resend",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "bad payload" },
        meta: { text: "bad payload" },
        send: async () => {
          throw { word: "timeout", status: 408, message: "Timeout" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });

    const rejectedResend = await bootedOutbox.retry(scope, "req-bad-resend", {
      lookupReceipt: async () => ({ found: false }),
      resend: async () => {
        throw { word: "bad", status: 400, message: "Invalid prompt" };
      },
    });
    expect(rejectedResend).toMatchObject({ status: "rejected", resent: true, recovered: false });
    expect(bootedOutbox.getEntry(scope, "req-bad-resend")?.delivery).toBe("rejected");

    await expect(
      bootedOutbox.submit({
        scope,
        requestId: "req-429",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "rate limited" },
        meta: { text: "rate limited" },
        send: async () => {
          throw { word: "full", status: 429, message: "Too many requests" };
        },
      }),
    ).rejects.toMatchObject({ word: "full" });
    expect(bootedOutbox.getEntry(scope, "req-429")).toMatchObject({
      delivery: "rejected",
      errorCode: "rate_limited",
    });

    const retried429 = await bootedOutbox.retry(scope, "req-429", {
      lookupReceipt: async () => ({ found: false }),
      resend: async (id) => ({ job: "j-after-429", requestId: id }),
      initialExecution: "running",
    });
    expect(retried429).toMatchObject({ status: "accepted", resent: true, recovered: false });
    expect(bootedOutbox.getEntry(scope, "req-429")).toMatchObject({
      delivery: "accepted",
      execution: "running",
    });

    await expect(bootedOutbox.dismiss(scope, "req-non-idem-c8")).resolves.toBe(true);
    await expect(bootedOutbox.dismiss(scope, originalSlotId)).resolves.toBe(true);

    const freshAfterDismiss = createReliableOutbox({ data, clock });
    const rehydrated = await freshAfterDismiss.loadScope(scope);
    const rehydratedIds = rehydrated.map((entry) => entry.requestId);
    expect(rehydratedIds).not.toContain("req-non-idem-c8");
    expect(rehydratedIds).not.toContain(originalSlotId);
    expect(rehydrated.find((entry) => entry.requestId === "req-passive-miss")?.delivery).toBe("unsent");
  });

  test("C10 & multi-key cursorStore: accepts non-contiguous baseline seqs without false gap healing, resets cursor downward on checkpoint restore, and evicts multi-key LRU cursors under tied timestamps", async () => {
    const { data } = createFakeAppData();
    const clock = createFakeClock(50_000);
    const { city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });

    interface Ev {
      readonly seq: number;
      readonly label: string;
    }
    interface Snap {
      readonly owner: string;
      readonly state: "running" | "done";
      readonly events: readonly Ev[];
    }

    let watchConnects = 0;
    let gapFetchCalls = 0;
    let pushBaselineWatch!: (snap: Snap) => Promise<void> | void;
    const appliedBatches: number[][] = [];

    const baselineSub = createStreamSubscription<Snap, Ev>(
      { city, clock, data },
      {
        cursorStore: { streamKey: "job-checkpoint", maxEntries: 2 },
        fetchSnapshot: async () => {
          gapFetchCalls += 1;
          return { owner: "did:zu:alice", state: "running", events: [] };
        },
        watch: (_after, onSnap) => {
          watchConnects += 1;
          pushBaselineWatch = onSnap;
          return () => {};
        },
        applySnapshot: (snap) => {
          appliedBatches.push(snap.events.map((e) => e.seq));
        },
      },
    );

    const baselineRun = baselineSub.start();
    await flushMicrotasks();
    expect(watchConnects).toBe(1);

    await pushBaselineWatch({
      owner: "did:zu:alice",
      state: "done",
      events: [
        { seq: 1, label: "a" },
        { seq: 2, label: "b" },
        { seq: 5, label: "e" },
        { seq: 6, label: "f" },
      ],
    });
    await baselineRun;
    expect(gapFetchCalls).toBe(0);
    expect(watchConnects).toBe(1);
    expect(baselineSub.getCursor()).toBe(6);
    expect(appliedBatches).toEqual([[1, 2, 5, 6]]);

    let restoredPollStep = 0;
    const restoredDelivered: number[] = [];
    const restoredSub = createStreamSubscription<Snap, Ev>(
      { city, clock, data },
      {
        cursorStore: { streamKey: "job-checkpoint", maxEntries: 2 },
        fetchSnapshot: async (after) => {
          restoredPollStep += 1;
          if (restoredPollStep === 1) {
            expect(after).toBe(6);
            return {
              owner: "did:zu:alice",
              state: "running",
              events: [
                { seq: 1, label: "a" },
                { seq: 2, label: "b" },
                { seq: 3, label: "c" },
              ],
            };
          }
          if (after === 0) {
            return {
              owner: "did:zu:alice",
              state: "running",
              events: [
                { seq: 1, label: "a" },
                { seq: 2, label: "b" },
                { seq: 3, label: "c" },
              ],
            };
          }
          return {
            owner: "did:zu:alice",
            state: "done",
            events: [
              { seq: 4, label: "d-after-restore" },
              { seq: 5, label: "e-after-restore" },
            ],
          };
        },
        applySnapshot: (snap, info) => {
          if (info.isFullSnapshot) {
            restoredDelivered.length = 0;
          }
          for (const ev of snap.events) restoredDelivered.push(ev.seq);
        },
      },
    );

    const restoredRun = restoredSub.start();
    await flushMicrotasks();
    expect(restoredSub.getCursor()).toBe(5);
    await restoredRun;
    expect(restoredDelivered).toEqual([1, 2, 3, 4, 5]);

    const cursorRowsAfterRestore = await data.read("app/stream-cursors");
    expect(cursorRowsAfterRestore).toHaveLength(1);
    expect(cursorRowsAfterRestore[0]?.value.cursor).toBe(5);

    for (const streamKey of ["stream-k1", "stream-k2", "stream-k3"]) {
      const sSub = createStreamSubscription<Snap, Ev>(
        { city, clock, data },
        {
          cursorStore: { streamKey, maxEntries: 2 },
          fetchSnapshot: async () => ({
            owner: "did:zu:alice",
            state: "done",
            events: [{ seq: 2, label: streamKey }],
          }),
          applySnapshot: () => {},
        },
      );
      await sSub.start();
    }

    const boundedCursorRows = await data.read("app/stream-cursors");
    expect(boundedCursorRows).toHaveLength(2);
    expect(boundedCursorRows.some((row) => row.value.streamKey === "stream-k3")).toBe(true);
  });

  test("covers service-client, outbox, idempotency-store, and stream-subscription edge boundaries", async () => {
    expect(classifyServiceFailure({ word: 42, err: "deny" })).toMatchObject({ kind: "forbidden" });
    expect(classifyServiceFailure({ word: "", err: "auth" })).toMatchObject({ kind: "auth_expired" });
    expect(classifyServiceFailure(new Error("socket dropped"), { dispatched: true })).toMatchObject({
      kind: "transport_uncertain",
    });
    expect(classifyServiceFailure({ word: "offline" }, { dispatched: true })).toMatchObject({
      kind: "transport_uncertain",
    });

    let unsubscribedChanged = 0;
    const dirCell = cell<ServiceDirectorySnapshot>(makeDirectorySnapshot({ phase: "discovering", services: [], active: {} }));
    const edgeClient = createServiceClient(
      {
        "domain.services": dirCell,
        "svc.ai": null as never,
        on(_name, _listener) {
          return () => {
            unsubscribedChanged += 1;
          };
        },
      },
      "svc.ai",
    );

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(edgeClient.waitForReady({ signal: preAborted.signal })).rejects.toMatchObject({
      kind: "cancelled",
      dispatched: false,
    });

    const epochWait = edgeClient.waitForReady();
    dirCell.set(makeDirectorySnapshot({ phase: "discovering", ownerEpoch: 2, services: [], active: {} }));
    await expect(epochWait).rejects.toMatchObject({ kind: "cancelled", dispatched: false });

    dirCell.set(makeDirectorySnapshot({ phase: "ready", ownerEpoch: 2, active: { ai: "city" } }));
    await expect(edgeClient.call("chat", { messages: [] })).rejects.toMatchObject({
      kind: "unavailable",
      dispatched: false,
    });

    edgeClient.dispose();
    expect(unsubscribedChanged).toBe(1);

    const { data } = createFakeAppData();
    const clock = createFakeClock(30_000);
    const { cell: cityCell, city } = createFakeCity({ did: "did:zu:city-a", me: "did:zu:alice" });
    const scope = formatOutboxScope("did:zu:city-a", "did:zu:alice", "edge");

    const tightOutbox = createReliableOutbox(
      { data, clock, city, random: createDeterministicRandom(303) },
      {
        maxEntryBytes: 512,
        maxEntriesPerScope: 3,
      },
    );

    const bigReceiptRes = await tightOutbox.submit({
      scope,
      requestId: "req-strip-big-receipt",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "compact" },
      meta: { ask: "compact" },
      send: async () => ({ job: "j-big", blob: "r".repeat(600) }),
      initialExecution: "completed",
    });
    expect(bigReceiptRes.entry.unsaved).toBeUndefined();

    await tightOutbox.submit({
      scope,
      requestId: "req-keep-small-receipt",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "small" },
      meta: { ask: "small" },
      send: async () => ({ job: "j-small", tag: "v1" }),
      initialExecution: "completed",
    });
    await tightOutbox.submit({
      scope,
      requestId: "req-third-within-cap",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "third" },
      meta: { ask: "third" },
      send: async () => ({ job: "j-third" }),
      initialExecution: "completed",
    });
    await tightOutbox.prune(scope);
    expect(tightOutbox.entries(scope)).toHaveLength(3);

    let replaySends = 0;
    const replayAccepted = await tightOutbox.submit({
      scope,
      requestId: "req-keep-small-receipt",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "small" },
      meta: { ask: "small" },
      send: async () => {
        replaySends += 1;
        return { job: "unexpected" };
      },
    });
    expect(replaySends).toBe(0);
    expect(replayAccepted.recovered).toBe(true);
    expect(replayAccepted.receipt).toEqual({ job: "j-small", tag: "v1" });

    const reloadedTight = createReliableOutbox({ data, clock, city });
    await reloadedTight.loadScope(scope);
    expect(reloadedTight.getEntry(scope, "req-keep-small-receipt")?.receipt).toEqual({ job: "j-small", tag: "v1" });
    await expect(
      reloadedTight.submit({
        scope,
        requestId: "req-keep-small-receipt",
        operation: "agent.start",
        idempotent: true,
        payload: { ask: "DIFFERENT_ON_DISK" },
        meta: { ask: "DIFFERENT_ON_DISK" },
        send: async () => ({ job: "bad" }),
      }),
    ).rejects.toMatchObject({ kind: "conflict", status: 409 });

    let releaseInFlight!: (v: ValueMap) => void;
    const pFlight = tightOutbox.submit({
      scope,
      requestId: "req-inflight-conflict",
      dedupeSlot: "slot-diff",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "first" },
      meta: { ask: "first" },
      send: () =>
        new Promise<ValueMap>((resolve) => {
          releaseInFlight = resolve;
        }),
    });
    await expect(
      tightOutbox.submit({
        scope,
        requestId: "req-inflight-conflict",
        operation: "agent.start",
        idempotent: true,
        payload: { ask: "second" },
        meta: { ask: "second" },
        send: async () => ({ job: "bad" }),
      }),
    ).rejects.toMatchObject({ kind: "conflict", status: 409 });
    releaseInFlight({ job: "ok" });
    await pFlight;

    await expect(
      tightOutbox.submit({
        scope,
        dedupeSlot: "slot-diff-payload",
        operation: "agent.start",
        idempotent: true,
        payload: { ask: "p1" },
        meta: { ask: "p1" },
        send: async () => {
          throw { word: "timeout", status: 408, message: "Timeout" };
        },
      }),
    ).rejects.toMatchObject({ word: "timeout" });

    const diffSlotPayload = await tightOutbox.submit({
      scope,
      dedupeSlot: "slot-diff-payload",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "p2" },
      meta: { ask: "p2" },
      send: async (id) => ({ job: "j-p2", id }),
    });
    expect(diffSlotPayload.entry.delivery).toBe("accepted");

    let releaseMidSwitch!: (v: ValueMap) => void;
    const midSwitchSubmit = tightOutbox.submit({
      scope,
      requestId: "req-mid-city-switch",
      operation: "agent.start",
      idempotent: true,
      payload: { ask: "switch mid send" },
      meta: { ask: "switch mid send" },
      send: () =>
        new Promise<ValueMap>((resolve) => {
          releaseMidSwitch = resolve;
        }),
    });
    await flushMicrotasks();
    cityCell.set({ did: "did:zu:city-a", me: "did:zu:bob" });
    releaseMidSwitch({ job: "late-alice" });
    await expect(midSwitchSubmit).rejects.toMatchObject({
      name: "ServiceScopeChangedError",
      dispatched: true,
    });

    cityCell.set({ did: "did:zu:city-a", me: "did:zu:alice" });
    await expect(
      tightOutbox.submit({
        scope,
        requestId: "req-unsent-retry-offline",
        operation: "agent.say",
        idempotent: true,
        payload: { text: "unsent" },
        meta: { text: "unsent" },
        preflight: () => {
          throw new ServiceClientError({
            kind: "preflight_offline",
            word: "offline",
            status: 0,
            service: "agent",
            message: "Offline",
            dispatched: false,
          });
        },
        send: async () => ({ ok: true }),
      }),
    ).rejects.toMatchObject({ kind: "preflight_offline" });

    const offlineRetryOut = await tightOutbox.retry(scope, "req-unsent-retry-offline", {
      lookupReceipt: async () => ({ found: false }),
      resend: async () => {
        throw new ServiceClientError({
          kind: "preflight_offline",
          word: "offline",
          status: 0,
          service: "agent",
          message: "Still offline",
          dispatched: false,
        });
      },
    });
    expect(offlineRetryOut.recovered).toBe(false);
    expect(offlineRetryOut.status).toBe("unsent");

    const lookupFailOut = await tightOutbox.retry(scope, "req-mid-city-switch", {
      lookupReceipt: async () => {
        throw new Error("lookup network error");
      },
    });
    expect(lookupFailOut.recovered).toBe(false);
    expect(lookupFailOut.status).toBe("unknown");

    let failIdemRead = true;
    const flakyIdemData: AppData = {
      async read(type) {
        if (failIdemRead) {
          failIdemRead = false;
          throw new Error("Idem read busy");
        }
        return data.read(type);
      },
      write: (type, key, val) => data.write(type, key, val),
      remove: (type, key) => data.remove(type, key),
    };
    const idemStore = createOutboxIdempotencyStore({ data: flakyIdemData, clock, city }, { maxEntriesPerScope: 2, ttlMs: 5_000 });
    expect(await idemStore.get("app", "cmd", "k1")).toBeUndefined();
    await idemStore.set({
      app: "app",
      command: "cmd",
      key: "k1",
      requestHash: "h1",
      outcome: { ok: true, data: { v: 1 } },
      createdAt: clock.now(),
    });
    clock.advance(100);
    await idemStore.set({
      app: "app",
      command: "cmd",
      key: "k2",
      requestHash: "h2",
      outcome: { ok: true, data: { v: 2 } },
      createdAt: clock.now(),
    });
    clock.advance(100);
    await idemStore.set({
      app: "app",
      command: "cmd",
      key: "k3",
      requestHash: "h3",
      outcome: { ok: true, data: { v: 3 } },
      createdAt: clock.now(),
    });
    expect(await idemStore.get("app", "cmd", "k1")).toBeUndefined();
    expect(await idemStore.get("app", "cmd", "k3")).toBeDefined();
    clock.advance(6_000);
    expect(await idemStore.get("app", "cmd", "k3")).toBeUndefined();

    const { data: cursorData } = createFakeAppData();
    let cursorWrites = 0;
    const trackedCursorData: AppData = {
      read: (type) => cursorData.read(type),
      async write(type, key, val) {
        cursorWrites += 1;
        return cursorData.write(type, key, val);
      },
      remove: (type, key) => cursorData.remove(type, key),
    };

    const noStoreSub = createStreamSubscription(
      { data: trackedCursorData, clock },
      {
        fetchSnapshot: async () => ({ state: "done", events: [null, { seq: 1 }] as unknown as { seq: number }[] }),
        applySnapshot: () => {},
      },
    );
    await noStoreSub.start();
    expect(cursorWrites).toBe(0);

    await cursorData.write("app/stream-cursors", `${encodeURIComponent("did:zu:city-a:did:zu:alice")}:corrupt`, {
      scope: "did:zu:other:did:zu:eve",
      streamKey: "corrupt",
      cursor: 99,
      updatedAt: 1,
    });

    let watchThrowsOnce = true;
    let watchOpens = 0;
    let pushEdgeSnap!: (snap: { owner: string; state: string; events: { seq: number }[] }) => Promise<void> | void;
    const edgeSub = createStreamSubscription(
      { city, clock, data: trackedCursorData },
      {
        initialCursor: 2,
        cursorStore: { streamKey: "corrupt" },
        fetchSnapshot: async () => ({ owner: "did:zu:alice", state: "done", events: [{ seq: 3 }] }),
        watch: (_after, onSnap) => {
          watchOpens += 1;
          pushEdgeSnap = onSnap;
          if (watchThrowsOnce) {
            watchThrowsOnce = false;
            throw { word: "busy", status: 503, message: "Watch busy" };
          }
          return () => {};
        },
        applySnapshot: () => {},
      },
    );
    const edgeRun = edgeSub.start();
    await flushMicrotasks();
    expect(edgeSub.getCursor()).toBe(2);
    expect(edgeSub.status().consecutiveErrors).toBe(1);

    edgeSub.wake("reconnect");
    expect(edgeSub.status().consecutiveErrors).toBe(0);
    expect(watchOpens).toBe(2);

    const writesBeforeDup = cursorWrites;
    await pushEdgeSnap({ owner: "did:zu:alice", state: "running", events: [{ seq: 2 }] });
    expect(edgeSub.phase()).toBe("live");
    expect(cursorWrites).toBe(writesBeforeDup);

    edgeSub.wake("reconnect");
    expect(watchOpens).toBe(3);

    edgeSub.wake("queued");
    await pushEdgeSnap({ owner: "did:zu:alice", state: "done", events: [{ seq: 4 }] });
    await flushMicrotasks();
    expect(watchOpens).toBe(4);
    await pushEdgeSnap({ owner: "did:zu:alice", state: "done", events: [{ seq: 4 }, { seq: 5 }] });
    await edgeRun;
    expect(edgeSub.getCursor()).toBe(5);

    const pauseFailSub = createStreamSubscription(
      {
        clock: {
          now: () => 1_000,
          pause: () => Promise.reject(new Error("clock disposed")),
        },
      },
      {
        fetchSnapshot: async () => {
          throw { word: "busy", status: 503, message: "Busy" };
        },
        applySnapshot: () => {},
      },
    );
    await expect(pauseFailSub.start()).rejects.toThrow("clock disposed");
  });
});
