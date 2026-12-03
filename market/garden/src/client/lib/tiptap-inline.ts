import { Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { Block, Run } from "../../model.ts";
import { clipBlocks, htmlBlocks, normRuns, plain } from "./blocks.ts";

const EDITOR_SYM = Symbol.for("pol.garden.inlineEditor");

type HostWithEditor = HTMLElement & { [EDITOR_SYM]?: Editor };

function runsToDoc(runs: readonly Run[] | undefined): JSONContent {
  const nodes: JSONContent[] = [];
  for (const r of runs ?? []) {
    const marks: { type: string; attrs?: Record<string, unknown> }[] = [];
    if (r.href) marks.push({ type: "link", attrs: { href: r.href } });
    if (r.code) marks.push({ type: "code" });
    if (r.bold) marks.push({ type: "bold" });
    if (r.italic) marks.push({ type: "italic" });
    if (r.strike) marks.push({ type: "strike" });
    const parts = r.text.split("\n");
    parts.forEach((part, idx) => {
      if (idx > 0) nodes.push({ type: "hardBreak" });
      if (part !== "") {
        nodes.push({
          type: "text",
          text: part,
          ...(marks.length > 0 ? { marks } : {}),
        });
      }
    });
  }
  return {
    type: "doc",
    content: [{ type: "paragraph", ...(nodes.length > 0 ? { content: nodes } : {}) }],
  };
}

function docToRuns(doc: JSONContent): Run[] {
  const raw: Record<string, unknown>[] = [];
  const walk = (node: JSONContent): void => {
    if (node.type === "hardBreak") {
      raw.push({ text: "\n" });
      return;
    }
    if (node.type === "text" && typeof node.text === "string") {
      const entry: Record<string, unknown> = {
        text: node.text.replace(/\u00a0/g, " ").replace(/\u200b/g, ""),
      };
      for (const m of node.marks ?? []) {
        if (m.type === "bold") entry.bold = true;
        else if (m.type === "italic") entry.italic = true;
        else if (m.type === "strike") entry.strike = true;
        else if (m.type === "code") entry.code = true;
        else if (m.type === "link" && typeof m.attrs?.href === "string") entry.href = m.attrs.href;
      }
      raw.push(entry);
      return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return normRuns(raw);
}

/** Attaches a headless single-paragraph Tiptap ProseMirror editor to `host` and returns its `Editor` instance. */
export function mountInlineEditor(host: HTMLElement, runs: readonly Run[] | undefined, onUpdate: (next: Run[]) => void): Editor {
  const existing = (host as HostWithEditor)[EDITOR_SYM];
  if (existing) existing.destroy();
  const editor = new Editor({
    element: host,
    extensions: [
      StarterKit.configure({
        heading: false,
        bulletList: false,
        orderedList: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
        dropcursor: false,
        gapcursor: false,
        undoRedo: false,
        link: {
          openOnClick: false,
        },
      }),
    ],
    content: runsToDoc(runs),
    editorProps: {
      attributes: {
        spellcheck: "false",
      },
    },
    onUpdate({ editor: ed }) {
      markEmpty(host);
      onUpdate(docToRuns(ed.getJSON()));
    },
  });
  (host as HostWithEditor)[EDITOR_SYM] = editor;
  markEmpty(host);
  return editor;
}

/** Destroys and detaches the headless Tiptap editor mounted on `host`, if any. */
export function unmountInlineEditor(host: HTMLElement | null): void {
  if (!host) return;
  const ed = (host as HostWithEditor)[EDITOR_SYM];
  if (ed) {
    delete (host as HostWithEditor)[EDITOR_SYM];
    ed.destroy();
  }
}

function inlineEditorOf(el: Element | null): Editor | undefined {
  if (!el) return undefined;
  const target = (el.hasAttribute("data-text") ? el : el.closest("[data-text]")) as HostWithEditor | null;
  return target?.[EDITOR_SYM];
}

/** Character selection offsets `{ start, end }` inside `el`, backed by ProseMirror state when mounted. */
export function range(el: Element | null): { start: number; end: number } | null {
  if (!el) return null;
  const ed = inlineEditorOf(el);
  if (ed) {
    const { from, to } = ed.state.selection;
    const maxLen = Math.max(0, ed.state.doc.content.size - 2);
    const a = Math.max(0, Math.min(maxLen, from - 1));
    const b = Math.max(0, Math.min(maxLen, to - 1));
    return { start: Math.min(a, b), end: Math.max(a, b) };
  }
  const active = document.activeElement;
  if (active === el || (active && el.contains(active))) {
    const len = (el.textContent ?? "").length;
    return { start: len, end: len };
  }
  return null;
}

/** Focuses `el` and sets ProseMirror character selection to `start..end`. */
export function select(el: Element, start: number, end = start): void {
  const ed = inlineEditorOf(el);
  if (ed) {
    const maxLen = Math.max(0, ed.state.doc.content.size - 2);
    const a = Math.max(0, Math.min(maxLen, start)) + 1;
    const b = Math.max(0, Math.min(maxLen, end)) + 1;
    ed.commands.focus();
    ed.commands.setTextSelection({ from: a, to: b });
    return;
  }
  (el as HTMLElement).focus?.();
}

/** Clears active browser selection ranges. */
export const unselect = (): void => getSelection()?.removeAllRanges();

/** Reads `Run[]` from the ProseMirror instance on `el` (with plain-text fallback for synthetic DOM mutations). */
export function readRuns(el: Element): Run[] {
  const ed = inlineEditorOf(el);
  if (ed && el.querySelector(".ProseMirror")) {
    return docToRuns(ed.getJSON());
  }
  const txt = el.textContent ?? "";
  return txt ? [{ text: txt }] : [];
}

/** Synchronizes `runs` into the ProseMirror instance mounted on `el`. */
export function showRuns(el: Element, runs: readonly Run[] | undefined): void {
  const ed = inlineEditorOf(el);
  if (ed && el.querySelector(".ProseMirror")) {
    const current = docToRuns(ed.getJSON());
    if (JSON.stringify(current) !== JSON.stringify(runs ?? [])) {
      ed.commands.setContent(runsToDoc(runs), { emitUpdate: false });
    }
    markEmpty(el);
    return;
  }
  el.textContent = plain(runs);
  markEmpty(el);
}

/** Toggles `.empty` class on `el` based on its current text content. */
export const markEmpty = (el: Element): void => void el.classList.toggle("empty", !(el.textContent ?? ""));

/** Checks via ProseMirror view geometry whether the cursor is at the first or last visual line of `el`. */
export function edgeLine(el: Element, up: boolean): boolean {
  const ed = inlineEditorOf(el);
  if (!ed) return true;
  try {
    return ed.view.endOfTextblock(up ? "up" : "down");
  } catch {
    const rg = range(el);
    if (!rg) return true;
    const maxLen = Math.max(0, ed.state.doc.content.size - 2);
    return up ? rg.start === 0 : rg.end >= maxLen;
  }
}

/** Returns the active `[data-text]` host element and selection bounding rect inside `inside` when non-collapsed. */
export function selected(inside: Element | null): { el: Element; rect: DOMRect } | null {
  if (!inside) return null;
  const active = document.activeElement;
  const host = active?.closest?.("[data-text]") ?? null;
  if (!host || !inside.contains(host)) return null;
  const ed = inlineEditorOf(host);
  if (!ed) return null;
  const { from, to } = ed.state.selection;
  if (from === to) return null;
  const sel = getSelection();
  const rect = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).getBoundingClientRect() : host.getBoundingClientRect();
  return { el: host, rect };
}

/** Parses pasted clipboard HTML into Garden `Block[]`. */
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

/** Checks whether clipboard HTML carries Garden's own serialized block payload. */
export const ownBlocks = (html: string): boolean => /data-sibian-blocks/.test(html);

/** Inserts plain single-line text into a `Plain` caption/cell element at cursor or end. */
export function insertPlain(el: HTMLElement | null, text: string): void {
  if (!el) return;
  const clean = text.replace(/\s*\n\s*/g, " ");
  el.textContent = `${el.textContent ?? ""}${clean}`;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Returns the currently focused element in `document`. */
export const focused = (): Element | null => document.activeElement;

/** Blurs the currently focused element. */
export const blur = (): void => (document.activeElement as HTMLElement | null)?.blur();

/** Finds the `[data-block]` element at viewport coordinates `(x, y)`. */
export const blockAt = (x: number, y: number): HTMLElement | null =>
  (document.elementFromPoint(x, y)?.closest?.("[data-block]") as HTMLElement | null) ?? null;

/** Checks whether the device has no hover pointer (`(hover: none)`). */
export const touch = (): boolean => matchMedia("(hover: none)").matches;
