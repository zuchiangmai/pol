// Pure projection unit for 策展 (curate): folds current ev/*, sola/auto, v02/link
// plus full ev/review and ev/trash history into an order-invariant slice.

import {
  type CityView,
  calendar,
  compareCid,
  Edits,
  EMPTY_PATHS,
  type EventBody,
  Events,
  entriesOf,
  type Happening,
  type HeldRecord,
  HostLists,
  IntakeGrants,
  type Item,
  Joins,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  retractRecordsAtPath,
  Seen,
  Trash,
  type Unit,
  type V02Archive,
  v02FromHeld,
} from "@pol/app-kit";
import { Places } from "./records.ts";

export interface CurateState {
  readonly latest: Paths<HeldRecord>;
  readonly reviewHistory: ReadonlyMap<string, HeldRecord>;
  readonly trashHistory: ReadonlyMap<string, HeldRecord>;
}

export interface CurateSlice {
  readonly events: readonly Item<EventBody>[];
  readonly joins: readonly Item<object>[];
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly reviewLog: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly hostLists: readonly Item<{ readonly hosts: readonly string[] }>[];
  readonly trash: readonly Item<{ readonly on: boolean }>[];
  readonly trashLog: readonly Item<{ readonly on: boolean }>[];
  readonly places: readonly Item<{ readonly places: readonly string[] }>[];
  readonly v02: V02Archive;
  readonly calendar: (city: CityView) => readonly Happening[];
}

const EMPTY_STATE: CurateState = {
  latest: EMPTY_PATHS,
  reviewHistory: new Map(),
  trashHistory: new Map(),
};

const newest = <T>(a: Item<T>, b: Item<T>): number => b.at - a.at || compareCid(b.cid, a.cid);

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type === "sola/auto" || type === "v02/link";
}

function addHistory(map: ReadonlyMap<string, HeldRecord>, record: HeldRecord): ReadonlyMap<string, HeldRecord> {
  const key = record.cid.toString();
  const prev = map.get(key);
  if (prev !== undefined && prev.pending === record.pending) return map;
  const next = new Map(map);
  next.set(key, record);
  return next;
}

/** Pure order-invariant fold unit for curate's city records and review/trash history. */
export function curateUnit(city: string): Unit<CurateState, CurateSlice> {
  return {
    key: "curate.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: Reviews.type, all: true },
      { to: city, type: Trash.type, all: true },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 1,
    init: () => EMPTY_STATE,
    apply(state, record) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      const nextLatest = latest(state.latest, record, (r) => r);
      const nextReview = record.header.type === Reviews.type ? addHistory(state.reviewHistory, record) : state.reviewHistory;
      const nextTrash = record.header.type === Trash.type ? addHistory(state.trashHistory, record) : state.trashHistory;
      if (nextLatest === state.latest && nextReview === state.reviewHistory && nextTrash === state.trashHistory) return state;
      return { latest: nextLatest, reviewHistory: nextReview, trashHistory: nextTrash };
    },
    retract(state, path) {
      const nextLatest = retractPath(state.latest, path);
      const nextReview = path.type === Reviews.type ? retractRecordsAtPath(state.reviewHistory, path) : state.reviewHistory;
      const nextTrash = path.type === Trash.type ? retractRecordsAtPath(state.trashHistory, path) : state.trashHistory;
      if (nextLatest === state.latest && nextReview === state.reviewHistory && nextTrash === state.trashHistory) return state;
      return { latest: nextLatest, reviewHistory: nextReview, trashHistory: nextTrash };
    },
    view(state): CurateSlice {
      const all = entriesOf(state.latest).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const real = parseHeld(all, Events, city);
      const realJoins = parseHeld(all, Joins, city);
      const seen = parseHeld(all, Seen, city);
      const reviews = parseHeld(all, Reviews, city);
      const edits = parseHeld(all, Edits, city);
      const realHosts = parseHeld(all, HostLists, city);
      const realTrash = parseHeld(all, Trash, city);
      const grants = parseHeld(all, IntakeGrants, city);
      const places = parseHeld(all, Places, city).filter((p) => p.key === "list");
      const reviewLog = [...state.reviewHistory.values()]
        .map((h) => Reviews.parse(h))
        .filter((x): x is Item<{ readonly ok: boolean; readonly why?: string }> => x !== undefined)
        .sort(newest);
      const trashLog = v02
        .with(
          Trash,
          [...state.trashHistory.values()].map((h) => Trash.parse(h)).filter((x): x is Item<{ readonly on: boolean }> => x !== undefined),
        )
        .sort(newest);
      const events = v02.with(Events, real);
      const joins = v02.with(Joins, realJoins);
      const hostLists = v02.with(HostLists, realHosts);
      const trash = v02.with(Trash, realTrash);
      return {
        events,
        joins,
        reviews,
        reviewLog,
        hostLists,
        trash,
        trashLog,
        places,
        v02,
        calendar: (view) =>
          calendar(view, events, joins, seen, reviews, {
            edits,
            hosts: hostLists,
            trash,
            keepBinned: true,
            links: v02.links,
            listedBefore: (event) => v02.listedBefore(event),
            grants,
          }),
      };
    },
  };
}
