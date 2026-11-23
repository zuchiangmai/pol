// What an app draws (zumind 0132): plain data, drawn by the kernel. An app
// never touches the DOM, so it holds no element, no ref and no raw HTML. The
// renderer takes only the tags and properties listed here, and links only to
// http(s) addresses; anything else fails as it is drawn. Three tags the
// kernel draws itself: `icon` (one of the page's icons), `qr` (a QR code of a
// string) and `sigil` (V0.2's 5×5 mark of an identity), as SVG it builds.
//
// This file is the half that touches no DOM: the types, `v`, and `checkView`,
// which says whether a tree may be drawn and what each element of it comes
// to. @pol/ui's TreeView draws what `checkView` returns, as React elements
// (the kernel's own DOM renderer, render.ts, is deleted). The figures (an
// icon's address, a QR code's path, a sigil's cells), the guard around an
// app's callbacks and a pager's geometry are here too, for the same reason.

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

/** The tags drawn as the HTML element of the same name; `icon`, `qr` and `sigil` are drawn by the kernel as SVG. */
export type HtmlTag = Exclude<Tag, "icon" | "qr" | "sigil">;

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

// ------------------------------------------------------------------ a checked tree

/** A tree that may be drawn: text, nothing (null, false, undefined), checked elements, and lists of them. */
export type CheckedView = string | null | CheckedNode | readonly CheckedView[];

export type CheckedNode = CheckedElement | CheckedIcon | CheckedQr | CheckedSigil;

/** An HTML element: its properties checked, in the order the app gave them, and its children. */
export interface CheckedElement {
  readonly kind: "element";
  readonly tag: HtmlTag;
  readonly props: readonly CheckedProp[];
  readonly children: readonly CheckedView[];
  /**
   * It takes a click and the browser does not let the keyboard reach and press it (it is not a button, a link or a
   * field): a renderer makes it a button for the keyboard and for screen readers.
   */
  readonly pressable: boolean;
}

/** One property of an element, as it is drawn: an address resolved, text as text, a CSS variable's number as text. */
export type CheckedProp =
  | { readonly name: "class" | "title" | "placeholder" | "type" | "accept" | "value"; readonly value: string }
  /** An http(s) address, resolved against the page's; a renderer adds rel="noopener noreferrer". */
  | { readonly name: "href"; readonly value: string }
  | { readonly name: "checked" | "disabled"; readonly value: boolean }
  | { readonly name: "onClick"; readonly value: () => unknown }
  | { readonly name: "onInput"; readonly value: (text: string) => unknown }
  | { readonly name: "onToggle"; readonly value: (checked: boolean) => unknown }
  | { readonly name: "onFile"; readonly value: (file: PickedFile) => unknown }
  | { readonly name: "pager"; readonly value: Pager }
  | { readonly name: "vars"; readonly value: readonly (readonly [name: string, value: string])[] };

export interface CheckedIcon {
  readonly kind: "icon";
  /** Where `<use>` points: `#` and the icon's name. */
  readonly href: string;
  readonly class: string | undefined;
}

export interface CheckedQr {
  readonly kind: "qr";
  readonly class: string | undefined;
  readonly figure: QrFigure;
}

export interface CheckedSigil {
  readonly kind: "sigil";
  /** The classes it is drawn with: always `sigil`, then the app's. */
  readonly class: string;
  /** Its width and height in pixels. */
  readonly size: number;
  readonly figure: SigilFigure;
}

const ALLOWED_TAGS: ReadonlySet<string> = new Set(TAGS);
const VAR_NAME = /^--[a-z][a-z0-9-]*$/;
/** Tags the browser already lets the keyboard reach and press. */
const NATIVE: ReadonlySet<string> = new Set(["button", "a", "input", "textarea", "label", "select"]);
const ICON_NAME = /^[aip]-[a-z]+$/;

/**
 * Checks a tree an app drew and says what each element comes to, or throws a RenderError for the first thing in it
 * (an element's properties, then its children, in order) that the renderer does not draw. `base` is the address
 * relative links are read against: the page's.
 */
export function checkView(view: View, base: string): CheckedView {
  if (view === null || view === undefined || typeof view === "boolean") return null;
  if (typeof view === "string" || typeof view === "number") return String(view);
  if (Array.isArray(view)) {
    const list: CheckedView[] = [];
    for (const child of view as readonly View[]) list.push(checkView(child, base));
    return list;
  }
  return checkElement(view as ViewElement, base);
}

function checkElement(element: ViewElement, base: string): CheckedNode {
  if (!ALLOWED_TAGS.has(element.tag)) throw new RenderError(`the renderer does not draw <${String(element.tag)}>`);
  if (element.tag === "icon") return checkIcon(element);
  if (element.tag === "qr") return checkQr(element);
  if (element.tag === "sigil") return checkSigil(element);
  const tag = element.tag;
  const props: CheckedProp[] = [];
  for (const [name, value] of Object.entries(element.props)) {
    if (value === undefined) continue;
    switch (name) {
      case "class":
      case "title":
      case "placeholder":
      case "value":
        props.push({ name, value: String(value) });
        break;
      case "href":
        if (tag !== "a") throw new RenderError(`<${tag}> takes no href`);
        props.push({ name, value: safeHref(String(value), base) });
        break;
      case "type":
        if (tag !== "input") throw new RenderError(`<${tag}> takes no type`);
        props.push({ name, value: String(value) });
        break;
      case "accept":
        if (element.props.type !== "file") throw new RenderError(`<${tag}> takes no accept`);
        props.push({ name, value: String(value) });
        break;
      case "checked":
      case "disabled":
        props.push({ name, value: Boolean(value) });
        break;
      case "onClick":
        props.push({ name, value: value as () => unknown });
        break;
      case "onInput":
        props.push({ name, value: value as (text: string) => unknown });
        break;
      case "onToggle":
        props.push({ name, value: value as (checked: boolean) => unknown });
        break;
      case "onFile":
        if (element.props.type !== "file") throw new RenderError(`<${tag}> takes no onFile`);
        props.push({ name, value: value as (file: PickedFile) => unknown });
        break;
      case "size":
        throw new RenderError(`<${tag}> takes no size`);
      case "pager":
        props.push({ name, value: value as Pager });
        break;
      case "vars": {
        const vars: [string, string][] = [];
        for (const [key, number] of Object.entries(value as Record<string, unknown>)) {
          if (!VAR_NAME.test(key)) throw new RenderError(`not a CSS variable name: ${key}`);
          if (typeof number !== "number" || !Number.isFinite(number)) throw new RenderError(`${key} takes a number`);
          vars.push([key, String(number)]);
        }
        props.push({ name, value: vars });
        break;
      }
      default:
        throw new RenderError(`<${tag}> takes no ${name}`);
    }
  }
  const children: CheckedView[] = [];
  for (const child of element.children) children.push(checkView(child, base));
  const pressable = !NATIVE.has(tag) && props.some((prop) => prop.name === "onClick");
  return { kind: "element", tag, props, children, pressable };
}

function checkIcon(element: ViewElement): CheckedIcon {
  const { name, class: className, ...rest } = element.props;
  if (Object.keys(rest).length > 0) throw new RenderError(`<icon> takes only name and class`);
  return { kind: "icon", href: iconHref(name), class: className === undefined ? undefined : String(className) };
}

function checkQr(element: ViewElement): CheckedQr {
  const { value, class: className, ...rest } = element.props;
  if (Object.keys(rest).length > 0) throw new RenderError(`<qr> takes only value and class`);
  if (typeof value !== "string") throw new RenderError("<qr> takes a value to encode");
  return { kind: "qr", class: className === undefined ? undefined : String(className), figure: qrFigure(value) };
}

function checkSigil(element: ViewElement): CheckedSigil {
  const { value, size, class: className, ...rest } = element.props;
  if (Object.keys(rest).length > 0) throw new RenderError(`<sigil> takes only value, size and class`);
  if (typeof value !== "string") throw new RenderError("<sigil> takes a value");
  const px = sigilSize(size);
  return { kind: "sigil", class: className === undefined ? "sigil" : `sigil ${className}`, size: px, figure: sigilFigure(value) };
}

/** Only http(s) addresses, relative ones included; never javascript:, data: or the like. */
function safeHref(href: string, base: string): string {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    throw new RenderError(`not an address: ${href}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RenderError(`links go to http(s) only, not ${url.protocol}`);
  return url.href;
}

// ------------------------------------------------------------------ figures

/**
 * Where an icon (a-, i-) or a picture (p-) from the page's own sprite is: `<use>` can only point inside the page, and
 * only to a name of this form.
 */
export function iconHref(name: unknown): string {
  if (typeof name !== "string" || !ICON_NAME.test(name)) throw new RenderError(`not an icon name: ${String(name)}`);
  return `#${name}`;
}

/** A QR code: `size` modules across, and one path of its dark squares, each a unit square. */
export interface QrFigure {
  readonly size: number;
  readonly path: string;
}

/** A QR code of `value`, built here; nothing the app passes becomes markup. */
export function qrFigure(value: string): QrFigure {
  let data: boolean[][];
  try {
    ({ data } = qrEncode(value, { ecc: "L", border: 0 }));
  } catch {
    throw new RenderError(`too long for a QR code: ${value.length} characters`);
  }
  let path = "";
  data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    });
  });
  return { size: data.length, path };
}

/** V0.2's mark of an identity: its two colours, and the cells of its 5×5 pattern, mirrored, left to right, top to bottom. */
export interface SigilFigure {
  readonly ground: string;
  readonly ink: string;
  readonly cells: readonly (readonly [x: number, y: number])[];
}

/** The sigil of `value`, from its hash: the same person looks the same everywhere. */
export function sigilFigure(value: string): SigilFigure {
  const hex = toHex(sha256(new TextEncoder().encode(value)));
  const b = (i: number): number => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  const hue = Math.round((b(0) / 256) * 360);
  const cells: [number, number][] = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      if (b(1 + y * 3 + x) & 1) {
        cells.push([x, y]);
        if (x < 2) cells.push([4 - x, y]);
      }
    }
  }
  return { ground: `hsl(${hue} 40% 88%)`, ink: `hsl(${hue} 50% 30%)`, cells };
}

/** A sigil's width and height in pixels: 36 when not given. */
export function sigilSize(size: number | undefined): number {
  const px = size ?? 36;
  if (!Number.isFinite(px) || px <= 0) throw new RenderError("<sigil> takes a size in pixels");
  return px;
}

// ------------------------------------------------------------------ what renderers share

/**
 * An app's callback as a renderer calls it: what it throws or rejects with goes to `report`, so one broken button does
 * not break the page, and `then` runs once it has finished, for the shell to draw again.
 */
export function guard<A extends unknown[]>(
  fn: (...args: A) => unknown,
  report: (err: unknown) => void,
  then: () => void,
): (...args: A) => void {
  return (...args) => {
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
}

/** How long a pager's scrolling has to rest before it says where it is. */
export const PAGER_SETTLE_MS = 120;
/** For this long after the person moved a pager by hand, a redraw does not pull it to the app's page. */
export const PAGER_HAND_MS = 800;

/** A box as a renderer measures it across the page. */
export interface Span {
  readonly left: number;
  readonly right: number;
  readonly width: number;
}

/** Where a pager is: the first page at least half in view, and how many pages fit across. */
export function pagerAt(box: Span, pages: readonly Span[]): { page: number; per: number } {
  const width = pages[0]?.width ?? 0;
  const per = width > 0 ? Math.max(1, Math.round(box.width / width)) : 1;
  const page = pages.findIndex((r) => {
    const seen = Math.min(r.right, box.right) - Math.max(r.left, box.left);
    return r.width > 0 && seen >= r.width / 2;
  });
  return { page: Math.max(0, page), per };
}

/** What an app registers: props in, a view out. */
export type SlotComponent = (props: Readonly<Record<string, unknown>>) => View;
