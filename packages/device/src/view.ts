// What an app draws (zumind 0132): plain data, drawn by the kernel. An app
// never touches the DOM, so it holds no element, no ref and no raw HTML. The
// renderer takes only the tags and properties listed here, and links only to
// http(s) addresses; anything else fails as it is drawn. Three tags the
// kernel draws itself: `icon` (one of the page's icons), `qr` (a QR code of a
// string) and `sigil` (V0.2's 5×5 mark of an identity), as SVG it builds.

import { sha256, toHex } from "@pol/zu";
import { encode as qrEncode } from "uqr";

export const TAGS = [
  "div",
  "section",
  "header",
  "footer",
  "p",
  "span",
  "strong",
  "em",
  "small",
  "code",
  "h1",
  "h2",
  "h3",
  "ul",
  "ol",
  "li",
  "a",
  "button",
  "input",
  "label",
  "textarea",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "article",
  "nav",
  "aside",
  "h4",
  "h5",
  "b",
  "i",
  "hr",
  "icon",
  "qr",
  "dl",
  "dt",
  "dd",
  "sigil",
  "select",
  "option",
] as const;

export type Tag = (typeof TAGS)[number];

export interface ViewProps {
  readonly class?: string;
  /** For `icon` only: the name of one of the page's icons, such as "a-wave" or "i-check". */
  readonly name?: string;
  readonly href?: string;
  readonly title?: string;
  /** For `qr`, the text it encodes; for inputs, what is in the field. */
  readonly value?: string;
  readonly placeholder?: string;
  readonly type?: "text" | "number" | "checkbox" | "password" | "search" | "file" | "date" | "time" | "datetime-local";
  /** For `accept` on a file input: the file types it offers, such as ".js". */
  readonly accept?: string;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly onClick?: () => void;
  readonly onInput?: (value: string) => void;
  readonly onToggle?: (checked: boolean) => void;
  /** For a file input: the file the person picked, read by the kernel as text. The app gets no File, only this. */
  readonly onFile?: (file: PickedFile) => void;
  /**
   * CSS custom properties for the page's own styles to read, such as a
   * visa's hue `{ "--h": 212 }`. Numbers only: no `url()`, no strings, and no
   * other property, so an app cannot place or dress an element beyond what
   * the page's CSS does with the number.
   */
  readonly vars?: Readonly<Record<string, number>>;
  /** For `sigil`: its width and height in pixels. */
  readonly size?: number;
  /**
   * Makes a scroll-snap row of pages (a passport's booklet) a pager: `page`
   * is the child the app shows first, `per` how many it last saw at once.
   * The kernel scrolls to `page` when the app changes it, turns pages with
   * the arrow keys, and calls `onPage` when the person has scrolled
   * elsewhere, or when the width shows another number of pages at once.
   */
  readonly pager?: Pager;
}

export interface PickedFile {
  readonly name: string;
  /** Its size in bytes. */
  readonly size: number;
  readonly text: string;
}

export interface Pager {
  readonly page: number;
  readonly per: number;
  readonly onPage: (page: number, per: number) => void;
}

export interface ViewElement {
  readonly tag: Tag;
  readonly props: ViewProps;
  readonly children: readonly View[];
}

export type View = string | number | boolean | null | undefined | ViewElement | readonly View[];

/** Builds a view element. */
export function v(tag: Tag, props: ViewProps = {}, ...children: View[]): ViewElement {
  return { tag, props, children };
}

export class RenderError extends Error {
  override name = "RenderError";
}

const ALLOWED_TAGS: ReadonlySet<string> = new Set(TAGS);

/**
 * Draws a view into DOM nodes. `report` receives what an app's callback
 * throws or rejects with, so one broken button does not break the page;
 * `after` runs once a callback has finished, for the shell to draw again.
 */
export function renderView(view: View, doc: Document, report: (err: unknown) => void = () => {}, after: () => void = () => {}): Node {
  if (view === null || view === undefined || typeof view === "boolean") return doc.createTextNode("");
  if (typeof view === "string" || typeof view === "number") return doc.createTextNode(String(view));
  if (Array.isArray(view)) {
    const fragment = doc.createDocumentFragment();
    for (const child of view as readonly View[]) fragment.append(renderView(child, doc, report, after));
    return fragment;
  }
  const element = view as ViewElement;
  if (!ALLOWED_TAGS.has(element.tag)) throw new RenderError(`the renderer does not draw <${String(element.tag)}>`);
  if (element.tag === "icon") return drawIcon(element, doc);
  if (element.tag === "qr") return drawQr(element, doc);
  if (element.tag === "sigil") return drawSigil(element, doc);
  const node = doc.createElement(element.tag);
  // `then` runs once the callback is done. Typing does not draw again by itself, so a field is not replaced under
  // every keystroke; an app whose page follows the text asks to be drawn (slots.refresh), and redrawInto keeps the caret.
  const guard =
    <A extends unknown[]>(fn: (...args: A) => unknown, then: () => void = after) =>
    (...args: A): void => {
      try {
        void Promise.resolve(fn(...args)).then(then, (err: unknown) => {
          report(err);
          then();
        });
      } catch (err) {
        report(err);
        then();
      }
    };
  for (const [name, value] of Object.entries(element.props)) {
    if (value === undefined) continue;
    switch (name) {
      case "class":
        node.className = String(value);
        break;
      case "title":
      case "placeholder":
        node.setAttribute(name, String(value));
        break;
      case "href":
        if (element.tag !== "a") throw new RenderError(`<${element.tag}> takes no href`);
        node.setAttribute("href", safeHref(String(value), doc));
        node.setAttribute("rel", "noopener noreferrer");
        break;
      case "value":
        (node as HTMLInputElement).value = String(value);
        break;
      case "type":
        if (element.tag !== "input") throw new RenderError(`<${element.tag}> takes no type`);
        node.setAttribute("type", String(value));
        break;
      case "accept":
        if (element.props.type !== "file") throw new RenderError(`<${element.tag}> takes no accept`);
        node.setAttribute("accept", String(value));
        break;
      case "checked":
        (node as HTMLInputElement).checked = Boolean(value);
        break;
      case "disabled":
        (node as HTMLButtonElement).disabled = Boolean(value);
        break;
      case "onClick": {
        // The innermost handler takes the click: an app has no event to stop it on,
        // and a button inside a clickable card means the button.
        const onClick = guard(value as () => void);
        node.addEventListener("click", (event) => {
          event.stopPropagation();
          onClick();
        });
        if (!NATIVE.has(element.tag)) {
          // Something clickable that is not a button is still reached and pressed from the keyboard.
          node.setAttribute("role", "button");
          node.tabIndex = 0;
          node.addEventListener("keydown", (event) => {
            const { key } = event as KeyboardEvent;
            if (key !== "Enter" && key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            onClick();
          });
        }
        break;
      }
      case "onInput": {
        // While an input method composes (pinyin, kana), the text in the field is not yet what the person means,
        // and a redraw then would end the composition: the app hears the text once it is composed.
        const onInput = guard(value as (text: string) => void, () => {});
        const send = (): void => onInput((node as HTMLInputElement).value);
        node.addEventListener("input", (event) => {
          if (!(event as InputEvent).isComposing) send();
        });
        node.addEventListener("compositionend", send);
        break;
      }
      case "onToggle": {
        const onToggle = guard(value as (checked: boolean) => void);
        node.addEventListener("change", () => onToggle((node as HTMLInputElement).checked));
        break;
      }
      case "onFile": {
        if (element.props.type !== "file") throw new RenderError(`<${element.tag}> takes no onFile`);
        const onFile = guard(value as (file: PickedFile) => void);
        node.addEventListener("change", () => {
          const file = (node as HTMLInputElement).files?.[0];
          if (!file) return;
          void file.text().then(
            (text) => onFile({ name: file.name, size: file.size, text }),
            (err: unknown) => report(err),
          );
          // The same file picked again is a change too.
          (node as HTMLInputElement).value = "";
        });
        break;
      }
      case "size":
        throw new RenderError(`<${element.tag}> takes no size`);
      case "pager":
        makePager(node, value as Pager, guard);
        break;
      case "vars":
        for (const [key, number] of Object.entries(value as Record<string, unknown>)) {
          if (!VAR_NAME.test(key)) throw new RenderError(`not a CSS variable name: ${key}`);
          if (typeof number !== "number" || !Number.isFinite(number)) throw new RenderError(`${key} takes a number`);
          node.style.setProperty(key, String(number));
        }
        break;
      default:
        throw new RenderError(`<${element.tag}> takes no ${name}`);
    }
  }
  for (const child of element.children) node.append(renderView(child, doc, report, after));
  // A select shows the option its value names, and the options are only there now.
  if (element.tag === "select" && element.props.value !== undefined) (node as HTMLSelectElement).value = String(element.props.value);
  return node;
}

const VAR_NAME = /^--[a-z][a-z0-9-]*$/;
/** Tags the browser already lets the keyboard reach and press. */
const NATIVE: ReadonlySet<string> = new Set(["button", "a", "input", "textarea", "label", "select"]);
const ICON_NAME = /^[aip]-[a-z]+$/;
const SVG = "http://www.w3.org/2000/svg";

/**
 * An icon (a-, i-) or a picture (p-) from the page's own sprite: `<use>` can only point inside the page, and only
 * to a name of this form.
 */
function drawIcon(element: ViewElement, doc: Document): Node {
  const { name, class: className, ...rest } = element.props;
  if (Object.keys(rest).length > 0) throw new RenderError(`<icon> takes only name and class`);
  if (name === undefined || !ICON_NAME.test(name)) throw new RenderError(`not an icon name: ${String(name)}`);
  const svg = doc.createElementNS(SVG, "svg");
  if (className !== undefined) svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = doc.createElementNS(SVG, "use");
  use.setAttribute("href", `#${name}`);
  svg.append(use);
  return svg;
}

/** A QR code of `value`: one path of dark squares, built here; nothing the app passes becomes markup. */
function drawQr(element: ViewElement, doc: Document): Node {
  const { value, class: className, ...rest } = element.props;
  if (Object.keys(rest).length > 0) throw new RenderError(`<qr> takes only value and class`);
  if (typeof value !== "string") throw new RenderError("<qr> takes a value to encode");
  let data: boolean[][];
  try {
    ({ data } = qrEncode(value, { ecc: "L", border: 0 }));
  } catch {
    throw new RenderError(`too long for a QR code: ${value.length} characters`);
  }
  let d = "";
  data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) d += `M${x} ${y}h1v1h-1z`;
    });
  });
  const svg = doc.createElementNS(SVG, "svg");
  if (className !== undefined) svg.setAttribute("class", className);
  svg.setAttribute("viewBox", `0 0 ${data.length} ${data.length}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "QR");
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

/** V0.2's mark of an identity: a 5×5 pattern, mirrored, from the hash of `value`; the same person looks the same everywhere. */
function drawSigil(element: ViewElement, doc: Document): Node {
  const { value, size, class: className, ...rest } = element.props;
  if (Object.keys(rest).length > 0) throw new RenderError(`<sigil> takes only value, size and class`);
  if (typeof value !== "string") throw new RenderError("<sigil> takes a value");
  const px = size ?? 36;
  if (!Number.isFinite(px) || px <= 0) throw new RenderError("<sigil> takes a size in pixels");
  const bytes = sha256(new TextEncoder().encode(value));
  const hex = toHex(bytes);
  const b = (i: number): number => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  const hue = Math.round((b(0) / 256) * 360);
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("class", className === undefined ? "sigil" : `sigil ${className}`);
  svg.setAttribute("viewBox", "-1 -1 7 7");
  svg.setAttribute("width", String(px));
  svg.setAttribute("height", String(px));
  svg.setAttribute("aria-hidden", "true");
  const ground = doc.createElementNS(SVG, "rect");
  for (const [k, v] of [
    ["x", "-1"],
    ["y", "-1"],
    ["width", "7"],
    ["height", "7"],
    ["rx", "1.2"],
    ["fill", `hsl(${hue} 40% 88%)`],
  ])
    ground.setAttribute(k as string, v as string);
  const cells = doc.createElementNS(SVG, "g");
  cells.setAttribute("fill", `hsl(${hue} 50% 30%)`);
  cells.setAttribute("shape-rendering", "crispEdges");
  const cell = (x: number, y: number): void => {
    const r = doc.createElementNS(SVG, "rect");
    for (const [k, v] of [
      ["x", x],
      ["y", y],
      ["width", 1],
      ["height", 1],
    ] as const)
      r.setAttribute(k, String(v));
    cells.append(r);
  };
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      if (b(1 + y * 3 + x) & 1) {
        cell(x, y);
        if (x < 2) cell(4 - x, y);
      }
    }
  }
  svg.append(ground, cells);
  return svg;
}

/** A pager's state lives on its own element (AGENTS.md: shared state has an owner); a redraw hands it to the new element. */
const PAGER = Symbol("pol.pager");

interface PagerState {
  readonly page: number;
  readonly per: number;
  readonly onPage: (page: number, per: number) => void;
  /** When the person last moved it by hand; a redraw then does not pull it back. */
  movedAt: number;
}

type PagerElement = Element & { [PAGER]?: PagerState };

const pagerOf = (el: Element): PagerState | undefined => (el as PagerElement)[PAGER];

function makePager(
  node: HTMLElement,
  pager: Pager,
  guard: <A extends unknown[]>(fn: (...args: A) => unknown) => (...args: A) => void,
): void {
  const state: PagerState = { page: pager.page, per: pager.per, onPage: guard(pager.onPage), movedAt: 0 };
  (node as PagerElement)[PAGER] = state;
  node.tabIndex = 0;
  for (const kind of ["wheel", "touchstart", "pointerdown"])
    node.addEventListener(
      kind,
      () => {
        state.movedAt = Date.now();
      },
      { passive: true },
    );
  let settle: ReturnType<typeof setTimeout> | undefined;
  node.addEventListener("scroll", () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      // A redraw may have replaced this element meanwhile; a detached one measures nothing.
      if (!node.isConnected) return;
      const at = whereIs(node);
      if (at.page !== pager.page || at.per !== pager.per) state.onPage(at.page, at.per);
    }, 120);
  });
  node.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    state.movedAt = Date.now();
    node.scrollBy({ left: (event.key === "ArrowRight" ? 1 : -1) * node.clientWidth, behavior: "smooth" });
  });
}

/** The first child at least half in view, and how many children fit across. */
function whereIs(node: Element): { page: number; per: number } {
  const box = node.getBoundingClientRect();
  const children = [...node.children];
  const width = children[0]?.getBoundingClientRect().width ?? 0;
  const per = width > 0 ? Math.max(1, Math.round(box.width / width)) : 1;
  const page = children.findIndex((child) => {
    const r = child.getBoundingClientRect();
    const seen = Math.min(r.right, box.right) - Math.max(r.left, box.left);
    return r.width > 0 && seen >= r.width / 2;
  });
  return { page: Math.max(0, page), per };
}

/**
 * After a redraw: go on to the page the app asked for (a redraw may have cut
 * the last move short), or tell the app how many pages fit now. While the
 * person is moving it by hand, leave it: its scroll tells the app where it is.
 */
function placePagers(box: Element, before: ReadonlyMap<string, number>): void {
  for (const node of box.querySelectorAll("*")) {
    const pager = pagerOf(node);
    if (!pager) continue;
    const movedAt = before.get(pathOf(box, node).join("/"));
    if (movedAt !== undefined) pager.movedAt = movedAt;
    const at = whereIs(node);
    const el = node as HTMLElement;
    if (pager.page !== at.page && Date.now() - pager.movedAt >= 800) {
      const fresh = movedAt === undefined;
      node.children[pager.page]?.scrollIntoView({ behavior: fresh ? "instant" : "smooth", block: "nearest", inline: "start" });
      // Snapping comes back once the move has stopped; on the way it would pull the page back to where it was.
      let back: ReturnType<typeof setTimeout> | undefined;
      const snap = (): void => {
        clearTimeout(back);
        el.style.removeProperty("scroll-snap-type");
      };
      el.addEventListener("scrollend", snap, { once: true });
      back = setTimeout(snap, 900);
      continue;
    }
    el.style.removeProperty("scroll-snap-type");
    if (pager.page === at.page && pager.per !== at.per) pager.onPage(at.page, at.per);
  }
}

/** Only http(s) addresses, relative ones included; never javascript:, data: or the like. */
function safeHref(href: string, doc: Document): string {
  let url: URL;
  try {
    url = new URL(href, doc.baseURI);
  } catch {
    throw new RenderError(`not an address: ${href}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RenderError(`links go to http(s) only, not ${url.protocol}`);
  return url.href;
}

/**
 * Puts freshly drawn nodes in `box` in place of what was there, keeping what
 * the person had: how far each part was scrolled (a passport's pages, a long
 * list), and which field had the caret. A redraw builds new nodes, so both
 * carry over by position: the element at the same child path.
 */
export function redrawInto(box: Element, nodes: readonly Node[]): void {
  const scrolled: [path: number[], left: number, top: number][] = [];
  for (const el of box.querySelectorAll("*")) {
    if (el.scrollLeft !== 0 || el.scrollTop !== 0) scrolled.push([pathOf(box, el), el.scrollLeft, el.scrollTop]);
  }
  const active = box.ownerDocument.activeElement;
  const focused = active && active !== box && box.contains(active) ? pathOf(box, active) : undefined;
  const caret = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? caretOf(active) : undefined;
  // Each pager's hand-moved time, by position, for the element that takes its place.
  const pages = new Map<string, number>();
  for (const el of box.querySelectorAll("*")) {
    const pager = pagerOf(el);
    if (pager) pages.set(pathOf(box, el).join("/"), pager.movedAt);
  }

  box.replaceChildren(...nodes);

  for (const [path, left, top] of scrolled) {
    const el = at(box, path);
    // Put a pager back where it was without snapping: a snap now would cut short a move a redraw is carrying on.
    if (el && pagerOf(el)) (el as HTMLElement).style.setProperty("scroll-snap-type", "none");
    el?.scrollTo({ left, top, behavior: "instant" });
  }
  placePagers(box, pages);
  const again = focused && at(box, focused);
  if (again instanceof HTMLElement) {
    again.focus({ preventScroll: true });
    if (caret && (again instanceof HTMLInputElement || again instanceof HTMLTextAreaElement)) {
      again.setSelectionRange(caret[0], caret[1]);
    }
  }
}

function pathOf(box: Element, el: Element): number[] {
  const path: number[] = [];
  for (let node: Element = el; node !== box && node.parentElement; node = node.parentElement) {
    path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
  }
  return path;
}

function at(box: Element, path: readonly number[]): Element | undefined {
  let node: Element | undefined = box;
  for (const i of path) node = node?.children[i];
  return node;
}

/** The selection in a field, where the field has one (a checkbox does not). */
function caretOf(field: HTMLInputElement | HTMLTextAreaElement): [number, number] | undefined {
  try {
    const { selectionStart, selectionEnd } = field;
    return selectionStart === null || selectionEnd === null ? undefined : [selectionStart, selectionEnd];
  } catch {
    return undefined;
  }
}
