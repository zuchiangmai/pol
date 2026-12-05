import type { Standing } from "@pol/contract/market";
import { forSome, hasTile, type OnDesk, tileFor } from "@pol/ui-kit/app-look";

interface Tiled {
  readonly id: string;
  readonly enabled: boolean;
}

/**
 * The IDs of the installed apps that have a tile for this person, in the roster's order with those for some people
 * after the rest: turned on, known to the desktop (`looks`), with a tile by its listing, and for this person.
 */
export function tiledIds(
  apps: readonly Tiled[],
  looks: Readonly<Record<string, OnDesk | undefined>>,
  here: Standing | undefined,
): string[] {
  const tiled = apps.filter((app) => {
    const look = looks[app.id];
    return app.enabled && look !== undefined && hasTile(look) && tileFor(look, here);
  });
  const later = (app: Tiled): boolean => forSome(looks[app.id] ?? {});
  return [...tiled.filter((app) => !later(app)), ...tiled.filter(later)].map((app) => app.id);
}

/** How many columns of tiles one page of the desktop holds on a narrow screen. */
export const PAGE_COLUMNS = 4;
/** How many rows of tiles one page of the desktop holds on a narrow screen. */
export const PAGE_ROWS = 6;

/** How much of the desktop's grid a place takes: an icon is one cell, a card is small, medium or large. */
export type PlaceSize = "icon" | CardSize;
/** A card's size on the grid: small is two columns by two rows, medium four by two, large four by four. */
export type CardSize = "small" | "medium" | "large";

const SPANS: Readonly<Record<PlaceSize, readonly [columns: number, rows: number]>> = {
  icon: [1, 1],
  small: [2, 2],
  medium: [4, 2],
  large: [4, 4],
};

/** How many columns and rows of the grid a place of this size covers. */
export const spansOf = (size: PlaceSize): readonly [columns: number, rows: number] => SPANS[size];

/**
 * Whether an app's widgets may stand on the home: one pol publishes, whose plugin draws them (desk.widget); a widget
 * registered under the name of an app another publisher made is not that app's.
 */
export const widgetsFrom = (app: { readonly publisher: string }): boolean => app.publisher === "pol";

/**
 * The desktop's tiles as pages, in the order given: every tile is on exactly one page and no page is empty. A page is
 * filled before the next is begun, and holds `perPage` cells; `cells` says how many a tile covers (one when not given).
 */
export function pagesOf<T>(tiles: readonly T[], perPage: number, cells: (tile: T) => number = () => 1): readonly (readonly T[])[] {
  const room = Math.max(1, Math.floor(perPage));
  const pages: T[][] = [];
  let left = 0;
  for (const tile of tiles) {
    const need = Math.min(room, Math.max(1, cells(tile)));
    const last = pages.at(-1);
    if (last === undefined || need > left) {
      pages.push([tile]);
      left = room - need;
    } else {
      last.push(tile);
      left -= need;
    }
  }
  return pages;
}
