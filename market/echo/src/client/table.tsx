// City-wide period pulse cards (`近 30 天` / `近 90 天` / `全部`) and sortable
// cross-event comparison table with shared-scale `T+7d` sparklines.

import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { EchoEventReport, EchoPeriodKey, EchoPeriodSummary, EchoSortKey } from "../model.ts";
import type { T } from "./face.ts";
import { mdLabel, wall } from "./lib/ev.ts";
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
    { key: "30d", label: t("近 30 天") },
    { key: "90d", label: t("近 90 天") },
    { key: "all", label: t("全部周期") },
  ];

  return (
    <section className="ec-pulse">
      <div className="ec-pulse-head">
        <div className="ec-seg" role="tablist" aria-label={t("统计周期")}>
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
          <span className="ec-kpi-label">{t("已开展活动")}</span>
          <strong className="ec-kpi-val">{fmt.number(summary.eventsCount)}</strong>
          <span className="ec-kpi-sub">
            {t("居民自发主办 {rate}（{n} 场）", {
              rate: pctText(summary.selfHostedRate),
              n: summary.selfHostedCount,
            })}
          </span>
        </div>

        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("累计到场签到")}</span>
          <strong className="ec-kpi-val">{fmt.number(summary.totalCame)}</strong>
          <span className="ec-kpi-sub">{t("累计报名 {n} 人次", { n: fmt.number(summary.totalRegistered) })}</span>
        </div>

        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("内容留档率")}</span>
          <strong className="ec-kpi-val">{pctText(summary.retainedRate)}</strong>
          <span className="ec-kpi-sub">{t("{n} 场留有录音、档案或长文", { n: summary.retainedCount })}</span>
        </div>

        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("城外独立提及")}</span>
          <strong className="ec-kpi-val">{fmt.number(summary.externalMentions)}</strong>
          <span className="ec-kpi-sub">{t("{n} 位独立作者跨场去重", { n: fmt.number(summary.externalAuthors) })}</span>
        </div>
      </div>
    </section>
  );
}

export function EchoTable({
  reports,
  sort,
  onSort,
  showPending,
  t,
}: {
  readonly reports: readonly EchoEventReport[];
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

  // Shared Y scale across all visible sparklines so heights compare honestly across rows.
  const maxSpark = Math.max(1, ...sorted.flatMap((r) => r.outward.spark7d));

  if (sorted.length === 0) {
    return <p className="ec-empty">{t("当前筛选下暂无已开始的活动。")}</p>;
  }

  const cols: { key: EchoSortKey; label: string }[] = [
    { key: "start", label: t("日期") },
    { key: "came", label: t("签到 / 报名") },
    { key: "city", label: t("城内沉淀") },
    { key: "out", label: t("T+7d 提及") },
  ];

  return (
    <div className="ec-table-wrap">
      <div className="ec-sort-bar">
        <span className="ec-muted">{t("排序：")}</span>
        {cols.map((c) => (
          <button key={c.key} type="button" className={`ec-chip${sort === c.key ? " on" : ""}`} onClick={() => onSort(c.key)}>
            {c.label}
          </button>
        ))}
      </div>

      <table className="ec-table">
        <thead>
          <tr>
            <th>{t("活动")}</th>
            <th className="num">{t("签到 / 报名")}</th>
            <th className="num">{t("城内沉淀")}</th>
            <th>{t("7日节奏")}</th>
            <th className="num">{t("T+7d 城外")}</th>
            <th className="num">{t("当前城外")}</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const encoded = encodeURIComponent(r.event.id);
            return (
              <tr key={r.event.id}>
                <td>
                  <div className="ec-row-main">
                    <a className="ec-row-title" href={`/echo/e/${encoded}`}>
                      {r.event.title || t("未命名")}
                    </a>
                    <div className="ec-row-meta">
                      <span>{mdLabel(wall(r.event.start, r.event.tz))}</span>
                      {r.seed.cat ? <span className="ec-cat-pill">{r.seed.cat}</span> : null}
                      {r.event.selfHosted ? <span className="ec-self-pill">{t("居民自发")}</span> : null}
                      {showPending && r.outward.unsure > 0 ? (
                        <a className="ec-tag warn" href={`/echo/e/${encoded}/check`}>
                          {t("待确认 {n}", { n: r.outward.unsure })}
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
                  {r.city.retained ? <span className="ec-dot-ok" title={t("已留档")} /> : null}
                </td>
                <td>
                  <Sparkline7d bins={r.outward.spark7d} maxScale={maxSpark} />
                </td>
                <td className="num">
                  <b>{fmt.number(r.outward.mentions7d)}</b>
                  {r.ageDays < 7 ? (
                    <span className="ec-incomplete-mark" title={t("未满 7 天")}>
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
