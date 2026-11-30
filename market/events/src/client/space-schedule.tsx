import type { CityHold, CitySpace } from "@pol/app-kit";
import type { ReactNode } from "react";
import { buildDaySchedule, type SpaceConflictInfo, type SpaceTranslate, spaceRuleHint } from "./lib/space.ts";

export function SpaceSchedulePanel({
  t,
  space,
  holds,
  startMs,
  endMs,
  tz,
  ignoreEventRef,
  conflict,
}: {
  readonly t: SpaceTranslate;
  readonly space: CitySpace | undefined;
  readonly holds: readonly CityHold[];
  readonly startMs: number;
  readonly endMs?: number | null;
  readonly tz: string;
  readonly ignoreEventRef?: string;
  readonly conflict?: SpaceConflictInfo;
}): ReactNode {
  const schedule = buildDaySchedule(space, holds, startMs, endMs, tz, ignoreEventRef);
  if (!space || !schedule) return null;
  const rule = spaceRuleHint(t, space);

  return (
    <div className="ev-space-panel" aria-live="polite">
      <div className="ev-space-panel-head">
        <span className="ev-space-panel-name">
          {space.name} · {schedule.day}
        </span>
        <span className="ev-space-panel-stat">
          {schedule.items.length > 0 ? t("当日 {n} 条占用", { n: schedule.items.length }) : t("当日空闲")}
        </span>
      </div>
      {rule ? <p className="ev-space-rule">{rule}</p> : null}
      <div className="ev-space-bar" role="presentation">
        {schedule.items.map((item) => (
          <span
            key={item.id}
            className={`ev-space-seg ${item.conflicting ? "bad" : item.pending ? "wait" : "busy"}`}
            style={{ left: `${item.leftPct}%`, width: `${item.widthPct}%` }}
            title={item.timeText}
          />
        ))}
        {schedule.pick ? (
          <span
            className={`ev-space-seg pick${conflict ? " bad" : ""}`}
            style={{ left: `${schedule.pick.leftPct}%`, width: `${schedule.pick.widthPct}%` }}
          />
        ) : null}
      </div>
      <div className="ev-space-ticks" aria-hidden="true">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>24:00</span>
      </div>
      {schedule.items.length === 0 ? (
        <p className="ev-space-empty">{t("当日暂无其他占用")}</p>
      ) : (
        <ul className="ev-space-list">
          {schedule.items.map((item) => (
            <li key={item.id} className={`ev-space-row${item.conflicting ? " bad" : ""}`}>
              <span className="ev-space-row-t">{item.timeText}</span>
              <span className={`ev-space-tag ${item.conflicting ? "bad" : item.pending ? "wait" : "busy"}`}>
                {item.conflicting ? t("时间冲突") : item.pending ? t("待审核") : t("已占用")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
