/* 做成海报（V0.2 的 index.js 的 makePoster，原样搬来）：选几件素材，排一张竖版海报，放回这个频道。
   排版在页面上（lib/poster.js 画在 canvas 上）；「重新排版」交给应用的设计助手；放回去的那张图经应用存成一件图片素材。 */
import { esc } from "../../v02/lib/ui.js";
import { offHtml } from "../../v02/lib/city-off.js";
import { shrink } from "../../v02/lib/image.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { linkParts } from "./lib/arc.js";
import { zoneOk } from "./lib/ev.js";
import { cleanPoster, draftPoster, drawPoster, posterCatalog, posterThemes } from "./lib/poster.js";

const t = domain("archive");
const whenOf = (e) => fmt.dateTime(e.start, { month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit", timeZone: zoneOk(e.tz) ? e.tz : undefined });
const small = (src, max = 256) => new Promise((ok) => {
  const i = new Image();
  i.onload = () => { const k = Math.min(1, max / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement("canvas");
    c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k); c.getContext("2d").drawImage(i, 0, 0, c.width, c.height); ok(c.toDataURL("image/jpeg", 0.7)); };
  i.onerror = () => ok("");
  i.src = src;
});
function bytesOf(src) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/.exec(src || "");
  if (!m) throw new Error(t("无法读取此文件"));
  const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  return { bytes: Uint8Array.from(raw, (c) => c.charCodeAt(0)), type: m[1] };
}

/* pol's: the pictures picked are shown by their CIDs (os.file); their addresses are had first and let go with the sheet */
export async function makePoster(args, chanId, ids) {
  const w0 = args.world(), shown = new Map();
  await Promise.all(ids.map((id) => w0.blocks.get(id)).filter((b) => b && b.kind === "image" && b.pic).map(async (b) => {
    const got = await args.os.file(b.pic, b.picType || undefined).catch(() => undefined);
    if (got) shown.set(b.id, got);
  }));
  return posterSheet(args, chanId, ids, w0, shown);
}

function posterSheet({ os, api, aiOn, aiOff, cityFor }, chanId, ids, w0, shown) {
  const c = w0.chans.get(chanId), city = (c?.city && w0.cities.get(c.city)) || null;
  const picked = ids.map((id) => w0.blocks.get(id)).filter(Boolean);
  const srcOf = (id) => shown.get(id)?.url || "";
  /* 用了不公开的素材：不交给设计助手，做出来的也不公开 */
  const priv = picked.some((b) => b.private);
  const on = aiOn(w0, chanId) && !priv, vision = !!api.aiPolicy(w0, chanId)?.vision;
  let p = draftPoster(w0, chanId, ids, { cityName: city?.name || "", hostName: c ? c.byName || os.name(c.by) : "" });
  const mini = (b) => (b.kind === "image" && srcOf(b.id)
    ? `<button type="button" class="mp-s pic" data-pic="${b.id}" aria-label="${esc(t("使用此图"))}"><img src="${esc(srcOf(b.id))}" alt=""></button>`
    : `<span class="mp-s"><span>${esc(b.kind === "link" ? linkParts(b).main : b.body || b.title)}</span></span>`);
  os.sheet(`<div class="mp"><div class="mp-prev"><canvas class="mp-cv" width="1080" height="1350" role="img" aria-label="${esc(t("海报"))}"></canvas></div>
    <div class="mp-side">
      <div class="mp-top"><h2>${t("海报")}</h2><span class="mp-st" data-st></span></div>
      <h3 class="mp-h">${t("版式")}</h3>
      <div class="mp-themes">${posterThemes().map((th) => `<button type="button" class="mp-th" data-th="${th.id}" style="--bg:${th.bg};--ink:${th.ink};--ac:${th.accent}"><i>Aa</i><span>${esc(th.name)}</span></button>`).join("")}</div>
      <div class="mp-fields">
        <input class="field" data-f="kicker" placeholder="${esc(t("小标题"))}" aria-label="${esc(t("小标题"))}" maxlength="20" autocomplete="off">
        <textarea class="field" data-f="title" rows="2" placeholder="${esc(t("大标题"))}" aria-label="${esc(t("大标题"))}" maxlength="40"></textarea>
        <textarea class="field" data-f="lines" rows="2" placeholder="${esc(t("时间、地点，每行一条"))}" aria-label="${esc(t("正文行"))}"></textarea>
        <input class="field" data-f="foot" placeholder="${esc(t("底部文字"))}" aria-label="${esc(t("底部文字"))}" maxlength="24" autocomplete="off">
      </div>
      <h3 class="mp-h">${t("所用素材 {n} 件", { n: picked.length })}</h3><div class="mp-srcs">${picked.map(mini).join("")}</div>
      <div class="mp-act">${on ? `<button class="btn" data-ai>${t("重新排版")}</button>` : ""}<button class="btn" data-png>PNG</button><button class="btn primary" data-put>${c?.kind === "event" ? t("添加到本场活动") : t("添加到此专题")}</button></div>
      ${on ? `<p class="meta">${t("素材将发送至 DeepSeek", { $key: true })}</p>` : offHtml(aiOff(w0, chanId))}<p class="say bad" data-err></p>
    </div></div>`,
    (box, close) => {
      const cv = box.querySelector(".mp-cv"), $ = (q) => box.querySelector(q), err = (x) => { $("[data-err]").textContent = x; };
      let busy = 0, again = false;
      /* 改一个字就重画；上一次还没画完就等它画完再画一次 */
      const draw = async () => {
        if (busy) { again = true; return; }
        busy = 1;
        try { await drawPoster(cv, p, srcOf(p.photo)); } finally { busy = 0; if (again) { again = false; draw(); } }
      };
      const show = () => {
        for (const k of ["kicker", "title", "foot"]) $(`[data-f="${k}"]`).value = p[k];
        $('[data-f="lines"]').value = p.lines.join("\n");
        box.querySelectorAll("[data-th]").forEach((b) => b.classList.toggle("on", b.dataset.th === p.theme));
        box.querySelectorAll("[data-pic]").forEach((b) => b.classList.toggle("on", b.dataset.pic === p.photo));
        draw();
      };
      box.querySelectorAll("[data-f]").forEach((f) => { f.oninput = () => {
        const k = f.dataset.f;
        p = { ...p, [k]: k === "lines" ? f.value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 3) : f.value };
        draw();
      }; });
      box.querySelectorAll("[data-th]").forEach((b) => { b.onclick = () => { p = { ...p, theme: b.dataset.th }; show(); }; });
      box.querySelectorAll("[data-pic]").forEach((b) => { b.onclick = () => { p = { ...p, photo: p.photo === b.dataset.pic ? "" : b.dataset.pic }; show(); }; });
      show();

      const aiB = box.querySelector("[data-ai]");
      if (aiB) aiB.onclick = async () => {
        aiB.disabled = true; err(""); $("[data-st]").textContent = t("正在排版…"); $("[data-st]").className = "mp-st busy";
        try {
          const mats = await Promise.all(picked.map(async (b, i) => {
            const id = "m" + (i + 1);
            if (b.kind === "image") return { id, kind: "image", name: b.title, w: b.w, h: b.h, ...(vision ? { thumb: await small(srcOf(b.id)) } : {}) };
            return b.kind === "link" ? { id, kind: "link", url: b.url, title: b.title } : { id, kind: "text", name: b.title, text: b.body.slice(0, 4000) };
          }));
          const e = c?.kind === "event" ? c.ev : null;
          const polis = cityFor(w0, chanId);
          const payload = { v: 1, mode: "poster", wish: "", themes: posterCatalog(), materials: mats, ...(polis ? { polis } : {}),
            ...(e ? { event: { title: e.title, when: whenOf(e), place: e.place, city: city?.name || "", host: os.name(e.host), about: e.about.slice(0, 1000) } } : {}) };
          const got = await api.design(payload);
          p = cleanPoster(got, { photos: new Map(mats.filter((m) => m.kind === "image").map((m, i) => [m.id, picked.filter((b) => b.kind === "image")[i].id])), fallback: p });
          show();
          $("[data-st]").textContent = t("排版完成"); $("[data-st]").className = "mp-st ok";
        } catch (x) { err(x.message); $("[data-st]").textContent = ""; }
        aiB.disabled = false;
      };
      $("[data-png]").onclick = async () => {
        await draw();
        const a = document.createElement("a");
        a.href = cv.toDataURL("image/png"); a.download = (p.title || t("海报")).replace(/\s+/g, "") + ".png"; a.click();
      };
      $("[data-put]").onclick = async () => {
        const b = $("[data-put]");
        b.disabled = true; err("");
        try {
          await draw();
          const blob = await new Promise((ok) => cv.toBlob(ok, "image/jpeg", 0.9));
          const img = await shrink(new File([blob], "poster.jpg", { type: "image/jpeg" }), { max: 1350, bytes: 700000 });
          await api.addItem(chanId, { kind: "image", title: t("海报 · {title}", { title: p.title.replace(/\n/g, "") }).slice(0, 60),
            picture: { ...bytesOf(img.src), w: img.w, h: img.h }, from: picked.map((m) => m.id) }, priv);
          close();
        } catch (x) { err(x.message); b.disabled = false; }
      };
      return () => { for (const got of shown.values()) got.release(); };
    });
}
