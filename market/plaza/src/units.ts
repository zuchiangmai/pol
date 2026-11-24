// Pure projection unit for 广场 (plaza): folds ev/*, arc/*, tape/take, plaza/show,
// sola/auto, and city V0.2 readings into an order-invariant record slice.

import {
  archiveFilesFromHeld,
  archiveFromHeld,
  type CityView,
  calendarFromHeld,
  EMPTY_PATHS,
  entriesOf,
  type FileMaterial,
  type Happening,
  type HeldRecord,
  type Item,
  latest,
  type Material,
  type Paths,
  parseHeld,
  type RecordType,
  type Take,
  Takes,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";

export interface PlazaSlice {
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly archive: (city: CityView) => readonly Item<Material>[];
  readonly files: (city: CityView) => readonly Item<FileMaterial>[];
  readonly shows: readonly Item<object>[];
  readonly takes: readonly Take[];
  readonly here: (ref: string) => string;
}

const RELEVANT = new Set(["plaza/show", "sola/auto", "v02/link", "tape/take"]);

function isRelevant(type: string): boolean {
  return RELEVANT.has(type) || type.startsWith("ev/") || type.startsWith("arc/");
}

/** Pure order-invariant fold unit for plaza's city records. */
export function plazaUnit(city: string, Shows: RecordType<object>): Unit<Paths<HeldRecord>, PlazaSlice> {
  return {
    key: "plaza.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "arc/*" },
      { to: city, type: "tape/take" },
      { to: city, type: "plaza/show" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "arc/item" },
      { to: city, by: city, type: "tape/take" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r);
    },
    view(state): PlazaSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const shows = parseHeld(all, Shows, city);
      const takes = v02.with(Takes, parseHeld(all, Takes, city));
      return {
        calendar: (view) => calendarFromHeld(all, view, v02),
        archive: (view) => archiveFromHeld(all, view, v02),
        files: (view) => archiveFilesFromHeld(all, view),
        shows,
        takes,
        here: (x) => v02.here(x),
      };
    },
  };
}
