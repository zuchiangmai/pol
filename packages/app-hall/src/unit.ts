// Pure projection unit for @pol/app-hall: incrementally folds every local record on this device into counts by city,
// counts by author, pending count, referenced blob CIDs, and the person's newest signed records. Its state is kept by
// path, so a record that settles or is replaced retracts its one path instead of folding everything again; a batch
// copies the table once (FoldDraft); and the view counts in one pass without sorting every record.

import { compareCid, draftMap, foldDraft, type RecordPath, type Unit } from "@pol/contract/projection";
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
  /** The newest `limit` records `did` signed, newest first (`at` descending, then binary CID descending). */
  signed(did: string, limit: number): HallSigned[];
}

/** The records held, by path `(by, type, key)`, each path's records by id. */
export type HallFoldState = ReadonlyMap<string, ReadonlyMap<string, HallRecordEntry>>;

const EMPTY_STATE: HallFoldState = new Map();
const EMPTY_PATH: ReadonlyMap<string, HallRecordEntry> = new Map();

const pathOf = (p: RecordPath): string => `${p.by}\u0000${p.type}\u0000${p.key}`;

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

function newestBy(state: HallFoldState, did: string, limit: number): HallSigned[] {
  if (did === "" || limit <= 0) return [];
  const mine: HallRecordEntry[] = [];
  for (const at of state.values()) for (const e of at.values()) if (e.by === did) mine.push(e);
  return mine
    .sort((a, b) => b.at - a.at || compareCid(b.id, a.id))
    .slice(0, limit)
    .map((e) => ({ type: e.type, at: e.at }));
}

function viewOf(state: HallFoldState): HallFoldView {
  const byCity = new Map<string, number>();
  const byAuthorCount = new Map<string, number>();
  const blobCids = new Set<string>();
  let total = 0;
  let pending = 0;
  for (const at of state.values()) {
    for (const e of at.values()) {
      total += 1;
      if (e.to !== undefined) byCity.set(e.to, (byCity.get(e.to) ?? 0) + 1);
      byAuthorCount.set(e.by, (byAuthorCount.get(e.by) ?? 0) + 1);
      if (e.pending) pending += 1;
      for (const cid of e.blobCids) blobCids.add(cid);
    }
  }
  return { total, pending, byCity, byAuthorCount, blobCids, signed: (did, limit) => newestBy(state, did, limit) };
}

/** Extracts the newest `limit` signed entries authored by `did` from a folded hall view. */
export function signedBy(view: HallFoldView, did: string, limit: number): HallSigned[] {
  return view.signed(did, limit);
}

/** Pure order-invariant fold unit over all local records held on this device. */
export function hallRecordsUnit(): Unit<HallFoldState, HallFoldView> {
  return {
    key: "app-hall.records",
    reads: [{ all: true }],
    version: 2,
    localOnly: true,
    init: () => EMPTY_STATE,
    apply(state, record, draft) {
      const id = recordId(record);
      const pending = record.pending === true;
      const path = pathOf(record.header);
      const held = state.get(path);
      const prev = held?.get(id);
      if (prev !== undefined && prev.pending === pending) return state;
      const records = draftMap(held ?? EMPTY_PATH, draft);
      records.set(id, prev !== undefined ? { ...prev, pending } : entryOf(record, id));
      const next = draftMap(state, draft);
      next.set(path, records);
      return next;
    },
    retract(state, path, draft) {
      const id = pathOf(path);
      if (!state.has(id)) return state;
      const next = draftMap(state, draft);
      next.delete(id);
      return next;
    },
    view: viewOf,
  };
}

/** Folds a batch of local records directly through `hallRecordsUnit()` (fallback when projections is absent). */
export function foldHallRecords(records: readonly HeldRecord[]): HallFoldView {
  const unit = hallRecordsUnit();
  const draft = foldDraft();
  let state = unit.init();
  for (const record of records) state = unit.apply(state, record, draft);
  return unit.view(state);
}
