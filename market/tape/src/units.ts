// Pure projection unit for 录制 (tape): folds ev/*, tape/*, arc/*, sola/auto,
// and v02/link into an order-invariant slice of calendar, takes, and archived materials.

import {
  type CityView,
  calendarFromHeld,
  EMPTY_PATHS,
  entriesOf,
  type Happening,
  type HeldRecord,
  type Item,
  latest,
  type Material,
  Materials,
  type Paths,
  parseHeld,
  retractPath,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { type Take, Takes } from "./records.ts";

export interface TapeSlice {
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly takesOf: (me: string) => readonly Take[];
  readonly materialsOf: (me: string) => readonly Item<Material>[];
}

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type.startsWith("tape/") || type.startsWith("arc/") || type === "sola/auto" || type === "v02/link";
}

/** Pure order-invariant fold unit for 录制's city records. */
export function tapeUnit(city: string): Unit<Paths<HeldRecord>, TapeSlice> {
  return {
    key: "tape.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "tape/*" },
      { to: city, type: "arc/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): TapeSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const takes = parseHeld(all, Takes, city);
      const materials = parseHeld(all, Materials, city);
      return {
        calendar: (view) => calendarFromHeld(all, view, v02),
        takesOf: (me) => (me === "" ? [] : takes.filter((t) => t.by === me)),
        materialsOf: (me) => (me === "" ? [] : materials.filter((m) => m.by === me)),
      };
    },
  };
}
