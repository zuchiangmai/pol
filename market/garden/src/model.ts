// A site as V0.2's editor models it (lib/garden.js), the part the logic needs:
// a tree of pages, each a list of blocks; a page owns a subpage when a
// pageLink block in its body points at it, so the body's order is the
// contents' order. Everything here is pure: cleaning a block or a style before
// it is signed, the pages reachable from the home page, a new site's template,
// a published version made back into a draft, and a page's plain text (what
// a reader that knows no blocks shows). The editing itself (split, paste,
// move...) is the view's (packages/ui/src/views/garden/lib/garden.js).

import type { Block, Draft, Page, Profile, Run, SiteStyle, TemplateWords } from "@pol/app-kit/views/garden";
import { cleanColors, FONTS, RETIRED, THEME } from "./themes.ts";

type Obj = Record<string, unknown>;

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

export const TEXT = ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote", "toggle", "codeBlock"];
export const PROOF = ["stamps", "cities", "channels", "programs"];
const KINDS = [...TEXT, "image", "video", "pageLink", "divider", "bookmark", "table", ...PROOF];

const obj = (x: unknown): Obj => (x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
export const isText = (b: { readonly type?: unknown } | undefined): boolean => typeof b?.type === "string" && TEXT.includes(b.type);
export const isHex64 = (s: unknown): boolean => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
/** A file's name in a page: the CID the file service gave (V0.2: its SHA-256, still read). */
export const isMedia = (s: unknown): s is string => isHex64(s) || (typeof s === "string" && /^b[a-z2-7]{40,100}$/.test(s));
/** A page's or a block's id: 1 to 16 of a-z and 0-9, and not a name Object.prototype has. */
export const isName = (s: unknown): s is string => typeof s === "string" && /^[0-9a-z]{1,16}$/.test(s) && !(s in Object.prototype);

export function pageOf(site: { readonly pages: Readonly<Record<string, Page>> }, id: unknown): Page | undefined {
  return isName(id) && Object.hasOwn(site.pages, id) ? site.pages[id] : undefined;
}

// ---- text ----

const STYLES = ["bold", "italic", "strike", "code"] as const;

export const plain = (runs: readonly Run[] | undefined): string => (runs ?? []).map((r) => r.text).join("");

/** Links: http(s) and mailto out of the city; the city's own addresses; someone's /@name[/page]. */
export function cleanHref(u: unknown): string {
  const s = String(u ?? "").trim();
  if (s.length > LIMIT.url) return "";
  if (/^(https?:\/\/|mailto:)[^\s<>"]+$/i.test(s)) return s;
  if (/^\/(garden|events|archive|kiln|agora|polis|passport|friends)(\/[0-9a-z]+)*$/.test(s)) return s;
  if (/^\/@[a-z0-9-]{1,32}(\/[0-9a-z]{1,16})?$/.test(s)) return s;
  return "";
}

const run = (text: string, from: Obj): Run => {
  const r: Record<string, unknown> = { text };
  for (const k of STYLES) if (from[k]) r[k] = true;
  const href = cleanHref(from.href);
  if (href) r.href = href;
  return r as unknown as Run;
};
const sameStyle = (a: Obj, b: Obj): boolean => STYLES.every((k) => !!a[k] === !!b[k]) && (a.href ?? "") === (b.href ?? "");

/** Joins neighbouring runs of the same style and drops empty ones. */
export function normRuns(runs: readonly unknown[]): Run[] {
  const out: Obj[] = [];
  for (const raw of runs) {
    const r = obj(raw);
    if (typeof r.text !== "string" || r.text === "") continue;
    const last = out[out.length - 1];
    if (last && sameStyle(last, r)) last.text = `${String(last.text)}${r.text}`;
    else out.push(run(r.text, r) as unknown as Obj);
  }
  return out as unknown as Run[];
}

// ---- blocks ----

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const dim = (n: unknown): number => (Number.isInteger(n) && (n as number) > 0 && (n as number) < 100000 ? (n as number) : 0);
export const indentOf = (b: { readonly indent?: unknown } | undefined): number =>
  Number.isInteger(b?.indent) && (b?.indent as number) > 0 ? Math.min(b?.indent as number, LIMIT.indent) : 0;
const isImageSrc = (src: unknown): boolean =>
  typeof src === "string" && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(src);

function cleanImage(p: unknown): Obj | null {
  const props = obj(p);
  const orig = isMedia(props.orig) ? { orig: props.orig } : {};
  if (isMedia(props.media)) return { media: props.media, w: dim(props.w), h: dim(props.h), ...orig };
  if (isImageSrc(props.src)) return { src: props.src, w: dim(props.w), h: dim(props.h), ...orig };
  return null;
}

/** A bookmark's props without its picture. */
export const bare = (props: Obj): Obj => {
  const { src: _src, media: _media, w: _w, h: _h, ...rest } = props;
  return rest;
};

/** A block as it may be kept: known kinds, fields and lengths only; anything else is null. Every block signed passes here. */
export function cleanBlock(raw: unknown, newId: () => string): Block | null {
  const b = obj(raw);
  if (typeof b.type !== "string" || !KINDS.includes(b.type)) return null;
  const id = isName(b.id) ? b.id : newId();
  const n = indentOf(b as { indent?: unknown });
  const out = (x: Obj): Block => ({ id, type: b.type as string, ...x, ...(n > 0 ? { indent: n } : {}) }) as Block;
  const props = obj(b.props);
  if (isText(b as { type: string })) {
    const given = (Array.isArray(b.content) ? b.content : []).slice(0, LIMIT.runs).filter((r) => typeof obj(r).text === "string");
    let content = normRuns(given.map((r) => ({ ...obj(r), text: String(obj(r).text).slice(0, LIMIT.text) })));
    if (b.type === "codeBlock") content = normRuns(content.map((r) => ({ text: r.text })));
    if (b.type === "heading") return out({ props: { level: [1, 2, 3].includes(props.level as number) ? props.level : 2 }, content });
    if (b.type === "checkListItem") return out({ props: { checked: props.checked === true }, content });
    return out({ content });
  }
  if (b.type === "divider" || PROOF.includes(b.type)) return out({});
  if (b.type === "pageLink") return isName(props.pageId) ? out({ props: { pageId: props.pageId } }) : null;
  if (b.type === "video") {
    if (isMedia(props.media)) return out({ props: { media: props.media, w: dim(props.w), h: dim(props.h) } });
    const url = cleanHref(props.url);
    return /^https?:/i.test(url) ? out({ props: { url } }) : null;
  }
  if (b.type === "bookmark") {
    const url = cleanHref(props.url);
    if (!url) return null;
    const desc = str(props.desc, LIMIT.desc);
    const site = str(props.site, LIMIT.site);
    const { orig: _orig, ...pic } = cleanImage(props) ?? {};
    return out({ props: { url, title: str(props.title, LIMIT.title), ...(desc ? { desc } : {}), ...(site ? { site } : {}), ...pic } });
  }
  if (b.type === "table") {
    const rows = (Array.isArray(props.rows) ? props.rows : [])
      .slice(0, LIMIT.rows)
      .map((r) => (Array.isArray(r) ? r : []).slice(0, LIMIT.cols).map((c) => str(c, LIMIT.cell)));
    if (rows.length === 0) return null;
    const cols = Math.max(1, ...rows.map((r) => r.length));
    return out({ props: { rows: rows.map((r) => [...r, ...Array<string>(cols - r.length).fill("")]), head: props.head === true } });
  }
  const img = cleanImage(props);
  return img ? out({ props: { ...img, caption: str(props.caption, LIMIT.caption) } }) : null;
}

const ACCENTS: Readonly<Record<string, string>> = { ink: "", clay: "", sea: "", olive: "", plum: "", ochre: "" };

/** A style as it may be kept: a known theme (a retired one reads as polis), cleaned colours, a font, a cover. */
export function cleanStyle(raw: unknown): SiteStyle {
  const s = obj(raw);
  const out: Record<string, unknown> = {};
  const theme =
    typeof s.theme === "string" && Object.hasOwn(THEME, s.theme)
      ? s.theme
      : typeof s.theme === "string" && RETIRED.has(s.theme)
        ? "polis"
        : "paper";
  if (theme !== "paper") out.theme = theme;
  if (typeof s.accent === "string" && Object.hasOwn(ACCENTS, s.accent) && s.accent !== "ink") out.accent = s.accent;
  const colors = cleanColors(s.colors, theme);
  if (colors) out.colors = colors;
  if (typeof s.font === "string" && FONTS.has(s.font) && s.font !== THEME[theme]?.font) out.font = s.font;
  const cover = cleanImage(s.cover);
  if (cover) out.cover = cover;
  return out as SiteStyle;
}

// ---- the page tree ----

export const childIds = (page: Page | undefined): string[] =>
  (page?.blocks ?? []).filter((b) => b.type === "pageLink").map((b) => String(obj(b.props).pageId));

/** The pages reachable from the home page, in the contents' order; a page linked twice counts at the first. */
export function order(site: { readonly root: string; readonly pages: Readonly<Record<string, Page>> }): string[] {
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

/** Drops the pages no longer reachable: a page whose link was deleted is no longer part of the site. */
export function prune<D extends { readonly root: string; readonly pages: Readonly<Record<string, Page>> }>(d: D): D {
  const keep = new Set(order(d));
  if (keep.size === Object.keys(d.pages).length) return d;
  return { ...d, pages: Object.fromEntries(Object.entries(d.pages).filter(([id]) => keep.has(id))) };
}

export interface Snapshot {
  readonly root: string;
  readonly pages: readonly (Page & { readonly id: string })[];
  readonly style?: SiteStyle;
}

/** What is published of a draft: the reachable pages in order, each block cleaned; the style's chosen parts. */
export function snapshot(d: Pick<Draft, "root" | "pages" | "style">, newId: () => string): Snapshot {
  const style = cleanStyle(d.style);
  return {
    root: d.root,
    pages: order(d).map((id) => {
      const page = d.pages[id] as Page;
      return {
        id,
        title: String(page.title ?? "").slice(0, LIMIT.title),
        blocks: page.blocks
          .map((b) => cleanBlock(b, newId))
          .filter((b): b is Block => b !== null)
          .slice(0, LIMIT.blocks),
      };
    }),
    ...(Object.keys(style).length > 0 ? { style } : {}),
  };
}

/** The words a new site starts with. V0.2 had them translated; the logic has no language packs, so these are its source words, until the view gives them in the person's language (GardenApi.templateWords). */
export const WORDS: TemplateWords = { doing: "最近在做", about: "关于" };

/**
 * A new site (V0.2 template): the home page has no title, its name is the
 * card's; it starts with the avatar (when there is one) and the name as a
 * heading, the bio, "最近在做", and a link to a second page, "关于".
 */
export function template(
  profile: Profile,
  newId: (n?: number) => string,
  avatar: Block | null = null,
  words: TemplateWords = WORDS,
): Draft {
  const block = (type: string, extra: Obj = {}): Block => ({ id: newId(6), type, ...extra }) as Block;
  const para = (text = ""): Block => block("paragraph", { content: text ? [{ text }] : [] });
  const root = newId();
  const about = newId();
  const name = profile.name.trim();
  const head = [...(avatar ? [avatar] : []), ...(name ? [block("heading", { props: { level: 1 }, content: [{ text: name }] })] : [])];
  return {
    v: 2,
    root,
    rev: 0,
    pubRev: null,
    based: null,
    style: { theme: "polis" },
    pages: {
      [root]: {
        title: "",
        blocks: [
          ...head,
          para(profile.bio),
          block("heading", { props: { level: 2 }, content: [{ text: words.doing }] }),
          para(),
          block("pageLink", { props: { pageId: about } }),
          para(),
        ],
      },
      [about]: { title: words.about, blocks: [para()] },
    },
    profile: { name: profile.name, bio: profile.bio },
    card: {},
    meta: { base: {} },
  };
}

/** A draft not changed since it was made from the template. */
export const untouched = (d: Draft): boolean => d.rev === 0 && d.pubRev === null && d.based === null;

/** A draft as kept on the device, or one handed in (imported): undefined unless it has the shape of one. */
export function draftFrom(x: unknown): Draft | undefined {
  const d = obj(x);
  const pages = obj(d.pages);
  if ((d.v !== 1 && d.v !== 2) || typeof d.root !== "string" || !Object.hasOwn(pages, d.root)) return undefined;
  for (const page of Object.values(pages)) if (!Array.isArray(obj(page).blocks)) return undefined;
  const profile = obj(d.profile);
  const meta = obj(d.meta);
  return {
    v: 2,
    root: d.root,
    pages: pages as Record<string, Page>,
    style: obj(d.style) as SiteStyle,
    rev: typeof d.rev === "number" ? d.rev : 0,
    pubRev: typeof d.pubRev === "number" ? d.pubRev : null,
    based: typeof d.based === "string" ? d.based : null,
    profile: { name: typeof profile.name === "string" ? profile.name : "", bio: typeof profile.bio === "string" ? profile.bio : "" },
    card: obj(d.card),
    meta: {
      ...(meta.ghost === true ? { ghost: true } : {}),
      ...(meta.converted === true ? { converted: true } : {}),
      base: obj(meta.base),
    },
  } as Draft;
}

/** A page's plain text: one line a block, lists and headings with their marks (V0.2 blocksText); what a reader that knows no blocks shows. */
export function blocksText(blocks: readonly Block[], pageTitle: (id: string) => string): string {
  let num = 0;
  const line = (b: Block): string => {
    num = b.type === "numberedListItem" ? num + 1 : 0;
    const pad = "  ".repeat(indentOf(b));
    const x = isText(b) ? plain(b.content) : "";
    const props = obj(b.props);
    switch (b.type) {
      case "heading":
        return `${pad}${"#".repeat(Number(props.level ?? 2))} ${x}`;
      case "bulletListItem":
        return `${pad}- ${x}`;
      case "numberedListItem":
        return `${pad}${num}. ${x}`;
      case "checkListItem":
        return `${pad}${props.checked ? "[x] " : "[ ] "}${x}`;
      case "quote":
        return `${pad}> ${x}`;
      case "codeBlock":
        return `\`\`\`\n${x}\n\`\`\``;
      case "divider":
        return "---";
      case "pageLink":
        return pad + pageTitle(String(props.pageId));
      case "video":
      case "bookmark":
        return pad + String(props.url ?? "");
      case "table":
        return (props.rows as string[][]).map((r) => `| ${r.join(" | ")} |`).join("\n");
      case "image":
        return pad + String(props.caption ?? "");
      default:
        return isText(b) ? pad + x : "";
    }
  };
  return blocks
    .filter((b) => b.type !== "paragraph" || plain(b.content).length > 0)
    .map((b, i) => (i > 0 && (b.type === "paragraph" || !isText(b)) && b.type !== "divider" ? "\n" : "") + line(b))
    .filter((l) => l.trim() !== "")
    .join("\n");
}
