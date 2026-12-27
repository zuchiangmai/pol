import { domain, fmt } from "@pol/locale/words";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { localToday } from "../day.ts";
import type { LatestRow } from "../lib/health/db/latest.ts";
import type { DayValue } from "../lib/health/db/recent-days.ts";
import { addDays, localDay } from "../lib/health/score/sleep/clock.ts";
import { type Usual, usualOf } from "../lib/health/score/usual.ts";
import { shownOf } from "../model.ts";
import { metricName } from "../names.ts";
import { Value } from "../value.tsx";

const t = domain("health");

export const STEPS = "loinc:55423-8";
export const TODAY_CODES = ["loinc:40443-4", STEPS, "x:recovery_score"];

interface Tile {
  row: LatestRow;
  usual: Usual;
}

export const tilesOf = (rows: readonly LatestRow[], days: readonly DayValue[], today: string): Tile[] =>
  TODAY_CODES.flatMap((code) => {
    const row = rows.find((r) => r.code === code && typeof r.value === "number");
    if (!row) return [];
    const usual = usualOf(
      days.filter((d) => d.code === code),
      today,
      code === STEPS,
    );
    return [
      { row, usual: usual ?? { shown: { day: localDay(row.start_ms, row.tz_min), value: Number(row.value) }, range: null, missing: 0 } },
    ];
  });

export const whole = (n: number): string => fmt.number(Math.round(n));

export const usualText = ({ low, high }: { low: number; high: number }): string =>
  whole(low) === whole(high) ? whole(low) : `${whole(low)}–${whole(high)}`;

export function dayText(day: string, today: string): string | null {
  if (day === today) return null;
  return day === addDays(today, -1) ? t("Yesterday") : fmt.date(new Date(`${day}T12:00`), "short");
}

export function Range({ range: { low, high }, v }: { range: { low: number; high: number }; v: number }) {
  const room = (high - low || Math.abs(high) * 0.1 || 1) * 0.45;
  const from = Math.min(low, v) - room;
  const to = Math.max(high, v) + room;
  const x = (n: number) => ((n - from) / (to - from)) * 100;
  return (
    <span className="h-usual-r" aria-hidden="true">
      <u style={{ insetInline: `${x(low)}% ${100 - x(high)}%` }} />
      <i style={{ insetInlineStart: `${x(v)}%` }} />
    </span>
  );
}

export function Today({ tiles, now, go }: { tiles: readonly Tile[]; now: number; go: (path: string) => void }) {
  const id = useId();
  const today = localToday(now);
  return (
    <section className="h-usual" aria-labelledby={id}>
      <h2 id={id}>{t("Compared with your usual")}</h2>
      <ul>
        {tiles.map(({ row, usual: { shown, range, missing } }) => {
          const day = dayText(shown.day, today);
          return (
            <li key={row.code}>
              <button type="button" onClick={() => go(`health/usual/${encodeURIComponent(row.code)}`)}>
                <span className="h-usual-n">
                  {metricName(row.code, row.name)}
                  {day ? <small>{day}</small> : null}
                </span>
                <span className="h-usual-c">
                  {range ? <Range range={range} v={shown.value} /> : null}
                  {range ? (
                    <small>{t("Usually {value}", { value: usualText(range) })}</small>
                  ) : missing ? (
                    <small>{t("{n, plural, one {Compared after # more day} other {Compared after # more days}}", { n: missing })}</small>
                  ) : null}
                </span>
                <b>
                  <Value s={shownOf({ ...row, value: Math.round(shown.value) })} />
                </b>
                <ChevronRight aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
