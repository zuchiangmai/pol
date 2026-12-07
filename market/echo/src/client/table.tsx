import { recordCodeMap, recordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { EchoEventReport, EchoPeriodKey, EchoPeriodSummary, EchoSortKey } from "../model.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import type { T } from "./page.tsx";
import { pctText, Sparkline7d } from "./parts.tsx";

export function PeriodPulseBar({
  period,
  summary,
  onSelectPeriod,
  t,
}: {
  readonly period: EchoPeriodKey;
  readonly summary: EchoPeriodSummary;
  readonly onSelectPeriod: (p: EchoPeriodKey) => void;
  readonly t: T;
}): ReactNode {
  const periods: { key: EchoPeriodKey; label: string }[] = [
    { key: "30d", label: t("Last 30 days") },
    { key: "90d", label: t("Last 90 days") },
    { key: "all", label: t("All Time") },
  ];

  return (
    <section className="ec-pulse">
      <div className="ec-pulse-head">
        <div className="ec-seg" role="tablist" aria-label={t("Period")}>
          {periods.map((p) => (
            <button
              key={p.key}
              type="button"
              role="tab"
              aria-selected={period === p.key}
              className={`ec-seg-btn${period === p.key ? " on" : ""}`}
              onClick={() => onSelectPeriod(p.key)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ec-kpi-grid">
        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Events held")}</span>
          <strong className="ec-kpi-val">{fmt.number(summary.eventsCount)}</strong>
          <span className="ec-kpi-sub">
            {t("{rate} resident-hosted ({n} events)", {
              rate: pctText(summary.selfHostedRate),
              n: summary.selfHostedCount,
            })}
          </span>
        </div>

        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Total check-ins")}</span>
          <strong className="ec-kpi-val">{fmt.number(summary.totalCame)}</strong>
          <span className="ec-kpi-sub">{t("{n} sign-ups in total", { n: fmt.number(summary.totalRegistered) })}</span>
        </div>

        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Share kept on record")}</span>
          <strong className="ec-kpi-val">{pctText(summary.retainedRate)}</strong>
          <span className="ec-kpi-sub">{t("{n} events with recordings, archive items or essays", { n: summary.retainedCount })}</span>
        </div>

        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Independent mentions outside the city")}</span>
          <strong className="ec-kpi-val">{fmt.number(summary.externalMentions)}</strong>
          <span className="ec-kpi-sub">
            {t("{n} independent authors, each counted once across events", { n: fmt.number(summary.externalAuthors) })}
          </span>
        </div>
      </div>
    </section>
  );
}

export function EchoTable({
  reports,
  codes,
  sort,
  onSort,
  showPending,
  t,
}: {
  readonly reports: readonly EchoEventReport[];
  readonly codes?: ReadonlyMap<string, string>;
  readonly sort: EchoSortKey;
  readonly onSort: (k: EchoSortKey) => void;
  readonly showPending: boolean;
  readonly t: T;
}): ReactNode {
  const sorted = [...reports].sort((a, b) => {
    if (sort === "came") return b.turnout.came - a.turnout.came || b.event.start - a.event.start;
    if (sort === "city") return b.city.total - a.city.total || b.event.start - a.event.start;
    if (sort === "out") return b.outward.mentions7d - a.outward.mentions7d || b.event.start - a.event.start;
    return b.event.start - a.event.start;
  });

  const maxSpark = Math.max(1, ...sorted.flatMap((r) => r.outward.spark7d));

  if (sorted.length === 0) {
    return <p className="ec-empty">{t("No started events match this filter.")}</p>;
  }

  const cols: { key: EchoSortKey; label: string }[] = [
    { key: "start", label: t("Date") },
    { key: "came", label: t("Checked in and signed up") },
    { key: "city", label: t("Kept in the city") },
    { key: "out", label: t("Mentions · day 7") },
  ];

  return (
    <div className="ec-table-wrap">
      <div className="ec-sort-bar">
        <span className="ec-muted">{t("Sort:")}</span>
        {cols.map((c) => (
          <button key={c.key} type="button" className={`ec-chip${sort === c.key ? " on" : ""}`} onClick={() => onSort(c.key)}>
            {c.label}
          </button>
        ))}
      </div>

      <table className="ec-table">
        <thead>
          <tr>
            <th>{t("Event", { $ctx: "calendar event column" })}</th>
            <th className="num">{t("Checked in and signed up")}</th>
            <th className="num">{t("Kept in the city")}</th>
            <th>{t("7-day pace")}</th>
            <th className="num">{t("Outside the city · day 7")}</th>
            <th className="num">{t("Outside the city now")}</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const slug = recordSlug(r.event.id, r.event.title, codes ?? recordCodeMap(sorted.map((x) => x.event.id)));
            return (
              <tr key={r.event.id}>
                <td>
                  <div className="ec-row-main">
                    <a className="ec-row-title" href={`/echo/e/${slug}`}>
                      {r.event.title || t("No name")}
                    </a>
                    <div className="ec-row-meta">
                      <span>{mdLabel(wall(r.event.start, r.event.tz))}</span>
                      {r.seed.cat ? <span className="ec-cat-pill">{r.seed.cat}</span> : null}
                      {r.event.selfHosted ? <span className="ec-self-pill">{t("By residents")}</span> : null}
                      {showPending && r.outward.unsure > 0 ? (
                        <a className="ec-tag warn" href={`/echo/e/${slug}/check`}>
                          {t("{n} to confirm", { n: r.outward.unsure })}
                        </a>
                      ) : null}
                    </div>
                  </div>
                </td>
                <td className="num">
                  <b>{fmt.number(r.turnout.came)}</b>
                  <span className="ec-muted"> / {fmt.number(r.turnout.registered)}</span>
                </td>
                <td className="num">
                  <b>{fmt.number(r.city.total)}</b>
                  {r.city.retained ? <span className="ec-dot-ok" title={t("Kept on record")} /> : null}
                </td>
                <td>
                  <Sparkline7d bins={r.outward.spark7d} maxScale={maxSpark} />
                </td>
                <td className="num">
                  <b>{fmt.number(r.outward.mentions7d)}</b>
                  {r.ageDays < 7 ? (
                    <span className="ec-incomplete-mark" title={t("Not yet 7 days")}>
                      *
                    </span>
                  ) : null}
                </td>
                <td className="num">
                  <span>{fmt.number(r.outward.mentions)}</span>
                  {r.outward.eng > 0 ? <span className="ec-muted"> · {fmt.number(r.outward.eng)}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
