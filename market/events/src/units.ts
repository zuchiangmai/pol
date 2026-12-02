import {
  type CapabilityProof,
  type CityView,
  calendarOf,
  Decisions,
  EMPTY_PATHS,
  EventCapabilities,
  entriesOf,
  eventRecordsOf,
  type FoldedSpaces,
  type FormsUnitView,
  foldSpaces,
  formsUnit,
  type Happening,
  type HeldRecord,
  heldByType,
  type Item,
  latest,
  type Paths,
  PROOF_TYPES,
  parseHeld,
  proofOf,
  type RecordType,
  retractPath,
  SpaceHolds,
  SpaceItems,
  SpacePlaces,
  SpaceReviews,
  type Unit,
  uncheckedOf,
  v02FromHeld,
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
}

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type.startsWith("space/") || type === "sola/auto" || type === "v02/link";
}

/** Pure order-invariant fold unit for events' city records. */
export function eventsUnit(city: string): Unit<Paths<HeldRecord>, EventsSlice> {
  return {
    key: "events.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "space/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): EventsSlice {
      const all = entriesOf(state).map((e) => e.value);
      const byType = heldByType(all);
      const of = <T>(kind: RecordType<T>) => parseHeld(byType.get(kind.type) ?? [], kind, city);
      const v02 = v02FromHeld(all, city);
      const r = eventRecordsOf(all, city, v02, byType);
      const decisions = v02.with(Decisions, of(Decisions));
      const spaceItems = of(SpaceItems);
      const spaceHolds = of(SpaceHolds);
      const spaceReviews = of(SpaceReviews);
      const spacePlaces = v02.with(SpacePlaces, of(SpacePlaces)).filter((p) => p.key === "list");
      const capabilities = of(EventCapabilities);
      return {
        reviews: r.reviews,
        allowVisitors: (view) => visitorsAllowed(view, r.policies),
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
            allowVisitors: visitorsAllowed(view, r.policies),
            ...(verifiedHostSince ? { verifiedHostSince } : {}),
            was: (at) => v02.was(at),
            capabilities,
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
