/* 园地在页面这一侧做的事，照 V0.2 的 index.js（sibian-os src/apps/garden/index.js）原样搬来：弹出的纸（发布、分享、更多、历史版本、导出、导入、
   问地址、问删不删）、挑文件、压图、复制、下载、上传网页的工作区。纸里的 HTML、按钮、文案都没改。
   pol 的不同只在纸底下：读记录、签名、存草稿是应用的逻辑（market/garden），这里经 api 叫它；文件经应用的 files.ts，那一层现在还没有，
   用到的地方照常叫，它抛出的话原样提示出来。 */
import { esc, qr, download } from "../../v02/lib/ui.js";
import { shrink, squareAvatar } from "../../v02/lib/image.js";
import { strip } from "../../v02/lib/strip.js";
import { sigil } from "../../v02/lib/sigil.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { publicOrigin, shownHost } from "../../v02/lib/address.js";
import * as D from "./lib/garden.js";
import { dataUrlBytes } from "./lib/site.js";

const t = domain("garden");
const GARDEN = () => t("园地", { $ctx: "应用名：园地，一个人的网站" });
const BIG = { max: 2000, bytes: 800000 };
/* 复制链接的图标（分享纸、发布成功纸共用） */
const COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
/* 认得的文件类型（V0.2 lib/site.js 的 MIMES 里图片、视频那几样）：原图、自己传的视频只收这些 */
const MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"]);
const FILE_MAX = 50 * 1048576;
/* pol: what market/garden's files.ts says of an uploaded site (NO_UPLOAD): the city's host does not serve one */
const NO_FILES = "uploaded sites are not served yet: the city's host serves a file only by its CID, as bytes of no type, not a site's pages at its paths";

/* 发布的纸开着时，身份往 garden.handle 那一格画短名那一行：纸开着时登记那个空元素，界面订着它、经 portal 画进去 */
export function outlet() {
  let cur = null;
  const fns = new Set();
  return { get: () => cur, watch: (fn) => { fns.add(fn); return () => fns.delete(fn); }, set: (v) => { cur = v; for (const fn of [...fns]) fn(); } };
}

/** The api V0.2's view is given: the app's (`api`) with what this side does added on top. */
export function flows(os, api, handleOutlet = outlet()) {
  const me = api.me;
  const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { os.toast(e.message, true); } };
  /* 地址：/@<短名>；pol 里没取名字的没有公开地址，写他的身份号 */
  const addressOf = (plot = "") => "/@" + (api.handle() || api.short) + (plot ? "/" + plot : "");
  const url = (plot = "") => publicOrigin() + addressOf(plot);
  const stamp = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const day = (ts) => fmt.dateTime(ts, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const untitled = () => t("未命名");
  const noHost = () => { const c = os.city.host(); return c ? t("仅{city}居民可发布", { city: c.name }) : t("仅此服务器所属城的居民可发布网站", { $note: "服务器的回话：这台服务器归一座城，只有住在那座城里的人能在这里发园地、网站" }); };
  const notSent = () => t("发布失败");

  const yesNo = (title, body, yes) => new Promise((done) => {
    let ok = false;
    os.sheet(`<h2>${esc(title)}</h2>${body ? `<p>${esc(body)}</p>` : ""}<div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${esc(yes)}</button><button class="link" data-close>${t("取消")}</button></div>`,
      (box, close) => { box.querySelector("[data-yes]").onclick = () => { ok = true; close(); }; return () => done(ok); });
  });
  const pickFile = (accept) => new Promise((done) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept });
    input.onchange = () => done(input.files[0] || null);
    input.click();
  });
  const pickFolder = () => new Promise((done) => {
    const input = Object.assign(document.createElement("input"), { type: "file", multiple: true });
    input.webkitdirectory = true;
    input.onchange = () => done([...input.files]);
    input.click();
  });
  const dataUrl = (blob) => new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result)); fr.readAsDataURL(blob); });

  /* ---------- 文件：经应用的 files.ts ---------- */
  /* 原样留一个文件（原图、自己传的视频）：先去掉元数据（lib/strip.js），洗不了的类型、坏的文件不留 */
  async function keepFile(file) {
    if (file.size > FILE_MAX) throw new Error(t("「{name}」过大，单个文件最多 {mb} MB", { name: file.name, mb: Math.floor(FILE_MAX / 1048576) }));
    const bytes = MIMES.has(file.type) ? strip(new Uint8Array(await file.arrayBuffer()), file.type) : null;
    if (!bytes) throw new Error(t("不支持此类文件"));
    return api.keep(bytes, file.type);
  }
  /* 放一张图时留原图：认得的类型、比压过的那张大才留；留不下就只用压过的 */
  async function keepOriginal(file, shown) {
    const got = dataUrlBytes(shown?.src);
    if (!MIMES.has(file.type) || !file.type.startsWith("image/") || (got && file.size <= got.bytes.length)) return null;
    try { return await keepFile(file); } catch (e) { return null; }
  }
  /* 上传的照片当头像：裁成正方形、去元数据、缩到 256×256，经文件服务留下，发布时随名片走 */
  async function avatarFrom(file) {
    const got = dataUrlBytes(await squareAvatar(file));
    if (!got) throw new Error(t("无法读取图片"));
    return { file: { hash: await api.keep(got.bytes, got.mime), mime: got.mime, size: got.bytes.length } };
  }

  /* ---------- 发布 ---------- */
  function publishReady() {
    if (api.busy()) return false;
    if (!api.hosted()) throw new Error(noHost());
    return true;
  }
  async function settled(result) {
    if (result?.status === "partial") os.toast(t("上传未完成"), true);
    else if (result?.status === "refused" && result.reason !== "busy") os.toast(noHost(), true);
  }
  async function publish() {
    if (!publishReady()) return;
    const result = await api.publish();
    await settled(result);
    return result;
  }
  function confirmPublish() {
    if (!publishReady()) return;
    os.sheet(`<h2>${t("发布园地？")}</h2>
        <ul class="plain dr-confirm">
          <li>${t("有链接的人都能看", { $key: true })}</li>
          <li>${t("已发布的版本无法收回")}</li>
        </ul>
        <div class="dr-confirm-at"><span class="dr-confirm-label">${t("地址", { $ctx: "发布的纸：园地发布到哪个网址" })}</span><div data-outlet="garden.handle"></div></div>
        <div class="links"><button class="btn" data-no>${t("取消")}</button><button class="btn primary" data-yes>${t("发布")}</button></div>`,
      (el, close) => {
        const no = el.querySelector("[data-no]"), yes = el.querySelector("[data-yes]");
        let beforePublish = null;
        handleOutlet.set({ el: el.querySelector('[data-outlet="garden.handle"]'), owner: { sub: me, ready: (fn) => { beforePublish = fn; }, valid: (ok) => { if (!yes.dataset.busy) yes.disabled = !ok; } } });
        no.onclick = close;
        yes.onclick = async () => {
          yes.disabled = true; no.disabled = true;
          yes.dataset.busy = "1";
          try { await beforePublish?.(); } catch (e) { delete yes.dataset.busy; no.disabled = false; return; }
          let result;
          try { result = await publish(); } catch (e) { close(); os.toast(e.message, true); return; }
          if (result?.status !== "done") { close(); return; }
          handleOutlet.set(null);
          let code = "";
          try { code = await qr(url()); } catch (e) { /* 二维码装不下就只给链接 */ }
          el.innerHTML = `<h2>${t("发布成功")}</h2><p class="dr-url mono">${esc(url())}</p>
            <div class="links"><button class="btn primary dr-icobtn" data-copy aria-label="${t("复制链接")}" title="${t("复制链接")}">${COPY_ICON}</button><a class="link" href="${esc(addressOf())}" target="_top" data-close>${t("查看网站")}</a><button class="link" data-x>${t("关闭")}</button></div>
            ${code ? `<details class="dr-fold"><summary>${t("二维码")}</summary><div class="qr">${code}</div></details>` : ""}`;
          el.querySelector("[data-copy]").onclick = async () => { try { await navigator.clipboard.writeText(url()); os.toast(t("已复制")); } catch (e) { os.toast(t("复制失败"), true); } };
          el.querySelector("[data-x]").onclick = close;
          el.querySelector("[data-close]").onclick = () => close();
        };
        return () => handleOutlet.set(null);
      });
  }
  async function unpublish(plot = "") {
    const done = await api.unpublish(plot);
    if (!done) os.toast(notSent(), true);
    return done;
  }
  async function reshow(rec) {
    if (!rec || rec.body.off) return;
    await api.reshow(rec.id);
  }

  /* ---------- 纯文字、导出、导入 ---------- */
  async function copyText(pageId) {
    const draft = api.draft();
    try { await navigator.clipboard.writeText(D.pageText(draft, D.pageOf(draft, pageId) ? pageId : draft.root, untitled())); os.toast(t("已复制")); }
    catch (e) { os.toast(t("复制失败"), true); }
  }
  const exportText = () => { const draft = api.draft(); download(os, t("{title}-文字-{date}", { title: draft.pages[draft.root].title || draft.profile.name || GARDEN(), date: stamp(), $note: "导出的文件名，后面接 .txt" }) + ".txt", D.siteText(draft, untitled()), "text/plain"); };
  /* 一份草稿用到的文件：本机草稿里的图是 data: 地址，已经在页面里；发布过的按名字经文件服务取，取不到的不带 */
  async function filesFor() { return new Map(); }
  async function exportGarden(which) {
    const v = which === "published" ? api.gardenPub() : null;
    const d = v ? { ...api.draft(), root: v.root, pages: v.pages, style: v.style, based: v.id } : api.draft();
    const [GF, { default: readCss }, { default: themesCss }] = await Promise.all([import("./lib/garden-file.ts"), import("./read/read.css?raw"), import("./read/themes.css?raw")]);
    const blob = await GF.exportHtml(d, await filesFor(d), { css: readCss + themesCss, proofs: v ? v.proofs : api.proofPreview() });
    if (blob.size > GF.BIG && !(await yesNo(t("文件较大"), t("文件约 {mb} MB，仍要导出？", { mb: Math.round(blob.size / 1048576) }), t("导出", { $ctx: "按钮：导出园地文件" })))) return;
    const name = d.profile.name || GARDEN();
    download(os, (v ? t("园地-{name}-已发布-{date}", { name, date: stamp(), $note: "导出的文件名，后面接 .html" }) : t("园地-{name}-{date}", { name, date: stamp(), $note: "导出的文件名，后面接 .html" })) + ".html", await blob.text(), "text/html");
  }
  /* 阅读副本：发布出去的那一版，整站一个 HTML 文件 */
  async function exportReading() {
    const pub = api.mySite();
    if (!pub || pub.off) throw new Error(t("尚未发布"));
    const [{ documentHtml }, { default: readCss }, { default: themesCss }] = await Promise.all([import("./lib/garden-html.js"), import("./read/read.css?raw"), import("./read/themes.css?raw")]);
    const html = documentHtml(pub, { css: readCss + themesCss, img: (m) => api.media(m), sigil: sigil(me, 22), records: [] });
    download(os, (pub.pages[pub.root].title || pub.name || GARDEN()) + "-" + stamp() + ".html", html, "text/html");
  }
  const exportSheet = (pageId) => {
    const last = api.gardenPub();
    os.sheet(`<h2>${t("导出", { $ctx: "标题：导出园地文件" })}</h2><div class="links"><button class="btn primary" data-draft>${t("导出草稿")}</button>${last ? `<button class="btn" data-pub>${t("导出已发布版")}</button>` : ""}<button class="link" data-close>${t("取消")}</button></div>
      <div class="links" style="margin-top:10px"><button class="link" data-copytext>${t("复制这一页文字", { $ctx: "按钮：把正在看的这一页的字复制下来（不带图片）" })}</button><button class="link" data-text>${t("导出全部文字", { $ctx: "按钮：把整个园地的字导出成一个 .txt 文件" })}</button>${last ? `<button class="link" data-read>${t("阅读副本")}</button>` : ""}</div>`,
      (box, close) => {
        const go = (which) => async () => { close(); try { await exportGarden(which); } catch (e) { os.toast(e.message, true); } };
        const on = (sel, fn) => { const n = box.querySelector(sel); if (n) n.onclick = run(fn); };
        const run = (fn) => async () => { try { await fn(); } catch (e) { os.toast(e.message, true); } };
        box.querySelector("[data-draft]").onclick = go("draft");
        const pub = box.querySelector("[data-pub]");
        if (pub) pub.onclick = go("published");
        on("[data-copytext]", () => copyText(pageId));
        on("[data-text]", () => exportText());
        on("[data-read]", () => exportReading());
      });
  };
  /* 导入：园地导出的 .html、以前的 JSON 源文件，或者 person-os 的导出（tar，或者它本机存的 JSON）。换掉现在的草稿前先问，⌘Z 能回来；不发布 */
  async function importFile(file) {
    const { readTar, fromPersonOs, fillAssets } = await import("./lib/garden-import.js");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isTar = /\.tar$/i.test(file.name) || new TextDecoder().decode(bytes.subarray(257, 262)) === "ustar";
    const now = { card: null, profile: { id: "", body: api.profile() } };
    let next, skipped = [], blobs = new Map();
    if (isTar) {
      const files = readTar(bytes), json = (name) => { const f = files.get(name); if (!f) throw new Error(t("不是有效的 person-os 导出文件（缺少 {file}）", { file: name })); return JSON.parse(new TextDecoder().decode(f)); };
      const got = fromPersonOs(json("data/pages.json"));
      const mime = new Map((files.has("data/assets.json") ? json("data/assets.json") : []).map((a) => [a.id, a.mime_type]));
      const images = {};
      for (const id of got.assets) {
        const f = files.get("assets/" + id);
        if (f && /^image\//.test(mime.get(id) || "image/")) try { images[id] = await shrink(new File([f], id, { type: mime.get(id) || "image/png" }), BIG); } catch (e) { /* 读不出来的图就不要了 */ }
      }
      next = fillAssets(got.draft, images); skipped = got.skipped;
    } else {
      const got = await (await import("./lib/garden-file.ts")).importFile(file, now);
      if ("draft" in got) ({ draft: next, files: blobs } = got);
      else if (got.problem === "too-new") throw new Error(t("此文件由更新版本的园地导出，请先更新"));
      else if (got.problem === "broken") throw new Error(t("无法读取此文件"));
      else {
        let json = null;
        try { json = /\.html?$/i.test(file.name) ? null : JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { /* 不是 JSON */ }
        if (!json) throw new Error(t("不是园地导出的文件"));
        const pos = fromPersonOs(json);
        next = fillAssets(pos.draft, {}); skipped = pos.skipped;
      }
    }
    if (!(await yesNo(t("导入并替换草稿？"), t("现在的草稿会被替换，导入后不发布"), t("导入")))) return;
    /* 文件里带着的图：画在页面上的那几张放回块里（本机的 data: 地址），和刚放进来的图一样，发布时经文件服务留下 */
    const srcs = new Map();
    for (const [hash, blob] of blobs) if (blob.type.startsWith("image/")) srcs.set(hash, await dataUrl(blob));
    const local = (p) => (p?.media && srcs.has(p.media) ? { ...D.bare(p), src: srcs.get(p.media), w: p.w, h: p.h, ...(p.caption !== undefined ? { caption: p.caption } : {}) } : p);
    const pages = Object.fromEntries(Object.entries(next.pages).map(([id, p]) => [id, { ...p, blocks: p.blocks.map((b) => (b.type === "image" || b.type === "bookmark" ? { ...b, props: local(b.props) } : b)) }]));
    api.swapIn({ ...next, pages, style: next.style?.cover ? { ...next.style, cover: local(next.style.cover) } : next.style });
    const lost = Object.entries(skipped.reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {})).map(([k, n]) => t("{n} 个{what}", { n, what: k, $note: "what 是搬不过来的一种东西：视频、音频、文件" }));
    if (lost.length) os.toast(t("已导入，未包含{what}", { what: fmt.list(lost) }));
  }

  /* ---------- 弹出的纸：我的园地 ---------- */
  const historySheet = () => os.sheet(`<h2>${t("历史版本")}</h2>
      <ul class="plain dr-versions">${api.versions().map((v) => `<li data-kind="${v.off ? "off" : esc(v.kind)}"><span><b>${v.off ? t("仅自己可见") : v.kind === "static" ? t("HTML 网页") : v.kind === "garden" ? t("原生编辑器") : esc(v.title)}</b> · ${esc(day(v.at))}${v.off ? "" : " · " + esc(v.title)}</span>${v.off ? "" : `<a class="link" href="${esc(addressOf())}?v=${esc(v.id)}" target="_blank" rel="noopener">${t("查看", { $ctx: "链接：看历史里的这一版" })}</a><button class="link" data-use="${esc(v.id)}">${t("恢复此版本")}</button>`}</li>`).join("")}</ul>
      <div class="links" style="margin-top:14px"><button class="link" data-close>${t("关闭", { $ctx: "按钮：关上这张纸" })}</button></div>`,
    (box, close) => {
      box.querySelectorAll("[data-use]").forEach((b) => {
        b.onclick = async () => {
          close();
          if (await yesNo(t("恢复此版本？"), t("恢复后会替换现在的草稿"), t("恢复"))) {
            if (api.useVersion(b.dataset.use)) os.toast(t("已恢复到草稿，发布后生效"));
            os.go("garden/edit");
          }
        };
      });
    });
  async function clearDraft() {
    await api.clearDraft();
    os.toast(t("已清空"));
  }
  async function share() {
    const pub = api.shown(), open = pub.kind && !pub.off;
    if (!open) return more();
    let code = "";
    try { code = await qr(url()); } catch (e) { /* 二维码装不下就只给链接 */ }
    const native = typeof navigator.share === "function";
    os.sheet(`<h2>${t("分享", { $ctx: "标题：分享我的园地链接" })}</h2>
      <p class="meta">${t("有链接的人都能看", { $key: true })}</p>
      <div class="dr-share-link">
        <div data-outlet="garden.handle"></div>
        <button class="btn primary dr-icobtn" data-copy aria-label="${t("复制链接")}" title="${t("复制链接")}">${COPY_ICON}</button>
      </div>
      ${api.handle() ? "" : `<p class="meta">${t("起个好记的名字（可选）", { $note: "还没有短名时，分享纸里提示可以把地址里的账号改成好记的短名" })}</p>`}
      ${code ? `<div class="qr" data-qr>${code}</div>` : ""}
      ${native ? `<div class="links" style="margin-top:10px"><button class="btn" data-native>${t("分享到…", { $ctx: "按钮：用系统的分享菜单" })}</button></div>` : ""}
      <div class="links" style="margin-top:14px"><button class="link" data-close>${t("关闭", { $ctx: "按钮：关上这张纸" })}</button></div>`,
      (box, close) => {
        const on = (sel, fn) => { const n = box.querySelector(sel); if (n) n.onclick = fn; };
        const run = (fn) => async () => { try { await fn(); } catch (e) { os.toast(e.message, true); } };
        let beforeShare = null;
        on("[data-copy]", run(async () => { await beforeShare?.(); try { await navigator.clipboard.writeText(url()); os.toast(t("已复制")); } catch (e) { os.toast(t("复制失败"), true); } }));
        on("[data-native]", run(async () => { try { await navigator.share({ url: url() }); } catch (e) { if (e.name !== "AbortError") throw e; } }));
        handleOutlet.set({ el: box.querySelector('[data-outlet="garden.handle"]'), owner: { sub: me, live: true, ready: (fn) => { beforeShare = fn; }, valid: (ok) => {
          const button = box.querySelector("[data-native]"), input = box.querySelector("[data-handle]");
          if (button) button.disabled = !ok || input?.value.trim() !== (api.handle() || api.short);
        }, changed: async () => {
          const q = box.querySelector("[data-qr]");
          if (q) { try { q.innerHTML = await qr(url()); } catch (e) { q.innerHTML = ""; } }
        } } });
        return () => handleOutlet.set(null);
      });
  }
  /* 更多菜单：历史版本、导出、导入、清空草稿、使用帮助、其他网站；危险的一件放最后单独一排 */
  async function more(pageId = "", form = "garden") {
    const s = api.shown(), open = s.kind && !s.off, lots = [], hidden = s.hidden;
    const isEditor = form === "garden";
    os.sheet(`<h2>${t("更多")}</h2>
      <div class="links">
        ${open ? `<button class="link" data-history>${t("历史版本")}</button>` : ""}
        ${isEditor ? `<button class="link" data-src>${t("导出", { $ctx: "按钮：导出园地文件" })}</button><button class="link" data-import>${t("导入")}</button><button class="link" data-clear>${t("清空草稿")}</button>` : ""}
        <button class="link" data-guide>${t("使用帮助")}</button>
      </div>
      ${api.hosted() || lots.length ? `<details class="dr-fold"${lots.length ? " open" : ""}><summary>${t("其他网站", { $ctx: "标题：我名下的几个地块（园地之外，上传的文件夹）" })}${lots.length ? " · " + lots.length : ""}</summary>
        <ul class="plain dr-versions"></ul>
        ${api.hosted() ? `<div class="links"><button class="link" data-folder>${t("上传网站", { $ctx: "按钮：把自己写的网站（一个文件夹）放到一个地块上" })}</button></div>` : ""}</details>` : ""}
      ${open ? `<p class="dr-off"><button class="link danger" data-off>${t("下架")}</button></p>` : hidden ? `<p class="dr-off"><button class="link" data-reshow>${t("重新公开")}</button></p>` : ""}
      <div class="links" style="margin-top:14px"><button class="link" data-close>${t("关闭", { $ctx: "按钮：关上这张纸" })}</button></div>`,
      (box, close) => {
        const on = (sel, fn) => { const n = box.querySelector(sel); if (n) n.onclick = fn; };
        const run = (fn) => async () => { try { await fn(); } catch (e) { os.toast(e.message, true); } };
        on("[data-history]", run(() => { close(); historySheet(); }));
        on("[data-src]", run(async () => { close(); await exportSheet(pageId); }));
        on("[data-import]", run(async () => { const f = await pickFile(".html,.json,.tar,text/html,application/json,application/x-tar"); if (f) { close(); await importFile(f); } }));
        on("[data-guide]", () => { close(); api.guide.start(); });
        on("[data-clear]", run(async () => { close(); if (await yesNo(t("清空草稿？"), api.gardenPub() ? t("回到最近发布的那一版") : t("回到空白"), t("清空"))) await clearDraft(); }));
        on("[data-off]", run(async () => { close(); if (await yesNo(t("下架？"), t("下架后，别人看不到"), t("下架"))) await unpublish(""); }));
        on("[data-reshow]", run(async () => { close(); await reshow(hidden); }));
        on("[data-folder]", run(async () => { close(); await folderSheet(""); }));
      });
  }

  /* ---------- 上传网页 ---------- */
  const uploadRoot = () => os.go("garden/upload");
  const confirmUpload = () => new Promise((done) => {
    let confirmed = false;
    os.sheet(`<h2>${t("发布园地？")}</h2><p>${t("有链接的人都能看", { $key: true })}</p>
      <p class="dr-url mono">${esc(addressOf())}</p><div data-outlet="garden.handle"></div>
      <div class="links"><button class="btn" data-close>${t("取消")}</button><button class="btn primary" data-yes>${t("发布")}</button></div>`, (el, close) => {
      const yes = el.querySelector("[data-yes]"); let before = null;
      handleOutlet.set({ el: el.querySelector('[data-outlet="garden.handle"]'), owner: { sub: me, ready: (fn) => { before = fn; }, valid: (ok) => { yes.disabled = !ok; } } });
      yes.onclick = async () => { yes.disabled = true; try { await before?.(); confirmed = true; close(); } catch {} };
      return () => { handleOutlet.set(null); done(confirmed); };
    });
  });
  /* 一个文件夹（或者一个 HTML）→ 网站里的路径和字节：去掉最外面那一层文件夹 */
  const filesOfList = async (list) => {
    const out = [];
    for (const f of list) {
      const rel = (f.webkitRelativePath || f.name).split("/").slice(f.webkitRelativePath ? 1 : 0).join("/");
      if (!rel || rel.split("/").some((part) => part.startsWith("."))) continue;
      out.push({ path: "/" + rel, bytes: new Uint8Array(await f.arrayBuffer()), type: f.type || "application/octet-stream" });
    }
    if (list.length === 1 && !list[0].webkitRelativePath && /\.html?$/i.test(list[0].name) && out[0]) out[0] = { ...out[0], path: "/index.html" };
    return out;
  };
  /* 上传工作区直接挂到页面（V0.2 的画法和文案）。预览要 V0.2 的 lib/upload-page.ts 和文件服务，都还没有：框留着不显示 */
  const mountUpload = (box, onSelect, last) => {
    box.innerHTML = `<div data-upload-picker><div data-garden-guide="upload" class="dr-upload-drop" tabindex="0" role="group" aria-label="${t("上传网页")}">${t("拖入 HTML 或文件夹")}
        <div class="links"><button class="btn primary" data-html>${last ? t("重新上传") : t("选择 HTML")}</button><button class="btn" data-folder>${t("选择文件夹")}</button></div>
        <input type="file" accept=".html,.htm,text/html" data-html-input hidden><input type="file" webkitdirectory multiple data-folder-input hidden>
      </div>
      <details class="dr-fold"><summary>${t("技术要求")}</summary><p class="meta">${t("文件仅保留至关闭，发布后有链接的人都能看")}</p><p class="meta">${t("预览不支持脚本动态加载资源、模块导入和循环页面链接；发布后保留原文件")}</p></details>
      <section data-garden-guide="warnings" aria-live="polite"><p data-count></p><ul class="plain" data-warnings></ul><label hidden data-ack-label><input type="checkbox" data-ack> ${t("仍然发布")}</label></section>
      <p class="say bad" data-err role="alert"></p>
      <div class="links"><button class="btn primary" data-publish disabled>${t("发布")}</button></div></div><div data-garden-guide="preview"><iframe class="dr-upload-preview" hidden title="${t("预览")}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe></div>`;
    let selection = null, busy = false, alive = true;
    const err = box.querySelector("[data-err]"), pub = box.querySelector("[data-publish]");
    const container = box.closest(".dr-upload"), toolbarPub = container?.querySelector("[data-upload-publish]"), picker = box.querySelector("[data-upload-picker]");
    const ready = () => { pub.disabled = busy || !selection; if (toolbarPub) toolbarPub.disabled = pub.disabled; };
    picker.hidden = !!last;
    box.append(box.querySelector('[data-garden-guide="warnings"]'), err);
    pub.hidden = true;
    const select = async (list) => {
      if (!list.length || busy) return;
      err.textContent = "";
      try {
        const got = await filesOfList(list);
        if (!got.some((f) => f.path === "/index.html")) throw new Error(t("根目录需要 index.html"));
        if (!alive) return;
        selection = got; onSelect(true);
        box.querySelector("[data-count]").textContent = t("{n} 个文件", { n: got.length }) + " · " + (list[0].webkitRelativePath?.split("/")[0] || list[0].name);
        ready();
      } catch (e) { if (alive) err.textContent = e.message; }
    };
    for (const kind of ["html", "folder"]) {
      const input = box.querySelector(`[data-${kind}-input]`);
      box.querySelector(`[data-${kind}]`).onclick = () => input.click();
      input.onchange = () => { select([...input.files]); input.value = ""; };
    }
    const drop = box.querySelector(".dr-upload-drop");
    drop.onclick = (e) => { if (!e.target.closest("button, input")) drop.querySelector("[data-html-input]").click(); };
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); select([...(e.dataTransfer?.files || [])]); };
    pub.onclick = async () => {
      if (!selection || busy) return;
      busy = true; ready(); err.textContent = "";
      try {
        if (!(await confirmUpload())) return;
        await api.uploadSite(selection);
        onSelect("published");
      } catch (e) { err.textContent = e.message; }
      finally { busy = false; ready(); }
    };
    if (toolbarPub) toolbarPub.onclick = () => pub.click();
    return () => { alive = false; selection = null; };
  };
  const folderSheet = (was) => new Promise((done) => {
    os.sheet(`<h2>${t("上传网站", { $ctx: "按钮：把自己写的网站（一个文件夹）放到一个地块上" })}</h2>
      <label class="dr-handle"><span>${esc(shownHost() + addressOf())}/</span><input class="field" id="drPlot" value="${esc(was)}" maxlength="32" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="${t("网站名", { $ctx: "输入框：地块的名字，放在网址里" })}"${was ? " readonly" : ""}></label>
      <p class="meta">${t("有链接的人都能看", { $key: true })}</p>
      <div class="links" style="margin-top:14px"><button class="btn primary" data-pick>${t("选择文件夹")}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
      (box, close) => {
        const input = box.querySelector("#drPlot"), err = box.querySelector("[data-err]");
        box.querySelector("[data-pick]").onclick = async () => {
          const plot = input.value.trim().toLowerCase();
          if (!plot || !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(plot)) { err.textContent = t("网站名只限小写字母、数字和连字符"); return; }
          const list = await pickFolder();
          if (!list.length) return;
          close();
          try { await api.uploadSite(await filesOfList(list), plot); } catch (e) { os.toast(e.message, true); }
        };
        if (!was) input.focus();
        return () => done();
      });
  });

  /* ---------- 问一个地址：视频、链接卡片、给字加的链接 ---------- */
  const askUrl = (title, ph, was = "") => new Promise((done) => {
    let got = null;
    os.sheet(`<h2>${esc(title)}</h2><input class="field" id="drUrl" placeholder="${esc(ph)}" inputmode="url" autocomplete="off" aria-label="${esc(ph)}" value="${esc(was)}">
      <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${t("确定", { $ctx: "按钮：用这个地址" })}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
      (box, close) => {
        const input = box.querySelector("#drUrl"), err = box.querySelector("[data-err]");
        const yes = () => {
          const raw = input.value.trim();
          if (!raw && was) { got = ""; close(); return; }
          const v = D.cleanHref(/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? "https://" + raw : raw);
          if (!v) { err.textContent = t("无法识别此地址"); return; }
          got = v; close();
        };
        box.querySelector("[data-yes]").onclick = yes;
        input.onkeydown = (e) => { if (e.key === "Enter") yes(); };
        input.focus(); input.select();
        return () => done(got);
      });
  });
  const askVideo = () => new Promise((done) => {
    let got = null;
    os.sheet(`<h2>${t("视频")}</h2><input class="field" id="drUrl" placeholder="${esc(t("视频地址"))}" inputmode="url" autocomplete="off" aria-label="${esc(t("视频地址"))}">
      <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${t("确定", { $ctx: "按钮：用这个地址" })}</button><button class="link" data-file>${t("上传视频文件", { $ctx: "按钮：不用网址，从这台设备挑一个视频文件放进园地" })}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
      (box, close) => {
        const input = box.querySelector("#drUrl"), err = box.querySelector("[data-err]");
        const yes = () => {
          const raw = input.value.trim(), v = D.cleanHref(/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? "https://" + raw : raw);
          if (!v || !/^https?:/i.test(v)) { err.textContent = t("无法识别此地址"); return; }
          got = v; close();
        };
        box.querySelector("[data-yes]").onclick = yes;
        box.querySelector("[data-file]").onclick = async () => { const f = await pickFile("video/mp4,video/webm"); if (f) { got = { file: f }; close(); } };
        input.onkeydown = (e) => { if (e.key === "Enter") yes(); };
        input.focus();
        return () => done(got);
      });
  });
  const askBookmark = async () => { const v = await askUrl(t("链接卡片"), t("网址")); return v || null; };
  const askLink = (was = "") => askUrl(t("链接"), "https://", was);
  const askDrop = (title, n) => new Promise((done) => {
    let yes = false;
    os.sheet(`<h2>${t("删除「{title}」？", { title: esc(title || t("未命名")), $key: true })}</h2>${n ? `<p class="meta">${t("包括其下的 {n} 个子页面", { n, $key: true })}</p>` : ""}
      <div class="links" style="margin-top:14px"><button class="btn danger" data-yes>${t("删除", { $ctx: "按钮：删掉页面", $key: true })}</button><button class="link" data-close>${t("保留", { $ctx: "按钮：不删页面", $key: true })}</button></div>`,
      (box, close) => {
        box.querySelector("[data-yes]").onclick = () => { yes = true; close(); };
        return () => done(yes);
      });
  });

  const added = {
    city: () => os.city.now(),
    hostCity: () => os.city.host(),
    go: (path) => os.go(path),
    toast: (text, bad) => os.toast(text, bad),
    visit: (id) => os.go("passport/visit/" + id),
    publish: guard(publish),
    confirmPublish: guard(confirmPublish),
    send: guard(api.send),
    resume: guard(api.resume),
    showForm: guard(api.showForm),
    keepTheirs: guard(api.keepTheirs),
    keepMine: guard(api.keepMine),
    share: guard(share),
    more: guard(more),
    historyPrepared: historySheet,
    /* 打开编辑器：pol 没有跨设备草稿和准备稿要先对，直接去 */
    editNative: async (active = () => true) => { if (active()) os.go("garden/edit"); },
    askVideo, askLink, askBookmark, askDrop, uploadRoot, mountUpload,
    staticPreview: async () => { throw new Error(NO_FILES); },
    shrink: (file) => shrink(file, BIG),
    keepFile, keepOriginal, avatarFrom,
  };
  /* The app's api stays underneath: its readers and actions answer as they are, these are added on top. */
  return Object.assign(Object.create(api), added);
}
