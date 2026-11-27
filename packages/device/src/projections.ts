// Projections (ARCHITECTURE.md): the framework drives folding from local records;
// domain plugins register pure units and read reactive sources.
//
// One `store/batch` listener drives every matching unit, isolates errors per unit,
// and removes the unit when its fiber unloads.
//
// A unit is folded from the start once, over what its reads answer. After that
// the service keeps the unit's state and, for each path, which records the
// state has folded and how each stood. When records change, only their paths
// are asked again: where the answer only gained records, they are folded on
// top of the state; where a record left the answer or stands differently, a
// unit with `retract(state, path)` retracts that single path and re-applies
// its current records in `O(1)`, while a unit without `retract` is folded from
// the start in stretches so the page draws between them (turns.ts).
//
// A unit is not folded when it is registered. It starts when something first
// reads it or listens to it (its value, its status, `settled`): the page folds
// what it shows, and an app nobody has opened costs nothing. Once started it
// is kept up to date until its plugin unloads.
//
// Records come in bursts (a first read arrives page by page): the first batch
// after a quiet spell, or after the unit's first fold, folds at once, and what
// follows within `settleMs` of the last fold is folded together once the window
// is over. A unit's own `settleMs` waits for the burst to end instead (0 folds
// every batch at once).
// Each fold is one batch for the unit (FoldDraft): its tables are copied once,
// not once per record, and what a view was given is never changed.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppProjections } from "@pol/contract/app";
import { type PodKernelBridge, scopePodQuery, scopePodUnitId } from "@pol/contract/pod";
import {
  foldDraft,
  type ProjectionSource,
  type ProjectionState,
  type RecordPath,
  recordMatches,
  type Unit,
} from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { type Cell, cell } from "@pol/contract/source";
import type { Header } from "@pol/zu";
import { type Context, Service } from "cordis";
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

interface UnitEntry {
  readonly id: string;
  readonly unit: Unit<unknown, unknown>;
  readonly reads: readonly RecordQuery[];
  readonly allowHeader: (header: Header) => boolean;
  readonly value: Cell<unknown>;
  readonly status: Cell<ProjectionState>;
  /** The fold so far; it stands for what `folded` lists. */
  state: unknown;
  /** What the state has folded: for each path, its records by CID and how each stood. Undefined before the first fold, and after one that failed. */
  folded: Map<string, Map<string, string>> | undefined;
  /** The paths where records changed since the last fold, each with one of the headers; "all" when the fold starts over. */
  changed: Map<string, Header> | "all";
  lastDigest: string | undefined;
  syncing: boolean;
  initialSync: Promise<void>;
  running: Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** A fold waits behind the running one: what changes meanwhile is that fold's. */
  queued: boolean;
  /** When the last fold of a kept state ended (`Date.now()`); 0 until one has. */
  foldedAt: number;
  /** Something has read the unit or listens to it: it is folded and kept up to date. */
  started: boolean;
  disposed: boolean;
}

export interface ProjectionsConfig {
  /** A unit without its own `settleMs` folds at most once in this many ms while records keep coming, ms. */
  readonly settleMs: number;
}

export class ProjectionService extends Service implements AppFacing, AppProjections {
  static readonly about = { title: "投影", summary: "把记录折成应用要的视图", version: VERSION };

  static readonly inject = ["store"];
  static readonly Config = fields<ProjectionsConfig>({ settleMs: field.integer(0, 10_000, 150) });

  readonly [appSurface] = ["register"];
  private readonly home: Context;
  private readonly units = new Map<string, UnitEntry>();
  private readonly settleMs: number;

  constructor(ctx: Context, config: Partial<ProjectionsConfig> = {}) {
    super(ctx, "projections");
    this.home = ctx;
    this.settleMs = config.settleMs ?? 150;
    ctx.on("store/batch", (headers) => {
      for (const entry of this.units.values()) {
        // One nothing has read yet folds from the start when it is first read: it has no state to bring up.
        if (!entry.started) continue;
        let touched = false;
        for (const h of headers) {
          if (!entry.allowHeader(h) || !entry.reads.some((q) => recordMatches(q, h))) continue;
          touched = true;
          if (entry.changed !== "all") entry.changed.set(pathOf(h), h);
        }
        if (touched) this.scheduleLater(entry);
      }
    });
    // What a query answers for this person may differ from what it answered for nobody: every unit starts over.
    ctx.on("keys/loaded", () => {
      for (const entry of this.units.values()) {
        entry.changed = "all";
        if (entry.started) this.schedule(entry);
      }
    });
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
    const entry: UnitEntry = {
      id,
      unit: unit as Unit<unknown, unknown>,
      reads: scopedReads,
      allowHeader,
      value: valueCell,
      status: statusCell,
      state: undefined,
      folded: undefined,
      changed: "all",
      lastDigest: undefined,
      syncing: false,
      initialSync: Promise.resolve(),
      running: Promise.resolve(),
      timer: undefined,
      queued: false,
      foldedAt: 0,
      started: false,
      disposed: false,
    };

    /** The first reading starts the unit: its sets are asked of the host, and it is folded. */
    const start = (): void => {
      if (entry.started || entry.disposed || initError || !this.units.has(id)) return;
      entry.started = true;
      if (!entry.unit.localOnly && entry.reads.length > 0) {
        entry.syncing = true;
        entry.initialSync = this.wantAll(entry);
      }
      this.schedule(entry);
    };

    const stop = this.ctx.effect(() => {
      this.units.set(id, entry);
      return () => {
        entry.disposed = true;
        entry.syncing = false;
        if (entry.timer !== undefined) {
          clearTimeout(entry.timer);
          entry.timer = undefined;
        }
        this.units.delete(id);
      };
    }, `projections.register(${id})`);

    const status = {
      getSnapshot: () => {
        start();
        return statusCell.getSnapshot();
      },
      subscribe: (listener: () => void) => {
        start();
        return statusCell.subscribe(listener);
      },
    };
    return {
      getSnapshot: () => {
        start();
        return valueCell.getSnapshot() as V;
      },
      subscribe: (listener: () => void) => {
        start();
        return valueCell.subscribe(listener);
      },
      status,
      settled: async () => {
        start();
        await entry.initialSync;
        if (entry.timer !== undefined) {
          clearTimeout(entry.timer);
          entry.timer = undefined;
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
          if (entry.disposed || entry.syncing) return;
          const prev = entry.status.getSnapshot();
          if (prev.ready && prev.syncing) {
            entry.status.set(prev.error !== undefined ? { ready: true, error: prev.error } : { ready: true });
          }
        });
      }
    }
  }

  private scheduleLater(entry: UnitEntry): void {
    const own = entry.unit.settleMs;
    if (own !== undefined) {
      // The unit's own window: it folds once the burst has been quiet that long.
      if (own <= 0) {
        this.schedule(entry);
        return;
      }
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        if (!entry.disposed) this.schedule(entry);
      }, own);
      return;
    }
    // The first change after a quiet spell folds at once; what follows within the window waits for its end.
    if (entry.timer !== undefined) return;
    const wait = entry.foldedAt + this.settleMs - Date.now();
    if (wait <= 0) {
      this.schedule(entry);
      return;
    }
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (!entry.disposed) this.schedule(entry);
    }, wait);
  }

  /** Folds the unit after the running fold; one waiting fold takes every change that comes before it starts. */
  private schedule(entry: UnitEntry): void {
    if (entry.queued) return;
    entry.queued = true;
    entry.running = entry.running
      .then(() => {
        entry.queued = false;
        // The window counts from a fold of what changed: the first batch after the unit's first fold folds at once.
        const kept = entry.folded !== undefined;
        return this.fold(entry).finally(() => {
          if (kept) entry.foldedAt = Date.now();
        });
      })
      .catch((err: unknown) => {
        if (entry.disposed) return;
        const message = err instanceof Error ? err.message : String(err);
        entry.status.set(entry.syncing ? { ready: true, syncing: true, error: message } : { ready: true, error: message });
      });
  }

  private async fold(entry: UnitEntry): Promise<void> {
    if (entry.disposed) return;
    const store = this.home.get("store");
    if (!store) return;
    const localQuery = store.localQuery;
    const read: Read = typeof localQuery === "function" ? (q) => localQuery.call(store, q) : (q) => store.query(q);
    const localQueryAll = store.localQueryAll;
    const readAll: ReadAll =
      typeof localQueryAll === "function" && typeof localQuery === "function"
        ? (qs) => localQueryAll.call(store, qs)
        : (qs) => Promise.all(qs.map(read));
    // What changed up to now is this fold's; what changes while it runs waits for the next one.
    const changed = entry.changed;
    entry.changed = new Map();
    try {
      if (changed !== "all" && entry.folded !== undefined && (await this.foldOn(entry, readAll, [...changed.values()]))) return;
      await this.foldAll(entry, read, typeof localQuery === "function");
    } catch (err) {
      // The state may stand for part of a fold: the next one starts over.
      entry.folded = undefined;
      entry.lastDigest = undefined;
      throw err;
    }
  }

  /**
   * Folds the records that came at the changed paths on top of the unit's state. When a record the state folded left
   * the answer or changed standing, retracts that path via `unit.retract` and re-applies its current records in `O(1)`;
   * returns false only when the unit has no `retract`, so that `foldAll` runs from the start instead.
   */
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

    // What the unit's reads answer at each changed path now: each read that can match the path, asked of the path
    // alone, all of them in one reading of the store.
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
    // One batch: the unit's tables are copied once for all of these records (FoldDraft).
    const draft = foldDraft();
    let state = entry.state;
    const retract = entry.unit.retract;
    for (const step of steps) {
      if (step.kind === "replace" && retract) state = retract.call(entry.unit, state, step.path, draft);
      for (const rec of step.records) state = entry.unit.apply(state, rec, draft);
    }
    // A unit hands back the state it was given for records that change nothing: the view stands as it is.
    const view = Object.is(state, entry.state) ? undefined : { of: entry.unit.view(state) };
    if (entry.disposed) return true;
    for (const [path, after] of next) {
      if (after.size > 0) folded.set(path, after);
      else folded.delete(path);
    }
    entry.lastDigest = undefined;
    if (view !== undefined) {
      entry.state = state;
      entry.value.set(view.of);
    }
    this.settle(entry);
    return true;
  }

  /** Folds the unit from the start, over everything its reads answer. */
  private async foldAll(entry: UnitEntry, read: Read, local: boolean): Promise<void> {
    const reads = local ? dedupLocalReads(entry.reads) : entry.reads;
    const store = this.home.get("store");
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
    const prevStatus = entry.status.getSnapshot();
    if (entry.folded !== undefined && prevStatus.ready && prevStatus.error === undefined && digest === entry.lastDigest) {
      this.settle(entry);
      return;
    }

    // A fold over many records is work that grows with them: it runs in stretches, and the page draws between.
    // It is one batch: the unit's tables are copied once, not once per record (FoldDraft).
    const work = stretch();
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
    const view = entry.unit.view(state);
    if (entry.disposed) return;

    entry.state = state;
    entry.folded = folded;
    entry.lastDigest = digest;
    entry.value.set(view);
    this.settle(entry);
  }

  /** The unit has folded: its status says so, and whether its first reading of the host is still on its way. */
  private settle(entry: UnitEntry): void {
    const prev = entry.status.getSnapshot();
    const next: ProjectionState = entry.syncing ? { ready: true, syncing: true } : { ready: true };
    if (!prev.ready || prev.error !== undefined || Boolean(prev.syncing) !== Boolean(next.syncing)) entry.status.set(next);
  }
}

type Read = (q: RecordQuery) => Promise<HeldRecord[]>;
type ReadAll = (qs: readonly RecordQuery[]) => Promise<HeldRecord[][]>;

const NOTHING: ReadonlyMap<string, string> = new Map();

/** What a read says of the path a record is at: its signer, type and key, not the city it is written to. */
const pathPart = (q: RecordQuery): RecordQuery => ({
  ...(q.by === undefined ? {} : { by: q.by }),
  ...(q.type === undefined ? {} : { type: q.type }),
  ...(q.key === undefined ? {} : { key: q.key }),
});

const pathOf = (h: Pick<Header, "by" | "type" | "key">): string => `${h.by}\u0000${h.type}\u0000${h.key}`;

/** How a record stands in an answer, beyond which record it is: waiting for the host or kept by it, with its body or without. */
const standing = (rec: HeldRecord): string => `${rec.pending === true ? "p" : "s"}${rec.body !== undefined ? "b" : "n"}`;

/**
 * What one path's answer gained since a unit folded it. `before` is what the unit's state has folded at the path
 * and `after` is what its reads answer there now, each as the records' CIDs with how each stands (`standing`).
 * Returns the CIDs of the records to fold on top of the state, or undefined when folding more cannot bring the
 * state to `after`, so that the unit is folded from the start.
 */
export function pathDelta(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] | undefined {
  // A fold cannot take a record back, and a unit is not asked to take the same record twice as two things: when
  // a record the state has folded is gone from the answer (replaced, removed, refused, forgotten), or stands
  // differently now (the host kept it, its body came), the state is folded again from the start.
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

/** Drops slice queries already covered by a broader query in the same unit (`{ to, type: "ev/*" }` covers `{ to, by, type: "ev/event" }`). */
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
