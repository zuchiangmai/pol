import {
  type CapabilityProof,
  type CityView,
  calendarOf,
  type DecisionBody,
  Decisions,
  Edits,
  EMPTY_PATHS,
  type EventBody,
  EventCapabilities,
  type EventCapabilityBody,
  type EventRecords,
  Events,
  entriesOf,
  type FoldedSpaces,
  type FormsUnitView,
  foldSpaces,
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
  PROOF_TYPES,
  proofOf,
  type RealRecord,
  Reviews,
  retractPath,
  type SeasonPickBody,
  SeasonPicks,
  Seen,
  type SeenBody,
  type SelfCheckinBody,
  SelfCheckins,
  type SourceAccountBody,
  SourceAccounts,
  type SpaceHoldBody,
  SpaceHolds,
  type SpaceItemBody,
  SpaceItems,
  SpacePlaces,
  type SpacePlacesBody,
  type SpaceReviewBody,
  SpaceReviews,
  Trash,
  type TrashBody,
  type Unit,
  uncheckedOf,
  type V02Held,
  VisitorPolicy,
  v02ArchiveOf,
  visitorsAllowed,
} from "@pol/app-kit";
import { type Folded, fold } from "./fold.ts";

interface EventsSlice {
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly fold: (
    city: CityView,
    proofs?: ReadonlyMap<string, readonly CapabilityProof[]>,
    verifiedHostSince?: ReadonlyMap<string, number>,
  ) => Folded;
  readonly calendar: (city: CityView, verifiedHostSince?: ReadonlyMap<string, number>) => readonly Happening[];
  readonly unchecked: (city: CityView) => ReadonlyMap<string, ReadonlySet<string>>;
  readonly spaces: (city: CityView, verifiedHostSince?: ReadonlyMap<string, number>) => FoldedSpaces;
  readonly allowVisitors: (city: CityView) => boolean;
  readonly hereEvent: (ref: string) => string;
  readonly spacePlaces: readonly Item<SpacePlacesBody>[];
}

type EventsEntry =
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
  | { readonly tag: "account"; readonly item: Item<SourceAccountBody> }
  | { readonly tag: "policy"; readonly item: Item<{ allowVisitors: boolean }> }
  | { readonly tag: "places"; readonly item: Item<SpacePlacesBody> }
  | { readonly tag: "spaceItem"; readonly item: Item<SpaceItemBody> }
  | { readonly tag: "spaceHold"; readonly item: Item<SpaceHoldBody> }
  | { readonly tag: "spaceReview"; readonly item: Item<SpaceReviewBody> }
  | { readonly tag: "capability"; readonly item: Item<EventCapabilityBody> }
  | { readonly tag: "season"; readonly item: Item<SeasonPickBody> };

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type.startsWith("space/") || type === "sola/auto" || type === SourceAccounts.type || type === LINK_TYPE;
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

function decodeEventsRecord(record: HeldRecord, city: string): EventsEntry | undefined {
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
    case SourceAccounts.type: {
      const item = SourceAccounts.parse(record);
      return item ? { tag: "account", item } : undefined;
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
    case EventCapabilities.type: {
      const item = EventCapabilities.parse(record);
      return item ? { tag: "capability", item } : undefined;
    }
    case SeasonPicks.type: {
      const item = SeasonPicks.parse(record);
      return item ? { tag: "season", item } : undefined;
    }
    default:
      return undefined;
  }
}

/** Pure order-invariant fold unit for events' city records. */
export function eventsUnit(city: string): Unit<Paths<EventsEntry>, EventsSlice> {
  return {
    key: "events.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "space/*" },
      { to: city, type: "sola/auto" },
      { to: city, type: SourceAccounts.type },
      { to: city, by: city, type: LINK_TYPE },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 3,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => decodeEventsRecord(r, city), draft);
    },
    retract: retractPath,
    view(state): EventsSlice {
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
      const accounts: Item<SourceAccountBody>[] = [];
      const policies: Item<{ allowVisitors: boolean }>[] = [];
      const rawPlaces: Item<SpacePlacesBody>[] = [];
      const spaceItems: Item<SpaceItemBody>[] = [];
      const spaceHolds: Item<SpaceHoldBody>[] = [];
      const spaceReviews: Item<SpaceReviewBody>[] = [];
      const capabilities: Item<EventCapabilityBody>[] = [];
      const picks: Item<SeasonPickBody>[] = [];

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
          case "account":
            accounts.push(value.item);
            break;
          case "policy":
            policies.push(value.item);
            break;
          case "places":
            rawPlaces.push(value.item);
            break;
          case "spaceItem":
            spaceItems.push(value.item);
            break;
          case "spaceHold":
            spaceHolds.push(value.item);
            break;
          case "spaceReview":
            spaceReviews.push(value.item);
            break;
          case "capability":
            capabilities.push(value.item);
            break;
          case "season":
            picks.push(value.item);
            break;
        }
      }

      const realByType = new Map<string, readonly RealRecord[]>([[Events.type, rawEvents]]);
      const v02 = v02ArchiveOf(v02Held, realByType, city);
      const decisions = v02.with(Decisions, rawDecisions);
      const r: EventRecords = {
        v02,
        events: v02.with(Events, rawEvents),
        joins: v02.with(Joins, rawJoins),
        seen,
        selfCheckins,
        decisions,
        reviews,
        edits,
        hosts: v02.with(HostLists, rawHosts),
        trash: v02.with(Trash, rawTrash),
        grants,
        accounts,
        policies,
      };
      const spacePlaces = v02.with(SpacePlaces, rawPlaces).filter((p) => p.key === "list");

      return {
        reviews: r.reviews,
        allowVisitors: (view) => visitorsAllowed(view, r.policies),
        hereEvent: (eventRef) => v02.here(eventRef),
        spacePlaces,
        calendar: (view, verifiedHostSince) => calendarOf(view, r, verifiedHostSince ? { verifiedHostSince } : undefined),
        unchecked: (view) => uncheckedOf(view, r),
        fold: (view, proofs, verifiedHostSince) =>
          fold(view, {
            events: r.events,
            edits: r.edits,
            hosts: r.hosts,
            joins: r.joins,
            decisions,
            seen: r.seen,
            selfCheckins: r.selfCheckins,
            reviews: r.reviews,
            trash: r.trash,
            links: v02.links,
            listedBefore: (event) => v02.listedBefore(event),
            grants: r.grants,
            accounts,
            allowVisitors: visitorsAllowed(view, r.policies),
            ...(verifiedHostSince ? { verifiedHostSince } : {}),
            was: (at) => v02.was(at),
            capabilities,
            picks,
            ...(proofs === undefined ? {} : { proofs }),
          }),
        spaces: (view, verifiedHostSince) =>
          foldSpaces(view, {
            items: spaceItems,
            holds: spaceHolds,
            reviews: spaceReviews,
            places: spacePlaces,
            events: calendarOf(view, r, verifiedHostSince ? { verifiedHostSince } : undefined),
          }),
      };
    },
  };
}

const PROOF_SET: ReadonlySet<string> = new Set(PROOF_TYPES);

const byProof = (a: CapabilityProof, b: CapabilityProof): number =>
  a.capability.localeCompare(b.capability) || (a.by < b.by ? -1 : a.by > b.by ? 1 : 0) || a.at - b.at;

/**
 * What the live room's records in the city prove was used for each event (D4): a thought or a report. Each path keeps its
 * newest record, so one taken back proves nothing.
 */
export function eventsProofUnit(city: string): Unit<Paths<CapabilityProof>, ReadonlyMap<string, readonly CapabilityProof[]>> {
  return {
    key: "events.proofs",
    reads: PROOF_TYPES.map((type) => ({ to: city, type })),
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      const { to, type, by, at } = record.header;
      if (to !== city || !PROOF_SET.has(type)) return state;
      return latest(
        state,
        record,
        (r) => {
          const proof = proofOf(type, r.body);
          return proof && { ...proof, by, at: Number(at) };
        },
        draft,
      );
    },
    retract: retractPath,
    view(state) {
      const out = new Map<string, CapabilityProof[]>();
      for (const { value } of entriesOf(state)) {
        const list = out.get(value.event);
        if (list) list.push(value);
        else out.set(value.event, [value]);
      }
      for (const list of out.values()) list.sort(byProof);
      return out;
    },
  };
}

/** Pure order-invariant fold unit over city `form/*` records consumed by `events`. */
export function eventFormsUnit(city: string): Unit<Paths<HeldRecord>, FormsUnitView> {
  return formsUnit(city, "events.forms");
}
