/* What V0.2's curate put into other apps' pages (src/apps/curate/index.js, os.fill), kept as it was: on an event's page
   (events.curate), one line for those who may review its city; on 大使馆's today (embassy.today), how many events wait.
   Each is given the host page's props (`sub`: the event, or the city) and the app's desk (market/curate) as `api`. */
import { createElement as h, useEffect } from "react";
import { useTick } from "../../v02/lib/live.jsx";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { over } from "./lib/ev.js";
import "./curate.css";

const t = domain("curate");

/* The desk reads when asked: a fill may be the first of 策展's views on the page */
function useDesk(os, api) {
  useEffect(() => { api.load(); }, [api]);
  return useTick(os, ["ev/*"], { also: [api.onChange] });
}

/* 活动页侧栏「属于」下面：能审这座城的人多一行「去审」「在策展里看」 */
export function EventLinks({ os, sub, api }) {
  useDesk(os, api);
  const e = api.world().get(sub), c = e?.polis ? api.pick(e.polis) : null;
  if (!e || e.trash || !c || c.id !== e.polis || e.scope === "link" || !api.reviews(c)) return null;
  const href = "/curate/" + c.id + "/" + (e.review === "wait" ? "inbox" : e.review === "no" ? "returned" : "calendar") + "/" + e.id;
  return h("p", { className: "cu-evlinks" },
    h("a", { className: "link", href }, e.review === "wait" ? t("审核", { $ctx: "链接：去策展里审这一场" }) : t("在策展中查看", { $ctx: "链接：去策展里看这一场" })));
}

/* 大使馆今天「要处理」：这座城有几场等审 */
export function TodayRow({ os, sub, api }) {
  useDesk(os, api);
  const c = api.pick(sub);
  if (!c || c.id !== sub || !api.reviews(c)) return null;
  const list = api.cityEvents(c).filter((e) => e.review === "wait");
  if (!list.length) return null;
  const ahead = list.filter((e) => !over(e)), next = ahead.length ? Math.min(...ahead.map((e) => e.start)) : 0;
  return h("div", { className: "cu-today slot-row" },
    h("span", { className: "cu-today-i", "aria-hidden": "true", dangerouslySetInnerHTML: { __html: ICON } }),
    h("span", { className: "grow" }, h("b", null, t("{n} 场活动待审核", { n: list.length })), next ? h("span", { className: "m" }, t("最近一场 {date}", { date: fmt.date(next) })) : null),
    h("a", { className: "cu-b sm primary", href: "/curate/" + c.id + "/inbox" }, t("前往策展", { $ctx: "按钮：去策展应用里审等着的活动" })));
}

/* 策展的小图标（画框）：大使馆今天那一行用 */
const ICON = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="13" rx="1.5"/><path d="M4 15l4.5-4 3.5 3 2.5-2 5.5 4"/><circle cx="15.5" cy="9" r="1.5"/></svg>';
