/* 搬进花园：从 person-os 的导出、或者花园自己的源文件，变成一份花园的草稿（V0.2 lib/garden-import.js）。纯函数；
   图片要在浏览器里压，所以这里只把要用的图片列出来，由界面插件取来压好再填进去。

   person-os 是花园的上游（Radicle rad:zJuF1QgBpzuWdeX3cbHaJrZBt4Gc），它的导出格式以它为准，这里跟着它走；
   现在照的是它的 3450bf1。它的导出是一个 tar（「个人设置 · 导出全部数据」）：
     data/pages.json    pages 表的整行：id、title、is_root（是不是首页）、content 是 { formatVersion: 2, blocks }
                        （更早的导出里 content 直接是那一串块，也认）
     data/assets.json   assets 表的整行：id、mime_type、byte_size
     assets/<id>        文件本身；正文里的图片、视频写成 person-asset:<id>（更早是 /api/assets/<id>，也认）
   页面模型本来就一样（子页面是正文里的 pageLink），BlockNote 的块多一层 children，这里摊平成缩进。
   它的网站 JSON（{ rootId, pages: [{ id, title, blocks }] }）也认。
   花园的源文件是导出时存下的 JSON：{ format: "sibian-garden", v: 1, root, pages, style }，图片直接在里面；
   改名以前导出的（format 是 "sibian-door"）也收。
   做不了时抛出的句子是原文，界面插件说成看的人的语言。 */
import { refusal } from "@pol/app-kit";
import type { Block, Page } from "../../model.ts";
import { block, cleanBlock, cleanStyle, isName, LIMIT, newId, normRuns } from "./blocks.ts";

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
/** What could not be brought along. */
export type Skipped = "video" | "audio" | "file";

/* ---------- tar：只认普通文件，够读 person-os 的导出 ---------- */
export function readTar(bytes: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  const field = (o: number, n: number): string => dec.decode(bytes.subarray(o, o + n)).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= bytes.length; ) {
    const name = field(at, 100);
    if (!name) break;
    const prefix = field(at + 345, 155);
    const size = Number.parseInt(field(at + 124, 12).trim() || "0", 8);
    const type = field(at + 156, 1);
    const full = prefix ? `${prefix}/${name}` : name;
    const start = at + 512;
    if (!Number.isFinite(size) || size < 0 || start + size > bytes.length) throw new Error("tar 文件不完整");
    if (type === "0" || type === "") out.set(full, bytes.subarray(start, start + size));
    at = start + Math.ceil(size / 512) * 512;
  }
  return out;
}

type InlineRun = { text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; href?: unknown };
/* BlockNote 的行内字：{ type: "text", text, styles } 和 { type: "link", href, content }；也可能直接是一串字 */
function inline(content: unknown): InlineRun[] {
  if (typeof content === "string") return normRuns([{ text: content }]);
  if (!Array.isArray(content)) return [];
  const runs: InlineRun[] = [];
  for (const raw of content) {
    const x = obj(raw);
    const st = obj(x.styles);
    const style = { bold: !!st.bold, italic: !!st.italic, strike: !!st.strike, code: !!st.code };
    if (x.type === "text" && typeof x.text === "string") runs.push({ text: x.text, ...style });
    else if (x.type === "link") for (const r of inline(x.content)) runs.push({ ...r, href: x.href });
  }
  return normRuns(runs);
}
const text = (content: unknown): string =>
  inline(content)
    .map((r) => r.text)
    .join("");
const tableRows = (content: unknown): string[][] => {
  const rawRows = obj(content).rows;
  const rows: readonly unknown[] = Array.isArray(rawRows) ? rawRows : [];
  return rows.slice(0, LIMIT.rows).map((r) => {
    const rawCells = obj(r).cells;
    const cells: readonly unknown[] = Array.isArray(rawCells) ? rawCells : [];
    return cells.slice(0, LIMIT.cols).map((c) => text(Array.isArray(c) ? c : obj(c).content));
  });
};

const ASSET = /^(?:person-asset:|\/api\/assets\/)([0-9a-f-]{36})$/;
/* 一块 BlockNote → 花园的几块（它自己加上摊平的 children）。ids 是 person-os 页面的 id 到花园的页面名字；
   skipped 记下搬不过来的（上传的视频、音频、文件） */
function convert(raw: unknown, n: number, ids: Map<unknown, string>, skipped: Skipped[]): Block[] {
  const b = obj(raw);
  if (!b.type) return [];
  const p = obj(b.props);
  const at = (x: Block | null): Block[] => (x ? [{ ...x, ...(n ? { indent: Math.min(n, LIMIT.indent) } : {}) }] : []);
  let own: Block | null = null;
  switch (b.type) {
    case "paragraph":
    case "bulletListItem":
    case "numberedListItem":
    case "quote":
      own = block(String(b.type), { content: inline(b.content) });
      break;
    case "heading":
      own = block("heading", { props: { level: Math.min(3, Math.max(1, Number(p.level) || 2)) }, content: inline(b.content) });
      break;
    case "checkListItem":
      own = block("checkListItem", { props: { checked: !!p.checked }, content: inline(b.content) });
      break;
    case "toggleListItem":
      own = block("toggle", { content: inline(b.content) });
      break;
    case "codeBlock":
      own = block("codeBlock", { content: normRuns([{ text: text(b.content) }]) });
      break;
    case "divider":
      own = block("divider");
      break;
    case "pageLink":
      own = ids.has(p.pageId) ? block("pageLink", { props: { pageId: ids.get(p.pageId) } }) : null;
      break;
    case "table": {
      const rows = tableRows(b.content);
      own = rows.length ? block("table", { props: { rows } }) : null;
      break;
    }
    case "image": {
      const url = String(p.url || "");
      const caption = String(p.caption || "").slice(0, LIMIT.caption);
      const asset = ASSET.exec(url)?.[1];
      if (asset) own = block("image", { props: { asset, caption } });
      else if (/^data:image\//.test(url)) own = block("image", { props: { src: url, caption } });
      else if (/^https?:\/\//.test(url)) own = block("bookmark", { props: { url, title: caption || p.name || "" } });
      break;
    }
    case "video": {
      const url = String(p.url || "");
      if (/^https?:\/\//.test(url)) own = block("video", { props: { url } });
      else if (url) skipped.push("video");
      break;
    }
    case "audio":
    case "file":
      skipped.push(b.type as Skipped);
      break;
    default: {
      const c = inline(b.content);
      own = c.length ? block("paragraph", { content: c }) : null;
    }
  }
  const kids = (Array.isArray(b.children) ? b.children : []).flatMap((c) => convert(c, n + 1, ids, skipped));
  return [...at(own), ...kids];
}

/** A draft before it is a draft: its pages, which page is home, and how far along it is. */
export interface Rough {
  readonly v: 1 | 2;
  readonly root: string;
  readonly pages: Readonly<Record<string, Page>>;
  readonly style: Readonly<Obj>;
  readonly rev: number;
  readonly pubRev: null;
  readonly based: null;
  readonly profile?: unknown;
  readonly card?: unknown;
}

/** Drops the pages no longer reachable from the home page. */
function prune(d: Rough): Rough {
  const seen = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id) || !Object.hasOwn(d.pages, id)) return;
    seen.add(id);
    for (const b of d.pages[id]?.blocks ?? []) if (b.type === "pageLink") visit(String(obj(b.props).pageId));
  };
  visit(d.root);
  return seen.size === Object.keys(d.pages).length
    ? d
    : { ...d, pages: Object.fromEntries(Object.entries(d.pages).filter(([id]) => seen.has(id))) };
}

/* person-os 的页面 → 花园的草稿。pages 是 data/pages.json 那一串，或者它本机的网站 JSON。
   返回 { draft, assets: [要取来压的图片 id], skipped: [搬不过来的] }；草稿里的图片先写着 asset，填好 src 再用 */
export function fromPersonOs(input: unknown): { draft: Rough; assets: string[]; skipped: Skipped[] } {
  const list = (Array.isArray(input) ? input : Array.isArray(obj(input).pages) ? obj(input).pages : null) as Obj[] | null;
  if (!list?.length) throw new Error("其中没有页面");
  const local = !Array.isArray(input);
  const root = local ? obj(input).rootId : (list.find((p) => p.is_root) || list[0])?.id;
  const ids = new Map<unknown, string>(list.map((p) => [p.id, newId()]));
  if (!ids.has(root)) throw new Error("未找到首页");
  const skipped: Skipped[] = [];
  const pages: Record<string, Page> = {};
  for (const p of list.slice(0, LIMIT.pages)) {
    const body = local ? p.blocks : Array.isArray(p.content) ? p.content : obj(p.content).blocks;
    const blocks = (Array.isArray(body) ? body : []).flatMap((b) => convert(b, 0, ids, skipped));
    pages[ids.get(p.id) as string] = { title: String(p.title || "").slice(0, LIMIT.title), blocks: blocks.slice(0, LIMIT.blocks) };
  }
  const draft = prune({ v: 1, root: ids.get(root) as string, pages, style: {}, rev: 1, pubRev: null, based: null });
  const assets = [
    ...new Set(
      Object.values(draft.pages)
        .flatMap((p) => p.blocks)
        .filter((b) => b.type === "image" && obj(b.props).asset)
        .map((b) => String(obj(b.props).asset)),
    ),
  ];
  return { draft, assets, skipped };
}

/* 取来压好的图片填回去（{ id: { src, w, h } }）；没取到的那几块去掉 */
export function fillAssets(draft: Rough, images: Readonly<Record<string, { src: string; w: number; h: number }>>): Rough {
  const pages: Record<string, Page> = {};
  for (const [id, p] of Object.entries(draft.pages)) {
    pages[id] = {
      ...p,
      blocks: p.blocks.flatMap((b) => {
        const props = obj(b.props);
        if (b.type !== "image" || !props.asset) return [b];
        const img = images[String(props.asset)];
        return img ? [{ ...b, props: { src: img.src, w: img.w, h: img.h, caption: props.caption } }] : [];
      }),
    };
  }
  return { ...draft, pages };
}

/* 花园的源文件：导出时存下的整个网站（图片在里面），导入时每一块、样式照样洗一遍。v2 的连同名字、介绍一起存 */
export const SOURCE = "sibian-garden";
export const isSource = (json: unknown): boolean => obj(json).format === SOURCE || obj(json).format === "sibian-door";
export function fromSource(json: unknown): Obj {
  const j = obj(json);
  if (!isSource(j) || (j.v !== 1 && j.v !== 2) || !isName(j.root) || !j.pages || typeof j.pages !== "object")
    throw refusal("不是有效的花园源文件");
  const pages: Record<string, Page> = {};
  for (const [id, raw] of Object.entries(obj(j.pages)).slice(0, LIMIT.pages)) {
    const p = obj(raw);
    if (!isName(id) || !raw) continue;
    pages[id] = {
      title: String(p.title || "").slice(0, LIMIT.title),
      blocks: (Array.isArray(p.blocks) ? p.blocks : [])
        .map(cleanBlock)
        .filter((b): b is Block => b !== null)
        .slice(0, LIMIT.blocks),
    };
  }
  if (!Object.hasOwn(pages, j.root)) throw refusal("源文件中没有首页");
  const v2 = j.v === 2 ? { profile: j.profile, card: j.card } : {};
  return {
    ...prune({ v: j.v === 2 ? 2 : 1, root: j.root, pages, style: cleanStyle(j.style) as Obj, rev: 1, pubRev: null, based: null }),
    ...v2,
  };
}
