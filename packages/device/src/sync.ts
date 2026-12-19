import { field, fields, type LiveFields, liveConfig, type UnwrappedLive } from "@pol/boot/config";
import {
  asHeader,
  base64urlEncode,
  Cid,
  compareRecent,
  type Diff,
  DiffRequestError,
  DRISL,
  decode,
  diffWithHost,
  encode,
  equalBytes,
  type Header,
  type LiveEvent,
  liveUrl,
  NegentropyStorage,
  type NegentropyView,
  ROLE_TYPE,
  recordCid,
  recordCidOfId,
  type Value,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import type { LinkState } from "./link.ts";
import { LinkError, parseRetryAfterMs, wordOfStatus } from "./link-error.ts";
import { readLiveStream } from "./live-stream.ts";
import type { MultiTabCoordEnv, OpfsChannelLike } from "./opfs-db.ts";
import type { Arrival, Entry, RecordQuery } from "./records.ts";
import type { RegistrationState } from "./registration.ts";
import {
  comparesFrontier,
  covers,
  idOf,
  isMap,
  isPrivateSet,
  mayHoldRecord,
  paramsOf,
  type RecordHint,
  type RefusedRecord,
  type Run,
  type Stream,
  type SyncConfig,
  type SyncSet,
  type SyncStatus,
  setOf,
  setsOverlap,
  sleep,
} from "./sync-set.ts";
import { VERSION } from "./version.ts";

export { covers, mayHoldRecord, type RefusedRecord, type SyncConfig, type SyncSet, type SyncStatus, setOf, setsOverlap };

export interface SyncInspectSnapshot {
  readonly city: string;
  readonly origin: string;
  readonly leader: boolean;
  readonly openStreams: number;
  readonly runCount: number;
  readonly runs?: readonly string[];
  readonly pendingWaiting: number;
}

export interface SyncBarrierOptions {
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SyncSettleResult {
  readonly settled: boolean;
  readonly offline: boolean;
}

export interface SyncFlushResult {
  readonly pending: number;
  readonly flushed: boolean;
  readonly offline: boolean;
}

type SyncBusMessage =
  | { readonly kind: "want"; readonly query: RecordQuery }
  | { readonly kind: "now"; readonly query?: RecordQuery }
  | { readonly kind: "kick" }
  | { readonly kind: "takeover" }
  | { readonly kind: "synced"; readonly id: string; readonly syncedAt: number; readonly from?: string };

interface DiffSumEntry {
  readonly run: Run;
  readonly localSum: Uint8Array;
  readonly resolve: (matched: boolean) => void;
  readonly reject: (err: unknown) => void;
}

interface DiffSumBatch {
  readonly authed: boolean;
  readonly me: string | undefined;
  preparing: number;
  windowClosed: boolean;
  flushed: boolean;
  readonly ready: DiffSumEntry[];
}

declare module "cordis" {
  interface Context {
    sync: SyncService;
  }
  interface Events {
    "sync/status"(): void;
    "sync/refused"(header: Header, word: string): void;
    "sync/held"(): string | undefined;
    "sync/go"(): void;
  }
}

const { boolean: b, integer: i, string: s, volatile: v } = field;
const MAX_PACK_BATCH = 500;

export class SyncService extends Service {
  static readonly about = {
    title: "Sync",
    summary: "Reconcile local records with the city host and queue writes while offline",
    version: VERSION,
  };

  static readonly inject = ["link", "store"];

  static readonly Config = fields<SyncConfig>({
    firstReadMs: v(i(0, 600_000, 8_000)),
    settleMs: v(i(0, 600_000, 1_500)),
    page: v(i(1, 10_000, 100)),
    maxPages: v(i(1, 1_000_000, 1_000)),
    fetchLimit: v(i(0, 100_000, 64)),
    deliverLimit: v(i(1, 10_000, 100)),
    deliverBytes: v(i(1, 1_073_741_824, 512 * 1024)),
    live: v(b(true)),
    liveJitterMs: v(i(0, 60_000, 250)),
    liveQuietMs: v(i(100, 3_600_000, 45_000)),
    liveCarry: v(b(true)),
    liveRetryMs: v(i(1, 600_000, 500)),
    liveRetryMaxMs: v(i(1, 3_600_000, 30_000)),
    liveSpreadMs: v(i(0, 600_000, 3_000)),
    hiddenGraceMs: v(i(0, 600_000, 60_000)),
    keepSorted: v(i(0, 100_000_000, 200_000)),
    city: s(""),
    bootKickMs: i(0, 60_000, 0),
  });

  private readonly config: UnwrappedLive<SyncConfig>;
  private readonly home: Context;
  private readonly s = {
    runs: new Map<string, Run>(),
    streams: new Map<string, Stream>(),
    unwatched: new Set<string>(),
    authUnwatched: new Set<string>(),
    authEpoch: 0,
    waiting: new Map<string, (word: string) => void>(),
    hints: new Map<string, RecordHint>(),
    following: false,
    carried: new Map<string, Carried>(),
    keeping: false,
    fetching: new Map<string, Promise<boolean | "none">>(),
    draining: false,
    drainWork: undefined as Promise<void> | undefined,
    mirrored: new Set<string>(),
    lot: 1,
    stopped: false,
    seq: 0,
    coordEnv: undefined as MultiTabCoordEnv | undefined,
    hiddenTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    pageHidden: false,
    liveFailures: 0,
    liveRetryTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    busyFailures: 0,
    busyTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    busyRuns: new Map<Run, number>(),
    busyOutbox: false,
    streamCursors: new Map<string, string>(),
    diffSumUnsupportedOrigin: undefined as string | undefined,
    diffSumBatches: {
      public: undefined as DiffSumBatch | undefined,
      authed: undefined as DiffSumBatch | undefined,
    },
    due: new Set<ReturnType<typeof setTimeout>>(),
    sorted: new Map<string, NegentropyView>(),
    sortedItems: 0,
    touched: new Map<string, number>(),
    syncLeader: false,
    syncSuspended: false,
    syncReelect: false,
    syncElectInFlight: undefined as Promise<void> | undefined,
    syncLockKey: undefined as string | undefined,
    syncBus: undefined as OpfsChannelLike | undefined,
    syncStandby: undefined as AbortController | undefined,
    releaseSyncLock: undefined as (() => void) | undefined,
    syncElectDone: undefined as Promise<void> | undefined,
    syncCoordStop: undefined as (() => void) | undefined,
    lastPending: undefined as number | undefined,
    lastRefused: undefined as number | undefined,
  };

  constructor(ctx: Context, rawConfig: LiveFields<SyncConfig>) {
    super(ctx, "sync");
    this.home = ctx;
    const config = liveConfig(rawConfig);
    this.config = config;
    this.s.lot = config.deliverLimit;
    ctx.on("link/state", (state, _was, origin) => {
      if (origin !== undefined && origin !== this.home.link.origin) return;
      if (state === "up") {
        for (const run of this.s.runs.values()) {
          if (run.declined) continue;
          const filter = this.streamOf(run.set);
          if (!config.live || !filter || this.s.unwatched.has(idOf(filter))) run.again = true;
        }
        if (this.s.busyTimer === undefined) this.resumeBusy();
        this.kick();
      } else if (state === "down") {
        this.release("pending");
      }
      this.emitStatus();
    });
    ctx.on("sync/go", () => {
      if (this.leads()) this.kick();
      else this.postSyncBus({ kind: "kick" });
      this.emitStatus();
    });
    const resumeOwnAuth = (did: string): void => {
      this.s.authEpoch = ++this.s.seq;
      let reopened = false;
      const ownStreamId = idOf({ by: did });
      this.s.streamCursors.delete(ownStreamId);
      if (this.s.unwatched.delete(ownStreamId)) {
        this.s.authUnwatched.delete(ownStreamId);
        reopened = true;
      }
      for (const id of [...this.s.authUnwatched]) {
        this.s.authUnwatched.delete(id);
        this.s.streamCursors.delete(id);
        if (this.s.unwatched.delete(id)) reopened = true;
      }
      for (const [id, stream] of [...this.s.streams]) {
        if (stream.ctrl.signal.aborted) continue;
        if (stream.filter.by === did) {
          this.s.streamCursors.delete(id);
          this.closeStream(id, stream);
          reopened = true;
        }
      }
      for (const run of this.s.runs.values()) {
        if (run.set.by === did || isPrivateSet(run.set)) {
          run.declined = false;
          run.again = true;
          reopened = true;
        }
      }
      if (reopened) {
        if (this.s.liveRetryTimer !== undefined) {
          clearTimeout(this.s.liveRetryTimer);
          this.s.due.delete(this.s.liveRetryTimer);
          this.s.liveRetryTimer = undefined;
        }
        this.s.liveFailures = 0;
        if (this.leads()) this.kick();
        else this.postSyncBus({ kind: "kick" });
      }
    };
    let lastRegistrationState: RegistrationState | undefined = ctx.get("registration")?.status().state;
    ctx.on("keys/loaded", (did) => {
      resumeOwnAuth(did);
    });
    ctx.on("registration/status", () => {
      const next = ctx.get("registration")?.status().state;
      const was = lastRegistrationState;
      lastRegistrationState = next;
      if (next === "registered" && was !== "registered") {
        const did = ctx.get("keys")?.did();
        if (did !== undefined) resumeOwnAuth(did);
      }
    });
    ctx.on("store/batch", (headers) => this.changed(headers));
    ctx.on("store/reset", () => {
      this.s.sorted.clear();
      this.s.sortedItems = 0;
      this.s.streamCursors.clear();
      this.reconcileOutboxState();
    });
    ctx.on("loader/volatile-update", () => {
      if (this.s.stopped) return;
      this.s.lot = Math.min(config.deliverLimit, this.s.lot);
      for (const [id, view] of this.s.sorted) {
        if (this.s.sortedItems <= config.keepSorted) break;
        this.s.sorted.delete(id);
        this.s.sortedItems -= view.size;
      }
      if (!config.live) {
        this.closeAllStreams();
      } else {
        this.watch();
      }
    });
    ctx.effect(() => {
      this.s.pageHidden = this.isPageHidden();
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      const doc = (
        globalThis as {
          document?: {
            visibilityState?: string;
            addEventListener?: typeof addEventListener;
            removeEventListener?: typeof removeEventListener;
          };
        }
      ).document;
      const onVisibility = (): void => {
        this.handleVisibilityChange();
      };
      const onPageHide = (event?: Event & { readonly persisted?: boolean }): void => {
        this.handlePageHide(event?.persisted === true);
      };
      const onPageShow = (event?: Event & { readonly persisted?: boolean }): void => {
        this.handlePageShow(event?.persisted === true);
      };
      const onFreeze = (): void => {
        this.handleFreeze();
      };
      const onResume = (): void => {
        this.handleResume();
      };
      target.addEventListener?.("visibilitychange", onVisibility);
      target.addEventListener?.("pagehide", onPageHide);
      target.addEventListener?.("pageshow", onPageShow);
      target.addEventListener?.("freeze", onFreeze);
      target.addEventListener?.("resume", onResume);
      if (doc && !Object.is(doc, target)) {
        doc.addEventListener?.("visibilitychange", onVisibility);
        doc.addEventListener?.("freeze", onFreeze);
        doc.addEventListener?.("resume", onResume);
      }
      let bootKick: ReturnType<typeof setTimeout> | undefined;
      let finishElect: (() => void) | undefined;
      this.s.syncElectDone = new Promise<void>((resolve) => {
        finishElect = resolve;
      });
      void ctx.store
        .ready()
        .then(async () => {
          if (this.s.stopped) {
            finishElect?.();
            return;
          }
          this.loadSetsFromStore();
          await this.startSyncCoordination(ctx.store.coordEnv());
          finishElect?.();
          if (this.s.stopped) return;
          const delay = config.bootKickMs ?? 0;
          if (delay > 0) {
            bootKick = setTimeout(() => {
              bootKick = undefined;
              this.kick();
            }, delay);
          } else {
            this.kick();
          }
        })
        .catch(() => {
          if (!this.s.stopped) this.s.syncLeader = true;
          finishElect?.();
        });
      return () => {
        this.s.stopped = true;
        finishElect?.();
        this.cancelHiddenTimer();
        this.clearBusyState();
        this.cancelDiffSumBatches();
        this.stopSyncCoordination();
        clearTimeout(bootKick);
        target.removeEventListener?.("visibilitychange", onVisibility);
        target.removeEventListener?.("pagehide", onPageHide);
        target.removeEventListener?.("pageshow", onPageShow);
        target.removeEventListener?.("freeze", onFreeze);
        target.removeEventListener?.("resume", onResume);
        if (doc && !Object.is(doc, target)) {
          doc.removeEventListener?.("visibilitychange", onVisibility);
          doc.removeEventListener?.("freeze", onFreeze);
          doc.removeEventListener?.("resume", onResume);
        }
        this.clearDueTimers();
        this.closeAllStreams();
        this.release("pending");
      };
    }, "sync");
    ctx.effect(() => ctx.get("places")?.attach(this.city(), "sync", this) ?? (() => undefined), "sync places");
  }

  /** Kernel only: the link through which this sync reaches its city's host. */
  get link(): Context["link"] {
    return this.home.link;
  }

  /** Kernel only: queues a best-effort replica of a kept unaddressed public record to this city host across retries. */
  mirror(id: string): void {
    if (this.s.stopped) return;
    if (this.s.mirrored.has(id)) this.s.mirrored.delete(id);
    this.s.mirrored.add(id);
    while (this.s.mirrored.size > 512) {
      const oldest = this.s.mirrored.values().next().value;
      if (oldest === undefined) break;
      this.s.mirrored.delete(oldest);
    }
    if (this.leads() && this.home.link.state !== "down") this.drain();
  }

  /** Kernel only: subscribes to `link/state` transitions inside this sync's isolated city context. */
  onLinkState(listener: (state: LinkState, was: LinkState, origin: string) => void): () => void {
    return this.home.on("link/state", listener);
  }

  /** Kernel only: performs one final read-only pull of existing sets before a newly closed city's background sync is retired. */
  async drainFinalReads(timeoutMs = 1_500): Promise<void> {
    const isOffline = (): boolean => this.s.stopped || this.home.link.state === "down";
    if (isOffline()) return;
    if (this.s.syncElectDone) {
      const waited = await this.raceBarrier(this.s.syncElectDone, timeoutMs);
      if (waited !== "done" || isOffline()) return;
    }
    const runs = [...this.s.runs.values()].filter((run) => !run.declined);
    if (runs.length === 0) return;
    await this.raceBarrier(Promise.all(runs.map((run) => this.run(run))), timeoutMs);
  }

  private city(): string {
    return this.config.city || this.home.get("places")?.shown || (this.home.get("city")?.now().did ?? "");
  }

  private carries(to: string | undefined, write: boolean): boolean {
    const places = this.home.get("places");
    if (places && places.shown !== "") return places.carrier(to, write) === this.city();
    if (this.config.city === "") return true;
    return to === undefined ? !write : to === this.config.city;
  }

  /** Kernel only: read-only diagnostic snapshot of this per-city sync instance. */
  inspect(): SyncInspectSnapshot {
    let openStreams = 0;
    for (const stream of this.s.streams.values()) {
      if (stream.open) openStreams += 1;
    }
    return {
      city: this.city(),
      origin: this.home.link.origin,
      leader: this.s.syncLeader,
      openStreams,
      runCount: this.s.runs.size,
      runs: [...this.s.runs.keys()],
      pendingWaiting: this.s.waiting.size,
    };
  }

  private leads(): boolean {
    return this.s.syncLeader && !this.s.syncSuspended;
  }

  private syncCityScope(): string {
    return this.city() || this.home.link.origin || "default";
  }

  private loadSetsFromStore(): void {
    for (const set of this.home.store.sets()) {
      const { id, syncedAt, from, by, to, type, since, until } = set;
      if (by === undefined && type === undefined) continue;
      if (!this.carries(to, false)) continue;
      const existing = this.s.runs.get(id);
      if (existing) {
        if (existing.syncedAt === undefined && from === undefined && syncedAt > 0) {
          existing.syncedAt = syncedAt;
          existing.from = undefined;
        }
        continue;
      }
      this.s.runs.set(id, {
        id,
        set: {
          ...(by === undefined ? {} : { by }),
          ...(to === undefined ? {} : { to }),
          ...(type === undefined ? {} : { type }),
          ...(since === undefined ? {} : { since }),
          ...(until === undefined ? {} : { until }),
        },
        syncedAt: from === undefined ? syncedAt : undefined,
        running: undefined,
        again: false,
        begunSeq: undefined,
        agreedSeq: undefined,
        declined: false,
        cut: false,
        from,
        gapOffset: 0,
        paged: [],
      });
    }
  }

  private isPageHidden(env = this.s.coordEnv): boolean {
    if (env?.page?.hidden === true) return true;
    return (globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === "hidden";
  }

  private cancelHiddenTimer(): void {
    if (this.s.hiddenTimer !== undefined) {
      clearTimeout(this.s.hiddenTimer);
      this.s.hiddenTimer = undefined;
    }
  }

  private handleVisibilityChange(): void {
    if (this.s.stopped) return;
    if (this.isPageHidden()) {
      if (this.s.pageHidden && (this.s.syncSuspended || !this.s.coordEnv?.locks)) return;
      if (this.config.hiddenGraceMs <= 0) {
        this.cancelHiddenTimer();
        if (this.s.coordEnv?.locks) this.suspendSyncLeadership();
        this.enterHidden();
        return;
      }
      if (this.s.hiddenTimer !== undefined) return;
      const timer = setTimeout(() => {
        if (this.s.hiddenTimer !== timer) return;
        this.s.hiddenTimer = undefined;
        if (this.s.stopped || !this.isPageHidden()) return;
        if (this.s.coordEnv?.locks) this.suspendSyncLeadership();
        this.enterHidden();
      }, this.config.hiddenGraceMs);
      this.s.hiddenTimer = timer;
      return;
    }
    this.resumeVisible();
  }

  private handlePageHide(persisted: boolean): void {
    if (this.s.stopped) return;
    this.cancelHiddenTimer();
    if (this.s.coordEnv?.locks) {
      if (persisted) this.suspendSyncLeadership();
      else this.stopSyncCoordination();
    }
    this.enterHidden();
  }

  private handlePageShow(persisted: boolean): void {
    if (this.s.stopped || this.isPageHidden()) return;
    if (persisted || this.s.pageHidden || this.s.syncSuspended) this.resumeVisible();
  }

  private handleFreeze(): void {
    if (this.s.stopped) return;
    this.cancelHiddenTimer();
    if (this.s.coordEnv?.locks) this.suspendSyncLeadership();
    this.enterHidden();
  }

  private handleResume(): void {
    if (this.s.stopped || this.isPageHidden()) return;
    this.resumeVisible();
  }

  private resumeVisible(): void {
    this.cancelHiddenTimer();
    const env = this.s.coordEnv;
    const lockKey = this.s.syncLockKey;
    if (env?.locks && lockKey) {
      if (this.s.syncSuspended) {
        this.s.syncSuspended = false;
        this.postSyncBus({ kind: "takeover" });
        void this.electSyncLock(env, lockKey);
      } else if (!this.leads()) {
        this.postSyncBus({ kind: "takeover" });
      }
    }
    if (this.s.pageHidden) this.enterVisible();
  }

  private async startSyncCoordination(env: MultiTabCoordEnv | undefined): Promise<void> {
    this.s.coordEnv = env;
    if (!env?.locks || this.s.stopped) {
      this.s.syncLeader = true;
      return;
    }
    const scope = `${env.dbName}:${this.syncCityScope()}`;
    const lockKey = `pol-sync-leader:${scope}`;
    this.s.syncLockKey = lockKey;
    const bus = env.createChannel(`pol-sync-bus:${scope}`);
    this.s.syncBus = bus;
    const onBus = (event: MessageEvent): void => {
      if (this.s.stopped) return;
      const msg = event.data as Partial<SyncBusMessage> | null;
      if (!msg || typeof msg.kind !== "string") return;
      if (msg.kind === "takeover") {
        if (this.isPageHidden(env)) {
          this.cancelHiddenTimer();
          this.suspendSyncLeadership();
          this.enterHidden();
        }
        return;
      }
      if (msg.kind === "synced" && typeof msg.id === "string" && typeof msg.syncedAt === "number") {
        if (this.leads()) return;
        const run = this.s.runs.get(msg.id);
        if (run) {
          run.from = typeof msg.from === "string" ? msg.from : undefined;
          run.syncedAt = run.from === undefined ? msg.syncedAt : undefined;
          this.emitStatus();
        }
        return;
      }
      if (!this.leads()) return;
      if (msg.kind === "want" && msg.query && typeof msg.query === "object") {
        void this.want(msg.query);
      } else if (msg.kind === "now") {
        void this.now(msg.query);
      } else if (msg.kind === "kick") {
        this.kick();
      }
    };
    bus?.addEventListener("message", onBus);

    const onPageHide = (event: { readonly persisted?: boolean }): void => {
      this.handlePageHide(event.persisted === true);
    };
    const onPageShow = (event: { readonly persisted?: boolean }): void => {
      this.handlePageShow(event.persisted === true);
    };
    const onFreeze = (): void => {
      this.handleFreeze();
    };
    const onResume = (): void => {
      this.handleResume();
    };
    const onVisibility = (): void => {
      this.handleVisibilityChange();
    };
    env.page?.addEventListener("pagehide", onPageHide);
    env.page?.addEventListener("pageshow", onPageShow);
    env.page?.addEventListener("freeze", onFreeze);
    env.page?.addEventListener("resume", onResume);
    env.page?.addEventListener("visibilitychange", onVisibility);
    this.s.syncCoordStop = () => {
      bus?.removeEventListener("message", onBus);
      bus?.close();
      env.page?.removeEventListener("pagehide", onPageHide);
      env.page?.removeEventListener("pageshow", onPageShow);
      env.page?.removeEventListener("freeze", onFreeze);
      env.page?.removeEventListener("resume", onResume);
      env.page?.removeEventListener("visibilitychange", onVisibility);
    };

    if (this.isPageHidden(env)) {
      this.cancelHiddenTimer();
      this.s.pageHidden = true;
      this.s.syncSuspended = true;
      this.s.syncLeader = false;
      return;
    }
    this.postSyncBus({ kind: "takeover" });
    await this.electSyncLock(env, lockKey);
  }

  private async electSyncLock(env: MultiTabCoordEnv, lockKey: string): Promise<void> {
    if (!env.locks || this.s.stopped || this.s.syncSuspended) return;
    if (this.s.releaseSyncLock !== undefined) {
      if (!this.s.syncLeader) {
        this.s.syncLeader = true;
        this.adoptLeader();
      }
      return;
    }
    if (this.s.syncElectInFlight) {
      this.s.syncReelect = true;
      return this.s.syncElectInFlight;
    }
    const attempt = (async () => {
      do {
        this.s.syncReelect = false;
        if (!env.locks || this.s.stopped || this.s.syncSuspended || this.s.releaseSyncLock !== undefined) return;
        this.s.syncStandby?.abort();
        this.s.syncStandby = undefined;
        const acquired = await new Promise<boolean>((resolve) => {
          void env.locks
            ?.request(lockKey, { ifAvailable: true }, (lock) => {
              if (!lock || this.s.stopped || this.s.syncSuspended) {
                resolve(false);
                return undefined;
              }
              return new Promise<void>((release) => {
                this.s.releaseSyncLock = release;
                this.s.syncLeader = true;
                resolve(true);
              });
            })
            .catch(() => resolve(false));
        });
        if (this.s.stopped || this.s.syncSuspended) return;
        if (acquired) {
          this.s.syncReelect = false;
          this.adoptLeader();
          return;
        }
      } while (this.s.syncReelect && !this.s.stopped && !this.s.syncSuspended);
      if (this.s.stopped || this.s.syncSuspended || this.s.releaseSyncLock !== undefined) return;
      this.s.syncLeader = false;
      this.yieldLeadership();
      this.queueSyncStandby(env, lockKey);
      if (this.carriedPendingCount() > 0) this.postSyncBus({ kind: "kick" });
    })().finally(() => {
      if (this.s.syncElectInFlight === attempt) this.s.syncElectInFlight = undefined;
    });
    this.s.syncElectInFlight = attempt;
    return attempt;
  }

  private queueSyncStandby(env: MultiTabCoordEnv, lockKey: string): void {
    if (!env.locks || this.s.stopped || this.s.syncSuspended) return;
    const standby = new AbortController();
    this.s.syncStandby = standby;
    void env.locks
      .request(lockKey, { signal: standby.signal }, (lock) => {
        if (!lock || this.s.stopped || this.s.syncSuspended || standby.signal.aborted) return undefined;
        return new Promise<void>((release) => {
          this.s.releaseSyncLock = release;
          this.s.syncStandby = undefined;
          this.s.syncLeader = true;
          this.adoptLeader();
        });
      })
      .catch(() => undefined);
  }

  private suspendSyncLeadership(): void {
    if (this.s.syncSuspended) return;
    this.s.syncSuspended = true;
    this.s.syncReelect = false;
    this.s.syncLeader = false;
    this.s.syncStandby?.abort();
    this.s.syncStandby = undefined;
    this.yieldLeadership();
    const release = this.s.releaseSyncLock;
    this.s.releaseSyncLock = undefined;
    release?.();
  }

  private stopSyncCoordination(): void {
    this.s.syncSuspended = true;
    this.s.syncReelect = false;
    this.s.syncLeader = false;
    this.s.syncStandby?.abort();
    this.s.syncStandby = undefined;
    const release = this.s.releaseSyncLock;
    this.s.releaseSyncLock = undefined;
    release?.();
    const stop = this.s.syncCoordStop;
    this.s.syncCoordStop = undefined;
    this.s.syncBus = undefined;
    stop?.();
  }

  private postSyncBus(msg: SyncBusMessage): void {
    if (this.s.stopped) return;
    try {
      this.s.syncBus?.postMessage(msg);
    } catch {}
  }

  private clearDueTimers(): void {
    for (const wait of this.s.due) clearTimeout(wait);
    this.s.due.clear();
    this.s.liveRetryTimer = undefined;
  }

  private clearBusyState(): void {
    if (this.s.busyTimer !== undefined) {
      clearTimeout(this.s.busyTimer);
      this.s.busyTimer = undefined;
    }
    this.s.busyRuns.clear();
    this.s.busyOutbox = false;
  }

  private scheduleBusyRetry(run?: Run, retryAfterMs?: number): void {
    if (run) this.s.busyRuns.set(run, ++this.s.seq);
    else this.s.busyOutbox = true;
    if (this.s.stopped || this.home.link.state === "down") return;
    if (this.home.link.state !== "up" && retryAfterMs === undefined) return;
    if (this.s.busyTimer !== undefined) return;
    this.s.busyFailures += 1;
    const base = Math.min(this.config.liveRetryMaxMs, this.config.liveRetryMs * 2 ** Math.min(this.s.busyFailures - 1, 20));
    const jittered = base * (0.5 + 0.5 * Math.random());
    const delay = retryAfterMs !== undefined ? Math.max(jittered, Math.min(retryAfterMs, 120_000)) : jittered;
    const timer = setTimeout(() => {
      if (this.s.busyTimer === timer) this.s.busyTimer = undefined;
      if (this.s.stopped || !this.leads() || this.s.pageHidden || this.home.link.state !== "up") return;
      this.resumeBusy();
      this.kick();
    }, delay);
    this.s.busyTimer = timer;
  }

  private resumeBusy(): void {
    const timer = this.s.busyTimer;
    if (timer !== undefined) {
      clearTimeout(timer);
      this.s.busyTimer = undefined;
    }
    for (const pendingRun of this.s.busyRuns.keys()) {
      if (!pendingRun.declined) pendingRun.again = true;
    }
    this.s.busyRuns.clear();
    this.s.busyOutbox = false;
  }

  private closeStream(id: string, stream: Stream): void {
    stream.timedOut = false;
    if (stream.idleTimer !== undefined) {
      clearTimeout(stream.idleTimer);
      this.s.due.delete(stream.idleTimer);
      stream.idleTimer = undefined;
    }
    stream.open = false;
    stream.ctrl.abort();
    this.s.streams.delete(id);
  }

  private closeAllStreams(): void {
    for (const [id, stream] of [...this.s.streams]) {
      this.closeStream(id, stream);
    }
  }

  private enterHidden(): void {
    if (this.s.stopped) return;
    this.s.pageHidden = true;
    const hadStreams = this.s.streams.size > 0;
    this.clearDueTimers();
    this.closeAllStreams();
    if (hadStreams) this.emitStatus();
  }

  private enterVisible(): void {
    if (!this.s.pageHidden || this.s.stopped) return;
    this.s.pageHidden = false;
    this.s.liveFailures = 0;
    if (this.s.liveRetryTimer !== undefined) {
      clearTimeout(this.s.liveRetryTimer);
      this.s.due.delete(this.s.liveRetryTimer);
      this.s.liveRetryTimer = undefined;
    }
    for (const run of this.s.runs.values()) {
      if (run.declined || (this.s.busyTimer !== undefined && this.s.busyRuns.has(run))) continue;
      const filter = this.streamOf(run.set);
      if (!this.config.live || !filter || this.s.unwatched.has(idOf(filter))) {
        run.again = true;
      }
    }
    if (this.s.busyTimer === undefined) this.resumeBusy();
    this.kick(true);
  }

  private yieldLeadership(): void {
    this.clearDueTimers();
    this.clearBusyState();
    this.closeAllStreams();
    this.emitStatus();
  }

  private adoptLeader(): void {
    this.s.sorted.clear();
    this.s.sortedItems = 0;
    this.loadSetsFromStore();
    this.emitStatus();
    const scheduleKick = (): void => {
      const timer = setTimeout(() => {
        this.s.due.delete(timer);
        if (this.s.stopped || !this.leads()) return;
        this.loadSetsFromStore();
        this.kick();
      }, 50);
      this.s.due.add(timer);
    };
    const refresh = this.home.store.refreshSets;
    if (typeof refresh === "function") {
      void refresh.call(this.home.store).then(scheduleKick).catch(scheduleKick);
      return;
    }
    scheduleKick();
  }

  /**
   * Makes sure the set a query reads from is known here. A set that was read
   * before is answered at once. A new one is read from the host now, until its
   * first page is here (the newest records) or for as long as `firstReadMs`;
   * the rest is read behind the answer. If the host cannot be reached, the
   * query goes on with what the device holds, and the set is read when the
   * host is back. A set whose first reading has kept a page already is
   * answered at once, and its reading goes on.
   */
  async want(q: RecordQuery): Promise<void> {
    const set = setOf(q);
    if (!set || this.s.stopped) return;
    if (this.s.syncElectDone) await this.s.syncElectDone;
    if (this.s.stopped) return;
    if (!this.leads()) {
      if (!this.s.runs.has(idOf(set))) this.add(set);
      this.postSyncBus({ kind: "want", query: q });
      return;
    }
    const known = [...this.s.runs.values()].find((run) => run.syncedAt !== undefined && covers(run.set, set));
    if (known) return;
    const covering = [...this.s.runs.values()].find(
      (r) => !r.declined && r.id !== idOf(set) && r.running !== undefined && covers(r.set, set),
    );
    if (covering) {
      if (covering.from !== undefined && set.type !== ROLE_TYPE && set.type !== "city/*") return;
      const limit = this.home.link.state === "up" ? this.config.firstReadMs : Math.min(this.config.firstReadMs, 1_500);
      const paged = new Promise<void>((resolve) => covering.paged.push(resolve));
      await Promise.race([covering.running, paged, sleep(limit)]);
      return;
    }
    const run = this.s.runs.get(idOf(set)) ?? this.add(set);
    if (run.declined) return;
    if (run.from !== undefined && set.type !== ROLE_TYPE && set.type !== "city/*") {
      void this.run(run);
      return;
    }
    const limit = this.home.link.state === "up" ? this.config.firstReadMs : Math.min(this.config.firstReadMs, 1_500);
    const paged = new Promise<void>((resolve) => run.paged.push(resolve));
    await Promise.race([this.run(run), paged, sleep(limit)]);
  }

  /** Kernel only: whether a set covering `q` has completed at least one full sync with this host. */
  hasSynced(q: RecordQuery): boolean {
    const set = setOf(q);
    if (!set) return false;
    return [...this.s.runs.values()].some((run) => run.syncedAt !== undefined && run.from === undefined && covers(run.set, set));
  }

  /**
   * Gives a record written here to the host. Answers "ok" when the host kept
   * it, the host's word when it refused, and "pending" when the host has not
   * answered yet: the record stays in the queue and is delivered later. With
   * `must`, a host that cannot be reached is "offline" instead, for a record
   * that only counts with the host's word.
   */
  async send(id: string, must: boolean): Promise<string> {
    if (this.s.stopped) return must ? "offline" : "pending";
    this.emitStatus();
    if (this.s.syncElectDone) await this.s.syncElectDone;
    if (this.s.stopped) return must ? "offline" : "pending";
    if (!this.leads() && !must) {
      this.postSyncBus({ kind: "kick" });
      return "pending";
    }
    if (this.home.link.state === "down") return must ? "offline" : "pending";
    const held = this.held();
    if (held !== undefined) return must ? held : "pending";
    if (!must && this.home.link.state !== "up") {
      this.drain();
      return "pending";
    }
    const word = new Promise<string>((resolve) => this.s.waiting.set(id, resolve));
    this.drain();
    if (must) {
      try {
        const said = await word;
        return said === "pending" ? "offline" : said;
      } finally {
        this.s.waiting.delete(id);
      }
    }
    let offLink: (() => void) | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const degraded = new Promise<string>((resolve) => {
        offLink = this.home.on("link/state", (state) => {
          if (state !== "up") resolve("pending");
        });
        if (this.home.link.state !== "up") resolve("pending");
      });
      const settled = new Promise<string>((resolve) => {
        settleTimer = setTimeout(() => resolve("pending"), this.config.settleMs);
      });
      return await Promise.race([word, degraded, settled]);
    } finally {
      offLink?.();
      if (settleTimer !== undefined) clearTimeout(settleTimer);
      this.s.waiting.delete(id);
    }
  }

  status(): SyncStatus {
    const runs = [...this.s.runs.values()];
    const store = this.home.store;
    const asked = runs.filter((run) => !run.declined);
    const unread = asked.filter((run) => run.syncedAt === undefined);
    return {
      first:
        this.home.link.state !== "down" && unread.some((run) => run.running !== undefined)
          ? { done: asked.length - unread.length, of: asked.length }
          : undefined,
      link: this.home.link.state,
      live: [...this.s.streams.values()].some((stream) => stream.open),
      syncing: runs.some((run) => run.running !== undefined),
      syncedAt:
        asked.length > 0 && asked.every((run) => run.syncedAt !== undefined)
          ? Math.min(...asked.map((run) => run.syncedAt as number))
          : undefined,
      pending: store.pending().filter((e) => this.carries(e.header.to, true)).length,
      held: this.held(),
      refused: store
        .refused()
        .filter(({ entry }) => this.carries(entry.header.to, true))
        .map(({ entry, word }) => ({
          cid: entry.id,
          type: entry.header.type,
          key: entry.header.key,
          at: Number(entry.header.at),
          word,
        })),
      cut: runs.filter((run) => run.cut).map((run) => run.set),
    };
  }

  async now(q?: RecordQuery): Promise<void> {
    const requestedSeq = ++this.s.seq;
    if (this.s.syncElectDone) await this.s.syncElectDone;
    if (this.s.stopped) return;
    if (!this.leads()) {
      this.postSyncBus({ kind: "now", ...(q === undefined ? {} : { query: q }) });
      return;
    }
    const set = q && setOf(q);
    const runs = [...this.s.runs.values()].filter((run) => !set || setsOverlap(run.set, set));
    this.drain();
    await Promise.all(
      runs.map(async (run) => {
        if (run.running && (run.begunSeq ?? 0) < requestedSeq) await run.running;
        if (!this.s.stopped) await this.run(run);
      }),
    );
  }

  private async raceBarrier(work: Promise<unknown>, timeoutMs: number, signal?: AbortSignal): Promise<"done" | "timeout" | "aborted"> {
    if (signal?.aborted) return "aborted";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const racers: Promise<"done" | "timeout" | "aborted">[] = [
      work.then(
        () => "done" as const,
        () => "done" as const,
      ),
    ];
    if (timeoutMs > 0) {
      racers.push(
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), timeoutMs);
        }),
      );
    }
    if (signal !== undefined) {
      racers.push(
        new Promise<"aborted">((resolve) => {
          onAbort = () => resolve("aborted");
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      );
    }
    try {
      return await Promise.race(racers);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (signal !== undefined && onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    }
  }

  async settleReads(
    options: SyncBarrierOptions & { readonly queries?: readonly RecordQuery[] | undefined } = {},
  ): Promise<SyncSettleResult> {
    const timeoutMs = options.timeoutMs ?? Math.min(this.config.firstReadMs, 4_000);
    const deadline = Date.now() + timeoutMs;
    if (this.s.stopped) return { settled: false, offline: true };
    if (options.signal?.aborted) return { settled: false, offline: false };
    if (this.s.syncElectDone) {
      const waited = await this.raceBarrier(this.s.syncElectDone, Math.max(0, deadline - Date.now()), options.signal);
      if (waited !== "done") return { settled: false, offline: this.s.stopped || this.home.link.state !== "up" };
    }
    if (this.s.stopped) return { settled: false, offline: true };
    if (!this.leads()) {
      this.postSyncBus({ kind: "now" });
      return { settled: false, offline: false };
    }
    if (this.home.link.state === "down") return { settled: false, offline: true };
    for (const q of options.queries ?? []) {
      const set = setOf(q);
      if (!set) continue;
      const id = idOf(set);
      if (!this.s.runs.has(id)) this.add(set);
    }
    const runs = [...this.s.runs.values()].filter((run) => !run.declined);
    const work = Promise.all(runs.map((run) => this.run(run)));
    const remaining = Math.max(1, deadline - Date.now());
    const outcome = await this.raceBarrier(work, remaining, options.signal);
    const offline = this.s.stopped || this.home.link.state !== "up";
    return {
      settled: outcome === "done" && !offline,
      offline,
    };
  }

  async flushOutbox(options: SyncBarrierOptions = {}): Promise<SyncFlushResult> {
    const timeoutMs = options.timeoutMs ?? 5_000;
    const deadline = Date.now() + timeoutMs;
    const pendingRecords = (): number =>
      this.home.store.pending().filter((e) => this.carries(e.header.to, true)).length + this.s.mirrored.size;
    if (this.s.syncElectDone) {
      const waited = await this.raceBarrier(this.s.syncElectDone, Math.max(0, deadline - Date.now()), options.signal);
      if (waited !== "done") {
        const pending = pendingRecords();
        return { pending, flushed: pending === 0, offline: this.s.stopped || this.home.link.state !== "up" };
      }
    }
    await this.home.store.ready();
    if (this.s.stopped) {
      const pending = pendingRecords();
      return { pending, flushed: pending === 0, offline: true };
    }
    if (!this.leads()) {
      this.postSyncBus({ kind: "kick" });
      const pending = pendingRecords();
      return { pending, flushed: pending === 0, offline: false };
    }
    if (this.home.link.state === "down" || this.held() !== undefined) {
      const pending = pendingRecords();
      return { pending, flushed: pending === 0, offline: this.home.link.state === "down" };
    }
    for (let pass = 0; pass < 2; pass++) {
      const recCount = pendingRecords();
      if (recCount === 0 && !this.s.draining) break;
      if (this.s.stopped || this.home.link.state !== "up" || this.held() !== undefined) break;
      if (recCount > 0 && !this.s.draining) this.drain();
      if (!this.s.drainWork) break;
      const remaining = Math.max(1, deadline - Date.now());
      const outcome = await this.raceBarrier(this.s.drainWork, remaining, options.signal);
      if (outcome !== "done") break;
      if (pendingRecords() === 0) break;
    }
    const pending = pendingRecords();
    const offline = this.s.stopped || this.home.link.state !== "up";
    return { pending, flushed: pending === 0, offline };
  }

  /** Puts a refused record back in the queue: the person tries again (after making room, say). */
  async retry(cid: string): Promise<void> {
    await this.home.store.queue(cid);
    this.emitStatus();
    if (!this.leads()) {
      this.postSyncBus({ kind: "kick" });
      return;
    }
    this.drain();
  }

  /** Lets a refused record go: it is forgotten on this device. */
  async forget(cid: string): Promise<void> {
    await this.home.store.discard(cid);
    this.emitStatus();
  }

  private add(set: SyncSet): Run {
    const run: Run = {
      id: idOf(set),
      set,
      syncedAt: undefined,
      running: undefined,
      again: false,
      begunSeq: undefined,
      agreedSeq: undefined,
      declined: false,
      cut: false,
      from: undefined,
      gapOffset: 0,
      paged: [],
    };
    this.s.runs.set(run.id, run);
    if (this.home.link.state !== "down") this.watch();
    return run;
  }

  private kick(resuming = false): void {
    if (this.s.stopped || this.home.link.state !== "up") return;
    if (!this.leads()) {
      if (this.s.streams.size > 0) this.yieldLeadership();
      return;
    }
    if (!this.s.busyOutbox || this.s.busyTimer === undefined) this.drain();
    this.watch(resuming);
    for (const run of this.s.runs.values()) {
      if (run.declined || (this.s.busyTimer !== undefined && this.s.busyRuns.has(run))) continue;
      if (run.syncedAt === undefined || run.again) {
        if (!run.running) run.again = false;
        this.rerun(run);
      }
    }
  }

  private run(run: Run): Promise<void> {
    if (run.running) return run.running;
    const begunSeq = ++this.s.seq;
    run.begunSeq = begunSeq;
    const work = this.agree(run, begunSeq)
      .catch((err: unknown) => this.report(run, err, begunSeq))
      .finally(() => {
        run.running = undefined;
        for (const done of run.paged.splice(0)) done();
        this.emitStatus();
        if (run.again && !run.declined && !this.s.stopped && !this.s.busyRuns.has(run) && this.home.link.state === "up") {
          run.again = false;
          void this.run(run);
        }
      });
    run.running = work;
    this.emitStatus();
    return work;
  }

  private async agree(run: Run, begunSeq: number): Promise<void> {
    await this.home.store.ready();
    if (run.syncedAt === undefined) {
      const resumed = run.from !== undefined;
      await this.read(run);
      if (resumed) run.again = true;
    } else await this.compare(run);
    run.from = undefined;
    run.syncedAt = Date.now();
    run.agreedSeq = begunSeq;
    const busySeq = this.s.busyRuns.get(run);
    if (busySeq !== undefined && busySeq < begunSeq) this.s.busyRuns.delete(run);
    if (this.s.busyRuns.size === 0 && !this.s.busyOutbox) this.s.busyFailures = 0;
    await this.keep(run);
  }

  private async keep(run: Run): Promise<void> {
    const syncedAt = run.syncedAt ?? Date.now();
    await this.home.store.markSynced({
      id: run.id,
      ...run.set,
      syncedAt,
      ...(run.from === undefined ? {} : { from: run.from }),
    });
    if (this.leads()) {
      this.postSyncBus({
        kind: "synced",
        id: run.id,
        syncedAt,
        ...(run.from === undefined ? {} : { from: run.from }),
      });
    }
  }

  private report(run: Run, err: unknown, begunSeq = run.begunSeq ?? 0): void {
    if (err instanceof LinkError && err.step === "wait") {
      this.scheduleBusyRetry(run, err.retryAfterMs);
      return;
    }
    if (err instanceof LinkError && (err.step === "no" || err.step === "you") && begunSeq >= this.s.authEpoch) {
      run.declined = true;
      run.again = false;
    }
    const detail = err instanceof LinkError ? err.detail : err instanceof Error ? err.message : String(err);
    this.home.logger("sync").warn("the set %s was not brought in line: %s", run.id, detail);
  }

  private async authInit(pathOrUrl: string, set: SyncSet, base: RequestInit = {}): Promise<RequestInit> {
    const keys = this.home.get("keys");
    const me = keys?.did();
    const isOwnSet = me !== undefined && (set.by === me || set.type === "me" || set.type?.startsWith("me/"));
    if (!isOwnSet || !keys) return base;
    const fullUrl =
      pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://") ? pathOrUrl : `${this.home.link.origin}${pathOrUrl}`;
    const token = await keys.authorize(fullUrl);
    if (!token) return base;
    const headers = new Headers(base.headers);
    headers.set("authorization", token);
    return { ...base, headers };
  }

  private decodeCborResponse(res: Response, bytes: Uint8Array, what: string): Value {
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("text/html")) {
      this.home.link.lost();
      throw new LinkError("timeout", res.status, `${what} returned unexpected HTML`);
    }
    try {
      return decode(bytes);
    } catch (err) {
      this.home.link.lost();
      throw new LinkError("timeout", res.status, `${what} returned invalid CBOR: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async read(run: Run): Promise<void> {
    const first = run.syncedAt === undefined;
    let from = first ? run.from : undefined;
    let more = false;
    let whole = true;
    for (let page = 0; page < this.config.maxPages; page++) {
      const params = paramsOf(run.set);
      params.set(comparesFrontier(run.set) ? "frontier" : "all", "");
      params.set("n", String(this.config.page));
      if (from !== undefined) params.set("from", from);
      const path = `/.well-known/zu-recs?${params}`;
      let res: Response;
      try {
        res = await this.home.link.request(path, await this.authInit(path, run.set), { always: true });
      } catch (err) {
        if (page === 0 && from !== undefined && err instanceof LinkError && err.step === "no") {
          run.from = undefined;
          return this.read(run);
        }
        throw err;
      }
      const answer = this.decodeCborResponse(res, new Uint8Array(await res.arrayBuffer()), "GET /.well-known/zu-recs");
      if (!isMap(answer) || !Array.isArray(answer.recs)) {
        this.home.link.lost();
        throw new LinkError("timeout", res.status, "the answer to a query is not a map with `recs`");
      }
      const blocks = isMap(answer.blocks) ? answer.blocks : {};
      whole = (await this.takeAll(answer.recs, blocks)).every((settled) => settled) && whole;
      more = typeof answer.next === "string";
      if (first && whole && more) {
        run.from = answer.next as string;
        await this.keep(run);
      }
      if (!more || (run.set.type !== ROLE_TYPE && run.set.type !== "city/*")) {
        for (const done of run.paged.splice(0)) done();
      }
      if (!more) break;
      from = answer.next as string;
    }
    this.cutShort(run, more);
    if (!whole) throw new LinkError("busy", 0, "some records could not be checked now");
  }

  private cancelDiffSumBatches(): void {
    for (const slot of ["public", "authed"] as const) {
      const batch = this.s.diffSumBatches[slot];
      if (!batch) continue;
      this.s.diffSumBatches[slot] = undefined;
      batch.windowClosed = true;
      batch.flushed = true;
      const err = new LinkError("offline", 0, "sync stopped");
      for (const entry of batch.ready.splice(0)) entry.reject(err);
    }
  }

  private beginDiffSum(run: Run): { readonly check: (localSum: Uint8Array) => Promise<boolean>; readonly cancel: () => void } | undefined {
    if (this.s.diffSumUnsupportedOrigin === this.home.link.origin) return undefined;
    const keys = this.home.get("keys");
    const me = keys?.did();
    if (isPrivateSet(run.set) && (me === undefined || !keys || run.set.by !== me)) return undefined;
    const authed = me !== undefined && Boolean(keys) && (run.set.by === me || isPrivateSet(run.set));
    const slot = authed ? "authed" : "public";
    let batch = this.s.diffSumBatches[slot];
    if (!batch || batch.windowClosed || (authed && batch.me !== me)) {
      if (batch && !batch.windowClosed) {
        batch.windowClosed = true;
        this.maybeFlushDiffSum(batch);
      }
      const created: DiffSumBatch = {
        authed,
        me: authed ? me : undefined,
        preparing: 0,
        windowClosed: false,
        flushed: false,
        ready: [],
      };
      queueMicrotask(() => {
        created.windowClosed = true;
        if (this.s.diffSumBatches[slot] === created) this.s.diffSumBatches[slot] = undefined;
        this.maybeFlushDiffSum(created);
      });
      this.s.diffSumBatches[slot] = created;
      batch = created;
    }
    const target = batch;
    target.preparing += 1;
    let settled = false;
    return {
      cancel: () => {
        if (settled) return;
        settled = true;
        target.preparing -= 1;
        this.maybeFlushDiffSum(target);
      },
      check: (localSum: Uint8Array) =>
        new Promise<boolean>((resolve, reject) => {
          if (settled) {
            resolve(false);
            return;
          }
          settled = true;
          if (this.s.stopped) {
            target.preparing -= 1;
            reject(new LinkError("offline", 0, "sync stopped"));
            return;
          }
          target.ready.push({ run, localSum, resolve, reject });
          target.preparing -= 1;
          this.maybeFlushDiffSum(target);
        }),
    };
  }

  private maybeFlushDiffSum(batch: DiffSumBatch): void {
    if (batch.flushed || !batch.windowClosed || batch.preparing > 0) return;
    batch.flushed = true;
    if (batch.ready.length === 0) return;
    void this.flushDiffSumBatch(batch);
  }

  private async flushDiffSumBatch(batch: DiffSumBatch): Promise<void> {
    const entries = batch.ready.splice(0);
    const origin = this.home.link.origin;
    for (let offset = 0; offset < entries.length; offset += 128) {
      const chunk = entries.slice(offset, offset + 128);
      if (this.s.diffSumUnsupportedOrigin === origin) {
        for (const entry of chunk) entry.resolve(false);
        continue;
      }
      const specs: ValueMap[] = chunk.map(({ run }) => ({
        ...(run.set.by !== undefined ? { by: run.set.by } : {}),
        ...(run.set.to !== undefined ? { to: run.set.to } : {}),
        ...(run.set.type !== undefined ? { type: run.set.type } : {}),
        ...(run.set.since !== undefined ? { since: run.set.since } : {}),
        ...(run.set.until !== undefined ? { until: run.set.until } : {}),
        ...(comparesFrontier(run.set) ? { mode: "frontier" } : {}),
      }));
      const path = `/.well-known/pol-diff-sum?q=${base64urlEncode(encode(specs))}`;
      try {
        const init: RequestInit =
          batch.authed && batch.me !== undefined
            ? await this.authInit(path, { by: batch.me }, { cache: "no-store" })
            : { cache: "no-store" };
        const res = await this.home.link.request(path, init, { retry: false });
        const answer = this.decodeCborResponse(res, new Uint8Array(await res.arrayBuffer()), "GET /.well-known/pol-diff-sum");
        if (
          !isMap(answer) ||
          !Array.isArray(answer.sums) ||
          answer.sums.length !== chunk.length ||
          !answer.sums.every((sum) => sum instanceof Uint8Array && sum.length === 16)
        ) {
          this.home.link.lost();
          throw new LinkError("timeout", res.status, "GET /.well-known/pol-diff-sum returned invalid sums");
        }
        const sums = answer.sums as Uint8Array[];
        for (const [i, entry] of chunk.entries()) {
          entry.resolve(equalBytes(sums[i] as Uint8Array, entry.localSum));
        }
      } catch (err) {
        if (err instanceof LinkError && (err.status === 404 || err.status === 405)) {
          this.s.diffSumUnsupportedOrigin = origin;
          for (const entry of chunk) entry.resolve(false);
          continue;
        }
        for (const entry of chunk) entry.reject(err);
      }
    }
  }

  private async compare(run: Run): Promise<void> {
    const store = this.home.store;
    const link = this.home.link;
    const pendingBefore = new Set(store.pending().map((e) => e.id));
    const ticket = this.beginDiffSum(run);
    let items: NegentropyView;
    try {
      items = await this.itemsOf(run, pendingBefore);
    } catch (err) {
      ticket?.cancel();
      throw err;
    }
    if (ticket) {
      const matched = await ticket.check(items.fingerprint(0, items.size));
      if (matched) {
        this.cutShort(run, false);
        run.gapOffset = 0;
        return;
      }
    }
    const frontier = comparesFrontier(run.set);
    let diff: Diff;
    let retryAfterMs: number | undefined;
    try {
      diff = await diffWithHost(`${link.origin}/.well-known/zu-diff${frontier ? "?mode=frontier" : ""}`, run.set, items, {
        fetch: async (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const res = await link.fetch(input, await this.authInit(url, run.set, init));
          if (res.status === 429 || res.status === 503) {
            retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
          }
          if (res.ok && (res.headers.get("content-type") ?? "").toLowerCase().includes("text/html")) {
            link.lost();
            throw new LinkError("timeout", res.status, "POST /.well-known/zu-diff returned unexpected HTML");
          }
          return res;
        },
      });
    } catch (err) {
      if (err instanceof LinkError) throw err;
      if (err instanceof DiffRequestError) {
        throw new LinkError(wordOfStatus(err.status, true), err.status, err.message, undefined, retryAfterMs);
      }
      link.lost();
      throw new LinkError("timeout", 200, err instanceof Error ? err.message : String(err));
    }
    const lacked: Entry[] = [];
    for (const id of diff.have) {
      const cidText = recordCidOfId(id).toString();
      if (pendingBefore.has(cidText)) continue;
      const e = await store.entryOf(cidText);
      if (e && e.delivery === undefined) lacked.push(e);
    }
    if (lacked.length > 0 && !frontier) await this.offer(lacked);
    const batch = Math.min(MAX_PACK_BATCH, this.config.fetchLimit > 0 ? this.config.fetchLimit : 100);
    const most = this.config.maxPages * this.config.page;
    let given = false;
    let whole = true;
    const need = diff.need.slice(0, most);
    for (let i = 0; i < need.length; i += batch) {
      const got = await this.fetchPack(
        need.slice(i, i + batch).map((id) => recordCidOfId(id)),
        run.set,
      );
      if (got.some((one) => one !== "none")) given = true;
      else if (!given) return this.read(run);
      whole = !got.includes(false) && whole;
    }
    this.cutShort(run, diff.need.length > most);
    if (!whole) throw new LinkError("busy", 0, "some records could not be checked now");
    if (lacked.length > 0 && frontier) await this.offerFrontier(run, lacked, batch);
    else run.gapOffset = 0;
  }

  private async offerFrontier(run: Run, lacked: readonly Entry[], batch: number): Promise<void> {
    const { set } = run;
    const store = this.home.store;
    const gaps = new Map<string, Cid>();
    const suspects = new Set(lacked.map((e) => e.id));
    const repair = { suspects, gaps, limit: batch, offset: run.gapOffset };
    const items = await store.frontierItems(set, repair);
    const tips = new Set(items.map((item) => recordCidOfId(item.id).toString()));
    const missing = new Map(lacked.filter((e) => tips.has(e.id)).map((e) => [e.id, e]));
    if (missing.size === 0) {
      run.gapOffset = 0;
      return;
    }
    const cids = [...missing.values()].map((e) => e.cid).concat([...gaps.values()]);
    for (let i = 0; i < cids.length; i += batch) {
      const slice = cids.slice(i, i + batch);
      const pack = await this.requestPack(slice, set);
      const recs =
        pack?.recs ?? (await Promise.all(slice.map((cid) => this.rasl(cid, true)))).flatMap((bytes) => (bytes ? [decode(bytes)] : []));
      const asked = new Set(slice.map((cid) => cid.toString()));
      const arrivals: Arrival[] = [];
      for (const rec of recs) {
        const header = asHeader(rec);
        if (typeof header === "string") throw new LinkError("busy", 200, "invalid header in frontier check");
        const id = recordCid(header).toString();
        if (!asked.delete(id)) throw new LinkError("busy", 200, "unexpected header in frontier check");
        if (!missing.delete(id) && mayHoldRecord(set, header)) arrivals.push({ header });
      }
      if (arrivals.length > 0) {
        const taken = await store.acceptAll(arrivals);
        if (taken.includes("later")) throw new LinkError("busy", 0, "some predecessors could not be checked now");
        if (taken.includes("kept")) repair.offset = 0;
      }
    }
    run.gapOffset = repair.offset;
    if (missing.size === 0) return;
    const current = new Set((await store.frontierItems(set)).map((item) => recordCidOfId(item.id).toString()));
    await this.offer([...missing.values()].filter((e) => current.has(e.id)));
  }

  private async offer(lacked: readonly Entry[]): Promise<void> {
    if (lacked.length === 0) return;
    const ordered = [...lacked].sort((a, b) => compareRecent(b, a));
    const carried: Entry[] = [];
    const mirrored: string[] = [];
    const me = this.home.get("keys")?.did();
    const places = this.home.get("places");
    const thisCity = this.city();
    const shownPlace = thisCity !== "" ? places?.get(thisCity) : undefined;
    const mayMirror =
      shownPlace === undefined ||
      (shownPlace.closed === undefined &&
        (shownPlace.standing === "coordinator" || shownPlace.standing === "curator" || shownPlace.standing === "resident"));
    for (const e of ordered) {
      if (this.carries(e.header.to, true)) {
        carried.push(e);
      } else if (
        mayMirror &&
        e.header.to === undefined &&
        !isPrivateSet({ type: e.header.type }) &&
        me !== undefined &&
        e.header.by === me
      ) {
        mirrored.push(e.id);
      }
    }
    if (carried.length > 0) {
      await this.home.store.queueAll(carried.map((e) => e.id));
    }
    for (const id of mirrored) this.s.mirrored.add(id);
    if (carried.length > 0 || mirrored.length > 0) this.drain();
  }

  private async itemsOf(run: Run, pending: ReadonlySet<string>): Promise<NegentropyView> {
    if (pending.size === 0) {
      const kept = this.s.sorted.get(run.id);
      if (kept) {
        this.s.sorted.delete(run.id);
        this.s.sorted.set(run.id, kept);
        return kept;
      }
    }
    const touched = this.s.touched.get(run.id) ?? 0;
    const read = comparesFrontier(run.set) ? await this.home.store.frontierItems(run.set) : await this.home.store.items(run.set);
    const items = NegentropyStorage.of(pending.size === 0 ? read : read.filter((item) => !pending.has(recordCidOfId(item.id).toString())));
    if (pending.size === 0 && items.size <= this.config.keepSorted && (this.s.touched.get(run.id) ?? 0) === touched) {
      this.s.sorted.set(run.id, items);
      this.s.sortedItems += items.size;
      for (const [id, view] of this.s.sorted) {
        if (this.s.sortedItems <= this.config.keepSorted) break;
        if (id === run.id) continue;
        this.s.sorted.delete(id);
        this.s.sortedItems -= view.size;
      }
    }
    return items;
  }

  private carriedPendingCount(): number {
    const store = this.home.get("store");
    return store ? store.pending().filter((e) => this.carries(e.header.to, true)).length : 0;
  }

  private carriedRefusedCount(): number {
    const store = this.home.get("store");
    return store ? store.refused().filter(({ entry }) => this.carries(entry.header.to, true)).length : 0;
  }

  private emitStatus(): void {
    if (this.s.stopped) return;
    this.s.lastPending = this.carriedPendingCount();
    this.s.lastRefused = this.carriedRefusedCount();
    this.home.emit("sync/status");
  }

  private reconcileOutboxState(): void {
    if (this.s.stopped) return;
    const pending = this.carriedPendingCount();
    const refused = this.carriedRefusedCount();
    if (!this.s.draining && (pending !== this.s.lastPending || refused !== this.s.lastRefused)) {
      this.emitStatus();
    }
    if (pending > 0 && this.leads() && this.home.link.state === "up" && !this.s.draining && this.s.busyTimer === undefined) {
      this.drain();
    }
  }

  private changed(headers: readonly Header[]): void {
    for (const run of this.s.runs.values()) {
      if (!headers.some((h) => mayHoldRecord(run.set, { by: h.by, type: h.type, at: h.at, ...(h.to === undefined ? {} : { to: h.to }) })))
        continue;
      this.s.touched.set(run.id, (this.s.touched.get(run.id) ?? 0) + 1);
      const kept = this.s.sorted.get(run.id);
      if (kept) {
        this.s.sorted.delete(run.id);
        this.s.sortedItems -= kept.size;
      }
    }
    this.reconcileOutboxState();
  }

  private cutShort(run: Run, cut: boolean): void {
    if (cut && !run.cut) {
      const most = this.config.maxPages * this.config.page;
      this.home.logger("sync").warn("the set %s holds more than %d records: this device holds part of it (maxPages)", run.id, most);
    }
    run.cut = cut;
  }

  private async requestPack(cids: readonly Cid[], set: SyncSet): Promise<{ recs: Value[]; blocks: ValueMap } | undefined> {
    const path = "/.well-known/zu-pack";
    let res: Response;
    try {
      res = await this.home.link.request(
        path,
        await this.authInit(path, set, {
          method: "POST",
          headers: { "content-type": "application/cbor" },
          body: encode({ cids: [...cids] }).slice(),
        }),
        { retry: false },
      );
    } catch (err) {
      if (err instanceof LinkError && (err.status === 404 || err.status === 405)) {
        return undefined;
      }
      throw err;
    }
    const answer = this.decodeCborResponse(res, new Uint8Array(await res.arrayBuffer()), "POST /.well-known/zu-pack");
    if (!isMap(answer) || !Array.isArray(answer.recs)) {
      this.home.link.lost();
      throw new LinkError("timeout", res.status, "the answer to a pack request is not a map with `recs`");
    }
    return { recs: answer.recs, blocks: isMap(answer.blocks) ? answer.blocks : {} };
  }

  private async fetchPack(cids: readonly Cid[], set: SyncSet): Promise<(boolean | "none")[]> {
    if (cids.length === 0) return [];
    const answer = await this.requestPack(cids, set);
    if (!answer) return this.fetchAll(cids);
    const indexById = new Map<string, number>();
    for (const [i, cid] of cids.entries()) indexById.set(cid.toString(), i);
    const out: (boolean | "none")[] = cids.map(() => "none");
    const matched: Value[] = [];
    const positions: number[] = [];
    for (const rec of answer.recs) {
      const header = asHeader(rec);
      if (typeof header === "string") continue;
      const key = recordCid(header).toString();
      const pos = indexById.get(key);
      if (pos === undefined) continue;
      indexById.delete(key);
      matched.push(rec);
      positions.push(pos);
    }
    if (matched.length === 0) return out;
    const settled = await this.takeAll(matched, answer.blocks);
    for (const [k, pos] of positions.entries()) out[pos] = settled[k] as boolean;
    return out;
  }

  private async rasl(cid: Cid, strict = false): Promise<Uint8Array | undefined> {
    let res: Response;
    try {
      res = await this.home.link.request(`/.well-known/rasl/${cid}`, { credentials: "omit" }, { retry: false });
    } catch (err) {
      if (err instanceof LinkError && err.word === "none") return undefined;
      throw err;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (cid.matches(bytes)) return bytes;
    if (strict) throw new LinkError("busy", res.status, "invalid block in frontier check");
    return undefined;
  }

  private async body(header: Header): Promise<ValueMap | undefined> {
    if (header.body === null) return undefined;
    const bytes = await this.rasl(header.body);
    if (!bytes) return undefined;
    try {
      const value = decode(bytes);
      return isMap(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private async fetch(cid: Cid): Promise<boolean | "none"> {
    const [one] = await this.fetchAll([cid]);
    return one as boolean | "none";
  }

  private fetchAll(cids: readonly Cid[]): Promise<(boolean | "none")[]> {
    const fresh = new Map<string, Cid>();
    for (const cid of cids) if (!this.s.fetching.has(cid.toString())) fresh.set(cid.toString(), cid);
    if (fresh.size > 0) {
      const work = this.fetchNow([...fresh.values()]);
      for (const [i, id] of [...fresh.keys()].entries()) {
        const one: Promise<boolean | "none"> = work
          .then((got) => got[i] as boolean | "none")
          .finally(() => {
            if (this.s.fetching.get(id) === one) this.s.fetching.delete(id);
          });
        this.s.fetching.set(id, one);
      }
    }
    return Promise.all(cids.map((cid) => this.s.fetching.get(cid.toString()) as Promise<boolean | "none">));
  }

  private async fetchNow(cids: readonly Cid[]): Promise<(boolean | "none")[]> {
    const got = await Promise.allSettled(cids.map((cid) => this.rasl(cid)));
    const out: (boolean | "none")[] = cids.map(() => true);
    const values: Value[] = [];
    const from: number[] = [];
    for (const [i, one] of got.entries()) {
      if (one.status === "rejected") continue;
      if (!one.value) {
        out[i] = "none";
        continue;
      }
      try {
        values.push(decode(one.value));
        from.push(i);
      } catch {}
    }
    const settled = await this.takeAll(values, {});
    for (const [k, i] of from.entries()) out[i] = settled[k] as boolean;
    for (const one of got) if (one.status === "rejected") throw one.reason;
    return out;
  }

  private async takeAll(values: readonly Value[], blocks: ValueMap): Promise<boolean[]> {
    const store = this.home.store;
    const settled = values.map(() => true);
    const arrivals: Arrival[] = [];
    const from: number[] = [];
    for (const [i, value] of values.entries()) {
      const header = asHeader(value);
      if (typeof header === "string") continue;
      const rawBlock = header.body === null ? undefined : blocks[header.body.toString()];
      const block = isMap(rawBlock) && header.body?.matches(encode(rawBlock)) ? rawBlock : undefined;
      arrivals.push(block ? { header, body: block } : { header });
      from.push(i);
    }
    const taken = await store.acceptAll(arrivals);
    for (const [k, i] of from.entries()) settled[i] = taken[k] !== "later";
    const waiting = new Set<string>();
    for (const { entry } of store.refused()) if (this.carries(entry.header.to, true)) waiting.add(entry.id);
    for (const entry of store.pending()) if (this.carries(entry.header.to, true)) waiting.add(entry.id);
    if (waiting.size > 0) {
      const confirmed: [string, string][] = [];
      const confirmedHeaders: Header[] = [];
      for (const [k, { header }] of arrivals.entries()) {
        if (taken[k] !== "held") continue;
        const id = recordCid(header).toString();
        if (!waiting.has(id)) continue;
        waiting.delete(id);
        confirmed.push([id, "ok"]);
        confirmedHeaders.push(header);
      }
      if (confirmed.length > 0) {
        await store.settleAll(confirmed);
        for (const [id] of confirmed) this.s.waiting.get(id)?.("ok");
        this.delivered(confirmedHeaders);
        this.emitStatus();
      }
    }
    const bare: Header[] = [];
    const named = new Set<string>();
    for (const [k, { header, body }] of arrivals.entries()) {
      if (header.body === null || body !== undefined || taken[k] === "later") continue;
      const id = recordCid(header).toString();
      if (!(await store.hasHeld(id)) || (await store.isRemoved(id)) || named.has(header.body.toString()) || (await store.hasBody(id)))
        continue;
      named.add(header.body.toString());
      bare.push(header);
    }
    const lot = Math.max(1, this.config.fetchLimit);
    for (let i = 0; i < bare.length; i += lot) {
      const headers = bare.slice(i, i + lot);
      const got = await Promise.allSettled(headers.map((header) => this.body(header)));
      const bodies: Arrival[] = [];
      for (const [k, one] of got.entries()) {
        if (one.status === "fulfilled" && one.value) bodies.push({ header: headers[k] as Header, body: one.value });
      }
      await store.keepBodies(bodies);
      for (const one of got) if (one.status === "rejected") throw one.reason;
    }
    return settled;
  }

  private watched(set: SyncSet): boolean {
    const filter = this.streamOf(set);
    if (!filter) return false;
    return this.s.streams.get(idOf(filter))?.open === true;
  }

  private streamOf(set: SyncSet): SyncSet | undefined {
    if (isPrivateSet(set)) {
      const by = set.by ?? this.home.get("keys")?.did();
      return by === undefined ? undefined : { by };
    }
    if (set.to !== undefined) return { to: set.to };
    if (set.by !== undefined) return { by: set.by };
    if (set.type === undefined) return undefined;
    const slash = set.type.indexOf("/");
    return { type: slash > 0 ? `${set.type.slice(0, slash)}/*` : set.type };
  }

  private scheduleLiveRetry(delayMs: number): void {
    if (this.s.stopped || this.s.pageHidden || this.s.liveRetryTimer !== undefined) return;
    const timer = setTimeout(() => {
      this.s.due.delete(timer);
      if (this.s.liveRetryTimer === timer) this.s.liveRetryTimer = undefined;
      this.kick();
    }, delayMs);
    this.s.liveRetryTimer = timer;
    this.s.due.add(timer);
  }

  private watch(resuming = false): void {
    if (!this.config.live || !this.leads() || this.s.pageHidden) return;
    if (this.s.liveRetryTimer !== undefined) return;
    for (const run of this.s.runs.values()) {
      if (run.declined) continue;
      const filter = this.streamOf(run.set);
      if (!filter) continue;
      const id = idOf(filter);
      if (!this.s.streams.has(id) && !this.s.unwatched.has(id)) this.listen(id, filter, resuming);
    }
  }

  private listen(id: string, filter: SyncSet, resuming = false): void {
    const link = this.home.link;
    const stream: Stream = { ctrl: new AbortController(), filter, open: false, timedOut: false, idleTimer: undefined };
    this.s.streams.set(id, stream);
    const clearIdle = (): void => {
      if (stream.idleTimer !== undefined) {
        clearTimeout(stream.idleTimer);
        this.s.due.delete(stream.idleTimer);
        stream.idleTimer = undefined;
      }
    };
    const armIdle = (): void => {
      clearIdle();
      if (this.s.stopped || stream.ctrl.signal.aborted) return;
      const timer = setTimeout(() => {
        this.s.due.delete(timer);
        if (stream.idleTimer === timer) stream.idleTimer = undefined;
        if (this.s.stopped || stream.ctrl.signal.aborted) return;
        stream.timedOut = true;
        stream.ctrl.abort();
      }, this.config.liveQuietMs);
      stream.idleTimer = timer;
      this.s.due.add(timer);
    };
    const authEpoch = this.s.authEpoch;
    let unwatched = false;
    const baseUrl = liveUrl(link.origin, filter);
    let sentCursor = this.s.streamCursors.get(id);
    const initialUrl = sentCursor === undefined ? baseUrl : `${baseUrl}&after=${encodeURIComponent(sentCursor)}`;
    let openedSeq = 0;
    let connected = false;
    const markStreamOpen = (): void => {
      if (stream.open || this.s.stopped || stream.ctrl.signal.aborted) return;
      stream.open = true;
      openedSeq = ++this.s.seq;
      this.emitStatus();
    };
    const opening: typeof fetch = async (input, init) => {
      const firstUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      let res = await link.fetch(input, await this.authInit(firstUrl, filter, init));
      if (res.status === 400 && sentCursor !== undefined) {
        this.s.streamCursors.delete(id);
        sentCursor = undefined;
        res = await link.fetch(baseUrl, await this.authInit(baseUrl, filter, init));
      }
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        unwatched = true;
        if (res.status === 400 || (this.s.authEpoch === authEpoch && !stream.ctrl.signal.aborted)) {
          this.s.unwatched.add(id);
          if (res.status === 401 || res.status === 403) this.s.authUnwatched.add(id);
        }
      }
      if (!res.ok || !res.body) return res;
      if ((res.headers.get("content-type") ?? "").toLowerCase().includes("text/html")) {
        link.lost();
        throw new LinkError("timeout", res.status, "GET /.well-known/zu-live returned unexpected HTML");
      }
      connected = true;
      armIdle();
      let chunks = 0;
      const heard = new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          chunks += 1;
          if (chunks >= 2) this.s.liveFailures = 0;
          armIdle();
          controller.enqueue(chunk);
        },
      });
      return new Response(res.body.pipeThrough(heard), { status: res.status, headers: res.headers });
    };
    void (async () => {
      let handshook = false;
      try {
        const frames = readLiveStream(initialUrl, stream.ctrl.signal, opening, {
          carry: this.config.liveCarry,
          get sentCursor() {
            return sentCursor;
          },
        });
        for await (const frame of frames) {
          if (frame.kind === "pol-live") {
            handshook = true;
            this.s.streamCursors.set(id, frame.cursor);
            if (frame.status === "caught_up") {
              const refused = this.home.store
                .refused()
                .filter(({ entry }) => this.carries(entry.header.to, true))
                .map(({ entry: { header: h } }) => ({
                  by: h.by,
                  type: h.type,
                  at: h.at,
                  ...(h.to === undefined ? {} : { to: h.to }),
                }));
              markStreamOpen();
              for (const run of this.s.runs.values()) {
                if (run.declined || !covers(filter, run.set)) continue;
                const hasRefused = refused.some((rec) => mayHoldRecord(run.set, rec));
                if (run.syncedAt !== undefined && !run.again && !this.s.busyRuns.has(run) && !hasRefused) {
                  run.agreedSeq = openedSeq;
                } else {
                  this.due(run, openedSeq, false);
                }
              }
            } else {
              const spread = this.s.diffSumUnsupportedOrigin === link.origin;
              markStreamOpen();
              for (const run of this.s.runs.values()) {
                if (!run.declined && covers(filter, run.set)) this.due(run, openedSeq, spread);
              }
            }
          } else if (frame.kind === "plain-open") {
            handshook = true;
            this.s.streamCursors.delete(id);
            markStreamOpen();
            for (const run of this.s.runs.values()) {
              if (!run.declined && covers(filter, run.set)) this.due(run, openedSeq, !resuming);
            }
          } else {
            if (frame.cursor !== undefined) this.s.streamCursors.set(id, frame.cursor);
            this.heard(frame.event);
          }
        }
      } catch {}
      clearIdle();
      const was = stream.open || connected;
      stream.open = false;
      if (this.s.streams.get(id) === stream) this.s.streams.delete(id);
      if (connected && !handshook && !this.s.stopped && !this.s.pageHidden && !(stream.ctrl.signal.aborted && !stream.timedOut)) {
        const fallbackSeq = ++this.s.seq;
        for (const run of this.s.runs.values()) {
          if (!run.declined && covers(filter, run.set)) this.due(run, fallbackSeq, !resuming);
        }
      }
      if (resuming && !was && !this.s.stopped && !this.s.pageHidden && !(stream.ctrl.signal.aborted && !stream.timedOut)) {
        for (const run of this.s.runs.values()) {
          if (!run.declined && covers(filter, run.set)) this.rerun(run);
        }
      }
      if (unwatched || this.s.stopped || this.s.pageHidden || (stream.ctrl.signal.aborted && !stream.timedOut)) {
        if (unwatched) this.emitStatus();
        return;
      }
      this.s.liveFailures += 1;
      const ceiling = Math.min(this.config.liveRetryMaxMs, this.config.liveRetryMs * 2 ** Math.min(this.s.liveFailures, 20));
      this.scheduleLiveRetry(Math.random() * ceiling);
      if (was) link.lost();
      this.emitStatus();
    })();
  }

  private isRefusedLocal(id: string): boolean {
    return this.home.store.refused().some(({ entry }) => entry.id === id && this.carries(entry.header.to, true));
  }

  private heard(event: LiveEvent): void {
    if (this.home.store.has(event.cid) && !this.isRefusedLocal(event.cid)) return;
    const record: RecordHint = { by: event.by, type: event.type, ...(event.to === undefined ? {} : { to: event.to }) };
    if (this.covering([record]).length === 0) return;
    const carried = unpack(event);
    if (carried) {
      const exactHint: RecordHint = { ...record, at: carried.header.at };
      if (this.covering([exactHint]).length === 0) return;
      this.s.carried.set(event.cid, { ...carried, hint: exactHint });
      this.keepCarried();
      return;
    }
    this.s.hints.set(event.cid, record);
    this.follow();
  }

  private keepCarried(): void {
    if (this.s.keeping || this.s.stopped) return;
    this.s.keeping = true;
    void this.keepAllCarried()
      .catch((err: unknown) => this.home.logger("sync").warn(err))
      .finally(() => {
        this.s.keeping = false;
        if (this.s.carried.size > 0) this.keepCarried();
      });
  }

  private async keepAllCarried(): Promise<void> {
    while (this.s.carried.size > 0 && !this.s.stopped) {
      await sleep(0);
      const round = [...this.s.carried];
      this.s.carried.clear();
      const blocks: ValueMap = {};
      for (const [, c] of round) if (c.body !== undefined && c.header.body !== null) blocks[c.header.body.toString()] = c.body;
      let settled: boolean[];
      try {
        settled = await this.takeAll(
          round.map(([, c]) => c.header),
          blocks,
        );
      } catch (err) {
        if (!(err instanceof LinkError)) throw err;
        settled = round.map(() => false);
      }
      for (const [k, [cid, c]] of round.entries()) if (!settled[k]) this.s.hints.set(cid, c.hint);
      if (this.s.hints.size > 0) this.follow();
    }
  }

  private covering(records: readonly RecordHint[]): Run[] {
    const begun = (run: Run): boolean => run.syncedAt !== undefined || run.from !== undefined || run.running !== undefined;
    return [...this.s.runs.values()].filter((run) => begun(run) && records.some((record) => mayHoldRecord(run.set, record)));
  }

  private follow(): void {
    if (this.s.following || this.s.stopped) return;
    this.s.following = true;
    void this.followAll()
      .catch((err: unknown) => this.home.logger("sync").warn(err))
      .finally(() => {
        this.s.following = false;
        if (this.s.hints.size > 0) this.follow();
      });
  }

  private async followAll(): Promise<void> {
    let taken = 0;
    while (this.s.hints.size > 0 && !this.s.stopped) {
      await sleep(Math.random() * this.config.liveJitterMs);
      if (this.s.stopped) return;
      const store = this.home.store;
      const pendingHints = [...this.s.hints];
      this.s.hints.clear();
      const round: [string, RecordHint][] = [];
      for (const [cid, hint] of pendingHints) {
        if (!(await store.hasHeld(cid)) || this.isRefusedLocal(cid)) round.push([cid, hint]);
      }
      if (round.length === 0) continue;
      if (taken + round.length > this.config.fetchLimit) {
        taken = 0;
        await this.compareNow(round.map(([, record]) => record));
        continue;
      }
      taken += round.length;
      const missed: RecordHint[] = [];
      const left: RecordHint[] = [];
      const dropped: RecordHint[] = [];
      for (const [cid, record] of round) {
        const fetched = await this.fetchHinted(cid);
        if (fetched === "missed") missed.push(record);
        else if (fetched === "busy") left.push(record);
        else if (fetched === "left") dropped.push(record);
      }
      if (missed.length > 0) await this.compareNow(missed);
      for (const run of this.covering(dropped)) {
        if (!run.declined) run.again = true;
      }
      for (const run of this.covering(left)) {
        if (!run.declined) this.scheduleBusyRetry(run);
      }
    }
  }

  private async fetchHinted(id: string): Promise<"kept" | "missed" | "busy" | "left"> {
    let cid: Cid;
    try {
      cid = Cid.parse(id);
    } catch {
      return "missed";
    }
    try {
      return (await this.fetch(cid)) === true ? "kept" : "missed";
    } catch (err) {
      if (err instanceof LinkError && err.step === "wait") return "busy";
      const detail = err instanceof LinkError ? err.detail : err instanceof Error ? err.message : String(err);
      this.home.logger("sync").warn("the record %s that the stream told of was not fetched: %s", id, detail);
      return "left";
    }
  }

  private async compareNow(records: readonly RecordHint[]): Promise<void> {
    await Promise.all(
      this.covering(records).map(async (run) => {
        if (run.running) await run.running;
        await this.run(run);
      }),
    );
  }

  private rerun(run: Run): void {
    if (run.running) run.again = true;
    else void this.run(run);
  }

  private due(run: Run, openedSeq: number, spread = true): void {
    const go = (): void => {
      if (this.s.stopped) return;
      if (this.s.busyTimer !== undefined && this.s.busyRuns.has(run)) return;
      if (run.agreedSeq !== undefined && run.agreedSeq >= openedSeq) return;
      if (run.running !== undefined && run.begunSeq !== undefined && run.begunSeq >= openedSeq) return;
      this.rerun(run);
    };
    const wait = spread ? Math.random() * this.config.liveSpreadMs : 0;
    if (wait <= 0) {
      go();
      return;
    }
    const timer = setTimeout(() => {
      this.s.due.delete(timer);
      go();
    }, wait);
    this.s.due.add(timer);
  }

  private held(): string | undefined {
    return this.home.bail("sync/held");
  }

  private drain(): void {
    if (this.s.draining || this.s.stopped || this.held() !== undefined) return;
    this.s.draining = true;
    const work = this.deliverAll()
      .catch((err: unknown) => this.home.logger("sync").warn(err))
      .finally(() => {
        this.s.draining = false;
        if (this.s.drainWork === work) this.s.drainWork = undefined;
        this.emitStatus();
      });
    this.s.drainWork = work;
  }

  private async deliverAll(): Promise<void> {
    const store = this.home.store;
    await store.ready();
    for (;;) {
      const queue = store.pending().filter((e) => this.carries(e.header.to, true));
      if (queue.length === 0 || this.s.stopped || this.held() !== undefined) {
        if (!this.s.stopped && this.held() === undefined && this.s.mirrored.size > 0) {
          const mirrorEntries: Entry[] = [];
          for (const id of [...this.s.mirrored]) {
            const e = await store.entryOf(id);
            if (!e) this.s.mirrored.delete(id);
            else mirrorEntries.push(e);
          }
          while (mirrorEntries.length > 0 && !this.s.stopped && this.held() === undefined) {
            const { batch, blocks } = await this.batchOf(mirrorEntries);
            if (batch.length === 0) break;
            const said = await this.deliver(batch, blocks);
            if (said instanceof LinkError) {
              if (said.step === "wait") this.scheduleBusyRetry(undefined, said.retryAfterMs);
              else for (const e of batch) this.s.mirrored.delete(e.id);
              return;
            }
            let sawPending = false;
            for (const [i, e] of batch.entries()) {
              if (said[i] === "pending") sawPending = true;
              else this.s.mirrored.delete(e.id);
            }
            mirrorEntries.splice(0, batch.length);
            if (sawPending) {
              this.scheduleBusyRetry();
              return;
            }
          }
        }
        this.s.busyOutbox = false;
        if (queue.length === 0 && this.s.mirrored.size === 0 && this.s.busyRuns.size === 0) this.s.busyFailures = 0;
        return;
      }
      const { batch, blocks } = await this.batchOf(queue);
      const said = await this.deliver(batch, blocks);
      let words: readonly (string | undefined)[];
      let busyAfterMs: number | undefined;
      if (said instanceof LinkError) {
        if (said.step === "wait") busyAfterMs = said.retryAfterMs;
        if (batch.length > 1 && (said.step !== "wait" || said.word === "timeout")) this.s.lot = Math.ceil(batch.length / 2);
        if (said.step !== "wait" && batch.length > 1) continue;
        words = [said.step === "wait" ? "pending" : said.word];
      } else {
        words = said;
        this.s.lot = Math.min(this.config.deliverLimit, this.s.lot * 2);
      }
      const stop = words.findIndex((word, i) => word === "pending" || (word === undefined && i > 0));
      if (stop > 0 && words[stop] === undefined) this.s.lot = stop;
      const settled = (stop < 0 ? batch : batch.slice(0, stop)).map((e, i) => ({ e, word: words[i] ?? "bad" }));
      await store.settleAll(settled.map(({ e, word }) => [e.id, word]));
      const kept: Header[] = [];
      for (const { e, word } of settled) {
        const waiting = this.s.waiting.get(e.id);
        waiting?.(word);
        if (word === "ok") kept.push(e.header);
        else if (!waiting) this.home.emit("sync/refused", e.header, word);
      }
      this.delivered(kept);
      if (settled.length > 0) this.emitStatus();
      if (stop >= 0 && words[stop] === "pending") {
        this.release("pending");
        this.scheduleBusyRetry(undefined, busyAfterMs);
        return;
      }
    }
  }

  private async batchOf(queue: readonly Entry[]): Promise<{ batch: Entry[]; blocks: ValueMap }> {
    const batch: Entry[] = [];
    const blocks: ValueMap = {};
    let bytes = 0;
    for (const e of queue) {
      if (batch.length >= this.s.lot) break;
      const body = await this.home.store.bodyOf(e);
      const id = e.header.body?.toString();
      const carried = body !== undefined && id !== undefined && !Object.hasOwn(blocks, id);
      const size = encode(e.header).length + (carried ? encode(body).length : 0);
      if (batch.length > 0 && bytes + size > this.config.deliverBytes) break;
      batch.push(e);
      if (carried) blocks[id] = body;
      bytes += size;
    }
    return { batch, blocks };
  }

  private async deliver(batch: readonly Entry[], blocks: ValueMap): Promise<(string | undefined)[] | LinkError> {
    let answer: Value;
    let status = 200;
    try {
      const res = await this.home.link.request(
        "/.well-known/zu-recs",
        {
          method: "POST",
          headers: { "content-type": "application/cbor" },
          body: encode({ recs: batch.map((e) => e.header), blocks }).slice(),
        },
        { retry: false, always: true },
      );
      status = res.status;
      answer = this.decodeCborResponse(res, new Uint8Array(await res.arrayBuffer()), "POST /.well-known/zu-recs");
    } catch (err) {
      if (!(err instanceof LinkError)) throw err;
      return err;
    }
    if (!isMap(answer) || !isMap(answer.stat)) {
      this.home.link.lost();
      return new LinkError("timeout", status, "POST /.well-known/zu-recs answer lacked `stat` map");
    }
    const stat = answer.stat;
    return batch.map((e) => {
      const word = stat[e.id];
      if (typeof word !== "string") return undefined;
      if (word === "want") return "ok";
      return word === "busy" ? "pending" : word;
    });
  }

  private delivered(headers: readonly Header[]): void {
    if (headers.length === 0) return;
    this.changed(headers);
    const records: RecordHint[] = headers.map((h) => ({
      by: h.by,
      type: h.type,
      at: h.at,
      ...(h.to === undefined ? {} : { to: h.to }),
    }));
    for (const run of this.s.runs.values()) {
      if (run.syncedAt !== undefined && !this.watched(run.set) && records.some((record) => mayHoldRecord(run.set, record))) this.rerun(run);
    }
  }

  private release(word: string): void {
    for (const answer of this.s.waiting.values()) answer(word);
  }
}

interface Carried {
  readonly header: Header;
  readonly body: ValueMap | undefined;
  readonly hint: RecordHint;
}

function unpack(event: LiveEvent): Omit<Carried, "hint"> | undefined {
  if (event.rec === undefined) return undefined;
  try {
    const cid = Cid.parse(event.cid);
    if (cid.codec !== DRISL || !cid.matches(event.rec)) return undefined;
    const header = asHeader(decode(event.rec));
    if (typeof header === "string") return undefined;
    let body: ValueMap | undefined;
    if (event.block && header.body?.matches(event.block)) {
      const value = decode(event.block);
      if (isMap(value)) body = value;
    }
    return { header, body };
  } catch {
    return undefined;
  }
}
