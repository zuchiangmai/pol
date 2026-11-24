// Pure projection unit for @pol/app-push: incrementally folds a city's current app/* records (via latest()) and full
// app/listing history (keyed by CID), plus watches city governance and site/card records for reactive reloads.

import { LISTING_TYPE } from "@pol/contract/market";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";

export interface PushAppState {
  readonly current: Paths<HeldRecord>;
  readonly history: ReadonlyMap<string, HeldRecord>;
}

export interface PushAppView {
  readonly current: readonly HeldRecord[];
  readonly history: readonly HeldRecord[];
}

const EMPTY_APP_STATE: PushAppState = {
  current: EMPTY_PATHS,
  history: new Map(),
};

/** Pure order-invariant fold unit for a city's current `app/*` records and full `app/listing` version history. */
export function pushAppsUnit(city: string): Unit<PushAppState, PushAppView> {
  return {
    key: `push.apps:${city}`,
    reads: [
      { to: city, type: "app/*" },
      { to: city, type: LISTING_TYPE, all: true },
    ],
    version: 1,
    init: () => EMPTY_APP_STATE,
    apply(state, record) {
      if (record.header.to !== city || !record.header.type.startsWith("app/")) return state;
      const nextCurrent = latest(state.current, record, (r) => r);
      let nextHistory = state.history;
      if (record.header.type === LISTING_TYPE) {
        const id = record.cid.toString();
        const prev = state.history.get(id);
        if (prev === undefined || (prev.pending === true) !== (record.pending === true)) {
          const map = new Map(state.history);
          map.set(id, record);
          nextHistory = map;
        }
      }
      if (nextCurrent === state.current && nextHistory === state.history) return state;
      return { current: nextCurrent, history: nextHistory };
    },
    view(state) {
      const current = entriesOf(state.current)
        .map((e) => e.value)
        .sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
      const history = [...state.history.values()].sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
      return { current, history };
    },
  };
}

export type PushWatchState = ReadonlyMap<string, boolean>;

const EMPTY_WATCH_STATE: PushWatchState = new Map();

/** Local-only fold unit tracking any record change in `city` (app/*, city/*, site/*) to trigger reactive reloads. */
export function pushWatchUnit(city: string): Unit<PushWatchState, number> {
  return {
    key: `push.city:${city}`,
    reads: [{ to: city, all: true }],
    version: 1,
    localOnly: true,
    init: () => EMPTY_WATCH_STATE,
    apply(state, record) {
      if (record.header.to !== city) return state;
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
