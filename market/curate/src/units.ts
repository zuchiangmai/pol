import {
  type CityView,
  calendarOf,
  compareCid,
  draftMap,
  EMPTY_PATHS,
  type EventBody,
  entriesOf,
  eventRecordsOf,
  type FoldDraft,
  type FormsUnitView,
  formsUnit,
  type Happening,
  type HeldRecord,
  heldByType,
  type Item,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  retractRecordsAtPath,
  Trash,
  type Unit,
  type V02Archive,
  v02FromHeld,
  visitorsAllowed,
} from "@pol/app-kit";
import { Places } from "./records.ts";

interface CurateState {
  readonly latest: Paths<HeldRecord>;
  readonly reviewHistory: ReadonlyMap<string, HeldRecord>;
  readonly trashHistory: ReadonlyMap<string, HeldRecord>;
}

interface CurateSlice {
  readonly events: readonly Item<EventBody>[];
  readonly joins: readonly Item<object>[];
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly reviewLog: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly hostLists: readonly Item<{ readonly hosts: readonly string[] }>[];
  readonly trash: readonly Item<{ readonly on: boolean }>[];
  readonly trashLog: readonly Item<{ readonly on: boolean }>[];
  readonly places: readonly Item<{ readonly places: readonly string[] }>[];
  readonly v02: V02Archive;
  readonly allowVisitors: (city: CityView) => boolean;
  readonly calendar: (city: CityView, verifiedHostSince?: ReadonlyMap<string, number>) => readonly Happening[];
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

function addHistory(map: ReadonlyMap<string, HeldRecord>, record: HeldRecord, draft?: FoldDraft): ReadonlyMap<string, HeldRecord> {
  const key = record.cid.toString();
  const prev = map.get(key);
  if (prev !== undefined && prev.pending === record.pending) return map;
  const next = draftMap(map, draft);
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
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      const nextLatest = latest(state.latest, record, (r) => r, draft);
      const nextReview = record.header.type === Reviews.type ? addHistory(state.reviewHistory, record, draft) : state.reviewHistory;
      const nextTrash = record.header.type === Trash.type ? addHistory(state.trashHistory, record, draft) : state.trashHistory;
      if (nextLatest === state.latest && nextReview === state.reviewHistory && nextTrash === state.trashHistory) return state;
      return { latest: nextLatest, reviewHistory: nextReview, trashHistory: nextTrash };
    },
    retract(state, path, draft) {
      const nextLatest = retractPath(state.latest, path, draft);
      const nextReview = path.type === Reviews.type ? retractRecordsAtPath(state.reviewHistory, path, draft) : state.reviewHistory;
      const nextTrash = path.type === Trash.type ? retractRecordsAtPath(state.trashHistory, path, draft) : state.trashHistory;
      if (nextLatest === state.latest && nextReview === state.reviewHistory && nextTrash === state.trashHistory) return state;
      return { latest: nextLatest, reviewHistory: nextReview, trashHistory: nextTrash };
    },
    view(state): CurateSlice {
      const all = entriesOf(state.latest).map((e) => e.value);
      const byType = heldByType(all);
      const v02 = v02FromHeld(all, city);
      const r = eventRecordsOf(all, city, v02, byType);
      const places = parseHeld(byType.get(Places.type) ?? [], Places, city).filter((p) => p.key === "list");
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
      return {
        events: r.events,
        joins: r.joins,
        reviews: r.reviews,
        reviewLog,
        hostLists: r.hosts,
        trash: r.trash,
        trashLog,
        places,
        v02,
        allowVisitors: (view) => visitorsAllowed(view, r.policies),
        calendar: (view, verifiedHostSince) =>
          calendarOf(view, r, { keepBinned: true, ...(verifiedHostSince ? { verifiedHostSince } : {}) }),
      };
    },
  };
}

/** Pure order-invariant fold unit over city `form/*` records reviewed in `curate`. */
export function curateFormsUnit(city: string): Unit<Paths<HeldRecord>, FormsUnitView> {
  return formsUnit(city, "curate.forms");
}
