import { field, fields, type LiveFields, liveConfig, type UnwrappedLive, type Volatile } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppProjections } from "@pol/contract/app";
import { type PodKernelBridge, scopePodQuery, scopePodUnitId } from "@pol/contract/pod";
import {
  decodePathsSnapshot,
  encodePathsSnapshot,
  foldDraft,
  type PathEntry,
  type Paths,
  type ProjectionSource,
  type ProjectionState,
  type RecordPath,
  recordMatches,
  type Unit,
} from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { batch, type Cell, cell } from "@pol/contract/source";
import { asHeader, Cid, decode, encode, type Header, sha256, toHex, utf8, type Value } from "@pol/zu";
import { type Context, Service } from "cordis";
import { deviceClockNow } from "./now.ts";
import type { DeltaSinceResult, UnitSnapshotRow } from "./record-db.ts";
import { MAX_UNIT_SNAPSHOT_BYTES } from "./sqlite-views.ts";
import { stretch } from "./turns.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    projections: ProjectionService;
  }
}

export class ProjectionError extends Error {
  override name = "ProjectionError";
}

export interface ProjectionUnitInspect {
  readonly id: string;
  readonly key: string;
  readonly version: number;
  readonly started: boolean;
  readonly ready: boolean;
  readonly syncing: boolean;
  readonly evicted: boolean;
  readonly skippedOversize: boolean;
  readonly subscribers: number;
  readonly watermarkSeq: number;
  readonly paths: number;
  readonly hasError: boolean;
}

export interface ProjectionServiceInspect {
  readonly settleMs: number;
  readonly snapshotDebounceMs: number;
  readonly evictAfterMs: number;
  readonly activeUnits: number;
  readonly evictedUnits: number;
  readonly dirtySnapshots: number;
  readonly oversizeSnapshots: number;
  readonly units: readonly ProjectionUnitInspect[];
}

interface UnitEntry {
  readonly id: string;
  readonly unit: Unit<unknown, unknown>;
  readonly reads: readonly RecordQuery[];
  readonly allowHeader: (header: Header) => boolean;
  readonly fingerprint: string;
  readonly readsHash: string;
  readonly initialView: unknown;
  readonly value: Cell<unknown>;
  readonly status: Cell<ProjectionState>;
  state: unknown;
  folded: Map<string, Map<string, string>> | undefined;
  changed: Map<string, Header> | "all";
  lastDigest: string | undefined;
  retainedDigestHash: string | undefined;
  retainedWatermark: { readonly epoch: string; readonly seq: number } | undefined;
  watermarkSeq: number;
  snapshotDirty: boolean;
  skippedOversize: boolean;
  subscribers: number;
  evicted: boolean;
  cancelEvict: (() => void) | undefined;
  syncing: boolean;
  pendingWant: boolean;
  finishWant: (() => void) | undefined;
  initialSync: Promise<void>;
  running: Promise<void>;
  cancelTimer: (() => void) | undefined;
  queued: boolean;
  foldedAt: number;
  started: boolean;
  disposed: boolean;
}

export interface ProjectionsConfig {
  readonly settleMs: Volatile<number>;
  readonly snapshotDebounceMs?: Volatile<number>;
  readonly evictAfterMs?: Volatile<number>;
}

const SNAP_ENVELOPE_PATHS = 1;

function fingerprintUnit(unit: Unit<unknown, unknown>): string {
  const source = [
    unit.init.toString(),
    unit.apply.toString(),
    typeof unit.retract === "function" ? unit.retract.toString() : "",
    unit.view.toString(),
  ].join("\u0000");
  return toHex(sha256(utf8(source))).slice(0, 32);
}

function hashText(text: string): string {
  return toHex(sha256(utf8(text))).slice(0, 32);
}

function matchesSnapshot(entry: UnitEntry, snap: UnitSnapshotRow): boolean {
  return (
    snap.dbEpoch !== "" &&
    snap.fingerprint === entry.fingerprint &&
    snap.version === entry.unit.version &&
    snap.readsHash === entry.readsHash
  );
}

function isPathsState(state: unknown): state is Paths<unknown> {
  if (!(state instanceof Map)) return false;
  for (const val of state.values()) {
    if (val === null || typeof val !== "object") return false;
    const entry = val as Partial<PathEntry<unknown>>;
    return (
      typeof entry.cid === "string" &&
      entry.rawCid instanceof Cid &&
      typeof entry.by === "string" &&
      typeof entry.type === "string" &&
      typeof entry.key === "string"
    );
  }
  return true;
}

function foldedFromPaths(paths: Paths<unknown>): Map<string, Map<string, string>> {
  const folded = new Map<string, Map<string, string>>();
  for (const [path, entry] of paths) {
    const stood = `${entry.pending ? "p" : "s"}${entry.value !== undefined ? "b" : "n"}`;
    folded.set(path, new Map([[entry.cid, stood]]));
  }
  return folded;
}

function encodeUnitState(state: unknown, maxBytes: number): Uint8Array | "oversize" | undefined {
  if (!isPathsState(state)) return undefined;
  const raw = encodePathsSnapshot(state, maxBytes);
  if (raw === undefined || raw === "oversize") return raw;
  const wrapped = encode([SNAP_ENVELOPE_PATHS, raw]);
  return wrapped.byteLength > maxBytes ? "oversize" : wrapped;
}

function decodeUnitState(
  payload: Uint8Array,
): { readonly state: Paths<unknown>; readonly folded: Map<string, Map<string, string>> } | undefined {
  let env: Value;
  try {
    env = decode(payload);
  } catch {
    return undefined;
  }
  if (!Array.isArray(env) || env.length < 2) return undefined;
  if (env[0] !== SNAP_ENVELOPE_PATHS || !(env[1] instanceof Uint8Array)) return undefined;
  const decoded = decodePathsSnapshot(env[1]);
  if (decoded === undefined || !isPathsState(decoded)) return undefined;
  return { state: decoded, folded: foldedFromPaths(decoded) };
}

function decodeDeltaHeader(bytes: Uint8Array): Header | undefined {
  try {
    const h = asHeader(decode(bytes));
    return typeof h === "string" ? undefined : h;
  } catch {
    return undefined;
  }
}

const { integer: i, volatile: v } = field;

export class ProjectionService extends Service implements AppFacing, AppProjections {
  static readonly about = { title: "Projections", summary: "Fold signed records into views for apps", version: VERSION };

  static readonly inject = ["store"];
  static readonly Config = fields<ProjectionsConfig>({
    settleMs: v(i(0, 10_000, 150)),
    snapshotDebounceMs: v(i(0, 60_000, 3_000)),
    evictAfterMs: v(i(0, 3_600_000, 30_000)),
  });

  readonly [appSurface] = ["register"];
  private readonly home: Context;
  private readonly units = new Map<string, UnitEntry>();
  private readonly config: Partial<UnwrappedLive<ProjectionsConfig>>;
  private cancelSnapshotTimer: (() => void) | undefined;
  private flushingSnapshots: Promise<void> = Promise.resolve();

  constructor(ctx: Context, config: Partial<LiveFields<ProjectionsConfig>> = {}) {
    super(ctx, "projections");
    this.home = ctx;
    this.config = liveConfig<Partial<ProjectionsConfig>>(config);
    ctx.on("store/batch", (headers, local) => {
      for (const entry of this.units.values()) {
        if (!entry.started || entry.evicted) continue;
        let touched = false;
        for (const h of headers) {
          if (!h || typeof h.type !== "string" || !entry.allowHeader(h) || !entry.reads.some((q) => recordMatches(q, h))) continue;
          touched = true;
          if (entry.changed !== "all") entry.changed.set(pathOf(h), h);
        }
        if (!touched) continue;
        if (local === true) {
          if (entry.cancelTimer !== undefined) {
            entry.cancelTimer();
            entry.cancelTimer = undefined;
          }
          this.schedule(entry);
        } else {
          this.scheduleLater(entry);
        }
      }
    });
    const resetOnKeyChange = (): void => {
      for (const entry of this.units.values()) {
        entry.changed = "all";
        if (entry.started && !entry.evicted) this.schedule(entry);
      }
    };
    ctx.on("keys/loaded", resetOnKeyChange);
    ctx.on("keys/unloaded", resetOnKeyChange);
    ctx.on("store/reset", resetOnKeyChange);
    ctx.effect(
      () => () => {
        this.cancelSnapshotTimer?.();
        this.cancelSnapshotTimer = undefined;
      },
      "projections.snapshots",
    );
  }

  /**
   * Registers a pure fold unit for as long as the calling plugin stays loaded.
   * Returns a reactive `ProjectionSource` driven by `store/batch`; errors stay isolated to this unit.
   */
  register<S, V = S>(unit: Unit<S, V>): ProjectionSource<V> {
    const caller = this.ctx.fiber.name;
    const pod = this.home.get("pod") as PodKernelBridge | undefined;
    const activeCity = this.home.get("places")?.shown || (this.home.get("city")?.now().did ?? "");
    const id = pod ? pod.scopeUnitId(caller, unit.key) : scopePodUnitId(caller, activeCity, unit.key);
    if (this.units.has(id)) throw new ProjectionError(`${id} is registered already`);

    const scopedRules = unit.reads
      .map((q) => (pod ? pod.scopeQuery(caller, q) : scopePodQuery(caller, activeCity, q)))
      .filter((r) => !r.blocked);
    const scopedReads = scopedRules.map((r) => r.query);
    const readSignature = scopedReads.some((q) => q.to === "") ? { reads: scopedReads, explicitEmptyDestination: true } : scopedReads;
    const allowHeader = (header: Header): boolean => scopedRules.some((r) => r.allowHeader(header));

    let initial!: V;
    let initError: string | undefined;
    try {
      const s0 = unit.init();
      initial = unit.view(s0);
    } catch (err) {
      initError = err instanceof Error ? err.message : String(err);
    }

    const valueCell = cell<unknown>(initial);
    const statusCell = cell<ProjectionState>(initError ? { ready: true, error: initError } : { ready: false });
    const typedUnit = unit as Unit<unknown, unknown>;
    const entry: UnitEntry = {
      id,
      unit: typedUnit,
      reads: scopedReads,
      allowHeader,
      fingerprint: fingerprintUnit(typedUnit),
      readsHash: hashText(JSON.stringify(readSignature)),
      initialView: initial,
      value: valueCell,
      status: statusCell,
      state: undefined,
      folded: undefined,
      changed: "all",
      lastDigest: undefined,
      retainedDigestHash: undefined,
      retainedWatermark: undefined,
      watermarkSeq: 0,
      snapshotDirty: false,
      skippedOversize: false,
      subscribers: 0,
      evicted: false,
      cancelEvict: undefined,
      syncing: false,
      pendingWant: false,
      finishWant: undefined,
      initialSync: Promise.resolve(),
      running: Promise.resolve(),
      cancelTimer: undefined,
      queued: false,
      foldedAt: 0,
      started: false,
      disposed: false,
    };

    const wake = (): void => {
      if (entry.disposed || initError || !this.units.has(id)) return;
      if (entry.cancelEvict !== undefined) {
        entry.cancelEvict();
        entry.cancelEvict = undefined;
      }
      if (!entry.started) {
        entry.started = true;
        if (!entry.unit.localOnly && entry.reads.length > 0) {
          entry.syncing = true;
          entry.pendingWant = true;
          entry.initialSync = new Promise<void>((resolve) => {
            entry.finishWant = resolve;
          });
        }
        this.schedule(entry);
        return;
      }
      if (entry.evicted) {
        entry.evicted = false;
        entry.changed = "all";
        this.schedule(entry);
      }
    };

    const trackSubscribe = (sub: (listener: () => void) => () => void, listener: () => void): (() => void) => {
      entry.subscribers += 1;
      wake();
      const unsub = sub(listener);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        unsub();
        entry.subscribers = Math.max(0, entry.subscribers - 1);
        if (entry.subscribers === 0 && !entry.disposed && this.evictAfterMs > 0) {
          this.armEviction(entry);
        }
      };
    };

    const stop = this.ctx.effect(() => {
      this.units.set(id, entry);
      return () => {
        entry.disposed = true;
        entry.syncing = false;
        entry.pendingWant = false;
        entry.finishWant?.();
        entry.finishWant = undefined;
        if (entry.cancelTimer !== undefined) {
          entry.cancelTimer();
          entry.cancelTimer = undefined;
        }
        if (entry.cancelEvict !== undefined) {
          entry.cancelEvict();
          entry.cancelEvict = undefined;
        }
        this.units.delete(id);
      };
    }, `projections.register(${id})`);

    const status = {
      getSnapshot: () => {
        wake();
        return statusCell.getSnapshot();
      },
      subscribe: (listener: () => void) => trackSubscribe((fn) => statusCell.subscribe(fn), listener),
    };
    return {
      getSnapshot: () => {
        wake();
        return valueCell.getSnapshot() as V;
      },
      subscribe: (listener: () => void) => trackSubscribe((fn) => valueCell.subscribe(fn), listener),
      status,
      settled: async () => {
        wake();
        await entry.initialSync;
        if (entry.cancelTimer !== undefined) {
          entry.cancelTimer();
          entry.cancelTimer = undefined;
          this.schedule(entry);
        }
        await entry.running;
        const st = statusCell.getSnapshot();
        if (st.error !== undefined) throw new ProjectionError(st.error);
        return valueCell.getSnapshot() as V;
      },
      dispose: stop,
    };
  }

  async flushSnapshots(): Promise<void> {
    if (this.cancelSnapshotTimer !== undefined) {
      this.cancelSnapshotTimer();
      this.cancelSnapshotTimer = undefined;
    }
    const work = this.flushingSnapshots.then(async () => {
      const store = this.home.get("store");
      if (!store || typeof store.putUnitSnapshot !== "function" || typeof store.currentWatermark !== "function") return;
      for (const entry of [...this.units.values()]) {
        if (entry.disposed || entry.evicted || !entry.snapshotDirty || entry.state === undefined) continue;
        await this.persistUnitSnapshot(entry);
      }
    });
    this.flushingSnapshots = work.catch(() => undefined);
    await work;
  }

  registeredReads(): readonly RecordQuery[] {
    const out: RecordQuery[] = [];
    for (const entry of this.units.values()) {
      if (entry.disposed || entry.unit.localOnly) continue;
      for (const q of entry.reads) out.push(q);
    }
    return dedupLocalReads(out);
  }

  async drainPendingFolds(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const entry of [...this.units.values()]) {
      if (entry.disposed || entry.evicted || !entry.started) continue;
      if (entry.cancelTimer !== undefined) {
        entry.cancelTimer();
        entry.cancelTimer = undefined;
        this.schedule(entry);
      }
      pending.push(entry.running.catch(() => undefined));
    }
    if (pending.length > 0) await Promise.all(pending);
  }

  async evictInactive(): Promise<number> {
    let count = 0;
    for (const entry of [...this.units.values()]) {
      if (await this.evictEntry(entry)) count += 1;
    }
    return count;
  }

  /** Kernel only: returns a read-only diagnostic snapshot of all registered projection units (zero secrets). */
  inspect(): ProjectionServiceInspect {
    const caller = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    if (typeof caller === "string" && caller.startsWith("@app/")) {
      throw new ProjectionError(`${caller} may not inspect projection units`);
    }
    const units: ProjectionUnitInspect[] = [];
    let evictedUnits = 0;
    let dirtySnapshots = 0;
    let oversizeSnapshots = 0;
    for (const entry of this.units.values()) {
      if (entry.evicted) evictedUnits += 1;
      if (entry.snapshotDirty) dirtySnapshots += 1;
      if (entry.skippedOversize) oversizeSnapshots += 1;
      const st = entry.status.getSnapshot();
      units.push({
        id: entry.id,
        key: entry.unit.key,
        version: entry.unit.version,
        started: entry.started,
        ready: st.ready,
        syncing: Boolean(st.syncing),
        evicted: entry.evicted,
        skippedOversize: entry.skippedOversize,
        subscribers: entry.subscribers,
        watermarkSeq: entry.watermarkSeq,
        paths: entry.folded?.size ?? 0,
        hasError: st.error !== undefined,
      });
    }
    return {
      settleMs: this.settleMs,
      snapshotDebounceMs: this.snapshotDebounceMs,
      evictAfterMs: this.evictAfterMs,
      activeUnits: units.length - evictedUnits,
      evictedUnits,
      dirtySnapshots,
      oversizeSnapshots,
      units,
    };
  }

  private get settleMs(): number {
    return this.config.settleMs ?? 150;
  }

  private get snapshotDebounceMs(): number {
    return this.config.snapshotDebounceMs ?? 3_000;
  }

  private get evictAfterMs(): number {
    return this.config.evictAfterMs ?? 30_000;
  }

  private armEviction(entry: UnitEntry): void {
    if (entry.cancelEvict !== undefined) entry.cancelEvict();
    entry.cancelEvict = this.delay(this.evictAfterMs, () => {
      entry.cancelEvict = undefined;
      void this.evictEntry(entry);
    });
  }

  private async evictEntry(entry: UnitEntry): Promise<boolean> {
    if (entry.disposed || entry.evicted || entry.subscribers > 0 || !entry.started) return false;
    await entry.running.catch(() => undefined);
    if (entry.disposed || entry.evicted || entry.subscribers > 0) return false;
    if (entry.snapshotDirty && entry.state !== undefined) {
      await this.persistUnitSnapshot(entry);
    }
    if (entry.disposed || entry.evicted || entry.subscribers > 0) return false;
    if (entry.cancelTimer !== undefined) {
      entry.cancelTimer();
      entry.cancelTimer = undefined;
    }
    entry.state = undefined;
    entry.folded = undefined;
    entry.lastDigest = undefined;
    entry.changed = "all";
    entry.evicted = true;
    const prevStatus = entry.status.getSnapshot();
    if (!prevStatus.ready || prevStatus.error !== undefined) {
      entry.retainedDigestHash = undefined;
      entry.retainedWatermark = undefined;
      batch(() => {
        entry.value.set(entry.initialView);
        entry.status.set({ ready: false });
      });
    } else if (prevStatus.syncing && !entry.syncing) {
      entry.status.set({ ready: true });
    }
    return true;
  }

  private scheduleSnapshotFlush(): void {
    if (this.snapshotDebounceMs <= 0 || this.cancelSnapshotTimer !== undefined) return;
    this.cancelSnapshotTimer = this.delay(this.snapshotDebounceMs, () => {
      this.cancelSnapshotTimer = undefined;
      void this.flushSnapshots();
    });
  }

  private async persistUnitSnapshot(entry: UnitEntry): Promise<void> {
    if (entry.disposed || entry.state === undefined || entry.folded === undefined) return;
    const store = this.home.get("store");
    if (!store || typeof store.putUnitSnapshot !== "function" || typeof store.currentWatermark !== "function") return;
    if (typeof store.isLeader === "function" && !store.isLeader()) {
      entry.snapshotDirty = false;
      return;
    }
    const payload = encodeUnitState(entry.state, MAX_UNIT_SNAPSHOT_BYTES);
    if (payload === undefined) {
      entry.snapshotDirty = false;
      return;
    }
    if (payload === "oversize") {
      entry.skippedOversize = true;
      entry.snapshotDirty = false;
      if (typeof store.deleteUnitSnapshot === "function") {
        await store.deleteUnitSnapshot(entry.id).catch(() => undefined);
      }
      const cp = typeof store.checkpoint === "function" ? store.checkpoint() : undefined;
      await cp?.deleteUnit(entry.id).catch(() => undefined);
      return;
    }
    const wm = store.currentWatermark();
    if (!wm.epoch || entry.disposed) return;
    const row: UnitSnapshotRow = {
      unitId: entry.id,
      fingerprint: entry.fingerprint,
      version: entry.unit.version,
      readsHash: entry.readsHash,
      dbEpoch: wm.epoch,
      watermarkSeq: entry.watermarkSeq,
      updatedAt: this.now(),
      payload,
    };
    const kept = await store.putUnitSnapshot(row);
    const cp = typeof store.checkpoint === "function" ? store.checkpoint() : undefined;
    if (kept) await cp?.putUnit(row).catch(() => undefined);
    else await cp?.deleteUnit(entry.id).catch(() => undefined);
    entry.skippedOversize = !kept;
    entry.snapshotDirty = false;
  }

  private async tryHydratePreWasm(entry: UnitEntry, readAll: ReadAll): Promise<boolean> {
    const store = this.home.get("store");
    const cp = store && typeof store.checkpoint === "function" ? store.checkpoint() : undefined;
    if (!store || !cp) return false;
    const snap = await cp.getUnit(entry.id);
    if (entry.disposed || entry.evicted || !snap || !matchesSnapshot(entry, snap)) return false;
    const decoded = decodeUnitState(snap.payload);
    if (!decoded) return false;
    const view = entry.unit.view(decoded.state);
    if (entry.disposed || entry.evicted) return true;
    entry.watermarkSeq = snap.watermarkSeq;
    batch(() => {
      entry.value.set(view);
      this.settle(entry);
    });
    if (typeof store.ready === "function") await store.ready();
    if (entry.disposed || entry.evicted) return true;
    if (typeof store.currentWatermark !== "function" || typeof store.deltaSince !== "function") return false;
    const wm = store.currentWatermark();
    if (!wm.epoch || wm.epoch !== snap.dbEpoch) return false;
    const delta = await store.deltaSince(snap.watermarkSeq);
    if (entry.disposed || entry.evicted) return true;
    if (!delta || delta.gap || delta.truncated || delta.dbEpoch !== snap.dbEpoch) return false;
    return this.applyHydratedSnapshot(entry, readAll, snap, decoded, delta, true);
  }

  private async tryHydrateSnapshot(entry: UnitEntry, readAll: ReadAll): Promise<boolean> {
    const store = this.home.get("store");
    if (
      !store ||
      typeof store.getUnitSnapshot !== "function" ||
      typeof store.currentWatermark !== "function" ||
      typeof store.deltaSince !== "function"
    ) {
      return false;
    }
    const snap = await store.getUnitSnapshot(entry.id);
    if (entry.disposed || !snap) return false;
    const wm = store.currentWatermark();
    if (!wm.epoch || snap.dbEpoch !== wm.epoch || !matchesSnapshot(entry, snap)) return false;
    const delta = await store.deltaSince(snap.watermarkSeq);
    if (entry.disposed || !delta || delta.gap || delta.truncated || delta.dbEpoch !== snap.dbEpoch) return false;
    const decoded = decodeUnitState(snap.payload);
    if (!decoded) return false;

    const prevStatus = entry.status.getSnapshot();
    const alreadyPublished =
      prevStatus.ready &&
      prevStatus.error === undefined &&
      entry.retainedWatermark?.epoch === snap.dbEpoch &&
      entry.retainedWatermark.seq === snap.watermarkSeq;
    return this.applyHydratedSnapshot(entry, readAll, snap, decoded, delta, alreadyPublished);
  }

  private async applyHydratedSnapshot(
    entry: UnitEntry,
    readAll: ReadAll,
    snap: UnitSnapshotRow,
    decoded: { readonly state: Paths<unknown>; readonly folded: Map<string, Map<string, string>> },
    delta: DeltaSinceResult,
    alreadyPublished: boolean,
  ): Promise<boolean> {
    entry.state = decoded.state;
    entry.folded = decoded.folded;
    entry.lastDigest = undefined;
    entry.watermarkSeq = delta.currentSeq;

    const deltaItems = [...delta.records, ...delta.removed.map(([, rec]) => rec)];
    if (deltaItems.length > 0) {
      const matched: Header[] = [];
      for (const item of deltaItems) {
        const h = decodeDeltaHeader(item.header);
        if (h && entry.allowHeader(h) && entry.reads.some((q) => recordMatches(q, h))) {
          matched.push(h);
        }
      }
      if (matched.length > 0) {
        const prevState = entry.state;
        const applied = await this.foldOn(entry, readAll, matched);
        if (!applied) {
          entry.state = undefined;
          entry.folded = undefined;
          return false;
        }
        if (entry.disposed) return true;
        if (!alreadyPublished && Object.is(entry.state, prevState)) {
          const hydratedView = entry.unit.view(entry.state);
          batch(() => {
            entry.value.set(hydratedView);
            this.settle(entry);
          });
        }
        entry.watermarkSeq = delta.currentSeq;
        entry.retainedWatermark = { epoch: snap.dbEpoch, seq: delta.currentSeq };
        entry.retainedDigestHash = undefined;
        entry.snapshotDirty = true;
        this.scheduleSnapshotFlush();
        return true;
      }
    }

    if (entry.disposed) return true;
    entry.retainedWatermark = { epoch: snap.dbEpoch, seq: delta.currentSeq };
    entry.retainedDigestHash = undefined;
    entry.snapshotDirty = delta.currentSeq > snap.watermarkSeq;
    if (entry.snapshotDirty) this.scheduleSnapshotFlush();
    if (alreadyPublished) {
      this.settle(entry);
      return true;
    }
    const view = entry.unit.view(decoded.state);
    if (entry.disposed) return true;
    batch(() => {
      entry.value.set(view);
      this.settle(entry);
    });
    return true;
  }

  private async wantAll(entry: UnitEntry): Promise<void> {
    try {
      const store = this.home.get("store");
      if (store) {
        const ask =
          typeof store.want === "function" ? (q: RecordQuery) => store.want(q) : (q: RecordQuery) => store.query(q).then(() => undefined);
        await Promise.all(dedupLocalReads(entry.reads).map((q) => ask(q).catch(() => undefined)));
      }
    } finally {
      entry.syncing = false;
      if (!entry.disposed) {
        void entry.running.then(() => {
          if (entry.disposed || entry.syncing || entry.evicted) return;
          const prev = entry.status.getSnapshot();
          if (prev.ready && prev.syncing) {
            entry.status.set(prev.error !== undefined ? { ready: true, error: prev.error } : { ready: true });
          }
        });
      }
    }
  }

  private now(): number {
    return deviceClockNow(this.home);
  }

  private delay(ms: number, fn: () => void): () => void {
    const clock = this.home.get("clock");
    if (clock) return clock.scheduleAt(clock.now() + ms, fn);
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  }

  private scheduleLater(entry: UnitEntry): void {
    const own = entry.unit.settleMs;
    if (own !== undefined) {
      if (own <= 0) {
        this.schedule(entry);
        return;
      }
      if (entry.cancelTimer !== undefined) entry.cancelTimer();
      entry.cancelTimer = this.delay(own, () => {
        entry.cancelTimer = undefined;
        if (!entry.disposed && !entry.evicted) this.schedule(entry);
      });
      return;
    }
    if (entry.cancelTimer !== undefined) return;
    const wait = entry.foldedAt + this.settleMs - this.now();
    if (wait <= 0) {
      this.schedule(entry);
      return;
    }
    entry.cancelTimer = this.delay(wait, () => {
      entry.cancelTimer = undefined;
      if (!entry.disposed && !entry.evicted) this.schedule(entry);
    });
  }

  private schedule(entry: UnitEntry): void {
    if (entry.queued) return;
    entry.queued = true;
    entry.running = entry.running
      .then(() => {
        entry.queued = false;
        const kept = entry.folded !== undefined;
        return this.fold(entry).finally(() => {
          if (kept) entry.foldedAt = this.now();
        });
      })
      .catch((err: unknown) => {
        if (entry.disposed) return;
        const message = err instanceof Error ? err.message : String(err);
        entry.status.set(entry.syncing ? { ready: true, syncing: true, error: message } : { ready: true, error: message });
      });
  }

  private startWant(entry: UnitEntry): void {
    if (!entry.pendingWant) return;
    entry.pendingWant = false;
    const done = entry.finishWant;
    entry.finishWant = undefined;
    if (entry.disposed) {
      done?.();
      return;
    }
    void this.wantAll(entry).finally(() => done?.());
  }

  private async fold(entry: UnitEntry): Promise<void> {
    if (entry.disposed || entry.evicted) {
      this.startWant(entry);
      return;
    }
    const store = this.home.get("store");
    if (!store) {
      this.startWant(entry);
      return;
    }
    const localQuery = store.localQuery;
    const read: Read = typeof localQuery === "function" ? (q) => localQuery.call(store, q) : (q) => store.query(q);
    const localQueryAll = store.localQueryAll;
    const readAll: ReadAll =
      typeof localQueryAll === "function" && typeof localQuery === "function"
        ? (qs) => localQueryAll.call(store, qs)
        : (qs) => Promise.all(qs.map(read));
    const changed = entry.changed;
    entry.changed = new Map();
    try {
      if (changed !== "all" && entry.folded !== undefined && (await this.foldOn(entry, readAll, [...changed.values()]))) {
        const wm = typeof store.currentWatermark === "function" ? store.currentWatermark() : undefined;
        if (wm?.epoch !== undefined) {
          entry.watermarkSeq = wm.seq;
          entry.retainedWatermark = { epoch: wm.epoch, seq: wm.seq };
          if (!entry.skippedOversize) {
            entry.snapshotDirty = true;
            this.scheduleSnapshotFlush();
          }
        }
        return;
      }
      if (entry.folded === undefined && typeof store.isReady === "function" && !store.isReady()) {
        if (await this.tryHydratePreWasm(entry, readAll)) return;
      }
      if (entry.folded === undefined && (await this.tryHydrateSnapshot(entry, readAll))) return;
      await this.foldAll(entry, read, typeof localQuery === "function");
    } catch (err) {
      entry.folded = undefined;
      entry.lastDigest = undefined;
      throw err;
    } finally {
      this.startWant(entry);
    }
  }

  private async foldOn(entry: UnitEntry, readAll: ReadAll, headers: readonly Header[]): Promise<boolean> {
    const folded = entry.folded;
    if (folded === undefined) return false;
    const uniquePaths = new Map<string, Header>();
    for (const h of headers) uniquePaths.set(pathOf(h), h);
    if (uniquePaths.size === 0) {
      this.settle(entry);
      return true;
    }

    type PathStep =
      | { readonly kind: "gain"; readonly records: readonly HeldRecord[] }
      | { readonly kind: "replace"; readonly path: RecordPath; readonly records: readonly HeldRecord[] };
    const steps: PathStep[] = [];
    const next = new Map<string, Map<string, string>>();
    const canRetract = typeof entry.unit.retract === "function";

    const asks: { readonly path: string; readonly query: RecordQuery }[] = [];
    for (const [p, h] of uniquePaths) {
      for (const q of entry.reads) {
        if (recordMatches(pathPart(q), h)) asks.push({ path: p, query: { ...q, by: h.by, type: h.type, key: h.key } });
      }
    }
    const answers = asks.length > 0 ? await readAll(asks.map((a) => a.query)) : [];
    if (entry.disposed) return true;
    const answered = new Map<string, Map<string, HeldRecord>>();
    asks.forEach((ask, i) => {
      let now = answered.get(ask.path);
      if (now === undefined) {
        now = new Map();
        answered.set(ask.path, now);
      }
      for (const rec of answers[i] ?? []) {
        if (entry.allowHeader(rec.header)) now.set(rec.cid.toString(), rec);
      }
    });

    for (const [p, h] of uniquePaths) {
      const now = answered.get(p) ?? new Map<string, HeldRecord>();
      const after = new Map([...now].map(([cid, rec]) => [cid, standing(rec)]));
      const gained = pathDelta(folded.get(p) ?? NOTHING, after);
      if (gained !== undefined) {
        if (gained.length > 0) steps.push({ kind: "gain", records: gained.map((cid) => now.get(cid) as HeldRecord) });
      } else if (canRetract) {
        steps.push({ kind: "replace", path: { by: h.by, type: h.type, key: h.key }, records: [...now.values()] });
      } else {
        return false;
      }
      next.set(p, after);
    }
    const draft = foldDraft();
    let state = entry.state;
    const retract = entry.unit.retract;
    for (const step of steps) {
      if (step.kind === "replace" && retract) state = retract.call(entry.unit, state, step.path, draft);
      for (const rec of step.records) state = entry.unit.apply(state, rec, draft);
    }
    const view = Object.is(state, entry.state) ? undefined : { of: entry.unit.view(state) };
    if (entry.disposed) return true;
    for (const [path, after] of next) {
      if (after.size > 0) folded.set(path, after);
      else folded.delete(path);
    }
    entry.lastDigest = undefined;
    entry.retainedDigestHash = undefined;
    batch(() => {
      if (view !== undefined) {
        entry.state = state;
        entry.value.set(view.of);
      }
      this.settle(entry);
    });
    return true;
  }

  private async foldAll(entry: UnitEntry, read: Read, local: boolean): Promise<void> {
    const reads = local ? dedupLocalReads(entry.reads) : entry.reads;
    const store = this.home.get("store");
    const wm = store && typeof store.currentWatermark === "function" ? store.currentWatermark() : undefined;
    const slices =
      local && store && typeof store.localQueryAll === "function" ? await store.localQueryAll(reads) : await Promise.all(reads.map(read));
    if (entry.disposed) return;

    const seen = new Set<string>();
    const records: HeldRecord[] = [];
    const folded = new Map<string, Map<string, string>>();
    for (const slice of slices) {
      for (const rec of slice) {
        if (!entry.allowHeader(rec.header)) continue;
        const cid = rec.cid.toString();
        const key = `${cid}\u0000${standing(rec)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(rec);
        const path = pathOf(rec.header);
        const at = folded.get(path);
        if (at) at.set(cid, standing(rec));
        else folded.set(path, new Map([[cid, standing(rec)]]));
      }
    }

    const digest = [...seen].sort().join("\n");
    const digestHash = hashText(digest);
    const prevStatus = entry.status.getSnapshot();
    if (entry.folded !== undefined && prevStatus.ready && prevStatus.error === undefined && digest === entry.lastDigest) {
      this.settle(entry);
      return;
    }

    const work = stretch(() => this.now());
    const draft = foldDraft();
    let state = entry.unit.init();
    for (const rec of records) {
      const turn = work.rest();
      if (turn) {
        await turn;
        if (entry.disposed) return;
      }
      state = entry.unit.apply(state, rec, draft);
    }
    const sameAsRetained =
      entry.folded === undefined &&
      prevStatus.ready &&
      prevStatus.error === undefined &&
      entry.retainedDigestHash !== undefined &&
      entry.retainedDigestHash === digestHash;
    const view = sameAsRetained ? undefined : { of: entry.unit.view(state) };
    if (entry.disposed) return;

    entry.state = state;
    entry.folded = folded;
    entry.lastDigest = digest;
    entry.retainedDigestHash = digestHash;
    entry.skippedOversize = false;
    if (wm?.epoch !== undefined) {
      entry.watermarkSeq = wm.seq;
      entry.retainedWatermark = { epoch: wm.epoch, seq: wm.seq };
      entry.snapshotDirty = true;
      this.scheduleSnapshotFlush();
    } else {
      entry.retainedWatermark = undefined;
    }
    batch(() => {
      if (view !== undefined) entry.value.set(view.of);
      this.settle(entry);
    });
  }

  private settle(entry: UnitEntry): void {
    const prev = entry.status.getSnapshot();
    const next: ProjectionState = entry.syncing ? { ready: true, syncing: true } : { ready: true };
    if (!prev.ready || prev.error !== undefined || Boolean(prev.syncing) !== Boolean(next.syncing)) entry.status.set(next);
  }
}

type Read = (q: RecordQuery) => Promise<HeldRecord[]>;
type ReadAll = (qs: readonly RecordQuery[]) => Promise<HeldRecord[][]>;

const NOTHING: ReadonlyMap<string, string> = new Map();

const pathPart = (q: RecordQuery): RecordQuery => ({
  ...(q.by === undefined ? {} : { by: q.by }),
  ...(q.type === undefined ? {} : { type: q.type }),
  ...(q.key === undefined ? {} : { key: q.key }),
});

const pathOf = (h: Pick<Header, "by" | "type" | "key">): string => `${h.by}\u0000${h.type}\u0000${h.key}`;

const standing = (rec: HeldRecord): string => `${rec.pending === true ? "p" : "s"}${rec.body !== undefined ? "b" : "n"}`;

export function pathDelta(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] | undefined {
  for (const [cid, stood] of before) if (after.get(cid) !== stood) return undefined;
  const gained: string[] = [];
  for (const cid of after.keys()) if (!before.has(cid)) gained.push(cid);
  return gained;
}

function typeCoversQuery(wide: string | undefined, narrow: string | undefined): boolean {
  if (wide === undefined) return true;
  if (narrow === undefined) return false;
  return wide === narrow || (wide.endsWith("/*") && narrow.startsWith(wide.slice(0, -1)));
}

export function dedupLocalReads(reads: readonly RecordQuery[]): readonly RecordQuery[] {
  if (reads.length < 2) return reads;
  return reads.filter(
    (q, i) =>
      !reads.some(
        (other, j) =>
          i !== j &&
          Boolean(other.all) === Boolean(q.all) &&
          other.limit === undefined &&
          other.from === undefined &&
          (other.to === undefined || other.to === q.to) &&
          (other.by === undefined || other.by === q.by) &&
          typeCoversQuery(other.type, q.type) &&
          (other.key === undefined || other.key === q.key) &&
          (other.since === undefined || (q.since !== undefined && BigInt(other.since) <= BigInt(q.since))) &&
          (other.until === undefined || (q.until !== undefined && BigInt(other.until) >= BigInt(q.until))) &&
          (i > j ||
            other.by !== q.by ||
            other.to !== q.to ||
            other.type !== q.type ||
            other.key !== q.key ||
            other.since !== q.since ||
            other.until !== q.until),
      ),
  );
}
