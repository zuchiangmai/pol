// Pure projection unit for 活动 (events): folds ev/*, sola/auto, and city V0.2
// readings into an order-invariant record slice ready for fold(city, ...).

import {
  type CityView,
  Decisions,
  Edits,
  EMPTY_PATHS,
  Events,
  entriesOf,
  type HeldRecord,
  HostLists,
  IntakeGrants,
  Joins,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  Seen,
  Trash,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { type Folded, fold } from "./fold.ts";

export interface EventsSlice {
  readonly fold: (city: CityView) => Folded;
}

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type === "sola/auto" || type === "v02/link";
}

/** Pure order-invariant fold unit for events' city records. */
export function eventsUnit(city: string): Unit<Paths<HeldRecord>, EventsSlice> {
  return {
    key: "events.records",
    reads: [
      { to: city, type: "ev/*" },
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
      const trash = parseHeld(all, Trash, city);
      const grants = parseHeld(all, IntakeGrants, city);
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
      };
    },
  };
}
