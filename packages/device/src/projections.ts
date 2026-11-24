// Projections (ARCHITECTURE.md): the framework drives folding from local records;
// domain plugins register pure units and read reactive sources.
//
// `register(unit)` is the unified path: one `store/batch` listener drives every
// matching unit, isolates errors per unit, and removes the unit when its fiber
// unloads. `define` / `value` / `refresh` stay available while legacy callers migrate.

import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppProjections } from "@pol/contract/app";
import { type ProjectionSource, type ProjectionState, recordMatches, type Unit } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { type Cell, cell } from "@pol/contract/source";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    projections: ProjectionService;
  }
}

export interface Projection<T> {
  readonly query: RecordQuery;
  fold(records: readonly HeldRecord[]): T;
}

export class ProjectionError extends Error {
  override name = "ProjectionError";
}

interface LegacyEntry {
  readonly projection: Projection<unknown>;
  value: Promise<unknown> | undefined;
}

interface UnitEntry {
  readonly id: string;
  readonly unit: Unit<unknown, unknown>;
  readonly value: Cell<unknown>;
  readonly status: Cell<ProjectionState>;
  lastDigest: string | undefined;
  running: Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
  disposed: boolean;
}

export class ProjectionService extends Service implements AppFacing, AppProjections {
  static readonly about = { title: "投影", summary: "把记录折成应用要的视图", version: VERSION };

  static readonly inject = ["store"];

  readonly [appSurface] = ["define", "value", "refresh", "register"];
  private readonly home: Context;
  private readonly entries = new Map<string, LegacyEntry>();
  private readonly units = new Map<string, UnitEntry>();

  constructor(ctx: Context) {
    super(ctx, "projections");
    this.home = ctx;
    ctx.on("store/changed", (header) => {
      for (const entry of this.entries.values()) {
        if (recordMatches(entry.projection.query, header)) entry.value = undefined;
      }
    });
    ctx.on("store/batch", (headers) => {
      for (const entry of this.units.values()) {
        if (entry.unit.reads.some((q) => headers.some((h) => recordMatches(q, h)))) {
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
    const id = `${this.ctx.fiber.name}:${unit.key}`;
    if (this.units.has(id)) throw new ProjectionError(`${id} is registered already`);

    let initial!: V;
    let initError: string | undefined;
    try {
      const s0 = unit.init();
      initial = unit.view ? unit.view(s0) : (s0 as unknown as V);
    } catch (err) {
      initError = err instanceof Error ? err.message : String(err);
    }

    const valueCell = cell<unknown>(initial);
    const statusCell = cell<ProjectionState>(initError ? { ready: true, error: initError } : { ready: false });
    const entry: UnitEntry = {
      id,
      unit: unit as Unit<unknown, unknown>,
      value: valueCell,
      status: statusCell,
      lastDigest: undefined,
      running: Promise.resolve(),
      timer: undefined,
      disposed: false,
    };

    const stop = this.ctx.effect(() => {
      this.units.set(id, entry);
      if (!initError) this.schedule(entry);
      return () => {
        entry.disposed = true;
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
      dispose: stop,
    };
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
        entry.status.set({ ready: true, error: message });
      });
  }

  private async fold(entry: UnitEntry): Promise<void> {
    if (entry.disposed) return;
    const store = this.home.get("store");
    if (!store) return;
    const read =
      entry.unit.localOnly && typeof store.localQuery === "function"
        ? (q: RecordQuery) => store.localQuery(q)
        : (q: RecordQuery) => store.query(q);
    const slices = await Promise.all(entry.unit.reads.map(read));
    if (entry.disposed) return;

    const seen = new Set<string>();
    const records: HeldRecord[] = [];
    for (const slice of slices) {
      for (const rec of slice) {
        const key = `${rec.cid.toString()}\u0000${rec.pending === true ? "p" : "s"}\u0000${rec.body !== undefined ? "b" : "n"}`;
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(rec);
      }
    }

    const digest = [...seen].sort().join("\n");
    const prevStatus = entry.status.getSnapshot();
    if (prevStatus.ready && prevStatus.error === undefined && digest === entry.lastDigest) return;

    let state = entry.unit.init();
    for (const rec of records) state = entry.unit.apply(state, rec);
    const view = entry.unit.view ? entry.unit.view(state) : state;
    if (entry.disposed) return;

    entry.lastDigest = digest;
    entry.value.set(view);
    if (!prevStatus.ready || prevStatus.error !== undefined) {
      entry.status.set({ ready: true });
    }
  }

  /** Defines a projection for as long as the calling app stays loaded. Names are the app's own. */
  define<T>(name: string, projection: Projection<T>): () => void {
    const id = `${this.ctx.fiber.name}/${name}`;
    return this.ctx.effect(() => {
      if (this.entries.has(id)) throw new ProjectionError(`${id} is defined already`);
      this.entries.set(id, { projection: projection as Projection<unknown>, value: undefined });
      return () => this.entries.delete(id);
    }, `projections.define(${id})`);
  }

  /** The projection's value, folded from the records now when it is not kept. */
  value<T>(name: string): Promise<T> {
    const id = `${this.ctx.fiber.name}/${name}`;
    const entry = this.entries.get(id);
    if (!entry) return Promise.reject(new ProjectionError(`${id} is not defined`));
    if (!entry.value) {
      const store = this.ctx.get("store");
      if (!store) return Promise.reject(new ProjectionError("no store service"));
      const folding = store.query(entry.projection.query).then((held) => entry.projection.fold(held));
      folding.catch(() => {
        if (entry.value === folding) entry.value = undefined;
      });
      entry.value = folding;
    }
    return entry.value as Promise<T>;
  }

  /** Forgets the kept value; the next `value` folds again. */
  refresh(name: string): void {
    const entry = this.entries.get(`${this.ctx.fiber.name}/${name}`);
    if (entry) entry.value = undefined;
  }
}
