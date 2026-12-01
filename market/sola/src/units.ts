import {
  type CityView,
  calendarFromHeld,
  calendarOf,
  capabilitiesFromHeld,
  EMPTY_PATHS,
  type EventCapabilityMap,
  Events,
  entriesOf,
  eventRecordsOf,
  type FoldedSpaces,
  foldSpaces,
  type Happening,
  type HeldRecord,
  type Item,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  SpaceHolds,
  SpaceItems,
  SpacePlaces,
  SpaceReviews,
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

function isLayerRelevant(type: string): boolean {
  return isRelevant(type) || type.startsWith("space/");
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
  readonly capabilities: (city: CityView) => ReadonlyMap<string, EventCapabilityMap>;
  readonly spaces: (city: CityView) => FoldedSpaces;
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
}

/** Pure order-invariant fold unit for Social Layer's shared layer (calendar, the city's spaces, all sola/* records). */
export function solaLayerUnit(city: string): Unit<Paths<HeldRecord>, SolaLayerSlice> {
  return {
    key: "sola.layer",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "sola/*" },
      { to: city, type: "space/*" },
      { to: city, by: city, type: "v02/link" },
    ],
    version: 3,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isLayerRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): SolaLayerSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const r = eventRecordsOf(all, city, v02);
      const held = parseHeld(all, Events, city);
      const trash = parseHeld(all, Trash, city);
      const reviewsSigned = parseHeld(all, Reviews, city);
      const grants = parseHeld(all, Autos, city);
      const spaceItems = parseHeld(all, SpaceItems, city);
      const spaceHolds = parseHeld(all, SpaceHolds, city);
      const spaceReviews = parseHeld(all, SpaceReviews, city);
      const spacePlaces = v02.with(SpacePlaces, parseHeld(all, SpacePlaces, city)).filter((p) => p.key === "list");
      const calendar = (view: CityView): readonly Happening[] => calendarOf(view, r, { keepBinned: true });
      return {
        held,
        calendar,
        capabilities: (view) => capabilitiesFromHeld(all, view, v02),
        spaces: (view) =>
          foldSpaces(view, {
            items: spaceItems,
            holds: spaceHolds,
            reviews: spaceReviews,
            places: spacePlaces,
            events: calendarOf(view, r),
          }),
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
      };
    },
  };
}
