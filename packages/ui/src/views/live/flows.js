// The page-side half of V0.2's live app (sibian-os src/apps/live/index.js): what needs a timer, the page or
// the DOM, which the app's compartment cannot have. The app hands its room (@pol/app-kit/views/live, LiveRoom);
// this adds what V0.2's view also read from its api (watch, viewOff), the 收入档案馆 sheet, and the two boxes V0.2
// filled on the event page (events.says, events.live). Sheets, words and class names are V0.2's.
import { esc } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";
import { cityOff } from "../../v02/lib/city-off.js";
import { moderates, over, moment } from "./lib/ev.js";
import { openSays, byUps, SAY_MAX } from "./lib/live.js";
import { agreed } from "./lib/live-views.ts";
import { seatsSvg } from "./seats.ts";

const t = domain("live");
/* 多久看一眼该不该问服务器（问不问、戳还是取照应用的 tick）；它说正在归纳，多久以后再取 */
const POLL = 10000, BUSY = 5000;

/** The room's readers and doers, forwarded one by one (the room may be a membrane: it is not spread or copied). */
const KEYS = ["world", "stateOf", "look", "onChange", "mine", "myAlias", "online", "placed", "say", "like", "hide", "restore",
  "seed", "collect", "aiOn", "view", "viewState", "pending", "viewOnce", "tick", "ask", "sttOn", "onAir", "captions"];

/** The api V0.2's view.jsx was written against: the app's room, and what the page adds to it. */
export function withFlows(os, room) {
  const api = { get me() { return room.me; } };
  for (const k of KEYS) api[k] = (...args) => room[k](...args);
  /* 现场开着的时候盯着（哪一页都一样）：打开先取；每十秒照应用的 tick 定戳、取还是不问；它说正在归纳，五秒后再取。
     标签页藏起来就停，回来先取一次。城的 AI 还没有（aiOn 是 false）时什么都不做。返回停下的函数 */
  api.watch = (id) => {
    let on = true, soon = 0;
    const shown = () => document.visibilityState !== "hidden";
    const settle = async (post) => {
      if (!on || !room.aiOn()) return;
      try { await room.ask(id, post); } catch (x) { return; }
      clearTimeout(soon);
      const e = room.world().get(id);
      if (on && e && room.viewState(e) === "busy") soon = setTimeout(() => { if (shown() && room.aiOn()) settle(false); }, BUSY);
    };
    const tick = () => {
      if (!on || !room.aiOn() || !shown()) return;
      const step = room.tick(id);
      if (step) settle(step === "post");
    };
    const back = () => { if (shown() && room.aiOn()) settle(false); };
    if (room.aiOn()) settle(false);
    const timer = setInterval(tick, POLL);
    document.addEventListener("visibilitychange", back);
    return () => { on = false; clearInterval(timer); clearTimeout(soon); document.removeEventListener("visibilitychange", back); };
  };
  /* 城没开观点归纳、这一场又没有观点：全场页写一行「〈城〉尚未启用观点归纳」。pol 的城还没有 AI 服务，就一直是这一行 */
  api.viewOff = (e) => {
    if (room.view(e) || (room.aiOn() && room.viewState(e) !== "off")) return null;
    try { return cityOff(os, e.polis, "views"); } catch (x) { return null; } // 城的服务还没起来：先不写这一行
  };
  return api;
}

/**
 * V0.2's links (/live/<event>, /live/<event>/all) inside `el` move within the app. The shell maps only
 * /events/… itself (packages/ui service.ts oldPath), so these are caught first, on the window.
 */
export function follow(os, el) {
  if (!el) return undefined;
  const click = (ev) => {
    const a = ev.target instanceof Element ? ev.target.closest("a[href]") : null;
    if (!a || !el.contains(a) || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const href = a.getAttribute("href") || "";
    if (!/^\/live(\/|$)/.test(href)) return;
    ev.preventDefault();
    os.go(href.slice(1));
  };
  window.addEventListener("click", click, true);
  return () => window.removeEventListener("click", click, true);
}

/* ---------- 收入档案馆：挑几条想法，成了这一场的档案（带着赞数）；有全场的观点就连它一起 ---------- */
export function collect(os, api, e) {
  const s = api.stateOf(e), list = openSays(s).sort(byUps);
  const view = api.viewOnce(e).view, p = api.placed(e, s);
  os.sheet(`<h2>${t("收入档案馆")}</h2>
    ${view ? `<ul class="plain lv-pick"><li><label><input type="checkbox" value="map" checked><span>${t("全场")}</span><span class="meta">${t("{n} 人 · {k} 种观点", { n: p.total, k: view.views.length })}</span></label></li></ul>` : ""}
    ${list.length ? `<ul class="plain lv-pick">${list.map((a) => `<li><label><input type="checkbox" value="${esc(a.id)}"${a.ups > 0 ? " checked" : ""}>
      <span>${esc(a.text)}</span><span class="meta">${t("{n} 个赞", { n: a.ups })}</span></label></li>`).join("")}</ul>` : `<p class="meta">${t("暂无想法")}</p>`}
    <div class="links" style="margin-top:14px">${list.length ? `<button class="btn primary" data-yes>${t("收入")}</button>` : ""}<button class="link" data-close>${t("取消")}</button></div>
    <p class="meta">${t("发送至本场活动", { $key: true })}</p><p class="say bad" data-err></p>`,
    (box, close) => {
      const yes = box.querySelector("[data-yes]");
      if (!yes) return;
      yes.onclick = async () => {
        const ticked = [...box.querySelectorAll("input:checked")].map((i) => i.value);
        const picked = ticked.map((id) => s.says.get(id)).filter(Boolean), map = ticked.includes("map");
        if (!picked.length && !map) { box.querySelector("[data-err]").textContent = t("至少选择一项"); return; }
        try {
          await api.collect(e, picked, map);
          close();
          os.toast(t("已收入档案馆 {n} 件", { n: picked.length + (map ? 1 : 0) }));
        } catch (x) { box.querySelector("[data-err]").textContent = x.message; }
      };
    });
}

/* ---------- 活动页上「想法」那一格：主办在会前写好几条（活动留的 events.says） ---------- */
export function fillSays(os, api, el, id) {
  const me = api.me;
  /* 架子只搭一次（输入框里写了一半的字、光标都留着），记录变了只重画列表 */
  el.innerHTML = `<div class="lv-seeds" hidden><div class="lv-seeds-h"><h4 class="ev-sec">${t("想法", { $ctx: "活动页上一格的标题：主办会前写好的几条想法" })}</h4><span data-n></span></div><ol data-list></ol>
    <form data-add><input class="field" maxlength="${SAY_MAX}" placeholder="${t("添加")}" aria-label="${t("添加想法")}" autocomplete="off"></form></div>`;
  const box = el.querySelector(".lv-seeds"), list = el.querySelector("[data-list]"), input = el.querySelector("input");
  const draw = () => {
    const e = api.world().get(id);
    box.hidden = !e || !moderates(e, me) || over(e);
    if (box.hidden) return;
    const mine = openSays(api.stateOf(e)).filter((x) => moderates(e, x.by)).sort((a, b) => a.at - b.at);
    el.querySelector("[data-n]").textContent = mine.length ? String(mine.length) : "";
    list.innerHTML = mine.map((x) => `<li><span>${esc(x.text)}</span><button type="button" aria-label="${t("移除此条")}" data-drop="${esc(x.id)}">×</button></li>`).join("");
  };
  el.querySelector("[data-add]").onsubmit = async (ev) => {
    ev.preventDefault();
    const e = api.world().get(id), text = input.value;
    if (!e || !text.trim()) return;
    input.value = "";
    try { await api.seed(e, text); } catch (x) { input.value = text; os.toast(x.message, true); }
  };
  list.onclick = (ev) => {
    const b = ev.target.closest("[data-drop]"), e = api.world().get(id);
    if (b && e) api.hide(e, b.dataset.drop).catch((x) => os.toast(x.message, true));
  };
  api.look(id);
  draw();
  /* 记录进来就重画；到了点（会前变当天、当天变之后）没有记录进来，也每分钟看一眼 */
  const offs = [api.onChange(draw), os.onBatch(["live/*", "ev/*"], draw)], tick = setInterval(draw, 60e3);
  return () => { offs.forEach((off) => off()); clearInterval(tick); };
}

/* ---------- 活动页上「回看」那一格（events.live）：结束以后，小席位、几条想法几人、共识；主办在这里收入档案馆 ---------- */
const NEXT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
export function fillRecap(os, api, el, id) {
  const me = api.me;
  let shown = "";
  const put = (html) => { if (html !== shown) { shown = html; el.innerHTML = html; el.querySelector("[data-collect]")?.addEventListener("click", () => collect(os, api, api.world().get(id))); } };
  const draw = () => {
    const e = api.world().get(id);
    if (!e || moment(e) !== "after") return put("");
    const s = api.stateOf(e), open = openSays(s);
    if (!open.length) return put("");
    const view = api.viewOnce(e).view, p = api.placed(e, s), agree = agreed(open, view);
    put(`<section class="lv-recap lv-fill"><h4 class="ev-sec">${t("现场")}</h4>
      <a class="lv-recap-c" href="/live/${esc(e.id)}/all">
        <span class="lv-recap-st">${seatsSvg(p)}</span>
        <span class="lv-recap-t"><b>${esc(t("{n} 条想法", { n: open.length }))}</b><span>${esc(t("{n} 人", { n: p.total }))}</span></span>${NEXT}</a>
      ${agree ? `<div class="lv-recap-agree"><span class="lv-lab">${t("共识")}</span><div class="lv-slip"><p dir="auto">${esc(agree.text)}</p></div></div>` : ""}
      ${moderates(e, me) ? `<div class="lv-recap-row"><button type="button" class="btn" data-collect>${t("收入档案馆")}</button></div>` : ""}</section>`);
  };
  api.look(id);
  draw();
  /* 没按「结束」、时间到了自己变成之后的，也要出来：每分钟看一眼（没变就不动页面）；观点取回来了也画一次 */
  const offs = [api.onChange(draw), os.onBatch(["live/*", "ev/*"], draw), follow(os, el)], tick = setInterval(draw, 60e3);
  return () => { offs.forEach((off) => off?.()); clearInterval(tick); };
}
