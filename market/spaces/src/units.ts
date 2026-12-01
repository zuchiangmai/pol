import { citySpacesUnit, type FormsUnitView, formsUnit, type HeldRecord, type Paths, type SpaceSlice, type Unit } from "@pol/app-kit";

/** Pure order-invariant fold unit for a city's spaces and schedule holds. */
export function spacesUnit(city: string): Unit<Paths<HeldRecord>, SpaceSlice> {
  return citySpacesUnit(city, "spaces.records");
}

/** Pure order-invariant fold unit for screening form definitions, entries and reviews in `@pol-market/spaces`. */
export function spaceFormsUnit(city: string): Unit<Paths<HeldRecord>, FormsUnitView> {
  return formsUnit(city, "spaces.forms");
}
