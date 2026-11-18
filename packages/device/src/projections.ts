// Projections (ARCHITECTURE.md "记录"; zumind 0024): a view is records folded
// into a value. `ctx.projections` keeps each projection's last value and
// folds again when a record of its kind changes on this device (written here,
// or arrived from the host), or when asked to.

import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import { type Context, Service } from "cordis";
import type { HeldRecord, RecordQuery } from "./records.ts";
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

interface Entry {
  readonly projection: Projection<unknown>;
  value: Promise<unknown> | undefined;
}

export class ProjectionService extends Service implements AppFacing {
  static readonly about = { title: "投影", summary: "把记录折成应用要的视图", version: VERSION };

  static readonly inject = ["store"];

  readonly [appSurface] = ["define", "value", "refresh"];
  private readonly entries = new Map<string, Entry>();

  constructor(ctx: Context) {
    super(ctx, "projections");
    ctx.on("store/changed", (header) => {
      for (const entry of this.entries.values()) {
        if (covers(entry.projection.query, header.type, header.to)) entry.value = undefined;
      }
    });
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
      // A fold that fails is not kept, so the next call tries again.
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

function covers(q: RecordQuery, type: string, to: string | undefined): boolean {
  if (q.to !== undefined && q.to !== to) return false;
  if (q.type === undefined) return true;
  return q.type.endsWith("*") ? type.startsWith(q.type.slice(0, -1)) : q.type === type;
}
