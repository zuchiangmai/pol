import { domain, fmt } from "@pol/locale/words";
import type { Summary } from "../lib/health/score/sleep/summary.ts";
import { Duration } from "../value.tsx";
import { SleepScore } from "./sleep-score.tsx";

const t = domain("health");

export const NEED = 5;

function versus(d: number, show: (d: number) => string): string {
  if (show(d) === show(0)) return t("Same as average");
  return d > 0 ? t("{change} above average", { change: show(d) }) : t("{change} below average", { change: show(d) });
}

const minutes = (d: number): string => t("{n, number} min", { n: Math.round(Math.abs(d)) });
const percent = (d: number): string => t("{n, number}%", { n: Math.round(Math.abs(d)) });

const isEmpty = (s: Summary): boolean => !s.duration && !s.trend && !s.regularity && !s.score;

const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null);
export const hasLatest = (s: Summary): boolean => !!s.score || !!s.trend || isEmpty(s);
const length = (n: { asleep: number | null; bed: number }): number => n.asleep ?? n.bed;

export function LatestSleep({ summary: s }: { summary: Summary }) {
  if (isEmpty(s))
    return (
      <p className="h-cat-none">
        {t("{n, plural, one {Needs # more night of data} other {Needs # more nights of data}}", { n: Math.max(1, NEED - s.recent) })}
      </p>
    );
  const latest = s.trend?.at(-1) ?? null;
  const rest = s.trend?.slice(0, -1) ?? [];
  const usual = latest ? mean(rest.filter((n) => (n.asleep === null) === (latest.asleep === null)).map(length)) : null;
  const eff = latest?.efficiency ?? null;
  const usualEff = mean(rest.flatMap((n) => (n.efficiency === null ? [] : [n.efficiency])));
  const effNote = eff !== null && usualEff !== null ? versus(eff - usualEff, percent) : null;
  if (s.score)
    return (
      <SleepScore
        score={s.score}
        durationNote={usual !== null && latest?.asleep != null ? versus(latest.asleep - usual, minutes) : null}
        efficiencyNote={effNote}
      />
    );
  return latest ? (
    <ul className="h-vals">
      <li className="h-val">
        <b>
          <Duration ms={length(latest) * 60_000} />
        </b>
        <span className="h-val-n">{latest.asleep === null ? t("In bed, latest night") : t("Asleep, latest night")}</span>
        {usual !== null ? <small className="h-sl-cmp">{versus(length(latest) - usual, minutes)}</small> : null}
      </li>
      {eff !== null ? (
        <li className="h-val">
          <b>
            {fmt.number(Math.round(eff))}
            <small>%</small>
          </b>
          <span className="h-val-n">{t("Efficiency, latest night")}</span>
          {effNote ? <small className="h-sl-cmp">{effNote}</small> : null}
        </li>
      ) : null}
    </ul>
  ) : null;
}

export const BedOnly = ({ duration }: { duration: Summary["duration"] }) =>
  duration?.bedOnly ? <p className="h-cat-none">{t("This source records time in bed, not time asleep.")}</p> : null;

export const napText = (duration: Summary["duration"]): string | null =>
  duration?.nap ? t("Naps: {n, number} min a day", { n: Math.round(duration.nap) }) : null;

export const Deviation = ({ deviation: d }: { deviation: Summary["deviation"] }) =>
  d?.flag ? (
    <p className="h-sl-dev">
      {d.delta < 0
        ? t("Last 7 nights averaged {n, number} min less than usual", { n: Math.round(-d.delta) })
        : t("Last 7 nights averaged {n, number} min more than usual", { n: Math.round(d.delta) })}
    </p>
  ) : null;
