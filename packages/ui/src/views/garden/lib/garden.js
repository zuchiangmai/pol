/* 园地：自己的园地，一个人的个人网站。模型照 Notion 的页面：
   一个页面拥有一个子页面，就是它的正文里有一块指向它的 pageLink；正文里的次序就是子页面的次序。
   目录、面包屑、访客看到的导航都是这些块的不同看法，没有第二份清单要对齐，在正文里挪一块和在目录里挪一页是同一件事。
   嵌套也不另存一棵树：每一块带一个缩进层数，折叠块、列表下面的东西就是紧跟着、缩进更深的那几块。

   草稿在这台设备的草稿区里（不签名、不出这台设备）。发布是签一条托管的 site/tree（lib/site.js），种法是 garden：
   页面树（整个网站的快照）写在它的 site 里，图片是按指纹存在服务器上的文件，快照里按指纹指着它们。网站里放了「到过的场」「住的城」「我的频道」，
   这一版的 cites 列出做证明的那几条记录（活动主办人签收的章、协调者签的准入……），跟着网站一起发出去。
   访客只读主人签的、那个地块现在的那一版，和它引用的、签名对得上的证明。
   这里只放纯函数：城里的应用、访客页（src/garden/read.js）和 Node 里的测试都用它。 */
import { THEME, FONTS, RETIRED, cleanColors } from "./garden-themes.js";
export { THEMES, THEME, FONTS, RETIRED, colorsOf } from "./garden-themes.js";
import { domain } from "../../../v02/lib/i18n.js";
import { latest, current } from "./site.js";
export { latest, current };

const t = domain("os");

/* 字的块：checkListItem 带 checked，toggle 下面缩进更深的几块是它折起来的内容，codeBlock 只有字没有样式 */
export const TEXT = ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote", "toggle", "codeBlock"];
/* 证明块：内容不在块里，发布时从我的记录里取，引用的证明跟着网站走 */
export const PROOF = ["stamps", "cities", "channels", "programs"];
const KINDS = [...TEXT, "image", "video", "pageLink", "divider", "bookmark", "table", ...PROOF];
export const isText = (b) => TEXT.includes(b?.type);
export const LIMIT = { pages: 300, blocks: 2000, title: 200, text: 20000, runs: 500, url: 2000, caption: 500, desc: 400, site: 80, indent: 4, rows: 40, cols: 10, cell: 1000, cites: 800 };
const HEX64 = /^[0-9a-f]{64}$/;
export const isHex64 = (s) => HEX64.test(s || "");
export const isHex16 = (s) => /^[0-9a-f]{16}$/.test(s || "");
/* pol: a file a page shows is named by what pol's file service gives back for it, a CID (base32, "b…"), where V0.2 named
   it by its SHA-256; both are taken, so what V0.2 exported still reads */
export const isMedia = (s) => isHex64(s) || /^b[a-z2-7]{40,100}$/.test(s || "");


/* 页面、区块的名字：小写字母和数字。Object.prototype 上的名字（constructor 之类）不收：页面按名字放在普通对象里 */
export const isName = (s) => typeof s === "string" && /^[0-9a-z]{1,16}$/.test(s) && !(s in Object.prototype);
export const pageOf = (site, id) => (isName(id) && Object.hasOwn(site.pages, id) ? site.pages[id] : null);

const ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789";
export const newId = (n = 8) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => ALPHA[b % 36]).join("");

/* ---------- 行内文字：一串 run，每段一样的样式 ---------- */
/* run = { text, bold?, italic?, strike?, code?, href? }，样式只写 true 的那几样 */
const STYLES = ["bold", "italic", "strike", "code"];
const same = (a, b) => STYLES.every((k) => !!a[k] === !!b[k]) && (a.href || "") === (b.href || "");
export const plain = (runs) => (runs || []).map((r) => r.text).join("");
export const lengthOf = (runs) => plain(runs).length;

/* 链接：站外的 http(s)、mailto；城里的地址（园地、活动、档案馆、工坊……）只收字母数字；别人的短名 /@<短名>[/<页面>] */
export function cleanHref(u) {
  const s = String(u || "").trim();
  if (s.length > LIMIT.url) return "";
  if (/^(https?:\/\/|mailto:)[^\s<>"]+$/i.test(s)) return s;
  if (/^\/(garden|events|archive|kiln|agora|polis|passport|friends)(\/[0-9a-z]+)*$/.test(s)) return s;
  if (/^\/@[a-z0-9-]{1,32}(\/[0-9a-z]{1,16})?$/.test(s)) return s;
  return "";
}

const run = (text, from = {}) => {
  const r = { text };
  for (const k of STYLES) if (from[k]) r[k] = true;
  const href = cleanHref(from.href);
  if (href) r.href = href;
  return r;
};

/* 并起样式相同的相邻段，去掉空段 */
export function normRuns(runs) {
  const out = [];
  for (const r of runs || []) {
    if (!r || typeof r.text !== "string" || !r.text) continue;
    const last = out[out.length - 1];
    if (last && same(last, r)) last.text += r.text;
    else out.push(run(r.text, r));
  }
  return out;
}

const textRuns = (text) => (text ? [{ text }] : []);

/* 在第 at 个字处切成两半 */
export function splitRuns(runs, at) {
  const a = [], b = [];
  let n = 0;
  for (const r of runs || []) {
    const end = n + r.text.length;
    if (end <= at) a.push(r);
    else if (n >= at) b.push(r);
    else { a.push(run(r.text.slice(0, at - n), r)); b.push(run(r.text.slice(at - n), r)); }
    n = end;
  }
  return [normRuns(a), normRuns(b)];
}
export const concatRuns = (a, b) => normRuns([...(a || []), ...(b || [])]);
/* 去掉开头 n 个字（markdown 快捷方式、斜杠菜单用） */
export const dropHead = (runs, n) => splitRuns(runs, n)[1];
/* 拿掉 [s, e) 这一段 */
export const cutRuns = (runs, s, e) => { const [a, rest] = splitRuns(runs, s); return concatRuns(a, splitRuns(rest, e - s)[1]); };
/* 在第 at 个字处插一段字，样式跟着前一个字（换行不带样式） */
export function insertText(runs, at, text) {
  const [a, b] = splitRuns(runs, at), prev = a[a.length - 1];
  return normRuns([...a, text === "\n" || !prev ? { text } : { ...prev, text }, ...b]);
}
/* 给 [s, e) 这一段加上、去掉一种样式；value 不写就是切换（整段都有就去掉）。href 给地址是加链接，给空串是去掉 */
export function styleRange(runs, s, e, key, value) {
  const [a, rest] = splitRuns(runs, s), [mid, b] = splitRuns(rest, e - s);
  const on = value !== undefined ? value : !mid.every((r) => r[key]);
  const styled = mid.map((r) => {
    const x = { ...r };
    if (on) x[key] = key === "href" ? on : true; else delete x[key];
    return x;
  });
  return normRuns([...a, ...styled, ...b]);
}
/* [s, e) 这一段是不是整段都带着这种样式（工具条上的按钮亮不亮） */
export const hasStyle = (runs, s, e, key) => { const mid = splitRuns(splitRuns(runs, s)[1], e - s)[0]; return mid.length > 0 && mid.every((r) => r[key]); };

export const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/* 编辑时放进可编辑元素的 HTML。换行写成 <br>；末尾是换行时多垫一个 <br>，光标才落得到那一空行上 */
export function runsToHtml(runs) {
  const html = (runs || []).map((r) => {
    let h = escHtml(r.text).replace(/\n/g, "<br>");
    if (r.strike) h = `<s>${h}</s>`;
    if (r.italic) h = `<i>${h}</i>`;
    if (r.bold) h = `<b>${h}</b>`;
    if (r.code) h = `<code>${h}</code>`;
    if (r.href) h = `<a href="${escHtml(r.href)}">${h}</a>`;
    return h;
  }).join("");
  return plain(runs).endsWith("\n") ? html + "<br>" : html;
}

/* ---------- 区块 ---------- */
export const block = (type, extra = {}) => ({ id: newId(6), type, ...extra });
export const para = (text = "") => block("paragraph", { content: textRuns(text) });
export const indentOf = (b) => (Number.isInteger(b?.indent) && b.indent > 0 ? Math.min(b.indent, LIMIT.indent) : 0);
const withIndent = (b, n) => { const x = { ...b }; if (n > 0) x.indent = Math.min(n, LIMIT.indent); else delete x.indent; return x; };

/* 一行开头的 markdown 记号换成区块：# 标题、- 列表、1. 编号、[] 待办、> 引用、``` 代码；打字时和粘贴时都认 */
const SHORTCUTS = [
  [/^(#{1,3}) /, (m) => ({ type: "heading", props: { level: m[1].length } })],
  [/^\[[ x]?\] /i, (m) => ({ type: "checkListItem", props: { checked: /x/i.test(m[0]) } })],
  [/^[-*+•] /, () => ({ type: "bulletListItem" })],
  [/^\d{1,3}[.)] /, () => ({ type: "numberedListItem" })],
  [/^[>》] /, () => ({ type: "quote" })],
  [/^(```|···) ?/, () => ({ type: "codeBlock" })],
];
export function shortcut(text) {
  for (const [re, f] of SHORTCUTS) { const m = re.exec(text); if (m) return { ...f(m), cut: m[0].length }; }
  return null;
}
export const isRule = (text) => /^(-{3,}|\*{3,}|—{2,})$/.test(text.trim());
export function lineBlock(line) {
  if (isRule(line)) return block("divider");
  const s = shortcut(line);
  return s ? block(s.type, { ...(s.props ? { props: s.props } : {}), content: textRuns(line.slice(s.cut)) }) : para(line);
}

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
/* 收下一块之前先洗一遍：类型、字段、长度都只留认得的。发布出来的和别人的都走这里 */
export function cleanBlock(b) {
  if (!b || typeof b !== "object" || !KINDS.includes(b.type)) return null;
  const id = isName(b.id) ? b.id : newId(6), n = indentOf(b);
  const out = (x) => withIndent({ id, type: b.type, ...x }, n);
  if (isText(b)) {
    let content = normRuns((Array.isArray(b.content) ? b.content : []).slice(0, LIMIT.runs)
      .filter((r) => r && typeof r.text === "string").map((r) => ({ ...r, text: r.text.slice(0, LIMIT.text) })));
    if (b.type === "codeBlock") content = normRuns(content.map((r) => ({ text: r.text })));
    if (b.type === "heading") return out({ props: { level: [1, 2, 3].includes(b.props?.level) ? b.props.level : 2 }, content });
    if (b.type === "checkListItem") return out({ props: { checked: b.props?.checked === true }, content });
    return out({ content });
  }
  if (b.type === "divider" || PROOF.includes(b.type)) return out({});
  if (b.type === "pageLink") return isName(b.props?.pageId) ? out({ props: { pageId: b.props.pageId } }) : null;
  /* 视频：认得的网址，或者自己传的文件（media 是它内容的 SHA-256，和图片一样按它从服务器取） */
  if (b.type === "video") {
    if (isMedia(b.props?.media)) return out({ props: { media: b.props.media, w: dim(b.props.w), h: dim(b.props.h) } });
    const url = cleanHref(b.props?.url);
    return /^https?:/i.test(url) ? out({ props: { url } }) : null;
  }
  /* 链接卡片：网址、标题；替你去那边取来的摘要、网站名、预览图（图和正文里的图一样，草稿里是本机的 src，发布出来是 media） */
  if (b.type === "bookmark") {
    const url = cleanHref(b.props?.url);
    if (!url) return null;
    const desc = str(b.props?.desc, LIMIT.desc), site = str(b.props?.site, LIMIT.site), { orig, ...pic } = cleanImage(b.props) || {};
    return out({ props: { url, title: str(b.props?.title, LIMIT.title), ...(desc ? { desc } : {}), ...(site ? { site } : {}), ...pic } });
  }
  if (b.type === "table") {
    const rows = (Array.isArray(b.props?.rows) ? b.props.rows : []).slice(0, LIMIT.rows).map((r) => (Array.isArray(r) ? r : []).slice(0, LIMIT.cols).map((c) => str(c, LIMIT.cell)));
    const cols = Math.max(1, ...rows.map((r) => r.length));
    if (!rows.length) return null;
    return out({ props: { rows: rows.map((r) => [...r, ...Array(cols - r.length).fill("")]), head: b.props?.head === true } });
  }
  /* 图片：草稿里是本机的 src（还没发），发布出来的是 media（图片内容的 SHA-256，按它从服务器取）。
   orig 是原图的指纹（照上游 person-os 留原图）：页面上画压过的那张，点开是原图 */
  const img = cleanImage(b.props);
  return img ? out({ props: { ...img, caption: str(b.props?.caption, LIMIT.caption) } }) : null;
}
const dim = (n) => (Number.isInteger(n) && n > 0 && n < 100000 ? n : 0);
/* 链接卡片去掉图，只留网址和字 */
export const bare = ({ src, media, w, h, ...rest }) => rest;
export const isImageSrc = (src) => /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(src || "");
function cleanImage(p) {
  if (!p) return null;
  const orig = isMedia(p.orig) ? { orig: p.orig } : {};
  if (isMedia(p.media)) return { media: p.media, w: dim(p.w), h: dim(p.h), ...orig };
  if (isImageSrc(p.src)) return { src: p.src, w: dim(p.w), h: dim(p.h), ...orig };
  return null;
}
/* 一版网站要托管的文件的指纹：图片（压过的那张和原图）、链接卡片的预览图、自己传的视频、首页封面。发布时写进 files，访客按指纹取 */
export function filesOf(site) {
  const out = new Set();
  for (const p of Object.values(site.pages || {})) for (const b of p.blocks || []) {
    if (b.type === "image") { if (b.props?.media) out.add(b.props.media); if (b.props?.orig) out.add(b.props.orig); }
    if ((b.type === "video" || b.type === "bookmark") && b.props?.media) out.add(b.props.media);
  }
  if (site.style?.cover?.media) out.add(site.style.cover.media);
  return [...out];
}
/* 页面上画出来的图：正文里的图片（压过的那张）、链接卡片的预览图、首页封面。原图、视频不算 */
export function shownOf(site) {
  const out = new Set();
  for (const p of Object.values(site.pages || {})) for (const b of p.blocks || []) if ((b.type === "image" || b.type === "bookmark") && b.props?.media) out.add(b.props.media);
  if (site.style?.cover?.media) out.add(site.style.cover.media);
  return [...out];
}
/* 草稿里还没签的图（本机的 src）：正文里的图片、链接卡片的预览图 */
export const unsigned = (b) => (b.type === "image" || b.type === "bookmark") && !!b.props?.src;

/* ---------- 网站的样子：主题（颜色和版式，见 lib/garden-themes.js）、三种颜色、标题字体、首页封面。
   几样挑好的，不开放任意 CSS。accent 是上一版的强调色（六种挑一种），还认 ---------- */
const ACCENTS = { ink: "", clay: "#B5532E", sea: "#2E6FA6", olive: "#5E7432", plum: "#7A4B8C", ochre: "#A8741F" };
export function cleanStyle(s) {
  if (!s || typeof s !== "object") return {};
  /* 下架的主题（#218）换成 polis；不认识的、没写的是纸 */
  const out = {}, theme = Object.hasOwn(THEME, s.theme) ? s.theme : RETIRED.has(s.theme) ? "polis" : "paper";
  if (theme !== "paper") out.theme = theme;
  if (Object.hasOwn(ACCENTS, s.accent) && s.accent !== "ink") out.accent = s.accent;
  const colors = cleanColors(s.colors, theme);
  if (colors) out.colors = colors;
  if (Object.hasOwn(FONTS, s.font) && s.font !== THEME[theme].font) out.font = s.font;
  const cover = cleanImage(s.cover);
  if (cover) out.cover = cover;
  return out;
}

/* ---------- 嵌套：每一块下面缩进更深、紧跟着的那几块 ---------- */
/* [{ b, kids: [...] }]，访客页和阅读副本按它画成嵌套的列表、折叠块 */
export function nest(blocks) {
  const root = { kids: [] }, stack = [{ n: -1, node: root }];
  for (const b of blocks) {
    const n = indentOf(b), node = { b, kids: [] };
    while (stack.length > 1 && stack[stack.length - 1].n >= n) stack.pop();
    stack[stack.length - 1].node.kids.push(node);
    stack.push({ n, node });
  }
  return root.kids;
}
/* 折起来的块下面有哪几块（编辑时收起、展开用） */
export function childrenOf(blocks, id) {
  const i = blocks.findIndex((b) => b.id === id);
  if (i < 0) return [];
  const n = indentOf(blocks[i]), out = [];
  for (let j = i + 1; j < blocks.length && indentOf(blocks[j]) > n; j++) out.push(blocks[j].id);
  return out;
}

/* ---------- 页面树 ---------- */
export function childIds(page) {
  return (page?.blocks || []).filter((b) => b.type === "pageLink").map((b) => b.props.pageId);
}
/* 从根出发，正文里连得到的页面，按目录的次序（先序）；连到两次的只算第一次 */
export function order(site) {
  const seen = new Set(), out = [];
  const visit = (id) => {
    if (seen.has(id) || !pageOf(site, id)) return;
    seen.add(id); out.push(id);
    for (const c of childIds(site.pages[id])) visit(c);
  };
  visit(site.root);
  return out;
}
/* 每一页挂在哪一页下面（第一次连到它的那页） */
export function parents(site) {
  const map = new Map();
  for (const id of order(site)) for (const c of childIds(site.pages[id])) if (!map.has(c) && c !== site.root) map.set(c, id);
  return map;
}
export function pathTo(site, id) {
  const up = parents(site), path = [];
  for (let at = id, guard = 0; at && guard < LIMIT.pages; at = up.get(at), guard++) path.unshift(at);
  return path[0] === site.root ? path : [site.root];
}
/* 目录里一页下面挂什么（照 Notion 的目录块）：正文里的标题 1、2、3 和子页面，按正文次序。一个标题挂在它前面最近的、级别更高的标题下面
   （标题 3 挂在标题 2 下面，没有标题 2 就挂在标题 1 下面），子页面挂在它前面最近的那个标题下面。返回 [{ page } | { head: 块, level, kids }]，空标题不算 */
export function outline(site, id, up = parents(site)) {
  const top = [], open = [];   // open：现在开着的几级标题，从高到低
  const under = () => (open.length ? open[open.length - 1].kids : top);
  for (const b of pageOf(site, id)?.blocks || []) {
    const level = b.type === "heading" ? b.props?.level || 2 : 0;
    if (level) {
      if (!plain(b.content).trim()) continue;
      while (open.length && open[open.length - 1].level >= level) open.pop();
      const node = { head: b, level, kids: [] };
      under().push(node);
      open.push(node);
    } else if (b.type === "pageLink" && pageOf(site, b.props.pageId) && up.get(b.props.pageId) === id) {
      under().push({ page: b.props.pageId });
    }
  }
  return top;
}
export function descendants(site, id) {
  const out = new Set();
  const visit = (p) => { for (const c of childIds(pageOf(site, p))) if (pageOf(site, c) && !out.has(c) && c !== site.root) { out.add(c); visit(c); } };
  visit(id);
  return out;
}

/* ---------- 草稿：只在这台设备上，改一下换一个新对象 ---------- */
/* draft = { v: 1, root, pages: { id: { title, blocks } }, style, rev, pubRev, based }
   rev 是改了几回；pubRev 是发布时的 rev（从没发布过是 null）；based 是它出自、或者最近发出去的那一版（site/tree） */
/* 首页没有标题：网站的名字就是名片上的名字（读的时候拿 site.name、草稿的 profile.name 补上）。
   页面上的头像、名字是首页最前面的两块普通的块（图片、大标题），改得了、删得掉；avatar 是开园地时画好的那一块图片（apps/garden 的 avatarBlock）。
   ids 给了就沿用这两页的编号（没动过的模板重画时，开着的那一页不跳） */
export function template(profile = {}, avatar = null, ids = {}) {
  const root = ids.root || newId(), about = ids.about || newId();
  const name = typeof profile.name === "string" ? profile.name.trim() : "";
  const head = [...(avatar ? [avatar] : []), ...(name ? [block("heading", { props: { level: 1 }, content: [{ text: name }] })] : [])];
  return {
    v: 1, root, rev: 0, pubRev: null, based: null, style: { theme: "polis" },
    pages: {
      [root]: { title: "", blocks: [...head, para(typeof profile.bio === "string" ? profile.bio : ""), block("heading", { props: { level: 2 }, content: [{ text: t("最近在做", { $ctx: "名片：这个人最近在做的事" }) }] }), para(), block("pageLink", { props: { pageId: about } }), para()] },
      [about]: { title: t("关于", { $note: "新网站里第二页的标题" }), blocks: [para()] },
    },
  };
}

/* 重画没动过的模板（apps/garden 的 redraw）时沿用原来那几块的编号：界面按编号认块，换了编号正在编辑的那一块会重挂、光标丢。
   模板开头那几块跟着身份变（头像有没有、名字有没有），末尾那几块不变：从两头往中间按种类对齐，对上的沿用编号，中间对不上的才是新的 */
export function keepIds(blocks, old = []) {
  const out = blocks.map((b) => ({ ...b }));
  let head = 0;
  while (head < out.length && head < old.length && out[head].type === old[head].type) { out[head].id = old[head].id; head++; }
  for (let j = 1; out.length - j >= head && old.length - j >= head; j++) {
    const a = out[out.length - j], b = old[old.length - j];
    if (a.type !== b.type) break;
    a.id = b.id;
  }
  return out;
}

/* 删掉连不到的页面：一页的链接从父页里删了，它和它下面的就不再是网站的一部分 */
export function prune(d) {
  const keep = new Set(order(d));
  if (keep.size === Object.keys(d.pages).length) return d;
  return { ...d, pages: Object.fromEntries(Object.entries(d.pages).filter(([id]) => keep.has(id))) };
}

export const withPage = (d, id, fn) => {
  const p = pageOf(d, id);
  if (!p) return d;
  const next = fn(p);
  return next === p ? d : { ...d, pages: { ...d.pages, [id]: next } };
};
export const withBlocks = (d, id, fn) => withPage(d, id, (p) => { const blocks = fn(p.blocks); return blocks === p.blocks ? p : { ...p, blocks }; });

/* 在 pageId 的正文里 after 那一块后面（after 为空就是最后）放一个新的子页面，返回 [草稿, 新页面的 id, 链接块的 id] */
export function addPage(d, pageId, after = null, title = "") {
  const id = newId(), link = block("pageLink", { props: { pageId: id } });
  let next = { ...d, pages: { ...d.pages, [id]: { title, blocks: [para()] } } };
  next = withBlocks(next, pageId, (bs) => insertAfter(bs, after, [link]));
  return [next, id, link.id];
}
/* 「转换为 → 页面」（照 Notion）：这一块的字成了新页面的标题，它下面缩进的几块搬进新页面当正文，原地留一块子页面链接。
   返回 [草稿, 新页面的 id]；不是字块、页面满了就原样、id 为空 */
export function blockToPage(d, pageId, id) {
  const p = pageOf(d, pageId), i = p ? p.blocks.findIndex((b) => b.id === id) : -1;
  if (i < 0 || !isText(p.blocks[i]) || Object.keys(d.pages).length >= LIMIT.pages) return [d, null];
  const b = p.blocks[i], n = childrenOf(p.blocks, id).length, base = indentOf(b) + 1, nid = newId();
  const body = p.blocks.slice(i + 1, i + 1 + n).map((x) => withIndent(x, indentOf(x) - base));
  /* 标题装不下全文、带换行或行内样式时，原块完整留在新页面正文里。 */
  const title = plain(b.content).replace(/\s+/g, " ").trim().slice(0, LIMIT.title);
  if (plain(b.content) !== title || b.content.some((r) => Object.keys(r).some((k) => k !== "text"))) body.unshift(withIndent(b, 0));
  if (body.length > LIMIT.blocks) return [d, null];
  const link = withIndent(block("pageLink", { props: { pageId: nid } }), indentOf(b));
  const blocks = [...p.blocks.slice(0, i), link, ...p.blocks.slice(i + 1 + n)];
  const page = { title, blocks: body.length ? body : [para()] };
  return [{ ...d, pages: { ...d.pages, [pageId]: { ...p, blocks }, [nid]: page } }, nid];
}
/* 「移动到…」：一块连同它下面缩进的几块，从 from 页挪到 to 页的末尾。子页面链接就是挪那一页（movePage）；
   挪的几块里有子页面、而 to 就在那页下面（会绕成圈）就不动 */
export function moveBlock(d, from, id, to) {
  const p = pageOf(d, from), i = p ? p.blocks.findIndex((b) => b.id === id) : -1;
  if (i < 0 || from === to || !pageOf(d, to)) return d;
  const b = p.blocks[i];
  if (b.type === "pageLink") return movePage(d, b.props.pageId, to);
  const moved = p.blocks.slice(i, i + 1 + childrenOf(p.blocks, id).length), base = indentOf(b);
  if (moved.some((x) => x.type === "pageLink" && (x.props.pageId === to || descendants(d, x.props.pageId).has(to)))) return d;
  const next = withBlocks(d, from, (bs) => bs.filter((x) => !moved.includes(x)));
  return withBlocks(next, to, (bs) => [...bs, ...moved.map((x) => withIndent(x, indentOf(x) - base))]);
}
export function insertAfter(blocks, after, add) {
  const i = after ? blocks.findIndex((b) => b.id === after) : -1;
  const at = i < 0 ? blocks.length : i + 1;
  return [...blocks.slice(0, at), ...add, ...blocks.slice(at)];
}
/* 把一页挪到另一页下面：从原来那页的正文里拿走它的链接，接到新的父页正文末尾 */
export const movePage = (d, id, to) => movePageAt(d, id, to, "in");
/* 在目录里拖一页：where 是 in（放进 target 下面，接在末尾）、before / after（和 target 并排，放在它的链接前后） */
export function movePageAt(d, id, target, where = "in") {
  if (id === d.root || target === id || !pageOf(d, id) || !pageOf(d, target) || descendants(d, id).has(target)) return d;
  const up = parents(d), from = up.get(id), to = where === "in" ? target : up.get(target);
  if (!to || (where !== "in" && target === d.root)) return d;
  let link = null;
  let next = from ? withBlocks(d, from, (bs) => bs.filter((b) => { const hit = b.type === "pageLink" && b.props.pageId === id; if (hit && !link) link = b; return !hit; })) : d;
  link = link || block("pageLink", { props: { pageId: id } });
  next = withBlocks(next, to, (bs) => {
    if (where === "in") return [...bs, withIndent(link, 0)];
    const i = bs.findIndex((b) => b.type === "pageLink" && b.props.pageId === target);
    if (i < 0) return [...bs, link];
    const at = where === "before" ? i : i + 1;
    return [...bs.slice(0, at), withIndent(link, indentOf(bs[i])), ...bs.slice(at)];
  });
  return next;
}

/* ---------- 在一页的正文里改：纯函数，给编辑器用。要挪光标的返回 { blocks, focus }，focus 是改完光标该在哪（{ id, at }） ---------- */
/* 斜杠菜单、块的菜单里的「正文、大标题……」 */
export const kindOf = (b) => (b.type === "heading" ? "h" + (b.props?.level || 2) : b.type);
const typeOf = (k) => (/^h[123]$/.test(k) ? { type: "heading", props: { level: +k[1] } } : k === "checkListItem" ? { type: k, props: { checked: false } } : { type: k });
const LIST = ["bulletListItem", "numberedListItem", "checkListItem"];

/* 变成另一种字的块，内容不变（或者换成 content）；缩进留着 */
export function turn(blocks, id, k, content) {
  const ty = typeOf(k);
  return blocks.map((b) => {
    if (b.id !== id) return b;
    let c = content ?? (isText(b) ? b.content : []);
    if (ty.type === "codeBlock") c = normRuns(c.map((r) => ({ text: r.text })));
    return withIndent({ id: b.id, type: ty.type, ...(ty.props ? { props: ty.props } : {}), content: c }, indentOf(b));
  });
}

/* 缩进、取消缩进：最多比上一块深一层 */
export function indentBy(blocks, id, delta) {
  const i = blocks.findIndex((b) => b.id === id);
  if (i < 0) return blocks;
  const max = i === 0 ? 0 : Math.min(LIMIT.indent, indentOf(blocks[i - 1]) + 1);
  const n = Math.max(0, Math.min(max, indentOf(blocks[i]) + delta));
  return n === indentOf(blocks[i]) ? blocks : blocks.map((b) => (b.id === id ? withIndent(b, n) : b));
}

/* 回车：在 [s, e) 处切开（选着的一段先删掉）。
   空的列表项、待办回车：缩进着就先退一层，不缩进了再变回正文；在开头回车是在上面垫一块空的，光标不动；
   折叠块回车，新的一块在它里面（缩进深一层） */
export function split(blocks, id, runs, s, e = s) {
  const i = blocks.findIndex((b) => b.id === id), b = blocks[i];
  if (!b) return { blocks, focus: null };
  const text = cutRuns(runs, s, e), len = lengthOf(text), list = LIST.includes(b.type), n = indentOf(b);
  if (list && !len) {
    const x = n ? withIndent({ ...b, content: [] }, n - 1) : withIndent({ id, type: "paragraph", content: [] }, 0);
    return { blocks: blocks.map((y) => (y.id === id ? x : y)), focus: { id, at: 0 } };
  }
  const next = () => {
    if (b.type === "toggle") return withIndent(block("paragraph"), n + 1);
    if (b.type === "checkListItem") return withIndent(block("checkListItem", { props: { checked: false } }), n);
    return withIndent(block(list ? b.type : "paragraph"), n);
  };
  if (s === 0 && len) {
    const blank = { ...withIndent(block(list ? b.type : "paragraph", b.type === "checkListItem" ? { props: { checked: false } } : {}), n), content: [] };
    return { blocks: [...blocks.slice(0, i), blank, { ...b, content: text }, ...blocks.slice(i + 1)], focus: { id, at: 0 } };
  }
  const [x, y] = splitRuns(text, s), nb = { ...next(), content: y };
  return { blocks: [...blocks.slice(0, i), { ...b, content: x }, nb, ...blocks.slice(i + 1)], focus: { id: nb.id, at: 0 } };
}

/* 在开头按退格：标题、列表、引用先变回正文；缩进着的正文先退一层；正文并到上一块；
   上一块不是字（图片、子页面）就选中它，这一块是空的顺手删掉 */
export function back(blocks, id, runs) {
  const i = blocks.findIndex((b) => b.id === id), b = blocks[i], prev = blocks[i - 1];
  if (!b) return { blocks, focus: null };
  if (b.type !== "paragraph") return { blocks: blocks.map((x) => (x.id === id ? withIndent({ id, type: "paragraph", content: runs }, indentOf(b)) : x)), focus: { id, at: 0 } };
  if (indentOf(b)) return { blocks: indentBy(blocks, id, -1), focus: { id, at: 0 } };
  /* 第一块的上面是页面标题：空的就删掉这一块，有字就只把光标挪到标题末尾 */
  if (!prev) return { blocks: lengthOf(runs) ? blocks : blocks.filter((x) => x.id !== id), focus: { title: true } };
  if (isText(prev)) {
    const at = lengthOf(prev.content);
    return { blocks: blocks.filter((x) => x.id !== id).map((x) => (x.id === prev.id ? { ...x, content: concatRuns(x.content, runs) } : x)), focus: { id: prev.id, at } };
  }
  return { blocks: lengthOf(runs) ? blocks : blocks.filter((x) => x.id !== id), focus: { id: prev.id, at: 0 } };
}

/* 在末尾按删除：下一块是字就并上来 */
export function forward(blocks, id, runs) {
  const i = blocks.findIndex((b) => b.id === id), next = blocks[i + 1];
  if (i < 0 || !next || !isText(next)) return { blocks, focus: null };
  return { blocks: blocks.filter((x) => x.id !== next.id).map((x) => (x.id === id ? { ...x, content: concatRuns(runs, next.content) } : x)), focus: { id, at: lengthOf(runs) } };
}

export function moveBy(blocks, id, delta) {
  const i = blocks.findIndex((x) => x.id === id), j = i + delta;
  if (i < 0 || j < 0 || j >= blocks.length) return blocks;
  const list = blocks.slice();
  [list[i], list[j]] = [list[j], list[i]];
  return list;
}
export function moveTo(blocks, id, target, before) {
  const b = blocks.find((x) => x.id === id);
  if (!b || id === target) return blocks;
  const rest = blocks.filter((x) => x.id !== id), i = rest.findIndex((x) => x.id === target);
  if (i < 0) return blocks;
  const k = before ? i : i + 1;
  return [...rest.slice(0, k), b, ...rest.slice(k)];
}
/* 挪一段相连的块（选中了几块一起挪） */
export function moveRange(blocks, ids, delta) {
  const set = new Set(ids), idx = blocks.map((b, i) => (set.has(b.id) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return blocks;
  const lo = idx[0], hi = idx[idx.length - 1];
  if ((delta < 0 && lo === 0) || (delta > 0 && hi === blocks.length - 1)) return blocks;
  const group = blocks.slice(lo, hi + 1), rest = [...blocks.slice(0, lo), ...blocks.slice(hi + 1)];
  const at = delta < 0 ? lo - 1 : lo + 1;
  return [...rest.slice(0, at), ...group, ...rest.slice(at)];
}

/* 在 id 这一块的位置放几块别的（图片、视频、分隔线）：replace 就换掉它，不然放在它后面；放完后面不是字就垫一块正文，光标到那里。
   放进来的跟着那一块的缩进 */
export function place(blocks, id, add, replace = false) {
  const i = blocks.findIndex((x) => x.id === id), n = i >= 0 ? indentOf(blocks[i]) : 0;
  add = add.map((b) => withIndent(b, n));
  let list = replace && i >= 0 ? [...blocks.slice(0, i), ...add, ...blocks.slice(i + 1)] : insertAfter(blocks, id, add);
  const last = add[add.length - 1], j = list.findIndex((x) => x.id === last.id);
  if (!isText(list[j + 1])) list = insertAfter(list, last.id, [withIndent(para(), n)]);
  return { blocks: list, focus: { id: list[j + 1].id, at: 0 } };
}

/* 粘贴几行：第一行接在光标处，其余每行一块（行首的 markdown 记号照认），光标后面原来的字接在最后一块后面 */
export function paste(list0, id, runs, s, e, lines) {
  const base = cutRuns(runs, s, e), here = list0.find((x) => x.id === id), n = indentOf(here);
  /* 一项是一行字（照 markdown 记号换成区块），或者已经是一块（从网页贴来的） */
  const runsOf = (l) => (typeof l === "string" ? textRuns(l) : l.content || []);
  /* 第一块不是字（图片、卡片、分隔线……）：并不进这一行，整块放到下面 */
  if (lines.length && typeof lines[0] !== "string" && !isText(lines[0])) lines = ["", ...lines];
  /* 贴在空的正文行里：这一行变成贴来的第一块那一种（标题、列表……），不然第一块只剩字 */
  let blocks = list0;
  const first = lines.length && here?.type === "paragraph" && !lengthOf(base) ? (typeof lines[0] === "string" ? lineBlock(lines[0]) : lines[0]) : null;
  if (first && first.type !== "paragraph" && isText(first)) {
    blocks = list0.map((x) => (x.id === id ? withIndent({ ...first, id, content: [] }, n) : x));
    lines = [{ content: first.content }, ...lines.slice(1)];
  }
  const [head, tail] = splitRuns(base, s);
  if (lines.length <= 1) {
    const one = runsOf(lines[0] || "");
    return { blocks: blocks.map((x) => (x.id === id ? { ...x, content: concatRuns(concatRuns(head, one), tail) } : x)), focus: { id, at: s + lengthOf(one) } };
  }
  const more = lines.slice(1).map((l) => (typeof l === "string" ? withIndent(lineBlock(l), n) : withIndent(l, n + indentOf(l)))), last = more[more.length - 1];
  const text = isText(last), at = text ? lengthOf(last.content) : 0;
  if (text) last.content = concatRuns(last.content, tail); else more.push(withIndent(block("paragraph", { content: tail }), n));
  const list = insertAfter(blocks.map((x) => (x.id === id ? { ...x, content: concatRuns(head, runsOf(lines[0])) } : x)), id, more);
  return { blocks: list, focus: { id: more[more.length - 1].id, at } };
}

/* 几块变成一段字（复制、剪切选中的几块）：每块一行，列表、标题带上 markdown 记号，缩进用两个空格 */
export function blocksText(blocks, pageTitle = (id) => id) {
  let num = 0;
  /* 正文段落前面空一行（粘贴回来时 reflow 才不会把两段接成一段）；标题、列表、引用这些行首有记号，一行就够 */
  /* 空的正文行不写（发出去、贴回来都只是多一个空行） */
  return blocks.filter((b) => b.type !== "paragraph" || lengthOf(b.content)).map((b, i) => (i && (b.type === "paragraph" || !isText(b)) && b.type !== "divider" ? "\n" : "") + line(b)).join("\n");
  function line(b) {
    num = b.type === "numberedListItem" ? num + 1 : 0;
    const pad = "  ".repeat(indentOf(b)), x = isText(b) ? plain(b.content) : "";
    switch (b.type) {
      case "heading": return pad + "#".repeat(b.props.level) + " " + x;
      case "bulletListItem": return pad + "- " + x;
      case "numberedListItem": return pad + num + ". " + x;
      case "checkListItem": return pad + (b.props.checked ? "[x] " : "[ ] ") + x;
      case "quote": return pad + "> " + x;
      case "codeBlock": return "```\n" + x + "\n```";
      case "divider": return "---";
      case "pageLink": return pad + pageTitle(b.props.pageId);
      case "video": case "bookmark": return pad + (b.props.url || "");
      case "table": return b.props.rows.map((r) => "| " + r.join(" | ") + " |").join("\n");
      case "image": return pad + (b.props.caption || "");
      default: return isText(b) ? pad + x : "";
    }
  }
}

/* ---------- 粘贴 ---------- */
/* 从园地编辑器复制来的几块（lib/garden-html.js 的 clipHtml）：外面那层的原样数据，洗一遍、换上新的 id；不是就回空 */
export function clipBlocks(root) {
  let raw;
  try { raw = JSON.parse(root.querySelector?.("[data-sibian-blocks]")?.getAttribute("data-sibian-blocks") || "null"); } catch { return []; }
  return Array.isArray(raw) ? raw.slice(0, LIMIT.blocks).map(cleanBlock).filter(Boolean).map((b) => ({ ...b, id: newId(6) })) : [];
}
const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
/* 贴进来的纯文字按段落排（照 markdown）：空行分段；段里的单个换行是原文折的行（PDF、邮件），接回去——中文挨着中文直接接、
   行末是连字符直接接、别的补一个空格；行首有记号的（标题、列表、引用、分隔线）自成一块，标题和分隔线后面不接。
   只有一行的原样；有 ``` 的（代码）照旧一行一块 */
export function reflow(text) {
  const lines = text.split("\n");
  if (lines.length === 1) return lines;
  if (lines.some((l) => l.trimStart().startsWith("```"))) return lines.filter((l, i, all) => l.trim() || i === 0 || i === all.length - 1);
  const out = [];
  let open = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) { open = false; continue; }
    const mark = isRule(l) ? "rule" : shortcut(l)?.type;
    if (open && !mark) {
      const prev = out[out.length - 1];
      out[out.length - 1] = prev + (prev.endsWith("-") || (CJK.test(prev.at(-1)) && CJK.test(l[0])) ? "" : " ") + l;
      continue;
    }
    out.push(l);
    open = mark !== "rule" && mark !== "heading";
  }
  return out.length ? out : [""];
}

/* 贴进来的网页（text/html，传 body 进来）：段落、标题、列表、引用、代码块各成一块，粗体、斜体、删除线、行内代码、链接带过来，
   别的标签只要字。p、div 在列表项、引用里面就跟着那一种。Google 文档整段包在 font-weight:normal 的 <b> 里，不算粗体 */
const HTML_KIND = { P: "paragraph", DIV: "paragraph", H1: "h1", H2: "h2", H3: "h3", H4: "h3", H5: "h3", H6: "h3", BLOCKQUOTE: "quote", PRE: "codeBlock", TR: "paragraph" };
export function htmlBlocks(root) {
  const out = [];
  let runs = [];
  const flush = (k) => {
    const c = normRuns(runs);
    runs = [];
    if (k !== "codeBlock" && c.length) { c[0].text = c[0].text.trimStart(); c[c.length - 1].text = c[c.length - 1].text.trimEnd(); }
    const content = normRuns(c);
    if (plain(content).trim()) out.push(block(typeOf(k).type, { ...(typeOf(k).props ? { props: typeOf(k).props } : {}), content }));
  };
  const walk = (n, style, k) => {
    if (n.nodeType === 3) {
      const text = k === "codeBlock" ? n.textContent : n.textContent.replace(/\s+/g, " ");
      if (text) runs.push({ ...style, text });
      return;
    }
    if (n.nodeType !== 1 || ["SCRIPT", "STYLE", "TEMPLATE", "HEAD"].includes(n.tagName)) return;
    const tag = n.tagName, w = n.style?.fontWeight || "";
    if (tag === "BR") { runs.push({ ...style, text: "\n" }); return; }
    const own = tag === "LI" ? (n.parentElement?.tagName === "OL" ? "numberedListItem" : "bulletListItem") : HTML_KIND[tag];
    const kind = own === "paragraph" && k !== "paragraph" ? k : own;
    const s = { ...style };
    if ((tag === "B" || tag === "STRONG") && !/^(normal|[1-5]00)$/.test(w)) s.bold = true;
    if (/^(bold|[6-9]00)$/.test(w)) s.bold = true;
    if (tag === "I" || tag === "EM" || n.style?.fontStyle === "italic") s.italic = true;
    if (tag === "S" || tag === "DEL" || tag === "STRIKE") s.strike = true;
    if (tag === "CODE" && k !== "codeBlock") s.code = true;
    if (tag === "A" && cleanHref(n.getAttribute("href"))) s.href = n.getAttribute("href");
    if (kind) flush(k);
    for (const c of n.childNodes) walk(c, s, kind || k);
    if (kind) flush(kind);
  };
  walk(root, {}, "paragraph");
  flush("paragraph");
  return out;
}

/* 纯文字（照上游 person-os 的「复制本页文字」「导出文字」）：标题一行、空一行、正文；子页面写它的标题，图片只写说明。
   一页的，和整个园地按目录次序连起来的。untitled 是没写标题时的叫法 */
export function pageText(d, id, untitled = "") {
  const p = pageOf(d, id);
  if (!p) return "";
  /* 首页没有标题：草稿用名片上的名字，发布出来的用 site.name */
  return (p.title || (id === d.root ? d.profile?.name || d.name : "") || untitled) + "\n\n" + blocksText(p.blocks, (pid) => pageOf(d, pid)?.title || untitled);
}
export const siteText = (d, untitled = "") => order(d).map((id) => pageText(d, id, untitled)).join("\n\n\n");

/* 发布出去的样子：连得到的页面，按目录的次序；每一块再洗一遍。样式只写挑过的那几样 */
export function snapshot(d) {
  const style = cleanStyle(d.style);
  return {
    root: d.root,
    pages: order(d).map((id) => ({ id, title: String(d.pages[id].title || "").slice(0, LIMIT.title), blocks: d.pages[id].blocks.map(cleanBlock).filter(Boolean).slice(0, LIMIT.blocks) })),
    ...(Object.keys(style).length ? { style } : {}),
  };
}

/* 草稿和发布出来的那一版是不是一样（改了又撤销回去也算一样；图片按 media 比，还没签的图片一定算改过） */
export function sameAs(d, site) {
  if (!site || site.off) return false;
  if (d.style?.cover?.src || Object.values(d.pages).some((p) => p.blocks.some(unsigned))) return false;
  return JSON.stringify(snapshot(d)) === JSON.stringify(snapshot(site));
}

/* ---------- 发布出来的页面树（site/tree 的 site） ---------- */
/* 洗一条发布：形状不对返回 null；{ off: true } 是撤下了。页面最多 LIMIT.pages 页，根要在里面 */
export function cleanSite(body) {
  if (!body || typeof body !== "object") return null;
  if (body.off === true) return { off: true };
  if (typeof body.root !== "string" || !Array.isArray(body.pages)) return null;
  const pages = {};
  for (const p of body.pages.slice(0, LIMIT.pages)) {
    if (!p || !isName(p.id) || Object.hasOwn(pages, p.id)) continue;
    pages[p.id] = {
      title: typeof p.title === "string" ? p.title.slice(0, LIMIT.title) : "",
      /* 发布出来的不带本机的图：正文里的图片整块不要，链接卡片只去掉图 */
      blocks: (Array.isArray(p.blocks) ? p.blocks : []).slice(0, LIMIT.blocks).map(cleanBlock).filter((b) => b && !(b.type === "image" && b.props.src))
        .map((b) => (b.type === "bookmark" && b.props.src ? { ...b, props: bare(b.props) } : b)),
    };
  }
  if (!Object.hasOwn(pages, body.root)) return null;
  const style = cleanStyle(body.style);
  if (style.cover?.src) delete style.cover;
  const cites = Array.isArray(body.cites) ? [...new Set(body.cites.filter(isHex64))].slice(0, LIMIT.cites) : [];
  return { root: body.root, pages, style, cites };
}

/* 发布出来的变回草稿：接着上一次发布往下改 */
export function draftOf(site, siteId) {
  return { v: 1, root: site.root, pages: structuredClone(site.pages), style: structuredClone(site.style || {}), rev: 0, pubRev: 0, based: siteId };
}

/* ---------- 证明：到过的场、住的城、我的频道 ----------
   pol: which records prove a stamp, a city or a channel, and checking a garden fetched from a relay
   (V0.2's proofsFor, verifyGarden, ownerOf, siteOf), are the app's logic (market/garden), which reads
   records itself; the view is handed what the proof blocks draw, in the shape below. */
export const NO_PROOFS = () => ({ stamps: [], cities: [], channels: [], programs: [] });

/* ---------- 视频：只放认得的几家，别的给一个链接 ---------- */
export function videoEmbed(url) {
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^www\.|^m\./, "");
  const yt = host === "youtu.be" ? u.pathname.slice(1) : host === "youtube.com" ? (u.searchParams.get("v") || (/^\/(embed|shorts)\/([\w-]+)/.exec(u.pathname) || [])[2]) : null;
  if (yt && /^[\w-]{6,20}$/.test(yt)) return { kind: "frame", src: "https://www.youtube-nocookie.com/embed/" + yt };
  if (host === "bilibili.com") {
    const bv = (/\/video\/(BV[0-9A-Za-z]{8,12})/.exec(u.pathname) || [])[1];
    if (bv) return { kind: "frame", src: "https://player.bilibili.com/player.html?bvid=" + bv + "&autoplay=0" };
  }
  if (host === "vimeo.com") {
    const v = (/^\/(\d{5,12})/.exec(u.pathname) || [])[1];
    if (v) return { kind: "frame", src: "https://player.vimeo.com/video/" + v };
  }
  if (/\.(mp4|webm|ogg|mov)$/i.test(u.pathname)) return { kind: "file", src: u.href };
  return null;
}
