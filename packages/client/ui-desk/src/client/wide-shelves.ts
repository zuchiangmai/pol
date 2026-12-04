import { type CardSize, pagesOf } from "../tiles.ts";

/** One of the pages a computer's home puts cards on: what is on, what people shared, what the city has. */
export type Shelf = "events" | "share" | "city";

const SHELVES: readonly Shelf[] = ["events", "share", "city"];

interface OnShelf {
  readonly size: CardSize;
  readonly shelf: Shelf;
}

const ON_SHELVES: ReadonlyMap<string, OnShelf> = new Map<string, OnShelf>([
  ["plaza", { size: "large", shelf: "share" }],
  ["events", { size: "large", shelf: "events" }],
  ["bulletin", { size: "medium", shelf: "city" }],
]);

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

/** A card on a computer's page of cards: whose it is, how large, and on which page. */
export interface ShelfCard<T> extends OnShelf {
  readonly app: T;
}

interface ShelfPage<T> {
  readonly shelf: Shelf;
  readonly cards: readonly ShelfCard<T>[];
}

/**
 * A computer's pages of cards, shelf by shelf in SHELVES' order: each card at the size and on the shelf `rules` give
 * its app (a card they do not name stays off), a shelf with no card has no page, and one whose cards do not fit on a
 * page of SHELF_COLUMNS by SHELF_ROWS goes on over as many pages as it needs. Loaded with the computer's home, so a
 * phone never fetches it.
 */
export function shelvesOf<T extends { readonly name: string }>(
  cards: readonly { readonly app: T }[],
  rules: ReadonlyMap<string, OnShelf> = ON_SHELVES,
): readonly ShelfPage<T>[] {
  const placed = cards.flatMap(({ app }): ShelfCard<T>[] => {
    const rule = rules.get(app.name);
    return rule ? [{ app, ...rule }] : [];
  });
  return SHELVES.flatMap((shelf) =>
    pagesOf(
      placed.filter((card) => card.shelf === shelf),
      SHELF_COLUMNS * SHELF_ROWS,
      (card) => wideCellsOf(card.size),
    ).map((on) => ({ shelf, cards: on })),
  );
}

/** How many apps a computer's Dock holds after the passport; every app is also on the last page, 全部应用. */
export const DOCK_APPS = 8;
