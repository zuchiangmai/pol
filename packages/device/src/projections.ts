// Projections (ARCHITECTURE.md): the framework drives folding from local records;
// domain plugins register pure units and read reactive sources.
//
// One `store/batch` listener drives every matching unit, isolates errors per unit,
// and removes the unit when its fiber unloads.

import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppProjections } from "@pol/contract/app";
import { type PodKernelBridge, scopePodQuery, scopePodUnitId } from "@pol/contract/pod";
import { type ProjectionSource, type ProjectionState, recordMatches, type Unit } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { type Cell, cell } from "@pol/contract/source";
import type { Header } from "@pol/zu";
import { type Context, Service } from "cordis";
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
  lastDigest: string | undefined;
  syncing: boolean;
  initialSync: Promise<void>;
  running: Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
  disposed: boolean;
}

export class ProjectionService extends Service implements AppFacing, AppProjections {
  static readonly about = { title: "投影", summary: "把记录折成应用要的视图", version: VERSION };

  static readonly inject = ["store"];

  readonly [appSurface] = ["register"];
  private readonly home: Context;
  private readonly units = new Map<string, UnitEntry>();

  constructor(ctx: Context) {
    super(ctx, "projections");
    this.home = ctx;
    ctx.on("store/batch", (headers) => {
      for (const entry of this.units.values()) {
        if (entry.reads.some((q) => headers.some((h) => entry.allowHeader(h) && recordMatches(q, h)))) {
          this.scheduleLater(entry);
        }
      }
    });
    ctx.on("keys/loaded", () => {
      for (const entry of this.units.values()) this.schedule(entry);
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
      lastDigest: undefined,
      syncing: false,
      initialSync: Promise.resolve(),
      running: Promise.resolve(),
      timer: undefined,
      disposed: false,
    };

    const stop = this.ctx.effect(() => {
      this.units.set(id, entry);
      if (!initError) {
        if (!entry.unit.localOnly && entry.reads.length > 0) {
          entry.syncing = true;
          entry.initialSync = this.wantAll(entry);
        }
        this.schedule(entry);
      }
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
      getSnapshot: () => statusCell.getSnapshot(),
      subscribe: (listener: () => void) => statusCell.subscribe(listener),
    };
    return {
      getSnapshot: () => valueCell.getSnapshot() as V,
      subscribe: (listener: () => void) => valueCell.subscribe(listener),
      status,
      settled: async () => {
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
        await Promise.all(entry.reads.map((q) => ask(q).catch(() => undefined)));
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
    const ms = entry.unit.settleMs;
    if (ms === undefined || ms <= 0) {
      this.schedule(entry);
      return;
    }
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (!entry.disposed) this.schedule(entry);
    }, ms);
  }

  private schedule(entry: UnitEntry): void {
    entry.running = entry.running
      .then(() => this.fold(entry))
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
    const reads = typeof localQuery === "function" ? dedupLocalReads(entry.reads) : entry.reads;
    const read = typeof localQuery === "function" ? (q: RecordQuery) => localQuery.call(store, q) : (q: RecordQuery) => store.query(q);
    const slices = await Promise.all(reads.map(read));
    if (entry.disposed) return;

    const seen = new Set<string>();
    const records: HeldRecord[] = [];
    for (const slice of slices) {
      for (const rec of slice) {
        if (!entry.allowHeader(rec.header)) continue;
        const key = `${rec.cid.toString()}\u0000${rec.pending === true ? "p" : "s"}\u0000${rec.body !== undefined ? "b" : "n"}`;
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(rec);
      }
    }

    const digest = [...seen].sort().join("\n");
    const prevStatus = entry.status.getSnapshot();
    const nextStatus: ProjectionState = entry.syncing ? { ready: true, syncing: true } : { ready: true };
    if (prevStatus.ready && prevStatus.error === undefined && digest === entry.lastDigest) {
      if (Boolean(prevStatus.syncing) !== Boolean(nextStatus.syncing)) {
        entry.status.set(nextStatus);
      }
      return;
    }

    let state = entry.unit.init();
    for (const rec of records) state = entry.unit.apply(state, rec);
    const view = entry.unit.view(state);
    if (entry.disposed) return;

    entry.lastDigest = digest;
    entry.value.set(view);
    if (!prevStatus.ready || prevStatus.error !== undefined || Boolean(prevStatus.syncing) !== Boolean(nextStatus.syncing)) {
      entry.status.set(nextStatus);
    }
  }
}

/** Drops local slice queries already covered by a broader query in the same unit (`{ to, type }` covers `{ to, by, type }`). */
function dedupLocalReads(reads: readonly RecordQuery[]): readonly RecordQuery[] {
  if (reads.length < 2) return reads;
  return reads.filter(
    (q, i) =>
      !reads.some(
        (other, j) =>
          i !== j &&
          Boolean(other.all) === Boolean(q.all) &&
          (other.to === undefined || other.to === q.to) &&
          (other.by === undefined || other.by === q.by) &&
          (other.type === undefined || other.type === q.type) &&
          (other.key === undefined || other.key === q.key) &&
          (i > j || other.by !== q.by || other.to !== q.to || other.type !== q.type || other.key !== q.key),
      ),
  );
}
