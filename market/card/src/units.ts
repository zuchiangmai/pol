import { type CityCardsSnapshot, cardsUnit } from "@pol/app-kit";
import type { Paths, Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";

/** Pure order-invariant fold unit for `@pol-market/card` over `site/card`, `garden/name`, and `site/index`. */
export function cardBookUnit(city: string): Unit<Paths<HeldRecord>, CityCardsSnapshot> {
  const base = cardsUnit(city);
  return {
    ...base,
    key: `card.book:${city}`,
  };
}
