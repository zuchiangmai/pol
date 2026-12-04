import type { HomeLayout } from "@pol/apps";
import { forPerson, type Standing } from "@pol/contract/market";
import type { HomePageId, WidgetOffer, WidgetShape } from "./model.ts";
import { type CardSize, pagesOf } from "./tiles.ts";

/** The home's own pages, in the order they stand: 活动, 分享, 城里, and 管理 for the city's coordinators. */
export const HOME_PAGES: readonly HomePageId[] = ["events", "share", "city", "admin"];

/** The page the person adds to the home, 我的一页: theirs to fill, and to take off again. */
export const MY_PAGE = "mine";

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

const widgetsOn = (home: HomeLayout, id: string): readonly string[] | undefined => home.pages.find((page) => page.id === id)?.widgets;

/** One page of the home as this person sees it: which page, and the widgets on it they can see, in order. */
export interface ShownPage {
  readonly id: string;
  readonly widgets: readonly WidgetOffer[];
}

/**
 * The pages this person sees: the home's own in HOME_PAGES' order, 管理 only for the city's coordinators, then 我的一页
 * when the person added it; a page this version does not know of not at all. On each page, the widgets offered here and
 * for this person, in the order the person left them. A page of the home's own with no widget on it is left out,
 * except while the home is edited, so that it can be filled again; 我的一页 always stands.
 */
export function pagesFor(
  home: HomeLayout,
  offers: readonly WidgetOffer[],
  here: Standing | undefined,
  editing: boolean,
): readonly ShownPage[] {
  const offered = new Map(offers.map((offer) => [offer.id, offer]));
  const mine = home.pages.some((page) => page.id === MY_PAGE);
  return [...HOME_PAGES, ...(mine ? [MY_PAGE] : [])].flatMap((id): ShownPage[] => {
    if (id === "admin" && !forPerson(["coordinator"], here)) return [];
    const widgets = (widgetsOn(home, id) ?? []).flatMap((widget) => {
      const offer = offered.get(widget);
      return offer && forPerson(offer.for ?? [], here) ? [offer] : [];
    });
    return widgets.length === 0 && id !== MY_PAGE && !editing ? [] : [{ id, widgets }];
  });
}

/** One screen of a page of the home: which page, and the widgets that fit on this screen of it. */
export interface PageScreen {
  readonly key: string;
  readonly page: string;
  readonly widgets: readonly WidgetOffer[];
}

/**
 * The screens the pages take, in order: a page whose widgets do not fit in `perPage` cells (`cells` says how many one
 * covers) goes on over as many screens as it needs, and a page with none still has one, empty.
 */
export function screensOf(pages: readonly ShownPage[], perPage: number, cells: (widget: WidgetOffer) => number): readonly PageScreen[] {
  return pages.flatMap((page) => {
    const split = pagesOf(page.widgets, perPage, cells);
    return (split.length > 0 ? split : [[]]).map((widgets, n) => ({ key: `${page.id}:${n}`, page: page.id, widgets }));
  });
}

/** The page widget `id` stands on, if it is on the home. */
export const pageOf = (home: HomeLayout, id: string): string | undefined => home.pages.find((page) => page.widgets.includes(id))?.id;

/** The home with widget `id` last on page `page` (and on no other), the page added last when the home has none of it. */
export function withWidget(home: HomeLayout, page: string, id: string): HomeLayout {
  const pages = home.pages.map((one) => ({
    id: one.id,
    widgets: [...one.widgets.filter((widget) => widget !== id), ...(one.id === page ? [id] : [])],
  }));
  return { pages: pages.some((one) => one.id === page) ? pages : [...pages, { id: page, widgets: [id] }] };
}

/** The home with widget `id` taken off. */
export const withoutWidget = (home: HomeLayout, id: string): HomeLayout => ({
  pages: home.pages.map((page) => ({ id: page.id, widgets: page.widgets.filter((widget) => widget !== id) })),
});

/** The home with 我的一页 added last, empty; the home as it was when it has one. */
export const withMyPage = (home: HomeLayout): HomeLayout =>
  home.pages.some((page) => page.id === MY_PAGE) ? home : { pages: [...home.pages, { id: MY_PAGE, widgets: [] }] };

/** The home with 我的一页 and its widgets taken off. */
export const withoutMyPage = (home: HomeLayout): HomeLayout => ({ pages: home.pages.filter((page) => page.id !== MY_PAGE) });

const DRAWN: Readonly<Record<WidgetShape, CardSize>> = { small: "small", medium: "medium", large: "large", wide: "medium", row: "medium" };

/** The size a widget of this shape is drawn at: wide and row are drawn as medium, the width they are given aside. */
export const drawnSize = (shape: WidgetShape): CardSize => DRAWN[shape];
