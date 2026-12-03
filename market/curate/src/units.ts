import {
  type CityView,
  calendarOf,
  compareCid,
  type DecisionBody,
  Decisions,
  draftMap,
  Edits,
  EMPTY_PATHS,
  type EventBody,
  type EventRecords,
  Events,
  entriesOf,
  type FoldDraft,
  type FormsUnitView,
  formsUnit,
  type Happening,
  type HeldRecord,
  HostLists,
  type HostsBody,
  IntakeGrants,
  type Item,
  isReading,
  Joins,
  LINK_TYPE,
  latest,
  type Paths,
  type RealRecord,
  Reviews,
  retractPath,
  retractRecordsAtPath,
  Seen,
  type SeenBody,
  type SelfCheckinBody,
  SelfCheckins,
  Trash,
  type TrashBody,
  type Unit,
  type V02Archive,
  type V02Held,
  VisitorPolicy,
  v02ArchiveOf,
  visitorsAllowed,
} from "@pol/app-kit";
import { Places } from "./records.ts";

interface PathHeader {
  readonly by: string;
  readonly type: string;
  readonly key: string;
}

interface HistoryEntry<T> {
  readonly header: PathHeader;
  readonly item: Item<T>;
}

type CurateEntry =
  | { readonly tag: "v02"; readonly held: V02Held }
  | { readonly tag: "event"; readonly item: Item<EventBody> }
  | { readonly tag: "join"; readonly item: Item<object> }
  | { readonly tag: "seen"; readonly item: Item<SeenBody> }
  | { readonly tag: "checkin"; readonly item: Item<SelfCheckinBody> }
  | { readonly tag: "decision"; readonly item: Item<DecisionBody> }
  | { readonly tag: "review"; readonly item: Item<{ readonly ok: boolean; readonly why?: string }> }
  | { readonly tag: "edit"; readonly item: Item<EventBody> }
  | { readonly tag: "hosts"; readonly item: Item<HostsBody> }
  | { readonly tag: "trash"; readonly item: Item<TrashBody> }
  | { readonly tag: "grant"; readonly item: Item<{ on: boolean; key?: string }> }
  | { readonly tag: "policy"; readonly item: Item<{ allowVisitors: boolean }> }
  | { readonly tag: "places"; readonly item: Item<{ readonly places: readonly string[] }> };

interface CurateHistoryState {
  readonly reviewHistory: ReadonlyMap<string, HistoryEntry<{ readonly ok: boolean; readonly why?: string }>>;
  readonly trashHistory: ReadonlyMap<string, HistoryEntry<TrashBody>>;
}

interface CurateSlice {
  readonly events: readonly Item<EventBody>[];
  readonly joins: readonly Item<object>[];
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly hostLists: readonly Item<{ readonly hosts: readonly string[] }>[];
  readonly trash: readonly Item<{ readonly on: boolean }>[];
  readonly places: readonly Item<{ readonly places: readonly string[] }>[];
  readonly v02: V02Archive;
  readonly allowVisitors: (city: CityView) => boolean;
  readonly calendar: (city: CityView, verifiedHostSince?: ReadonlyMap<string, number>) => readonly Happening[];
}

interface CurateHistorySlice {
  readonly reviewLog: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly trashLog: readonly Item<{ readonly on: boolean }>[];
}

const EMPTY_HISTORY_STATE: CurateHistoryState = {
  reviewHistory: new Map(),
  trashHistory: new Map(),
};

const newest = <T>(a: Item<T>, b: Item<T>): number => b.at - a.at || compareCid(b.cid, a.cid);

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type === "sola/auto" || type === LINK_TYPE;
}

function toV02Held(record: HeldRecord): V02Held {
  const { header, body } = record;
  return {
    cid: record.cid.toString(),
    header: {
      type: header.type,
      by: header.by,
      ...(header.to === undefined ? {} : { to: header.to }),
      key: header.key,
      at: Number(header.at),
    },
    body,
  };
}

function decodeCurateRecord(record: HeldRecord, city: string): CurateEntry | undefined {
  const { by, type, key } = record.header;
  if (by === city && (type === LINK_TYPE || isReading({ by, body: record.body }, city))) {
    return { tag: "v02", held: toV02Held(record) };
  }
  switch (type) {
    case Events.type: {
      const item = Events.parse(record);
      return item ? { tag: "event", item } : undefined;
    }
    case Joins.type: {
      const item = Joins.parse(record);
      return item ? { tag: "join", item } : undefined;
    }
    case Seen.type: {
      const item = Seen.parse(record);
      return item ? { tag: "seen", item } : undefined;
    }
    case SelfCheckins.type: {
      const item = SelfCheckins.parse(record);
      return item ? { tag: "checkin", item } : undefined;
    }
    case Decisions.type: {
      const item = Decisions.parse(record);
      return item ? { tag: "decision", item } : undefined;
    }
    case Reviews.type: {
      const item = Reviews.parse(record);
      return item ? { tag: "review", item } : undefined;
    }
    case Edits.type: {
      const item = Edits.parse(record);
      return item ? { tag: "edit", item } : undefined;
    }
    case HostLists.type: {
      const item = HostLists.parse(record);
      return item ? { tag: "hosts", item } : undefined;
    }
    case Trash.type: {
      const item = Trash.parse(record);
      return item ? { tag: "trash", item } : undefined;
    }
    case IntakeGrants.type: {
      const item = IntakeGrants.parse(record);
      return item ? { tag: "grant", item } : undefined;
    }
    case VisitorPolicy.type: {
      if (key === "policy") {
        const item = VisitorPolicy.parse(record);
        return item ? { tag: "policy", item } : undefined;
      }
      if (key === "list") {
        const item = Places.parse(record);
        return item ? { tag: "places", item } : undefined;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function addHistory<T>(
  map: ReadonlyMap<string, HistoryEntry<T>>,
  record: HeldRecord,
  parse: (held: HeldRecord) => Item<T> | undefined,
  draft?: FoldDraft,
): ReadonlyMap<string, HistoryEntry<T>> {
  const item = parse(record);
  if (!item) return map;
  const prev = map.get(item.cid);
  if (prev !== undefined && prev.item.pending === item.pending) return map;
  const next = draftMap(map, draft);
  next.set(item.cid, {
    header: { by: record.header.by, type: record.header.type, key: record.header.key },
    item,
  });
  return next;
}

/** Pure order-invariant `Paths` fold unit for curate's city records, eligible for OPFS pre-WASM checkpoints. */
export function curateUnit(city: string): Unit<Paths<CurateEntry>, CurateSlice> {
  return {
    key: "curate.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: Reviews.type, all: true },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: LINK_TYPE },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 3,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => decodeCurateRecord(r, city), draft);
    },
    retract: retractPath,
    view(state): CurateSlice {
      const sorted = entriesOf(state)
        .slice()
        .sort((a, b) => b.at - a.at || a.rawCid.compare(b.rawCid));
      const v02Held: V02Held[] = [];
      const rawEvents: Item<EventBody>[] = [];
      const rawJoins: Item<object>[] = [];
      const seen: Item<SeenBody>[] = [];
      const selfCheckins: Item<SelfCheckinBody>[] = [];
      const rawDecisions: Item<DecisionBody>[] = [];
      const reviews: Item<{ readonly ok: boolean; readonly why?: string }>[] = [];
      const edits: Item<EventBody>[] = [];
      const rawHosts: Item<HostsBody>[] = [];
      const rawTrash: Item<TrashBody>[] = [];
      const grants: Item<{ on: boolean; key?: string }>[] = [];
      const policies: Item<{ allowVisitors: boolean }>[] = [];
      const places: Item<{ readonly places: readonly string[] }>[] = [];

      for (const { value } of sorted) {
        switch (value.tag) {
          case "v02":
            v02Held.push(value.held);
            break;
          case "event":
            rawEvents.push(value.item);
            break;
          case "join":
            rawJoins.push(value.item);
            break;
          case "seen":
            seen.push(value.item);
            break;
          case "checkin":
            selfCheckins.push(value.item);
            break;
          case "decision":
            rawDecisions.push(value.item);
            break;
          case "review":
            reviews.push(value.item);
            break;
          case "edit":
            edits.push(value.item);
            break;
          case "hosts":
            rawHosts.push(value.item);
            break;
          case "trash":
            rawTrash.push(value.item);
            break;
          case "grant":
            grants.push(value.item);
            break;
          case "policy":
            policies.push(value.item);
            break;
          case "places":
            places.push(value.item);
            break;
        }
      }

      const realByType = new Map<string, readonly RealRecord[]>([[Events.type, rawEvents]]);
      const v02 = v02ArchiveOf(v02Held, realByType, city);
      const r: EventRecords = {
        v02,
        events: v02.with(Events, rawEvents),
        joins: v02.with(Joins, rawJoins),
        seen,
        selfCheckins,
        decisions: v02.with(Decisions, rawDecisions),
        reviews,
        edits,
        hosts: v02.with(HostLists, rawHosts),
        trash: v02.with(Trash, rawTrash),
        grants,
        policies,
      };

      return {
        events: r.events,
        joins: r.joins,
        reviews: r.reviews,
        hostLists: r.hosts,
        trash: r.trash,
        places,
        v02,
        allowVisitors: (view) => visitorsAllowed(view, r.policies),
        calendar: (view, verifiedHostSince) =>
          calendarOf(view, r, { keepBinned: true, ...(verifiedHostSince ? { verifiedHostSince } : {}) }),
      };
    },
  };
}

/** Pure order-invariant history fold unit for curate's full review and trash audit log (`all: true`). */
export function curateLogUnit(city: string): Unit<CurateHistoryState, CurateHistorySlice> {
  return {
    key: "curate.history",
    reads: [
      { to: city, type: Reviews.type, all: true },
      { to: city, type: Trash.type, all: true },
    ],
    version: 1,
    init: () => EMPTY_HISTORY_STATE,
    apply(state, record, draft) {
      if (record.header.to !== city) return state;
      const nextReview =
        record.header.type === Reviews.type ? addHistory(state.reviewHistory, record, Reviews.parse, draft) : state.reviewHistory;
      const nextTrash = record.header.type === Trash.type ? addHistory(state.trashHistory, record, Trash.parse, draft) : state.trashHistory;
      if (nextReview === state.reviewHistory && nextTrash === state.trashHistory) return state;
      return { reviewHistory: nextReview, trashHistory: nextTrash };
    },
    retract(state, path, draft) {
      const nextReview = path.type === Reviews.type ? retractRecordsAtPath(state.reviewHistory, path, draft) : state.reviewHistory;
      const nextTrash = path.type === Trash.type ? retractRecordsAtPath(state.trashHistory, path, draft) : state.trashHistory;
      if (nextReview === state.reviewHistory && nextTrash === state.trashHistory) return state;
      return { reviewHistory: nextReview, trashHistory: nextTrash };
    },
    view(state): CurateHistorySlice {
      return {
        reviewLog: [...state.reviewHistory.values()].map((entry) => entry.item).sort(newest),
        trashLog: [...state.trashHistory.values()].map((entry) => entry.item).sort(newest),
      };
    },
  };
}

/** Pure order-invariant fold unit over city `form/*` records reviewed in `curate`. */
export function curateFormsUnit(city: string): Unit<Paths<HeldRecord>, FormsUnitView> {
  return formsUnit(city, "curate.forms");
}
