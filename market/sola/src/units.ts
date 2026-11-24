// Pure projection unit for Social Layer's board: folds ev/*, sola/*, and city
// V0.2 readings into an order-invariant record slice.

import {
  type CityView,
  calendarFromHeld,
  EMPTY_PATHS,
  entriesOf,
  type Happening,
  type HeldRecord,
  type Item,
  latest,
  type Paths,
  parseHeld,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { Binds, Picks } from "./records.ts";

export interface SolaBoardSlice {
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly binds: readonly Item<{ readonly group: string; readonly on: boolean }>[];
  readonly picks: readonly Item<{ readonly send: boolean }>[];
}

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type.startsWith("sola/") || type === "v02/link";
}

/** Pure order-invariant fold unit for Social Layer's board page. */
export function solaBoardUnit(city: string): Unit<Paths<HeldRecord>, SolaBoardSlice> {
  return {
    key: "sola.board",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "sola/*" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r);
    },
    view(state): SolaBoardSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      return {
        calendar: (view) => calendarFromHeld(all, view, v02),
        binds: parseHeld(all, Binds, city).filter((b) => b.key === "bind"),
        picks: parseHeld(all, Picks, city),
      };
    },
  };
}
