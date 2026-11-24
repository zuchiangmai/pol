// Pure projection unit for @pol/app-hall: incrementally folds every local record on this device into counts by city,
// counts by author, pending count, referenced blob CIDs, and signed entries sorted newest first.

import { compareCid, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { findBlobRefs } from "@pol/zu";
import type { HallSigned } from "./model.ts";

export interface HallRecordEntry {
  readonly id: string;
  readonly by: string;
  readonly to: string | undefined;
  readonly type: string;
  readonly at: number;
  readonly pending: boolean;
  readonly blobCids: readonly string[];
}

export interface HallFoldView {
  readonly total: number;
  readonly pending: number;
  readonly byCity: ReadonlyMap<string, number>;
  readonly byAuthorCount: ReadonlyMap<string, number>;
  readonly blobCids: ReadonlySet<string>;
  /** All folded records, newest first (`at` descending, then binary CID descending). */
  readonly newest: readonly HallRecordEntry[];
}

export type HallFoldState = ReadonlyMap<string, HallRecordEntry>;

const EMPTY_STATE: HallFoldState = new Map();

function recordId(record: HeldRecord): string {
  return record.cid
    ? record.cid.toString()
    : `${record.header.by}\u0000${record.header.type}\u0000${record.header.key}\u0000${record.header.at}`;
}

function entryOf(record: HeldRecord, id: string): HallRecordEntry {
  const blobCids = record.body ? findBlobRefs(record.body).map((ref) => ref.ref.toString()) : [];
  return {
    id,
    by: record.header.by,
    to: record.header.to,
    type: record.header.type,
    at: Number(record.header.at),
    pending: record.pending === true,
    blobCids,
  };
}

function viewOf(state: HallFoldState): HallFoldView {
  const byCity = new Map<string, number>();
  const byAuthorCount = new Map<string, number>();
  const blobCids = new Set<string>();
  let pending = 0;
  const entries = [...state.values()].sort((a, b) => b.at - a.at || compareCid(b.id, a.id));
  for (const e of entries) {
    if (e.to !== undefined) byCity.set(e.to, (byCity.get(e.to) ?? 0) + 1);
    byAuthorCount.set(e.by, (byAuthorCount.get(e.by) ?? 0) + 1);
    if (e.pending) pending += 1;
    for (const cid of e.blobCids) blobCids.add(cid);
  }
  return { total: entries.length, pending, byCity, byAuthorCount, blobCids, newest: entries };
}

/** Extracts the newest `limit` signed entries authored by `did` from a folded hall view. */
export function signedBy(view: HallFoldView, did: string, limit: number): HallSigned[] {
  if (did === "") return [];
  const out: HallSigned[] = [];
  for (const e of view.newest) {
    if (e.by !== did) continue;
    out.push({ type: e.type, at: e.at });
    if (out.length >= limit) break;
  }
  return out;
}

/** Pure order-invariant fold unit over all local records held on this device. */
export function hallRecordsUnit(): Unit<HallFoldState, HallFoldView> {
  return {
    key: "app-hall.records",
    reads: [{ all: true }],
    version: 1,
    localOnly: true,
    init: () => EMPTY_STATE,
    apply(state, record) {
      const id = recordId(record);
      const pending = record.pending === true;
      const prev = state.get(id);
      if (prev !== undefined && prev.pending === pending) return state;
      const next = new Map(state);
      next.set(id, prev !== undefined ? { ...prev, pending } : entryOf(record, id));
      return next;
    },
    view: viewOf,
  };
}

/** Folds a batch of local records directly through `hallRecordsUnit()` (fallback when projections is absent). */
export function foldHallRecords(records: readonly HeldRecord[]): HallFoldView {
  const unit = hallRecordsUnit();
  let state = unit.init();
  for (const record of records) state = unit.apply(state, record);
  return unit.view(state);
}
