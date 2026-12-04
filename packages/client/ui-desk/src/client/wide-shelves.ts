import { type CardPlan, type CardSize, pagesOf, type Shelf } from "../tiles.ts";

const SHELVES: readonly Shelf[] = ["events", "share", "city"];

/** How many columns of cards one page of the home holds on a computer. */
export const SHELF_COLUMNS = 4;
/** How many rows of cards one page of the home holds on a computer. */
export const SHELF_ROWS = 3;

const WIDE_SPANS: Readonly<Record<CardSize, readonly [columns: number, rows: number]>> = {
  small: [1, 1],
  medium: [2, 1],
  large: [2, 2],
};

/** How many cells of a computer's card grid a card of this size covers. */
export const wideCellsOf = (size: CardSize): number => WIDE_SPANS[size][0] * WIDE_SPANS[size][1];

interface ShelfPage<T> {
  readonly shelf: Shelf;
  readonly cards: readonly CardPlan<T>[];
}

/**
 * A computer's pages of cards, shelf by shelf in SHELVES' order: a shelf with no card has no page, and one whose
 * cards do not fit on a page of SHELF_COLUMNS by SHELF_ROWS goes on over as many pages as it needs. Loaded with the
 * computer's home, so a phone never fetches it.
 */
export function shelvesOf<T>(cards: readonly CardPlan<T>[]): readonly ShelfPage<T>[] {
  return SHELVES.flatMap((shelf) =>
    pagesOf(
      cards.filter((card) => card.shelf === shelf),
      SHELF_COLUMNS * SHELF_ROWS,
      (card) => wideCellsOf(card.wide),
    ).map((on) => ({ shelf, cards: on })),
  );
}

/** How many apps a computer's Dock holds after the passport; every app is also on the last page, 全部应用. */
export const DOCK_APPS = 8;
