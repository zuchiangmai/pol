// Pure projection units for @pol/app-workshop: incrementally folds a city's current app/* records via latest(), and
// watches city app/*, city/*, and site/* records for debounced reloads.

import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";

export type WorkshopListingsState = Paths<HeldRecord>;

/** Pure order-invariant fold unit for a city's current `app/*` records. Key matches `listings:${city}`. */
export function workshopListingsUnit(city: string): Unit<WorkshopListingsState, readonly HeldRecord[]> {
  return {
    key: `listings:${city}`,
    reads: [{ to: city, type: "app/*" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (record.header.to !== city || !record.header.type.startsWith("app/")) return state;
      return latest(state, record, (r) => r);
    },
    view(state) {
      return entriesOf(state)
        .map((e) => e.value)
        .sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
    },
  };
}

export type WorkshopWatchState = ReadonlyMap<string, boolean>;

const EMPTY_WATCH: WorkshopWatchState = new Map();

/** Local-only order-invariant fold unit tracking relevant record changes (`app/*`, `city/*`, `site/*`) in `city`. */
export function workshopWatchUnit(city: string, settleMs: number): Unit<WorkshopWatchState, number> {
  return {
    key: `workshop.watch:${city}`,
    reads: [
      { to: city, type: "app/*", all: true },
      { to: city, type: "city/*", all: true },
      { to: city, type: "site/*" },
    ],
    version: 1,
    settleMs,
    localOnly: true,
    init: () => EMPTY_WATCH,
    apply(state, record) {
      if (record.header.to !== city) return state;
      const t = record.header.type;
      if (!t.startsWith("app/") && !t.startsWith("city/") && !t.startsWith("site/")) return state;
      const id = record.cid.toString();
      const pending = record.pending === true;
      if (state.get(id) === pending) return state;
      const next = new Map(state);
      next.set(id, pending);
      return next;
    },
    view(state) {
      return state.size;
    },
  };
}
