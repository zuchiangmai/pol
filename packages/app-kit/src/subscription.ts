import { cell, type Source } from "@pol/contract";
import type { AppData } from "@pol/contract/app";
import { isValueMap } from "@pol/zu";
import {
  type CancellableSleep,
  classifyServiceFailure,
  type ServiceAccessStatus,
  type ServiceClientCityLike,
  type ServiceClientClockLike,
  ServiceClientError,
  ServiceScopeChangedError,
  startCancellableSleep,
} from "./service-client.ts";
import { clockNow } from "./time.ts";

/** Default `ctx.data` store type used for LRU stream cursor persistence. */
export const DEFAULT_STREAM_CURSOR_STORE_TYPE = "app/stream-cursors";

/** Default maximum number of persisted stream cursors retained in `ctx.data` LRU storage. */
export const DEFAULT_STREAM_CURSOR_MAX_ENTRIES = 64;

/** Default polling interval (`1_000 ms`) when `watch` is absent and `snapshot.pollMs` is unspecified. */
export const DEFAULT_STREAM_POLL_MS = 1_000;

/** Default initial exponential backoff base (`400 ms`) on transient stream failure. */
export const DEFAULT_STREAM_BACKOFF_BASE_MS = 400;

/** Default exponential backoff ceiling (`10_000 ms`) on repeated transient stream failures. */
export const DEFAULT_STREAM_BACKOFF_MAX_MS = 10_000;

/** Maximum `Retry-After` delay (`5 minutes`) honored during stream backoff. */
export const MAX_STREAM_RETRY_AFTER_MS = 300_000;

/** Lifecycle phase of a `Snapshot -> Replay -> Live` stream subscription. */
export type StreamSubscriptionPhase = "snapshot" | "replay" | "live" | "paused" | "stopped";

/** Wake trigger reason passed to `StreamSubscription.wake`. */
export type StreamWakeReason = "reconnect" | "resume" | "queued";

/** Minimal sequenced stream event shape normalized by `normalizeStreamEvents`. */
export interface StreamEventLike {
  /** 1-based monotonic sequence integer emitted by the host stream. */
  readonly seq: number | bigint;
}

/** Result of normalizing, sorting, and deduplicating an incoming stream event batch against `afterCursor`. */
export interface NormalizedStreamBatch<TEvent extends StreamEventLike = StreamEventLike> {
  /** Strictly ascending, deduplicated events with `seq > afterCursor`. */
  readonly events: readonly TEvent[];
  /** Highest sequence number in `events`, or `afterCursor` when `events` is empty. */
  readonly nextCursor: number;
  /** True when `events` skips one or more sequence numbers after `afterCursor` or internally. */
  readonly hasGap: boolean;
}

function seqOf(event: StreamEventLike): number {
  return Number(event.seq);
}

/** Filters duplicate events (`seq <= afterCursor`), sorts out-of-order frames, deduplicates identical `seq`s, and flags gaps. */
export function normalizeStreamEvents<TEvent extends StreamEventLike>(
  events: readonly TEvent[],
  afterCursor: number,
): NormalizedStreamBatch<TEvent> {
  if (events.length === 0) {
    return Object.freeze({
      events: Object.freeze([]),
      nextCursor: afterCursor,
      hasGap: false,
    });
  }

  const indexed: { readonly seq: number; readonly index: number; readonly event: TEvent }[] = [];
  for (let i = 0; i < events.length; i++) {
    const item = events[i];
    if (!item) continue;
    const seq = seqOf(item);
    if (!Number.isFinite(seq) || seq <= afterCursor) continue;
    indexed.push({ seq, index: i, event: item });
  }

  if (indexed.length === 0) {
    return Object.freeze({
      events: Object.freeze([]),
      nextCursor: afterCursor,
      hasGap: false,
    });
  }

  indexed.sort((a, b) => a.seq - b.seq || a.index - b.index);

  const deduped: TEvent[] = [];
  let prevSeq = afterCursor;
  let hasGap = false;
  let seenSeq: number | undefined;

  for (const item of indexed) {
    if (seenSeq === item.seq) continue;
    seenSeq = item.seq;
    if (item.seq > prevSeq + 1) {
      hasGap = true;
    }
    prevSeq = item.seq;
    deduped.push(item.event);
  }

  return Object.freeze({
    events: Object.freeze(deduped),
    nextCursor: prevSeq,
    hasGap,
  });
}

/** Active identity and city scope bound to a running `StreamSubscription`. */
export interface StreamScope {
  /** Bound city DID at subscription start. */
  readonly cityDid: string;
  /** Bound active person DID at subscription start. */
  readonly meDid: string;
  /** Composite scope key (`${cityDid}:${meDid}` or custom `scopeOf()`). */
  readonly scope: string;
}

/** Metadata passed to `applySnapshot` describing how a frame was obtained and normalized. */
export interface StreamApplyInfo<TEvent extends StreamEventLike = StreamEventLike> {
  /** True when `snapshot` represents a full `after = 0` reload replacing prior incremental history. */
  readonly isFullSnapshot: boolean;
  /** Monotonic cursor prior to applying this snapshot. */
  readonly previousCursor: number;
  /** Monotonic cursor after applying this snapshot. */
  readonly nextCursor: number;
  /** Normalized, ordered, deduplicated events contained in `snapshot`. */
  readonly events: readonly TEvent[];
  /** Current subscription phase during application (`snapshot`, `replay`, or `live`). */
  readonly phase: StreamSubscriptionPhase;
}

/** Durable LRU cursor persistence configuration backed by `ctx.data`. */
export interface StreamCursorStoreOptions {
  /** Unique logical identifier of the stream within the current scope (e.g. `jobId`). */
  readonly streamKey: string;
  /** `ctx.data` store type key (defaults to `"app/stream-cursors"`). */
  readonly storeType?: string | undefined;
  /** Maximum cursor records retained before LRU eviction (defaults to `64`). */
  readonly maxEntries?: number | undefined;
}

/** Minimal service readiness handle observed by `StreamSubscription` for auto-wake on reconnect. */
export interface StreamServiceReadinessLike {
  /** Reads the latest `ServiceAccessStatus`. */
  status(): Pick<ServiceAccessStatus, "ready" | "recovering" | "readiness" | "scope">;
  /** Reactive source emitting whenever service readiness changes. */
  readonly source: Source<Pick<ServiceAccessStatus, "ready" | "recovering" | "readiness" | "scope">>;
}

/** Minimal device context consumed by `createStreamSubscription`. */
export interface StreamSubscriptionContext {
  /** Optional city capability for `(cityDid, meDid)` scope fencing and `snapshot.owner` validation. */
  readonly city?: ServiceClientCityLike | undefined;
  /** Optional clock capability for backoff timers and polling intervals. */
  readonly clock?: ServiceClientClockLike | undefined;
  /** Optional cryptographic random source for backoff jitter. */
  readonly random?: { bytes(count: number): Uint8Array } | undefined;
  /** Optional encrypted local data store for durable LRU cursor persistence. */
  readonly data?: AppData | undefined;
  /** Optional Cordis/app unload lifecycle hook ensuring automatic cleanup on plugin dispose. */
  readonly effect?: ((fn: () => () => void, label?: string) => () => void) | undefined;
}

/** Configuration options for `createStreamSubscription`. */
export interface StreamSubscriptionOptions<TSnapshot, TEvent extends StreamEventLike = StreamEventLike> {
  /** Fetches a snapshot or incremental delta (`afterCursor === 0` for full snapshot, `> 0` for incremental). */
  readonly fetchSnapshot: (afterCursor: number) => Promise<TSnapshot>;
  /** Optional live push transport (SSE/watch); falls back to continuous `fetchSnapshot` polling when omitted. */
  readonly watch?:
    | ((afterCursor: number, onSnapshot: (snapshot: TSnapshot) => void | Promise<void>, onEnd: (error?: unknown) => void) => () => void)
    | undefined;
  /** Applies each validated, normalized snapshot/event batch to local state. */
  readonly applySnapshot: (snapshot: TSnapshot, info: StreamApplyInfo<TEvent>) => void | Promise<void>;
  /** Extracts the event array from `snapshot` (defaults to reading `snapshot.events` when present). */
  readonly eventsOf?: ((snapshot: TSnapshot) => readonly TEvent[]) | undefined;
  /** Clones `snapshot` with a normalized `events` array (defaults to `{ ...snapshot, events }` on plain objects). */
  readonly withEvents?: ((snapshot: TSnapshot, events: readonly TEvent[]) => TSnapshot) | undefined;
  /** Computes the maximum sequence number covered by a full snapshot (defaults to max `event.seq`). */
  readonly maxSeqOf?: ((snapshot: TSnapshot, events: readonly TEvent[]) => number) | undefined;
  /** Predicate indicating whether the stream should remain open for further updates. */
  readonly isActive?: ((snapshot: TSnapshot) => boolean) | undefined;
  /** Reads a server-suggested poll interval in ms from `snapshot` (defaults to `snapshot.pollMs`). */
  readonly pollMsOf?: ((snapshot: TSnapshot) => number | undefined) | undefined;
  /** Reads the owner DID from `snapshot` (defaults to `snapshot.owner`). */
  readonly ownerOf?: ((snapshot: TSnapshot) => string | undefined) | undefined;
  /** Custom owner authorization predicate; defaults to accepting `meDid` or `cityDid`. */
  readonly acceptOwner?: ((snapshot: TSnapshot, scope: StreamScope) => boolean) | undefined;
  /** Custom scope string resolver; defaults to `${cityDid}:${meDid}`. */
  readonly scopeOf?: (() => string) | undefined;
  /** Optional `SharedServiceClient` observed to pause while unready and auto-wake on `"ready"`. */
  readonly serviceClient?: StreamServiceReadinessLike | undefined;
  /** Initial cursor value or lazy reader (defaults to `0`). */
  readonly initialCursor?: number | (() => number) | undefined;
  /** Optional durable LRU cursor persistence in `ctx.data`. */
  readonly cursorStore?: StreamCursorStoreOptions | undefined;
  /** Default poll delay in ms when `watch` is absent and `pollMsOf` returns `undefined` (defaults to `1_000`). */
  readonly defaultPollMs?: number | undefined;
  /** Exponential backoff base in ms (defaults to `400`). */
  readonly backoffBaseMs?: number | undefined;
  /** Exponential backoff maximum in ms (defaults to `10_000`). */
  readonly backoffMaxMs?: number | undefined;
  /** Maximum `Retry-After` delay in ms (defaults to `300_000`). */
  readonly maxRetryAfterMs?: number | undefined;
}

/** Reactive status snapshot exposed on `StreamSubscription.source`. */
export interface StreamSubscriptionStatus {
  /** Current subscription phase. */
  readonly phase: StreamSubscriptionPhase;
  /** Current monotonic event sequence cursor. */
  readonly cursor: number;
  /** Monotonic connection generation counter fencing stale frames and timers. */
  readonly generation: number;
  /** Consecutive transient failure count driving exponential backoff. */
  readonly consecutiveErrors: number;
  /** Active scope string bound to the subscription. */
  readonly scope: string;
  /** Concise message of the most recent transient or terminal failure, if any. */
  readonly lastError?: string | undefined;
}

/** Handle returned by `createStreamSubscription`. */
export interface StreamSubscription<TSnapshot> {
  /** Reactive source emitting frozen `StreamSubscriptionStatus` snapshots. */
  readonly source: Source<StreamSubscriptionStatus>;
  /** Synchronously returns the current frozen `StreamSubscriptionStatus`. */
  status(): StreamSubscriptionStatus;
  /** Synchronously returns the current `StreamSubscriptionPhase`. */
  phase(): StreamSubscriptionPhase;
  /** Synchronously returns the current monotonic sequence cursor. */
  getCursor(): number;
  /** Starts following the stream (or returns the active run promise) until inactive, stopped, or terminally failed. */
  start(): Promise<TSnapshot | undefined>;
  /** Wakes a paused/polling subscription immediately or flags an active stream to continue after a queued turn. */
  wake(reason?: StreamWakeReason): void;
  /** Cancels active watches/timers and settles any pending `start()` call cleanly. */
  stop(): void;
}

const TERMINAL_STATES: ReadonlySet<string> = new Set(["done", "stopped", "failed", "completed", "cancelled"]);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStreamEventLike(value: unknown): value is StreamEventLike {
  return isObjectRecord(value) && (typeof value.seq === "number" || typeof value.seq === "bigint");
}

function defaultEventsOf<TSnapshot, TEvent extends StreamEventLike>(snapshot: TSnapshot): readonly TEvent[] {
  if (!isObjectRecord(snapshot) || !Array.isArray(snapshot.events)) return Object.freeze([]);
  const out: TEvent[] = [];
  for (const item of snapshot.events) {
    if (isStreamEventLike(item)) {
      out.push(item as TEvent);
    }
  }
  return Object.freeze(out);
}

function defaultWithEvents<TSnapshot, TEvent extends StreamEventLike>(snapshot: TSnapshot, events: readonly TEvent[]): TSnapshot {
  if (!isObjectRecord(snapshot) || Array.isArray(snapshot) || !("events" in snapshot)) {
    return snapshot;
  }
  return { ...snapshot, events };
}

function defaultMaxSeqOf<TSnapshot, TEvent extends StreamEventLike>(_snapshot: TSnapshot, events: readonly TEvent[]): number {
  let max = 0;
  for (const ev of events) {
    const s = seqOf(ev);
    if (Number.isFinite(s) && s > max) max = s;
  }
  return max;
}

function defaultIsActive<TSnapshot>(snapshot: TSnapshot): boolean {
  if (!isObjectRecord(snapshot)) return false;
  if (typeof snapshot.state === "string") {
    return !TERMINAL_STATES.has(snapshot.state);
  }
  return true;
}

function defaultPollMsOf<TSnapshot>(snapshot: TSnapshot): number | undefined {
  if (!isObjectRecord(snapshot)) return undefined;
  const raw = snapshot.pollMs;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "bigint" && raw > 0n) return Number(raw);
  return undefined;
}

function defaultOwnerOf<TSnapshot>(snapshot: TSnapshot): string | undefined {
  if (!isObjectRecord(snapshot)) return undefined;
  return typeof snapshot.owner === "string" && snapshot.owner !== "" ? snapshot.owner : undefined;
}

function readTimestampNumber(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "bigint") return Number(raw);
  return 0;
}

function randomFraction(random: { bytes(count: number): Uint8Array } | undefined): number {
  if (!random) return 0.25;
  const bytes = random.bytes(2);
  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  return ((b0 << 8) | b1) / 65_536;
}

function computeBackoffDelayMs(
  consecutiveErrors: number,
  retryAfterMs: number | undefined,
  baseMs: number,
  maxMs: number,
  maxRetryAfterMs: number,
  random: { bytes(count: number): Uint8Array } | undefined,
): number {
  const step = Math.min(Math.max(0, consecutiveErrors - 1), 10);
  const expMs = Math.min(maxMs, baseMs * 2 ** step);
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    return Math.min(Math.max(retryAfterMs, expMs), maxRetryAfterMs);
  }
  const jittered = Math.round(expMs - (randomFraction(random) * expMs) / 2);
  return Math.max(1, jittered);
}

function cursorStorageKey(scope: string, streamKey: string): string {
  return `${encodeURIComponent(scope)}:${encodeURIComponent(streamKey)}`;
}

/** Creates a compartment-safe `StreamSubscription` supporting `Snapshot -> Replay -> Live`, 2-stage gap healing, and scope fencing. */
export function createStreamSubscription<TSnapshot, TEvent extends StreamEventLike = StreamEventLike>(
  ctx: StreamSubscriptionContext,
  options: StreamSubscriptionOptions<TSnapshot, TEvent>,
): StreamSubscription<TSnapshot> {
  const extractEvents = options.eventsOf ?? defaultEventsOf<TSnapshot, TEvent>;
  const replaceEvents = options.withEvents ?? defaultWithEvents<TSnapshot, TEvent>;
  const computeMaxSeq = options.maxSeqOf ?? defaultMaxSeqOf<TSnapshot, TEvent>;
  const checkActive = options.isActive ?? defaultIsActive<TSnapshot>;
  const readPollMs = options.pollMsOf ?? defaultPollMsOf<TSnapshot>;
  const readOwner = options.ownerOf ?? defaultOwnerOf<TSnapshot>;

  const defaultPollMs = Math.max(10, options.defaultPollMs ?? DEFAULT_STREAM_POLL_MS);
  const backoffBaseMs = Math.max(10, options.backoffBaseMs ?? DEFAULT_STREAM_BACKOFF_BASE_MS);
  const backoffMaxMs = Math.max(backoffBaseMs, options.backoffMaxMs ?? DEFAULT_STREAM_BACKOFF_MAX_MS);
  const maxRetryAfterMs = Math.max(backoffMaxMs, options.maxRetryAfterMs ?? MAX_STREAM_RETRY_AFTER_MS);

  const readInitialCursor = (): number => {
    if (typeof options.initialCursor === "function") {
      return Math.max(0, Math.trunc(options.initialCursor()));
    }
    if (typeof options.initialCursor === "number" && Number.isFinite(options.initialCursor)) {
      return Math.max(0, Math.trunc(options.initialCursor));
    }
    return 0;
  };

  const readCurrentScope = (): StreamScope => {
    const citySnap = ctx.city ? (ctx.city.source ? ctx.city.source.getSnapshot() : ctx.city.now()) : undefined;
    const cityDid = citySnap?.did ?? "";
    const meDid = citySnap?.me ?? "";
    const scope = options.scopeOf ? options.scopeOf() : `${cityDid}:${meDid}`;
    return Object.freeze({ cityDid, meDid, scope });
  };

  let cursor = readInitialCursor();
  let currentPhase: StreamSubscriptionPhase = "stopped";
  let generation = 0;
  let consecutiveErrors = 0;
  let lastError: string | undefined;
  let activeScope = readCurrentScope();
  let activeRun: Promise<TSnapshot | undefined> | undefined;
  let wakeActiveRun: ((reason: StreamWakeReason) => void) | undefined;
  let stopActiveRun: (() => void) | undefined;

  const makeStatus = (): StreamSubscriptionStatus =>
    Object.freeze({
      phase: currentPhase,
      cursor,
      generation,
      consecutiveErrors,
      scope: activeScope.scope,
      ...(lastError !== undefined ? { lastError } : {}),
    });

  const statusCell = cell<StreamSubscriptionStatus>(makeStatus());

  const publishStatus = (): void => {
    statusCell.set(makeStatus());
  };

  const advanceCursor = async (nextCursor: number, scope: string, allowReset = false): Promise<void> => {
    const truncated = Math.max(0, Math.trunc(nextCursor));
    const normalized = allowReset ? truncated : Math.max(cursor, truncated);
    const changed = normalized !== cursor;
    cursor = normalized;
    publishStatus();

    if (!changed || !ctx.data || !options.cursorStore) return;
    const storeType = options.cursorStore.storeType ?? DEFAULT_STREAM_CURSOR_STORE_TYPE;
    const maxEntries = Math.max(1, options.cursorStore.maxEntries ?? DEFAULT_STREAM_CURSOR_MAX_ENTRIES);
    const key = cursorStorageKey(scope, options.cursorStore.streamKey);
    const now = clockNow(ctx.clock);

    try {
      await ctx.data.write(storeType, key, {
        scope,
        streamKey: options.cursorStore.streamKey,
        cursor: normalized,
        updatedAt: Math.trunc(now),
      });
      const rows = await ctx.data.read(storeType);
      if (rows.length > maxEntries) {
        const candidates = rows
          .filter((row) => row.key !== key)
          .sort((a, b) => {
            const ua = isValueMap(a.value) ? readTimestampNumber(a.value.updatedAt) : 0;
            const ub = isValueMap(b.value) ? readTimestampNumber(b.value.updatedAt) : 0;
            return ua - ub || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
          });
        const excess = rows.length - maxEntries;
        for (let i = 0; i < excess && i < candidates.length; i++) {
          const victim = candidates[i];
          if (victim) {
            await ctx.data.remove(storeType, victim.key);
          }
        }
      }
    } catch {
      return;
    }
  };

  const hydratePersistedCursor = async (scope: string): Promise<void> => {
    if (!ctx.data || !options.cursorStore) return;
    const storeType = options.cursorStore.storeType ?? DEFAULT_STREAM_CURSOR_STORE_TYPE;
    const targetKey = cursorStorageKey(scope, options.cursorStore.streamKey);
    try {
      const rows = await ctx.data.read(storeType);
      const found = rows.find((r) => r.key === targetKey);
      if (found && isValueMap(found.value) && found.value.scope === scope) {
        const rawCursor = found.value.cursor;
        if ((typeof rawCursor === "number" || typeof rawCursor === "bigint") && Number(rawCursor) > cursor) {
          cursor = Math.trunc(Number(rawCursor));
          publishStatus();
        }
      }
    } catch {
      return;
    }
  };

  const verifyScopeAndOwner = (snapshot: TSnapshot, bound: StreamScope): Error | undefined => {
    const nowScope = readCurrentScope();
    if (
      nowScope.scope !== bound.scope ||
      (bound.cityDid !== "" && nowScope.cityDid !== bound.cityDid) ||
      (bound.meDid !== "" && nowScope.meDid !== bound.meDid)
    ) {
      return new ServiceScopeChangedError(bound.scope, nowScope.scope, true);
    }

    if (options.acceptOwner) {
      if (!options.acceptOwner(snapshot, bound)) {
        return new ServiceClientError({
          kind: "forbidden",
          word: "deny",
          status: 403,
          service: "stream",
          message: "You don’t have access to this stream.",
          dispatched: true,
        });
      }
      return undefined;
    }

    const owner = readOwner(snapshot);
    if (owner !== undefined && (bound.meDid !== "" || bound.cityDid !== "")) {
      const matchesMe = bound.meDid !== "" && owner === bound.meDid;
      const matchesCity = bound.cityDid !== "" && owner === bound.cityDid;
      if (!matchesMe && !matchesCity) {
        return new ServiceClientError({
          kind: "forbidden",
          word: "deny",
          status: 403,
          service: "stream",
          message: "You don’t have access to this stream.",
          dispatched: true,
        });
      }
    }
    return undefined;
  };

  const startRun = (): Promise<TSnapshot | undefined> => {
    if (activeRun) return activeRun;

    cursor = Math.max(cursor, readInitialCursor());
    const boundScope = readCurrentScope();
    activeScope = boundScope;
    consecutiveErrors = 0;
    lastError = undefined;
    currentPhase = cursor > 0 ? "replay" : "snapshot";
    publishStatus();

    const runPromise = new Promise<TSnapshot | undefined>((resolve, reject) => {
      let stopped = false;
      let waiting = false;
      let pendingWake: StreamWakeReason | undefined;
      let detachWatch: (() => void) | undefined;
      let activeSleep: CancellableSleep | undefined;
      let lastSnapshot: TSnapshot | undefined;
      const externalStops: (() => void)[] = [];

      const releaseTransport = (): void => {
        generation += 1;
        activeSleep?.cancel();
        activeSleep = undefined;
        const close = detachWatch;
        detachWatch = undefined;
        close?.();
      };

      const finish = (finalSnapshot: TSnapshot | undefined, error?: unknown): void => {
        if (stopped) return;
        stopped = true;
        waiting = false;
        releaseTransport();
        while (externalStops.length > 0) {
          const stopSub = externalStops.pop();
          stopSub?.();
        }
        currentPhase = "stopped";
        activeRun = undefined;
        wakeActiveRun = undefined;
        stopActiveRun = undefined;
        publishStatus();
        if (error !== undefined) {
          reject(error);
        } else {
          resolve(finalSnapshot);
        }
      };

      const scheduleReconnect = (error: unknown): void => {
        if (stopped) return;
        const nowScope = readCurrentScope();
        if (nowScope.scope !== boundScope.scope) {
          finish(undefined, new ServiceScopeChangedError(boundScope.scope, nowScope.scope, true));
          return;
        }
        const classified = classifyServiceFailure(error);
        lastError = classified.message;
        if (!classified.retryable) {
          finish(undefined, error);
          return;
        }
        releaseTransport();
        waiting = true;
        consecutiveErrors += 1;
        currentPhase = "paused";
        publishStatus();

        const pauseGen = generation;
        const delayMs = computeBackoffDelayMs(
          consecutiveErrors,
          classified.retryAfterMs,
          backoffBaseMs,
          backoffMaxMs,
          maxRetryAfterMs,
          ctx.random,
        );
        const sleep = startCancellableSleep(ctx.clock, delayMs);
        activeSleep = sleep;
        void sleep.promise.then(
          (completed) => {
            if (activeSleep === sleep) activeSleep = undefined;
            if (completed && !stopped && generation === pauseGen) {
              connect();
            }
          },
          (pauseErr: unknown) => {
            if (activeSleep === sleep) activeSleep = undefined;
            if (!stopped && generation === pauseGen) {
              finish(undefined, pauseErr);
            }
          },
        );
      };

      const healGap = async (baseCursor: number): Promise<void> => {
        releaseTransport();
        waiting = false;
        const healAttempt = generation;
        currentPhase = "replay";
        publishStatus();

        try {
          if (baseCursor > 0) {
            const catchupSnap = await options.fetchSnapshot(baseCursor);
            if (stopped || generation !== healAttempt) return;
            const scopeErr = verifyScopeAndOwner(catchupSnap, boundScope);
            if (scopeErr) {
              finish(undefined, scopeErr);
              return;
            }
            const rawCatchupEvents = extractEvents(catchupSnap);
            const stage1 = normalizeStreamEvents(rawCatchupEvents, baseCursor);
            if (stage1.events.length > 0 && !stage1.hasGap) {
              const normalizedCatchup = replaceEvents(catchupSnap, stage1.events);
              await options.applySnapshot(normalizedCatchup, {
                isFullSnapshot: false,
                previousCursor: baseCursor,
                nextCursor: stage1.nextCursor,
                events: stage1.events,
                phase: "replay",
              });
              if (stopped || generation !== healAttempt) return;
              lastSnapshot = normalizedCatchup;
              consecutiveErrors = 0;
              lastError = undefined;
              await advanceCursor(stage1.nextCursor, boundScope.scope);
              if (stopped || generation !== healAttempt) return;

              if (!checkActive(normalizedCatchup)) {
                if (pendingWake === "queued") {
                  pendingWake = undefined;
                  connect();
                  return;
                }
                finish(normalizedCatchup);
                return;
              }
              currentPhase = "live";
              publishStatus();
              connect();
              return;
            }
          }

          currentPhase = "snapshot";
          publishStatus();
          const fullSnap = await options.fetchSnapshot(0);
          if (stopped || generation !== healAttempt) return;
          const fullScopeErr = verifyScopeAndOwner(fullSnap, boundScope);
          if (fullScopeErr) {
            finish(undefined, fullScopeErr);
            return;
          }

          const rawFullEvents = extractEvents(fullSnap);
          const sortedFull = normalizeStreamEvents(rawFullEvents, 0);
          const fullMaxSeq = Math.max(0, computeMaxSeq(fullSnap, sortedFull.events), sortedFull.nextCursor);
          const normalizedFull = replaceEvents(fullSnap, sortedFull.events);

          await options.applySnapshot(normalizedFull, {
            isFullSnapshot: true,
            previousCursor: baseCursor,
            nextCursor: fullMaxSeq,
            events: sortedFull.events,
            phase: "snapshot",
          });
          if (stopped || generation !== healAttempt) return;

          lastSnapshot = normalizedFull;
          consecutiveErrors = 0;
          lastError = undefined;
          await advanceCursor(fullMaxSeq, boundScope.scope, true);
          if (stopped || generation !== healAttempt) return;

          if (!checkActive(normalizedFull)) {
            if (pendingWake === "queued") {
              pendingWake = undefined;
              connect();
              return;
            }
            finish(normalizedFull);
            return;
          }

          currentPhase = "live";
          publishStatus();
          connect();
        } catch (healErr) {
          if (!stopped && generation === healAttempt) {
            scheduleReconnect(healErr);
          }
        }
      };

      const processIncoming = async (snapshot: TSnapshot, attempt: number, viaFullFetch: boolean): Promise<boolean> => {
        if (stopped || generation !== attempt) return false;
        const scopeErr = verifyScopeAndOwner(snapshot, boundScope);
        if (scopeErr) {
          finish(undefined, scopeErr);
          return false;
        }

        const accepted = cursor;
        const rawEvents = extractEvents(snapshot);

        if (viaFullFetch) {
          const sorted = normalizeStreamEvents(rawEvents, 0);
          const maxSeq = Math.max(0, computeMaxSeq(snapshot, sorted.events), sorted.nextCursor);
          const normalizedSnap = replaceEvents(snapshot, sorted.events);
          await options.applySnapshot(normalizedSnap, {
            isFullSnapshot: true,
            previousCursor: accepted,
            nextCursor: maxSeq,
            events: sorted.events,
            phase: "snapshot",
          });
          if (stopped || generation !== attempt) return false;
          lastSnapshot = normalizedSnap;
          consecutiveErrors = 0;
          lastError = undefined;
          await advanceCursor(maxSeq, boundScope.scope, true);
          if (stopped || generation !== attempt) return false;

          if (!checkActive(normalizedSnap)) {
            if (pendingWake === "queued") {
              pendingWake = undefined;
              connect();
              return false;
            }
            finish(normalizedSnap);
            return false;
          }
          currentPhase = "live";
          publishStatus();
          return true;
        }

        if (
          currentPhase === "replay" &&
          accepted > 0 &&
          ((options.maxSeqOf !== undefined && options.maxSeqOf(snapshot, rawEvents) < accepted) ||
            (rawEvents.length > 0 && defaultMaxSeqOf(snapshot, rawEvents) < accepted))
        ) {
          await healGap(0);
          return false;
        }

        const batch = normalizeStreamEvents(rawEvents, accepted);
        if (batch.hasGap) {
          await healGap(accepted);
          return false;
        }

        const active = checkActive(snapshot);
        if (rawEvents.length > 0 && batch.events.length === 0 && active) {
          consecutiveErrors = 0;
          lastError = undefined;
          if (currentPhase !== "live") {
            currentPhase = "live";
            publishStatus();
          }
          return true;
        }

        const applyPhase: StreamSubscriptionPhase = currentPhase === "snapshot" || currentPhase === "replay" ? currentPhase : "live";
        const normalizedSnap = replaceEvents(snapshot, batch.events);
        await options.applySnapshot(normalizedSnap, {
          isFullSnapshot: accepted === 0 && currentPhase === "snapshot",
          previousCursor: accepted,
          nextCursor: batch.nextCursor,
          events: batch.events,
          phase: applyPhase,
        });
        if (stopped || generation !== attempt) return false;

        lastSnapshot = normalizedSnap;
        consecutiveErrors = 0;
        lastError = undefined;
        await advanceCursor(batch.nextCursor, boundScope.scope);
        if (stopped || generation !== attempt) return false;

        if (!active) {
          if (pendingWake === "queued") {
            pendingWake = undefined;
            connect();
            return false;
          }
          finish(normalizedSnap);
          return false;
        }

        currentPhase = "live";
        publishStatus();
        return true;
      };

      const connect = (): void => {
        if (stopped) return;
        const nowScope = readCurrentScope();
        if (
          nowScope.scope !== boundScope.scope ||
          (boundScope.cityDid !== "" && nowScope.cityDid !== boundScope.cityDid) ||
          (boundScope.meDid !== "" && nowScope.meDid !== boundScope.meDid)
        ) {
          finish(undefined, new ServiceScopeChangedError(boundScope.scope, nowScope.scope, false));
          return;
        }

        releaseTransport();
        waiting = false;
        const attempt = generation;

        if (options.serviceClient) {
          const svc = options.serviceClient.status();
          if (svc.scope !== "" && options.scopeOf === undefined && svc.scope !== boundScope.scope) {
            finish(undefined, new ServiceScopeChangedError(boundScope.scope, svc.scope, false));
            return;
          }
          if (!svc.ready) {
            if (!svc.recovering) {
              finish(
                undefined,
                new ServiceClientError({
                  kind:
                    svc.readiness === "auth_expired" ? "auth_expired" : svc.readiness === "forbidden" ? "forbidden" : "not_found_service",
                  word: svc.readiness === "auth_expired" ? "auth" : svc.readiness === "forbidden" ? "deny" : "none",
                  status: svc.readiness === "auth_expired" ? 401 : svc.readiness === "forbidden" ? 403 : 404,
                  service: "stream",
                  message: "Stream service is not available.",
                  dispatched: false,
                }),
              );
              return;
            }
            waiting = true;
            currentPhase = "paused";
            publishStatus();
            return;
          }
        }

        const after = cursor;
        if (currentPhase === "paused" || currentPhase === "stopped") {
          currentPhase = after > 0 ? "replay" : "snapshot";
        }
        pendingWake = undefined;
        publishStatus();

        if (!options.watch) {
          void (async (): Promise<void> => {
            try {
              const snapshot = await options.fetchSnapshot(after);
              const keepPolling = await processIncoming(snapshot, attempt, after === 0);
              if (!keepPolling || stopped || generation !== attempt) return;

              if (pendingWake !== undefined) {
                pendingWake = undefined;
                connect();
                return;
              }

              waiting = true;
              const pollDelayMs = Math.max(10, readPollMs(snapshot) ?? defaultPollMs);
              const sleep = startCancellableSleep(ctx.clock, pollDelayMs);
              activeSleep = sleep;
              const completed = await sleep.promise;
              if (activeSleep === sleep) activeSleep = undefined;
              if (completed && !stopped && generation === attempt) {
                connect();
              }
            } catch (pollErr) {
              if (!stopped && generation === attempt) {
                scheduleReconnect(pollErr);
              }
            }
          })();
          return;
        }

        let isFirstWatchFrame = after === 0;
        let watchQueue: Promise<void> = Promise.resolve();
        const onWatchSnapshot = (snapshot: TSnapshot): Promise<void> => {
          watchQueue = watchQueue.then(async () => {
            if (stopped || generation !== attempt) return;
            const isBaselineFrame = isFirstWatchFrame;
            isFirstWatchFrame = false;
            try {
              await processIncoming(snapshot, attempt, isBaselineFrame);
            } catch (applyErr) {
              if (!stopped && generation === attempt) {
                finish(undefined, applyErr);
              }
            }
          });
          return watchQueue;
        };

        const onWatchEnd = (error?: unknown): void => {
          void watchQueue.then(() => {
            if (stopped || generation !== attempt) return;
            if (error !== undefined) {
              scheduleReconnect(error);
              return;
            }
            if (pendingWake !== undefined) {
              pendingWake = undefined;
              connect();
              return;
            }
            if (lastSnapshot !== undefined && !checkActive(lastSnapshot)) {
              finish(lastSnapshot);
              return;
            }
            scheduleReconnect(
              new ServiceClientError({
                kind: "transport_uncertain",
                word: "timeout",
                status: 0,
                service: "stream",
                message: "Stream disconnected before completion.",
                dispatched: true,
              }),
            );
          });
        };

        try {
          const close = options.watch(after, onWatchSnapshot, onWatchEnd);
          if (!stopped && generation === attempt) {
            detachWatch = close;
          } else {
            close();
          }
        } catch (watchErr) {
          if (!stopped && generation === attempt) {
            scheduleReconnect(watchErr);
          }
        }
      };

      if (ctx.city?.source) {
        const stopCity = ctx.city.source.subscribe(() => {
          if (stopped) return;
          const next = readCurrentScope();
          if (
            next.scope !== boundScope.scope ||
            (boundScope.cityDid !== "" && next.cityDid !== boundScope.cityDid) ||
            (boundScope.meDid !== "" && next.meDid !== boundScope.meDid)
          ) {
            finish(undefined, new ServiceScopeChangedError(boundScope.scope, next.scope, true));
          }
        });
        externalStops.push(stopCity);
      }

      if (options.serviceClient) {
        const svcClient = options.serviceClient;
        const stopSvc = svcClient.source.subscribe(() => {
          if (stopped) return;
          const st = svcClient.status();
          if (st.ready && (waiting || currentPhase === "paused")) {
            consecutiveErrors = 0;
            connect();
          } else if (!st.ready && !st.recovering) {
            finish(
              undefined,
              new ServiceClientError({
                kind: st.readiness === "auth_expired" ? "auth_expired" : st.readiness === "forbidden" ? "forbidden" : "not_found_service",
                word: st.readiness === "auth_expired" ? "auth" : st.readiness === "forbidden" ? "deny" : "none",
                status: st.readiness === "auth_expired" ? 401 : st.readiness === "forbidden" ? 403 : 404,
                service: "stream",
                message: "Stream service is no longer accessible.",
                dispatched: true,
              }),
            );
          }
        });
        externalStops.push(stopSvc);
      }

      wakeActiveRun = (reason: StreamWakeReason): void => {
        if (stopped) return;
        if (waiting || currentPhase === "paused" || reason === "reconnect") {
          if (reason === "reconnect") consecutiveErrors = 0;
          connect();
        } else if (pendingWake !== "queued") {
          pendingWake = reason;
        }
      };

      stopActiveRun = (): void => {
        finish(lastSnapshot);
      };

      void (async (): Promise<void> => {
        await hydratePersistedCursor(boundScope.scope);
        if (stopped) return;
        if (cursor > 0 && currentPhase === "snapshot") {
          currentPhase = "replay";
          publishStatus();
        }
        connect();
      })();
    });

    activeRun = runPromise;
    return runPromise;
  };

  if (ctx.effect) {
    ctx.effect(() => {
      return () => {
        stopActiveRun?.();
      };
    }, "stream-subscription");
  }

  return Object.freeze({
    source: statusCell,
    status(): StreamSubscriptionStatus {
      return statusCell.getSnapshot();
    },
    phase(): StreamSubscriptionPhase {
      return currentPhase;
    },
    getCursor(): number {
      return cursor;
    },
    start(): Promise<TSnapshot | undefined> {
      return startRun();
    },
    wake(reason: StreamWakeReason = "resume"): void {
      wakeActiveRun?.(reason);
    },
    stop(): void {
      stopActiveRun?.();
    },
  });
}
