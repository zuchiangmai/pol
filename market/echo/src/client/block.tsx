// 回声's block on an event's page (the place "events.echo", left by 活动), as
// V0.2 filled it: once the event is over, a coordinator of its city sees a
// small theatre, how often it was mentioned and engaged with outside the city,
// how many checked in (or its date), and how many echoes wait to be confirmed;
// it opens the event in 回声. Anyone else, or before the event ends, sees
// nothing. The owner gives `sub`, the event's ref.

import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { BlockProps } from "./face.ts";
import { mdLabel, over, wall } from "./lib/ev.ts";
import { GEO } from "./lib/theatre.ts";
import { Theatre } from "./parts.tsx";
import "./echo.css";

export function EchoBlock({ useEcho, sub, t }: BlockProps): ReactNode {
  const e = useEcho((s) => (sub ? s.events.find((x) => x.id === sub) : undefined));
  const m = useEcho((s) => (sub ? s.theatres.get(sub) : undefined));
  const steward = useEcho((s) => s.steward && s.city?.id === e?.polis);
  // Over: ended by its host or by the clock, and not cancelled.
  if (!e || !m || !steward || e.state === "cancelled" || !(e.state === "ended" || over(e))) return null;
  const line = m.heard
    ? [t("提及 {n}", { n: fmt.number(m.sum.items) }), t("互动 {n}", { n: fmt.number(m.sum.eng) })].join(" · ")
    : t("网上未统计");
  return (
    <section className="ec-slot">
      <h4 className="ev-sec">{t("回声")}</h4>
      <a className="ec-card" href={`/echo/e/${e.id}`}>
        <span className="ec-card-th">
          <Theatre m={m} g={GEO.mini} />
        </span>
        <span className="ec-card-t">
          <b>{line}</b>
          <span>{m.seats.came ? t("签到人数 {n}", { n: m.seats.came }) : mdLabel(wall(e.start, e.tz))}</span>
        </span>
        {m.sum.unsure ? <span className="ec-tag warn">{t("待确认 {n}", { n: m.sum.unsure })}</span> : null}
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </a>
    </section>
  );
}
