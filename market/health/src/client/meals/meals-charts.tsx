import { domain } from "@pol/locale/words";
import { Fragment } from "react";
import type { Nutrient } from "../lib/health/metrics/diet.ts";
import type { Amounts, Times, Usual } from "../lib/health/score/meals.ts";
import { addDays, weekday } from "../lib/health/score/sleep/clock.ts";
import { amount, dateName, dayName, minuteText, monthName, mostlyText, nutrientUnit, periodName } from "./meals-words.ts";

const t = domain("health");

const LANES = [0, -13, 13, -23, 23] as const;
const NEAR = 3.4;
const DENSE = 60;

const pc = (v: number): string => `${Math.round(v * 100) / 100}%`;

export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((k) => k * step).find((x) => x >= v) ?? 10 * step;
}

export function lanesOf(xs: readonly number[]): number[] {
  const last: number[] = LANES.map(() => Number.NEGATIVE_INFINITY);
  const out = xs.map(() => 0);
  for (const { x, i } of xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x || a.i - b.i)) {
    const free = last.findIndex((l) => x - l >= NEAR);
    const lane = free < 0 ? i % LANES.length : free;
    last[lane] = x;
    out[i] = LANES[lane] as number;
  }
  return out;
}

export const rangeText = (u: Usual, unit: string): string =>
  amount(u.low) === amount(u.high)
    ? t("Middle half {value} {unit}", { value: amount(u.low), unit })
    : t("Middle half {low}–{high} {unit}", { low: amount(u.low), high: amount(u.high), unit });

export function UsualTrack({ usual, value }: { usual: Usual; value: number }) {
  const top = niceMax(Math.max(usual.high, value) * 1.08);
  return (
    <span className="h-meal-t" aria-hidden="true">
      <u style={{ insetInlineStart: pc((usual.low / top) * 100), inlineSize: pc(((usual.high - usual.low) / top) * 100) }} />
      <s style={{ insetInlineStart: pc((usual.median / top) * 100) }} />
      <i style={{ insetInlineStart: pc((value / top) * 100) }} />
    </span>
  );
}

export function AmountRows({ rows, n, now }: { rows: readonly Amounts[]; n: Nutrient; now: string | null }) {
  const unit = nutrientUnit(n);
  const top = niceMax(Math.max(0, ...rows.flatMap((r) => r.points.map((p) => p.value))));
  const shown = rows.filter((r) => r.points.length);
  return (
    <div className="h-meal-as">
      {shown.map((r) => {
        const xs = r.points.map((p) => (p.value / top) * 100);
        const lanes = lanesOf(xs);
        const all = r.points.length + r.missing;
        return (
          <div key={r.period}>
            <p>
              <b>{periodName(r.period)}</b>
              <small>
                {r.missing
                  ? t("{n} of {all, plural, other {# meals}} have data", { n: r.points.length, all })
                  : t("{n, plural, one {# meal} other {# meals}}", { n: all })}
              </small>
              {r.usual ? <span>{rangeText(r.usual, unit)}</span> : null}
            </p>
            <div className="h-meal-s" data-dense={r.points.length > DENSE ? "" : undefined} aria-hidden="true">
              {r.usual ? (
                <>
                  <u
                    style={{
                      insetInlineStart: pc((r.usual.low / top) * 100),
                      inlineSize: pc(((r.usual.high - r.usual.low) / top) * 100),
                    }}
                  />
                  <s style={{ insetInlineStart: pc((r.usual.median / top) * 100) }} />
                </>
              ) : null}
              {r.points.map((p, i) => (
                <i
                  key={p.key}
                  data-now={p.key === now ? "" : undefined}
                  style={{ insetInlineStart: pc(xs[i] ?? 0), marginBlockStart: `${lanes[i]}px` }}
                />
              ))}
            </div>
          </div>
        );
      })}
      <div className="h-meal-x" aria-hidden="true">
        <span>0</span>
        <span>{amount(top / 2)}</span>
        <span>
          {amount(top)} {unit}
        </span>
      </div>
    </div>
  );
}

type Row = { key: string; label: string; at: { key: string; minute: number }[]; gap: number };

export function spansOf(days: Times["days"], by: "week" | "month", label: (day: string) => string): Row[] {
  const start = (day: string) => (by === "month" ? `${day.slice(0, 7)}-01` : addDays(day, -weekday(day)));
  const [first, last] = [days.at(-1)?.day, days[0]?.day];
  if (!first || !last) return [];
  const rows = new Map<string, Row>();
  for (let d = start(last); d >= start(first); d = start(addDays(d, -1))) rows.set(d, { key: d, label: label(d), at: [], gap: 0 });
  for (const d of days) rows.get(start(d.day))?.at.push(...d.at);
  return [...rows.values()];
}

export function TimeRows({ times, by, today }: { times: Times; by: "day" | "week" | "month"; today: string }) {
  const minutes = times.days.flatMap((d) => d.at.map((a) => a.minute));
  const early = Math.max(0, Math.floor((Math.min(...minutes) - 20) / 120) * 120);
  const span = Math.min(1440, Math.ceil((Math.max(...minutes) + 20 - early) / 240) * 240);
  const lo = Math.min(early, 1440 - span);
  const hi = lo + span;
  const x = (m: number): number => ((m - lo) / (hi - lo)) * 100;
  const rows: Row[] =
    by === "day"
      ? times.days.map((d) => ({ key: d.day, label: dayName(d.day, today), at: d.at, gap: d.gap }))
      : spansOf(times.days, by, (d) => (by === "month" ? monthName(d, today) : dateName(d, today)));
  const step = (hi - lo) / 4;
  const heads = times.usual.slice(0, 2);
  return (
    <>
      {heads.length ? (
        <p className="h-meal-w">
          {heads.map((u) => (
            <b key={u.period}>{mostlyText(u.period, minuteText(u.low), minuteText(u.high))}</b>
          ))}
        </p>
      ) : null}
      <div className="h-meal-tm" data-by={by} aria-hidden="true">
        {rows.map((r) => (
          <Fragment key={r.key}>
            <div>
              <span>{r.label}</span>
              <div>
                {r.at.map((a) => (
                  <i key={a.key} style={{ insetInlineStart: pc(x(a.minute)) }} />
                ))}
              </div>
            </div>
            {r.gap ? <p>{t("{n, plural, one {No meals for # day} other {No meals for # days}}", { n: r.gap })}</p> : null}
          </Fragment>
        ))}
        <div className="h-meal-x">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i}>{i === 4 && hi === 1440 ? "24:00" : minuteText(lo + step * i)}</span>
          ))}
        </div>
      </div>
      {by === "day" ? null : <p className="h-note">{by === "week" ? t("Each row is one week.") : t("Each row is one month.")}</p>}
    </>
  );
}
