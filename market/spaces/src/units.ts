import {
  type CityView,
  calendarOf,
  type DecisionBody,
  Decisions,
  Edits,
  EMPTY_PATHS,
  type EventBody,
  type EventRecords,
  Events,
  entriesOf,
  type FormsUnitView,
  foldSpaces,
  formsUnit,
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
  Seen,
  type SeenBody,
  type SelfCheckinBody,
  SelfCheckins,
  type SpaceHoldBody,
  SpaceHolds,
  type SpaceItemBody,
  SpaceItems,
  SpacePlaces,
  type SpacePlacesBody,
  type SpaceReviewBody,
  SpaceReviews,
  type SpaceSlice,
  Trash,
  type TrashBody,
  type Unit,
  type V02Held,
  VisitorPolicy,
  v02ArchiveOf,
} from "@pol/app-kit";

type SpacesEntry =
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
  | { readonly tag: "places"; readonly item: Item<SpacePlacesBody> }
  | { readonly tag: "spaceItem"; readonly item: Item<SpaceItemBody> }
  | { readonly tag: "spaceHold"; readonly item: Item<SpaceHoldBody> }
  | { readonly tag: "spaceReview"; readonly item: Item<SpaceReviewBody> };

function isRelevant(type: string): boolean {
  return type.startsWith("space/") || type.startsWith("ev/") || type === "sola/auto" || type === LINK_TYPE;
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

function decodeSpaceRecord(record: HeldRecord, city: string): SpacesEntry | undefined {
  const { by, type, key } = record.header;
  if (by === city && (type === LINK_TYPE || isReading({ by, body: record.body }, city))) {
    return { tag: "v02", held: toV02Held(record) };
  }
  switch (type) {
    case SpaceItems.type: {
      const item = SpaceItems.parse(record);
      return item ? { tag: "spaceItem", item } : undefined;
    }
    case SpaceHolds.type: {
      const item = SpaceHolds.parse(record);
      return item ? { tag: "spaceHold", item } : undefined;
    }
    case SpaceReviews.type: {
      const item = SpaceReviews.parse(record);
      return item ? { tag: "spaceReview", item } : undefined;
    }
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
        const item = SpacePlaces.parse(record);
        return item ? { tag: "places", item } : undefined;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** Pure order-invariant fold unit for a city's spaces and schedule holds. */
export function spacesUnit(city: string): Unit<Paths<SpacesEntry>, SpaceSlice> {
  return {
    key: "spaces.records",
    reads: [
      { to: city, type: "space/*" },
      { to: city, type: "ev/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: LINK_TYPE },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isRelevant(rec.header.type)) return state;
      return latest(state, rec, (r) => decodeSpaceRecord(r, city), draft);
    },
    retract: retractPath,
    view(state): SpaceSlice {
      const sorted = entriesOf(state)
        .slice()
        .sort((a, b) => b.at - a.at || a.rawCid.compare(b.rawCid));
      const v02Held: V02Held[] = [];
      const items: Item<SpaceItemBody>[] = [];
      const holds: Item<SpaceHoldBody>[] = [];
      const spaceReviews: Item<SpaceReviewBody>[] = [];
      const rawPlaces: Item<SpacePlacesBody>[] = [];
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

      for (const { value } of sorted) {
        switch (value.tag) {
          case "v02":
            v02Held.push(value.held);
            break;
          case "spaceItem":
            items.push(value.item);
            break;
          case "spaceHold":
            holds.push(value.item);
            break;
          case "spaceReview":
            spaceReviews.push(value.item);
            break;
          case "places":
            rawPlaces.push(value.item);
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
        }
      }

      const realByType = new Map<string, readonly RealRecord[]>([[Events.type, rawEvents]]);
      const v02 = v02ArchiveOf(v02Held, realByType, city);
      const placesList = v02.with(SpacePlaces, rawPlaces).filter((p) => p.key === "list");
      const events: EventRecords = {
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
        fold: (view: CityView) =>
          foldSpaces(view, {
            items,
            holds,
            reviews: spaceReviews,
            events: calendarOf(view, events),
            places: placesList,
          }),
      };
    },
  };
}

/** Pure order-invariant fold unit for screening form definitions, entries and reviews in `@pol-market/spaces`. */
export function spaceFormsUnit(city: string): Unit<Paths<HeldRecord>, FormsUnitView> {
  return formsUnit(city, "spaces.forms");
}
