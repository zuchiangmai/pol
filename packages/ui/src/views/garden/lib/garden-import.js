/* 搬进园地：从 person-os 的导出、或者园地自己的源文件，变成一份园地的草稿。纯函数，Node 里测得了；
   图片要在浏览器里压（lib/image.js），所以这里只把要用的图片列出来，由应用取来压好再填进去。

   person-os 是园地的上游（Radicle rad:zJuF1QgBpzuWdeX3cbHaJrZBt4Gc），它的导出格式以它为准，这里跟着它走；
   现在照的是它的 3450bf1。它的导出是一个 tar（「个人设置 · 导出全部数据」）：
     data/pages.json    pages 表的整行：id、title、is_root（是不是首页）、content 是 { formatVersion: 2, blocks }
                        （更早的导出里 content 直接是那一串块，也认）
     data/assets.json   assets 表的整行：id、mime_type、byte_size
     assets/<id>        文件本身；正文里的图片、视频写成 person-asset:<id>（更早是 /api/assets/<id>，也认）
   还有 manifest.json、data/identities.json、data/app_records.json，园地用不上。
   页面模型本来就一样（子页面是正文里的 pageLink），BlockNote 的块多一层 children，这里摊平成缩进。
   它的网站 JSON（{ rootId, pages: [{ id, title, blocks }] }，服务器的草稿和本机原型都是这个样子）也认。
   园地的源文件是「导出、导入 · 源文件」存下的 JSON：{ format: "sibian-garden", v: 1, root, pages, style }，图片直接在里面。
   改名以前导出的（format 是 "sibian-door"）也收：那是各人自己存的备份，不是链接。 */
import { bare, block, cleanBlock, cleanStyle, isName, newId, normRuns, LIMIT, prune } from "./garden.js";
import { domain } from "../../../v02/lib/i18n.js";

const t = domain("os");

/* ---------- tar：只认普通文件，够读 person-os 的导出 ---------- */
export function readTar(bytes) {
  const out = new Map(), dec = new TextDecoder();
  const field = (o, n) => dec.decode(bytes.subarray(o, o + n)).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= bytes.length;) {
    const name = field(at, 100);
    if (!name) break;
    const prefix = field(at + 345, 155), size = parseInt(field(at + 124, 12).trim() || "0", 8), type = field(at + 156, 1);
    const full = prefix ? prefix + "/" + name : name, start = at + 512;
    if (!Number.isFinite(size) || size < 0 || start + size > bytes.length) throw new Error(t("tar 文件不完整"));
    if (type === "0" || type === "") out.set(full, bytes.subarray(start, start + size));
    at = start + Math.ceil(size / 512) * 512;
  }
  return out;
}

/* BlockNote 的行内字：{ type: "text", text, styles } 和 { type: "link", href, content }；也可能直接是一串字 */
function inline(content) {
  if (typeof content === "string") return normRuns([{ text: content }]);
  if (!Array.isArray(content)) return [];
  const runs = [];
  for (const x of content) {
    if (!x || typeof x !== "object") continue;
    const st = x.styles || {};
    const style = { bold: !!st.bold, italic: !!st.italic, strike: !!st.strike, code: !!st.code };
    if (x.type === "text" && typeof x.text === "string") runs.push({ text: x.text, ...style });
    else if (x.type === "link") for (const r of inline(x.content)) runs.push({ ...r, href: x.href });
  }
  return normRuns(runs);
}
const text = (content) => inline(content).map((r) => r.text).join("");
const tableRows = (content) => (Array.isArray(content?.rows) ? content.rows : []).slice(0, LIMIT.rows)
  .map((r) => (Array.isArray(r?.cells) ? r.cells : []).slice(0, LIMIT.cols).map((c) => text(Array.isArray(c) ? c : c?.content)));

const ASSET = /^(?:person-asset:|\/api\/assets\/)([0-9a-f-]{36})$/;
/* 一块 BlockNote → 园地的几块（它自己加上摊平的 children）。ids 是 person-os 页面的 id 到园地的页面名字；
   skipped 记下搬不过来的（上传的视频、音频、文件） */
function convert(b, n, ids, skipped) {
  if (!b || typeof b !== "object") return [];
  const p = b.props || {}, at = (x) => (x ? [{ ...x, ...(n ? { indent: Math.min(n, LIMIT.indent) } : {}) }] : []);
  let own = null;
  switch (b.type) {
    case "paragraph": case "bulletListItem": case "numberedListItem": case "quote":
      own = block(b.type, { content: inline(b.content) }); break;
    case "heading": own = block("heading", { props: { level: Math.min(3, Math.max(1, +p.level || 2)) }, content: inline(b.content) }); break;
    case "checkListItem": own = block("checkListItem", { props: { checked: !!p.checked }, content: inline(b.content) }); break;
    case "toggleListItem": own = block("toggle", { content: inline(b.content) }); break;
    case "codeBlock": own = block("codeBlock", { content: normRuns([{ text: text(b.content) }]) }); break;
    case "divider": own = block("divider"); break;
    case "pageLink": own = ids.has(p.pageId) ? block("pageLink", { props: { pageId: ids.get(p.pageId) } }) : null; break;
    case "table": { const rows = tableRows(b.content); own = rows.length ? block("table", { props: { rows } }) : null; break; }
    case "image": {
      const url = String(p.url || ""), caption = String(p.caption || "").slice(0, LIMIT.caption);
      const asset = ASSET.exec(url)?.[1];
      if (asset) own = block("image", { props: { asset, caption } });
      else if (/^data:image\//.test(url)) own = block("image", { props: { src: url, caption } });
      else if (/^https?:\/\//.test(url)) own = block("bookmark", { props: { url, title: caption || p.name || "" } });
      break;
    }
    case "video": {
      const url = String(p.url || "");
      if (/^https?:\/\//.test(url)) own = block("video", { props: { url } }); else if (url) skipped.push(t("视频", { $ctx: "搬家时搬不过来的一种东西", $note: "插进园地的提示「{n} 个{what}」里，放在句中" }));
      break;
    }
    case "audio": case "file": skipped.push(b.type === "audio" ? t("音频", { $ctx: "搬家时搬不过来的一种东西" }) : t("文件", { $ctx: "搬家时搬不过来的一种东西" })); break;
    default: { const c = inline(b.content); own = c.length ? block("paragraph", { content: c }) : null; }
  }
  const kids = (Array.isArray(b.children) ? b.children : []).flatMap((c) => convert(c, n + 1, ids, skipped));
  return [...at(own), ...kids];
}

/* person-os 的页面 → 园地的草稿。pages 是 data/pages.json 那一串，或者 LocalSite。
   返回 { draft, assets: [要取来压的图片 id], skipped: [搬不过来的] }；草稿里的图片先写着 asset，填好 src 再用 */
export function fromPersonOs(input) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.pages) ? input.pages : null;
  if (!list?.length) throw new Error(t("其中没有页面"));
  const local = !Array.isArray(input);
  const root = local ? input.rootId : (list.find((p) => p.is_root) || list[0]).id;
  const ids = new Map(list.map((p) => [p.id, newId()]));
  if (!ids.has(root)) throw new Error(t("未找到首页"));
  const skipped = [], pages = {};
  for (const p of list.slice(0, LIMIT.pages)) {
    const body = local ? p.blocks : Array.isArray(p.content) ? p.content : p.content?.blocks;
    const blocks = (Array.isArray(body) ? body : []).flatMap((b) => convert(b, 0, ids, skipped));
    pages[ids.get(p.id)] = { title: String(p.title || "").slice(0, LIMIT.title), blocks: blocks.slice(0, LIMIT.blocks) };
  }
  const draft = prune({ v: 1, root: ids.get(root), pages, style: {}, rev: 1, pubRev: null, based: null });
  const assets = [...new Set(Object.values(draft.pages).flatMap((p) => p.blocks).filter((b) => b.type === "image" && b.props.asset).map((b) => b.props.asset))];
  return { draft, assets, skipped };
}

/* 取来压好的图片填回去（{ id: { src, w, h } }）；没取到的那几块去掉 */
export function fillAssets(draft, images) {
  const pages = {};
  for (const [id, p] of Object.entries(draft.pages)) {
    pages[id] = { ...p, blocks: p.blocks.flatMap((b) => {
      if (b.type !== "image" || !b.props.asset) return [b];
      const img = images[b.props.asset];
      return img ? [{ ...b, props: { src: img.src, w: img.w, h: img.h, caption: b.props.caption } }] : [];
    }) };
  }
  return { ...draft, pages };
}

/* 园地的源文件：导出时存下的整个网站（图片在里面），导入时每一块、样式照样洗一遍。
   草稿 v2（#214）的连同名字、介绍、名片的格子一起存（v: 2），导入后由园地经 toDraftV2（lib/draft-core.ts）洗、进草稿；v1 的只有页面 */
export const SOURCE = "sibian-garden";
export const isSource = (json) => json?.format === SOURCE || json?.format === "sibian-door";
export function toSource(draft, media = () => "") {
  const img = (p) => (p?.media ? { src: media(p.media), w: p.w, h: p.h } : p);
  const pages = Object.fromEntries(Object.entries(draft.pages).map(([id, p]) => [id, {
    title: p.title, blocks: p.blocks.map((b) => (b.type === "image" ? { ...b, props: { ...img(b.props), caption: b.props.caption } }
      : b.type === "bookmark" && b.props.media ? { ...b, props: { ...bare(b.props), ...img(b.props) } } : b)),
  }]));
  const style = { ...(draft.style || {}) };
  if (style.cover) style.cover = img(style.cover);
  const v2 = draft.v === 2 ? { profile: draft.profile, card: draft.card } : null;
  return { format: SOURCE, v: v2 ? 2 : 1, root: draft.root, pages, style, ...v2 };
}
export function fromSource(json) {
  if (!isSource(json) || (json.v !== 1 && json.v !== 2) || !isName(json.root) || !json.pages || typeof json.pages !== "object") throw new Error(t("不是有效的园地源文件"));
  const pages = {};
  for (const [id, p] of Object.entries(json.pages).slice(0, LIMIT.pages)) {
    if (!isName(id) || !p || typeof p !== "object") continue;
    pages[id] = { title: String(p.title || "").slice(0, LIMIT.title), blocks: (Array.isArray(p.blocks) ? p.blocks : []).map(cleanBlock).filter(Boolean).slice(0, LIMIT.blocks) };
  }
  if (!Object.hasOwn(pages, json.root)) throw new Error(t("源文件中没有首页"));
  const v2 = json.v === 2 ? { profile: json.profile, card: json.card } : null;
  return prune({ v: v2 ? 2 : 1, root: json.root, pages, style: cleanStyle(json.style), rev: 1, pubRev: null, based: null, ...v2 });
}
