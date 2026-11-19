/* 回声's page-side half of V0.2's index.js (sibian-os src/apps/echo/index.js): what it did with the page rather than with
   records. The app (market/echo) hands over the records' side as `api`; this adds what needs the page, under the same
   names V0.2's view calls: keyCheck (the city's keys, os.city.key), shareCard (draws the card on a canvas, card.js,
   loaded when first used), go, and dayOf in the event's own time zone (V0.2's lib/echo.js: the app's compartment has
   no zone database). Then it draws V0.2's view (view.jsx) as it was. Its links are V0.2's addresses (/echo/e/…,
   /events/…), which the shell follows. */
import { createElement, useMemo } from "react";
import { shownHost } from "../../v02/lib/address.js";
import { keyStop } from "../../v02/lib/city-off.js";
import { domain } from "../../v02/lib/i18n.js";
import { hueOf } from "./lib/ev.js";
import { dayOf } from "./lib/echo.js";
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
    const age = dayOf(Date.now(), e);
    return draw({ e, m, city: os.city.get(e.polis), hue: hueOf(e), mark: age >= 30 ? "" : t("截至第 {n} 天", { n: Math.max(0, age) }), domain: shownHost() });
  };
  page.go = (to) => os.go(to);
  /* 第几天按活动的时区算（活动开始那天是第 0 天） */
  page.dayOf = (at, e) => dayOf(at, e);
  return page;
}

export function EchoPage({ os, api, sub, renderSlot }) {
  const given = useMemo(() => pageApi(os, api), [os, api]);
  return createElement(EchoView, { os, api: given, sub, renderSlot });
}
