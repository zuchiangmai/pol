import { LISTING_TYPE } from "@pol/contract/market";
import {
  compareCid,
  EMPTY_PATHS,
  entriesOf,
  latest,
  type Paths,
  type RecordPath,
  retractPath,
  retractRecordsAtPath,
  type Unit,
} from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { Header } from "@pol/zu";

export interface PushAppState {
  readonly current: Paths<HeldRecord>;
  readonly history: ReadonlyMap<string, HeldRecord>;
  readonly cards: Paths<string>;
}

export interface PushAppView {
  readonly current: readonly HeldRecord[];
  readonly history: readonly HeldRecord[];
  readonly cards: ReadonlyMap<string, string>;
}

const EMPTY_APP_STATE: PushAppState = {
  current: EMPTY_PATHS,
  history: new Map(),
  cards: EMPTY_PATHS,
};

function retractAppState(state: PushAppState, path: RecordPath): PushAppState {
  const current = retractPath(state.current, path);
  const history = retractRecordsAtPath(state.history, path);
  const cards = retractPath(state.cards, path);
  if (current === state.current && history === state.history && cards === state.cards) return state;
  return { current, history, cards };
}

/** Pure order-invariant fold unit for a city's current `app/*` records, full `app/listing` history, and `site/card` names. */
export function pushAppsUnit(city: string): Unit<PushAppState, PushAppView> {
  return {
    key: `push.apps:${city}`,
    reads: [
      { to: city, type: "app/*" },
      { to: city, type: LISTING_TYPE, all: true },
      { to: city, type: "site/card", key: "card" },
    ],
    version: 2,
    init: () => EMPTY_APP_STATE,
    apply(state, record) {
      if (record.header.to !== city) return state;
      if (record.header.type === "site/card" && record.header.key === "card") {
        const cards = latest(state.cards, record, (r) => (typeof r.body?.name === "string" ? r.body.name.trim() : undefined));
        return cards === state.cards ? state : { ...state, cards };
      }
      if (!record.header.type.startsWith("app/")) return state;
      const nextCurrent = latest(state.current, record, (r) => r);
      let nextHistory = state.history;
      if (record.header.type === LISTING_TYPE) {
        const id = record.cid.toString();
        const prev = state.history.get(id);
        if (
          prev === undefined ||
          (prev.pending === true) !== (record.pending === true) ||
          (prev.body !== undefined) !== (record.body !== undefined)
        ) {
          const map = new Map(state.history);
          map.set(id, record);
          nextHistory = map;
        }
      }
      if (nextCurrent === state.current && nextHistory === state.history) return state;
      return { ...state, current: nextCurrent, history: nextHistory };
    },
    retract: retractAppState,
    view(state) {
      const current = entriesOf(state.current)
        .map((e) => e.value)
        .sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
      const history = [...state.history.values()].sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
      const cards = new Map<string, string>();
      for (const entry of entriesOf(state.cards)) {
        if (entry.value !== "") cards.set(entry.by, entry.value);
      }
      return { current, history, cards };
    },
  };
}

interface PushWatchItem {
  readonly header: Pick<Header, "by" | "type" | "key">;
  readonly pending: boolean;
}

export type PushWatchState = ReadonlyMap<string, PushWatchItem>;

const EMPTY_WATCH_STATE: PushWatchState = new Map();

/** Local-only fold unit tracking any record change in `city` (`app/*`, `city/*`, `site/*`) to trigger governance refreshes. */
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
