import { domain } from "@pol/locale/words";
import { useEffect, useState } from "react";
import { SleepSpark, SleepTiming } from "../board/sleep-chart.tsx";
import { DayEnds, NIGHT_TRENDS, Section, StagesPie, Stat, Trend, usualTimes } from "../board/sleep-page.tsx";
import type { Deps } from "../deps.ts";
import type { BedNights } from "../lib/health/db/sleep-night.ts";
import { addDays } from "../lib/health/score/sleep/clock.ts";
import { metricName } from "../names.ts";
import { Duration } from "../value.tsx";
import { num } from "./room-chart.tsx";
import type { RoomSpan } from "./room-self.tsx";

const t = domain("health");

const FEWEST = 7;
const MOST = 90;
const SCORES = ["x:bed_sleep_quality_score", "x:bed_sleep_fitness_score", "x:bed_sleep_routine_score"];

const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function useBedNights(deps: Deps, stay: RoomSpan, key: unknown): { nights: BedNights[]; failed: boolean } {
  const [got, setGot] = useState<{ nights: BedNights[]; failed: boolean }>({ nights: [], failed: false });
  const { room, from, to } = stay;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` changes when new readings arrive, to ask again
  useEffect(() => {
    let live = true;
    void deps.db.rpc.roomNights({ room, from, to: to ?? Date.now() }).then(
      (r) => live && setGot({ nights: r, failed: false }),
      () => live && setGot({ nights: [], failed: true }),
    );
    return () => {
      live = false;
    };
  }, [deps, room, from, to, key]);
  return got;
}

function daysOf(bed: BedNights): string[] {
  const all = [...bed.nights, ...bed.daily].map((x) => x.day).sort();
  const last = all.at(-1);
  const first = all[0];
  if (!first || !last) return [];
  const out = [last];
  while (out.length < MOST && (out.length < FEWEST || (out[0] as string) > first)) out.unshift(addDays(out[0] as string, -1));
  return out;
}

export function BedSleep({ bed }: { bed: BedNights }) {
  const days = daysOf(bed);
  const nights = bed.nights.filter((n) => days.includes(n.day));
  const asleep = nights.map((n) => n.asleepMs).filter((v): v is number => v !== null);
  const avg = mean(asleep.length ? asleep : nights.map((n) => n.bedMs));
  const efficiency = mean(nights.map((n) => n.efficiency).filter((v): v is number => v !== null));
  const usual = usualTimes(nights);
  const pointsOf = (codes: readonly string[]) => bed.daily.filter((d) => codes.includes(d.code) && days.includes(d.day));
  const vitals = NIGHT_TRENDS.map((m) => ({ ...m, points: pointsOf(m.codes) })).filter((m) => m.points.length);
  const scores = SCORES.map((code) => ({ code, points: pointsOf([code]) })).filter((s) => s.points.length);
  if (!nights.length && !vitals.length && !scores.length) return null;
  return (
    <div className="h-bedsleep">
      {nights.length ? (
        <>
          <Section
            title={t("Sleep")}
            about={t("{n, plural, one {# night with data} other {# nights with data}}", { n: nights.length })}
            level={4}
          >
            <div className="h-slp-key">
              {avg !== null ? (
                <Stat label={asleep.length ? t("Average asleep") : t("Average in bed")}>
                  <Duration ms={avg} />
                </Stat>
              ) : null}
              {efficiency !== null ? (
                <Stat label={t("Efficiency")} hint={t("Time asleep as a share of time in bed")}>
                  {num(Math.round(efficiency))}
                  <small>%</small>
                </Stat>
              ) : null}
              {usual ? <Stat label={t("Usual bedtime and wake time")}>{usual}</Stat> : null}
            </div>
          </Section>
          <div className="h-slp-pair">
            <Section title={t("Duration")} level={4}>
              <SleepSpark
                nights={nights.map((n) => ({
                  day: n.day,
                  asleep: n.asleepMs === null ? null : n.asleepMs / 60_000,
                  bed: n.bedMs / 60_000,
                  efficiency: n.efficiency,
                }))}
                days={days}
                goal={null}
                avg={avg === null ? null : avg / 60_000}
              />
              <DayEnds days={days} />
            </Section>
            <Section title={t("Timing")} about={t("Each line is one night, 18:00 to 18:00")} level={4}>
              <SleepTiming nights={nights} days={days} shifted={new Set()} />
            </Section>
          </div>
          <StagesPie nights={nights} />
        </>
      ) : null}
      {vitals.length ? (
        <Section title={t("Night physiology")} about={t("Each day, with the average for this period as a dashed line")} level={4}>
          <div className="h-slp-trends">
            {vitals.map((m) => (
              <Trend key={m.key} label={m.label()} about={m.about?.()} show={m.show} points={m.points} prev={null} days={days} period="" />
            ))}
          </div>
        </Section>
      ) : null}
      {scores.length ? (
        <Section title={t("Eight Sleep scores")} about={t("Brand algorithms, not public")} level={4}>
          <div className="h-slp-trends">
            {scores.map((s) => (
              <Trend
                key={s.code}
                label={metricName(s.code, s.code)}
                show={(v) => num(Math.round(v))}
                points={s.points}
                prev={null}
                days={days}
                period=""
              />
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  );
}
