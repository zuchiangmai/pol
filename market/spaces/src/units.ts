// Pure projection unit for 空间 (`@pol-market/spaces`): folds `space/*`, `ev/*`,
// `sola/auto`, and V0.2 city readings into an order-invariant slice so direct
// space holds and space-linked city events appear together on one schedule.

import {
  type CityView,
  calendar,
  Edits,
  EMPTY_PATHS,
  Events,
  entriesOf,
  type FoldedSpaces,
  foldSpaces,
  type HeldRecord,
  HostLists,
  IntakeGrants,
  Joins,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  Seen,
  SpaceHolds,
  SpaceItems,
  SpacePlaces,
  SpaceReviews,
  Trash,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";

export interface SpacesSlice {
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
    apply(state, record) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r);
    },
    retract: retractPath,
    view(state): SpacesSlice {
      const all = entriesOf(state).map((e) => e.value);
      const items = parseHeld(all, SpaceItems, city);
      const holds = parseHeld(all, SpaceHolds, city);
      const spaceReviews = parseHeld(all, SpaceReviews, city);

      const v02 = v02FromHeld(all, city);
      const placesList = v02.with(SpacePlaces, parseHeld(all, SpacePlaces, city)).filter((p) => p.key === "list");
      const eventsList = v02.with(Events, parseHeld(all, Events, city));
      const joinsList = v02.with(Joins, parseHeld(all, Joins, city));
      const seenList = parseHeld(all, Seen, city);
      const evReviews = parseHeld(all, Reviews, city);
      const editsList = parseHeld(all, Edits, city);
      const hostsList = v02.with(HostLists, parseHeld(all, HostLists, city));
      const trashList = parseHeld(all, Trash, city);
      const grantsList = parseHeld(all, IntakeGrants, city);

      return {
        fold: (view: CityView) => {
          const events = calendar(view, eventsList, joinsList, seenList, evReviews, {
            edits: editsList,
            hosts: hostsList,
            trash: trashList,
            links: v02.links,
            listedBefore: (event) => v02.listedBefore(event),
            grants: grantsList,
          });
          return foldSpaces(view, {
            items,
            holds,
            reviews: spaceReviews,
            events,
            places: placesList,
          });
        },
      };
    },
  };
}
