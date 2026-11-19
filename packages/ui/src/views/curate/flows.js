/* pol: the page-side half of V0.2's src/apps/curate/index.js, kept as it was: the sheets (驳回、撤回 with a reason; 删除;
   换城), copying an event's link, the role's name. The records half (folding the events, signing reviews, host lists,
   takings-off and places) is the app's desk (market/curate/src/desk.ts), handed in as `desk`. curateApi puts the two
   together into the api V0.2's view.jsx was written against; CuratePage hands it to the view. */
import { createElement as h, useMemo } from "react";
import { esc, cityMark } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";
import { publicUrl } from "../../v02/lib/address.js";
import { CurateView } from "./view.jsx";
import { WHY_MAX } from "./lib/ev.js";

const t = domain("curate");
const PLACES_MAX = 30;

export function curateApi(os, desk) {
  /* 驳回（通过了的就是撤回）：可以写一句为什么，这座城的人和主办都看得到；一次几场就共用这一句。
     签好了给回 true，没签就关上了给回 false：界面据此跳到下一场 */
  const sendBack = (c, list) => new Promise((done) => {
    const e = list[0], off = e.review === "ok", one = list.length === 1, title = e.title || t("本场活动");
    const head = off ? (one ? t("撤回「{title}」", { title }) : t("撤回 {n} 场活动", { n: list.length })) : one ? t("驳回「{title}」", { title }) : t("驳回 {n} 场活动", { n: list.length });
    os.sheet(`<h2 class="cu-sheet-t">${esc(head)}</h2>
      <textarea class="field" data-why rows="3" maxlength="${WHY_MAX}" placeholder="${t("理由（选填）")}" aria-label="${t("理由")}" style="font-family:inherit"></textarea>
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${off ? t("撤回", { $ctx: "按钮：把通过了的活动从城的日历上撤下来" }) : t("驳回", { $ctx: "按钮：不让这一场进城的日历" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${esc(t("发送至本城和主办", { $key: true }))}</p><p class="say bad" data-err></p>`,
    (box, close) => {
      const yes = box.querySelector("[data-yes]");
      yes.onclick = async () => {
        if (yes.disabled) return;
        yes.disabled = true;
        try {
          await desk.decline(c, list, box.querySelector("[data-why]").value.trim().slice(0, WHY_MAX));
          done(true);
          close();
        } catch (err) { yes.disabled = false; box.querySelector("[data-err]").textContent = err.message; }
      };
      box.querySelector("[data-why]").focus();
      return () => done(false);
    });
  });
  /* 抽屉顶上「复制链接」：活动的公开网址（同活动应用的 linkOf） */
  const copyLink = async (e) => {
    try { await navigator.clipboard.writeText(publicUrl("/events/" + e.id)); os.toast(t("已复制")); } catch (err) { os.toast(t("复制失败"), true); }
  };

  /* 删除、恢复：删了的各个应用都看不到，只在「已删除」里；恢复就回到删之前的样子 */
  const bin = (c, e, on, series = false) => desk.bin(c, e, on, series);
  const trash = (c, e) => {
    const rest = desk.laterInSeries(c, e);
    os.sheet(`<h2 class="cu-sheet-t">${esc(t("删除「{title}」？", { title: e.title || t("本场活动") }))}</h2>
      ${rest.length ? `<label class="cu-check"><input type="checkbox" data-rest checked> ${esc(t("同系列之后的 {n} 场一并删除", { n: rest.length }))}</label>` : ""}
      ${e.src ? `<p class="meta">${esc(t("不再自动收入，可在「已删除」中恢复"))}</p>` : ""}
      <div class="links" style="margin-top:12px"><button class="btn danger" data-yes>${t("删除", { $ctx: "按钮：删除这一场活动，各个应用都不再显示，可以在「已删除」里恢复" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${esc(t("发送至本城和主办", { $key: true }))}</p><p class="say bad" data-err></p>`,
    (box, close) => {
      const yes = box.querySelector("[data-yes]");
      yes.onclick = async () => {
        if (yes.disabled) return;
        yes.disabled = true;
        try {
          const all = !!box.querySelector("[data-rest]")?.checked;
          await bin(c, e, true, all);
          for (const x of all ? rest : []) await bin(c, x, true);
          close();
        } catch (err) { yes.disabled = false; box.querySelector("[data-err]").textContent = err.message; }
      };
    });
  };
  const restore = (c, e) => bin(c, e, false);

  /* 常用地点：满了在这里先说一句，用这个应用的语言 */
  async function addPlace(c, name) {
    if (String(name || "").trim() && !c.places.includes(String(name).trim()) && c.places.length >= PLACES_MAX) throw new Error(t("常用地点最多 {n} 个", { n: PLACES_MAX }));
    return desk.addPlace(c, name);
  }

  /* 换城：我能审的每一座 */
  const roleName = (c) => (os.city.role(desk.me, c.id) === "coord" ? t("协调者") : t("策展人"));
  const waiting = (c, w) => desk.cityEvents(c, w).filter((e) => e.review === "wait").length;
  const citySheet = (current) => {
    const w = desk.world();
    os.sheet(`<h2>${t("你策展的城")}</h2><ul class="plain cu-people">${desk.mine().map((c) => `<li><a href="/curate/${c.id}" data-close class="cu-person${c.id === current ? " on" : ""}">${cityMark(c, 36)}<span class="grow"><b>${esc(c.name)}</b><span>${esc(roleName(c))}</span></span>${waiting(c, w) ? `<i class="cu-badge">${waiting(c, w)}</i>` : ""}</a></li>`).join("")}</ul>`);
  };

  return {
    get me() { return desk.me; },
    settled: () => desk.settled(),
    mine: () => desk.mine(),
    reviews: (c, who, at) => desk.reviews(c, who, at),
    world: () => desk.world(),
    cityEvents: (c, w) => desk.cityEvents(c, w),
    binned: (c, w) => desk.binned(c, w),
    pass: async (c, list) => { if (!list.length) return; await desk.pass(c, list); },
    sendBack, copyLink, trash, restore,
    setHosts: (c, e, hosts) => desk.setHosts(c, e, hosts),
    addPlace,
    removePlace: (c, name) => desk.removePlace(c, name),
    coverOf: (e) => desk.coverOf(e),
    citySheet, roleName,
    logOf: (c, w) => desk.logOf(c, w),
    online: () => desk.online(),
    onChange: (fn) => desk.onChange(fn),
    pick: (id) => desk.pick(id),
    follow: (c) => desk.follow(c),
  };
}

/* The page: the view as V0.2 drew it, given the api it was written against. Reads again when it opens. */
export function CuratePage({ os, api, sub, renderSlot }) {
  const full = useMemo(() => { api.load(); return curateApi(os, api); }, [os, api]);
  return h(CurateView, { os, api: full, sub, renderSlot });
}
