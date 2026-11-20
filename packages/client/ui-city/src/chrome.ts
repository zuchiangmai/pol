// The shell's chrome drawn by hand, moved as it was out of apps/web main.ts
// (P1b): the small DOM helpers the shell's pages are drawn with, an app's
// mark, and V0.2's bar at the top of a page with the city's mark at its end.
// The bar is the city's (it says how the way to the city stands and opens
// the city's sheet), so it is ui-city's service that draws it (index.ts).
// P2 rewrites these as components.

import { isPicture, renderView, v } from "@pol/device";
import type { ArtName } from "@pol/ui-theme/art";
import type { CityStatus } from "./status.ts";

export type Child = Node | string | false | undefined;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** An element whose only content is a picture, given a name a screen reader says. */
export function labelled<E extends HTMLElement>(el: E, label: string): E {
  el.setAttribute("aria-label", label);
  return el;
}

/** Markup the page itself holds (the sprites' symbols, packages/client/ui-theme) as a node; never anything a record or an app gave. */
function svgOf(markup: string): Element {
  const box = document.createElement("i");
  box.innerHTML = markup;
  return box.firstElementChild as Element;
}
export const sprite = (name: string): Element => svgOf(`<svg aria-hidden="true"><use href="#${name}"/></svg>`);
/** The kernel's mark of an identity or a city, as the renderer draws it. */
export const sigilOf = (value: string, size: number): Node => renderView(v("sigil", { value, size }), document);

/** The seven colors a listing with a plain icon picks from (market.ts COLORS), as a tile's ground and ink. */
const APP_COLORS: Record<string, { c: string; l: string }> = {
  blue: { c: "#2e6fa6", l: "#eaf3fb" },
  ink: { c: "#14202b", l: "#dce3ea" },
  green: { c: "#3e7b3b", l: "#e4eccb" },
  violet: { c: "#4a3a7a", l: "#e4def5" },
  clay: { c: "#c8643c", l: "#fbe3d2" },
  teal: { c: "#1f6f6b", l: "#d2efea" },
  rose: { c: "#4e1f2b", l: "#f4d9df" },
};
const ICON_NAME = /^[aip]-[a-z]+$/;
export type Marked = { readonly icon: string; readonly color: string };
/** An app's mark: one of the city's pictures, which has its own ground, or a plain icon on one of the seven colors. */
export const markOf = (a: Marked): Element => sprite(ICON_NAME.test(a.icon) ? a.icon : "a-sheet");
export const markClass = (a: Marked): string => (isPicture(a.icon) && ICON_NAME.test(a.icon) ? a.icon : "app");
export function colorInto(el: HTMLElement, a: Marked): void {
  if (isPicture(a.icon)) return;
  const color = APP_COLORS[a.color] ?? APP_COLORS.blue;
  el.style.setProperty("--c", color?.c ?? "");
  el.style.setProperty("--l", color?.l ?? "");
}

/** The small square with a picture in a page's bar. */
export const dotOf = (art: ArtName, ground = ""): HTMLElement => h("span", { class: `dot p-${art} ${ground}`.trim() }, sprite(`p-${art}`));

/** The bar's picture for an app's page: the app's own mark, as on its tile. */
export function appDotOf(app: Marked | undefined): HTMLElement {
  const dot = h("span", { class: `dot ${app ? markClass(app) : "app"}` }, markOf(app ?? { icon: "a-sheet", color: "blue" }));
  if (app) colorInto(dot, app);
  return dot;
}

/** What the bar needs of the page: the way back and its name, the city's name and mark, and how the way to it stands. */
export interface BarEnv {
  /** The back button's name: 返回 or 返回桌面 (ui-layout backTitle). */
  backTitle(): string;
  back(): void;
  cityName(): string;
  citySigil(size: number): Node;
  readonly status: CityStatus;
}

/**
 * V0.2's bar at the top of a page: back to the desktop, the app's picture, its name. At its end, the city's mark,
 * with a word beside it when there is something to know about the way to the city; pressing it opens the city's sheet.
 * `named: false` is for a page that says its own name under the bar (工坊, 出品, 设置, an app's page): the picture
 * stands for the name there, so the name is not said twice.
 */
export function barOf(env: BarEnv, title: string, dot: HTMLElement, named = true): HTMLElement {
  if (!named) dot.title = title;
  return h(
    "div",
    { class: "v2bar" },
    labelled(h("button", { class: "sq dark", title: env.backTitle(), onclick: () => env.back() }, sprite("i-left")), env.backTitle()),
    dot,
    named && h("h1", {}, title),
    // The city's name is said in words a screen reader reads, beside the word on the link (an aria-label would hide that word).
    h(
      "button",
      { class: "city-mark", title: env.cityName(), onclick: () => env.status.open() },
      h("i", {}, env.citySigil(24)),
      h("span", { class: "visually-hidden" }, env.cityName()),
      env.status.word(),
    ),
  );
}

/** A page the desktop opens, under V0.2's bar. */
export function pageOf(env: BarEnv, title: string, art: ArtName, ...children: Child[]): HTMLElement {
  return h("div", { class: "v2page" }, barOf(env, title, dotOf(art)), h("div", { class: "body" }, env.status.line(), ...children));
}
