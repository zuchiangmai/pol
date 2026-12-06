import { type CityCardsSnapshot, cardsUnit } from "@pol/app-kit";
import type { Paths, Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";

export function cardBookUnit(city: string): Unit<Paths<HeldRecord>, CityCardsSnapshot> {
  const base = cardsUnit(city);
  return {
    ...base,
    key: `card.book:${city}`,
  };
}
