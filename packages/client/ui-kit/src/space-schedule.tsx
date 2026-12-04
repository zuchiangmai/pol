import "@pol/ui-theme/tokens.css";
import "./space-schedule.css";
import { buildDaySchedule, type CityHold, type CitySpace, type SpaceConflictInfo, type SpaceTranslate } from "@pol/app-kit";
import type { ReactNode } from "react";

/**
 * Daily timeline and conflict list for a city space around a proposed hold slot. `anonymous` shows only when the space
 * is taken, never the titles of what holds it; `note` is one line under the head (such as the space's booking rule).
 */
export function SpaceSchedulePanel({
  t,
  space,
  holds,
  startMs,
  endMs,
  tz,
  ignore,
  ignoreEventRef,
  conflict,
  anonymous,
  note,
}: {
  readonly t: SpaceTranslate;
  readonly space: CitySpace | undefined;
  readonly holds: readonly CityHold[];
  readonly startMs: number;
  readonly endMs?: number | null | undefined;
  readonly tz: string | number;
  readonly ignore?: string | { readonly holdId?: string; readonly eventRef?: string } | undefined;
  readonly ignoreEventRef?: string | undefined;
  readonly conflict?: Pick<SpaceConflictInfo, "timeText"> | undefined;
  readonly anonymous?: boolean | undefined;
  readonly note?: string | undefined;
}): ReactNode {
  const schedule = buildDaySchedule(space, holds, startMs, endMs, tz, ignore ?? ignoreEventRef);
  if (!space || !schedule) return null;

  return (
    <div className="ui-space-panel" aria-live="polite">
      <div className="ui-space-panel-head">
        <span className="ui-space-panel-name">
          {space.name} · {schedule.day}
        </span>
        <span className="ui-space-panel-stat">
          {schedule.items.length > 0
            ? t("{n, plural, one {# booking today} other {# bookings today}}", { n: schedule.items.length })
            : t("Open all day")}
        </span>
      </div>
      {note ? <p className="ui-space-note">{note}</p> : null}
      <div className="ui-space-bar" role="presentation">
        {schedule.items.map((item) => (
          <span
            key={item.hold.id}
            className={`ui-space-seg ${item.conflicting ? "bad" : item.pending ? "wait" : "busy"}`}
            style={{ left: `${item.leftPct}%`, width: `${item.widthPct}%` }}
            title={anonymous ? item.timeText : `${item.hold.title} ${item.timeText}`}
          />
        ))}
        {schedule.pick ? (
          <span
            className={`ui-space-seg pick${conflict ? " bad" : ""}`}
            style={{ left: `${schedule.pick.leftPct}%`, width: `${schedule.pick.widthPct}%` }}
          />
        ) : null}
      </div>
      <div className="ui-space-ticks" aria-hidden="true">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>24:00</span>
      </div>
      {schedule.items.length === 0 ? (
        <p className="ui-space-empty">{t("No other bookings today.")}</p>
      ) : (
        <ul className="ui-space-list">
          {schedule.items.map((item) => (
            <li key={item.hold.id} className={`ui-space-row${item.conflicting ? " bad" : ""}`}>
              <span className="ui-space-row-t">{item.timeText}</span>
              {anonymous ? null : <span className="ui-space-row-title">{item.hold.title}</span>}
              <span className={`ui-space-tag ${item.conflicting ? "bad" : item.pending ? "wait" : "busy"}`}>
                {item.conflicting
                  ? t("Conflict")
                  : item.pending
                    ? t("Pending review")
                    : t("Booked", { $ctx: "Space schedule: a time someone has already taken" })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
