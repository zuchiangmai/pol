import type { Block, Page, Run, SiteStyle } from "../../model.ts";
import { cleanColors, FONTS, RETIRED, THEME } from "./themes.ts";

export { colorsOf, FONTS, RETIRED, THEME, THEMES } from "./themes.ts";

type Obj = Record<string, any>;
/** What a page tree is: the home page and the pages by id (a draft, or a published version). */
export interface Tree {
  readonly root: string;
  readonly pages: Readonly<Record<string, Page>>;
}
/** A change to a page's blocks, and where the caret goes after it. */
export interface Step {
  readonly blocks: readonly Block[];
  readonly focus: { readonly id: string; readonly at: number } | { readonly title: true } | null;
}

/** A block's props, as the kind it is has them. */
export const propsOf = (b: Block | undefined): Obj => (b?.props ?? {}) as Obj;

export const TEXT = ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote", "toggle", "codeBlock"];
export const PROOF = ["stamps", "cities", "channels", "programs"];
const KINDS = [...TEXT, "image", "video", "pageLink", "divider", "bookmark", "table", ...PROOF];
export const isText = (b: { readonly type?: unknown } | undefined): boolean => typeof b?.type === "string" && TEXT.includes(b.type);
export const LIMIT = {
  pages: 300,
  blocks: 2000,
  title: 200,
  text: 20000,
  runs: 500,
  url: 2000,
  caption: 500,
  desc: 400,
  site: 80,
  indent: 4,
  rows: 40,
  cols: 10,
  cell: 1000,
} as const;
export const isHex64 = (s: unknown): boolean => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
export const isMedia = (s: unknown): s is string => isHex64(s) || (typeof s === "string" && /^b[a-z2-7]{40,100}$/.test(s));

export const isName = (s: unknown): s is string => typeof s === "string" && /^[0-9a-z]{1,16}$/.test(s) && !(s in Object.prototype);
export const pageOf = (site: Tree, id: unknown): Page | null =>
  isName(id) && Object.hasOwn(site.pages, id) ? (site.pages[id] ?? null) : null;

const ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789";
export const newId = (n = 8): string => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => ALPHA[b % 36]).join("");

const STYLES = ["bold", "italic", "strike", "code"] as const;
type RunKey = (typeof STYLES)[number] | "href";
const same = (a: Obj, b: Obj): boolean => STYLES.every((k) => !!a[k] === !!b[k]) && (a.href || "") === (b.href || "");
export const plain = (runs: readonly Run[] | undefined): string => (runs || []).map((r) => r.text).join("");
export const lengthOf = (runs: readonly Run[] | undefined): number => plain(runs).length;

export function cleanHref(u: unknown): string {
  const s = String(u || "").trim();
  if (s.length > LIMIT.url) return "";
  if (/^(https?:\/\/|mailto:)[^\s<>"]+$/i.test(s)) return s;
  if (/^\/(garden|events|archive|kiln|agora|polis|passport|friends)(\/[0-9a-z]+)*$/.test(s)) return s;
  if (/^\/@[a-z0-9-]{1,32}(\/[0-9a-z]{1,16})?$/.test(s)) return s;
  return "";
}

const run = (text: string, from: Obj = {}): Obj => {
  const r: Obj = { text };
  for (const k of STYLES) if (from[k]) r[k] = true;
  const href = cleanHref(from.href);
  if (href) r.href = href;
  return r;
};

export function normRuns(runs: readonly unknown[] | undefined): Run[] {
  const out: Obj[] = [];
  for (const raw of runs || []) {
    const r = raw as Obj | null;
    if (!r || typeof r.text !== "string" || !r.text) continue;
    const last = out[out.length - 1];
    if (last && same(last, r)) last.text += r.text;
    else out.push(run(r.text, r));
  }
  return out as Run[];
}

const textRuns = (text: string): Run[] => (text ? [{ text }] : []);

export function splitRuns(runs: readonly Run[] | undefined, at: number): [Run[], Run[]] {
  const a: Obj[] = [];
  const b: Obj[] = [];
  let n = 0;
  for (const r of runs || []) {
    const end = n + r.text.length;
    if (end <= at) a.push(r);
    else if (n >= at) b.push(r);
    else {
      a.push(run(r.text.slice(0, at - n), r));
      b.push(run(r.text.slice(at - n), r));
    }
    n = end;
  }
  return [normRuns(a), normRuns(b)];
}
export const concatRuns = (a: readonly Run[] | undefined, b: readonly Run[] | undefined): Run[] => normRuns([...(a || []), ...(b || [])]);
export const dropHead = (runs: readonly Run[] | undefined, n: number): Run[] => splitRuns(runs, n)[1];
export const cutRuns = (runs: readonly Run[] | undefined, s: number, e: number): Run[] => {
  const [a, rest] = splitRuns(runs, s);
  return concatRuns(a, splitRuns(rest, e - s)[1]);
};
export function insertText(runs: readonly Run[] | undefined, at: number, text: string): Run[] {
  const [a, b] = splitRuns(runs, at);
  const prev = a[a.length - 1];
  return normRuns([...a, text === "\n" || !prev ? { text } : { ...prev, text }, ...b]);
}
export function styleRange(runs: readonly Run[] | undefined, s: number, e: number, key: RunKey, value?: string | boolean): Run[] {
  const [a, rest] = splitRuns(runs, s);
  const [mid, b] = splitRuns(rest, e - s);
  const on = value !== undefined ? value : !mid.every((r) => (r as Obj)[key]);
  const styled = mid.map((r) => {
    const x: Obj = { ...r };
    if (on) x[key] = key === "href" ? on : true;
    else delete x[key];
    return x;
  });
  return normRuns([...a, ...styled, ...b]);
}
export const hasStyle = (runs: readonly Run[] | undefined, s: number, e: number, key: RunKey): boolean => {
  const mid = splitRuns(splitRuns(runs, s)[1], e - s)[0];
  return mid.length > 0 && mid.every((r) => (r as Obj)[key]);
};

export const block = (type: string, extra: Obj = {}): Block => ({ id: newId(6), type, ...extra }) as Block;
export const para = (text = ""): Block => block("paragraph", { content: textRuns(text) });
export const indentOf = (b: { readonly indent?: unknown } | undefined): number =>
  Number.isInteger(b?.indent) && (b?.indent as number) > 0 ? Math.min(b?.indent as number, LIMIT.indent) : 0;
const withIndent = (b: Block, n: number): Block => {
  const x: Obj = { ...b };
  if (n > 0) x.indent = Math.min(n, LIMIT.indent);
  else delete x.indent;
  return x as Block;
};

const SHORTCUTS: readonly [RegExp, (m: RegExpExecArray) => { type: string; props?: Obj }][] = [
  [/^(#{1,3}) /, (m) => ({ type: "heading", props: { level: (m[1] ?? "").length } })],
  [/^\[[ x]?\] /i, (m) => ({ type: "checkListItem", props: { checked: /x/i.test(m[0]) } })],
  [/^[-*+•] /, () => ({ type: "bulletListItem" })],
  [/^\d{1,3}[.)] /, () => ({ type: "numberedListItem" })],
  [/^[>》] /, () => ({ type: "quote" })],
  [/^(```|···) ?/, () => ({ type: "codeBlock" })],
];
export function shortcut(text: string): { type: string; props?: Obj; cut: number } | null {
  for (const [re, f] of SHORTCUTS) {
    const m = re.exec(text);
    if (m) return { ...f(m), cut: m[0].length };
  }
  return null;
}
export const isRule = (text: string): boolean => /^(-{3,}|\*{3,}|—{2,})$/.test(text.trim());
export function lineBlock(line: string): Block {
  if (isRule(line)) return block("divider");
  const s = shortcut(line);
  return s ? block(s.type, { ...(s.props ? { props: s.props } : {}), content: textRuns(line.slice(s.cut)) }) : para(line);
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const dim = (n: unknown): number => (Number.isInteger(n) && (n as number) > 0 && (n as number) < 100000 ? (n as number) : 0);
export function cleanBlock(raw: unknown): Block | null {
  const b = raw as Obj | null;
  if (!b || typeof b !== "object" || !KINDS.includes(b.type)) return null;
  const id = isName(b.id) ? b.id : newId(6);
  const n = indentOf(b);
  const out = (x: Obj): Block => withIndent({ id, type: b.type, ...x } as Block, n);
  if (isText(b)) {
    let content = normRuns(
      (Array.isArray(b.content) ? b.content : [])
        .slice(0, LIMIT.runs)
        .filter((r: Obj | null) => r && typeof r.text === "string")
        .map((r: Obj) => ({ ...r, text: String(r.text).slice(0, LIMIT.text) })),
    );
    if (b.type === "codeBlock") content = normRuns(content.map((r) => ({ text: r.text })));
    if (b.type === "heading") return out({ props: { level: [1, 2, 3].includes(b.props?.level) ? b.props.level : 2 }, content });
    if (b.type === "checkListItem") return out({ props: { checked: b.props?.checked === true }, content });
    return out({ content });
  }
  if (b.type === "divider" || PROOF.includes(b.type)) return out({});
  if (b.type === "pageLink") return isName(b.props?.pageId) ? out({ props: { pageId: b.props.pageId } }) : null;
  if (b.type === "video") {
    if (isMedia(b.props?.media)) return out({ props: { media: b.props.media, w: dim(b.props.w), h: dim(b.props.h) } });
    const url = cleanHref(b.props?.url);
    return /^https?:/i.test(url) ? out({ props: { url } }) : null;
  }
  if (b.type === "bookmark") {
    const url = cleanHref(b.props?.url);
    if (!url) return null;
    const desc = str(b.props?.desc, LIMIT.desc);
    const site = str(b.props?.site, LIMIT.site);
    const { orig: _orig, ...pic } = cleanImage(b.props) || {};
    return out({ props: { url, title: str(b.props?.title, LIMIT.title), ...(desc ? { desc } : {}), ...(site ? { site } : {}), ...pic } });
  }
  if (b.type === "table") {
    const rows: string[][] = (Array.isArray(b.props?.rows) ? b.props.rows : [])
      .slice(0, LIMIT.rows)
      .map((r: unknown) => (Array.isArray(r) ? r : []).slice(0, LIMIT.cols).map((c: unknown) => str(c, LIMIT.cell)));
    const cols = Math.max(1, ...rows.map((r) => r.length));
    if (!rows.length) return null;
    return out({ props: { rows: rows.map((r) => [...r, ...Array<string>(cols - r.length).fill("")]), head: b.props?.head === true } });
  }
  const img = cleanImage(b.props);
  return img ? out({ props: { ...img, caption: str(b.props?.caption, LIMIT.caption) } }) : null;
}
export const bare = ({ src: _src, media: _media, w: _w, h: _h, ...rest }: Obj): Obj => rest;
export const isImageSrc = (src: unknown): boolean =>
  typeof src === "string" && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(src);
function cleanImage(p: Obj | undefined): Obj | null {
  if (!p) return null;
  const orig = isMedia(p.orig) ? { orig: p.orig } : {};
  if (isMedia(p.media)) return { media: p.media, w: dim(p.w), h: dim(p.h), ...orig };
  if (isImageSrc(p.src)) return { src: p.src, w: dim(p.w), h: dim(p.h), ...orig };
  return null;
}
const unsigned = (b: Block): boolean => (b.type === "image" || b.type === "bookmark") && !!propsOf(b).src;

const ACCENTS: Readonly<Record<string, string>> = {
  ink: "",
  clay: "#B5532E",
  sea: "#2E6FA6",
  olive: "#5E7432",
  plum: "#7A4B8C",
  ochre: "#A8741F",
};
export function cleanStyle(s: unknown): SiteStyle {
  const x = s as Obj | null;
  if (!x || typeof x !== "object") return {};
  const out: Obj = {};
  const theme = Object.hasOwn(THEME, x.theme) ? (x.theme as string) : RETIRED.has(x.theme) ? "polis" : "paper";
  if (theme !== "paper") out.theme = theme;
  if (Object.hasOwn(ACCENTS, x.accent) && x.accent !== "ink") out.accent = x.accent;
  const colors = cleanColors(x.colors, theme);
  if (colors) out.colors = colors;
  if (Object.hasOwn(FONTS, x.font) && x.font !== THEME[theme]?.font) out.font = x.font;
  const cover = cleanImage(x.cover);
  if (cover) out.cover = cover;
  return out as SiteStyle;
}

export interface Nested {
  readonly b: Block;
  readonly kids: Nested[];
}
export function nest(blocks: readonly Block[]): Nested[] {
  const root: { kids: Nested[] } = { kids: [] };
  const stack: { n: number; node: { kids: Nested[] } }[] = [{ n: -1, node: root }];
  for (const b of blocks) {
    const n = indentOf(b);
    const node: Nested = { b, kids: [] };
    while (stack.length > 1 && (stack[stack.length - 1]?.n ?? -1) >= n) stack.pop();
    stack[stack.length - 1]?.node.kids.push(node);
    stack.push({ n, node });
  }
  return root.kids;
}
export function childrenOf(blocks: readonly Block[], id: string): string[] {
  const i = blocks.findIndex((b) => b.id === id);
  if (i < 0) return [];
  const n = indentOf(blocks[i]);
  const out: string[] = [];
  for (let j = i + 1; j < blocks.length && indentOf(blocks[j]) > n; j++) out.push((blocks[j] as Block).id);
  return out;
}

export function childIds(page: Page | null | undefined): string[] {
  return (page?.blocks || []).filter((b) => b.type === "pageLink").map((b) => String(propsOf(b).pageId));
}
export function order(site: Tree): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const visit = (id: string): void => {
    if (seen.has(id) || !pageOf(site, id)) return;
    seen.add(id);
    out.push(id);
    for (const c of childIds(site.pages[id])) visit(c);
  };
  visit(site.root);
  return out;
}
export function parents(site: Tree): Map<string, string> {
  const map = new Map<string, string>();
  for (const id of order(site)) for (const c of childIds(site.pages[id])) if (!map.has(c) && c !== site.root) map.set(c, id);
  return map;
}
export function pathTo(site: Tree, id: string): string[] {
  const up = parents(site);
  const path: string[] = [];
  for (let at: string | undefined = id, guard = 0; at && guard < LIMIT.pages; at = up.get(at), guard++) path.unshift(at);
  return path[0] === site.root ? path : [site.root];
}
export type Outline = { readonly page: string } | { readonly head: Block; readonly level: number; readonly kids: Outline[] };
export function outline(site: Tree, id: string, up: Map<string, string> = parents(site)): Outline[] {
  const top: Outline[] = [];
  const open: { head: Block; level: number; kids: Outline[] }[] = [];
  const under = (): Outline[] => open[open.length - 1]?.kids ?? top;
  for (const b of pageOf(site, id)?.blocks || []) {
    const level = b.type === "heading" ? propsOf(b).level || 2 : 0;
    if (level) {
      if (!plain(b.content).trim()) continue;
      while (open.length && (open[open.length - 1]?.level ?? 0) >= level) open.pop();
      const node = { head: b, level, kids: [] as Outline[] };
      under().push(node);
      open.push(node);
    } else if (b.type === "pageLink" && pageOf(site, propsOf(b).pageId) && up.get(propsOf(b).pageId) === id) {
      under().push({ page: propsOf(b).pageId });
    }
  }
  return top;
}
export function descendants(site: Tree, id: string): Set<string> {
  const out = new Set<string>();
  const visit = (p: string): void => {
    for (const c of childIds(pageOf(site, p))) {
      if (pageOf(site, c) && !out.has(c) && c !== site.root) {
        out.add(c);
        visit(c);
      }
    }
  };
  visit(id);
  return out;
}

export const withPage = <D extends Tree>(d: D, id: string, fn: (p: Page) => Page): D => {
  const p = pageOf(d, id);
  if (!p) return d;
  const next = fn(p);
  return next === p ? d : { ...d, pages: { ...d.pages, [id]: next } };
};
export const withBlocks = <D extends Tree>(d: D, id: string, fn: (blocks: readonly Block[]) => readonly Block[]): D =>
  withPage(d, id, (p) => {
    const blocks = fn(p.blocks);
    return blocks === p.blocks ? p : { ...p, blocks };
  });

export function addPage<D extends Tree>(d: D, pageId: string, after: string | null = null, title = ""): [D, string, string] {
  const id = newId();
  const link = block("pageLink", { props: { pageId: id } });
  let next: D = { ...d, pages: { ...d.pages, [id]: { title, blocks: [para()] } } };
  next = withBlocks(next, pageId, (bs) => insertAfter(bs, after, [link]));
  return [next, id, link.id];
}
export function blockToPage<D extends Tree>(d: D, pageId: string, id: string): [D, string | null] {
  const p = pageOf(d, pageId);
  const i = p ? p.blocks.findIndex((b) => b.id === id) : -1;
  const b = p?.blocks[i];
  if (!p || !b || !isText(b) || Object.keys(d.pages).length >= LIMIT.pages) return [d, null];
  const n = childrenOf(p.blocks, id).length;
  const base = indentOf(b) + 1;
  const nid = newId();
  const body = p.blocks.slice(i + 1, i + 1 + n).map((x) => withIndent(x, indentOf(x) - base));
  const title = plain(b.content).replace(/\s+/g, " ").trim().slice(0, LIMIT.title);
  if (plain(b.content) !== title || (b.content ?? []).some((r) => Object.keys(r).some((k) => k !== "text"))) body.unshift(withIndent(b, 0));
  if (body.length > LIMIT.blocks) return [d, null];
  const link = withIndent(block("pageLink", { props: { pageId: nid } }), indentOf(b));
  const blocks = [...p.blocks.slice(0, i), link, ...p.blocks.slice(i + 1 + n)];
  const page = { title, blocks: body.length ? body : [para()] };
  return [{ ...d, pages: { ...d.pages, [pageId]: { ...p, blocks }, [nid]: page } }, nid];
}
export function moveBlock<D extends Tree>(d: D, from: string, id: string, to: string): D {
  const p = pageOf(d, from);
  const i = p ? p.blocks.findIndex((b) => b.id === id) : -1;
  const b = p?.blocks[i];
  if (!p || !b || from === to || !pageOf(d, to)) return d;
  if (b.type === "pageLink") return movePage(d, String(propsOf(b).pageId), to);
  const moved = p.blocks.slice(i, i + 1 + childrenOf(p.blocks, id).length);
  const base = indentOf(b);
  if (moved.some((x) => x.type === "pageLink" && (propsOf(x).pageId === to || descendants(d, propsOf(x).pageId).has(to)))) return d;
  const next = withBlocks(d, from, (bs) => bs.filter((x) => !moved.includes(x)));
  return withBlocks(next, to, (bs) => [...bs, ...moved.map((x) => withIndent(x, indentOf(x) - base))]);
}
export function insertAfter(blocks: readonly Block[], after: string | null | undefined, add: readonly Block[]): Block[] {
  const i = after ? blocks.findIndex((b) => b.id === after) : -1;
  const at = i < 0 ? blocks.length : i + 1;
  return [...blocks.slice(0, at), ...add, ...blocks.slice(at)];
}
export const movePage = <D extends Tree>(d: D, id: string, to: string): D => movePageAt(d, id, to, "in");
export function movePageAt<D extends Tree>(d: D, id: string, target: string, where: "in" | "before" | "after" = "in"): D {
  if (id === d.root || target === id || !pageOf(d, id) || !pageOf(d, target) || descendants(d, id).has(target)) return d;
  const up = parents(d);
  const from = up.get(id);
  const to = where === "in" ? target : up.get(target);
  if (!to || (where !== "in" && target === d.root)) return d;
  let link: Block | null = null;
  let next = from
    ? withBlocks(d, from, (bs) =>
        bs.filter((b) => {
          const hit = b.type === "pageLink" && propsOf(b).pageId === id;
          if (hit && !link) link = b;
          return !hit;
        }),
      )
    : d;
  const moved: Block = link || block("pageLink", { props: { pageId: id } });
  next = withBlocks(next, to, (bs) => {
    if (where === "in") return [...bs, withIndent(moved, 0)];
    const i = bs.findIndex((b) => b.type === "pageLink" && propsOf(b).pageId === target);
    if (i < 0) return [...bs, moved];
    const at = where === "before" ? i : i + 1;
    return [...bs.slice(0, at), withIndent(moved, indentOf(bs[i])), ...bs.slice(at)];
  });
  return next;
}

export const kindOf = (b: Block): string => (b.type === "heading" ? `h${propsOf(b).level || 2}` : b.type);
const typeOf = (k: string): { type: string; props?: Obj } =>
  /^h[123]$/.test(k)
    ? { type: "heading", props: { level: +(k[1] ?? 2) } }
    : k === "checkListItem"
      ? { type: k, props: { checked: false } }
      : { type: k };
const LIST = ["bulletListItem", "numberedListItem", "checkListItem"];

export function turn(blocks: readonly Block[], id: string, k: string, content?: readonly Run[]): Block[] {
  const ty = typeOf(k);
  return blocks.map((b) => {
    if (b.id !== id) return b;
    let c = content ?? (isText(b) ? b.content : []) ?? [];
    if (ty.type === "codeBlock") c = normRuns(c.map((r) => ({ text: r.text })));
    return withIndent({ id: b.id, type: ty.type, ...(ty.props ? { props: ty.props } : {}), content: c } as Block, indentOf(b));
  });
}

export function indentBy(blocks: readonly Block[], id: string, delta: number): readonly Block[] {
  const i = blocks.findIndex((b) => b.id === id);
  if (i < 0) return blocks;
  const max = i === 0 ? 0 : Math.min(LIMIT.indent, indentOf(blocks[i - 1]) + 1);
  const n = Math.max(0, Math.min(max, indentOf(blocks[i]) + delta));
  return n === indentOf(blocks[i]) ? blocks : blocks.map((b) => (b.id === id ? withIndent(b, n) : b));
}

export function split(blocks: readonly Block[], id: string, runs: readonly Run[], s: number, e = s): Step {
  const i = blocks.findIndex((b) => b.id === id);
  const b = blocks[i];
  if (!b) return { blocks, focus: null };
  const text = cutRuns(runs, s, e);
  const len = lengthOf(text);
  const list = LIST.includes(b.type);
  const n = indentOf(b);
  if (list && !len) {
    const x = n ? withIndent({ ...b, content: [] }, n - 1) : withIndent({ id, type: "paragraph", content: [] }, 0);
    return { blocks: blocks.map((y) => (y.id === id ? x : y)), focus: { id, at: 0 } };
  }
  const next = (): Block => {
    if (b.type === "toggle") return withIndent(block("paragraph"), n + 1);
    if (b.type === "checkListItem") return withIndent(block("checkListItem", { props: { checked: false } }), n);
    return withIndent(block(list ? b.type : "paragraph"), n);
  };
  if (s === 0 && len) {
    const blank = {
      ...withIndent(block(list ? b.type : "paragraph", b.type === "checkListItem" ? { props: { checked: false } } : {}), n),
      content: [],
    };
    return { blocks: [...blocks.slice(0, i), blank, { ...b, content: text }, ...blocks.slice(i + 1)], focus: { id, at: 0 } };
  }
  const [x, y] = splitRuns(text, s);
  const nb = { ...next(), content: y };
  return { blocks: [...blocks.slice(0, i), { ...b, content: x }, nb, ...blocks.slice(i + 1)], focus: { id: nb.id, at: 0 } };
}

export function back(blocks: readonly Block[], id: string, runs: readonly Run[]): Step {
  const i = blocks.findIndex((b) => b.id === id);
  const b = blocks[i];
  const prev = blocks[i - 1];
  if (!b) return { blocks, focus: null };
  if (b.type !== "paragraph")
    return {
      blocks: blocks.map((x) => (x.id === id ? withIndent({ id, type: "paragraph", content: runs }, indentOf(b)) : x)),
      focus: { id, at: 0 },
    };
  if (indentOf(b)) return { blocks: indentBy(blocks, id, -1), focus: { id, at: 0 } };
  if (!prev) return { blocks: lengthOf(runs) ? blocks : blocks.filter((x) => x.id !== id), focus: { title: true } };
  if (isText(prev)) {
    const at = lengthOf(prev.content);
    return {
      blocks: blocks.filter((x) => x.id !== id).map((x) => (x.id === prev.id ? { ...x, content: concatRuns(x.content, runs) } : x)),
      focus: { id: prev.id, at },
    };
  }
  return { blocks: lengthOf(runs) ? blocks : blocks.filter((x) => x.id !== id), focus: { id: prev.id, at: 0 } };
}

export function forward(blocks: readonly Block[], id: string, runs: readonly Run[]): Step {
  const i = blocks.findIndex((b) => b.id === id);
  const next = blocks[i + 1];
  if (i < 0 || !next || !isText(next)) return { blocks, focus: null };
  return {
    blocks: blocks.filter((x) => x.id !== next.id).map((x) => (x.id === id ? { ...x, content: concatRuns(runs, next.content) } : x)),
    focus: { id, at: lengthOf(runs) },
  };
}

export function moveBy(blocks: readonly Block[], id: string, delta: number): readonly Block[] {
  const i = blocks.findIndex((x) => x.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= blocks.length) return blocks;
  const list = blocks.slice();
  [list[i], list[j]] = [list[j] as Block, list[i] as Block];
  return list;
}
export function moveTo(blocks: readonly Block[], id: string, target: string, before: boolean): readonly Block[] {
  const b = blocks.find((x) => x.id === id);
  if (!b || id === target) return blocks;
  const rest = blocks.filter((x) => x.id !== id);
  const i = rest.findIndex((x) => x.id === target);
  if (i < 0) return blocks;
  const k = before ? i : i + 1;
  return [...rest.slice(0, k), b, ...rest.slice(k)];
}
export function moveRange(blocks: readonly Block[], ids: readonly string[], delta: number): readonly Block[] {
  const set = new Set(ids);
  const idx = blocks.map((b, i) => (set.has(b.id) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return blocks;
  const lo = idx[0] as number;
  const hi = idx[idx.length - 1] as number;
  if ((delta < 0 && lo === 0) || (delta > 0 && hi === blocks.length - 1)) return blocks;
  const group = blocks.slice(lo, hi + 1);
  const rest = [...blocks.slice(0, lo), ...blocks.slice(hi + 1)];
  const at = delta < 0 ? lo - 1 : lo + 1;
  return [...rest.slice(0, at), ...group, ...rest.slice(at)];
}

export function place(blocks: readonly Block[], id: string, given: readonly Block[], replace = false): Step {
  const i = blocks.findIndex((x) => x.id === id);
  const n = i >= 0 ? indentOf(blocks[i]) : 0;
  const add = given.map((b) => withIndent(b, n));
  let list = replace && i >= 0 ? [...blocks.slice(0, i), ...add, ...blocks.slice(i + 1)] : insertAfter(blocks, id, add);
  const last = add[add.length - 1] as Block;
  const j = list.findIndex((x) => x.id === last.id);
  if (!isText(list[j + 1])) list = insertAfter(list, last.id, [withIndent(para(), n)]);
  return { blocks: list, focus: { id: (list[j + 1] as Block).id, at: 0 } };
}

export function paste(
  list0: readonly Block[],
  id: string,
  runs: readonly Run[],
  s: number,
  e: number,
  given: readonly (string | Block)[],
): Step {
  let lines = [...given];
  const base = cutRuns(runs, s, e);
  const here = list0.find((x) => x.id === id);
  const n = indentOf(here);
  const runsOf = (l: string | Block): readonly Run[] => (typeof l === "string" ? textRuns(l) : l.content || []);
  if (lines.length && typeof lines[0] !== "string" && !isText(lines[0])) lines = ["", ...lines];
  let blocks: readonly Block[] = list0;
  const head0 = lines[0];
  const first =
    head0 !== undefined && here?.type === "paragraph" && !lengthOf(base) ? (typeof head0 === "string" ? lineBlock(head0) : head0) : null;
  if (first && first.type !== "paragraph" && isText(first)) {
    blocks = list0.map((x) => (x.id === id ? withIndent({ ...first, id, content: [] }, n) : x));
    lines = [{ id: "", type: "paragraph", content: first.content ?? [] }, ...lines.slice(1)];
  }
  const [head, tail] = splitRuns(base, s);
  if (lines.length <= 1) {
    const one = runsOf(lines[0] ?? "");
    return {
      blocks: blocks.map((x) => (x.id === id ? { ...x, content: concatRuns(concatRuns(head, one), tail) } : x)),
      focus: { id, at: s + lengthOf(one) },
    };
  }
  const more: Block[] = lines.slice(1).map((l) => (typeof l === "string" ? withIndent(lineBlock(l), n) : withIndent(l, n + indentOf(l))));
  const last = more[more.length - 1] as Block;
  const text = isText(last);
  const at = text ? lengthOf(last.content) : 0;
  if (text) more[more.length - 1] = { ...last, content: concatRuns(last.content, tail) };
  else more.push(withIndent(block("paragraph", { content: tail }), n));
  const list = insertAfter(
    blocks.map((x) => (x.id === id ? { ...x, content: concatRuns(head, runsOf(lines[0] ?? "")) } : x)),
    id,
    more,
  );
  return { blocks: list, focus: { id: (more[more.length - 1] as Block).id, at } };
}

export function blocksText(blocks: readonly Block[], pageTitle: (id: string) => string = (id) => id): string {
  let num = 0;
  const line = (b: Block): string => {
    num = b.type === "numberedListItem" ? num + 1 : 0;
    const pad = "  ".repeat(indentOf(b));
    const x = isText(b) ? plain(b.content) : "";
    const p = propsOf(b);
    switch (b.type) {
      case "heading":
        return `${pad}${"#".repeat(p.level)} ${x}`;
      case "bulletListItem":
        return `${pad}- ${x}`;
      case "numberedListItem":
        return `${pad}${num}. ${x}`;
      case "checkListItem":
        return `${pad}${p.checked ? "[x] " : "[ ] "}${x}`;
      case "quote":
        return `${pad}> ${x}`;
      case "codeBlock":
        return `\`\`\`\n${x}\n\`\`\``;
      case "divider":
        return "---";
      case "pageLink":
        return pad + pageTitle(p.pageId);
      case "video":
      case "bookmark":
        return pad + (p.url || "");
      case "table":
        return (p.rows as string[][]).map((r) => `| ${r.join(" | ")} |`).join("\n");
      case "image":
        return pad + (p.caption || "");
      default:
        return isText(b) ? pad + x : "";
    }
  };
  return blocks
    .filter((b) => b.type !== "paragraph" || lengthOf(b.content))
    .map((b, i) => (i && (b.type === "paragraph" || !isText(b)) && b.type !== "divider" ? "\n" : "") + line(b))
    .join("\n");
}

export function clipBlocks(raw: unknown): Block[] {
  return Array.isArray(raw)
    ? raw
        .slice(0, LIMIT.blocks)
        .map(cleanBlock)
        .filter((b): b is Block => b !== null)
        .map((b) => ({ ...b, id: newId(6) }))
    : [];
}
const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
export function reflow(text: string): string[] {
  const lines = text.split("\n");
  if (lines.length === 1) return lines;
  if (lines.some((l) => l.trimStart().startsWith("```"))) return lines.filter((l, i, all) => l.trim() || i === 0 || i === all.length - 1);
  const out: string[] = [];
  let open = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) {
      open = false;
      continue;
    }
    const mark = isRule(l) ? "rule" : shortcut(l)?.type;
    if (open && !mark) {
      const prev = out[out.length - 1] ?? "";
      out[out.length - 1] = prev + (prev.endsWith("-") || (CJK.test(prev.at(-1) ?? "") && CJK.test(l[0] ?? "")) ? "" : " ") + l;
      continue;
    }
    out.push(l);
    open = mark !== "rule" && mark !== "heading";
  }
  return out.length ? out : [""];
}

const HTML_KIND: Readonly<Record<string, string>> = {
  P: "paragraph",
  DIV: "paragraph",
  H1: "h1",
  H2: "h2",
  H3: "h3",
  H4: "h3",
  H5: "h3",
  H6: "h3",
  BLOCKQUOTE: "quote",
  PRE: "codeBlock",
  TR: "paragraph",
};
export function htmlBlocks(root: Node): Block[] {
  const out: Block[] = [];
  let runs: Obj[] = [];
  const flush = (k: string): void => {
    const c = normRuns(runs) as Obj[];
    runs = [];
    const head = c[0];
    const tail = c[c.length - 1];
    if (k !== "codeBlock" && head && tail) {
      head.text = String(head.text).trimStart();
      tail.text = String(tail.text).trimEnd();
    }
    const content = normRuns(c);
    if (plain(content).trim()) out.push(block(typeOf(k).type, { ...(typeOf(k).props ? { props: typeOf(k).props } : {}), content }));
  };
  const walk = (n: Node, style: Obj, k: string): void => {
    if (n.nodeType === 3) {
      const text = k === "codeBlock" ? (n.textContent ?? "") : (n.textContent ?? "").replace(/\s+/g, " ");
      if (text) runs.push({ ...style, text });
      return;
    }
    if (n.nodeType !== 1) return;
    const el = n as HTMLElement;
    if (["SCRIPT", "STYLE", "TEMPLATE", "HEAD"].includes(el.tagName)) return;
    const tag = el.tagName;
    const w = el.style?.fontWeight || "";
    if (tag === "BR") {
      runs.push({ ...style, text: "\n" });
      return;
    }
    const own = tag === "LI" ? (el.parentElement?.tagName === "OL" ? "numberedListItem" : "bulletListItem") : HTML_KIND[tag];
    const kind = own === "paragraph" && k !== "paragraph" ? k : own;
    const s: Obj = { ...style };
    if ((tag === "B" || tag === "STRONG") && !/^(normal|[1-5]00)$/.test(w)) s.bold = true;
    if (/^(bold|[6-9]00)$/.test(w)) s.bold = true;
    if (tag === "I" || tag === "EM" || el.style?.fontStyle === "italic") s.italic = true;
    if (tag === "S" || tag === "DEL" || tag === "STRIKE") s.strike = true;
    if (tag === "CODE" && k !== "codeBlock") s.code = true;
    if (tag === "A" && cleanHref(el.getAttribute("href"))) s.href = el.getAttribute("href");
    if (kind) flush(k);
    for (const c of el.childNodes) walk(c, s, kind || k);
    if (kind) flush(kind);
  };
  walk(root, {}, "paragraph");
  flush("paragraph");
  return out;
}

export function pageText(d: Tree & { readonly profile?: { readonly name?: string } }, id: string, untitled = ""): string {
  const p = pageOf(d, id);
  if (!p) return "";
  return `${p.title || (id === d.root ? d.profile?.name : "") || untitled}\n\n${blocksText(p.blocks, (pid) => pageOf(d, pid)?.title || untitled)}`;
}
export const siteText = (d: Tree & { readonly profile?: { readonly name?: string } }, untitled = ""): string =>
  order(d)
    .map((id) => pageText(d, id, untitled))
    .join("\n\n\n");

function snapshot(d: Tree & { readonly style?: unknown }): unknown {
  const style = cleanStyle(d.style);
  return {
    root: d.root,
    pages: order(d).map((id) => ({
      id,
      title: String(d.pages[id]?.title || "").slice(0, LIMIT.title),
      blocks: (d.pages[id]?.blocks ?? []).map(cleanBlock).filter(Boolean).slice(0, LIMIT.blocks),
    })),
    ...(Object.keys(style).length ? { style } : {}),
  };
}

export function sameAs(
  d: Tree & { readonly style?: SiteStyle },
  site: (Tree & { readonly style?: SiteStyle; readonly off?: false }) | null,
): boolean {
  if (!site || site.off) return false;
  if (d.style?.cover?.src || Object.values(d.pages).some((p) => p.blocks.some(unsigned))) return false;
  return JSON.stringify(snapshot(d)) === JSON.stringify(snapshot(site));
}

export function videoEmbed(url: unknown): { kind: "frame" | "file"; src: string } | null {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^www\.|^m\./, "");
  const yt =
    host === "youtu.be"
      ? u.pathname.slice(1)
      : host === "youtube.com"
        ? u.searchParams.get("v") || (/^\/(embed|shorts)\/([\w-]+)/.exec(u.pathname) || [])[2]
        : null;
  if (yt && /^[\w-]{6,20}$/.test(yt)) return { kind: "frame", src: `https://www.youtube-nocookie.com/embed/${yt}` };
  if (host === "bilibili.com") {
    const bv = (/\/video\/(BV[0-9A-Za-z]{8,12})/.exec(u.pathname) || [])[1];
    if (bv) return { kind: "frame", src: `https://player.bilibili.com/player.html?bvid=${bv}&autoplay=0` };
  }
  if (host === "vimeo.com") {
    const v = (/^\/(\d{5,12})/.exec(u.pathname) || [])[1];
    if (v) return { kind: "frame", src: `https://player.vimeo.com/video/${v}` };
  }
  if (/\.(mp4|webm|ogg|mov)$/i.test(u.pathname)) return { kind: "file", src: u.href };
  return null;
}
