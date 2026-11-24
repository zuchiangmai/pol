// Pure projection unit for 回声 (echo): folds ev/*, arc/*, echo/*, sola/auto,
// and city V0.2 readings into an order-invariant record slice.

import {
  archiveFromHeld,
  type CityView,
  calendar,
  Edits,
  EMPTY_PATHS,
  type EventBody,
  Events,
  entriesOf,
  type FileMaterial,
  FileMaterials,
  type Happening,
  type HeldRecord,
  HostLists,
  IntakeGrants,
  type Item,
  Joins,
  latest,
  type Material,
  type Paths,
  parseHeld,
  type RecordType,
  Reviews,
  Seen,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";

type SeenItem = ReturnType<typeof Seen.parse> & {};

export interface EchoSlice<Cat, Plan> {
  readonly events: readonly Item<EventBody>[];
  readonly joins: readonly Item<object>[];
  readonly seen: readonly SeenItem[];
  readonly hosts: readonly Item<{ readonly hosts: readonly string[] }>[];
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly archive: (city: CityView) => readonly Item<Material>[];
  readonly files: readonly Item<FileMaterial>[];
  readonly cats: readonly Item<Cat>[];
  readonly plans: readonly Item<Plan>[];
}

function isRelevant(type: string): boolean {
  return type.startsWith("ev/") || type.startsWith("arc/") || type.startsWith("echo/") || type === "sola/auto" || type === "v02/link";
}

/** Pure order-invariant fold unit for echo's city records. */
export function echoUnit<Cat, Plan>(
  city: string,
  Cats: RecordType<Cat>,
  Plans: RecordType<Plan>,
): Unit<Paths<HeldRecord>, EchoSlice<Cat, Plan>> {
  return {
    key: "echo.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "arc/*" },
      { to: city, type: "echo/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "arc/item" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r);
    },
    view(state): EchoSlice<Cat, Plan> {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const realEvents = parseHeld(all, Events, city);
      const realJoins = parseHeld(all, Joins, city);
      const seen = parseHeld(all, Seen, city);
      const reviews = parseHeld(all, Reviews, city);
      const edits = parseHeld(all, Edits, city);
      const realHosts = parseHeld(all, HostLists, city);
      const grants = parseHeld(all, IntakeGrants, city);
      const events = v02.with(Events, realEvents);
      const joins = v02.with(Joins, realJoins);
      const hosts = v02.with(HostLists, realHosts);
      return {
        events,
        joins,
        seen,
        hosts,
        calendar: (view) =>
          calendar(view, events, joins, seen, reviews, {
            edits,
            hosts,
            links: v02.links,
            listedBefore: (event) => v02.listedBefore(event),
            grants,
          }),
        archive: (view) => archiveFromHeld(all, view, v02),
        files: parseHeld(all, FileMaterials, city),
        cats: parseHeld(all, Cats, city),
        plans: parseHeld(all, Plans, city),
      };
    },
  };
}
