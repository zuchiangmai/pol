import { type Audience, forPerson, type Standing } from "@pol/contract/market";
import { sentence } from "@pol/locale/said";
import { domain, lang } from "@pol/locale/words";

const tOs = domain("os");

interface TileSignal {
  readonly waiting: number;
  readonly label: string;
  readonly unread: boolean;
}

interface TileMarks {
  readonly state: "3" | undefined;
  readonly note: string;
  readonly count: string | undefined;
  readonly dot: boolean;
  readonly label: string;
}

/** A tile's marks; `signal.label` is a source-words pattern with `{n}`, said through the `app` domain. */
export function tileMarks(title: string, error: string | undefined, signal: TileSignal | undefined, app = ""): TileMarks {
  const failed = error !== undefined;
  const waiting = !failed && signal !== undefined && signal.waiting > 0 ? signal.waiting : 0;
  const unread = !failed && signal?.unread === true;
  const note = failed ? tOs("Couldn’t run") : waiting > 0 && signal?.label ? sentence(app, signal.label, { n: waiting }) : "";
  const count = waiting > 0 ? (waiting > 99 ? "99+" : String(waiting)) : undefined;
  const label = [title, note, waiting > 0 && note === "" ? tOs("{n} waiting", { n: waiting }) : "", unread ? tOs("New messages") : ""]
    .filter(Boolean)
    .join("：");
  return { state: failed ? "3" : undefined, note, count, dot: count === undefined && unread, label };
}

/** An installed app as the desktop reads it: whom it is for and whether it has a tile, as its listing says. */
export interface OnDesk {
  readonly for?: readonly Audience[];
  readonly desk?: boolean;
}

/**
 * False for an app whose listing says it has no tile (`"desk": false`, V0.2's `desktop: false`): it is opened from
 * another app's page or fills a place in one (现场, 录制 from an event; Social Layer inside 活动, 策展, 大使馆).
 */
export const hasTile = (app: OnDesk): boolean => app.desk !== false;

/** True for an app whose listing names whom it is for: its tile waits until the city has been read. */
export const forSome = (app: OnDesk): boolean => (app.for ?? []).length > 0;

/**
 * Whether the desktop draws this app's tile for this person, by the rule the workshop offers it by (@pol/device
 * forPerson). `here` is undefined before the city has been read and when nobody is signed in.
 */
export const tileFor = (app: OnDesk, here: Standing | undefined): boolean => forPerson(app.for ?? [], here);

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

/** How many cells of the grid a place of this size covers. */
export const cellsOf = (size: PlaceSize): number => SPANS[size][0] * SPANS[size][1];

const SHELVES = ["events", "share", "city"] as const;
/** One of the pages a computer's home puts cards on, in order: what is on, what people shared, what the city has. */
export type Shelf = (typeof SHELVES)[number];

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

interface CardRule {
  readonly size: CardSize;
  readonly wide: CardSize;
  readonly shelf: Shelf;
}

const DEFAULT_CARDS: ReadonlyMap<string, CardRule> = new Map([
  ["plaza", { size: "medium", wide: "large", shelf: "share" }],
  ["events", { size: "small", wide: "large", shelf: "events" }],
  ["bulletin", { size: "small", wide: "medium", shelf: "city" }],
]);

interface Carded {
  readonly name: string;
  readonly publisher: string;
}

/** A card that stands on the home: whose it is (`app`), how large among a phone's icons (`size`) and on a computer's page of cards (`wide`), and on which of those pages (`shelf`). */
export interface CardPlan<T> extends CardRule {
  readonly app: T;
}

/**
 * The cards that stand on the desktop beside the apps' tiles, in the order they stand: one for each of `apps` that
 * pol publishes and DEFAULT_CARDS names, until the person arranges the desktop. An app keeps its tile; its card is one
 * more place.
 */
export function cardsOf<T extends Carded>(apps: readonly T[]): readonly CardPlan<T>[] {
  return [...DEFAULT_CARDS].flatMap(([name, rule]) => {
    const app = apps.find((one) => one.publisher === "pol" && one.name === name);
    return app ? [{ app, ...rule }] : [];
  });
}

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

interface ShelfPage<T> {
  readonly shelf: Shelf;
  readonly cards: readonly CardPlan<T>[];
}

/**
 * A computer's pages of cards, shelf by shelf in SHELVES' order: a shelf with no card has no page, and one whose
 * cards do not fit on a page of SHELF_COLUMNS by SHELF_ROWS goes on over as many pages as it needs.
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

interface Listed {
  readonly title: string;
  readonly name: string;
}

/**
 * The apps the library lists: in the order of what each is called in the person's language, and with a search only
 * those whose title or name has what was typed in it.
 */
export function listedApps<T extends Listed>(apps: readonly T[], query: string): readonly T[] {
  const asked = query.trim().toLocaleLowerCase();
  const sorted = [...apps].sort((a, b) => a.title.localeCompare(b.title, lang()) || a.name.localeCompare(b.name));
  if (asked === "") return sorted;
  return sorted.filter((app) => app.title.toLocaleLowerCase().includes(asked) || app.name.toLocaleLowerCase().includes(asked));
}
