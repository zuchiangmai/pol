/* The page side of V0.2's 黑客松 (sibian-os src/apps/hack/index.js): what its view asked of `api` that only a page can
   do — sheets, reading a picked file, drawing a deck. Kept as V0.2 wrote it; the records are market/hack's, reached
   through the api it hands over (HackApi, @pol/app-kit/views/hack). `withFlows(os, api)` is that api with these added,
   in the shape view.jsx was written against. */
import { esc, sigil } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";
import { FILE_MAX, PDF, PPTX } from "@pol/app-kit/views/hack";

const t = domain("hack");

export function withFlows(os, api) {
  const me = () => api.me;

  /* 一个文件：只收 PDF、PPTX（看扩展名和文件头），最多 50 MB；存在这台设备上，记录发出去以后传上去 */
  async function addFile(file) {
    const type = file.type === PDF || /\.pdf$/i.test(file.name) ? PDF : file.type === PPTX || /\.pptx$/i.test(file.name) ? PPTX : "";
    if (!type) throw new Error(t("仅支持 PDF 和 PPTX"));
    if (file.size > FILE_MAX) throw new Error(t("文件过大，上限为 50 MB"));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const head = String.fromCharCode(...bytes.subarray(0, 4));
    if ((type === PDF && head !== "%PDF") || (type === PPTX && head !== "PK\u0003\u0004")) throw new Error(t("无法读取此文件"));
    return { ...(await api.keepDeck(bytes, type)), name: file.name.slice(0, 120) };
  }
  /* 一份文稿：字节取回来先验指纹（bytes）；再交给阅读器（open，lib/deck.js，用到时才载入）。画不出来也还能下载原文件 */
  const bytes = (f) => api.deckBytes(f);
  const open = async (b, type) => (await import("./lib/deck.js")).openDeck(b, type);

  /* 链接卡片：住在城里的人请城替他取标题、摘要、网站名；取不到就只有网址 */
  const WALLED = /(^|\.)(xiaohongshu\.com|xhslink\.com|douyin\.com|weibo\.com|weibo\.cn|kuaishou\.com)$/i;
  async function cardOf(url) {
    if (!api.resident()) return null;
    try { if (WALLED.test(new URL(url).hostname)) return null; } catch (x) { return null; }
    try { return await api.linkCard(url); } catch (x) { return null; }
  }

  /* 挑人的纸：评委（这座城的居民、报了名、签了到的人）、队员（报了名、签了到的人）。on 是已经挑了的，max 是最多几个 */
  function pick(e0, { title, on, max, from, done }) {
    let list = [...on];
    os.sheet(`<h2>${esc(title)}</h2><input class="field" data-q type="search" placeholder="${esc(t("搜索名字或账号"))}" autocomplete="off" aria-label="${esc(t("搜索名字或账号"))}">
      <ul class="plain hk-pick" data-list></ul><div class="links" style="margin-top:12px"><button class="btn primary" data-ok>${t("完成")}</button><button class="link" data-close>${t("取消")}</button></div>`,
      (box, close) => {
        const q = box.querySelector("[data-q]");
        const draw = () => {
          const e = api.world().get(e0.id) || e0, want = q.value.trim().toLowerCase();
          const people = [...new Set([...list, ...from(e)])].filter((who) => who !== me() || from(e).includes(me()))
            .filter((who) => !want || os.name(who).toLowerCase().includes(want) || who.startsWith(want));
          box.querySelector("[data-list]").innerHTML = people.map((who) => {
            const sel = list.includes(who), full = !sel && list.length >= max;
            return `<li><span class="row">${sigil(os.who(who), 24)}<span>${esc(os.name(who))}</span></span>
              <button type="button" class="${sel ? "link" : "btn"}" data-who="${esc(who)}"${full ? " disabled" : ""}>${sel ? t("移除") : t("添加")}</button></li>`;
          }).join("") || `<li><span class="meta">${want ? t("未找到") : t("暂无可选的人")}</span></li>`;
          box.querySelectorAll("[data-who]").forEach((b) => { b.onclick = () => { const w = b.dataset.who; list = list.includes(w) ? list.filter((x) => x !== w) : [...list, w]; draw(); }; });
        };
        q.oninput = draw;
        box.querySelector("[data-ok]").onclick = () => { done(list); close(); };
        draw();
      });
  }
  const judgesFrom = (e) => [...new Set([...(e.polis ? os.city.members(e.polis) : []), ...e.going, ...e.here])];
  const teamFrom = (e) => [...new Set([...e.going, ...e.here])].filter((who) => who !== me());

  /* 确认：标题是动宾加问号，按钮重复那个动词；warn 是一行后果 */
  const confirm = (title, warn, yes) => new Promise((done) => {
    let ok = false;
    os.sheet(`<h2>${esc(title)}</h2>${warn ? `<p class="meta">${esc(warn)}</p>` : ""}
      <div class="links" style="margin-top:16px"><button class="btn primary" data-yes>${esc(yes)}</button><button class="link" data-close>${t("取消")}</button></div>`,
      (box, close) => { box.querySelector("[data-yes]").onclick = () => { ok = true; close(); }; return () => done(ok); });
  });

  /* The app's api underneath (its `me` is read each time), with the page's flows on top */
  const full = Object.create(api);
  return Object.assign(full, {
    confirm, addFile, bytes, open, cardOf,
    pickJudges: (e, on, done) => pick(e, { title: t("评委"), on, max: 12, from: judgesFrom, done }),
    pickTeam: (e, on, max, done) => pick(e, { title: t("队员"), on, max, from: teamFrom, done }),
  });
}

/* V0.2's views link by V0.2's addresses (/hack/<event>/p/<project>, /events/<event>). The shell knows /events only
   as the app's first page; inside these views a click on such a link goes to that address with os.go, which keeps
   the rest of the path. Links that open elsewhere (a new tab, a download) are left alone. */
export function followLinks(os, root) {
  const click = (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const a = ev.target instanceof Element ? ev.target.closest("a[href]") : null;
    if (!a || !root.contains(a) || a.target || a.hasAttribute("download")) return;
    const href = a.getAttribute("href") || "";
    if (!/^\/(hack|events)(\/|$)/.test(href)) return;
    ev.preventDefault();
    os.go(href.slice(1));
  };
  root.addEventListener("click", click);
  return () => root.removeEventListener("click", click);
}
