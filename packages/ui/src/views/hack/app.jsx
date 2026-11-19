/* 黑客松's three views, as V0.2's index.js put them on the page (sibian-os src/apps/hack/index.js):
   - HackPage: the app's own pages, /hack/<event>…, V0.2's HackView;
   - SlotView: its part of an event page (the place "events.hack"): open, the hackathon; not open, a coordinator who is
     not the host gets 设为黑客松 on the event's public face;
   - PrepView: its line on the host's checklist on an event page (the place "events.prep").
   Each is handed market/hack's api; the page-side flows are added here (flows.js). An event page gives the two places
   `sub`, the event's id, and `face`, which face of the event it shows. */
import { createElement as h, useEffect, useMemo, useRef } from "react";
import { useTick } from "../../v02/lib/live.jsx";
import { domain } from "../../v02/lib/i18n.js";
import { HackSlot, HackView } from "./view.jsx";
import { followLinks, withFlows } from "./flows.js";
import "./hack.css";

const t = domain("hack");
const NEXT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

/* The api with the page's flows, and V0.2's links followed inside the box this draws in */
function useApi(os, api) {
  return useMemo(() => withFlows(os, api), [os, api]);
}
function Links({ os, children }) {
  const box = useRef(null);
  useEffect(() => (box.current ? followLinks(os, box.current) : undefined), [os]);
  return h("div", { ref: box, style: { display: "contents" } }, children);
}

export function HackPage({ os, api, sub }) {
  const full = useApi(os, api);
  return h(Links, { os }, h(HackView, { os, api: full, sub }));
}

/* 活动页上一节：开了才画；没开时，能开的人（不是主办的协调者）在公开页上多一个「设为黑客松」 */
export function SlotView(props) {
  const { os, api, sub } = props;
  const full = useApi(os, api);
  useTick(os, ["ev/*", "hack/*", "hold/*"], { also: [api.onChange] });
  const e = api.world().get(sub);
  if (!e) return null;
  const x = api.state(e);
  if (x.on) return h(Links, { os }, h(HackSlot, { ...props, api: full }));
  if (props.face === "public" && e.host !== api.me && api.runs(e))
    return h(Links, { os }, h("p", { className: "hk-enable" }, h("a", { className: "link", href: "/hack/" + e.id + "/setup" }, t("设为黑客松"))));
  return null;
}

/* 筹备单的一行（主办）：没开是「黑客松」，开了写几个项目；点了去设置 */
export function PrepView({ os, api, sub }) {
  useTick(os, ["ev/*", "hack/*"], { also: [api.onChange] });
  const e = api.world().get(sub);
  if (!e || !api.runs(e)) return null;
  const x = api.state(e);
  return h(Links, { os }, h("a", { className: "ev-check-r" + (x.on ? " ok" : ""), href: "/hack/" + e.id + "/setup" },
    h("i", { "aria-hidden": "true", dangerouslySetInnerHTML: { __html: x.on ? '<svg viewBox="0 0 16 16"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2"/></svg>' : "" } }),
    h("span", { className: "grow" }, t("黑客松")),
    h("span", { className: "m" }, x.on ? t("{n} 个项目", { n: x.projects.length }) : t("未开启")),
    h("span", { "aria-hidden": "true", dangerouslySetInnerHTML: { __html: NEXT } })));
}
