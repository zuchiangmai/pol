// Typed declarative Pod table wrapper (`@pol/app-kit` `defineTable`).
//
// Pairs a record/row `Schema<T>` and named secondary range indexes with `ctx.pod`
// (`AppPod`), enforcing runtime schema validation on reads and writes, omitting
// unupgraded V0.2 stand-in readings from raw city-addressed `public` scans, and
// preserving snapshot array references across unchanged updates (`keepSame`).

import type { AppPod } from "@pol/contract/app";
import {
  type PodIndexDef,
  type PodIndexRange,
  type PodLiveSource,
  type PodPutInput,
  type PodRemoveInput,
  type PodRow,
  type PodTableQuery,
  type PodTableReach,
  type PodTableSpec,
  podRowCursor,
} from "@pol/contract/table";
import { isValueMap } from "@pol/zu";
import { keepSame } from "./keep.ts";
import { isReadingBody } from "./kinds/v02.ts";
import { malformed } from "./refusal.ts";
import type { Schema } from "./schema.ts";

export {
  type AppPod,
  type PodIndexDef,
  type PodIndexRange,
  type PodLiveSource,
  type PodPutInput,
  type PodRemoveInput,
  type PodRow,
  type PodTableInfo,
  type PodTableQuery,
  type PodTableReach,
  type PodTableSpec,
  podRowCursor,
} from "@pol/contract/table";

export interface TypedIndexRange<I extends string> extends Omit<PodIndexRange, "index"> {
  readonly index: I;
}

export interface TypedTableQuery<I extends string> extends Omit<PodTableQuery, "where"> {
  readonly where?: TypedIndexRange<I>;
}

export interface TableOptions<T, I extends string = never> {
  readonly type: string;
  readonly reach: PodTableReach;
  readonly schema: Schema<T>;
  readonly indexes?: Readonly<Record<I, PodIndexDef>>;
}

export interface Table<T, I extends string = never> {
  readonly type: string;
  readonly reach: PodTableReach;
  readonly spec: PodTableSpec;
  fits(body: unknown): body is T;
  cursor(row: PodRow<T>, index?: I): string;
  query(pod: AppPod, query?: TypedTableQuery<I>): Promise<PodRow<T>[]>;
  get(pod: AppPod, key: string, options?: { readonly by?: string; readonly to?: string }): Promise<PodRow<T> | undefined>;
  put(pod: AppPod, input: PodPutInput<T>): Promise<void>;
  remove(pod: AppPod, input: PodRemoveInput): Promise<void>;
  live(pod: AppPod, query?: TypedTableQuery<I>): PodLiveSource<T>;
}

export function defineTable<T, I extends string = never>(options: TableOptions<T, I>): Table<T, I> {
  const { type, reach, schema, indexes } = options;
  const spec: PodTableSpec = {
    type,
    reach,
    ...(indexes !== undefined ? { indexes } : {}),
  };

  const narrowRow = (row: PodRow, targetCity: string | undefined): PodRow<T> | undefined => {
    if (!schema.is(row.body)) return undefined;
    if (reach === "public" && targetCity !== undefined && row.by === targetCity && isReadingBody(row.body)) {
      return undefined;
    }
    return {
      key: row.key,
      by: row.by,
      to: row.to,
      at: row.at,
      cid: row.cid,
      pending: row.pending,
      body: row.body,
    };
  };

  const narrowList = (rows: readonly PodRow[], targetCity: string | undefined): PodRow<T>[] => {
    const out: PodRow<T>[] = [];
    for (const r of rows) {
      const parsed = narrowRow(r, targetCity);
      if (parsed) out.push(parsed);
    }
    return out;
  };

  return {
    type,
    reach,
    spec,
    fits: (body): body is T => schema.is(body),
    cursor: (row, index) => {
      if (!isValueMap(row.body)) return "";
      const rawRow: PodRow = {
        key: row.key,
        by: row.by,
        to: row.to,
        at: row.at,
        cid: row.cid,
        pending: row.pending,
        body: row.body,
      };
      const def = index !== undefined && indexes ? indexes[index] : undefined;
      return podRowCursor(rawRow, def);
    },
    async query(pod, q = {}) {
      const raw = await pod.query(spec, q);
      return narrowList(raw, q.to);
    },
    async get(pod, key, opts = {}) {
      const raw = await pod.get(spec, key, opts);
      return raw ? narrowRow(raw, opts.to) : undefined;
    },
    async put(pod, input) {
      if (!schema.is(input.body) || !isValueMap(input.body)) throw malformed(`not a ${type} body`);
      await pod.put(spec, {
        key: input.key,
        body: input.body,
        ...(input.to !== undefined ? { to: input.to } : {}),
        ...(input.at !== undefined ? { at: input.at } : {}),
        ...(input.confirmed !== undefined ? { confirmed: input.confirmed } : {}),
      });
    },
    async remove(pod, input) {
      await pod.remove(spec, input);
    },
    live(pod, q = {}) {
      const rawLive = pod.live(spec, q);
      let cachedRaw: readonly PodRow[] | undefined;
      let cachedOut: readonly PodRow<T>[] = [];
      const readNarrowed = (): readonly PodRow<T>[] => {
        const snap = rawLive.getSnapshot();
        if (snap === cachedRaw) return cachedOut;
        cachedRaw = snap;
        cachedOut = keepSame(cachedOut, narrowList(snap, q.to));
        return cachedOut;
      };
      return {
        getSnapshot: readNarrowed,
        subscribe: (listener) => rawLive.subscribe(listener),
        status: rawLive.status,
        ready: () => rawLive.ready(),
        dispose: () => rawLive.dispose(),
      };
    },
  };
}
