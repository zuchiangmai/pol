// `@pol-market/echo`'s public ripple block mounted into `events.echo` on `/events/<ref>`.
// Visible to everyone once the event has started (or earlier if ripples exist or viewer is host/coordinator):
// shows in-city & outward ripple counts, top confirmed external links, an inline link submission bar
// for residents, and seed/triage/report shortcuts for hosts and coordinators. In a closed city (zumind 0184)
// the ripples stay, and the link bar and the seed/triage shortcuts give way to one line that says why.

import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { BlockProps } from "./face.ts";
import { InlineLinkAdder, MetricChips, PlatformPill } from "./parts.tsx";
import "./echo.css";

export function EchoBlock({ useEcho, useCity, addLink, sub, toast, t }: BlockProps): ReactNode {
  const report = useEcho((s) => (sub ? s.reports.get(sub) : undefined));
  const viewerRole = useEcho((s) => s.viewerRole);
  const closed = useCity((c) => c.closed !== undefined);

  if (!report || report.event.state === "cancelled") return null;

  const { event, turnout, city, confirmed, outward } = report;
  const hasAnySignal = turnout.came > 0 || city.total > 0 || confirmed.length > 0 || outward.unsure > 0;
  if (!event.started && !report.canManage && !hasAnySignal) return null;
  // Links, seeds and verdicts are records signed to the city: none in a closed one.
  const canManage = report.canManage && !closed;

  const topLinks = confirmed.filter((m) => m.role !== "own").slice(0, 3);
  const canAdd = viewerRole !== "visitor";
  const encodedId = encodeURIComponent(event.id);

  return (
    <section className="ec-slot">
      <div className="ec-slot-head">
        <h4 className="ev-sec">{t("回声")}</h4>
        <div className="ec-slot-actions">
          {canManage && outward.unsure > 0 ? (
            <a className="ec-tag warn" href={`/echo/e/${encodedId}/check`}>
              {t("待确认 {n}", { n: outward.unsure })}
            </a>
          ) : null}
          {canManage ? (
            <a className="ec-link-subtle" href={`/echo/e/${encodedId}/seed`}>
              {t("传播种子")}
            </a>
          ) : null}
          <a className="ec-link-subtle" href={`/echo/e/${encodedId}`}>
            {canManage ? t("完整复盘 ›") : t("查看回声 ›")}
          </a>
        </div>
      </div>

      <div className="ec-ripple-box">
        <div className="ec-pills">
          {turnout.came > 0 ? (
            <span className="ec-pill">
              <b>{fmt.number(turnout.came)}</b> {t("到场")}
            </span>
          ) : null}
          {city.live.questions > 0 ? (
            <a className="ec-pill link" href={`/live/${encodedId}`}>
              <b>{fmt.number(city.live.questions)}</b> {t("现场提问")}
            </a>
          ) : null}
          {city.tape.takes > 0 ? (
            <span className="ec-pill">
              <b>{fmt.number(city.tape.takes)}</b> {t("段录音")}
            </span>
          ) : null}
          {city.archive.materials > 0 ? (
            <a className="ec-pill link" href="/archive">
              <b>{fmt.number(city.archive.materials)}</b> {t("件档案")}
            </a>
          ) : null}
          {city.garden.essays.length > 0 ? (
            <span className="ec-pill">
              <b>{fmt.number(city.garden.essays.length)}</b> {t("篇花园长文")}
            </span>
          ) : null}
          <a className="ec-pill link" href={`/echo/e/${encodedId}`}>
            <b>{fmt.number(outward.mentions)}</b> {t("城外独立提及")}
          </a>
        </div>

        {topLinks.length > 0 ? (
          <ul className="ec-slot-links">
            {topLinks.map((m) => (
              <li key={m.key} className="ec-slot-link-row">
                <PlatformPill pf={m.pf} />
                <a href={m.url} target="_blank" rel="noreferrer" className="ec-slot-link-title">
                  {m.title || m.quote || m.author || m.url}
                </a>
                {m.author ? <span className="ec-muted">@{m.author}</span> : null}
                <MetricChips m={m} t={t} />
              </li>
            ))}
          </ul>
        ) : !event.started && !closed ? (
          <p className="ec-muted-line">{t("活动开始前可预先配置话题标签、讲者账号与报名外链。")}</p>
        ) : null}

        {closed ? (
          <p className="ec-muted-line">{t("这座城已关闭，不能再更改这场活动的回声。")}</p>
        ) : canAdd ? (
          <InlineLinkAdder eventId={event.id} canConfirmImmediately={canManage} addLink={addLink} toast={toast} t={t} />
        ) : (
          <p className="ec-muted-line">{t("本城居民登录后可随手补充相关讨论链接。")}</p>
        )}
      </div>
    </section>
  );
}
