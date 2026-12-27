import { domain, fmt } from "@pol/locale/words";
import { type ReactNode, useRef, useState } from "react";
import { Duration } from "../value.tsx";

const t = domain("health");

export interface Pointer {
  x: number;
  y: number;
}

const dayLabel = (day: string): string => fmt.date(new Date(`${day}T12:00:00`), "medium");

function useHover(pointer: Pointer | null | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState<Pointer | null>(null);
  const at = pointer === undefined ? own : pointer;
  const rect = at ? box.current?.getBoundingClientRect() : undefined;
  const inside = rect && at && at.x >= rect.left && at.x <= rect.right && at.y >= rect.top && at.y <= rect.bottom ? rect : null;
  const handlers =
    pointer === undefined
      ? {
          onPointerMove: (e: React.PointerEvent) => setOwn({ x: e.clientX, y: e.clientY }),
          onPointerDown: (e: React.PointerEvent) => setOwn({ x: e.clientX, y: e.clientY }),
          onPointerLeave: () => setOwn(null),
        }
      : {};
  return { box, at: inside && at ? { x: at.x - inside.left, y: at.y - inside.top, w: inside.width, h: inside.height } : null, handlers };
}

function Tip({ x, w, children }: { x: number; w: number; children: ReactNode }) {
  const side = x > w / 2 ? { insetInlineEnd: `${Math.max(0, w - x + 8)}px` } : { insetInlineStart: `${x + 8}px` };
  return (
    <div className="h-sl-tip" aria-hidden="true" style={side}>
      {children}
    </div>
  );
}

interface SparkNight {
  day: string;
  asleep: number | null;
  bed: number;
  efficiency: number | null;
}

const W = 300;
const H = 56;
const GAP = 2;

export function SleepSpark({
  nights,
  days,
  goal,
  avg,
  pointer,
}: {
  nights: SparkNight[];
  days: string[];
  goal: { min: number; max: number } | null;
  avg?: number | null | undefined;
  pointer?: Pointer | null | undefined;
}) {
  const by = new Map(nights.map((n) => [n.day, n]));
  const top = Math.max(600, goal?.max ?? 0, ...nights.map((n) => n.asleep ?? n.bed));
  const y = (m: number) => H - (m / top) * H;
  const step = W / days.length;
  const bar = Math.max(1, step - GAP);
  const { box, at, handlers } = useHover(pointer);
  const i = at ? Math.min(days.length - 1, Math.max(0, Math.floor((at.x / at.w) * days.length))) : null;
  const day = i === null ? null : (days[i] ?? null);
  const hit = day ? by.get(day) : undefined;
  return (
    <div className="h-sl-chart" ref={box} {...handlers}>
      <svg
        className="h-sl-spark"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={t("Sleep over the last {n, number} nights", { n: days.length })}
      >
        {goal ? <rect className="h-sl-goal" x={0} y={y(goal.max)} width={W} height={y(goal.min) - y(goal.max)} /> : null}
        {avg != null ? <line className="h-sl-avg" x1={0} x2={W} y1={y(avg)} y2={y(avg)} /> : null}
        {days.map((d, k) => {
          const n = by.get(d);
          if (!n) return null;
          const h = Math.max(2, H - y(n.asleep ?? n.bed));
          return (
            <rect
              key={d}
              className={d === day ? "h-sl-bar h-sl-on" : "h-sl-bar"}
              x={k * step}
              y={H - h}
              width={bar}
              height={h}
              rx={Math.min(2, bar / 2)}
            />
          );
        })}
      </svg>
      {at && day ? (
        <Tip x={at.x} w={at.w}>
          <b>{dayLabel(day)}</b>
          {hit ? (
            <>
              {hit.asleep !== null ? (
                <span>
                  {t("Asleep")} <Duration ms={hit.asleep * 60_000} />
                </span>
              ) : null}
              <span>
                {t("In bed")} <Duration ms={hit.bed * 60_000} />
              </span>
              {hit.efficiency !== null ? <span>{t("Efficiency {n, number}%", { n: Math.round(hit.efficiency) })}</span> : null}
            </>
          ) : (
            <span>{t("No sleep recorded")}</span>
          )}
        </Tip>
      ) : null}
    </div>
  );
}

interface TimedNight {
  day: string;
  start: number;
  end: number;
  tz: number;
  naps: Array<{ start: number; end: number; tz: number }>;
}

const DAY_MIN = 1440;
const ROW_MAX = 10;

const minuteOf = (ms: number, tz: number, day: string): number => {
  const from = Date.parse(`${day}T18:00:00Z`) - DAY_MIN * 60_000;
  return Math.min(DAY_MIN, Math.max(0, (ms + tz * 60_000 - from) / 60_000));
};

const clockAt = (ms: number, tz: number): string => {
  const m = Math.floor((ms + tz * 60_000) / 60_000) % DAY_MIN;
  const r = (m + DAY_MIN) % DAY_MIN;
  return `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
};

const hourLabel = (m: number): string => `${String((18 + m / 60) % 24).padStart(2, "0")}:00`;

type Slot = readonly [from: number, to: number, start: number, nap: boolean];

const slotsOf = (n: TimedNight): Slot[] =>
  [n, ...n.naps]
    .map((x, i): Slot => [minuteOf(x.start, x.tz, n.day), minuteOf(x.end, x.tz, n.day), x.start, i > 0])
    .filter(([a, b]) => b > a);

function frameOf(slots: readonly Slot[]): { lo: number; hi: number; ticks: number[] } {
  if (!slots.length) return { lo: 0, hi: DAY_MIN, ticks: [0, 360, 720, 1080, 1440] };
  const lo = Math.max(0, Math.floor((Math.min(...slots.map(([a]) => a)) - 20) / 60) * 60);
  const hi = Math.min(DAY_MIN, Math.ceil((Math.max(...slots.map(([, b]) => b)) + 20) / 60) * 60);
  const step = Math.ceil((hi - lo) / 60 / 3) * 60;
  const ticks: number[] = [];
  for (let m = lo; m <= hi; m += step) ticks.push(m);
  return { lo, hi, ticks };
}

function Hours({ ticks, x }: { ticks: readonly number[]; x: (m: number) => string }) {
  return (
    <span className="h-sl-hours" aria-hidden="true">
      {ticks.map((m) => (
        <small key={m} data-end={x(m) === "100%" ? "" : undefined} style={{ insetInlineStart: x(m) }}>
          {hourLabel(m)}
        </small>
      ))}
    </span>
  );
}

export const FEW = 7;

export function daysFrom<T extends { day: string }>(items: readonly T[], days: string[], least = FEW): string[] {
  const first = items.reduce<string | null>((a, x) => (a === null || x.day < a ? x.day : a), null);
  const at = first === null ? 0 : days.indexOf(first);
  return days.slice(Math.max(0, Math.min(at, days.length - least)));
}

export function NightRows({ nights }: { nights: ReadonlyArray<TimedNight & { asleep: number | null; bed: number }> }) {
  const list = [...nights].sort((a, b) => (a.day < b.day ? 1 : -1));
  const spans = list.map(slotsOf);
  const { lo, hi, ticks } = frameOf(spans.flat());
  const x = (m: number): string => `${((m - lo) / (hi - lo)) * 100}%`;
  return (
    <div className="h-nights">
      <ul>
        {list.map((n, i) => {
          const noon = new Date(`${n.day}T12:00:00`);
          return (
            <li key={n.day}>
              <span className="h-nights-d">
                {fmt.dateTime(noon, { month: "numeric", day: "numeric" })}
                <small>{fmt.dateTime(noon, { weekday: "short" })}</small>
              </span>
              <span className="h-nights-t" aria-hidden="true">
                {ticks.map((m) => (
                  <u key={m} style={{ insetInlineStart: x(m) }} />
                ))}
                {spans[i]?.map(([a, b, start, nap]) => (
                  <i
                    key={start}
                    data-nap={nap ? "" : undefined}
                    style={{ insetInlineStart: x(a), inlineSize: `${((b - a) / (hi - lo)) * 100}%` }}
                  />
                ))}
              </span>
              <span className="h-nights-v">
                <b>
                  <Duration ms={(n.asleep ?? n.bed) * 60_000} />
                </b>
                <small>{`${clockAt(n.start, n.tz)} – ${clockAt(n.end, n.tz)}`}</small>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="h-nights-x" aria-hidden="true">
        <Hours ticks={ticks} x={x} />
      </div>
    </div>
  );
}

export function SleepTiming({ nights, days, shifted }: { nights: TimedNight[]; days: string[]; shifted: ReadonlySet<string> }) {
  const by = new Map(nights.map((n) => [n.day, n]));
  const row = Math.max(2, Math.min(ROW_MAX, 240 / days.length));
  const h = row * days.length;
  const { lo, hi, ticks } = frameOf(nights.flatMap(slotsOf));
  const { box, at, handlers } = useHover(undefined);
  const i = at ? Math.min(days.length - 1, Math.max(0, Math.floor((at.y / at.h) * days.length))) : null;
  const day = i === null ? null : (days[i] ?? null);
  const hit = day ? by.get(day) : undefined;
  return (
    <div className="h-sl-timing">
      <div className="h-sl-chart" ref={box} {...handlers}>
        <svg
          viewBox={`${lo} 0 ${hi - lo} ${h}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={t("Bedtime and wake time for each night")}
          style={{ blockSize: `${Math.min(260, Math.max(120, days.length * 8))}px` }}
        >
          {ticks.map((m) => (
            <line key={m} className="h-sl-tick" x1={m} x2={m} y1={0} y2={h} />
          ))}
          {days.map((d, i) => {
            const n = by.get(d);
            if (!n) return null;
            const a = minuteOf(n.start, n.tz, d);
            const b = minuteOf(n.end, n.tz, d);
            return (
              <g key={d}>
                <rect
                  className={`h-sl-bar${shifted.has(d) ? " h-sl-shift" : ""}${d === day ? " h-sl-on" : ""}`}
                  x={a}
                  y={i * row + row * 0.15}
                  width={Math.max(2, b - a)}
                  height={row * 0.7}
                  rx={Math.min(row * 0.35, 3)}
                />
                {n.naps.map((p) => {
                  const pa = minuteOf(p.start, p.tz, d);
                  const pb = minuteOf(p.end, p.tz, d);
                  return pb > pa ? (
                    <rect
                      key={p.start}
                      className="h-sl-nap"
                      x={pa}
                      y={i * row + row * 0.15}
                      width={Math.max(2, pb - pa)}
                      height={row * 0.7}
                      rx={Math.min(row * 0.35, 3)}
                    />
                  ) : null;
                })}
              </g>
            );
          })}
        </svg>
        {at && day ? (
          <Tip x={at.x} w={at.w}>
            <b>{dayLabel(day)}</b>
            {hit ? (
              <>
                <span>{`${clockAt(hit.start, hit.tz)} – ${clockAt(hit.end, hit.tz)}`}</span>
                <span>
                  <Duration ms={hit.end - hit.start} />
                </span>
              </>
            ) : (
              <span>{t("No sleep recorded")}</span>
            )}
          </Tip>
        ) : null}
      </div>
      <Hours ticks={ticks} x={(m) => `${((m - lo) / (hi - lo)) * 100}%`} />
    </div>
  );
}

const LW = 300;
const LH = 72;
const PAD = 6;

export function SleepLine({
  points,
  days,
  avg,
  band,
  label,
  show,
}: {
  points: Array<{ day: string; value: number }>;
  days: string[];
  avg: number | null;
  band?: { low: number; high: number } | null | undefined;
  label: string;
  show: (v: number) => string;
}) {
  const by = new Map(points.map((p) => [p.day, p.value]));
  const vals = points.map((p) => p.value);
  const lo = Math.min(...vals, avg ?? Number.POSITIVE_INFINITY, band?.low ?? Number.POSITIVE_INFINITY);
  const hi = Math.max(...vals, avg ?? Number.NEGATIVE_INFINITY, band?.high ?? Number.NEGATIVE_INFINITY);
  const span = hi - lo || Math.max(1, Math.abs(hi) * 0.1);
  const x = (i: number) => (days.length < 2 ? LW / 2 : (i / (days.length - 1)) * LW);
  const y = (v: number) => PAD + (1 - (v - lo) / span) * (LH - PAD * 2);
  let d = "";
  let open = false;
  days.forEach((day, i) => {
    const v = by.get(day);
    if (v === undefined) {
      open = false;
      return;
    }
    d += `${open ? "L" : "M"} ${x(i)} ${y(v)} `;
    open = true;
  });
  const { box, at, handlers } = useHover(undefined);
  const i = at ? Math.min(days.length - 1, Math.max(0, Math.round((at.x / at.w) * (days.length - 1)))) : null;
  const day = i === null ? null : (days[i] ?? null);
  const hit = day ? by.get(day) : undefined;
  const lone = days.filter((day, k) => by.has(day) && !by.has(days[k - 1] ?? "") && !by.has(days[k + 1] ?? ""));
  return (
    <div className="h-sl-chart h-sl-line" ref={box} {...handlers}>
      <svg viewBox={`0 0 ${LW} ${LH}`} preserveAspectRatio="none" role="img" aria-label={label}>
        {band ? <rect className="h-sl-goal" x={0} y={y(band.high)} width={LW} height={Math.max(2, y(band.low) - y(band.high))} /> : null}
        {avg !== null ? <line className="h-sl-avg" x1={0} x2={LW} y1={y(avg)} y2={y(avg)} /> : null}
        <path className="h-sl-path" d={d} />
        {lone.map((day) => (
          <line
            key={day}
            className="h-sl-path"
            x1={x(days.indexOf(day))}
            x2={x(days.indexOf(day)) + 0.01}
            y1={y(by.get(day) ?? 0)}
            y2={y(by.get(day) ?? 0)}
          />
        ))}
        {i !== null && hit !== undefined ? <line className="h-sl-cross" x1={x(i)} x2={x(i)} y1={0} y2={LH} /> : null}
      </svg>
      {i !== null && hit !== undefined ? (
        <span className="h-sl-dot" style={{ insetInlineStart: `${(x(i) / LW) * 100}%`, insetBlockStart: `${(y(hit) / LH) * 100}%` }} />
      ) : null}
      {at && day ? (
        <Tip x={at.x} w={at.w}>
          <b>{dayLabel(day)}</b>
          <span>{hit !== undefined ? show(hit) : t("No data")}</span>
        </Tip>
      ) : null}
    </div>
  );
}
