// @vitest-environment happy-dom

import { cell, type ServiceDirectorySnapshot } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { projectCommittedChat } from "../src/chat.ts";
import * as client from "../src/client/index.ts";
import { createTurnCache } from "../src/client/turn-cache.ts";
import * as demosApp from "../src/index.ts";
import type { CachedJobMeta, DemosModel, DemosTurnEntry } from "../src/model.ts";
import { mergeRemoteViewSnapshot, type RemoteAgentViewPayload } from "../src/remote.ts";
import { personalBotKey } from "../src/roster-sync.ts";
import type { DemosCtx } from "../src/studio.ts";
import { createTurnStore } from "../src/turn-store.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const NOW = Date.UTC(2026, 11, 10, 14, 0);

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let activeRoot: Context | undefined;

afterEach(async () => {
  if (activeRoot) {
    await activeRoot.fiber.dispose();
    activeRoot = undefined;
  }
  document.body.replaceChildren();
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

function seedCoordinator(device: ReturnType<typeof start>, who = ADA): void {
  device.seed(CITY, {
    type: "city/role",
    key: `coord-${who}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who, kind: "coordinator", ok: true },
  });
}

async function seedPersonalBot(device: ReturnType<typeof start>, id: string, name: string): Promise<void> {
  const model = device.model<DemosModel>("demos");
  const cur = model.sources.state.getSnapshot();
  if (cur.bots.some((b) => b.id === id)) return;
  await model.commands.saveBot.run({ id, name, icon: "olive:forest", prompt: "" });
  await model.commands.configure.run({ bot: "demos" });
}

function makeEntries(count: number, prefix: string, startId = 1): DemosTurnEntry[] {
  const out: DemosTurnEntry[] = [];
  for (let i = 0; i < count; i++) {
    const entryId = startId + i;
    const isUser = i % 2 === 0;
    out.push({
      entryId,
      kind: isUser ? "user" : "assistant",
      at: NOW + entryId * 10,
      text: `${prefix} ${isUser ? "prompt" : "reply"} #${entryId}`,
      ...(isUser ? { data: JSON.stringify({ inChat: true }) } : { mode: "final" }),
    });
  }
  return out;
}

function makeViewFrame(
  job: string,
  bot: string,
  conversationId: number,
  entries: readonly DemosTurnEntry[],
  opts?: {
    readonly fromEntryId?: number;
    readonly hasMoreBefore?: boolean;
    readonly ask?: string;
    readonly text?: string;
    readonly updatedAt?: number;
  },
): RemoteAgentViewPayload {
  const from = opts?.fromEntryId;
  const sliced = from !== undefined && from > 0 ? entries.filter((e) => e.entryId >= from) : entries;
  const hasMoreBefore =
    opts?.hasMoreBefore !== undefined ? opts.hasMoreBefore : from !== undefined && from > 0 ? entries.some((e) => e.entryId < from) : false;
  const last = sliced.at(-1) ?? entries.at(-1);
  return {
    job,
    conversationId,
    revision: last?.entryId ?? 0,
    meta: {
      state: "done",
      owner: ADA,
      bot,
      role: "general",
      ask: opts?.ask ?? entries.find((e) => e.kind === "user")?.text ?? job,
      text: opts?.text ?? entries.findLast((e) => e.kind === "assistant")?.text ?? "",
      steps: 1,
      tokens: 40,
      inChat: true,
      createdAt: NOW,
      updatedAt: opts?.updatedAt ?? last?.at ?? NOW + 100,
    },
    entries: sliced,
    ...(hasMoreBefore && sliced[0] ? { beforeEntryId: sliced[0].entryId } : {}),
    hasMoreBefore,
  };
}

function makeJobMeta(job: string, bot: string, conversationId: number, updatedAt: number, extra?: Partial<CachedJobMeta>): CachedJobMeta {
  return {
    cityDid: CITY,
    job,
    conversationId,
    bot,
    owner: ADA,
    scope: "self",
    role: "general",
    state: "done",
    ask: `Ask ${job}`,
    text: `Reply ${job}`,
    steps: 1,
    tokens: 20,
    inChat: true,
    plan: [],
    checkpoints: [],
    deliverables: [],
    createdAt: NOW,
    updatedAt,
    ...extra,
  };
}

interface InstrumentedIdbStats {
  entriesByJobGetAllCalls: number;
  entriesByJobCursorCalls: number;
  entriesByJobCursorDirections: string[];
  entriesByJobCursorSteps: number;
  entriesByCityCountCalls: number;
  entriesByCityGetAllCalls: number;
  jobsByCityCountCalls: number;
  jobsByCityGetAllCalls: number;
}

function createInstrumentedIdbFactory(opDelayMs = 0) {
  const databases = new Map<
    string,
    Map<
      string,
      { keyPath: readonly string[]; indexes: Map<string, string | readonly string[]>; rows: Map<string, Record<string, unknown>> }
    >
  >();
  const stats: InstrumentedIdbStats = {
    entriesByJobGetAllCalls: 0,
    entriesByJobCursorCalls: 0,
    entriesByJobCursorDirections: [],
    entriesByJobCursorSteps: 0,
    entriesByCityCountCalls: 0,
    entriesByCityGetAllCalls: 0,
    jobsByCityCountCalls: 0,
    jobsByCityGetAllCalls: 0,
  };

  const extractKey = (row: Record<string, unknown>, path: string | readonly string[]) => {
    if (typeof path === "string") return JSON.stringify(row[path]);
    return JSON.stringify(path.map((k) => row[k]));
  };

  const compareTuple = (a: readonly unknown[], b: readonly unknown[]): number => {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const av = a[i];
      const bv = b[i];
      if (av === bv) continue;
      if (typeof av === "number" && typeof bv === "number") return av - bv;
      return String(av) < String(bv) ? -1 : 1;
    }
    return a.length - b.length;
  };

  const matchRange = (row: Record<string, unknown>, path: string | readonly string[], query: unknown): boolean => {
    if (query === undefined) return true;
    if (typeof path === "string") return row[path] === query;
    if (query && typeof query === "object" && "lower" in query && "upper" in query) {
      const lower = (query as { lower: readonly unknown[] }).lower;
      const upper = (query as { upper: readonly unknown[] }).upper;
      const val = path.map((k) => row[k]);
      return compareTuple(val, lower) >= 0 && compareTuple(val, upper) <= 0;
    }
    return extractKey(row, path) === JSON.stringify(query);
  };

  const schedule = (fn: () => void) => {
    if (opDelayMs > 0) setTimeout(fn, opDelayMs);
    else queueMicrotask(fn);
  };

  const makeReq = <T,>(fn: () => T): IDBRequest<T> => {
    const req: { result?: T; error?: DOMException | null; onsuccess?: (() => void) | null; onerror?: (() => void) | null } = {};
    schedule(() => {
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
            return {
              createIndex(idxName: string, keyPath: string | readonly string[]) {
                store.indexes.set(idxName, keyPath);
              },
            };
          },
          transaction(_names: string | string[]) {
            const tx: { oncomplete?: (() => void) | null; onerror?: (() => void) | null; onabort?: (() => void) | null } = {};
            let scheduled = false;
            const touch = () => {
              if (!scheduled) {
                scheduled = true;
                setTimeout(() => tx.oncomplete?.(), opDelayMs > 0 ? opDelayMs + 2 : 0);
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
                    const sortMatched = (query: unknown, desc = false) => {
                      const matched = [...st.rows.values()].filter((row) => matchRange(row, idxPath, query));
                      if (Array.isArray(idxPath)) {
                        matched.sort((a, b) => {
                          const cmp = compareTuple(
                            idxPath.map((k) => a[k]),
                            idxPath.map((k) => b[k]),
                          );
                          return desc ? -cmp : cmp;
                        });
                      }
                      return matched;
                    };
                    return {
                      count(query: unknown) {
                        touch();
                        if (storeName === "entries" && idxName === "byCity") stats.entriesByCityCountCalls += 1;
                        if (storeName === "jobs" && idxName === "byCity") stats.jobsByCityCountCalls += 1;
                        return makeReq(() => sortMatched(query).length);
                      },
                      getAll(query: unknown) {
                        touch();
                        if (storeName === "entries" && idxName === "byJob") stats.entriesByJobGetAllCalls += 1;
                        if (storeName === "entries" && idxName === "byCity") stats.entriesByCityGetAllCalls += 1;
                        if (storeName === "jobs" && idxName === "byCity") stats.jobsByCityGetAllCalls += 1;
                        return makeReq(() => sortMatched(query).map((row) => structuredClone(row)));
                      },
                      openCursor(query: unknown, direction: IDBCursorDirection = "next") {
                        touch();
                        if (storeName === "entries" && idxName === "byJob") {
                          stats.entriesByJobCursorCalls += 1;
                          stats.entriesByJobCursorDirections.push(direction);
                        }
                        const desc = direction === "prev" || direction === "prevunique";
                        const matched = sortMatched(query, desc);
                        let index = 0;
                        const cursorReq: {
                          result?: IDBCursorWithValue | null;
                          error?: DOMException | null;
                          onsuccess?: (() => void) | null;
                          onerror?: (() => void) | null;
                        } = {};
                        const emit = () => {
                          if (index >= matched.length) {
                            cursorReq.result = null;
                            cursorReq.onsuccess?.();
                            return;
                          }
                          const item = matched[index];
                          if (!item) {
                            cursorReq.result = null;
                            cursorReq.onsuccess?.();
                            return;
                          }
                          const row = structuredClone(item);
                          if (storeName === "entries" && idxName === "byJob") stats.entriesByJobCursorSteps += 1;
                          cursorReq.result = {
                            value: row,
                            continue() {
                              index += 1;
                              queueMicrotask(emit);
                            },
                          } as unknown as IDBCursorWithValue;
                          cursorReq.onsuccess?.();
                        };
                        schedule(emit);
                        return cursorReq as unknown as IDBRequest<IDBCursorWithValue | null>;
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
      databases.delete(name);
      return makeReq(() => undefined) as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  const resetStats = () => {
    stats.entriesByJobGetAllCalls = 0;
    stats.entriesByJobCursorCalls = 0;
    stats.entriesByJobCursorDirections.length = 0;
    stats.entriesByJobCursorSteps = 0;
    stats.entriesByCityCountCalls = 0;
    stats.entriesByCityGetAllCalls = 0;
    stats.jobsByCityCountCalls = 0;
    stats.jobsByCityGetAllCalls = 0;
  };

  return { factory, stats, resetStats };
}

async function mountDemosPage(
  model: DemosModel,
  route = "/demos",
): Promise<{
  readonly root: Context;
  readonly box: HTMLElement;
  readonly introFlashes: () => number;
  readonly stopObserver: () => void;
}> {
  await applyLanguages(["en"]);
  const root = new Context();
  activeRoot = root;
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  let flashes = 0;
  const checkIntro = () => {
    if (frame.box.querySelector(".dm-stream-intro")) flashes += 1;
  };
  const observer = new MutationObserver(checkIntro);
  observer.observe(frame.box, { childList: true, subtree: true, attributes: true });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go(route);
  checkIntro();
  return {
    root,
    box: frame.box,
    introFlashes: () => flashes,
    stopObserver: () => observer.disconnect(),
  };
}

describe("demos chat load waterfall, warm IDB cache, bot switch, prefetch, and welcome-flash regressions", () => {
  test("cold open waterfall: active bot view is not blocked by roster-read, routine-list, memory-list, or im-list", async () => {
    const t0 = performance.now();
    const events: Array<{ call: string; startMs: number; endMs: number; input: ValueMap }> = [];
    const entries = makeEntries(2, "Cold loaded");

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          const startMs = Math.round(performance.now() - t0);
          const isSide = call === "roster-read" || call === "routine-list" || call === "memory-list" || call === "im-list";
          await delay(isSide ? 80 : 20);
          const endMs = Math.round(performance.now() - t0);
          events.push({ call, startMs, endMs, input });
          if (call === "state") return { key: "ok" };
          if (call === "roster-read") return { revision: "r1", state: "", conflict: false };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: "job-demos-cold",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 20,
                },
              ],
            };
          }
          if (call === "bot-home") {
            return {
              bot: String(input.bot),
              owner: ADA,
              job: "job-demos-cold",
              state: "done",
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
              updatedAt: NOW + 20,
            };
          }
          if (call === "list") {
            return {
              jobs: [
                {
                  job: "job-demos-cold",
                  bot: "demos",
                  owner: ADA,
                  role: "general",
                  state: "done",
                  ask: "Cold loaded prompt #1",
                  steps: 1,
                  tokens: 20,
                  deliverableCount: 0,
                  checkpointCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 20,
                },
              ],
            };
          }
          if (call === "view") {
            return makeViewFrame("job-demos-cold", "demos", 1, entries) as unknown as ValueMap;
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "im-list") return { channels: [] };
          return {};
        },
      },
    });
    seedCoordinator(device);
    try {
      const model = device.model<DemosModel>("demos");
      await vi.waitFor(
        () => {
          const snap = model.sources.state.getSnapshot();
          const { turns } = projectCommittedChat(snap.active, snap.libraryTasks, { owner: ADA, bot: "demos" });
          expect(turns.some((t) => t.kind === "assistant" && t.text.includes("Cold loaded reply #2"))).toBe(true);
        },
        { timeout: 2_000 },
      );
      const turnsReadyMs = Math.round(performance.now() - t0);
      await vi.waitFor(() => {
        expect(events.some((e) => e.call === "roster-read")).toBe(true);
        expect(events.some((e) => e.call === "routine-list")).toBe(true);
        expect(events.some((e) => e.call === "memory-list")).toBe(true);
        expect(events.some((e) => e.call === "im-list")).toBe(true);
      });

      const viewEv = events.find((e) => e.call === "view" && e.input.job === "job-demos-cold");
      const rosterEv = events.find((e) => e.call === "roster-read");
      const routineEv = events.find((e) => e.call === "routine-list");
      const memoryEv = events.find((e) => e.call === "memory-list");
      const imEv = events.find((e) => e.call === "im-list");

      console.log(
        `[waterfall] cold-open turnsReadyMs=${turnsReadyMs}ms stages=${events
          .map((e) => `${e.call}@${e.startMs}-${e.endMs}ms`)
          .join(", ")}`,
      );

      expect(viewEv).toBeDefined();
      expect(rosterEv).toBeDefined();
      expect(routineEv).toBeDefined();
      expect(memoryEv).toBeDefined();
      expect(imEv).toBeDefined();
      if (viewEv && rosterEv && routineEv && memoryEv && imEv) {
        expect(viewEv.startMs).toBeLessThan(rosterEv.endMs);
        expect(viewEv.startMs).toBeLessThan(routineEv.endMs);
        expect(viewEv.startMs).toBeLessThan(memoryEv.endMs);
        expect(viewEv.startMs).toBeLessThan(imEv.endMs);
      }
      expect(turnsReadyMs).toBeLessThan(140);
    } finally {
      device.dispose();
    }
  });

  test("personal-access non-coordinator reuses probe roster-read without double-fetching", async () => {
    let rosterReads = 0;
    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: [],
      residents: [ADA],
      now: NOW,
      services: {
        agent: async (call): Promise<ValueMap> => {
          if (call === "roster-read") {
            rosterReads += 1;
            await delay(10);
            return { revision: "rev-1", state: "", conflict: false };
          }
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") return { bot: "demos", owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "im-list") return { channels: [] };
          return {};
        },
      },
    });
    try {
      const model = device.model<DemosModel>("demos");
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().connection).toBe("ready"));
      await delay(60);
      console.log(`[waterfall] personal-access rosterReads=${rosterReads}`);
      expect(rosterReads).toBe(1);
    } finally {
      device.dispose();
    }
  });

  test("warm IDB reload: active-first hydration has zero empty-gap frame, uses reverse cursor, gates eviction via count, and reconnects incrementally", async () => {
    const prevKeyRange = globalThis.IDBKeyRange;
    globalThis.IDBKeyRange = { bound: (lower: unknown, upper: unknown) => ({ lower, upper }) } as unknown as typeof IDBKeyRange;
    try {
      const idb = createInstrumentedIdbFactory(0);
      const cache = createTurnCache(() => ADA, idb.factory);

      for (let i = 1; i <= 20; i++) {
        const isActive = i === 20;
        const job = isActive ? "job-active" : `job-bg-${i}`;
        const bot = isActive ? "demos" : i % 2 === 0 ? "garden" : "demos";
        const convId = 100 + i;
        await cache.putJob(
          makeJobMeta(job, bot, convId, NOW + i * 1_000, {
            ...(isActive ? { hasMoreBefore: true } : {}),
          } as Partial<CachedJobMeta>),
        );
        await cache.appendEntries(CITY, job, convId, makeEntries(100, job));
      }

      idb.resetStats();

      const latest50 = await cache.loadLatestEntries(CITY, "job-active", 120, 50);
      expect(latest50).toHaveLength(50);
      expect(latest50[0]?.entryId).toBe(51);
      expect(latest50[49]?.entryId).toBe(100);
      console.log(
        `[waterfall] idb-read byJobGetAll=${idb.stats.entriesByJobGetAllCalls} byJobCursor=${idb.stats.entriesByJobCursorCalls} dirs=${idb.stats.entriesByJobCursorDirections.join(",")} steps=${idb.stats.entriesByJobCursorSteps}`,
      );
      expect(idb.stats.entriesByJobGetAllCalls).toBe(0);
      expect(idb.stats.entriesByJobCursorCalls).toBe(1);
      expect(idb.stats.entriesByJobCursorDirections).toEqual(["prev"]);
      expect(idb.stats.entriesByJobCursorSteps).toBeLessThanOrEqual(50);

      idb.resetStats();
      await cache.appendEntries(CITY, "job-active", 120, makeEntries(2, "job-active-new", 101));
      await cache.putJob(makeJobMeta("job-active", "demos", 120, NOW + 25_000, { hasMoreBefore: true } as Partial<CachedJobMeta>));
      console.log(
        `[waterfall] idb-write entriesCount=${idb.stats.entriesByCityCountCalls} entriesGetAll=${idb.stats.entriesByCityGetAllCalls} jobsCount=${idb.stats.jobsByCityCountCalls} jobsGetAll=${idb.stats.jobsByCityGetAllCalls}`,
      );
      expect(idb.stats.entriesByCityCountCalls).toBeGreaterThanOrEqual(1);
      expect(idb.stats.entriesByCityGetAllCalls).toBe(0);
      expect(idb.stats.jobsByCityCountCalls).toBeGreaterThanOrEqual(1);
      expect(idb.stats.jobsByCityGetAllCalls).toBe(0);

      idb.resetStats();

      const t0 = performance.now();
      const rpcLog: Array<{ call: string; startMs: number; endMs: number; input: ValueMap }> = [];
      const snapshots: Array<{ ready: boolean; activeJob?: string; entryCount: number; hasMoreBefore?: boolean }> = [];
      const allActiveEntries = [
        ...makeEntries(100, "job-active"),
        ...makeEntries(2, "job-active-new", 101),
        ...makeEntries(2, "server-new", 103),
      ];
      let firstReadyCursorCalls = -1;

      const device = start(demosApp, {
        me: "",
        city: CITY,
        roles: [],
        now: NOW + 30_000,
        services: {
          agent: async (call, input): Promise<ValueMap> => {
            const startMs = Math.round(performance.now() - t0);
            if (call === "state") await delay(20);
            else if (call === "list" || call === "bots-status") await delay(60);
            else if (call === "view") await delay(20);
            else await delay(40);
            const endMs = Math.round(performance.now() - t0);
            rpcLog.push({ call, startMs, endMs, input });
            if (call === "state") return { key: "ok" };
            if (call === "list") {
              return {
                jobs: [
                  {
                    job: "job-active",
                    bot: "demos",
                    owner: ADA,
                    role: "general",
                    state: "done",
                    ask: "Ask job-active",
                    steps: 2,
                    tokens: 40,
                    deliverableCount: 0,
                    checkpointCount: 0,
                    createdAt: NOW,
                    updatedAt: NOW + 30_000,
                  },
                ],
              };
            }
            if (call === "bots-status") {
              return {
                bots: [
                  {
                    bot: "demos",
                    owner: ADA,
                    job: "job-active",
                    state: "done",
                    unread: 0,
                    memoryCount: 0,
                    routineCount: 0,
                    updatedAt: NOW + 30_000,
                  },
                ],
              };
            }
            if (call === "bot-home")
              return {
                bot: "demos",
                owner: ADA,
                job: "job-active",
                state: "done",
                unread: 0,
                memoryCount: 0,
                routineCount: 0,
                updatedAt: NOW + 30_000,
              };
            if (call === "view" && input.job === "job-active") {
              const from = input.fromEntryId !== undefined ? Number(input.fromEntryId) : undefined;
              return makeViewFrame("job-active", "demos", 120, allActiveEntries, {
                ...(from !== undefined ? { fromEntryId: from } : {}),
                updatedAt: NOW + 30_000,
              }) as unknown as ValueMap;
            }
            return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
          },
        },
      });
      seedCoordinator(device);
      const model = device.model<DemosModel>("demos");
      const unreg = model.registerTurnCache?.(cache);
      const unsub = model.sources.state.subscribe(() => {
        const s = model.sources.state.getSnapshot();
        if (s.ready && s.me === ADA) {
          if (firstReadyCursorCalls === -1) firstReadyCursorCalls = idb.stats.entriesByJobCursorCalls;
          snapshots.push({
            ready: s.ready,
            ...(s.active?.job ? { activeJob: s.active.job } : {}),
            entryCount: s.active?.entries?.length ?? 0,
            ...(s.active?.hasMoreBefore !== undefined ? { hasMoreBefore: s.active.hasMoreBefore } : {}),
          });
        }
      });

      try {
        device.as(ADA, ["coordinator"]);

        await vi.waitFor(() => expect(snapshots.length).toBeGreaterThan(0));
        const firstReady = snapshots[0];
        expect(firstReady).toBeDefined();
        console.log(`[waterfall] warm-idb firstReady=${JSON.stringify(firstReady)} cursorCallsAtFirstReady=${firstReadyCursorCalls}`);
        expect(firstReady?.activeJob).toBe("job-active");
        expect(firstReady?.entryCount).toBe(50);
        expect(firstReady?.hasMoreBefore).toBe(true);
        expect(firstReadyCursorCalls).toBe(1);

        await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.entries?.at(-1)?.entryId).toBe(104), {
          timeout: 2_000,
        });
        await vi.waitFor(() => expect(rpcLog.some((r) => r.call === "list")).toBe(true), { timeout: 2_000 });
        const viewCall = rpcLog.find((r) => r.call === "view" && r.input.job === "job-active");
        const listCall = rpcLog.find((r) => r.call === "list");
        console.log(
          `[waterfall] warm-reconnect viewFrom=${String(viewCall?.input.fromEntryId)} viewStart=${viewCall?.startMs}ms listEnd=${listCall?.endMs}ms`,
        );
        expect(viewCall).toBeDefined();
        expect(viewCall?.input.fromEntryId).toBe(102);
        expect(listCall).toBeDefined();
        if (viewCall && listCall) expect(viewCall.startMs).toBeLessThan(listCall.endMs);
        expect(model.sources.state.getSnapshot().active?.hasMoreBefore).toBe(true);
      } finally {
        unsub();
        unreg?.();
        device.dispose();
      }
    } finally {
      globalThis.IDBKeyRange = prevKeyRange;
    }
  });

  test("warm reconnect falls back cleanly to full view when server conversationId changed", async () => {
    const cache = createTurnCache(() => ADA);
    await cache.putJob(makeJobMeta("job-fork", "demos", 10, NOW + 1_000));
    await cache.appendEntries(CITY, "job-fork", 10, makeEntries(6, "old-conv"));

    const viewCalls: ValueMap[] = [];
    const newConvEntries = makeEntries(2, "new-conv");

    const device = start(demosApp, {
      me: "",
      city: CITY,
      roles: [],
      now: NOW + 2_000,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") {
            return {
              jobs: [
                {
                  job: "job-fork",
                  bot: "demos",
                  owner: ADA,
                  role: "general",
                  state: "done",
                  ask: "new-conv prompt #1",
                  steps: 1,
                  tokens: 10,
                  deliverableCount: 0,
                  checkpointCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 2_000,
                },
              ],
            };
          }
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: "job-fork",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 2_000,
                },
              ],
            };
          }
          if (call === "view" && input.job === "job-fork") {
            viewCalls.push(input);
            const from = input.fromEntryId !== undefined ? Number(input.fromEntryId) : undefined;
            if (from !== undefined && from > 2) {
              return makeViewFrame("job-fork", "demos", 11, [], {
                hasMoreBefore: true,
                ask: "new-conv prompt #1",
                text: "new-conv reply #2",
                updatedAt: NOW + 2_000,
              }) as unknown as ValueMap;
            }
            return makeViewFrame("job-fork", "demos", 11, newConvEntries, { updatedAt: NOW + 2_000 }) as unknown as ValueMap;
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(device);
    const model = device.model<DemosModel>("demos");
    const unreg = model.registerTurnCache?.(cache);
    try {
      device.as(ADA, ["coordinator"]);
      await vi.waitFor(() => {
        const snap = model.sources.state.getSnapshot();
        expect(snap.active?.conversationId).toBe(11);
        expect(snap.active?.entries?.map((e) => e.text)).toEqual(["new-conv prompt #1", "new-conv reply #2"]);
      });
      expect(viewCalls.some((c) => c.fromEntryId === 6)).toBe(true);
      expect(viewCalls.some((c) => c.fromEntryId === undefined)).toBe(true);
    } finally {
      unreg?.();
      device.dispose();
    }
  });

  test("uncached bot switch: known job fires view immediately; unknown job waits only for bot-home (never routine-list/memory-list)", async () => {
    const switchEvents: Array<{ phase: string; call: string; startMs: number; endMs: number; input: ValueMap }> = [];
    let phase = "boot";
    let phaseStart = performance.now();

    const gardenEntries = makeEntries(2, "Garden known");
    const unknownEntries = makeEntries(2, "BotHome unknown");

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          const startMs = Math.round(performance.now() - phaseStart);
          if (phase === "known") {
            await delay(call === "view" ? 20 : 80);
          } else if (phase === "unknown") {
            await delay(call === "routine-list" || call === "memory-list" ? 100 : 20);
          }
          const endMs = Math.round(performance.now() - phaseStart);
          if (phase !== "boot") switchEvents.push({ phase, call, startMs, endMs, input });

          if (call === "state") return { key: "ok" };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "garden",
                  owner: ADA,
                  job: "job-garden-1",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 100,
                },
              ],
            };
          }
          if (call === "list") return { jobs: [] };
          if (call === "bot-home") {
            const bot = String(input.bot);
            if (bot === "garden") {
              return {
                bot,
                owner: ADA,
                job: "job-garden-1",
                state: "done",
                unread: 0,
                memoryCount: 0,
                routineCount: 0,
                updatedAt: NOW + 100,
              };
            }
            if (bot === "research") {
              return {
                bot,
                owner: ADA,
                job: "job-research-2",
                state: "done",
                unread: 0,
                memoryCount: 0,
                routineCount: 0,
                updatedAt: NOW + 200,
              };
            }
            return { bot, owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
          }
          if (call === "view") {
            if (input.job === "job-garden-1") return makeViewFrame("job-garden-1", "garden", 21, gardenEntries) as unknown as ValueMap;
            if (input.job === "job-research-2")
              return makeViewFrame("job-research-2", "research", 22, unknownEntries) as unknown as ValueMap;
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "im-list") return { channels: [] };
          if (call === "roster-read") return { revision: "r1", state: "", conflict: false };
          return {};
        },
      },
    });
    seedCoordinator(device);
    try {
      await device.settle();
      await seedPersonalBot(device, "garden", "Garden");
      await seedPersonalBot(device, "research", "Research");
      const model = device.model<DemosModel>("demos");
      await model.commands.configure.run({ refresh: true });
      await delay(30);

      phase = "known";
      phaseStart = performance.now();
      await model.commands.configure.run({ bot: "garden" });
      await vi.waitFor(() =>
        expect(model.sources.state.getSnapshot().active?.entries?.some((e) => e.text === "Garden known reply #2")).toBe(true),
      );
      const knownReadyMs = Math.round(performance.now() - phaseStart);
      await delay(100);

      const knownView = switchEvents.find((e) => e.phase === "known" && e.call === "view" && e.input.job === "job-garden-1");
      const knownHome = switchEvents.find((e) => e.phase === "known" && e.call === "bot-home");
      const knownRoutine = switchEvents.find((e) => e.phase === "known" && e.call === "routine-list");
      const knownMemory = switchEvents.find((e) => e.phase === "known" && e.call === "memory-list");
      console.log(
        `[waterfall] switch-known readyMs=${knownReadyMs}ms stages=${switchEvents
          .filter((e) => e.phase === "known")
          .map((e) => `${e.call}@${e.startMs}-${e.endMs}ms`)
          .join(", ")}`,
      );
      expect(knownView).toBeDefined();
      if (knownView && knownHome) expect(knownView.startMs).toBeLessThan(knownHome.endMs);
      if (knownView && knownRoutine) expect(knownView.startMs).toBeLessThan(knownRoutine.endMs);
      if (knownView && knownMemory) expect(knownView.startMs).toBeLessThan(knownMemory.endMs);
      expect(knownReadyMs).toBeLessThan(70);

      phase = "unknown";
      phaseStart = performance.now();
      await model.commands.configure.run({ bot: "research" });
      await vi.waitFor(() =>
        expect(model.sources.state.getSnapshot().active?.entries?.some((e) => e.text === "BotHome unknown reply #2")).toBe(true),
      );
      const unknownReadyMs = Math.round(performance.now() - phaseStart);
      await delay(120);

      const unknownView = switchEvents.find((e) => e.phase === "unknown" && e.call === "view" && e.input.job === "job-research-2");
      const unknownHome = switchEvents.find((e) => e.phase === "unknown" && e.call === "bot-home");
      const unknownRoutine = switchEvents.find((e) => e.phase === "unknown" && e.call === "routine-list");
      const unknownMemory = switchEvents.find((e) => e.phase === "unknown" && e.call === "memory-list");
      console.log(
        `[waterfall] switch-unknown readyMs=${unknownReadyMs}ms stages=${switchEvents
          .filter((e) => e.phase === "unknown")
          .map((e) => `${e.call}@${e.startMs}-${e.endMs}ms`)
          .join(", ")}`,
      );
      expect(unknownView).toBeDefined();
      expect(unknownHome).toBeDefined();
      if (unknownView && unknownHome) expect(unknownView.startMs).toBeGreaterThanOrEqual(unknownHome.endMs - 5);
      if (unknownView && unknownRoutine) expect(unknownView.startMs).toBeLessThan(unknownRoutine.endMs);
      if (unknownView && unknownMemory) expect(unknownView.startMs).toBeLessThan(unknownMemory.endMs);
      expect(unknownReadyMs).toBeLessThan(85);
    } finally {
      device.dispose();
    }
  });

  test("hovering or focusing a sidebar bot triggers debounced, deduped background view prefetch", async () => {
    const viewCalls: string[] = [];
    const gardenEntries = makeEntries(2, "Prefetched garden");

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "garden",
                  owner: ADA,
                  job: "job-garden-prefetch",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 50,
                },
              ],
            };
          }
          if (call === "list") return { jobs: [] };
          if (call === "view" && input.job === "job-garden-prefetch") {
            viewCalls.push(String(input.job));
            await delay(10);
            return makeViewFrame("job-garden-prefetch", "garden", 31, gardenEntries) as unknown as ValueMap;
          }
          return { bots: [], jobs: [], routines: [], memories: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(device);
    try {
      await device.settle();
      await seedPersonalBot(device, "garden", "Garden");
      const model = device.model<DemosModel>("demos");
      await model.commands.configure.run({ refresh: true });

      const { box, stopObserver } = await mountDemosPage(model);
      await vi.waitFor(() => expect(box.querySelector('[data-bot-id="garden"]')).not.toBeNull());
      expect(viewCalls).toHaveLength(0);

      const gardenTile = box.querySelector('[data-bot-id="garden"]') as HTMLButtonElement;
      gardenTile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      gardenTile.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
      gardenTile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

      expect(viewCalls).toHaveLength(0);
      await vi.waitFor(() => expect(viewCalls).toEqual(["job-garden-prefetch"]), { timeout: 1_000 });
      await delay(120);
      expect(viewCalls).toEqual(["job-garden-prefetch"]);
      expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");

      gardenTile.click();
      await vi.waitFor(() => expect(box.textContent).toContain("Prefetched garden reply #2"));
      stopObserver();
    } finally {
      device.dispose();
    }
  });

  test("welcome bubble (.dm-stream-intro) never flashes during warm hydration, cold boot, summaryOnly gap, uncached switch, or ?bot=garden URL open — while rendering for genuinely empty or offline bots", async () => {
    const demosEntries = makeEntries(2, "Demos history");
    const gardenEntries = makeEntries(2, "Garden history");

    const runScenario = async (name: string, fn: () => Promise<void>) => {
      await fn();
      if (activeRoot) {
        await activeRoot.fiber.dispose();
        activeRoot = undefined;
      }
      document.body.replaceChildren();
      globalThis.localStorage?.clear();
      globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
      console.log(`[waterfall] zero-flash scenario=${name} ok`);
    };

    await runScenario("warm-idb-hydration", async () => {
      const prevKeyRange = globalThis.IDBKeyRange;
      globalThis.IDBKeyRange = { bound: (lower: unknown, upper: unknown) => ({ lower, upper }) } as unknown as typeof IDBKeyRange;
      try {
        const idb = createInstrumentedIdbFactory(15);
        const cache = createTurnCache(() => ADA, idb.factory);
        await cache.putJob(makeJobMeta("job-warm", "demos", 41, NOW + 100));
        await cache.appendEntries(CITY, "job-warm", 41, demosEntries);

        const device = start(demosApp, {
          me: ADA,
          city: CITY,
          roles: ["coordinator"],
          offline: true,
          now: NOW + 200,
        });
        seedCoordinator(device);
        const model = device.model<DemosModel>("demos");
        const unreg = model.registerTurnCache?.(cache);
        try {
          const { box, introFlashes, stopObserver } = await mountDemosPage(model);
          await vi.waitFor(() => expect(box.textContent).toContain("Demos history reply #2"), { timeout: 2_000 });
          expect(introFlashes()).toBe(0);
          stopObserver();
        } finally {
          unreg?.();
          device.dispose();
        }
      } finally {
        globalThis.IDBKeyRange = prevKeyRange;
      }
    });

    await runScenario("cold-boot-and-summaryOnly-gap-and-uncached-switch", async () => {
      const device = start(demosApp, {
        me: "",
        city: CITY,
        roles: [],
        now: NOW,
        services: {
          agent: async (call, input): Promise<ValueMap> => {
            if (call === "state") {
              await delay(25);
              return { key: "ok" };
            }
            if (call === "list") {
              await delay(10);
              return {
                jobs: [
                  {
                    job: "job-demos-gap",
                    bot: "demos",
                    owner: ADA,
                    role: "general",
                    state: "done",
                    ask: "Demos history prompt #1",
                    steps: 1,
                    tokens: 20,
                    deliverableCount: 0,
                    checkpointCount: 0,
                    createdAt: NOW,
                    updatedAt: NOW + 50,
                  },
                ],
              };
            }
            if (call === "bots-status") {
              await delay(15);
              return {
                bots: [
                  {
                    bot: "demos",
                    owner: ADA,
                    job: "job-demos-gap",
                    state: "done",
                    unread: 0,
                    memoryCount: 0,
                    routineCount: 0,
                    updatedAt: NOW + 50,
                  },
                  {
                    bot: "garden",
                    owner: ADA,
                    job: "job-garden-switch",
                    state: "done",
                    unread: 0,
                    memoryCount: 0,
                    routineCount: 0,
                    updatedAt: NOW + 60,
                  },
                ],
              };
            }
            if (call === "view") {
              await delay(50);
              if (input.job === "job-demos-gap") return makeViewFrame("job-demos-gap", "demos", 51, demosEntries) as unknown as ValueMap;
              if (input.job === "job-garden-switch")
                return makeViewFrame("job-garden-switch", "garden", 52, gardenEntries) as unknown as ValueMap;
            }
            if (call === "bot-home") {
              await delay(40);
              const bot = String(input.bot);
              if (bot === "demos")
                return { bot, owner: ADA, job: "job-demos-gap", state: "done", unread: 0, memoryCount: 0, routineCount: 0 };
              if (bot === "garden")
                return { bot, owner: ADA, job: "job-garden-switch", state: "done", unread: 0, memoryCount: 0, routineCount: 0 };
              return { bot, owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
            }
            return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
          },
        },
      });
      seedCoordinator(device);
      await device.ctx.data.write("demos/bots", personalBotKey(CITY, ADA, "garden"), {
        kind: "personal",
        cityDid: CITY,
        me: ADA,
        id: "garden",
        name: "Garden",
        icon: "olive:forest",
        role: "general",
        prompt: "",
        plugins: [],
        preferredApps: [],
        removed: false,
        updatedAt: NOW,
      });
      try {
        const model = device.model<DemosModel>("demos");
        const { box, introFlashes, stopObserver } = await mountDemosPage(model);
        device.as(ADA, ["coordinator"]);
        await vi.waitFor(() => expect(box.textContent).toContain("Demos history reply #2"), { timeout: 2_000 });
        expect(introFlashes()).toBe(0);

        await vi.waitFor(() => expect(box.querySelector('[data-bot-id="garden"]')).not.toBeNull());
        (box.querySelector('[data-bot-id="garden"]') as HTMLButtonElement).click();
        await vi.waitFor(() => expect(box.textContent).toContain("Garden history reply #2"), { timeout: 2_000 });
        expect(introFlashes()).toBe(0);
        stopObserver();
      } finally {
        device.dispose();
      }
    });

    await runScenario("url-bot-garden-initial-open", async () => {
      const device = start(demosApp, {
        me: ADA,
        city: CITY,
        roles: ["coordinator"],
        now: NOW,
        services: {
          agent: async (call, input): Promise<ValueMap> => {
            if (call === "state") {
              await delay(10);
              return { key: "ok" };
            }
            if (call === "list") return { jobs: [] };
            if (call === "bots-status") {
              return {
                bots: [
                  {
                    bot: "garden",
                    owner: ADA,
                    job: "job-garden-url",
                    state: "done",
                    unread: 0,
                    memoryCount: 0,
                    routineCount: 0,
                    updatedAt: NOW + 60,
                  },
                ],
              };
            }
            if (call === "bot-home") {
              await delay(20);
              const bot = String(input.bot);
              return bot === "garden"
                ? { bot, owner: ADA, job: "job-garden-url", state: "done", unread: 0, memoryCount: 0, routineCount: 0 }
                : { bot, owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
            }
            if (call === "view" && input.job === "job-garden-url") {
              await delay(30);
              return makeViewFrame("job-garden-url", "garden", 61, gardenEntries) as unknown as ValueMap;
            }
            return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
          },
        },
      });
      seedCoordinator(device);
      try {
        await device.settle();
        await seedPersonalBot(device, "garden", "Garden");
        const model = device.model<DemosModel>("demos");
        const { box, introFlashes, stopObserver } = await mountDemosPage(model, "/demos?bot=garden");
        await vi.waitFor(() => expect(box.textContent).toContain("Garden history reply #2"), { timeout: 2_000 });
        expect(introFlashes()).toBe(0);
        stopObserver();
      } finally {
        device.dispose();
      }
    });

    await runScenario("genuinely-empty-and-offline-bots-render-intro", async () => {
      const emptyDevice = start(demosApp, {
        me: ADA,
        city: CITY,
        roles: ["coordinator"],
        now: NOW,
        services: {
          agent: async (call, input): Promise<ValueMap> => {
            if (call === "state") return { key: "ok" };
            if (call === "list") return { jobs: [] };
            if (call === "bots-status") return { bots: [] };
            if (call === "bot-home") return { bot: String(input.bot), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
            return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
          },
        },
      });
      seedCoordinator(emptyDevice);
      try {
        const model = emptyDevice.model<DemosModel>("demos");
        const { box, stopObserver } = await mountDemosPage(model);
        await vi.waitFor(() => expect(box.querySelector(".dm-stream-intro .dm-greeting")?.textContent).toBe("How can I help?"));
        stopObserver();
      } finally {
        emptyDevice.dispose();
      }

      if (activeRoot) {
        await activeRoot.fiber.dispose();
        activeRoot = undefined;
      }
      document.body.replaceChildren();

      const offlineDevice = start(demosApp, {
        me: ADA,
        city: CITY,
        roles: ["coordinator"],
        offline: true,
        now: NOW,
      });
      seedCoordinator(offlineDevice);
      try {
        const model = offlineDevice.model<DemosModel>("demos");
        const { box, stopObserver } = await mountDemosPage(model);
        await vi.waitFor(() => expect(box.querySelector(".dm-stream-intro .dm-greeting")?.textContent).toBe("How can I help?"));
        stopObserver();
      } finally {
        offlineDevice.dispose();
      }
    });
  });

  test("?bot=garden then switching to demos never sticks on spinner, and late rosterSync resolves ?bot=custom without flashing", async () => {
    const demosEntries = makeEntries(2, "Demos after url");
    const gardenEntries = makeEntries(2, "Garden url");
    const customEntries = makeEntries(2, "Late custom");

    const device1 = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: "job-demos-url",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 50,
                },
                {
                  bot: "garden",
                  owner: ADA,
                  job: "job-garden-url2",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 60,
                },
              ],
            };
          }
          if (call === "bot-home") {
            const bot = String(input.bot);
            return {
              bot,
              owner: ADA,
              job: bot === "garden" ? "job-garden-url2" : "job-demos-url",
              state: "done",
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
            };
          }
          if (call === "view") {
            await delay(15);
            if (input.job === "job-demos-url") return makeViewFrame("job-demos-url", "demos", 71, demosEntries) as unknown as ValueMap;
            if (input.job === "job-garden-url2")
              return makeViewFrame("job-garden-url2", "garden", 72, gardenEntries) as unknown as ValueMap;
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(device1);
    try {
      await device1.settle();
      await seedPersonalBot(device1, "garden", "Garden");
      const model = device1.model<DemosModel>("demos");
      const { box, introFlashes, stopObserver } = await mountDemosPage(model, "/demos?bot=garden");
      await vi.waitFor(() => expect(box.textContent).toContain("Garden url reply #2"), { timeout: 2_000 });
      expect(introFlashes()).toBe(0);

      const demosTile = box.querySelector('[data-bot-id="demos"]') as HTMLButtonElement;
      expect(demosTile).not.toBeNull();
      demosTile.click();
      await vi.waitFor(() => expect(box.textContent).toContain("Demos after url reply #2"), { timeout: 2_000 });
      expect(box.querySelector(".dm-stream-loading")).toBeNull();
      expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");
      stopObserver();
    } finally {
      if (activeRoot) {
        await activeRoot.fiber.dispose();
        activeRoot = undefined;
      }
      document.body.replaceChildren();
      device1.dispose();
    }

    const remoteRoster = JSON.stringify({
      bots: [{ id: "custom", name: "Custom", icon: "olive:forest", prompt: "", removed: false, updatedAt: NOW }],
      main: "",
      groups: {},
    });
    const device2 = start(demosApp, {
      me: "",
      city: CITY,
      roles: [],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "custom",
                  owner: ADA,
                  job: "job-custom-late",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 70,
                },
              ],
            };
          }
          if (call === "roster-read") {
            await delay(70);
            return { revision: "r2", state: remoteRoster, conflict: false };
          }
          if (call === "roster-save") {
            return { revision: "r3", state: String(input.state), conflict: false };
          }
          if (call === "bot-home") {
            const bot = String(input.bot);
            return bot === "custom"
              ? { bot, owner: ADA, job: "job-custom-late", state: "done", unread: 0, memoryCount: 0, routineCount: 0 }
              : { bot, owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
          }
          if (call === "view" && input.job === "job-custom-late") {
            await delay(20);
            return makeViewFrame("job-custom-late", "custom", 73, customEntries) as unknown as ValueMap;
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r2", state: remoteRoster, conflict: false };
        },
      },
    });
    seedCoordinator(device2);
    try {
      const model = device2.model<DemosModel>("demos");
      const { box, introFlashes, stopObserver } = await mountDemosPage(model, "/demos?bot=custom");
      device2.as(ADA, ["coordinator"]);
      await vi.waitFor(() => expect(box.textContent).toContain("Late custom reply #2"), { timeout: 2_000 });
      expect(model.sources.state.getSnapshot().activeBot.id).toBe("custom");
      expect(introFlashes()).toBe(0);
      stopObserver();
    } finally {
      device2.dispose();
    }
  });

  test("rapid Garden -> Demos -> Garden switch reuses deduped view and commits Garden history instead of dropping it", async () => {
    const gardenEntries = makeEntries(2, "Dedup garden");
    let gardenViewCalls = 0;

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "garden",
                  owner: ADA,
                  job: "job-garden-dedup",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 100,
                },
              ],
            };
          }
          if (call === "bot-home") {
            const bot = String(input.bot);
            return bot === "garden"
              ? {
                  bot,
                  owner: ADA,
                  job: "job-garden-dedup",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 100,
                }
              : { bot, owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
          }
          if (call === "view" && input.job === "job-garden-dedup") {
            gardenViewCalls += 1;
            await delay(80);
            return makeViewFrame("job-garden-dedup", "garden", 81, gardenEntries) as unknown as ValueMap;
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(device);
    try {
      await device.settle();
      await seedPersonalBot(device, "garden", "Garden");
      const model = device.model<DemosModel>("demos");
      await model.commands.configure.run({ refresh: true });
      const { box, stopObserver } = await mountDemosPage(model);

      await model.commands.configure.run({ bot: "garden" });
      await delay(15);
      await model.commands.configure.run({ bot: "demos" });
      await delay(15);
      await model.commands.configure.run({ bot: "garden" });

      await vi.waitFor(() => expect(box.textContent).toContain("Dedup garden reply #2"), { timeout: 2_000 });
      expect(gardenViewCalls).toBe(1);
      expect(model.sources.state.getSnapshot().active?.job).toBe("job-garden-dedup");
      expect(box.querySelector(".dm-stream-intro")).toBeNull();
      stopObserver();
    } finally {
      device.dispose();
    }
  });

  test("slow view RPC (>120ms raceClockPause) on summaryOnly and unknown bot switches causes zero welcome-bubble flash", async () => {
    const demosEntries = makeEntries(2, "Demos base");
    const gardenEntries = makeEntries(2, "Slow garden");
    const researchEntries = makeEntries(2, "Slow research");

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") {
            return {
              jobs: [
                {
                  job: "job-demos-base",
                  bot: "demos",
                  owner: ADA,
                  role: "general",
                  state: "done",
                  ask: "Demos base prompt #1",
                  steps: 1,
                  tokens: 20,
                  deliverableCount: 0,
                  checkpointCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 10,
                },
                {
                  job: "job-garden-slow",
                  bot: "garden",
                  owner: ADA,
                  role: "general",
                  state: "done",
                  ask: "Slow garden prompt #1",
                  steps: 1,
                  tokens: 20,
                  deliverableCount: 0,
                  checkpointCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 20,
                },
              ],
            };
          }
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: "job-demos-base",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 10,
                },
                {
                  bot: "garden",
                  owner: ADA,
                  job: "job-garden-slow",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 20,
                },
              ],
            };
          }
          if (call === "bot-home") {
            const bot = String(input.bot);
            if (bot === "research") {
              await delay(40);
              return {
                bot,
                owner: ADA,
                job: "job-research-slow",
                state: "done",
                unread: 0,
                memoryCount: 0,
                routineCount: 0,
                updatedAt: NOW + 30,
              };
            }
            if (bot === "garden") {
              return {
                bot,
                owner: ADA,
                job: "job-garden-slow",
                state: "done",
                unread: 0,
                memoryCount: 0,
                routineCount: 0,
                updatedAt: NOW + 20,
              };
            }
            return {
              bot,
              owner: ADA,
              job: "job-demos-base",
              state: "done",
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
              updatedAt: NOW + 10,
            };
          }
          if (call === "view") {
            if (input.job === "job-demos-base") return makeViewFrame("job-demos-base", "demos", 91, demosEntries) as unknown as ValueMap;
            if (input.job === "job-garden-slow") {
              await delay(200);
              return makeViewFrame("job-garden-slow", "garden", 92, gardenEntries) as unknown as ValueMap;
            }
            if (input.job === "job-research-slow") {
              await delay(200);
              return makeViewFrame("job-research-slow", "research", 93, researchEntries) as unknown as ValueMap;
            }
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(device);
    try {
      await device.settle();
      await seedPersonalBot(device, "garden", "Garden");
      await seedPersonalBot(device, "research", "Research");
      const model = device.model<DemosModel>("demos");
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.job).toBe("job-demos-base"));
      const { box, introFlashes, stopObserver } = await mountDemosPage(model);
      await vi.waitFor(() => expect(box.textContent).toContain("Demos base reply #2"));
      expect(introFlashes()).toBe(0);

      (box.querySelector('[data-bot-id="garden"]') as HTMLButtonElement).click();
      await delay(150);
      expect(model.sources.state.getSnapshot().activeChatLoading).toBe(true);
      expect(introFlashes()).toBe(0);
      await vi.waitFor(() => expect(box.textContent).toContain("Slow garden reply #2"), { timeout: 2_000 });
      expect(introFlashes()).toBe(0);

      (box.querySelector('[data-bot-id="research"]') as HTMLButtonElement).click();
      await delay(160);
      expect(model.sources.state.getSnapshot().activeChatLoading).toBe(true);
      expect(introFlashes()).toBe(0);
      await vi.waitFor(() => expect(box.textContent).toContain("Slow research reply #2"), { timeout: 2_000 });
      expect(introFlashes()).toBe(0);
      stopObserver();
    } finally {
      device.dispose();
    }
  });

  test("open running and waiting_approval summaryOnly jobs via list+watch never flash welcome bubble before first stream frame", async () => {
    for (const openState of ["running", "waiting_approval"] as const) {
      let pushFrame: ((view: RemoteAgentViewPayload) => void) | undefined;
      const openJob = `job-open-${openState}`;
      const openEntries = makeEntries(1, `Open ${openState}`);

      const watchApp = {
        ...demosApp,
        apply(ctx: DemosCtx) {
          const agent = ctx["svc.agent"];
          if (!agent) throw new Error("Missing agent service");
          demosApp.apply({
            ...ctx,
            "svc.agent": {
              ...agent,
              watch(_call, _input, next) {
                pushFrame = (view) => void (next as (v: RemoteAgentViewPayload) => void | Promise<void>)(view);
                return () => {};
              },
            },
          });
        },
      };

      const device = start(watchApp, {
        me: "",
        city: CITY,
        roles: [],
        now: NOW,
        services: {
          agent: async (call): Promise<ValueMap> => {
            if (call === "state") return { key: "ok" };
            if (call === "list") {
              return {
                jobs: [
                  {
                    job: openJob,
                    bot: "demos",
                    owner: ADA,
                    role: "general",
                    state: openState,
                    ask: `Open ${openState} prompt #1`,
                    steps: 1,
                    tokens: 15,
                    deliverableCount: 0,
                    checkpointCount: 0,
                    createdAt: NOW,
                    updatedAt: NOW + 10,
                  },
                ],
              };
            }
            if (call === "bots-status") {
              return {
                bots: [
                  {
                    bot: "demos",
                    owner: ADA,
                    job: openJob,
                    state: openState,
                    unread: 0,
                    memoryCount: 0,
                    routineCount: 0,
                    updatedAt: NOW + 10,
                  },
                ],
              };
            }
            if (call === "bot-home") {
              return { bot: "demos", owner: ADA, job: openJob, state: openState, unread: 0, memoryCount: 0, routineCount: 0 };
            }
            return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
          },
        },
      });
      seedCoordinator(device);
      try {
        const model = device.model<DemosModel>("demos");
        const { box, introFlashes, stopObserver } = await mountDemosPage(model);
        device.as(ADA, ["coordinator"]);

        await vi.waitFor(() => expect(pushFrame).toBeDefined(), { timeout: 2_000 });
        await delay(50);
        expect(model.sources.state.getSnapshot().activeChatLoading).toBe(true);
        expect(introFlashes()).toBe(0);

        pushFrame?.({
          job: openJob,
          conversationId: 101,
          revision: 1,
          meta: {
            state: openState,
            owner: ADA,
            bot: "demos",
            role: "general",
            ask: `Open ${openState} prompt #1`,
            steps: 1,
            tokens: 15,
            inChat: true,
            createdAt: NOW,
            updatedAt: NOW + 50,
          },
          entries: openEntries,
          hasMoreBefore: false,
          ...(openState === "running"
            ? { live: { phase: "thinking" } }
            : { question: { callId: "q-1", prompt: "Proceed?", options: ["Yes", "No"] } }),
        });

        await vi.waitFor(() => expect(box.textContent).toContain(`Open ${openState} prompt #1`), { timeout: 2_000 });
        expect(introFlashes()).toBe(0);
        expect(model.sources.state.getSnapshot().activeChatLoading).toBeUndefined();
        stopObserver();
      } finally {
        if (activeRoot) {
          await activeRoot.fiber.dispose();
          activeRoot = undefined;
        }
        document.body.replaceChildren();
        device.dispose();
      }
    }
  });

  test("transient state error on services/changed and throttled wake never stick initialHistorySettled on an empty bot", async () => {
    let failState = false;
    let triggerServiceChanged: (() => void) | undefined;
    const directory = cell<ServiceDirectorySnapshot>({
      phase: "ready",
      directoryMode: "authenticated",
      authState: "authenticated",
      did: ADA,
      city: CITY,
      ownerEpoch: 1,
      credentialGeneration: 1,
      services: ["agent"],
      active: { agent: "city" },
      updatedAt: NOW,
    });

    const app = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        ctx.provide("domain.services", directory);
        const origOn = ctx.on?.bind(ctx);
        const listeners: Array<(name: string) => void> = [];
        demosApp.apply({
          ...ctx,
          on(event: string, listener: (...args: unknown[]) => void) {
            if (event === "services/changed") {
              listeners.push(listener as (name: string) => void);
              triggerServiceChanged = () => {
                for (const fn of listeners) fn("agent");
              };
              return () => {};
            }
            return origOn ? origOn(event as never, listener as never) : () => {};
          },
        } as DemosCtx);
      },
    };

    const device = start(app, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") {
            if (failState) throw new Error("transient 503");
            return { key: "ok" };
          }
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") return { bot: String(input.bot), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0 };
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(device);
    try {
      const model = device.model<DemosModel>("demos");
      const { box, stopObserver } = await mountDemosPage(model);
      await vi.waitFor(() => expect(box.querySelector(".dm-stream-intro .dm-greeting")?.textContent).toBe("How can I help?"));

      failState = true;
      triggerServiceChanged?.();
      await delay(50);
      expect(model.sources.state.getSnapshot().connection).toBe("ready");
      expect(model.sources.state.getSnapshot().activeChatLoading).toBeUndefined();
      expect(box.querySelector(".dm-stream-loading")).toBeNull();
      expect(box.querySelector(".dm-stream-intro .dm-greeting")?.textContent).toBe("How can I help?");

      directory.set({ ...directory.getSnapshot(), phase: "offline" });
      await delay(10);
      directory.set({ ...directory.getSnapshot(), phase: "ready" });
      await delay(30);
      expect(model.sources.state.getSnapshot().connection).toBe("ready");
      expect(model.sources.state.getSnapshot().activeChatLoading).toBeUndefined();
      expect(box.querySelector(".dm-stream-loading")).toBeNull();
      stopObserver();
    } finally {
      device.dispose();
    }
  });

  test("fromEntryId delta preserves hasMoreBefore without spurious coarseChanged, detects <50-entry mid-chat gap, and preserves cache when fork retry fails", async () => {
    const store = createTurnStore();
    const initialEntries = makeEntries(6, "Delta base");
    const fullView = makeViewFrame("job-delta-unit", "demos", 10, initialEntries, { hasMoreBefore: false });
    const initialCandidate = mergeRemoteViewSnapshot({
      jobId: "job-delta-unit",
      view: fullView,
      cityDid: CITY,
      now: NOW,
      replaceEntries: true,
    });
    store.applyView({ job: "job-delta-unit", view: fullView, candidate: initialCandidate, replaceEntries: true, immediateLive: true });

    const deltaSameView = makeViewFrame("job-delta-unit", "demos", 10, initialEntries, { fromEntryId: 6, hasMoreBefore: true });
    const deltaSameCandidate = mergeRemoteViewSnapshot({
      jobId: "job-delta-unit",
      view: deltaSameView,
      existing: initialCandidate,
      cityDid: CITY,
      now: NOW + 10,
      replaceEntries: false,
    });
    const sameRes = store.applyView({
      job: "job-delta-unit",
      view: deltaSameView,
      candidate: deltaSameCandidate,
      existing: initialCandidate,
      replaceEntries: false,
      immediateLive: true,
    });
    expect(sameRes.coarseChanged).toBe(false);
    expect(store.getCommitted("job-delta-unit")?.hasMoreBefore).toBe(false);
    expect(deltaSameCandidate.hasMoreBefore).toBeUndefined();

    const gapCache = createTurnCache(() => ADA);
    await gapCache.putJob(makeJobMeta("job-gap", "demos", 20, NOW + 100));
    await gapCache.appendEntries(CITY, "job-gap", 20, makeEntries(10, "Early"));
    const gapTail = makeEntries(30, "Tail", 81);
    const gapViewCalls: ValueMap[] = [];

    const gapDevice = start(demosApp, {
      me: "",
      city: CITY,
      roles: [],
      now: NOW + 500,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: "job-gap",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 500,
                },
              ],
            };
          }
          if (call === "bot-home") {
            return {
              bot: "demos",
              owner: ADA,
              job: "job-gap",
              state: "done",
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
              updatedAt: NOW + 500,
            };
          }
          if (call === "view" && input.job === "job-gap") {
            gapViewCalls.push(input);
            return makeViewFrame("job-gap", "demos", 20, gapTail, { hasMoreBefore: true, updatedAt: NOW + 500 }) as unknown as ValueMap;
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(gapDevice);
    const gapModel = gapDevice.model<DemosModel>("demos");
    const unregGap = gapModel.registerTurnCache?.(gapCache);
    try {
      gapDevice.as(ADA, ["coordinator"]);
      await vi.waitFor(() => {
        const active = gapModel.sources.state.getSnapshot().active;
        expect(active?.entries?.[0]?.entryId).toBe(81);
        expect(active?.entries).toHaveLength(30);
        expect(active?.hasMoreBefore).toBe(true);
      });
      expect(gapViewCalls.some((c) => c.fromEntryId === 10)).toBe(true);
      expect(gapViewCalls.some((c) => c.fromEntryId === undefined)).toBe(true);
    } finally {
      unregGap?.();
      gapDevice.dispose();
    }

    const forkCache = createTurnCache(() => ADA);
    await forkCache.putJob(makeJobMeta("job-fork-fail", "demos", 30, NOW + 100));
    await forkCache.appendEntries(CITY, "job-fork-fail", 30, makeEntries(6, "Keep cached"));
    let forkRetryAttempted = false;

    const forkDevice = start(demosApp, {
      me: "",
      city: CITY,
      roles: [],
      now: NOW + 600,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: "job-fork-fail",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 600,
                },
              ],
            };
          }
          if (call === "bot-home") {
            return {
              bot: "demos",
              owner: ADA,
              job: "job-fork-fail",
              state: "done",
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
              updatedAt: NOW + 600,
            };
          }
          if (call === "view" && input.job === "job-fork-fail") {
            if (input.fromEntryId !== undefined) {
              return makeViewFrame("job-fork-fail", "demos", 31, [], { hasMoreBefore: true, updatedAt: NOW + 600 }) as unknown as ValueMap;
            }
            forkRetryAttempted = true;
            throw new Error("fork retry failed");
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(forkDevice);
    const forkModel = forkDevice.model<DemosModel>("demos");
    const unregFork = forkModel.registerTurnCache?.(forkCache);
    try {
      forkDevice.as(ADA, ["coordinator"]);
      await vi.waitFor(() => expect(forkRetryAttempted).toBe(true), { timeout: 2_000 });
      await delay(40);
      const active = forkModel.sources.state.getSnapshot().active;
      expect(active?.conversationId).toBe(30);
      expect(active?.entries).toHaveLength(6);
      expect(active?.entries?.[5]?.text).toContain("Keep cached reply #6");
    } finally {
      unregFork?.();
      forkDevice.dispose();
    }
  });

  test("slow IDB cache read resolving after remote view never clobbers fresher remote turns, and wedged IDB open falls back cleanly", async () => {
    const staleEntries = makeEntries(2, "Stale cache");
    const freshEntries = makeEntries(4, "Fresh remote");
    let resolveSlowRead: ((entries: readonly DemosTurnEntry[]) => void) | undefined;

    const slowCache = {
      async loadJobs() {
        return [makeJobMeta("job-race", "demos", 40, NOW + 10)];
      },
      loadLatestEntries() {
        return new Promise<readonly DemosTurnEntry[]>((resolve) => {
          resolveSlowRead = resolve;
        });
      },
      async appendEntries() {},
      async putJob() {},
      async deleteJob() {},
    };

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW + 100,
      services: {
        agent: async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "list") {
            return {
              jobs: [
                {
                  job: "job-race",
                  bot: "demos",
                  owner: ADA,
                  role: "general",
                  state: "done",
                  ask: "Fresh remote prompt #1",
                  steps: 2,
                  tokens: 40,
                  deliverableCount: 0,
                  checkpointCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 100,
                },
              ],
            };
          }
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: "job-race",
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: NOW + 100,
                },
              ],
            };
          }
          if (call === "bot-home") {
            return {
              bot: "demos",
              owner: ADA,
              job: "job-race",
              state: "done",
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
              updatedAt: NOW + 100,
            };
          }
          if (call === "view" && input.job === "job-race") {
            await delay(15);
            return makeViewFrame("job-race", "demos", 40, freshEntries, { updatedAt: NOW + 100 }) as unknown as ValueMap;
          }
          return { jobs: [], bots: [], memories: [], routines: [], channels: [], revision: "r1", state: "", conflict: false };
        },
      },
    });
    seedCoordinator(device);
    const model = device.model<DemosModel>("demos");
    try {
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().ready).toBe(true));
      const unreg = model.registerTurnCache?.(slowCache);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.entries).toHaveLength(4), { timeout: 2_000 });
      resolveSlowRead?.(staleEntries);
      await delay(30);
      const active = model.sources.state.getSnapshot().active;
      expect(active?.entries).toHaveLength(4);
      expect(active?.entries?.[3]?.text).toBe("Fresh remote reply #4");
      unreg?.();
    } finally {
      device.dispose();
    }

    vi.useFakeTimers();
    try {
      const wedgedFactory = {
        open() {
          return {} as IDBOpenDBRequest;
        },
        deleteDatabase() {
          return {} as IDBOpenDBRequest;
        },
      } as unknown as IDBFactory;
      const cache = createTurnCache(() => ADA, wedgedFactory);
      const writePromise = cache.putJob(makeJobMeta("job-mem", "demos", 50, NOW));
      await vi.advanceTimersByTimeAsync(2_100);
      await writePromise;
      const loadedPromise = cache.loadJobs(CITY);
      await vi.advanceTimersByTimeAsync(2_100);
      const loaded = await loadedPromise;
      expect(loaded.map((j) => j.job)).toEqual(["job-mem"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
