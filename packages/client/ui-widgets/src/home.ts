import type { HomeLayout, HomePage } from "@pol/apps";
import { forPerson, type Standing } from "@pol/contract/market";
import type { DeskWidget, HomePageId, WidgetOffer, WidgetShape } from "./model.ts";
import type { CardSize } from "./tiles.ts";

/** The home's own pages, in the order they stand until the person moves them: 活动, 分享, 城里, and 管理 for the city's coordinators. */
export const HOME_PAGES: readonly HomePageId[] = ["events", "share", "city", "admin"];

/** The first page the person adds to the home, 我的一页; the next ones are `mine-2`, `mine-3`, and so on. */
export const MY_PAGE = "mine";

const MINE = /^mine(?:-([1-9][0-9]*))?$/;

/** Which of the pages the person added this is, counted from 1 (我的一页 itself); undefined for one of the home's own. */
export const mineNumber = (id: string): number | undefined => {
  const found = MINE.exec(id);
  return found ? Number(found[1] ?? 1) : undefined;
};

const isOwnPage = (id: string): boolean => HOME_PAGES.some((page) => page === id);

const byOrder = (a: WidgetOffer, b: WidgetOffer): number => a.order - b.order || a.id.localeCompare(b.id);

/**
 * The home as the person left it, or until they edit it, the home's own: its pages, each with the widgets offered for
 * it in their order.
 */
export function homeOf(stored: HomeLayout | undefined, offers: readonly WidgetOffer[]): HomeLayout {
  if (stored) return stored;
  return {
    pages: HOME_PAGES.map((id) => ({
      id,
      widgets: offers
        .filter((offer) => offer.page === id)
        .sort(byOrder)
        .map((offer) => offer.id),
    })),
  };
}

const SHAPES: readonly WidgetShape[] = ["small", "medium", "large", "wide", "row"];

/** Every shape a widget may stand at, its own among them, from the smallest to the whole row. */
export const shapesOf = (widget: DeskWidget): readonly WidgetShape[] =>
  SHAPES.filter((shape) => shape === widget.shape || widget.shapes?.includes(shape));

/**
 * The shapes a widget may be given on a screen whose grid gives each shape `spans`: one for each footprint, its own
 * shape kept where another covers the same, so that every step changes what is seen.
 */
export function footprints(widget: DeskWidget, spans: ScreenGrid["spans"]): readonly WidgetShape[] {
  const shapes = shapesOf(widget);
  const by = new Map<string, WidgetShape>();
  for (const shape of shapes) {
    const key = spans(shape).join("x");
    if (!by.has(key) || shape === widget.shape) by.set(key, shape);
  }
  const kept = new Set(by.values());
  return shapes.filter((shape) => kept.has(shape));
}

function shaped(offer: WidgetOffer, chosen: string | undefined): WidgetOffer {
  const shapes = shapesOf(offer);
  if (shapes.length < 2) return offer;
  return { ...offer, shape: shapes.find((shape) => shape === chosen) ?? offer.shape, shapes };
}

/** One page of the home as this person sees it: which page, and the widgets on it they can see, in order. */
export interface ShownPage {
  readonly id: string;
  readonly widgets: readonly WidgetOffer[];
}

interface PageFor {
  readonly id: string;
  readonly widgets: readonly WidgetOffer[];
  readonly hidden: boolean;
}

function pagesHere(home: HomeLayout, offers: readonly WidgetOffer[], here: Standing | undefined): readonly PageFor[] {
  const offered = new Map(offers.map((offer) => [offer.id, offer]));
  const seen = new Set<string>();
  return home.pages.flatMap((page): PageFor[] => {
    if (seen.has(page.id) || (!isOwnPage(page.id) && mineNumber(page.id) === undefined)) return [];
    seen.add(page.id);
    if (page.id === "admin" && !forPerson(["coordinator"], here)) return [];
    const widgets = page.widgets.flatMap((widget) => {
      const offer = offered.get(widget);
      if (!offer || !forPerson(offer.for ?? [], here)) return [];
      const one = shaped(offer, page.sizes?.[widget]);
      const choice = page.choices?.[widget];
      return [choice === undefined ? one : { ...one, choice }];
    });
    return [{ id: page.id, widgets, hidden: page.hidden === true }];
  });
}

/**
 * The pages this person sees, in the order the person left them: 管理 only for the city's coordinators, a page this
 * version does not know of not at all, a page the person hid not at all. On each page, the widgets offered here and
 * for this person, in the order the person left them, each at the shape they chose for it when it may stand at that
 * shape. A page of the home's own with no widget on it is left out, except while the home is edited, so that it can be
 * filled again; a page the person added always stands.
 */
export function pagesFor(
  home: HomeLayout,
  offers: readonly WidgetOffer[],
  here: Standing | undefined,
  editing: boolean,
): readonly ShownPage[] {
  return pagesHere(home, offers, here).flatMap((page): ShownPage[] =>
    page.hidden || (page.widgets.length === 0 && isOwnPage(page.id) && !editing) ? [] : [{ id: page.id, widgets: page.widgets }],
  );
}

/** A page as 编辑页面 lists it: which page, how many of its widgets this person has, and whether they hid it. */
export interface PageRow {
  readonly id: string;
  readonly widgets: number;
  readonly hidden: boolean;
}

/** Every page this person may see, hidden or not, in the order the person left them, for 编辑页面. */
export const pageRowsFor = (home: HomeLayout, offers: readonly WidgetOffer[], here: Standing | undefined): readonly PageRow[] =>
  pagesHere(home, offers, here).map((page) => ({ id: page.id, widgets: page.widgets.length, hidden: page.hidden }));

/** The home with page `id` hidden, or shown again: its place and its widgets stay as they were. */
export const withHidden = (home: HomeLayout, id: string, hidden: boolean): HomeLayout => ({
  pages: home.pages.map((page) => (page.id === id ? pageWith({ id, ...(hidden ? { hidden } : {}) }, page.widgets, page) : page)),
});

/**
 * The home with the pages `order` names standing in that order, in the places those pages held; a page it does not
 * name (one this person does not see) keeps its own place.
 */
export function withPageOrder(home: HomeLayout, order: readonly string[]): HomeLayout {
  const moving = order.filter((id) => home.pages.some((page) => page.id === id));
  const among = new Set(moving);
  const byId = new Map(home.pages.map((page) => [page.id, page]));
  let next = 0;
  return {
    pages: home.pages.map((page) => (among.has(page.id) ? (byId.get(moving[next++] ?? page.id) ?? page) : page)),
  };
}

/** One screen of a page of the home: which page, and the widgets that fit on this screen of it. */
export interface PageScreen {
  readonly key: string;
  readonly page: string;
  readonly widgets: readonly WidgetOffer[];
}

/**
 * The grid a screen of the home places its widgets on: its columns and rows, how many of each a widget covers, and
 * whether a widget may fill a hole left before it (as the grid's dense placement does) or only goes on after the last.
 */
export interface ScreenGrid {
  readonly columns: number;
  readonly rows: number;
  readonly spans: (shape: WidgetShape) => readonly [columns: number, rows: number];
  readonly dense: boolean;
}

interface Cell {
  readonly row: number;
  readonly column: number;
}

function placed(widgets: readonly WidgetOffer[], grid: ScreenGrid): readonly (readonly WidgetOffer[])[] {
  const screens: WidgetOffer[][] = [];
  let screen: WidgetOffer[] = [];
  let taken = new Set<string>();
  let after: Cell = { row: 0, column: 0 };
  const free = (at: Cell, width: number, height: number): boolean => {
    for (let row = at.row; row < at.row + height; row += 1)
      for (let column = at.column; column < at.column + width; column += 1) if (taken.has(`${row}:${column}`)) return false;
    return true;
  };
  const spot = (width: number, height: number, from: Cell): Cell | undefined => {
    for (let row = from.row; row + height <= grid.rows; row += 1)
      for (let column = row === from.row ? from.column : 0; column + width <= grid.columns; column += 1)
        if (free({ row, column }, width, height)) return { row, column };
    return undefined;
  };
  for (const widget of widgets) {
    const [wide, tall] = grid.spans(widget.shape);
    const width = Math.min(Math.max(1, wide), grid.columns);
    const height = Math.min(Math.max(1, tall), grid.rows);
    let at = spot(width, height, grid.dense ? { row: 0, column: 0 } : after);
    if (at === undefined) {
      if (screen.length > 0) screens.push(screen);
      screen = [];
      taken = new Set();
      at = { row: 0, column: 0 };
    }
    for (let row = at.row; row < at.row + height; row += 1)
      for (let column = at.column; column < at.column + width; column += 1) taken.add(`${row}:${column}`);
    screen.push(widget);
    after = { row: at.row, column: at.column + width };
  }
  if (screen.length > 0) screens.push(screen);
  return screens;
}

/**
 * The screens the pages take, in order: a page's widgets are placed on `grid` as the grid itself places them, and those
 * that would go below its last row go on over as many screens as they need; a page with none still has one, empty.
 * While the home is edited a page is one screen however long, so that every widget on it can be dragged to any place.
 */
export function screensOf(pages: readonly ShownPage[], grid: ScreenGrid, editing = false): readonly PageScreen[] {
  return pages.flatMap((page) => {
    const split = editing ? [page.widgets] : placed(page.widgets, grid);
    return (split.length > 0 ? split : [[]]).map((widgets, n) => ({ key: `${page.id}:${n}`, page: page.id, widgets }));
  });
}

/** Whether `widgets` go on one screen of `grid` with none left over for another: a page of the home is one screen. */
export const fitsOn = (widgets: readonly WidgetOffer[], grid: ScreenGrid): boolean => placed(widgets, grid).length <= 1;

/**
 * The page a widget added goes on: `first`, the page shown, when it has room for it after its own widgets, else the
 * first of `pages` in their order that has; undefined when none has, for a page to be added for it.
 */
export function roomFor(pages: readonly ShownPage[], first: string, widget: WidgetOffer, grid: ScreenGrid): string | undefined {
  const room = (page: ShownPage): boolean => fitsOn([...page.widgets.filter((one) => one.id !== widget.id), widget], grid);
  const shown = pages.find((page) => page.id === first);
  if (shown === undefined || room(shown)) return first;
  return pages.find(room)?.id;
}

/** The page widget `id` stands on, if it is on the home. */
export const pageOf = (home: HomeLayout, id: string): string | undefined => home.pages.find((page) => page.widgets.includes(id))?.id;

type Words = Readonly<Record<string, string>>;

interface Kept {
  readonly sizes?: Words | undefined;
  readonly choices?: Words | undefined;
}

interface Own {
  readonly size?: string | undefined;
  readonly choice?: string | undefined;
}

function only(words: Words | undefined, widgets: readonly string[]): Words | undefined {
  const kept = Object.entries(words ?? {}).filter(([widget]) => widgets.includes(widget));
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

function pageWith({ id, hidden }: Pick<HomePage, "id" | "hidden">, widgets: readonly string[], { sizes, choices }: Kept): HomePage {
  const sized = only(sizes, widgets);
  const chosen = only(choices, widgets);
  return { id, widgets, ...(sized ? { sizes: sized } : {}), ...(chosen ? { choices: chosen } : {}), ...(hidden ? { hidden } : {}) };
}

const ownOf = (page: Kept | undefined, id: string): Own => ({ size: page?.sizes?.[id], choice: page?.choices?.[id] });

const keptWith = (page: Kept, id: string, { size, choice }: Own): Kept => ({
  sizes: size === undefined ? page.sizes : { ...page.sizes, [id]: size },
  choices: choice === undefined ? page.choices : { ...page.choices, [id]: choice },
});

/**
 * The home with widget `id` last on page `page` (and on no other), at the size it had and showing what was chosen for
 * it where it stood; the page added last when the home has none of it.
 */
export function withWidget(home: HomeLayout, page: string, id: string): HomeLayout {
  const own = ownOf(
    home.pages.find((one) => one.widgets.includes(id)),
    id,
  );
  const pages = home.pages.map((one) =>
    pageWith(
      one,
      [...one.widgets.filter((widget) => widget !== id), ...(one.id === page ? [id] : [])],
      one.id === page ? keptWith(one, id, own) : one,
    ),
  );
  return {
    pages: pages.some((one) => one.id === page) ? pages : [...pages, pageWith({ id: page }, [id], keptWith({}, id, own))],
  };
}

interface WidgetSpot extends Own {
  readonly page: string;
  readonly at: number;
}

/**
 * Where widget `id` stands on the home, if it is on it: its page, its place among the page's widgets, and the size and
 * the choice the person gave it.
 */
export function spotOf(home: HomeLayout, id: string): WidgetSpot | undefined {
  for (const page of home.pages) {
    const at = page.widgets.indexOf(id);
    if (at >= 0) return { page: page.id, at, ...ownOf(page, id) };
  }
  return undefined;
}

/**
 * The home with widget `id` back where it stood (`spot`), and on no other page: at its place on its page, or last when
 * the page has fewer widgets now, at the size and with the choice it had; its page added last when the home no longer
 * has it.
 */
export function withWidgetAt(home: HomeLayout, id: string, spot: WidgetSpot): HomeLayout {
  const gone = withoutWidget(home, id);
  const has = gone.pages.some((page) => page.id === spot.page);
  const pages = (has ? gone.pages : [...gone.pages, { id: spot.page, widgets: [] }]).map((page) => {
    if (page.id !== spot.page) return page;
    const widgets = [...page.widgets];
    widgets.splice(Math.min(Math.max(0, spot.at), widgets.length), 0, id);
    return pageWith(page, widgets, keptWith(page, id, spot));
  });
  return { pages };
}

/** The home with widget `id`, and the size and the choice it was given, taken off. */
export const withoutWidget = (home: HomeLayout, id: string): HomeLayout => ({
  pages: home.pages.map((page) =>
    pageWith(
      page,
      page.widgets.filter((widget) => widget !== id),
      page,
    ),
  ),
});

/**
 * The home with the widgets of `order` on page `page` standing in that order, in the places they took among them; a
 * widget on the page that is not in `order` (one this person does not see) keeps its place.
 */
export function withOrder(home: HomeLayout, page: string, order: readonly string[]): HomeLayout {
  return {
    pages: home.pages.map((one) => {
      if (one.id !== page) return one;
      const moving = order.filter((id) => one.widgets.includes(id));
      const among = new Set(moving);
      let next = 0;
      return pageWith(
        one,
        one.widgets.map((id) => (among.has(id) ? (moving[next++] ?? id) : id)),
        one,
      );
    }),
  };
}

/** The home with widget `id` given shape `shape`, on the page it stands on. */
export const withSize = (home: HomeLayout, id: string, shape: WidgetShape): HomeLayout => ({
  pages: home.pages.map((page) => (page.widgets.includes(id) ? pageWith(page, page.widgets, keptWith(page, id, { size: shape })) : page)),
});

/** The home with widget `id` showing `choice`, one of the options its app gives it, on the page it stands on. */
export const withChoice = (home: HomeLayout, id: string, choice: string): HomeLayout => ({
  pages: home.pages.map((page) => (page.widgets.includes(id) ? pageWith(page, page.widgets, keptWith(page, id, { choice })) : page)),
});

/** The name the next page the person adds takes: 我的一页 while the home has none, then `mine-2` and on. */
export function newPageId(home: HomeLayout): string {
  const taken = new Set(home.pages.map((page) => page.id));
  let n = 1;
  while (taken.has(n === 1 ? MY_PAGE : `${MY_PAGE}-${n}`)) n += 1;
  return n === 1 ? MY_PAGE : `${MY_PAGE}-${n}`;
}

/** The home with an empty page `id` added last; the home as it was when it has one. */
export const withPage = (home: HomeLayout, id: string): HomeLayout =>
  home.pages.some((page) => page.id === id) ? home : { pages: [...home.pages, { id, widgets: [] }] };

/** The home with page `id` and its widgets taken off. */
export const withoutPage = (home: HomeLayout, id: string): HomeLayout => ({ pages: home.pages.filter((page) => page.id !== id) });

const DRAWN: Readonly<Record<WidgetShape, CardSize>> = { small: "small", medium: "medium", large: "large", wide: "medium", row: "medium" };

/** The size a widget of this shape is drawn at: wide and row are drawn as medium, the width they are given aside. */
export const drawnSize = (shape: WidgetShape): CardSize => DRAWN[shape];
