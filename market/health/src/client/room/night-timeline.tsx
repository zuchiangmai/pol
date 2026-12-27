import { domain, fmt } from "@pol/locale/words";
import { type KeyboardEvent, type PointerEvent, useId, useMemo, useRef, useState } from "react";
import { Bar, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { RoomBucket } from "../lib/health/db/room.ts";
import type { NightWindow, RoomStage, StageSpan } from "../lib/health/score/room/report.ts";
import { HOUR_MS } from "../lib/health/time.ts";
import { metricName } from "../names.ts";
import { Failed } from "../parts.tsx";
import { AIR_CODES, summaryOf, withUnit } from "./room-chart.tsx";
import { bucketsOf, type Side, useSeries } from "./room-data.ts";
import { spanClock, stageName, vitalValue } from "./room-words.ts";

const t = domain("health");

const SIZE_MS = 5 * 60_000;
const STEPS_MS = [10, 20, 30, 60, 120, 180, 240, 360, 480].map((min) => min * 60_000);
const HEART = "loinc:8867-4";
const BED = "x:bed_temperature";
const LEVELS: readonly RoomStage[] = ["awake", "rem", "light", "deep"];
const LEAST: Record<string, number> = {
  [HEART]: 12,
  [BED]: 2,
  "x:room_temperature": 2,
  "x:room_humidity": 10,
  "x:room_co2": 200,
  "x:room_pm25": 10,
};
const SPOKEN_MS = 30 * 60_000;

interface Lane {
  code: string;
  buckets: readonly RoomBucket[];
}

export interface Mark {
  code: string;
  from: number;
  to: number;
}

const shortName = (code: string): string =>
  code === HEART ? t("Heart rate") : code === "x:room_pm25" ? "PM2.5" : code === "x:room_co2" ? "CO₂" : metricName(code, code);

function pathOf(buckets: readonly RoomBucket[], w: NightWindow, code: string): { d: string; lone: [number, number][] } {
  const vals = buckets.map((b) => b.avg);
  const mid = (Math.max(...vals) + Math.min(...vals)) / 2;
  const span = Math.max(Math.max(...vals) - Math.min(...vals), LEAST[code] ?? 1) * 1.15;
  const x = (at: number) => ((at - w.start) / (w.end - w.start)) * 1000;
  const y = (v: number) => 50 - ((v - mid) / span) * 100;
  let d = "";
  const lone: [number, number][] = [];
  for (const [i, b] of buckets.entries()) {
    const joined = i > 0 && b.at - (buckets[i - 1]?.at ?? 0) <= SIZE_MS * 1.5;
    const next = buckets[i + 1];
    const at = x(Math.min(Math.max(b.at + SIZE_MS / 2, w.start), w.end));
    if (!joined && !(next && next.at - b.at <= SIZE_MS * 1.5)) lone.push([at, y(b.avg)]);
    d += `${joined ? "L" : "M"}${at.toFixed(1)} ${y(b.avg).toFixed(1)}`;
  }
  return { d, lone };
}

const said = (code: string, v: number): string => (code === HEART ? vitalValue("hr", v) : withUnit(code, v));

const valueAt = (buckets: readonly RoomBucket[], at: number): number | null =>
  buckets.find((b) => at >= b.at && at < b.at + SIZE_MS)?.avg ?? null;

export function NightTimeline({
  deps,
  room,
  window: w,
  stages,
  marks,
  side,
  heard,
  zone,
  fresh,
  title,
}: {
  deps: Deps;
  room: string;
  window: NightWindow;
  stages: readonly StageSpan[];
  marks: readonly Mark[];
  side: Side | null;
  heard: number | null;
  zone: string;
  fresh: unknown;
  title: string;
}) {
  const id = useId();
  const plots = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const { series, failed, retry } = useSeries(deps, room, w.start, w.end, SIZE_MS, fresh, heard);
  const lanes = useMemo<Lane[]>(
    () =>
      [HEART, BED, ...AIR_CODES]
        .map((code) => ({ code, buckets: bucketsOf(series, code, code === HEART || code === BED ? side : null) }))
        .filter((l) => l.buckets.length),
    [series, side],
  );
  if (!lanes.length && !stages.length)
    return failed ? (
      <Failed title={t("Can’t read the data.")} retry={retry} />
    ) : series ? null : (
      <Placeholder>
        <Bar h={72} />
        <Bar h={56} />
        <Bar h={56} />
      </Placeholder>
    );
  const flagged = new Set(marks.map((m) => m.code));
  const key = lanes.filter((l) => l.code === HEART || flagged.has(l.code));
  const brief = key.length + (stages.length ? 1 : 0) >= 2 ? new Set(key.map((l) => l.code)) : null;
  const hidden = brief ? lanes.filter((l) => !brief.has(l.code)).length : 0;
  const pct = (ms: number): number => ((Math.min(Math.max(ms, w.start), w.end) - w.start) / (w.end - w.start)) * 100;
  const stageAt = at === null ? null : (stages.find((s) => at >= s.start && at < s.end)?.stage ?? null);
  const point = (e: PointerEvent) => {
    const box = plots.current?.querySelector("[data-plot]")?.getBoundingClientRect();
    if (!box?.width) return;
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    setAt(Math.min(w.end - 1, w.start + x * (w.end - w.start)));
  };
  const keys = (e: KeyboardEvent) => {
    const step = e.shiftKey ? SPOKEN_MS : SIZE_MS;
    const cur = at ?? w.start;
    const to =
      e.key === "ArrowRight" || e.key === "ArrowUp"
        ? cur + step
        : e.key === "ArrowLeft" || e.key === "ArrowDown"
          ? cur - step
          : e.key === "Home"
            ? w.start
            : e.key === "End"
              ? w.end - 1
              : null;
    if (e.key === "Escape") setAt(null);
    if (to === null) return;
    e.preventDefault();
    setAt(Math.min(w.end - 1, Math.max(w.start, to)));
  };
  const readout = (l: Lane): string => {
    const v = at === null ? (summaryOf(l.buckets)?.avg ?? null) : valueAt(l.buckets, at);
    return v === null ? "–" : said(l.code, v);
  };
  const spoken =
    at === null
      ? t("Averages")
      : [fmt.clock(at, zone), ...(stageAt ? [stageName(stageAt)] : []), ...lanes.map((l) => `${shortName(l.code)} ${readout(l)}`)].join(
          ", ",
        );
  const hours: number[] = [];
  const step = STEPS_MS.find((x) => (w.end - w.start) / x < 4) ?? 12 * HOUR_MS;
  const offset = w.tz * 60_000;
  for (let h = Math.ceil((w.start + offset) / step) * step - offset; h < w.end; h += step) hours.push(h);
  const under = (
    <>
      {marks.map((m) => (
        <span
          key={`${m.code}${m.from}`}
          className="h-nt-mark"
          style={{ insetInlineStart: `${pct(m.from)}%`, inlineSize: `${pct(m.to) - pct(m.from)}%` }}
        />
      ))}
      {hours.map((h) => (
        <span key={h} className="h-nt-grid" style={{ insetInlineStart: `${pct(h)}%` }} />
      ))}
    </>
  );
  const cursor = at === null ? null : <span className="h-nt-cur" style={{ insetInlineStart: `${pct(at)}%` }} />;
  return (
    <section className="h-sec h-nt" aria-labelledby={`${id}-h`} data-all={all || !hidden ? "" : undefined}>
      <header className="h-sec-h">
        <h3 id={`${id}-h`}>{title}</h3>
        <span className="h-nt-at">
          {at === null ? t("Averages. Point at or touch the chart to see a moment.") : fmt.clock(at, zone)}
          {at === null ? null : (
            <button type="button" onClick={() => setAt(null)}>
              {t("Show averages")}
            </button>
          )}
        </span>
      </header>
      {/* biome-ignore lint/a11y/useSemanticElements: several charts share one time cursor, which a native range can't hold */}
      <div
        ref={plots}
        className="h-nt-b"
        role="slider"
        tabIndex={0}
        aria-label={t("Time")}
        aria-valuemin={0}
        aria-valuemax={Math.round((w.end - w.start) / 60_000)}
        aria-valuenow={Math.round(((at ?? w.start) - w.start) / 60_000)}
        aria-valuetext={spoken}
        onKeyDown={keys}
        onPointerDown={point}
        onPointerMove={point}
        onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}
      >
        {stages.length ? (
          <div className="h-nt-l" data-stages="">
            <span className="h-nt-n">{t("Sleep stages")}</span>
            <b className="h-nt-v">{stageAt ? stageName(stageAt) : ""}</b>
            <div className="h-nt-p" data-plot="">
              {under}
              {stages.map((s) => (
                <span
                  key={s.start}
                  className="h-nt-s"
                  data-stage={s.stage}
                  style={{
                    insetInlineStart: `${pct(s.start)}%`,
                    inlineSize: `${pct(s.end) - pct(s.start)}%`,
                    insetBlockStart: `${LEVELS.indexOf(s.stage) * 25}%`,
                  }}
                />
              ))}
              {cursor}
            </div>
            <ul className="h-nt-k">
              {LEVELS.map((s) => (
                <li key={s} data-stage={s}>
                  {stageName(s)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {lanes.map((l) => {
          const { d, lone } = pathOf(l.buckets, w, l.code);
          return (
            <div key={l.code} className="h-nt-l" data-more={brief && !brief.has(l.code) ? "" : undefined}>
              <span className="h-nt-n">{shortName(l.code)}</span>
              <b className="h-nt-v">{readout(l)}</b>
              <div className="h-nt-p" data-plot="" data-flag={flagged.has(l.code) ? "" : undefined}>
                {under}
                <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
                  <path d={d} vectorEffect="non-scaling-stroke" />
                  {lone.map(([x, y]) => (
                    <path key={x} d={`M${x} ${y}h.1`} vectorEffect="non-scaling-stroke" />
                  ))}
                </svg>
                {cursor}
              </div>
            </div>
          );
        })}
        <div className="h-nt-l h-nt-x" aria-hidden="true">
          <div className="h-nt-p">
            {hours.map((h) => (
              <span
                key={h}
                style={{ insetInlineStart: `${pct(h)}%` }}
                data-start={pct(h) < 8 ? "" : undefined}
                data-end={pct(h) > 92 ? "" : undefined}
              >
                {fmt.clock(h, zone)}
              </span>
            ))}
          </div>
        </div>
      </div>
      {marks.length ? (
        <p className="h-nt-note">
          <span className="h-nt-sw" aria-hidden="true" />
          {t("Shaded: the longest time the air was out of range")}
        </p>
      ) : null}
      {hidden ? (
        <button type="button" className="h-link h-nt-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("Show fewer rows") : t("Show all {n, number} rows", { n: lanes.length + (stages.length ? 1 : 0) })}
        </button>
      ) : null}
      <details className="h-nt-t">
        <summary>{t("Show as a table")}</summary>
        <div className="h-nt-tw">
          <table>
            <thead>
              <tr>
                <th scope="col">{t("Measure")}</th>
                <th scope="col">{t("Mean")}</th>
                <th scope="col">{t("Lowest")}</th>
                <th scope="col">{t("Highest")}</th>
                <th scope="col">{t("Longest out of range")}</th>
              </tr>
            </thead>
            <tbody>
              {lanes.map((l) => {
                const s = summaryOf(l.buckets);
                const m = marks.find((x) => x.code === l.code);
                return s ? (
                  <tr key={l.code}>
                    <th scope="row">{shortName(l.code)}</th>
                    <td>{said(l.code, s.avg)}</td>
                    <td>{said(l.code, s.min)}</td>
                    <td>{said(l.code, s.max)}</td>
                    <td>{m ? spanClock(m.from, m.to, zone) : "–"}</td>
                  </tr>
                ) : null;
              })}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
