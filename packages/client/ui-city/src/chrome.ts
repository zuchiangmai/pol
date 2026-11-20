// For the shell's pages still drawn by hand, until P2 rewrites them, and
// nothing else (P2 ui-desk, ui-identity, ui-notes): the small DOM helpers
// they are drawn with, an app's mark, and V0.2's page under its bar with the
// city's mark (ui-city's service: `page`, `status`), drawn from the city's
// model. The React pages draw the factories city.bar, city.line and
// city.button (client/). This file goes, with those members of the service
// and its row in the exemption list, once ui-desk, ui-identity and ui-notes
// no longer import it.

import type { Source } from "@pol/app-kit/source";
import { renderView, v } from "@pol/device";
import type { ArtName } from "@pol/ui-theme/art";
import { markClass as classOf, type Marked, markColors, markIcon } from "./client/marks.ts";
import type { CityMark } from "./model.ts";

export type { Marked };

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

/** An app's mark: one of the city's pictures, which has its own ground, or a plain icon on one of the seven colors. */
export const markOf = (a: Marked): Element => sprite(markIcon(a));
export const markClass = (a: Marked): string => classOf(a);
export function colorInto(el: HTMLElement, a: Marked): void {
  const color = markColors(a);
  if (!color) return;
  el.style.setProperty("--c", color.c);
  el.style.setProperty("--l", color.l);
}

/** How the page stands with the city, as the pages drawn by hand put it on the page. */
export interface CityStatus {
  /** The word beside the city's mark, kept current for as long as it is on the page; hidden when there is none. */
  word(): HTMLElement;
  /** The line under a page's bar, kept current; hidden when there is nothing to say. */
  line(): HTMLElement;
  /** Opens the city's sheet. */
  open(): void;
}

/** A node kept drawn from `mark` until it has been on the page and is off it again: its page was left. */
function kept(mark: Source<CityMark>, node: HTMLElement, draw: (m: CityMark) => void): HTMLElement {
  let shown = false;
  draw(mark.getSnapshot());
  const off = mark.subscribe(() => {
    if (node.isConnected) shown = true;
    else if (shown) return off();
    draw(mark.getSnapshot());
  });
  return node;
}

export function statusOf(mark: Source<CityMark>, open: () => void, need: () => void, dotLabel: () => string): CityStatus {
  return {
    word() {
      const node = h("span", { class: "city-word" });
      node.hidden = true;
      node.setAttribute("aria-live", "polite");
      // 身份未注册 asks the person for the recovery key, not what the button it is in does.
      node.addEventListener("click", (event) => {
        if (mark.getSnapshot().word?.tone !== "bad") return;
        event.preventDefault();
        event.stopPropagation();
        need();
      });
      // Each write only when it changes something: a write of the same value still restyles the page, which keeps
      // hiding and showing the tooltip of whatever the pointer rests on.
      return kept(mark, node, ({ word }) => {
        const hidden = word === undefined;
        const text = word?.text ?? "";
        const className = `city-word ${word?.tone ?? ""}`.trim();
        const label = word?.tone === "dot" ? dotLabel() : null;
        if (node.hidden !== hidden) node.hidden = hidden;
        if (node.textContent !== text) node.textContent = text;
        if (node.className !== className) node.className = className;
        if (node.getAttribute("aria-label") !== label) {
          if (label === null) node.removeAttribute("aria-label");
          else node.setAttribute("aria-label", label);
        }
      });
    },
    line() {
      const node = h("p", { class: "city-line" });
      node.hidden = true;
      let said = "";
      return kept(mark, node, ({ line }) => {
        const now = line ? `${line.text}\n${line.flow}` : "";
        if (now === said) return;
        said = now;
        node.hidden = line === undefined;
        node.replaceChildren();
        if (!line) return;
        if (line.text !== "") node.append(h("span", {}, line.text));
        node.append(h("i", { class: `city-line-bar ${line.flow}` }));
      });
    },
    open,
  };
}

/** What V0.2's page under its bar needs: the way back and its name, the city's name and mark, and how the way to it stands. */
export interface BarEnv {
  backTitle(): string;
  back(): void;
  cityName(): string;
  citySigil(size: number): Node;
  readonly status: CityStatus;
}

/** A page the desktop opens, under V0.2's bar with the city's mark at its end, the city's line at the top of its body. */
export function pageOf(env: BarEnv, title: string, art: ArtName, ...children: Child[]): HTMLElement {
  const bar = h(
    "div",
    { class: "v2bar" },
    labelled(h("button", { class: "sq dark", title: env.backTitle(), onclick: () => env.back() }, sprite("i-left")), env.backTitle()),
    h("span", { class: `dot p-${art}` }, sprite(`p-${art}`)),
    h("h1", {}, title),
    h(
      "button",
      { class: "city-mark", title: env.cityName(), onclick: () => env.status.open() },
      h("i", {}, env.citySigil(24)),
      h("span", { class: "visually-hidden" }, env.cityName()),
      env.status.word(),
    ),
  );
  return h("div", { class: "v2page" }, bar, h("div", { class: "body" }, env.status.line(), ...children));
}
