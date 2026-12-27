import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test, vi } from "vitest";
import { projectCommittedChat } from "../src/chat.ts";
import { createTurnCache, MAX_CACHED_ENTRIES_PER_CITY, MAX_CACHED_JOBS_PER_CITY, turnCacheDbName } from "../src/client/turn-cache.ts";
import * as demosApp from "../src/index.ts";
import type { CachedJobMeta, DemosModel, DemosTurnEntry } from "../src/model.ts";
import type { RemoteThreadSnapshot, RemoteThreadSubscribeSnapshot } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { makeWireMessage } from "./test-entries.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const NOW = 1_700_000_000_000;

function makeJobMeta(
  job: string,
  overrides: Partial<Omit<CachedJobMeta, "conversationId">> & { readonly conversationId?: number | undefined } = {},
): CachedJobMeta {
  const { conversationId, ...rest } = overrides;
  const resolvedConv = "conversationId" in overrides ? conversationId : 1;
  return {
    cityDid: CITY,
    job,
    ...(resolvedConv !== undefined ? { conversationId: resolvedConv } : {}),
    bot: "demos",
    owner: ADA,
    scope: "self",
    role: "general",
    state: "done",
    ask: `Ask for ${job}`,
    steps: 1,
    tokens: 10,
    plan: [],
    checkpoints: [],
    deliverables: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...rest,
  };
}

function makeEntry(entryId: number, kind = "user", text = `Entry ${entryId}`): DemosTurnEntry {
  return {
    entryId,
    kind,
    at: NOW + entryId,
    text,
    ...(kind === "user" ? { data: JSON.stringify({ inChat: true }) } : {}),
  };
}

function createFakeIdbFactory() {
  const databases = new Map<
    string,
    Map<
      string,
      { keyPath: readonly string[]; indexes: Map<string, string | readonly string[]>; rows: Map<string, Record<string, unknown>> }
    >
  >();
  const openedSchemas = new Map<string, { keyPath: readonly string[]; indexes: string[] }>();
  const deletedNames: string[] = [];

  const extractKey = (row: Record<string, unknown>, path: string | readonly string[]) => {
    if (typeof path === "string") return JSON.stringify(row[path]);
    return JSON.stringify(path.map((k) => row[k]));
  };

  const matchRange = (row: Record<string, unknown>, path: string | readonly string[], query: unknown): boolean => {
    if (query === undefined) return true;
    if (typeof path === "string") return row[path] === query;
    if (query && typeof query === "object" && "lower" in query && "upper" in query) {
      const lower = (query as { lower: readonly unknown[] }).lower;
      const upper = (query as { upper: readonly unknown[] }).upper;
      return path.every((k, i) => {
        const v = row[k];
        const lo = lower[i];
        const hi = upper[i];
        if (typeof v === "number" && typeof lo === "number" && typeof hi === "number") return v >= lo && v <= hi;
        return String(v) >= String(lo) && String(v) <= String(hi);
      });
    }
    return extractKey(row, path) === JSON.stringify(query);
  };

  const makeReq = <T>(fn: () => T): IDBRequest<T> => {
    const req: { result?: T; error?: DOMException | null; onsuccess?: (() => void) | null; onerror?: (() => void) | null } = {};
    queueMicrotask(() => {
      try {
        req.result = fn();
        req.onsuccess?.();
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const factory = {
    open(name: string) {
      const req: {
        result?: IDBDatabase;
        onupgradeneeded?: (() => void) | null;
        onsuccess?: (() => void) | null;
        onerror?: (() => void) | null;
      } = {};
      queueMicrotask(() => {
        let stores = databases.get(name);
        const needsUpgrade = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const dbStores = stores;
        const db = {
          objectStoreNames: { contains: (s: string) => dbStores.has(s) },
          createObjectStore(storeName: string, opts: { keyPath: readonly string[] }) {
            const store = {
              keyPath: opts.keyPath,
              indexes: new Map<string, string | readonly string[]>(),
              rows: new Map<string, Record<string, unknown>>(),
            };
            dbStores.set(storeName, store);
            openedSchemas.set(`${name}:${storeName}`, { keyPath: opts.keyPath, indexes: [] });
            return {
              createIndex(idxName: string, keyPath: string | readonly string[]) {
                store.indexes.set(idxName, keyPath);
                openedSchemas.get(`${name}:${storeName}`)?.indexes.push(idxName);
              },
            };
          },
          transaction(_names: string | string[]) {
            const tx: { oncomplete?: (() => void) | null; onerror?: (() => void) | null; onabort?: (() => void) | null } = {};
            let scheduled = false;
            const touch = () => {
              if (!scheduled) {
                scheduled = true;
                setTimeout(() => tx.oncomplete?.(), 0);
              }
            };
            return Object.assign(tx, {
              objectStore(storeName: string) {
                const st = dbStores.get(storeName);
                if (!st) throw new Error(`Missing store ${storeName}`);
                return {
                  put(val: Record<string, unknown>) {
                    touch();
                    st.rows.set(extractKey(val, st.keyPath), structuredClone(val));
                  },
                  delete(key: readonly unknown[]) {
                    touch();
                    st.rows.delete(JSON.stringify(key));
                  },
                  index(idxName: string) {
                    const idxPath = st.indexes.get(idxName);
                    if (!idxPath) throw new Error(`Missing index ${idxName}`);
                    return {
                      getAll(query: unknown) {
                        touch();
                        return makeReq(() =>
                          [...st.rows.values()].filter((row) => matchRange(row, idxPath, query)).map((row) => structuredClone(row)),
                        );
                      },
                    };
                  },
                };
              },
            });
          },
          close() {},
        } as unknown as IDBDatabase;
        req.result = db;
        if (needsUpgrade) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req as unknown as IDBOpenDBRequest;
    },
    deleteDatabase(name: string) {
      deletedNames.push(name);
      databases.delete(name);
      return makeReq(() => undefined) as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return { factory, databases, openedSchemas, deletedNames };
}

describe("0143 offline IndexedDB turn cache and ReliableOutbox requestId reconciliation", () => {
  test("creates per-account IndexedDB stores with expected keyPaths, isolates accounts and forks, never persists live/queued, and wipes on sign-out", async () => {
    const fake = createFakeIdbFactory();
    const prevKeyRange = globalThis.IDBKeyRange;
    globalThis.IDBKeyRange = { bound: (lower: unknown, upper: unknown) => ({ lower, upper }) } as unknown as typeof IDBKeyRange;
    try {
      let account = ADA;
      const cache = createTurnCache(() => account, fake.factory);
      const jobMeta = makeJobMeta("job-1", { conversationId: 10 });
      await cache.putJob({
        ...jobMeta,
        live: { phase: "streaming", text: "ephemeral" },
        queued: [{ submissionId: 1, mode: "steer", text: "pending" }],
        draftText: "ephemeral",
      } as CachedJobMeta);
      await cache.appendEntries(CITY, "job-1", 10, [
        makeEntry(0, "user", "non-positive"),
        makeEntry(-3, "user", "negative"),
        makeEntry(1, "user", "Original prompt"),
        { entryId: 2, kind: "assistant", at: NOW + 2, mode: "final", text: "Conv 10 reply" },
      ]);
      await cache.appendEntries(CITY, "job-1", 11, [
        makeEntry(1, "user", "Forked prompt"),
        { entryId: 2, kind: "assistant", at: NOW + 3, mode: "final", text: "Conv 11 fork reply" },
      ]);

      const dbNameAda = turnCacheDbName(ADA);
      expect(dbNameAda).toMatch(/^pol-demos-cache:[a-f0-9]+$/);
      expect(fake.openedSchemas.get(`${dbNameAda}:jobs`)?.keyPath).toEqual(["cityDid", "job"]);
      expect(fake.openedSchemas.get(`${dbNameAda}:entries`)?.keyPath).toEqual(["cityDid", "conversationId", "entryId"]);
      expect(fake.openedSchemas.get(`${dbNameAda}:entries`)?.indexes).toContain("byJob");

      const loadedJobs = await cache.loadJobs(CITY);
      expect(loadedJobs).toHaveLength(1);
      expect(loadedJobs[0]).not.toHaveProperty("live");
      expect(loadedJobs[0]).not.toHaveProperty("queued");
      expect(loadedJobs[0]).not.toHaveProperty("draftText");

      const conv10 = await cache.loadLatestEntries(CITY, "job-1", 10, 50);
      const conv11 = await cache.loadLatestEntries(CITY, "job-1", 11, 50);
      expect(conv10.map((e) => [e.entryId, e.text])).toEqual([
        [1, "Original prompt"],
        [2, "Conv 10 reply"],
      ]);
      expect(conv11.map((e) => [e.entryId, e.text])).toEqual([
        [1, "Forked prompt"],
        [2, "Conv 11 fork reply"],
      ]);

      account = BOB;
      expect(await cache.loadJobs(CITY)).toEqual([]);
      expect(await cache.loadLatestEntries(CITY, "job-1", 10, 50)).toEqual([]);

      await cache.clearAccount?.(ADA);
      expect(fake.deletedNames).toContain(dbNameAda);
      account = ADA;
      expect(await cache.loadJobs(CITY)).toEqual([]);
    } finally {
      globalThis.IDBKeyRange = prevKeyRange;
    }
  });

  test("in-memory fallback enforces 50 jobs and 5,000 entries per city LRU caps and fork isolation without colliding on undefined conversationId", async () => {
    const cache = createTurnCache(() => ADA);
    for (let i = 1; i <= MAX_CACHED_JOBS_PER_CITY + 5; i++) {
      const job = `job-${i}`;
      await cache.putJob(makeJobMeta(job, { conversationId: undefined, updatedAt: NOW + i }));
      await cache.appendEntries(CITY, job, undefined, [makeEntry(1, "user", `Ask ${i}`)]);
    }
    const jobs = await cache.loadJobs(CITY);
    expect(jobs).toHaveLength(MAX_CACHED_JOBS_PER_CITY);
    expect(jobs[0]?.job).toBe(`job-${MAX_CACHED_JOBS_PER_CITY + 5}`);
    expect(jobs.some((j) => j.job === "job-1")).toBe(false);
    expect(await cache.loadLatestEntries(CITY, "job-1", undefined, 10)).toEqual([]);
    expect((await cache.loadLatestEntries(CITY, "job-6", undefined, 10))[0]?.text).toBe("Ask 6");
    expect((await cache.loadLatestEntries(CITY, "job-7", undefined, 10))[0]?.text).toBe("Ask 7");

    await cache.clearAccount?.(ADA);
    await cache.putJob(makeJobMeta("old-job", { conversationId: 1, updatedAt: NOW }));
    await cache.appendEntries(
      CITY,
      "old-job",
      1,
      Array.from({ length: 1_500 }, (_, i) => makeEntry(i + 1)),
    );
    await cache.putJob(makeJobMeta("new-job", { conversationId: 2, updatedAt: NOW + 10_000 }));
    await cache.appendEntries(
      CITY,
      "new-job",
      2,
      Array.from({ length: 4_000 }, (_, i) => makeEntry(i + 1)),
    );
    const oldKept = await cache.loadLatestEntries(CITY, "old-job", 1, 5_000);
    const newKept = await cache.loadLatestEntries(CITY, "new-job", 2, 5_000);
    expect(oldKept.length + newKept.length).toBe(MAX_CACHED_ENTRIES_PER_CITY);
    expect(newKept).toHaveLength(4_000);
    expect(oldKept).toHaveLength(1_000);
  });

  test("offline reload renders cached committed turns immediately with 0 network calls, survives cold boot, and wipes on sign-out", async () => {
    let account = ADA;
    const sharedCache = createTurnCache(() => account);
    await sharedCache.putJob(
      makeJobMeta("cached-chat-1", {
        conversationId: 42,
        ask: "Summarize solar output",
        text: "Solar array produced 42 kWh today.",
        updatedAt: NOW + 5_000,
      }),
    );
    await sharedCache.appendEntries(CITY, "cached-chat-1", 42, [
      { entryId: 1, kind: "user", at: NOW + 1_000, text: "Summarize solar output", data: JSON.stringify({ inChat: true }) },
      { entryId: 2, kind: "assistant", at: NOW + 5_000, mode: "final", text: "Solar array produced 42 kWh today." },
    ]);

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      offline: true,
      now: NOW + 10_000,
    });
    try {
      const model = device.model<DemosModel>("demos");
      const unregister = model.registerTurnCache?.(sharedCache);
      await device.settle();

      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.job).toBe("cached-chat-1"));
      const snap = model.sources.state.getSnapshot();
      expect(device.calls).toHaveLength(0);
      const { turns } = projectCommittedChat(snap.active, snap.libraryTasks, { owner: ADA, bot: "demos" });
      expect(turns).toMatchObject([
        { kind: "user", text: "Summarize solar output" },
        { kind: "assistant", text: "Solar array produced 42 kWh today." },
      ]);
      expect(await sharedCache.loadJobs(CITY)).toHaveLength(1);

      account = "";
      device.as("", []);
      await device.settle();
      await vi.waitFor(async () => {
        account = ADA;
        expect(await sharedCache.loadJobs(CITY)).toEqual([]);
      });
      unregister?.();
    } finally {
      device.dispose();
    }
  });

  test("ReliableOutbox reconciles requestId via message.requestId, queued.requestId, and threads-get receipt lookup", async () => {
    const job = "reconcile-job-1";
    let startRequestId = "";
    const sayRequestIds: string[] = [];
    let dropSay = false;
    let queuedPhase = false;
    let watchPush: ((snap: RemoteThreadSubscribeSnapshot) => Promise<void> | void) | undefined;

    const threadSummary = (state: "running" | "idle", tokens: number, updatedAt: number) => ({
      threadId: job,
      botId: "demos",
      ownerDid: ADA,
      title: "Initial ask",
      state,
      tokens,
      artifactCount: 0,
      createdAt: NOW,
      updatedAt,
    });

    const app = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        const agent = ctx["svc.demos"];
        if (!agent) throw new Error("Missing agent service");
        demosApp.apply({
          ...ctx,
          "svc.demos": {
            ...agent,
            watch(...args) {
              const [, , next] = args;
              watchPush = next as (snap: RemoteThreadSubscribeSnapshot) => Promise<void> | void;
              return () => {};
            },
          },
        });
      },
    };

    const device = start(app, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") return { threads: [] };
          if (call === "bots-list") return { bots: [] };
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-send") {
            const reqId = String(input.requestId ?? "");
            if (input.threadId === job) {
              sayRequestIds.push(reqId);
              if (dropSay) {
                dropSay = false;
                throw Object.assign(new Error("demos/threads-send: lost HTTP response"), { word: "timeout", status: 504 });
              }
            } else {
              startRequestId = reqId;
            }
            return { threadId: job, state: "running" };
          }
          if (call === "threads-get") {
            if (queuedPhase) {
              const queuedSnap: RemoteThreadSnapshot = {
                thread: threadSummary("running", 8, NOW + 20),
                messages: [
                  makeWireMessage({
                    threadId: job,
                    seq: 1,
                    role: "user",
                    at: NOW,
                    requestId: startRequestId,
                    blocks: [{ kind: "text", text: "Initial ask" }],
                  }),
                ],
                cursor: 1,
                hasMoreBefore: false,
                live: { phase: "thinking" },
                queued: [
                  {
                    dispatchId: "disp_101",
                    requestId: sayRequestIds[0] ?? "",
                    triggerKind: "user",
                    mode: "steer",
                    text: "Queued then committed",
                    createdAt: NOW + 20,
                  },
                ],
              };
              return queuedSnap as unknown as ValueMap;
            }
            const recoveredSnap: RemoteThreadSnapshot = {
              thread: threadSummary("idle", 30, NOW + 500),
              messages: [
                makeWireMessage({
                  threadId: job,
                  seq: 1,
                  role: "user",
                  at: NOW,
                  requestId: startRequestId,
                  blocks: [{ kind: "text", text: "Initial ask" }],
                }),
                makeWireMessage({ threadId: job, seq: 2, role: "bot", at: NOW + 100, blocks: [{ kind: "text", text: "First reply" }] }),
                makeWireMessage({
                  threadId: job,
                  seq: 3,
                  role: "user",
                  at: NOW + 200,
                  requestId: sayRequestIds[0] ?? "",
                  blocks: [{ kind: "text", text: "Queued then committed" }],
                }),
                makeWireMessage({ threadId: job, seq: 4, role: "bot", at: NOW + 300, blocks: [{ kind: "text", text: "Second reply" }] }),
                makeWireMessage({
                  threadId: job,
                  seq: 5,
                  role: "user",
                  at: NOW + 400,
                  requestId: sayRequestIds[1] ?? "",
                  blocks: [{ kind: "text", text: "Lost say recovered by receipt" }],
                }),
                makeWireMessage({
                  threadId: job,
                  seq: 6,
                  role: "bot",
                  at: NOW + 500,
                  blocks: [{ kind: "text", text: "Recovered via threads-get requestId." }],
                }),
              ],
              cursor: 6,
              hasMoreBefore: false,
              queued: [],
            };
            return recoveredSnap as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      expect((await model.commands.dispatch.run({ ask: "Initial ask", bot: "demos" })).ok).toBe(true);
      await vi.waitFor(() => expect(watchPush).toBeDefined());

      await watchPush?.({
        threadId: job,
        state: "running",
        cursor: 1,
        thread: threadSummary("running", 5, NOW + 10),
        messages: [
          makeWireMessage({
            threadId: job,
            seq: 1,
            role: "user",
            at: NOW,
            requestId: startRequestId,
            blocks: [{ kind: "text", text: "Initial ask" }],
          }),
        ],
        events: [],
        live: { phase: "thinking" },
      });

      expect((await model.commands.steer.run({ job, text: "Queued then committed" })).ok).toBe(true);
      const firstReqId = sayRequestIds[0];
      expect(firstReqId).toBeTruthy();
      if (!firstReqId) throw new Error("Missing first requestId");

      queuedPhase = true;
      expect((await model.commands.open.run({ job })).ok).toBe(true);
      expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();
      queuedPhase = false;

      await watchPush?.({
        threadId: job,
        state: "running",
        cursor: 4,
        thread: threadSummary("running", 16, NOW + 300),
        messages: [
          makeWireMessage({ threadId: job, seq: 2, role: "bot", at: NOW + 100, blocks: [{ kind: "text", text: "First reply" }] }),
          makeWireMessage({
            threadId: job,
            seq: 3,
            role: "user",
            at: NOW + 200,
            requestId: firstReqId,
            blocks: [{ kind: "text", text: "Queued then committed" }],
          }),
          makeWireMessage({ threadId: job, seq: 4, role: "bot", at: NOW + 300, blocks: [{ kind: "text", text: "Second reply" }] }),
        ],
        events: [],
        live: { phase: "thinking" },
      });
      expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();

      dropSay = true;
      const lost = await model.commands.steer.run({ job, text: "Lost say recovered by receipt" });
      expect(lost.ok).toBe(false);
      const unknownEntry = model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.delivery === "unknown");
      expect(unknownEntry?.requestId).toBe(sayRequestIds[1]);
      if (!unknownEntry) throw new Error("Missing unknown submission");

      const retried = await model.retrySubmission?.(unknownEntry.requestId);
      expect(retried?.ok).toBe(true);
      expect(sayRequestIds).toHaveLength(2);
      expect(model.sources.state.getSnapshot().active?.text).toBe("Recovered via threads-get requestId.");
      expect(model.sources.state.getSnapshot().pendingSubmissions).toBeUndefined();
    } finally {
      device.dispose();
    }
  });
});
