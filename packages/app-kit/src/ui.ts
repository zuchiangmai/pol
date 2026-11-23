// The parts every workshop app's page is drawn from. An app draws plain data
// (packages/device view.ts) and brings no styles: the page's own stylesheet
// (@pol/ui src/tree/kit.css) dresses these classes, so apps look like one system
// and an app cannot dress an element any other way.

import type { Tag, View, ViewElement, ViewProps } from "@pol/contract/view";

export type { View };

/** Builds a view element (the same plain data as the kernel's `v`). */
export function v(tag: Tag, props: ViewProps = {}, ...children: View[]): ViewElement {
  return { tag, props, children };
}

export type Tone = "plain" | "accent" | "ok" | "warn" | "bad";

const cls = (...names: (string | false | undefined)[]): string => names.filter(Boolean).join(" ");

/** One of the page's icons (i-* and a-* in its sprite). */
export const icon = (name: string): View => v("icon", { name });

// ------------------------------------------------------------------ frame

export interface PageHead {
  readonly title: string;
  /** One line under the title. */
  readonly sub?: string;
  /** Shown before the title: goes one page up within the app. */
  readonly back?: () => void;
  /** Buttons at the title's end. */
  readonly actions?: View;
}

/** A page of the app: its head, then its body. */
export function page(head: PageHead, ...body: View[]): View {
  return v(
    "div",
    { class: "k-page" },
    v(
      "header",
      { class: "k-head" },
      head.back && v("button", { class: "k-back", title: "返回", onClick: head.back }, icon("i-left")),
      v("div", { class: "k-title" }, v("h2", {}, head.title), head.sub && v("p", {}, head.sub)),
      head.actions && v("div", { class: "k-acts" }, head.actions),
    ),
    ...body,
  );
}

/** A titled part of a page. */
export function section(title: string | undefined, ...children: View[]): View {
  return v("section", { class: "k-sec" }, title && v("h3", {}, title), ...children);
}

/** The pages within a page; `current` is the key of the one shown. */
export function tabs<K extends string>(items: readonly (readonly [K, string])[], current: K, pick: (key: K) => void): View {
  return v(
    "nav",
    { class: "k-tabs" },
    ...items.map(([key, label]) => v("button", { class: cls(key === current && "on"), onClick: () => pick(key) }, label)),
  );
}

// ------------------------------------------------------------------ lists

export interface Row {
  readonly title: View;
  readonly sub?: View;
  /** Before the title: a mark, a date block, an icon. */
  readonly lead?: View;
  /** At the row's end: a chip, a count, a button. */
  readonly end?: View;
  readonly onClick?: () => void;
}

export function row(r: Row): View {
  return v(
    "li",
    { class: cls("k-row", r.onClick && "tap"), ...(r.onClick ? { onClick: r.onClick } : {}) },
    r.lead !== undefined && v("div", { class: "k-lead" }, r.lead),
    v("div", { class: "k-main" }, v("b", {}, r.title), r.sub !== undefined && v("small", {}, r.sub)),
    r.end !== undefined && v("div", { class: "k-end" }, r.end),
  );
}

export const list = (...rows: View[]): View => v("ul", { class: "k-list" }, ...rows);

/** A block that stands alone: a notice, an event, a project. */
export function card(c: {
  readonly title?: View;
  readonly meta?: View;
  readonly body?: View;
  readonly foot?: View;
  readonly onClick?: () => void;
}): View {
  return v(
    "article",
    { class: cls("k-card", c.onClick && "tap"), ...(c.onClick ? { onClick: c.onClick } : {}) },
    c.meta !== undefined && v("small", { class: "k-meta" }, c.meta),
    c.title !== undefined && v("h4", {}, c.title),
    c.body !== undefined && v("div", { class: "k-body" }, c.body),
    c.foot !== undefined && v("footer", {}, c.foot),
  );
}

export const grid = (...cards: View[]): View => v("div", { class: "k-grid" }, ...cards);

/** What a list shows when it has nothing: one line, and at most one thing to do. */
export function empty(text: string, action?: View): View {
  return v("div", { class: "k-empty" }, v("p", {}, text), action);
}

/** Text as its writer broke it into paragraphs. */
export const prose = (text: string): View =>
  v(
    "div",
    { class: "k-prose" },
    ...text
      .split(/\n{2,}/)
      .filter((p) => p.trim() !== "")
      .map((p) => v("p", {}, p)),
  );

// ------------------------------------------------------------------ small parts

export const chip = (text: View, tone: Tone = "plain"): View => v("span", { class: cls("k-chip", tone !== "plain" && tone) }, text);

/**
 * The word on a record written here that the city has not kept yet: 未发送 while the city cannot be reached, 正在发送
 * while it can. Nothing for a record the city has: `unsent(item)` goes where the item's time or author is said.
 */
export const unsent = (item: { readonly pending: boolean }): View =>
  item.pending && v("span", { class: "unsent" }, v("span", { class: "off" }, "未发送"), v("span", { class: "on" }, "正在发送"));

/** A line that says how something went. */
export const note = (text: string, tone: Tone = "plain"): View => v("p", { class: cls("k-note", tone !== "plain" && tone) }, text);

/** Said in place of a feature the city has not provided yet: which service it waits for. */
export const needs = (service: string): View => v("p", { class: "k-note warn" }, `需要本城提供「${service}」服务。`);

/** A number and what it counts. */
export const stat = (value: View, label: string): View => v("div", { class: "k-stat" }, v("b", {}, value), v("small", {}, label));
export const stats = (...items: View[]): View => v("div", { class: "k-stats" }, ...items);

/** A share of a whole, 0 to 1, as a bar. */
export const meter = (share: number, tone: Tone = "accent"): View =>
  v("div", { class: cls("k-meter", tone) }, v("i", { vars: { "--p": Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0)) } }));

/** A label and its value, in a list of facts. */
export const facts = (...pairs: (readonly [string, View] | false | undefined)[]): View =>
  v(
    "dl",
    { class: "k-facts" },
    ...pairs.filter((p): p is readonly [string, View] => Boolean(p)).flatMap(([k, val]) => [v("dt", {}, k), v("dd", {}, val)]),
  );

/** A date as a small block: the month over the day. */
export const dateBlock = (month: number, dayOfMonth: number): View =>
  v("div", { class: "k-date" }, v("small", {}, `${month}月`), v("b", {}, dayOfMonth));

/** A QR code of `value`, at a size a phone reads across a table. */
export const qr = (value: string): View => v("div", { class: "k-qr" }, v("qr", { value }));

/** A link out of the app; nothing when the address is not http(s). */
export function link(label: string, url: string | undefined): View {
  return url !== undefined && /^https?:\/\//.test(url) ? v("a", { class: "k-link", href: url }, label) : label;
}

/** A person: the kernel's mark of their DID, and a name or the DID's end. */
export function who(did: string, name?: string): View {
  return v("span", { class: "k-who" }, v("sigil", { value: did, size: 20 }), v("span", {}, name ?? short(did)));
}

/** The last characters of a DID, enough to tell two apart on a page. */
export const short = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);

// ------------------------------------------------------------------ doing

export interface ButtonOptions {
  readonly tone?: "accent" | "plain" | "ghost" | "bad";
  readonly disabled?: boolean;
  readonly icon?: string;
  readonly small?: boolean;
  /** The button's work needs the city's answer (a `confirmed` write): with no way to the city it says 要联网 and is not pressed. */
  readonly net?: boolean;
}

export function button(label: string, onClick: () => void, options: ButtonOptions = {}): View {
  return v(
    "button",
    {
      class: cls("k-btn", options.tone ?? "plain", options.small && "sm", options.net && "net"),
      onClick,
      ...(options.disabled ? { disabled: true } : {}),
    },
    options.icon && icon(options.icon),
    label,
  );
}

/** Buttons side by side, the main one last. */
export const actions = (...buttons: View[]): View => v("div", { class: "k-actions" }, ...buttons);

/** A labelled control, with at most one line of help. */
export function field(label: string, control: View, hint?: string): View {
  return v("label", { class: "k-field" }, v("span", {}, label), control, hint && v("small", {}, hint));
}

export interface InputOptions {
  readonly placeholder?: string;
  readonly type?: "text" | "number" | "search" | "date" | "time" | "datetime-local";
}

export const input = (value: string, onInput: (value: string) => void, options: InputOptions = {}): View =>
  v("input", {
    class: "k-input",
    value,
    onInput,
    type: options.type ?? "text",
    ...(options.placeholder ? { placeholder: options.placeholder } : {}),
  });

export const textarea = (value: string, onInput: (value: string) => void, placeholder?: string): View =>
  v("textarea", { class: "k-input", value, onInput, ...(placeholder ? { placeholder } : {}) });

export function select<K extends string>(options: readonly (readonly [K, string])[], value: K, onPick: (value: K) => void): View {
  return v(
    "select",
    { class: "k-input", value, onInput: (x) => onPick(x as K) },
    ...options.map(([key, label]) => v("option", { value: key }, label)),
  );
}

export const toggle = (label: string, checked: boolean, onToggle: (checked: boolean) => void): View =>
  v("label", { class: "k-toggle" }, v("input", { type: "checkbox", checked, onToggle }), v("span", {}, label));

/** A form: its fields, then what it does. */
export const form = (...children: View[]): View => v("div", { class: "k-form" }, ...children);

/** One choice among a few, as a row of chips. */
export function choice<K extends string>(items: readonly (readonly [K, string])[], current: K, pick: (key: K) => void): View {
  return v(
    "div",
    { class: "k-choice" },
    ...items.map(([key, label]) => v("button", { class: cls(key === current && "on"), onClick: () => pick(key) }, label)),
  );
}
