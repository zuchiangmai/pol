import type { EntryProps } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import { type ReactNode, useId, useMemo, useState } from "react";
import type { EventsCardFace } from "./card.tsx";
import { dayWord, nextEvents, whenWord } from "./card.tsx";
import { curveYForX, fmtMinuteClock, liveAtMinute, PULSE_SPAN_MIN, PULSE_START_MIN, pulseTodayOf, weekBucketsOf } from "./card-data.ts";
import { evSlug } from "./kit.ts";
import { weekday } from "./lib/ev.ts";

type WidgetProps = EntryProps<"desk.widget", EventsCardFace, never, "events">;

export function EventsWeek({ mark, name, useEvents, useClock, t }: WidgetProps): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const now = useClock((n) => n);
  const week = useMemo(() => weekBucketsOf(world, city, now), [world, city, now]);

  const aside = week.peakTotal > 0 ? <span className="ev-tag-clay">{t("Peak · {n}", { n: week.peakTotal })}</span> : undefined;

  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/events" aside={aside} />
      <div className="ev-wk-chart">
        {week.days.map((d) => {
          const totalPct = d.total === 0 ? 0 : Math.max(16, Math.round((d.total / week.maxTotal) * 100));
          return (
            <div
              key={d.key}
              className="ev-wk-col"
              data-quick-item={d.key}
              data-today={d.isToday ? "" : undefined}
              data-peak={d.isPeak ? "" : undefined}
            >
              <span className="ev-wk-count">{d.total}</span>
              <div className="ev-wk-track">
                {d.total > 0 ? (
                  <div className="ev-wk-stack" style={{ height: `${totalPct}%` }}>
                    {d.recurring > 0 ? <span className="ev-wk-series" style={{ flex: d.recurring }} /> : null}
                    {d.fresh > 0 ? (
                      <span className="ev-wk-fresh" data-solo={d.recurring === 0 ? "" : undefined} style={{ flex: d.fresh }} />
                    ) : null}
                  </div>
                ) : (
                  <span className="ev-wk-zero" aria-hidden="true" />
                )}
              </div>
              <span className="ev-wk-day">{weekday(d.wd, "short")}</span>
            </div>
          );
        })}
      </div>
    </DeskCard>
  );
}

export function EventsTimeline({ mark, name, useEvents, useClock, t }: WidgetProps): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const loaded = useEvents((snap) => snap.loaded);
  const syncing = useEvents((snap) => snap.syncing === true);
  const now = useClock((n) => n);
  const [scrubMin, setScrubMin] = useState<number | null>(null);
  const rawId = useId();
  const gradId = `ev-pulse-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const pulse = useMemo(() => pulseTodayOf(world, city, now), [world, city, now]);
  const soonest = useMemo(
    () => (pulse.sessions.length === 0 ? nextEvents(world, city, now)[0] : undefined),
    [pulse.sessions.length, world, city, now],
  );

  const activeMin = scrubMin ?? Math.max(PULSE_START_MIN, Math.min(PULSE_START_MIN + PULSE_SPAN_MIN, pulse.nowMin));
  const activePct = ((activeMin - PULSE_START_MIN) / PULSE_SPAN_MIN) * 100;
  const activeX = (activePct / 100) * 600;
  const activeY = curveYForX(pulse.points, activeX);
  const activeLive = liveAtMinute(pulse.sessions, activeMin);

  const aside =
    pulse.nowLive > 0 ? (
      <span className="ev-tag-clay">{t("{n} live", { n: pulse.nowLive })}</span>
    ) : pulse.peakLive > 0 ? (
      <span className="ev-tag-soft">{t("Peak · {n}", { n: pulse.peakLive })}</span>
    ) : soonest ? (
      <span className="ev-tag-soft">{dayWord(t, soonest, now)}</span>
    ) : undefined;

  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/events" aside={aside} />
      <div className="ev-pulse-wrap" data-scrubbing={scrubMin !== null ? "" : undefined}>
        <span className="ev-pulse-axis">07:00–22h</span>
        <div
          className="ev-pulse-stage"
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const width = rect.width > 0 ? rect.width : 600;
            const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / width));
            const nextMin = Math.round((PULSE_START_MIN + ratio * PULSE_SPAN_MIN) / 5) * 5;
            setScrubMin(nextMin);
          }}
          onPointerLeave={() => setScrubMin(null)}
          onPointerCancel={() => setScrubMin(null)}
          onPointerUp={(event) => {
            if (event.pointerType !== "mouse") setScrubMin(null);
          }}
        >
          <span className="ev-pulse-tip" style={{ left: `${Math.max(10, Math.min(90, activePct)).toFixed(1)}%` }}>
            {`${fmtMinuteClock(activeMin)} · ${t("{n} live", { n: activeLive })}`}
          </span>
          <svg className="ev-pulse-svg" viewBox="0 0 600 44" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--ui-clay)" stopOpacity="0.34" />
                <stop offset="100%" stopColor="var(--ui-clay)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <polygon points={pulse.area} fill={`url(#${gradId})`} />
            <polyline className="ev-pulse-line" points={pulse.polyline} />
            <line className="ev-pulse-needle" x1={pulse.nowX.toFixed(1)} y1={pulse.nowY.toFixed(1)} x2={pulse.nowX.toFixed(1)} y2="42" />
            <circle className="ev-pulse-orb" cx={pulse.nowX.toFixed(1)} cy={pulse.nowY.toFixed(1)} r="4.8" />
            {scrubMin !== null ? (
              <>
                <line className="ev-pulse-scrub-line" x1={activeX.toFixed(1)} y1={activeY.toFixed(1)} x2={activeX.toFixed(1)} y2="42" />
                <circle className="ev-pulse-scrub-orb" cx={activeX.toFixed(1)} cy={activeY.toFixed(1)} r="4.2" />
              </>
            ) : null}
          </svg>
        </div>
      </div>
      {pulse.lanes.length > 0 ? (
        <div className="ev-pulse-lanes">
          {pulse.lanes.map((lane) => (
            <div key={lane.key} className="ev-pulse-lane" data-quick-item={lane.key}>
              <span className="ev-pulse-venue">{lane.name || t("Whole City")}</span>
              <div className="ev-pulse-track">
                {lane.pills.map((pill) => {
                  const title = pill.ev.title || t("No name");
                  return (
                    <a
                      key={pill.ev.id}
                      className="ev-pulse-pill"
                      data-kind={pill.recurring ? "series" : "fresh"}
                      data-past={pill.past ? "" : undefined}
                      style={{ left: `${pill.leftPct}%`, width: `${pill.widthPct}%` }}
                      href={`/events/${evSlug({ world }, pill.ev)}`}
                    >
                      {pill.recurring ? `↻ ${title}` : title}
                    </a>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="ev-pulse-quiet">
          {!loaded || syncing ? (
            <span className="ev-pulse-shimmer" aria-hidden="true" />
          ) : soonest ? (
            <a className="ev-pulse-next" href={`/events/${evSlug({ world }, soonest)}`}>
              {`${whenWord(t, soonest, now)} · ${soonest.title || t("No name")}`}
            </a>
          ) : (
            <span className="ev-pulse-calm">{t("Quiet day across the city")}</span>
          )}
        </div>
      )}
    </DeskCard>
  );
}
