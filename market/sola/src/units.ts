import {
  type CityView,
  calendarFromHeld,
  Edits,
  EMPTY_PATHS,
  Events,
  entriesOf,
  calendar as foldCalendar,
  type Happening,
  type HeldRecord,
  HostLists,
  type Item,
  Joins,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  Seen,
  SpaceItems,
  SpacePlaces,
  Trash,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { Accounts, Autos, Binds, Follows, HostState, Picks, Rules, Sent, Skips } from "./records.ts";

export interface SolaBoardSlice {
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly binds: readonly Item<{ readonly group: string; readonly on: boolean }>[];
  readonly picks: readonly Item<{ readonly send: boolean }>[];
}

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type.startsWith("sola/") || type === "space/item" || type === "v02/link";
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
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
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

interface SolaLayerSlice {
  readonly held: ReturnType<typeof parseHeld<typeof Events extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly binds: ReturnType<typeof parseHeld<typeof Binds extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly rules: ReturnType<typeof parseHeld<typeof Rules extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly picks: ReturnType<typeof parseHeld<typeof Picks extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly follows: ReturnType<
    typeof parseHeld<typeof Follows extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>
  >;
  readonly skips: ReturnType<typeof parseHeld<typeof Skips extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly grants: ReturnType<typeof parseHeld<typeof Autos extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly accounts: ReturnType<
    typeof parseHeld<typeof Accounts extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>
  >;
  readonly sent: ReturnType<typeof parseHeld<typeof Sent extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly hosts: ReturnType<
    typeof parseHeld<typeof HostState extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>
  >;
  readonly reviewsSigned: ReturnType<
    typeof parseHeld<typeof Reviews extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>
  >;
  readonly trash: ReturnType<typeof parseHeld<typeof Trash extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>>;
  readonly spaceItems: ReturnType<
    typeof parseHeld<typeof SpaceItems extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>
  >;
  readonly spacePlaces: ReturnType<
    typeof parseHeld<typeof SpacePlaces extends { parse: (r: HeldRecord) => Item<infer T> | undefined } ? T : never>
  >;
}

/** Pure order-invariant fold unit for Social Layer's shared layer (calendar + all sola/* records). */
export function solaLayerUnit(city: string): Unit<Paths<HeldRecord>, SolaLayerSlice> {
  return {
    key: "sola.layer",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "sola/*" },
      { to: city, type: "space/*" },
      { to: city, by: city, type: "v02/link" },
    ],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): SolaLayerSlice {
      const all = entriesOf(state).map((e) => e.value);
      const held = parseHeld(all, Events, city);
      const joins = parseHeld(all, Joins, city);
      const seen = parseHeld(all, Seen, city);
      const edits = parseHeld(all, Edits, city);
      const hostLists = parseHeld(all, HostLists, city);
      const trash = parseHeld(all, Trash, city);
      const reviewsSigned = parseHeld(all, Reviews, city);
      const grants = parseHeld(all, Autos, city);
      return {
        held,
        calendar: (view) =>
          foldCalendar(view, held, joins, seen, reviewsSigned, { edits, hosts: hostLists, trash, keepBinned: true, grants }),
        binds: parseHeld(all, Binds, city).filter((b) => b.key === "bind"),
        rules: parseHeld(all, Rules, city).filter((r) => r.key === "rule"),
        picks: parseHeld(all, Picks, city),
        follows: parseHeld(all, Follows, city),
        skips: parseHeld(all, Skips, city),
        grants,
        accounts: parseHeld(all, Accounts, city),
        sent: parseHeld(all, Sent, city),
        hosts: parseHeld(all, HostState, city).filter((h) => h.by === city && h.key === "host"),
        reviewsSigned,
        trash,
        spaceItems: parseHeld(all, SpaceItems, city),
        spacePlaces: parseHeld(all, SpacePlaces, city),
      };
    },
  };
}
