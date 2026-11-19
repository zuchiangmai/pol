/* 园地发布出去的样子画成 HTML：访客页（src/garden/read.js）、城里的园地（apps/garden 的 Reader 和预览）、阅读副本（一个 HTML 文件）都用这一份，
   长得一样，也只有这一处要管转义。进来的都是洗过的网站（lib/garden.js 的 cleanSite），这里仍然逐字转义：
   字全是文本，链接只有洗过的 http(s)、mailto 和城里的地址，图片的地址由调用的人给（data: 或者服务器上按指纹取的），
   视频只嵌认得的几家、关在 sandbox 里。 */
import { escHtml as esc, nest, pageOf, pathTo, PROOF, videoEmbed } from "./garden.js";
import { domain, fmt, locale } from "../../../v02/lib/i18n.js";
import { brandOf, brandIcon } from "../../../v02/lib/brands.js";

const t = domain("os");
const UNTITLED = () => t("未命名", { $ctx: "标题没写时" });
/* 一页叫什么：首页没有自己的标题，就是网站的名字（发布出来的是 site.name，草稿是名片上的名字） */
const nameOf = (site, id) => site.pages[id]?.title || (id === site.root ? site.name || site.profile?.name : "") || UNTITLED();

export const PAGE_ICON = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M5 2.75h6.5L15.25 6.5v10.75H5z"/><path d="M11.25 2.75V6.75h4"/><path d="M7.5 10h5M7.5 13h5" stroke-linecap="round"/></svg>';

const outside = (href) => !href.startsWith("/");
const linkAttrs = (href) => `href="${esc(href)}"` + (outside(href) ? ' target="_blank" rel="noopener noreferrer nofollow"' : "");

/* 一串 run：换行是 <br>，样式一层层包起来，链接最外面 */
export function runsHtml(runs) {
  return (runs || []).map((r) => {
    let h = esc(r.text).replace(/\n/g, "<br>");
    if (r.strike) h = `<s>${h}</s>`;
    if (r.italic) h = `<em>${h}</em>`;
    if (r.bold) h = `<strong>${h}</strong>`;
    if (r.code) h = `<code>${h}</code>`;
    if (r.href) h = `<a ${linkAttrs(r.href)}>${h}</a>`;
    return h;
  }).join("");
}

function videoHtml(url) {
  const v = videoEmbed(url);
  if (!v) return `<p><a class="dr-vlink" ${linkAttrs(url)}>${esc(url)}</a></p>`;
  if (v.kind === "file") return `<video class="dr-video" src="${esc(v.src)}" controls preload="none" playsinline></video>`;
  return `<div class="dr-video"><iframe src="${esc(v.src)}" title="${esc(t("视频"))}" loading="lazy" allow="fullscreen; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"></iframe></div>`;
}

const hostOf = (url) => { try { const u = new URL(url); return u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname : ""); } catch (e) { return url; } };
const dayOf = (ts, tz = "UTC") => { try { return fmt.dateTime(ts, { dateStyle: "long", timeZone: tz }); } catch (e) { return ""; } };

/* 链接卡片：标题、摘要、网站和地址，预览图在右边（这台服务器上存的那份，不去那边取） */
/* Instagram、X、小红书这些认得的平台（lib/brands.js）：前面画它的图标（内联的，不去那边取），没有标题时写账号，底下一行是平台名和账号 */
export function bookmarkHtml(p, src) {
  const host = hostOf(p.url), size = p.w && p.h ? ` width="${p.w}" height="${p.h}"` : "", br = brandOf(p.url);
  const title = p.title || (br ? br.handle || br.name : host);
  const foot = br ? [br.name, br.handle && br.handle !== title ? br.handle : ""].filter(Boolean).join(" · ") : p.site && p.title !== p.site ? p.site + " · " + host : host;
  return `<a class="dr-bookmark${br ? " dr-brand" : ""}" ${linkAttrs(p.url)}>${br ? brandIcon(br) : ""}<span class="dr-bm-text"><b>${esc(title)}</b>${p.desc ? `<span class="dr-bm-desc">${esc(p.desc)}</span>` : ""}`
    + `<span class="dr-bm-host">${esc(foot)}</span></span>${src ? `<span class="dr-bm-pic"><img src="${esc(src)}"${size} alt="" loading="lazy" decoding="async"></span>` : ""}</a>`;
}

/* 证明块：到过的场、住的城、我的频道。没有可画的就什么都不画（编辑器里预览也用它） */
export function proofHtml(type, proofs, ctx = {}) {
  /* 没给证明（草稿里没有，发布时才从记录里算）就当一条都没有 */
  proofs = { stamps: [], cities: [], channels: [], programs: [], ...proofs };
  ctx = { eventHref: (e) => "/events/" + e, channelHref: (c) => "/archive/c/" + c, ...ctx };
  if (type === "stamps") {
    if (!proofs.stamps.length) return "";
    return `<ul class="dr-proof">${proofs.stamps.map((s) => `<li><a ${linkAttrs(ctx.eventHref(s.id))}>${esc(s.title)}</a><span>${esc(dayOf(s.start, s.tz))}${s.hostName ? " · " + t("主办 {name}", { name: esc(s.hostName) }) : ""}</span></li>`).join("")}</ul>`;
  }
  if (type === "cities") {
    if (!proofs.cities.length) return "";
    return `<ul class="dr-proof">${proofs.cities.map((c) => `<li><b>${esc(c.name)}</b><span>${t("居民", { $ctx: "证明：我住在这座城" })}</span></li>`).join("")}</ul>`;
  }
  if (type === "programs") {
    if (!proofs.programs?.length) return "";
    return `<ul class="dr-proof">${proofs.programs.map((p) => `<li><b>${esc(p.title)}</b><span>${esc([p.city, spanOf(p.from, p.to)].filter(Boolean).join(" · "))}</span></li>`).join("")}</ul>`;
  }
  if (!proofs.channels.length) return "";
  return `<ul class="dr-proof">${proofs.channels.map((c) => `<li><a ${linkAttrs(ctx.channelHref(c.id))}>${esc(c.title)}</a></li>`).join("")}</ul>`;
}
/* 驻留的起止：两天都写，同一年只写一次年份交给 Intl（没写的那头空着） */
const spanOf = (from, to) => (from && to ? fmt.dateRange(from, to) : from ? fmt.date(from) : to ? fmt.date(to) : "");

/* 一块（带着它下面缩进更深的几块） */
function nodeHtml(node, ctx) {
  const { b } = node, kids = node.kids.length ? kidsHtml(node.kids, ctx) : "";
  const wrap = (html) => html + (kids ? `<div class="dr-indent">${kids}</div>` : "");
  switch (b.type) {
    case "paragraph": return wrap(b.content.length ? `<p>${runsHtml(b.content)}</p>` : '<p class="dr-gap"></p>');
    case "heading": { const h = "h" + Math.min(4, b.props.level + 1); return wrap(`<${h}>${runsHtml(b.content)}</${h}>`); }
    case "quote": return wrap(`<blockquote>${runsHtml(b.content)}</blockquote>`);
    case "codeBlock": return wrap(`<pre class="dr-code"><code>${esc((b.content || []).map((r) => r.text).join(""))}</code></pre>`);
    case "toggle": return `<details class="dr-toggle"><summary>${runsHtml(b.content) || "&nbsp;"}</summary>${kids}</details>`;
    case "divider": return wrap("<hr>");
    case "video": {
      /* 缩略里不放播放器、不去视频网站取：一块黑底 */
      if (ctx.lite) return wrap('<div class="dr-video"></div>');
      /* 自己传的视频：按指纹取，点了播放才去取头一段（preload="metadata"），能拖动（服务器认 Range） */
      if (b.props.media) { const src = ctx.img(b.props.media); return src ? wrap(`<video class="dr-video" src="${esc(src)}" controls preload="metadata" playsinline></video>`) : kids; }
      return wrap(videoHtml(b.props.url));
    }
    case "bookmark": return wrap(bookmarkHtml(b.props, b.props.src || (b.props.media ? ctx.img(b.props.media) : "")));
    case "table": {
      const rows = b.props.rows.map((r, i) => `<tr>${r.map((c) => (b.props.head && i === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join("")}</tr>`).join("");
      return wrap(`<div class="dr-table"><table><tbody>${rows}</tbody></table></div>`);
    }
    case "pageLink": {
      const p = pageOf(ctx.site, b.props.pageId);
      return p ? wrap(`<a class="dr-plink" href="${esc(ctx.href(b.props.pageId))}">${PAGE_ICON}<span>${esc(nameOf(ctx.site, b.props.pageId))}</span></a>`) : kids;
    }
    case "image": {
      /* 草稿里还没签的图（编辑器里预览）直接用它的 data: 地址；发布出来的按指纹取 */
      const src = b.props.src || ctx.img(b.props.media);
      if (!src) return kids;
      const size = b.props.w && b.props.h ? ` width="${b.props.w}" height="${b.props.h}"` : "";
      /* 留了原图的：点开是原图（照上游 person-os） */
      const orig = b.props.orig && !ctx.lite ? ctx.img(b.props.orig) : "";
      const pic = `<img src="${esc(src)}"${size} alt="${esc(b.props.caption)}" loading="lazy" decoding="async">`;
      return wrap(`<figure class="dr-img">${orig ? `<a class="dr-orig" href="${esc(orig)}" target="_blank" rel="noopener">${pic}</a>` : pic}${b.props.caption ? `<figcaption>${esc(b.props.caption)}</figcaption>` : ""}</figure>`);
    }
    case "stamps": case "cities": case "channels": case "programs": return wrap(proofHtml(b.type, ctx.site.proofs, ctx));
    default: return kids;
  }
}
/* 一串同级的块：相邻、同一种的列表项收进一个 ul / ol，列表项下面的东西画在 li 里面；
   连着的几张图（下面没挂东西的）收进一组，画廊、拼贴按组排 */
function kidsHtml(nodes, ctx) {
  let out = "";
  for (let i = 0; i < nodes.length; i++) {
    const ty = nodes[i].b.type;
    if (ty === "image" && !nodes[i].kids.length && nodes[i + 1]?.b.type === "image" && !nodes[i + 1].kids.length) {
      let group = "";
      while (i < nodes.length && nodes[i].b.type === "image" && !nodes[i].kids.length) group += nodeHtml(nodes[i++], ctx);
      i--;
      out += `<div class="dr-images">${group}</div>`;
      continue;
    }
    if (ty !== "bulletListItem" && ty !== "numberedListItem" && ty !== "checkListItem") { out += nodeHtml(nodes[i], ctx); continue; }
    const items = [];
    while (i < nodes.length && nodes[i].b.type === ty) items.push(nodes[i++]);
    i--;
    const li = (n) => {
      const inner = runsHtml(n.b.content) + (n.kids.length ? kidsHtml(n.kids, ctx) : "");
      return ty === "checkListItem"
        ? `<li class="${n.b.props.checked ? "done" : ""}"><input type="checkbox" disabled${n.b.props.checked ? " checked" : ""} aria-label="${esc(n.b.props.checked ? t("已完成", { $ctx: "待办的勾选框" }) : t("未完成", { $ctx: "待办的勾选框" }))}"><div>${inner}</div></li>`
        : `<li>${inner}</li>`;
    };
    const tag = ty === "numberedListItem" ? "ol" : "ul";
    out += `<${tag}${ty === "checkListItem" ? ' class="dr-todo"' : ""}>${items.map(li).join("")}</${tag}>`;
  }
  return out;
}

/* 网站的样子落在最外面那一层（访客页的 body、城里的那一格、阅读副本的 body）：data-theme 是主题（版式和配色），
   data-font 是标题字体，挑过的颜色写成 --c-bg、--c-ink、--c-accent（洗过的，只有 #rrggbb）。
   上一版的强调色还是 data-accent。返回 { 属性名: 值 }，React 和拼字符串都能用 */
/* 编辑器里复制几块（照 Notion）：剪贴板的 HTML 别的应用读得懂（段落、标题、列表），外面那层带着这几块的原样数据，
   贴回园地时按它还原（lib/garden.js 的 clipBlocks）。证明块只在数据里，不画 */
export function clipHtml(blocks, ctx) {
  const shown = blocks.filter((b) => !PROOF.includes(b.type));
  return `<div data-sibian-blocks="${esc(JSON.stringify(blocks))}">${kidsHtml(nest(shown), ctx)}</div>`;
}

export function styleProps(style = {}) {
  const out = {}, c = style.colors || {};
  if (style.theme || style.colors) out["data-theme"] = style.theme || "paper";
  if (style.font) out["data-font"] = style.font;
  if (style.accent) out["data-accent"] = style.accent;
  const vars = ["bg", "ink", "accent"].filter((k) => /^#[0-9a-f]{6}$/i.test(c[k] || "")).map((k) => `--c-${k}:${c[k]}`).join(";");
  if (vars) out.style = vars;
  return out;
}
export const styleAttrs = (style = {}) => Object.entries(styleProps(style)).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");

/* 一页：标题和正文。首页上面是封面。ctx：href(页面) 是去那一页的地址，img(图片指纹) 是图片的地址，
   eventHref、channelHref 是证明块里活动、频道的地址 */
export function pageHtml(site, pageId, ctx) {
  const id = pageOf(site, pageId) ? pageId : site.root, page = site.pages[id];
  const full = { eventHref: (e) => "/events/" + e, channelHref: (c) => "/archive/c/" + c, ...ctx, site };
  const cover = id === site.root && site.style?.cover ? site.style.cover.src || full.img(site.style.cover.media) : "";
  /* 大标题（一级、二级）开一节：海报一节一整屏、幻灯一节一屏、便当一节一张卡片，纸上的一节看不出来 */
  const secs = [];
  for (const n of nest(page.blocks)) {
    if (!secs.length || (n.b.type === "heading" && n.b.props.level <= 2 && secs[secs.length - 1].length)) secs.push([]);
    secs[secs.length - 1].push(n);
  }
  /* 首页没标题也没封面：名片就是页头，不留一条空的大标题栏（各主题给它画的底色、花边会空着露出来） */
  const title = page.title || id !== site.root ? `<h1>${esc(page.title || UNTITLED())}</h1>` : "";
  return (cover || title ? `<header class="dr-hero${cover ? " has-cover" : ""}">${cover ? `<div class="dr-cover"><img src="${esc(cover)}" alt=""></div>` : ""}${title}</header>` : "")
    + secs.map((sec) => `<section class="dr-sec">${kidsHtml(sec, full)}</section>`).join("");
}

/* 园地顶上的资料：头像、名字、一句话介绍（ADR 0013：名片退役，旧名片里的方向、块不再画）；一律当文字转义。
   访客页、城里的阅读页、主题选择的缩略共用这一份 */
export function cardHtml({ name, bio, avatar = "" }) {
  return (avatar ? `<section class="dr-card"><img class="dr-card-avatar" src="${esc(avatar)}" alt="" width="64" height="64">` : `<section class="dr-card">`)
    + `<div class="dr-card-text"><h2 class="dr-card-name" dir="auto">${esc(name || "")}</h2>${bio ? `<p class="dr-card-bio" dir="auto">${esc(bio)}</p>` : ""}`
    + `</div></section>`;
}

/* 面包屑：首页之外的页面，上面一行是它的来处 */
export function crumbsHtml(site, pageId, href) {
  const path = pathTo(site, pageOf(site, pageId) ? pageId : site.root);
  if (path.length < 2) return "";
  return `<nav class="dr-rcrumbs">${path.slice(0, -1).map((p) => `<a href="${esc(href(p))}">${esc(nameOf(site, p))}</a><span>/</span>`).join("")}</nav>`;
}

/* 页脚：主人的印纹、名字、发布的日子；「查验」折起来，点开才看：谁签的、签的是哪一条、上一版是哪一条 */
export function signHtml(site, { sigil, did, webvh, verified = true }) {
  const day = dayOf(site.at, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const rows = [
    [t("签名", { $ctx: "查验：签名这一行" }), verified ? t("已验证", { $ctx: "查验：签名验过了", $key: true }) : t("未验证", { $ctx: "查验：签名没验", $key: true })],
    [t("所有者", { $ctx: "查验：网站的主人" }), site.by],
    did ? ["DID", did] : null,
    webvh ? [t("别名", { $ctx: "DID 的别名：落在某台服务器上的 did:webvh" }), webvh] : null,
    [t("当前版本"), site.id],
    site.prev ? [t("上一版本"), site.prev] : null,
    site.proofs && (site.cites?.length) ? [t("证明", { $ctx: "查验：网站引用的证明" }), t("{n} 条，已逐条验证", { n: site.cites.length })] : null,
    site.forks > 1 ? [t("分叉", { $ctx: "查验：同时有几版" }), t("{n} 个版本并存，当前显示最新版本", { n: site.forks })] : null,
  ].filter(Boolean);
  /* 访客只看到「谁 · 哪天」和一个小标记；所有者、DID、版本这些给要核对的人，点小标记才弹出来（details，阅读副本没有脚本也能开） */
  return `<footer class="dr-sign"><div class="dr-signed">${sigil}<span>${esc(site.name || "")}</span><span>·</span><time datetime="${new Date(site.at).toISOString()}">${esc(day)}</time>`
    + `<details class="dr-check"><summary class="dr-verified${verified ? " ok" : ""}" title="${esc(t("查验"))}">${verified ? "✓ " + t("签名已验证", { $key: true }) : t("未验证签名", { $key: true })}</summary>`
    + `<dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></details></div></footer>`;
}

/* 阅读副本：整个网站一个 HTML 文件，每一页一节，页与页之间在文件里跳；图片直接放在文件里；
   附上原样的签名记录（不执行，谁想验都拿得到）。不带任何脚本，放到哪里都能读 */
export function documentHtml(site, { css, img, sigil, records = [] }) {
  const href = (p) => "#p-" + p;
  const order = [site.root, ...Object.keys(site.pages).filter((p) => p !== site.root)];
  const sections = order.map((p) => `<section id="p-${esc(p)}" class="dr-article">${crumbsHtml(site, p, href)}${pageHtml(site, p, { href, img })}</section>`).join("<hr class=\"dr-page-break\">");
  const title = site.pages[site.root].title || site.name || t("园地", { $ctx: "应用名：园地，一个人的网站" });
  const data = JSON.stringify(records).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="${esc(locale())}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${esc(title)}</title><style>${css}</style></head>`
    + `<body class="dr-read-frame"${styleAttrs(site.style)}><div class="dr-read"><header class="dr-rhead"><a class="dr-site" href="#p-${esc(site.root)}">${esc(title)}</a></header>`
    + sections + signHtml(site, { sigil, verified: true }) + `</div>`
    + `<script type="application/json" id="garden-records">${data}</script></body></html>`;
}

