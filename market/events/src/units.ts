// Pure projection unit for 活动 (events): folds ev/*, space/*, sola/auto, and
// city V0.2 readings into an order-invariant record slice ready for fold(city, ...).

import {
  type CityView,
  calendar,
  Decisions,
  Edits,
  EMPTY_PATHS,
  Events,
  entriesOf,
  type FoldedSpaces,
  foldSpaces,
  type HeldRecord,
  HostLists,
  IntakeGrants,
  Joins,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  Seen,
  SpaceHolds,
  SpaceItems,
  SpacePlaces,
  SpaceReviews,
  Trash,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { type Folded, fold } from "./fold.ts";

export interface EventsSlice {
  readonly fold: (city: CityView) => Folded;
  readonly spaces: (city: CityView) => FoldedSpaces;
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
    apply(state, record) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r);
    },
    retract: retractPath,
    view(state): EventsSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const events = v02.with(Events, parseHeld(all, Events, city));
      const edits = parseHeld(all, Edits, city);
      const hosts = v02.with(HostLists, parseHeld(all, HostLists, city));
      const joins = v02.with(Joins, parseHeld(all, Joins, city));
      const decisions = v02.with(Decisions, parseHeld(all, Decisions, city));
      const seen = parseHeld(all, Seen, city);
      const reviews = parseHeld(all, Reviews, city);
      const trash = v02.with(Trash, parseHeld(all, Trash, city));
      const grants = parseHeld(all, IntakeGrants, city);
      const spaceItems = parseHeld(all, SpaceItems, city);
      const spaceHolds = parseHeld(all, SpaceHolds, city);
      const spaceReviews = parseHeld(all, SpaceReviews, city);
      const spacePlaces = v02.with(SpacePlaces, parseHeld(all, SpacePlaces, city)).filter((p) => p.key === "list");
      return {
        fold: (view) =>
          fold(view, {
            events,
            edits,
            hosts,
            joins,
            decisions,
            seen,
            reviews,
            trash,
            links: v02.links,
            listedBefore: (event) => v02.listedBefore(event),
            grants,
            was: (at) => v02.was(at),
          }),
        spaces: (view) =>
          foldSpaces(view, {
            items: spaceItems,
            holds: spaceHolds,
            reviews: spaceReviews,
            places: spacePlaces,
            events: calendar(view, events, joins, seen, reviews, {
              edits,
              hosts,
              trash,
              links: v02.links,
              listedBefore: (event) => v02.listedBefore(event),
              grants,
            }),
          }),
      };
    },
  };
}
