import { domain, fmt } from "@pol/locale/words";
import { ChevronRight, Moon } from "lucide-react";
import { useEffect, useState } from "react";
import { Bar, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { SleepPage, SleepSource } from "../lib/health/db/sleep-night.ts";
import { addDays } from "../lib/health/score/sleep/clock.ts";
import type { Summary } from "../lib/health/score/sleep/summary.ts";
import { ageOf } from "../profile.ts";
import { Duration } from "../value.tsx";
import { type Pointer, SleepSpark } from "./sleep-chart.tsx";
import { NIGHT_TRENDS } from "./sleep-page.tsx";
import { SleepScore } from "./sleep-score.tsx";
import { localToday, useToday } from "./sleep-today.ts";
import { bandLabel, SleepSources } from "./sleep-words.tsx";

const t = domain("health");

export interface SleepBoard {
  summary: Summary;
  sources: SleepSource[];
  vitals?: SleepPage["daily"];
}

export const NEED = 5;

function versus(d: number, show: (d: number) => string): string {
  if (show(d) === show(0)) return t("Same as average");
  return d > 0 ? t("{change} above average", { change: show(d) }) : t("{change} below average", { change: show(d) });
}
const hours = (min: number): string => fmt.number(Math.round((min / 60) * 10) / 10);

export function SleepCardView({ board, today, go }: { board: SleepBoard | null; today: string; go: (path: string) => void }) {
  const s = board?.summary ?? null;
  const used = [...new Set(s?.trend?.map((n) => n.sourceId) ?? [])]
    .map((id) => board?.sources.find((x) => x.id === id))
    .filter((x): x is SleepSource => !!x);
  const last = s?.trend?.at(-1)?.day ?? null;
  const days = Array.from({ length: 30 }, (_, i) => addDays(today, i - 29));
  const trend = s?.trend ?? [];
  const weekly = s?.duration ?? null;
  const empty = s !== null && !s.duration && !s.trend && !s.regularity && !s.score;
  const [pointer, setPointer] = useState<Pointer | null>(null);
  const latest = trend.at(-1) ?? null;
  const rest = trend.slice(0, -1);
  const value = (n: { asleep: number | null; bed: number }) => n.asleep ?? n.bed;
  const effOf = (n: { efficiency: number | null }) => n.efficiency;
  const avgOf = (xs: number[]) => (xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null);
  const restAvg = latest ? avgOf(rest.filter((n) => (n.asleep === null) === (latest.asleep === null)).map(value)) : null;
  const latestEff = latest ? effOf(latest) : null;
  const restEff = avgOf(rest.map(effOf).filter((v): v is number => v !== null));
  const vitals = NIGHT_TRENDS.filter((m) => m.key !== "sdnn").flatMap((m) => {
    const hit = board?.vitals?.find((v) => m.codes.includes(v.code));
    return hit ? [{ key: m.key, label: m.label(), text: m.show(hit.value) }] : [];
  });
  return (
    <section className="h-cat h-sl h-sl-tap" data-cat="sleep" aria-label={t("Sleep")}>
      <header className="h-cat-h">
        <span className="h-ico" aria-hidden="true">
          <Moon />
        </span>
        <h2>
          <button
            type="button"
            className="h-sl-open"
            onClick={() => go("health/sleep")}
            onPointerMove={(e) => setPointer({ x: e.clientX, y: e.clientY })}
            onPointerLeave={() => setPointer(null)}
          >
            {t("Sleep")}
          </button>
        </h2>
        <span className="h-cat-d">{last ? fmt.date(new Date(`${last}T12:00:00`), "short") : ""}</span>
        <ChevronRight className="h-sl-go" aria-hidden="true" />
      </header>
      {board === null ? (
        <Placeholder>
          <Bar h={150} />
        </Placeholder>
      ) : null}
      {empty ? (
        <p className="h-cat-none">
          {t("{n, plural, one {Needs # more night of data} other {Needs # more nights of data}}", {
            n: Math.max(1, NEED - (s?.recent ?? 0)),
          })}
        </p>
      ) : null}
      {s?.score ? (
        <SleepScore
          score={s.score}
          durationNote={
            restAvg !== null && latest?.asleep != null
              ? versus(latest.asleep - restAvg, (d) => t("{n, number} min", { n: Math.round(Math.abs(d)) }))
              : null
          }
          efficiencyNote={
            restEff !== null && latestEff !== null
              ? versus(latestEff - restEff, (d) => t("{n, number}%", { n: Math.round(Math.abs(d)) }))
              : null
          }
        />
      ) : latest ? (
        <ul className="h-vals">
          <li className="h-val">
            <b>
              <Duration ms={value(latest) * 60_000} />
            </b>
            <span className="h-val-n">{latest.asleep === null ? t("In bed, latest night") : t("Asleep, latest night")}</span>
            {restAvg !== null ? (
              <small className="h-sl-cmp">
                {versus(value(latest) - restAvg, (d) => t("{n, number} min", { n: Math.round(Math.abs(d)) }))}
              </small>
            ) : null}
          </li>
          {latestEff !== null ? (
            <li className="h-val">
              <b>
                {fmt.number(Math.round(latestEff))}
                <small>%</small>
              </b>
              <span className="h-val-n">{t("Efficiency, latest night")}</span>
              {restEff !== null ? (
                <small className="h-sl-cmp">{versus(latestEff - restEff, (d) => t("{n, number}%", { n: Math.round(Math.abs(d)) }))}</small>
              ) : null}
            </li>
          ) : null}
        </ul>
      ) : null}
      {vitals.length ? (
        <ul className="h-rest">
          {vitals.map((v) => (
            <li key={v.key} className="h-row">
              <span className="h-n">{v.label}</span>
              <span className="h-v">{v.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {weekly?.bedOnly ? <p className="h-cat-none">{t("This source records time in bed, not time asleep.")}</p> : null}
      {weekly && (s?.goal || weekly.nap) ? (
        <p className="h-sl-reg">
          {s?.goal ? (
            <span className="h-val-n">
              {s.goal.custom
                ? t("Goal {min}–{max} h", { min: hours(s.goal.min), max: hours(s.goal.max) })
                : t("Recommended {min}–{max} h", { min: hours(s.goal.min), max: hours(s.goal.max) })}
            </span>
          ) : null}
          {weekly.nap ? <span className="h-val-n">{t("Naps: {n, number} min a day", { n: Math.round(weekly.nap) })}</span> : null}
        </p>
      ) : null}
      {s?.deviation?.flag ? (
        <p className="h-sl-dev">
          {s.deviation.delta < 0
            ? t("Last 7 nights averaged {n, number} min less than usual", { n: Math.round(-s.deviation.delta) })
            : t("Last 7 nights averaged {n, number} min more than usual", { n: Math.round(s.deviation.delta) })}
        </p>
      ) : null}
      {s?.trend ? <SleepSpark nights={s.trend} days={days} goal={s.goal} pointer={pointer} /> : null}
      {s?.regularity ? (
        <p className="h-sl-reg">
          {s.regularity.kind === "sri"
            ? t("Sleep regularity index {n, number} ({d, number} days)", {
                n: Math.round(s.regularity.value),
                d: Math.round(s.regularity.days),
              })
            : t("Bedtime varies by ±{n, number} min · {band}", { n: Math.round(s.regularity.sd), band: bandLabel(s.regularity.band) })}
        </p>
      ) : null}
      <SleepSources sources={used} />
    </section>
  );
}

export function useSleepBoard(
  deps: Pick<Deps, "db" | "profile">,
  stamp: number,
  on: boolean,
): { board: SleepBoard | null | undefined; failed: boolean; now: number } {
  const [board, setBoard] = useState<SleepBoard | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const now = useToday();
  const [birth, setBirth] = useState<{ birth: string | undefined } | null>(null);
  useEffect(() => {
    let live = true;
    void stamp;
    void deps.profile.get().then(
      (p) => live && setBirth({ birth: p.birth }),
      () => live && setBirth({ birth: undefined }),
    );
    return () => {
      live = false;
    };
  }, [deps, stamp]);
  useEffect(() => {
    if (!on || !birth) return;
    let live = true;
    void deps.db.rpc.sleepSummary({ today: localToday(now), age: birth.birth ? ageOf(birth.birth, now) : null }).then(
      (b) => {
        if (!live) return;
        setBoard(b);
        setFailed(false);
      },
      () => {
        if (!live) return;
        setBoard((b) => b ?? null);
        setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [deps, now, on, birth]);
  return { board, failed, now };
}
