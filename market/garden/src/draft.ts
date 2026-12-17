import { buildCardLink, CardLinkSchema } from "@pol/app-kit";
import type { Block, CardLink, Draft, Page, Profile, Run, SiteStyle, TemplateWords } from "./model.ts";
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

const TEXT = ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote", "toggle", "codeBlock"];
const PROOF = ["stamps", "cities", "channels", "programs"];
const KINDS = [...TEXT, "image", "video", "pageLink", "divider", "bookmark", "table", ...PROOF];

const obj = (x: unknown): Obj => (x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
const isText = (b: { readonly type?: unknown } | undefined): boolean => typeof b?.type === "string" && TEXT.includes(b.type);
const isHex64 = (s: unknown): boolean => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
export const isMedia = (s: unknown): s is string => isHex64(s) || (typeof s === "string" && /^b[a-z2-7]{40,100}$/.test(s));
const isName = (s: unknown): s is string => typeof s === "string" && /^[0-9a-z]{1,16}$/.test(s) && !(s in Object.prototype);

function pageOf(site: { readonly pages: Readonly<Record<string, Page>> }, id: unknown): Page | undefined {
  return isName(id) && Object.hasOwn(site.pages, id) ? site.pages[id] : undefined;
}

const STYLES = ["bold", "italic", "strike", "code"] as const;

export const plain = (runs: readonly Run[] | undefined): string => (runs ?? []).map((r) => r.text).join("");

export function cleanHref(u: unknown): string {
  const s = String(u ?? "").trim();
  if (s.length > LIMIT.url) return "";
  if (/^https?:\/\/[^@/?#\s<>"'\\]+(?:[/?#][^\s<>"'\\]*)?$/i.test(s)) return URL.canParse(s) ? s : "";
  if (/^mailto:/i.test(s) || /^[^/]*@/.test(s)) {
    const email = s.replace(/^mailto:/i, "");
    if (email.indexOf("@") > 64) return "";
    if (!/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(email)) return "";
    return buildCardLink("email", email)?.url ?? "";
  }
  if (/^\/(garden|events|archive|kiln|agora|polis|passport|friends)(\/[0-9a-z]+)*$/.test(s)) return s;
  if (/^\/@[a-z0-9-]{1,32}(\/[0-9a-z]{1,16})?$/.test(s)) return s;
  return "";
}

export function contactHref(raw: string): string {
  return cleanHref(raw) || cleanHref(buildCardLink("website", raw)?.url);
}

export function cleanCardLinks(links: readonly unknown[]): CardLink[] {
  if (!Array.isArray(links)) return [];
  const out: CardLink[] = [];
  for (const item of links) {
    if (out.length === 8) break;
    if (!CardLinkSchema.is(item)) continue;
    const label = item.label.trim();
    const raw = item.url.trim();
    const value = item.value?.trim();
    const fields = {
      label,
      ...(item.kind ? { kind: item.kind } : {}),
      ...(value ? { value } : {}),
    };
    if (!raw && item.kind !== "email") {
      if (value) out.push({ ...fields, url: "" });
      continue;
    }
    const url = contactHref(raw || value || "");
    if (url.startsWith("mailto:")) {
      const email = buildCardLink("email", url, label);
      if (email) out.push(email);
    } else if (url && item.kind !== "email") {
      out.push({ ...fields, url });
    }
  }
  return out;
}

type MutableRun = { -readonly [K in keyof Run]: Run[K] };

const run = (text: string, from: Obj): MutableRun => {
  const r: MutableRun = { text };
  for (const k of STYLES) if (from[k]) r[k] = true;
  const href = cleanHref(from.href);
  if (href) r.href = href;
  return r;
};
const sameStyle = (a: Run, b: Obj): boolean => STYLES.every((k) => !!a[k] === !!b[k]) && (a.href ?? "") === (b.href ?? "");

function normRuns(runs: readonly unknown[]): Run[] {
  const out: MutableRun[] = [];
  for (const raw of runs) {
    const r = obj(raw);
    if (typeof r.text !== "string" || r.text === "") continue;
    const last = out[out.length - 1];
    if (last && sameStyle(last, r)) last.text = `${last.text}${r.text}`;
    else out.push(run(r.text, r));
  }
  return out;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const dim = (n: unknown): number => (Number.isInteger(n) && (n as number) > 0 && (n as number) < 100000 ? (n as number) : 0);
const indentOf = (b: { readonly indent?: unknown } | undefined): number =>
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

export const bare = (props: Obj): Obj => {
  const { src: _src, media: _media, w: _w, h: _h, ...rest } = props;
  return rest;
};

function cleanBlock(raw: unknown, newId: () => string): Block | null {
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

function cleanStyle(raw: unknown): SiteStyle {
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

const childIds = (page: Page | undefined): string[] =>
  (page?.blocks ?? []).filter((b) => b.type === "pageLink").map((b) => String(obj(b.props).pageId));

function order(site: { readonly root: string; readonly pages: Readonly<Record<string, Page>> }): string[] {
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

export const WORDS: TemplateWords = { doing: "最近在做", about: "关于" };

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

export const untouched = (d: Draft): boolean => d.rev === 0 && d.pubRev === null && d.based === null;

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
