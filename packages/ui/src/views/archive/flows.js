/* 档案馆 on the page's side: what V0.2's index.js did with the page (sibian-os src/apps/archive/index.js) — the sheets
   it slid up (os.sheet), the files it read and made small, the add sheet's tray state — carried over as it was, its
   HTML, buttons and words unchanged. Everything to do with records is the app's (market/archive, the `api` it hands
   over): this joins the two into the one `api` V0.2's view was written against. A picture or a file is shown by its
   CID through os.file (pic.tsx), never by an address the app made. */
import { esc } from "../../v02/lib/ui.js";
import { cityOff, offHtml } from "../../v02/lib/city-off.js";
import { shrink } from "../../v02/lib/image.js";
import { domain, fmt, locale } from "../../v02/lib/i18n.js";
import { ATTACH_MAX } from "./lib/media.js";
import { linkParts } from "./lib/arc.js";
import { zoneOk } from "./lib/ev.js";
import { tidy as tidyAsk } from "./tidy.ts";

const t = domain("archive");

const PDF = "application/pdf", PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const docType = (file) => (file.type === PDF || /\.pdf$/i.test(file.name) ? PDF : file.type === PPTX || /\.pptx$/i.test(file.name) ? PPTX : "");
/* 交给设计助手的活动时间：按我的语言写，时区是活动的 */
const whenOf = (e) => fmt.dateTime(e.start, { month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit", timeZone: zoneOk(e.tz) ? e.tz : undefined });
/* A picture made small on the page (lib/image.js's shrink gives a data: URL): its bytes and type. */
function bytesOf(src) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/.exec(src || "");
  if (!m) throw new Error(t("无法读取此文件"));
  const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  return { bytes: Uint8Array.from(raw, (c) => c.charCodeAt(0)), type: m[1] };
}
const openDeck = async (bytes, type) => (await import("./lib/deck.js")).openDeck(bytes, type);

export function pageApi(os, api) {
  const changes = new Set();
  const changed = () => { for (const fn of [...changes]) fn(); };
  const me = () => api.me;
  const world = () => api.world();
  const run = (p) => p.catch((e) => os.toast(e.message, true));

  /* ---------- 新建专题 ---------- */
  const askChannel = () => os.sheet(`<h2>${t("新建专题")}</h2>
    <input class="field" id="arTitle" placeholder="${esc(t("专题名称"))}" maxlength="80" autocomplete="off" aria-label="${esc(t("名称"))}">
    ${api.here()?.steward ? `<label class="ar-only"><input type="checkbox" id="arSet"><span>${t("仅协调者可添加")}</span></label>` : ""}
    <div class="links"><button class="btn primary" data-yes>${t("新建", { $ctx: "按钮：新建专题" })}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box, close) => {
      box.querySelector("[data-yes]").onclick = async () => {
        const title = box.querySelector("#arTitle").value.trim();
        if (!title) { box.querySelector("[data-err]").textContent = t("请填写名称"); return; }
        try { const id = await api.newChannel(title, !!box.querySelector("#arSet")?.checked); close(); os.go("archive/c/" + id); } catch (e) { box.querySelector("[data-err]").textContent = e.message; }
      };
      box.querySelector("#arTitle").focus();
    });

  /* ---------- 添加到…、收入专题 ---------- */
  function connect(targetId) {
    const isBlock = world().blocks.has(targetId);
    const mark = (c) => (c.kind === "event" ? `<span class="ar-kind event">${t("活动", { $ctx: "频道的种类标记" })}</span> ` : "");
    os.sheet(`<h2>${isBlock ? t("添加到…", { $ctx: "按钮：把这件素材添加到别的活动或专题" }) : t("收入专题")}</h2><input class="field" id="arFind" placeholder="${esc(t("搜索", { $ctx: "搜索框" }))}" autocomplete="off" aria-label="${esc(t("搜索", { $ctx: "搜索框" }))}"><ul class="plain ar-conn" id="arConn"></ul>
      ${isBlock ? `<div class="row" style="margin-top:12px"><input class="field grow" id="arNew" placeholder="${esc(t("或新建专题"))}" maxlength="80" autocomplete="off" aria-label="${esc(t("专题名称"))}"><button class="btn" id="arNewGo">${t("新建并添加")}</button></div>` : ""}
      <div class="links" style="margin-top:12px"><button class="link" data-close>${t("完成")}</button></div>`,
      (box) => {
        const draw = () => {
          const w = world(), q = box.querySelector("#arFind").value.trim().toLowerCase();
          const list = [...w.chans.values()].filter((c) => c.id !== targetId && (isBlock || c.kind === "set") && api.canAdd(c, w))
            .filter((c) => !q || c.title.toLowerCase().includes(q))
            .sort((a, b) => (b.by === me()) - (a.by === me()) || b.updated - a.updated);
          box.querySelector("#arConn").innerHTML = list.map((c) => {
            const on = w.conns.get(c.id + "|" + targetId);
            return `<li><span>${mark(c)}<b class="vis-${c.kind === "channel" ? c.status : c.kind}">${esc(c.title || t("未命名"))}</b> <span class="meta">${esc(c.byName || os.name(c.by))} · ${t("{n} 件", { n: c.list.length })}</span></span>
              <button class="${on ? "link" : "btn"}" data-to="${c.id}" data-on="${on ? 1 : 0}">${on ? t("已添加") : t("添加", { $ctx: "按钮：添加到这个活动或专题" })}</button></li>`;
          }).join("") || `<li><span class="meta">${isBlock ? t("暂无可添加的活动或专题") : t("暂无可收入的专题")}</span></li>`;
          box.querySelectorAll("[data-to]").forEach((b) => {
            b.onclick = async () => {
              try { await api.connect(b.dataset.to, targetId, b.dataset.on !== "1"); draw(); } catch (e) { os.toast(e.message, true); }
            };
          });
        };
        box.querySelector("#arFind").oninput = draw;
        const go = box.querySelector("#arNewGo");
        if (go) go.onclick = async () => {
          const title = box.querySelector("#arNew").value.trim();
          if (!title) return;
          try { const id = await api.newChannel(title); await api.connect(id, targetId, true); box.querySelector("#arNew").value = ""; draw(); }
          catch (e) { os.toast(e.message, true); }
        };
        draw();
      });
  }

  /* ---------- 删除之前问一句 ---------- */
  function askDrop(id, after) {
    const w = world(), b = w.blocks.get(id);
    if (!b) return;
    const cityName = [...new Set(b.in.map((x) => { const c = w.chans.get(x.chan); return c && w.cities.get(c.kind === "event" ? c.ev.polis : c.city)?.name; }).filter(Boolean))][0] || "";
    os.sheet(`<h2>${t("删除此素材？")}</h2>
      <p class="say">${esc(cityName ? t("正文和文件将从 {city} 的服务器上删除，无法恢复；日志中保留删除记录", { city: cityName, $key: true }) : t("正文和文件将从服务器上删除，无法恢复；日志中保留删除记录", { $key: true }))}</p>
      <div class="links"><button class="btn danger" data-yes>${t("删除", { $ctx: "按钮：确认删除一件素材" })}</button>${b.state !== "hide" && !b.private ? `<button class="btn" data-hide>${t("仅隐藏")}</button>` : ""}<button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
      (box, close) => {
        const err = (m) => { box.querySelector("[data-err]").textContent = m; };
        box.querySelector("[data-yes]").onclick = async () => { try { await api.mark(id, "drop"); close(); after?.(); } catch (e) { err(e.message); } };
        const h = box.querySelector("[data-hide]");
        if (h) h.onclick = async () => { try { await api.mark(id, "hide"); close(); } catch (e) { err(e.message); } };
      });
  }

  /* ---------- 文件：读、验、画封面（页面上做），字节交给应用 ---------- */
  async function readDeckFile(file) {
    const type = docType(file);
    if (!type) throw new Error(t("仅支持 PDF 和 PPTX"));
    if (file.size > ATTACH_MAX) throw new Error(t("文件过大，上限为 50 MB"));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const head = String.fromCharCode(...bytes.subarray(0, 4));
    if ((type === PDF && head !== "%PDF") || (type === PPTX && head !== "PK\u0003\u0004")) throw new Error(t("无法读取此文件"));
    return { bytes, type };
  }
  async function picture(file, opts) {
    const img = await shrink(file, opts);
    return { ...bytesOf(img.src), w: img.w, h: img.h };
  }
  /* 文件第一页的字（整理照它起名）：读不出来就是空的 */
  async function firstPage(file) {
    try {
      const { bytes, type } = await readDeckFile(file);
      const d = await openDeck(bytes, type);
      try { return String((await d.text(0)) || ""); } finally { d.close?.(); }
    } catch (e) { return ""; }
  }
  async function addFile(chanId, file, priv, title, sharer) {
    const { bytes, type } = await readDeckFile(file);
    const d = await openDeck(bytes, type).catch(() => { throw new Error(t("无法读取此文件")); });
    let pages = 0, cover;
    try {
      pages = d.count;
      const blob = await d.cover(640);
      if (blob) cover = await picture(new File([blob], "cover.webp", { type: "image/webp" }), { max: 640, bytes: 90000, type: "image/webp" });
    } catch (x) { cover = undefined; } finally { d.close(); }
    return api.addItem(chanId, { kind: "file", title, bytes, type, name: file.name.slice(0, 120), pages, ...(cover ? { picture: cover } : {}) }, priv, sharer);
  }
  /* 上传：图片照旧；活动里 PDF、PPTX 签成文件素材；老的 .ppt 和别的格式说一句原因 */
  async function upload(chanId, file, priv = false, title = "", sharer = null) {
    if (!/^image\//.test(file.type)) {
      if (api.canFile(chanId) && docType(file)) return addFile(chanId, file, priv, title, sharer);
      throw new Error(!api.canFile(chanId) ? t("仅支持图片") : /\.ppt$/i.test(file.name) ? t("请先另存为 PPTX 或 PDF") : t("仅支持图片、PDF 和 PPTX"));
    }
    const pic = await picture(file);
    return api.addItem(chanId, { kind: "image", title: (title.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 60), name: file.name, picture: pic }, priv, sharer);
  }

  /* ---------- 添加素材的纸（add.tsx）：开着没有记在这里 ---------- */
  let adding = null;
  const openAdd = (chanId = "") => { adding = { dest: typeof chanId === "string" ? chanId : "", n: (adding?.n || 0) + 1 }; changed(); };
  const closeAdd = () => { if (adding) { adding = null; changed(); } };
  /* 卡片一个网址取一次（同一个会话里）；取不到的不记，下回再试。取到的另记一份，「添加」时不用等 */
  const cards = new Map(), cardsGot = new Map();
  const card = (url) => {
    if (!cards.has(url)) cards.set(url, api.card(url).then((x) => { if (x) cardsGot.set(url, x); else cards.delete(url); return x; }, () => { cards.delete(url); return null; }));
    return cards.get(url);
  };
  async function addItem(chanId, it, priv = false, sharer = null) {
    if (it.kind === "image" || it.kind === "file") {
      if (!it.file) throw new Error(t("无法读取此文件"));
      return upload(chanId, it.file, priv, it.title || "", sharer);
    }
    if (it.kind === "link") {
      const got = cardsGot.get(it.url) || {};
      const desc = it.desc || got.desc || "", site = it.site || got.site || "";
      const id = await api.addItem(chanId, { kind: "link", title: (it.title || "").trim().slice(0, 120) || linkParts({ url: it.url }).main, url: it.url,
        ...(desc ? { desc } : {}), ...(site ? { site } : {}), ...(it.tr ? { tr: it.tr } : {}) }, priv, sharer);
      /* 成批添加时卡片多半还在取：取回来以后补上（fillCard），不等作者去打开那一件 */
      if (!cardsGot.has(it.url) && cards.has(it.url)) cards.get(it.url).then((x) => { const b = x && world().blocks.get(id); if (b) api.fillCard(b).catch(() => {}); }, () => {});
      return id;
    }
    const s = String(it.body || it.title || "").trim();
    if (!s) throw new Error(t("请先输入内容"));
    return api.addItem(chanId, { kind: "text", title: ((it.title || "").trim() || s.split("\n")[0]).slice(0, 60), body: s }, priv, sharer);
  }
  /* 一句话添加（文字，或一个网址） */
  async function addTo(chanId, text, priv = false) {
    const s = text.trim();
    if (!s) return;
    const link = /^https?:\/\//i.test(s) && !/\s/.test(s);
    await addItem(chanId, link ? { kind: "link", url: s } : { kind: "text", body: s }, priv);
  }

  /* ---------- 设计助手：开没开按频道所在的城问（应用记着答案） ---------- */
  const cityFor = (w, chanId) => { const c = w.chans.get(chanId)?.city; if (c) return c; const h = api.here(); return h?.member ? h.id : ""; };
  const aiOn = (w, chanId) => !!api.aiPolicy(w, chanId)?.on;
  /* pol: off is the host running no AI service for this device (market/archive services.ts policy): no key to set in 大使馆, so no 前往配置 */
  const aiOff = (w, chanId) => { const p = api.aiPolicy(w, chanId); return p && !p.on ? cityOff(os, cityFor(w, chanId), "design", false) : null; };
  /* AI 整理（tidy.ts）：交给应用的设计助手；签不进记录的 arc/ask 是 V0.2 的，pol 的页面不签（os.detach 没有），整理就不交 */
  const tidyRun = (chanId, items, texts, ok) => {
    const w = world(), polis = cityFor(w, chanId || "");
    const ai = { policy: async () => api.aiPolicy(w, chanId || "") || null, design: (body) => api.design(body?.payload ?? body) };
    return tidyAsk({ os, ai, polis, lang: locale(), items, texts, ok });
  };

  /* ---------- 做成纪要：选的字和链接，交给设计助手整理成一份纪要，或者自己写，放回这个频道 ---------- */
  function minutesOf(chanId, picked) {
    const w0 = world(), c = w0.chans.get(chanId);
    const mats = picked.map((b, i) => {
      const id = "m" + (i + 1);
      if (b.kind === "qa") return { id, kind: "text", name: t("现场提问"), text: b.done ? t("{q}（▲ {n}，已答）", { q: b.body, n: b.ups }) : t("{q}（▲ {n}）", { q: b.body, n: b.ups }) };
      if (b.kind === "link") return { id, kind: "link", url: b.url, title: b.title };
      /* 图、图文稿、录音不交 */
      return b.kind === "image" || b.kind === "deck" || b.kind === "file" || b.kind === "audio" ? null : { id, kind: "text", name: b.title, text: b.body.slice(0, 60000) };
    }).filter(Boolean);
    const e = c?.kind === "event" ? c.ev : null;
    const polis = cityFor(w0, chanId);
    const payload = { v: 1, mode: "minutes", wish: "", themes: [], materials: mats, ...(polis ? { polis } : {}),
      ...(e ? { event: { title: e.title, when: whenOf(e), place: e.place, host: os.name(e.host), about: e.about.slice(0, 1000) } } : {}) };
    return api.design(payload);
  }
  function makeMinutes(chanId, ids) {
    const w0 = world(), c = w0.chans.get(chanId), picked = ids.map((id) => w0.blocks.get(id)).filter(Boolean);
    if (!c) return os.toast(t("请先添加到活动或专题"), true);
    const priv = picked.some((b) => b.private);
    const on = aiOn(w0, chanId) && !priv;
    os.sheet(`<div class="mm"><div class="mp-top"><h2>${t("纪要")}</h2><span class="mp-st" data-st></span></div>
      <input class="field" data-f="title" placeholder="${esc(t("标题"))}" aria-label="${esc(t("标题"))}" maxlength="60" autocomplete="off">
      <textarea class="field mm-body" data-f="body" rows="14" aria-label="${esc(t("纪要"))}"></textarea>
      <div class="mp-act">${on ? `<button class="btn" data-ai>${t("重新排版")}</button>` : ""}<button class="btn primary" data-put${on ? " disabled" : ""}>${c.kind === "event" ? t("添加到本场活动") : t("添加到此专题")}</button></div>
      ${on ? `<p class="meta">${t("素材将发送至 DeepSeek", { $key: true })}</p>` : offHtml(aiOff(w0, chanId))}<p class="say bad" data-err></p></div>`,
      (box, close) => {
        const $ = (q) => box.querySelector(q), err = (x) => { $("[data-err]").textContent = x; };
        const go = async () => {
          if (!on) return err(t("设计助手未启用"));
          $("[data-ai]").disabled = true; $("[data-put]").disabled = true; err("");
          $("[data-st]").textContent = t("正在排版…"); $("[data-st]").className = "mp-st busy";
          try {
            const got = await minutesOf(chanId, picked);
            $('[data-f="title"]').value = String(got?.title || t("纪要")).slice(0, 60);
            $('[data-f="body"]').value = String(got?.text || "").slice(0, 20000);
            $("[data-st]").textContent = t("排版完成"); $("[data-st]").className = "mp-st ok";
            $("[data-put]").disabled = false;
          } catch (x) { err(x.message); $("[data-st]").textContent = ""; }
          $("[data-ai]").disabled = false;
        };
        if (on) $("[data-ai]").onclick = go;
        $("[data-put]").onclick = async () => {
          const title = $('[data-f="title"]').value.trim() || t("纪要"), body = $('[data-f="body"]').value.trim();
          if (!body) return err(t("纪要内容为空"));
          try { await api.addItem(chanId, { kind: "text", title: title.slice(0, 60), body, from: picked.map((b) => b.id) }, priv); close(); } catch (x) { err(x.message); }
        };
        if (on) go();
      });
  }

  /* ---------- 做成海报 ---------- */
  const makePoster = (chanId, ids) => run(import("./poster-sheet.js").then((m) => m.makePoster({ os, api, world, aiOn, aiOff, cityFor, upload }, chanId, ids)));

  /* ---------- 分享者 ---------- */
  const sharerName = (s) => (s?.by ? os.name(s.by) : s?.who || "");
  const named = (ids) => ids.map((id) => ({ id, name: os.name(id) })).sort((a, b) => (b.id === me()) - (a.id === me()) || a.name.localeCompare(b.name, locale()));

  /* ---------- 图文稿、录音：录音读录制的记录（api.tapeOf，播放器按 CID 取每段文件）；pol 没有图文稿的翻页、补转写和译文，这几样是空的 ---------- */
  const docLabel = (b) => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");
  const deckDur = (b) => { const f = api.flipFor(b, world()); return f ? f.end - f.flips[0][0] : 0; };
  const openDeckOf = async (b) => {
    const f = b.files?.[0];
    if (!f) throw new Error("no file");
    const bytes = await api.readFile(f.file);
    if (!bytes) throw new Error(t("无法预览此文件"));
    return openDeck(bytes, f.type);
  };
  const deckOf = (b, w) => ({ tp: b.take ? api.tapeOf(b.take, w) : null, flip: null, secs: [], missing: [], joins: [] });
  const nothing = () => {};

  return {
    /* The shell's os, for showing a file by its CID (pic.tsx, useFile) */
    os,
    get me() { return api.me; },
    get pref() { return api.pref; },
    setPref: (k, v) => api.setPref(k, v),
    world, here: () => api.here(), canAdd: api.canAdd, canTalk: api.canTalk, look: nothing,
    canAddSome: api.canAddSome, seen: api.seen, canMark: api.canMark, mark: api.mark, askDrop, localOnly: api.localOnly,
    tapeOf: api.tapeOf, fileUrl: () => "", fix: async () => {}, rename: nothing, asksIn: () => [], chaptersOf: () => [],
    fillOf: () => ({ on: false, todo: 0 }), fill: async () => {},
    trOn: () => false, trFixOn: () => false, trOf: () => null, trPending: () => [], trLangOf: () => "", setTrLang: nothing,
    translate: async () => {}, fixTr: async () => {}, pickTr: nothing,
    canDeck: api.canDeck, askDeck: nothing, flipFor: api.flipFor, deckOf, decksOf: api.decksOf, openDeckOf, deckDur, canFile: api.canFile, docLabel,
    saveFlip: api.saveFlip, versionsOf: (b, w) => api.versionsOf(b, w).map((f) => ({ ...f, name: os.name(f.by) })), takeEdit: () => false,
    askChannel, connect, addTo, upload, fillCard: (b) => api.fillCard(b).catch(() => {}), makePoster, makeMinutes,
    aiOn, aiOff,
    openAdd, closeAdd, adding: () => adding, dests: api.dests, have: api.have, card, addItem,
    sharerName, people: (w, chanId) => named(api.people(w, chanId)), peopleOf: (w, b) => named(api.peopleOf(w, b)), canShare: api.canShare,
    tidyOn: api.tidyOn, tidyRun, firstPage,
    onChange: (fn) => { changes.add(fn); const off = api.watch(fn); return () => { changes.delete(fn); off(); }; },
    setStatus: api.setStatus, edit: api.edit, comment: api.comment,
    /* 一个人的简介：pol 还没有人的资料卡 */
    bioOf: () => "",
  };
}

