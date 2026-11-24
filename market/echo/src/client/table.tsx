// biome-ignore-all lint/a11y/useSemanticElements: V0.2's table, kept: each row is a link to its event, which a <tr> cannot be, so the rows and cells are elements with the table's roles
// biome-ignore-all lint/a11y/useFocusableInteractive: (see above) a row is reached as the link it is; a header and a cell are not focused
//
// 回声's two tables: all events, one a row, by the mentions of day 7, the last
// row the median of these events; and the log of the echo service's calls.

import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { EchoCall, EchoTheatre } from "../model.ts";
import type { T } from "./face.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { median } from "./lib/theatre.ts";
import { markOf, pct, platformNames, Tag } from "./parts.tsx";

/** The table: one event a row, by the mentions of day 7; the last row the median of these events. */
export function Table({ shown, cat, t }: { readonly shown: readonly EchoTheatre[]; readonly cat: string; readonly t: T }): ReactNode {
  const rows = shown
    .map((m) => ({ m, s7: m.s7, a: m.seats }))
    .sort(
      (a, b) => (b.m.heard ? b.s7.items : -1) - (a.m.heard ? a.s7.items : -1) || (b.m.heard ? b.s7.eng : 0) - (a.m.heard ? a.s7.eng : 0),
    );
  const heard = rows.filter((r) => r.m.heard);
  const rated = rows.flatMap((r) => (r.a.rate === null ? [] : [r.a.rate]));
  const n = (v: number): string => fmt.number(v);
  return (
    <div className="ec-table" role="table" aria-label={t("所有活动")}>
      <div className="ec-tr head" role="row">
        <span role="columnheader">{t("活动")}</span>
        <span role="columnheader">{t("日期")}</span>
        <span role="columnheader">{t("类别")}</span>
        <span role="columnheader">{t("签到人数")}</span>
        <span role="columnheader">{t("签到率")}</span>
        <span role="columnheader" className="sort">
          {t("提及 · 第 7 天")}
        </span>
        <span role="columnheader">{t("互动 · 第 7 天")}</span>
        <span role="columnheader">{t("城内")}</span>
        <span role="columnheader" />
      </div>
      {rows.map(({ m, s7, a }) => {
        const [mark, tone] = markOf(t, m);
        return (
          <a key={m.e.id} className="ec-tr" role="row" href={`/echo/e/${m.e.id}`}>
            <b role="cell">{m.e.title}</b>
            <span role="cell">{mdLabel(wall(m.e.start, m.e.tz))}</span>
            <span role="cell">{m.cat || "—"}</span>
            <span role="cell">{n(m.seats.came)}</span>
            <span role="cell">{a.rate === null ? "—" : pct(a.rate)}</span>
            <b role="cell">{m.heard ? n(s7.items) : "—"}</b>
            <span role="cell">{m.heard ? n(s7.eng) : "—"}</span>
            <span role="cell">{n(m.sum.city)}</span>
            <span role="cell">
              <Tag tone={tone}>{mark}</Tag>
            </span>
          </a>
        );
      })}
      {rows.length > 2 ? (
        <div className="ec-tr foot" role="row">
          <span role="cell">{cat ? t("{cat} · 中位数", { cat }) : t("中位数")}</span>
          <span role="cell" />
          <span role="cell" />
          <span role="cell">{n(median(rows.map((r) => r.m.seats.came)))}</span>
          <span role="cell">{rated.length ? pct(median(rated)) : "—"}</span>
          <span role="cell">{heard.length ? n(median(heard.map((r) => r.s7.items))) : "—"}</span>
          <span role="cell">{heard.length ? n(median(heard.map((r) => r.s7.eng))) : "—"}</span>
          <span role="cell">{n(median(rows.map((r) => r.m.sum.city)))}</span>
          <span role="cell" />
        </div>
      ) : null}
    </div>
  );
}

/** Each call the echo service made, newest first, at most 120. */
export function CallLog({
  calls,
  when,
  t,
}: {
  readonly calls: readonly EchoCall[];
  readonly when: (at: number) => string;
  readonly t: T;
}): ReactNode {
  const pf = platformNames(t);
  return (
    <div className="ec-calls-b" role="table">
      {calls
        .slice()
        .reverse()
        .slice(0, 120)
        .map((x) => (
          // The calls are a log, in order: one never moves.
          <div key={`${x.at}:${x.src}:${x.code}:${x.fee}`} role="row">
            <span role="cell">{when(x.at)}</span>
            <span role="cell">{pf[x.src] || x.src}</span>
            <span role="cell">{x.code === 0 ? t("成功") : x.code === 602 || x.code === 303 ? t("额度已用完") : t("失败")}</span>
            <span role="cell">{x.fee ? `¥${fmt.number(x.fee, { maximumFractionDigits: 2 })}` : "—"}</span>
          </div>
        ))}
    </div>
  );
}
