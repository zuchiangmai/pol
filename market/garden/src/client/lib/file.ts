/* 园地文件（V0.2 lib/garden-file.ts）：一份草稿 ↔ 一个双击就能离线打开的 .html；还有阅读副本（发布出去的那一版，整站一个 HTML 文件）。
   页面是 site.tsx 画的那套，样式在文件里；源数据放在 #garden-source 里，JSON.stringify 之后把 < 换成 <，
   正文里的 </script> 就关不掉它。导入只把 #garden-source 当数据读，不执行、不插入文件里的任何 HTML。
   源数据是草稿本身（名字、介绍、页面、主题原样），加上代写标记和图片：{ format, v: 2, …草稿, meta: { ghost? }, files: { 指纹: data: 地址 } }。
   读回来经 import.ts 的 fromSource 洗每一块、再经 toDraft 迁成草稿，和以前导出的 JSON 源文件走同一条路 */
import { createElement, Fragment } from "react";
import type { Avatar, Draft, Page, Proofs, Published, SiteStyle } from "../../model.ts";
import type { T } from "../face.ts";
import readCss from "../read.css?raw";
import { Crumbs, type Drawn, Sign, type SiteCtx, SitePage, styleProps } from "../site.tsx";
import themesCss from "../themes.css?raw";
import { isHex64, LIMIT, newId } from "./blocks.ts";
import { fromSource, isSource, SOURCE } from "./import.ts";
import { markup } from "./markup.ts";
import { RETIRED } from "./themes.ts";

/** 超过这么大，导出前提示「文件较大」 */
export const BIG = 50 * 1024 * 1024;
/** 认得的最新的源数据版本；比它新的提示先更新 */
const V = 2;
export type Problem = "not-garden" | "too-new" | "broken";
export interface Imported {
  readonly draft: Draft;
  readonly files: Map<string, Blob>;
}

const CSS = (): string => readCss + themesCss;
const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
/** The attributes of the site's theme, written into a tag. */
const styleAttrs = (style: SiteStyle | undefined): string =>
  Object.entries(styleProps(style))
    .map(([k, v]) =>
      k === "style"
        ? ` style="${esc(
            Object.entries(v as Record<string, string>)
              .map(([n, x]) => `${n}:${x}`)
              .join(";"),
          )}"`
        : ` ${k}="${esc(v)}"`,
    )
    .join("");

/** One section a page: the crumbs above it, then the page. */
function pages(site: Drawn, ctx: SiteCtx, href: (p: string) => string): string {
  const order = [site.root, ...Object.keys(site.pages).filter((p) => p !== site.root)];
  return order
    .map(
      (p) =>
        `<section id="p-${esc(p)}" class="dr-article">${markup(
          createElement(
            Fragment,
            null,
            createElement(Crumbs, { site, pageId: p, href, t: ctx.t }),
            createElement(SitePage, { pageId: p, ctx }),
          ),
        )}</section>`,
    )
    .join('<hr class="dr-page-break">');
}

/** 草稿 → 一个 .html。导出草稿还是已发布版由调用的人拼好草稿再传；proofs 是证明块里画什么（编辑器里看到的那一份） */
export async function gardenFile(draft: Draft, { proofs, t }: { readonly proofs: Proofs; readonly t: T }): Promise<string> {
  const urls: Record<string, string> = {};
  const { rev: _rev, pubRev: _pubRev, based: _based, meta, ...rest } = draft;
  const source = { ...rest, format: SOURCE, v: V, meta: meta.ghost ? { ghost: true } : {}, files: urls };
  const data = JSON.stringify(source).replace(/</g, "\\u003c");
  const href = (p: string): string => `#p-${p}`;
  const title = draft.pages[draft.root]?.title || draft.profile.name;
  const visible: Drawn = { ...draft, name: t("园地", { $ctx: "应用名：园地，一个人的网站" }), profile: { name: "" }, proofs };
  const ctx: SiteCtx = { site: visible, href, useImg: (hash) => urls[hash] || "", t };
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${CSS()}</style></head>` +
    `<body class="dr-read-frame"${styleAttrs(draft.style)}><div class="dr-read">` +
    pages(visible, ctx, href) +
    `</div><script type="application/json" id="garden-source">${data}</script></body></html>`
  );
}

/* 阅读副本：整个网站一个 HTML 文件，每一页一节，页与页之间在文件里跳；不带任何脚本，放到哪里都能读 */
export async function exportReading(
  site: Published,
  { t, me, img }: { readonly t: T; readonly me: string; readonly img: (cid: string) => string },
): Promise<string> {
  const href = (p: string): string => `#p-${p}`;
  const ctx: SiteCtx = { site, href, useImg: img, t };
  const title = site.pages[site.root]?.title || site.name || t("园地", { $ctx: "应用名：园地，一个人的网站" });
  const lang = document.documentElement.lang || "zh-Hans";
  return (
    `<!doctype html><html lang="${esc(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(title)}</title><style>${CSS()}</style></head>` +
    `<body class="dr-read-frame"${styleAttrs(site.style)}><div class="dr-read"><header class="dr-rhead"><a class="dr-site" href="#p-${esc(site.root)}">${esc(title)}</a></header>` +
    pages(site, ctx, href) +
    markup(createElement(Sign, { site, sigil: me, t, verified: true })) +
    `</div><script type="application/json" id="garden-records">[]</script></body></html>`
  );
}

/* 文件里的源数据：.html 里 #garden-source 那一段的字（不交给浏览器去解析整页），.json 整个就是 */
function sourceText(text: string): string | null {
  if (/^\s*[{[]/.test(text)) return text;
  return /<script\b[^>]*\bid=["']?garden-source["']?[^>]*>([\s\S]*?)<\/script>/i.exec(text)?.[1] ?? null;
}

const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
/* data:…;base64,… 变回字节和类型 */
export function dataUrlBytes(src: unknown): { mime: string; bytes: Uint8Array } | null {
  const m = /^data:([^;,]+);base64,(.*)$/.exec(String(src || ""));
  if (!m) return null;
  const bin = atob(m[2] ?? "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime: m[1] ?? "", bytes };
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
const str = (x: unknown): string => (typeof x === "string" ? x : "");

/** A card's avatar, when it has the shape of one: what of a card the draft carries. */
function avatarOf(x: unknown): Avatar | undefined {
  const a = obj(x);
  if (typeof a.style === "string" && typeof a.seed === "string") return { style: a.style, seed: a.seed };
  const f = obj(a.file);
  if (typeof f.hash === "string" && typeof f.mime === "string" && typeof f.size === "number")
    return { file: { hash: f.hash, mime: f.mime, size: f.size } };
  return undefined;
}

/* 首页没有标题（网站名就是名片上的名字）。以前写在首页标题里的字挪成正文最前面的大标题；只改草稿、不签名 */
function homeAsBlock(d: Draft): Draft {
  const home = d.pages[d.root] as Page;
  const title = home.title.trim();
  if (!home.title) return d;
  /* 满页先保留原标题，腾出空间后再迁；不能让发布时截掉原末块 */
  if (title && home.blocks.length >= LIMIT.blocks) return d;
  const head = { id: newId(6), type: "heading", props: { level: 1 }, content: [{ text: title }] };
  const blocks = title ? [head, ...home.blocks] : home.blocks;
  return { ...d, pages: { ...d.pages, [d.root]: { ...home, title: "", blocks } } };
}

/** 任何一份草稿（导入的文件里的 v1、v2）→ 草稿；不是草稿（没有首页、不认识的版本）回 null。v1 的名字、介绍是现在的 */
export function toDraft(x: unknown, now: { readonly profile: { readonly name: string; readonly bio: string } }): Draft | null {
  const d = obj(x);
  const pages = obj(d.pages);
  if ((d.v !== 1 && d.v !== 2) || typeof d.root !== "string" || !Object.hasOwn(pages, d.root)) return null;
  const style = obj(d.style);
  const m = obj(d.meta);
  const profile = d.v === 2 ? obj(d.profile) : now.profile;
  const avatar = avatarOf(obj(d.card).avatar);
  return homeAsBlock({
    v: 2,
    root: d.root,
    pages: pages as Draft["pages"],
    style: (RETIRED.has(style.theme) ? { ...style, theme: "polis" } : style) as SiteStyle,
    rev: typeof d.rev === "number" ? d.rev : 0,
    pubRev: typeof d.pubRev === "number" ? d.pubRev : null,
    based: typeof d.based === "string" ? d.based : null,
    profile: { name: str(profile.name), bio: str(profile.bio) },
    card: avatar ? { avatar } : {},
    meta: { ...(m.ghost === true ? { ghost: true } : {}), base: {} },
  });
}

/** 一个 .html（新的）或 .json（以前的源文件）→ 草稿和它的文件。图片按内容重算指纹，对不上的丢掉，用它的那几块也去掉 */
export async function importHtml(file: Blob, now: Parameters<typeof toDraft>[1]): Promise<Imported | { problem: Problem }> {
  const text = sourceText(await file.text());
  if (text == null) return { problem: "not-garden" };
  let src: Obj;
  try {
    src = JSON.parse(text);
  } catch {
    return { problem: "broken" };
  }
  if (!isSource(src)) return { problem: "not-garden" };
  if (typeof src.v === "number" && src.v > V) return { problem: "too-new" };
  const files = new Map<string, Blob>();
  const bad = new Set<string>();
  for (const [hash, url] of Object.entries(obj(src.files))) {
    const got = isHex64(hash) ? dataUrlBytes(url) : null;
    const bytes = got ? new Uint8Array(got.bytes) : null;
    if (got && bytes && hex(await crypto.subtle.digest("SHA-256", bytes)) === hash) files.set(hash, new Blob([bytes], { type: got.mime }));
    else bad.add(hash);
  }
  let clean: Obj;
  try {
    clean = fromSource(src);
  } catch {
    return { problem: "broken" };
  }
  const draft = toDraft({ ...clean, meta: { ghost: obj(src.meta).ghost } }, now);
  if (!draft) return { problem: "broken" };
  if (!bad.size) return { draft, files };
  const ok = (b: { readonly props?: Readonly<Obj> }): boolean => !bad.has(String(b.props?.media));
  const kept = Object.fromEntries(Object.entries(draft.pages).map(([id, p]) => [id, { ...p, blocks: p.blocks.filter(ok) }]));
  const { cover, ...style } = draft.style;
  return { draft: { ...draft, pages: kept, style: cover && bad.has(String(cover.media)) ? style : draft.style }, files };
}
