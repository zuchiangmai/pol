import {
  type CityView,
  calendarOf,
  Decisions,
  EMPTY_PATHS,
  entriesOf,
  eventRecordsOf,
  type FoldedSpaces,
  type FormsUnitView,
  foldSpaces,
  formsUnit,
  type HeldRecord,
  heldByType,
  type Item,
  latest,
  type Paths,
  parseHeld,
  type RecordType,
  retractPath,
  SpaceHolds,
  SpaceItems,
  SpacePlaces,
  SpaceReviews,
  type Unit,
  v02FromHeld,
  visitorsAllowed,
} from "@pol/app-kit";
import { type Folded, fold } from "./fold.ts";

interface EventsSlice {
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly fold: (city: CityView, verifiedHostSince?: ReadonlyMap<string, number>) => Folded;
  readonly spaces: (city: CityView) => FoldedSpaces;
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
      return {
        reviews: r.reviews,
        allowVisitors: (view) => visitorsAllowed(view, r.policies),
        fold: (view, verifiedHostSince) =>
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
          }),
        spaces: (view) =>
          foldSpaces(view, {
            items: spaceItems,
            holds: spaceHolds,
            reviews: spaceReviews,
            places: spacePlaces,
            events: calendarOf(view, r),
          }),
      };
    },
  };
}

/** Pure order-invariant fold unit over city `form/*` records consumed by `events`. */
export function eventFormsUnit(city: string): Unit<Paths<HeldRecord>, FormsUnitView> {
  return formsUnit(city, "events.forms");
}
