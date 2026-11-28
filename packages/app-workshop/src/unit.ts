import {
  compareCid,
  EMPTY_PATHS,
  entriesOf,
  latest,
  type Paths,
  retractPath,
  retractRecordsAtPath,
  type Unit,
} from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { Header } from "@pol/zu";

export type WorkshopListingsState = Paths<HeldRecord>;

/** Pure order-invariant fold unit for a city's current `app/*` records. */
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
    retract: retractPath,
    view(state) {
      return entriesOf(state)
        .map((e) => e.value)
        .sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
    },
  };
}

interface WorkshopWatchItem {
  readonly header: Pick<Header, "by" | "type" | "key">;
  readonly pending: boolean;
}

export type WorkshopWatchState = ReadonlyMap<string, WorkshopWatchItem>;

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
      if (state.get(id)?.pending === pending) return state;
      const next = new Map(state);
      next.set(id, {
        header: { by: record.header.by, type: record.header.type, key: record.header.key },
        pending,
      });
      return next;
    },
    retract: retractRecordsAtPath,
    view(state) {
      return state.size;
    },
  };
}
