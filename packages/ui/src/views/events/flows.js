/* 活动的视图这一侧（V0.2 index.js 里画纸、碰 DOM 的那一半，原样搬来）：邀请、加到日历、封面、换样式、挑人、团队、纪念章、讲者、扫码。
   纸里的 HTML、按钮、文案照 V0.2；记录的事交给应用（api：market/events，形状在 @pol/app-kit/views/events）。
   withFlows(os, api) 给回视图要的那一份（types.ts 的 EventsApi）：应用交来的读法和动作，加上这些纸。
   pol 没有的（V0.2 os.circle 的友人、os.scratch、os.account 的门票和徽章凭证、画图的 AI）：入口照旧，
   用到时由应用那一侧的方法抛出说得清的错，界面弹出来。 */
import { download, esc, openLink, qr, scan, sigil } from "../../v02/lib/ui.js";
import { keepsake } from "../../v02/lib/stamp.js";
import { domain } from "../../v02/lib/i18n.js";
import { publicUrl } from "../../v02/lib/address.js";
import { shrink } from "../../v02/lib/image.js";
import {
  GUESTS_MAX,
  CREW_MAX,
  HOUR,
  MODS_MAX,
  MOTIFS,
  TINTS,
  hueOf,
  ics as icsOf,
  inCity,
  isHost,
  listed,
  matchNames,
  motifOf,
  namedHost,
  pickable,
  randomStyle,
  wall,
} from "./lib/ev.js";
import { SHORT_ID, shortlist, twins } from "./people.ts";

const t = domain("events");

/* 二维码装不下就给一段字，复制过去也一样 */
async function codeBlock(code) {
  try { return `<div class="qr big">${await qr(code)}</div>`; } catch (e) { return `<pre class="dump" tabindex="0">${esc(code)}</pre>`; }
}
const copyTo = (os, box, text) => {
  const b = box.querySelector("[data-copy]");
  if (b) b.onclick = async () => { try { await navigator.clipboard.writeText(text); os.toast(t("已复制")); } catch (e) { os.toast(t("复制失败"), true); } };
};
/* pol: as V0.2, a picked picture is made small in the page first (lib/image.js); its bytes go to the app, which keeps them (ctx.files) */
const pictureOf = async (file) => {
  if (!/^image\//.test(file.type)) throw new Error(t("仅支持图片"));
  const img = await shrink(file);
  const [head, data] = img.src.split(",");
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { name: file.name, type: /^data:([^;,]+)/.exec(head)?.[1] || "image/jpeg", bytes };
};

export function withFlows(os, api) {
  const me = () => api.me;
  const world = () => api.world();
  const here = () => os.city.now();
  const cityOf = (e) => (e.polis ? os.city.get(e.polis) : null);
  const ofCity = (e, c) => inCity(e, c) && (e.scope === "public" || (e.scope === "polis" && c.member));
  const shown = (e) => listed(e) && e.scope === "public";
  const involved = (e) => namedHost(e, me()) || e.crew.includes(me()) || e.people.has(me());
  const edit = (e, body) => api.edit(e, body);

  /* 流程单上加一段：接在最后一段半小时后（没有就从开始算），加完滚到议程那里 */
  async function addSegment(e) {
    const last = e.agenda[e.agenda.length - 1];
    await edit(e, { agenda: [...e.agenda, { at: last ? last.at + HOUR / 2 : e.start, title: "", who: "" }] });
    setTimeout(() => document.getElementById("ev-agenda")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  /* 封面那张纸：从本机选一张图上传，或者挑这一场频道里已有的图（pics，新建页还没有频道），有封面的能移除。
     给回 { file }、{ id }（"" 是移除），关掉是 null */
  const coverSheet = (pics, on, has) => new Promise((done) => {
    let got = null;
    os.sheet(`<h2>${t("封面")}</h2>
      <div class="ev-cov-up"><button type="button" class="btn primary" data-up>${t("选择图片")}</button><input type="file" accept="image/*" data-file hidden></div>
      ${pics.length ? `<h4 class="ev-cov-h">${t("或从档案馆里挑一张")}</h4><div class="ev-covers">${pics.map((b) => `<button type="button" class="ev-cov${b.id === on ? " on" : ""}" data-id="${esc(b.id)}" aria-label="${esc(b.title || t("图片"))}"><img src="${esc(b.src)}" alt=""></button>`).join("")}</div>` : ""}
      <div class="links" style="margin-top:14px">${has ? `<button class="link" data-none>${t("移除封面")}</button>` : ""}<button class="link" data-close>${t("关闭")}</button></div>`,
      (box, close) => {
        const pick = (x) => { got = x; close(); };
        const f = box.querySelector("[data-file]");
        box.querySelector("[data-up]").onclick = () => f.click();
        f.onchange = () => { if (f.files?.[0]) pick({ file: f.files[0] }); };
        box.querySelectorAll("[data-id]").forEach((b) => { b.onclick = () => pick({ id: b.dataset.id }); });
        const none = box.querySelector("[data-none]");
        if (none) none.onclick = () => pick({ id: "" });
        return () => done(got);
      });
  });
  async function pickCover(e) {
    /* 封面谁都看得到：档案馆里这一场的图（pol: the app lists them by CID; each is shown by the address os.file gives, let go when the sheet closes） */
    const list = await api.covers(e).catch(() => []);
    const shown = await Promise.all(list.map((b) => os.file(b.id, b.type).catch(() => undefined)));
    const pics = list.map((b, i) => ({ id: b.id, title: b.title, src: shown[i]?.url || "" })).filter((b) => b.src);
    let got;
    try { got = await coverSheet(pics, e.cover, !!e.cover); } finally { for (const x of shown) x?.release(); }
    if (got?.file) await api.uploadCover(e, await pictureOf(got.file));
    else if (got && got.id !== e.cover) await edit(e, { cover: got.id });
  }

  /* 样式那张纸（换样式）：上面一张大的预览，下面八种底色（lib/ev.js 的 TINTS）、六种花纹（MOTIFS），「随机」两样一起换，点「确定」才算。
     有封面图时海报照旧显示图片。cur 是现在的 { tint, motif, h }（h：没选底色时照指纹算的色相）；给回 { tint, motif }，关掉是 null */
  const TINT_NAMES = () => ({ wine: t("酒红"), brick: t("砖红"), amber: t("琥珀"), olive: t("橄榄绿"), pine: t("松绿"), teal: t("青绿"), ocean: t("海蓝"), plum: t("紫", { $ctx: "海报底色的名字" }) });
  const MOTIF_NAMES = () => ({ rings: t("圆环"), stripes: t("条纹"), dots: t("点阵"), grid: t("网格"), waves: t("波浪"), colonnade: t("柱廊") });
  const styleSheet = (cur, cover) => new Promise((done) => {
    let got = null, tint = cur.tint || "", motif = cur.motif || "rings";
    const tints = TINT_NAMES(), motifs = MOTIF_NAMES();
    const h = () => (tint ? TINTS[tint] : cur.h);
    os.sheet(`<h2>${t("换样式")}</h2>
      <span class="ev-poster ev-style-prev" data-prev aria-hidden="true"></span>
      <h4 class="ev-style-h">${t("底色")}</h4>
      <div class="ev-tints">${Object.keys(TINTS).map((k) => `<button type="button" class="ev-tint" data-k="${k}" style="--h:${TINTS[k]}" aria-label="${esc(tints[k])}" title="${esc(tints[k])}"></button>`).join("")}</div>
      <h4 class="ev-style-h">${t("花纹")}</h4>
      <div class="ev-motifs">${MOTIFS.map((m) => `<button type="button" class="ev-motif" data-m="${m}"><span class="ev-poster" data-motif="${m}" aria-hidden="true"></span><span>${esc(motifs[m])}</span></button>`).join("")}</div>
      ${cover ? `<p class="meta">${t("已有封面图时，海报显示图片")}</p>` : ""}
      <div class="links" style="margin-top:14px"><button class="btn primary" data-ok>${t("确定")}</button><button class="btn" data-dice>${t("随机", { $ctx: "按钮：随机换一套海报的底色和花纹" })}</button><button class="link" data-close>${t("关闭")}</button></div>`,
      (box, close) => {
        const draw = () => {
          const prev = box.querySelector("[data-prev]");
          prev.style.setProperty("--h", String(h()));
          prev.dataset.motif = motif;
          box.querySelectorAll("[data-k]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.k === tint)));
          box.querySelectorAll("[data-m]").forEach((b) => { b.setAttribute("aria-pressed", String(b.dataset.m === motif)); b.querySelector(".ev-poster").style.setProperty("--h", String(h())); });
        };
        box.querySelectorAll("[data-k]").forEach((b) => { b.onclick = () => { tint = b.dataset.k; draw(); }; });
        box.querySelectorAll("[data-m]").forEach((b) => { b.onclick = () => { motif = b.dataset.m; draw(); }; });
        box.querySelector("[data-dice]").onclick = () => { ({ tint, motif } = randomStyle()); draw(); };
        box.querySelector("[data-ok]").onclick = () => { got = { tint, motif }; close(); };
        draw();
        return () => done(got);
      });
  });
  async function pickStyle(e) {
    const got = await styleSheet({ tint: e.tint, motif: motifOf(e), h: hueOf(e) }, !!api.coverOf(e));
    if (!got) return;
    const body = { ...(got.tint && got.tint !== e.tint ? { tint: got.tint } : {}), ...(got.motif !== motifOf(e) ? { motif: got.motif } : {}) };
    if (Object.keys(body).length) await edit(e, body);
  }

  /* 挑人的纸上：重名的人名字后面带灰的身份号前几位；只列了前 30 个时（people.ts 的 shortlist）底下一行灰字 */
  const idTag = (same, who) => (same.has(who) ? `<span class="ev-id">${esc(who.slice(0, SHORT_ID))}</span>` : "");
  const moreRow = (more) => (more ? `<li class="ev-more"><span class="meta">${t("继续输入名字查找更多")}</span></li>` : "");
  const seatsOf = (city) => (city ? os.city.seats(city.id).map((s) => s.key) : []);
  /* 记录员、报名的人从报了名、签了到的人、这座城的居民里挑（pol：还没有友人、待领签证）；记录员最多 8 个。
     报名：主办把人加进名单（guests），自己报了名的只标一个「已报名」 */
  function pickPeople(e0, key) {
    const crew = key === "crew", going = key === "guests", max = crew ? CREW_MAX : going ? GUESTS_MAX : MODS_MAX;
    const head = crew ? t("记录员") : going ? t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" }) : t("主持");
    /* 报名多一块批量加：贴一串名字，找得到的一次加进去，找不到的列出来 */
    const bulk = going ? `<div class="ev-bulkadd"><textarea class="field" data-names rows="2" placeholder="${t("批量添加：多个名字用逗号隔开")}" aria-label="${t("批量添加")}"></textarea>
      <button class="btn primary" data-add>${t("添加")}</button></div><div class="ev-bulkadd-res" data-res hidden></div>` : "";
    os.sheet(`<h2>${head}</h2>${bulk}<input class="field" data-q type="search" placeholder="${t("搜索名字或账号")}" autocomplete="off" aria-label="${t("搜索名字或账号")}">
      <ul class="plain ev-crew" data-list></ul><div class="links" style="margin-top:12px"><button class="link" data-close>${t("完成")}</button></div>`,
      (box) => {
        const q = box.querySelector("[data-q]");
        const listOf = (e) => (going ? e.guests.filter((who) => e.going.has(who)) : e[key]);
        const pool = (e) => {
          const city = cityOf(e), mine = listOf(e), seats = seatsOf(city);
          return [...new Set([...mine, ...e.here.keys(), ...e.going.keys(), ...seats, ...(city ? os.city.members(city.id) : [])])]
            .filter((who) => pickable(e, who, { city, seats, mine, going }));
        };
        const draw = () => {
          const e = world().get(e0.id);
          if (!e) return;
          const mine = listOf(e), seats = seatsOf(cityOf(e));
          const want = q.value.trim();
          const { list: people, more } = shortlist(pool(e), { want, on: (who) => (going ? e.going.has(who) : mine.includes(who)), nameOf: (who) => os.name(who) });
          const same = twins(people, (who) => os.name(who));
          const seatTag = (who) => (seats.includes(who) ? `<span class="ev-tag">${t("待领取", { $ctx: "议程上的人：给 TA 办的待领签证还没人领" })}</span>` : "");
          box.querySelector("[data-list]").innerHTML = people.map((who) => {
            const on = going ? e.going.has(who) : mine.includes(who), full = !on && mine.length >= max;
            /* 自己报的名，主办不替 TA 退 */
            const self = going && on && !mine.includes(who);
            const btn = self ? `<span class="ev-tag ok">${t("已报名")}</span>`
              : `<button class="${on ? "link" : "btn primary"}" data-who="${esc(who)}"${full ? " disabled" : ""}>${on ? t("移除", { $ctx: "按钮：不再让这个人当记录员" }) : crew ? t("设为记录员") : going ? t("代为报名") : t("设为主持")}</button>`;
            return `<li><span class="row">${sigil(os.who(who), 24)}${esc(os.name(who))}${idTag(same, who)}${seatTag(who)}</span>${btn}</li>`;
          }).join("") + moreRow(more) || `<li><span class="meta">${want ? t("未找到") : t("暂无可选的人")}</span></li>`;
          box.querySelectorAll("[data-who]").forEach((b) => {
            b.onclick = async () => {
              const e = world().get(e0.id), who = b.dataset.who, list = listOf(e);
              try { await edit(e, { [key]: list.includes(who) ? list.filter((x) => x !== who) : [...list, who] }); draw(); } catch (x) { os.toast(x.message, true); }
            };
          });
        };
        q.oninput = draw;
        const addBtn = box.querySelector("[data-add]");
        if (addBtn) addBtn.onclick = async () => {
          const e = world().get(e0.id), list = listOf(e), area = box.querySelector("[data-names]");
          const { add, miss } = matchNames(area.value, pool(e), (who) => os.name(who), e.going, max - list.length);
          if (!add.length && !miss.length) return;
          addBtn.disabled = true;
          try {
            if (add.length) await edit(e, { guests: [...list, ...add] });
            area.value = "";
            const WHY = { none: t("未找到"), many: t("重名，请在下面单独添加"), in: t("已报名"), full: t("名单已满") };
            const res = box.querySelector("[data-res]");
            res.hidden = false;
            res.innerHTML = `<p><b>${t("已添加 {n} 人", { n: add.length })}</b>${miss.length ? " · " + t("{n} 人未添加", { n: miss.length }) : ""}</p>`
              + (miss.length ? `<ul class="plain">${miss.map((m) => `<li><span>${esc(m.name)}</span><span class="m">${WHY[m.why]}</span></li>`).join("")}</ul>` : "");
            draw();
          } catch (x) { os.toast(x.message, true); } finally { addBtn.disabled = false; }
        };
        draw();
        return api.onChange(draw);
      });
  }

  /* 团队一张纸：主持、记录员都在这里挑。每个人一行，两个开关（主持、记录员）；也是已在团队里的在前、最多列 30 个 */
  function pickTeam(e0) {
    os.sheet(`<h2>${t("团队")}</h2><input class="field" data-q type="search" placeholder="${t("搜索名字或账号")}" autocomplete="off" aria-label="${t("搜索名字或账号")}">
      <ul class="plain ev-crew ev-team" data-list></ul><p class="meta" data-n></p><div class="links" style="margin-top:12px"><button class="link" data-close>${t("完成")}</button></div>`,
      (box) => {
        const q = box.querySelector("[data-q]");
        const draw = () => {
          const e = world().get(e0.id);
          if (!e) return;
          const city = cityOf(e), seats = seatsOf(city);
          const want = q.value.trim();
          const pool = [...new Set([...e.mods, ...e.crew, ...e.here.keys(), ...e.going.keys(), ...seats, ...(city ? os.city.members(city.id) : [])])]
            .filter((who) => !isHost(e, who) && (!city || city.members.has(who) || seats.includes(who) || e.mods.includes(who) || e.crew.includes(who)));
          const { list: people, more } = shortlist(pool, { want, on: (who) => e.mods.includes(who) || e.crew.includes(who), nameOf: (who) => os.name(who) });
          const same = twins(people, (who) => os.name(who));
          const seatTag = (who) => (seats.includes(who) ? `<span class="ev-tag">${t("待领取", { $ctx: "议程上的人：给 TA 办的待领签证还没人领" })}</span>` : "");
          const sw = (who, key, on, full, label) => `<button type="button" class="ev-sw${on ? " on" : ""}" data-who="${esc(who)}" data-key="${key}" aria-pressed="${on}"${full && !on ? " disabled" : ""}>${label}</button>`;
          box.querySelector("[data-list]").innerHTML = people.map((who) => `<li><span class="row">${sigil(os.who(who), 24)}<span>${esc(os.name(who))}</span>${idTag(same, who)}${seatTag(who)}</span>
            <span class="ev-sws">${sw(who, "mods", e.mods.includes(who), e.mods.length >= MODS_MAX, t("主持", { $ctx: "小标记：我在这一场的角色" }))}${sw(who, "crew", e.crew.includes(who), e.crew.length >= CREW_MAX, t("记录", { $ctx: "小标记：我在这一场的角色" }))}</span></li>`).join("") + moreRow(more)
            || `<li><span class="meta">${want ? t("未找到") : t("暂无可选的人")}</span></li>`;
          box.querySelector("[data-n]").textContent = [e.mods.length ? t("主持 {n} 人", { n: e.mods.length }) : "", e.crew.length ? t("记录员 {n} 人", { n: e.crew.length }) : ""].filter(Boolean).join(" · ");
          box.querySelectorAll("[data-who]").forEach((b) => {
            b.onclick = async () => {
              const e = world().get(e0.id), who = b.dataset.who, key = b.dataset.key, list = e[key];
              try { await edit(e, { [key]: list.includes(who) ? list.filter((x) => x !== who) : [...list, who] }); draw(); } catch (x) { os.toast(x.message, true); }
            };
          });
        };
        q.oninput = draw;
        draw();
      });
  }

  /* 纪念章：写一句想要什么，一轮画四枚，挑一枚；再画一轮，前几轮的也还在。
     pol：画图要城的 AI（还没有），按「绘制四枚」时应用那一侧说明原因，写在纸上 */
  function drawMedal(e0) {
    os.sheet(`<h2>${t("纪念章")}</h2>
      <textarea class="field ev-ta" data-wish rows="3" maxlength="600" placeholder="${t("画面描述，例如：海边的灯塔，蓝色与橙色")}" aria-label="${t("画面描述")}"></textarea>
      <div class="links ev-md-go"><button class="btn primary" data-go>${t("绘制四枚")}</button><span class="meta" data-st></span></div>
      <div class="ev-md-grid" data-grid></div>
      <div class="links" style="margin-top:14px"><button class="btn primary" data-use hidden>${t("使用此枚")}</button>${e0.medal ? `<button class="link" data-none>${t("移除纪念章")}</button>` : ""}<button class="link" data-close>${t("关闭")}</button></div>
      <p class="say bad" data-err></p><p class="meta" data-low></p>`,
      (box, close) => {
        const $ = (q) => box.querySelector(q), err = (x) => { $("[data-err]").textContent = x; };
        let picked = null;
        const grid = $("[data-grid]"), use = $("[data-use]"), made = [];
        const pick = (b) => { grid.querySelectorAll(".on").forEach((x) => x.classList.remove("on")); b.classList.add("on"); picked = made[+b.dataset.i]; use.hidden = false; };
        const put = async (m) => {
          use.disabled = true; err("");
          try {
            const e = world().get(e0.id);
            await edit(e, m ? { medal: m.src, frame: m.frame } : { medal: "" });
            close();
          } catch (x) { err(x.message); use.disabled = false; }
        };
        use.onclick = () => picked && put(picked);
        $("[data-none]")?.addEventListener("click", () => put(null));
        const go = $("[data-go]");
        go.onclick = async () => {
          const wish = $("[data-wish]").value.trim(), e = world().get(e0.id), st = $("[data-st]");
          go.disabled = true; err(""); st.textContent = t("正在绘制…");
          try {
            const got = await api.medals(e, wish);
            const city = cityOf(e), w = wall(e.start, e.tz);
            const round = got.map((src) => {
              made.push({ src, frame: "stamp" });
              return `<button type="button" class="ev-md" data-i="${made.length - 1}">${keepsake({ src, frame: "stamp", band: city?.name || "", no: w.mo + "." + w.d, size: "sm" })}</button>`;
            }).join("");
            grid.insertAdjacentHTML("afterbegin", round);
            grid.querySelectorAll(".ev-md").forEach((b) => { b.onclick = () => pick(b); });
            st.textContent = "";
            go.textContent = t("再绘制一轮");
          } catch (x) { err(x.message); st.textContent = ""; }
          go.disabled = false;
        };
      });
  }

  /* 议程上谁讲：写个名字，或者挑一个人——这座城的居民、报了名签了到的人。挑了人就记下身份号和这时的名字 */
  function pickSpeaker(e0, i) {
    const x0 = e0.agenda[i];
    if (!x0) return;
    const city = cityOf(e0), seats = seatsOf(city);
    const people = [...new Set([me(), ...(city ? os.city.members(city.id) : []), ...e0.going.keys(), ...e0.here.keys()])].filter(Boolean);
    const row = (id) => `<li><button type="button" class="ev-pick${x0.by === id ? " on" : ""}" data-id="${esc(id)}">${sigil(os.who(id), 24)}<span class="grow">${esc(os.name(id))}</span>${seats.includes(id) ? `<span class="ev-tag">${t("待领取", { $ctx: "议程上的人：给 TA 办的待领签证还没人领" })}</span>` : ""}</button></li>`;
    os.sheet(`<h2>${t("讲者")}</h2>
      <div class="ev-say"><input class="field" data-who maxlength="80" placeholder="${t("填写姓名")}" value="${esc(x0.by ? "" : x0.who)}" autocomplete="off" aria-label="${t("填写姓名")}"><button class="btn primary" data-yes>${t("使用", { $ctx: "按钮：用写下的名字当讲者" })}</button></div>
      <ul class="plain ev-picks">${[...seats, ...people].map(row).join("")}</ul>
      <div class="links" style="margin-top:12px">${x0.by || x0.who ? `<button class="link" data-none>${t("不填写", { $ctx: "按钮：这一段不写讲者" })}</button>` : ""}<button class="link" data-close>${t("取消")}</button></div>`,
      (box, close) => {
        const put = async (patch) => {
          const e = world().get(e0.id), x = e?.agenda[i];
          if (!x || x.at !== x0.at) return os.toast(t("议程已更新，请重新操作"), true);
          const { by, ...rest } = x;
          try { await edit(e, { agenda: e.agenda.map((y, j) => (j === i ? { ...rest, ...patch } : y)) }); close(); } catch (err) { os.toast(err.message, true); }
        };
        const input = box.querySelector("[data-who]"), yes = box.querySelector("[data-yes]");
        yes.onclick = () => put({ who: input.value.trim() });
        input.onkeydown = (k) => { if (k.key === "Enter") yes.click(); };
        box.querySelector("[data-none]")?.addEventListener("click", () => put({ who: "" }));
        box.querySelectorAll("[data-id]").forEach((b) => { b.onclick = () => put({ by: b.dataset.id, who: os.name(b.dataset.id) }); });
      });
  }

  const linkOf = (e) => publicUrl("/events/" + e.id);
  /* 加到日历：一个 .ics 文件，带着这一场的链接 */
  const ics = (e) => download(os, (e.title || t("本场活动")).replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) + ".ics", icsOf(e, linkOf(e)), "text/calendar");
  /* 邀请：谁都能邀人来。当面给人扫码，或者复制链接；手机上还能交给别的应用发 */
  async function invite(e) {
    const url = linkOf(e), share = typeof navigator.share === "function";
    /* 用手机自带的相机扫，会在另一个浏览器里打开，那里没有城里人的身份；在城邦里扫（活动、护照、桌面上的扫码）就还是自己 */
    os.sheet(`<h2 class="ev-sheet-t">${esc(e.title || t("邀请"))}</h2>${await codeBlock(url)}<p class="meta center">${t("居民请使用应用内的「扫码」，无需重新登录")}</p><p class="mono center">${esc(url)}</p>
      <div class="links" style="justify-content:center"><button class="btn primary" data-copy>${t("复制链接")}</button>${share ? `<button class="btn" data-share>${t("分享")}</button>` : ""}<button class="link" data-close>${t("关闭")}</button></div>`,
      (box) => {
        copyTo(os, box, url);
        box.querySelector("[data-share]")?.addEventListener("click", () => navigator.share({ title: e.title, url }).catch(() => {}));
      });
  }
  /* 章：pol 还不签 Open Badges 凭证（应用那一侧说明原因） */
  const stampCode = async (e) => { await api.badge(e); };

  /* 扫到的码：城邦的链接在这里打开；门票交给主办在签到页扫 */
  const TICKET_CODE = "os:ticket:";
  async function took(code) {
    const s = String(code).trim();
    if (openLink(os, s)) return true;
    const link = /\/events\/([^/\s?#]+~[^/\s?#]+)/.exec(s);
    if (link) { os.go("events/" + decodeURIComponent(link[1])); return true; }
    if (s.startsWith(TICKET_CODE)) return t("此码应由主办扫描");
    return t("不是活动的码");
  }

  return {
    ...api,
    get me() { return api.me; },
    get pref() { return api.pref; },
    here, cityOf, ofCity, shown, involved,
    curates: (c) => api.curates(c ? c.id : null),
    /* 建一场：新建页上传了封面图（file），先交给应用留在本机，ev/event 的封面指着它 */
    create: async (body, file) => {
      const cover = file ? await api.uploadCover(null, await pictureOf(file)) : "";
      return api.create(cover ? { ...body, cover } : body);
    },
    copy: async (e, body, file) => {
      const cover = file ? await api.uploadCover(null, await pictureOf(file)) : "";
      return api.copy(e, cover ? { ...body, cover } : body);
    },
    addSegment, pickCover, pickStyle, pickSpeaker, pickTeam, drawMedal,
    chooseCover: (has) => coverSheet([], "", has),
    chooseStyle: styleSheet,
    pickGoing: (e) => pickPeople(e, "guests"),
    pickCrew: (e) => pickPeople(e, "crew"),
    invite, ics, stampCode,
    scan: () => scan(os, t("扫码"), "", took),
  };
}
