import type { Block, Run } from "../../model.ts";
import { clipBlocks, htmlBlocks, lengthOf, normRuns, plain, splitRuns } from "./blocks.ts";

function charsTo(el: Element, node: Node, off: number): number {
  const r = document.createRange();
  r.setStart(el, 0);
  try {
    r.setEnd(node, off);
  } catch {
    return 0;
  }
  const frag = r.cloneContents();
  let n = 0;
  const walk = (x: Node): void => {
    for (const c of x.childNodes) {
      if (c.nodeType === 3) n += (c as Text).data.length;
      else if (c.nodeName === "BR") n += 1;
      else walk(c);
    }
  };
  walk(frag);
  return n;
}

/** The selection inside `el`, in characters; null when it is not there. */
export function range(el: Element | null): { start: number; end: number } | null {
  const s = getSelection();
  if (!el || !s?.rangeCount || !el.contains(s.anchorNode)) return null;
  const r = s.getRangeAt(0);
  const a = charsTo(el, r.startContainer, r.startOffset);
  const b = charsTo(el, r.endContainer, r.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}
function locate(el: Element, at: number): [Node, number] {
  let n = 0;
  const it = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let x = it.nextNode(); x; x = it.nextNode()) {
    if (x.nodeType === 3) {
      const len = (x as Text).data.length;
      if (n + len >= at) return [x, at - n];
      n += len;
    } else if (x.nodeName === "BR") {
      const parent = x.parentNode as Node;
      if (n + 1 > at) return [parent, [...parent.childNodes].indexOf(x as ChildNode)];
      n += 1;
    }
  }
  return [el, el.childNodes.length];
}
/** Puts the caret at character `start` of `el`, or selects start..end. */
export function select(el: Element, start: number, end = start): void {
  const s = getSelection();
  if (!s) return;
  const r = document.createRange();
  const [a, ao] = locate(el, start);
  const [b, bo] = locate(el, end);
  r.setStart(a, ao);
  r.setEnd(b, bo);
  s.removeAllRanges();
  s.addRange(r);
}
/** Nothing selected any more. */
export const unselect = (): void => getSelection()?.removeAllRanges();

export function readRuns(el: Element): Run[] {
  const out: Record<string, unknown>[] = [];
  const walk = (node: Node, st: Record<string, unknown>): void => {
    for (const x of node.childNodes) {
      if (x.nodeType === 3) {
        out.push({ ...st, text: (x as Text).data.replace(/ /g, " ").replace(/​/g, "") });
        continue;
      }
      if (x.nodeType !== 1) continue;
      const e = x as HTMLElement;
      const tag = e.nodeName;
      if (tag === "BR") {
        out.push({ ...st, text: "\n" });
        continue;
      }
      const s = { ...st };
      if (tag === "B" || tag === "STRONG") s.bold = true;
      if (tag === "I" || tag === "EM") s.italic = true;
      if (tag === "S" || tag === "DEL" || tag === "STRIKE") s.strike = true;
      if (tag === "CODE") s.code = true;
      if (tag === "A") s.href = e.getAttribute("href");
      if (tag === "SPAN") {
        if (/bold|[6-9]00/.test(e.style.fontWeight)) s.bold = true;
        if (e.style.fontStyle === "italic") s.italic = true;
        if (/line-through/.test(e.style.textDecorationLine || e.style.textDecoration)) s.strike = true;
      }
      if (
        (tag === "DIV" || tag === "P") &&
        out.length &&
        !out
          .map((r) => r.text)
          .join("")
          .endsWith("\n")
      )
        out.push({ text: "\n" });
      walk(e, s);
    }
  };
  walk(el, {});
  let runs = normRuns(out);
  if (el.lastChild?.nodeName === "BR" && plain(runs).endsWith("\n")) runs = splitRuns(runs, lengthOf(runs) - 1)[0];
  return runs;
}

export function showRuns(el: Element, runs: readonly Run[] | undefined): void {
  const nodes: Node[] = [];
  for (const r of runs || []) {
    let inner: Node[] = [];
    r.text.split("\n").forEach((part, i) => {
      if (i) inner.push(document.createElement("br"));
      if (part) inner.push(document.createTextNode(part));
    });
    const wrap = (tag: string, attrs: Record<string, string> = {}): void => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      e.append(...inner);
      inner = [e];
    };
    if (r.strike) wrap("s");
    if (r.italic) wrap("i");
    if (r.bold) wrap("b");
    if (r.code) wrap("code");
    if (r.href) wrap("a", { href: r.href });
    nodes.push(...inner);
  }
  if (plain(runs).endsWith("\n")) nodes.push(document.createElement("br"));
  el.replaceChildren(...nodes);
}

export const markEmpty = (el: Element): void => void el.classList.toggle("empty", !el.textContent);

export function edgeLine(el: Element, up: boolean): boolean {
  const s = getSelection();
  if (!s?.rangeCount) return true;
  const r = s.getRangeAt(0).cloneRange();
  r.collapse(up);
  const rect = r.getClientRects()[0];
  if (!rect) {
    const rg = range(el);
    return rg ? (up ? rg.start === 0 : rg.end >= lengthOf(readRuns(el))) : true;
  }
  const box = el.getBoundingClientRect();
  const line = Number.parseFloat(getComputedStyle(el).lineHeight) || 24;
  return up ? rect.top - box.top < line * 0.8 : box.bottom - rect.bottom < line * 0.8;
}

/** Where the selection is on the page, when it is a stretch of text inside one editable text of `inside`. */
export function selected(inside: Element | null): { el: Element; rect: DOMRect } | null {
  const s = getSelection();
  const n = s?.anchorNode;
  const el = s?.rangeCount && !s.isCollapsed && n ? (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest("[data-text]") : null;
  if (!s || !el || !inside?.contains(el) || !el.contains(s.focusNode)) return null;
  return { el, rect: s.getRangeAt(0).getBoundingClientRect() };
}

export function pastedBlocks(html: string): Block[] {
  if (!html) return [];
  const doc = new DOMParser().parseFromString(html, "text/html").body;
  let raw: unknown = null;
  try {
    raw = JSON.parse(doc.querySelector("[data-sibian-blocks]")?.getAttribute("data-sibian-blocks") || "null");
  } catch {
    raw = null;
  }
  const own = clipBlocks(raw);
  return own.length ? own : htmlBlocks(doc);
}
/** Whether a paste of `html` carried 花园's own blocks (pasted back as they were). */
export const ownBlocks = (html: string): boolean => /data-sibian-blocks/.test(html);

export const insertPlain = (text: string): void => void document.execCommand("insertText", false, text.replace(/\s*\n\s*/g, " "));
/** The element that has the keyboard now. */
export const focused = (): Element | null => document.activeElement;
/** Lets the keyboard go (the phone's keyboard goes down). */
export const blur = (): void => (document.activeElement as HTMLElement | null)?.blur();
/** The block under a point of the page. */
export const blockAt = (x: number, y: number): HTMLElement | null =>
  (document.elementFromPoint(x, y)?.closest?.("[data-block]") as HTMLElement | null) ?? null;
/** Whether the page is used by touch: no hover. */
export const touch = (): boolean => matchMedia("(hover: none)").matches;
