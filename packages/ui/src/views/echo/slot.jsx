/* 回声's block on an event's page (the place "events.echo"), as V0.2's index.js filled it (os.fill): once the event is
   over, a coordinator of its city sees a small theatre, how often it was mentioned and engaged with outside the city,
   how many checked in (or its date), and how many echoes wait to be confirmed; it opens the event in 回声. Anyone
   else, or before the event ends, sees nothing. The page gives `sub`, the event's ref. V0.2 loaded the city's data on
   each draw; pol's api reads everything at once, so it is asked once here, and the block redraws when it changes. */
import { useEffect } from "react";
import { useTick } from "../../v02/lib/live.jsx";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { GEO, geometry, theaterHtml } from "./draw.js";
import { mdLabel, over, wall } from "./lib/ev.js";
import "./echo.css";

const t = domain("echo");

/* V0.2's moment(e) === "after": ended by its host or by the clock, and not cancelled */
const after = (e) => e.state !== "cancelled" && (e.state === "ended" || over(e));

export function EchoEvent({ os, api, sub }) {
  useTick(os, ["ev/*", "arc/*"], { also: [api.onChange] });
  useEffect(() => {
    api.loadCity(api.here()?.id ?? "").catch(() => {});
  }, [api]);
  const e = sub ? api.find(sub) : null;
  if (!e || !api.steward(e.polis) || !after(e)) return null;
  const m = api.model(e);
  const geo = geometry(m.pts, m.seats, GEO.mini, { unheard: !m.heard });
  const line = m.heard ? [t("提及 {n}", { n: fmt.number(m.sum.items) }), t("互动 {n}", { n: fmt.number(m.sum.eng) })].join(" · ") : t("网上未统计");
  return <section className="ec-slot"><h4 className="ev-sec">{t("回声")}</h4><a className="ec-card" href={"/echo/e/" + e.id}>
    <span className="ec-card-th" dangerouslySetInnerHTML={{ __html: theaterHtml(geo) }} />
    <span className="ec-card-t"><b>{line}</b><span>{m.seats.came ? t("签到人数 {n}", { n: m.seats.came }) : mdLabel(wall(e.start, e.tz))}</span></span>
    {m.sum.unsure ? <span className="ec-tag warn">{t("待确认 {n}", { n: m.sum.unsure })}</span> : null}
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></a></section>;
}
