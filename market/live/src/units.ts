import {
  type CityView,
  calendarFromHeld,
  capabilitiesFromHeld,
  EMPTY_PATHS,
  type EventCapabilityMap,
  entriesOf,
  type Happening,
  type HeldRecord,
  type Item,
  type LiveReport,
  latest,
  type Paths,
  parseHeld,
  retractPath,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { Hides, type Lean, Leans, type Mark, Marks, Reports, type Say, Says, type ViewBody, Views } from "./records.ts";

interface LiveSlice {
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly capabilities: (city: CityView) => ReadonlyMap<string, EventCapabilityMap>;
  readonly says: readonly Item<Say>[];
  readonly leans: readonly Item<Lean>[];
  readonly hides: readonly Item<object>[];
  readonly marks: readonly Item<Mark>[];
  readonly views: readonly Item<ViewBody>[];
  readonly reports: readonly LiveReport[];
}

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type.startsWith("live/") || type === "sola/auto" || type === "v02/link";
}

/** Pure order-invariant fold unit for live's city records. */
export function liveUnit(city: string): Unit<Paths<HeldRecord>, LiveSlice> {
  return {
    key: "live.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "live/*" },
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
    view(state): LiveSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      return {
        calendar: (view) => calendarFromHeld(all, view, v02),
        capabilities: (view) => capabilitiesFromHeld(all, view, v02),
        says: parseHeld(all, Says, city),
        leans: parseHeld(all, Leans, city),
        hides: parseHeld(all, Hides, city),
        marks: parseHeld(all, Marks, city),
        views: parseHeld(all, Views, city),
        reports: parseHeld(all, Reports, city),
      };
    },
  };
}
