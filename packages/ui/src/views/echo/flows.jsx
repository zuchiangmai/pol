/* 回声's page-side half of V0.2's index.js (sibian-os src/apps/echo/index.js): what it did with the page rather than with
   records. The app (market/echo) hands over the records' side as `api`; this adds what needs the page, under the same
   names V0.2's view calls: keyCheck (the city's keys, os.city.key), shareCard (draws the card on a canvas, card.js,
   loaded when first used) and go. Then it draws V0.2's view (view.jsx) as it was.
   V0.2's links are its addresses (/echo/e/…, /events/…); V0.2's shell followed them inside the page. Here a click on one
   goes through os.go, the same way; links out (target, download, other origins) are left to the browser. */
import { createElement, useCallback, useMemo } from "react";
import { shownHost } from "../../v02/lib/address.js";
import { keyStop } from "../../v02/lib/city-off.js";
import { domain } from "../../v02/lib/i18n.js";
import { hueOf } from "./lib/ev.js";
import { keysNeeded } from "./plan.js";
import { EchoView } from "./view.jsx";

const t = domain("echo");

/* The api V0.2's view was handed: the app's, and the page's three. Built on the app's api, so its getters (me, pref) stay live */
export function pageApi(os, api) {
  const page = Object.create(api);
  /* 动手之前看一眼要用的几把钥匙：余额已用完、密钥无效的不开始，说是哪一把；余额较低的照常，给协调者一句 */
  page.keyCheck = (cid, sources) => keyStop(os, cid, keysNeeded(sources));
  /* 分享卡：画成一张 1080×1350 的图（card.js，用到才加载） */
  page.shareCard = async (e, m) => {
    const { shareCard: draw } = await import("./card.js");
    const age = api.dayOf(Date.now(), e);
    return draw({ e, m, city: os.city.get(e.polis), hue: hueOf(e), mark: age >= 30 ? "" : t("截至第 {n} 天", { n: Math.max(0, age) }), domain: shownHost() });
  };
  page.go = (to) => os.go(to);
  return page;
}

/* A click on one of V0.2's own addresses: the path without its first slash, or null when the browser should have it */
export function addressOf(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const a = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!a || a.hasAttribute("download") || (a.getAttribute("target") || "") !== "") return null;
  const href = a.getAttribute("href") || "";
  return href.startsWith("/") && !href.startsWith("//") ? href.slice(1) : null;
}

export function EchoPage({ os, api, sub, renderSlot }) {
  const given = useMemo(() => pageApi(os, api), [os, api]);
  const follow = useCallback((event) => {
    const to = addressOf(event);
    if (to === null) return;
    event.preventDefault();
    os.go(to);
  }, [os]);
  return createElement("div", { style: { display: "contents" }, onClick: follow },
    createElement(EchoView, { os, api: given, sub, renderSlot }));
}
