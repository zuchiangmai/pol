import {
  type CityView,
  calendarOf,
  EMPTY_PATHS,
  entriesOf,
  eventRecordsOf,
  type FoldedSpaces,
  foldSpaces,
  type HeldRecord,
  heldByType,
  latest,
  type Paths,
  parseHeld,
  type RecordType,
  retractPath,
  SpaceHolds,
  SpaceItems,
  SpacePlaces,
  SpaceReviews,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";

interface SpacesSlice {
  readonly fold: (city: CityView) => FoldedSpaces;
}

function isRelevant(type: string): boolean {
  return type.startsWith("space/") || type.startsWith("ev/") || type === "sola/auto" || type === "v02/link";
}

/** Pure order-invariant fold unit for a city's spaces and schedule holds. */
export function spacesUnit(city: string): Unit<Paths<HeldRecord>, SpacesSlice> {
  return {
    key: "spaces.records",
    reads: [
      { to: city, type: "space/*" },
      { to: city, type: "ev/*" },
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
    view(state): SpacesSlice {
      const all = entriesOf(state).map((e) => e.value);
      const byType = heldByType(all);
      const of = <T>(kind: RecordType<T>) => parseHeld(byType.get(kind.type) ?? [], kind, city);
      const items = of(SpaceItems);
      const holds = of(SpaceHolds);
      const spaceReviews = of(SpaceReviews);
      const v02 = v02FromHeld(all, city);
      const placesList = v02.with(SpacePlaces, of(SpacePlaces)).filter((p) => p.key === "list");
      const events = eventRecordsOf(all, city, v02, byType);

      return {
        fold: (view: CityView) =>
          foldSpaces(view, {
            items,
            holds,
            reviews: spaceReviews,
            events: calendarOf(view, events),
            places: placesList,
          }),
      };
    },
  };
}
