import { domain } from "@pol/locale/words";
import { useEffect, useMemo, useState } from "react";
import { BoneCard, Placeholder } from "../bones.tsx";
import { localToday, useToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import { LEAST } from "../devices/spark.tsx";
import type { LatestRow } from "../lib/health/db/latest.ts";
import type { DayValue } from "../lib/health/db/recent-days.ts";
import { addDays, localDay } from "../lib/health/score/sleep/clock.ts";
import { FRESH_DAYS, USUAL_DAYS, usualOf } from "../lib/health/score/usual.ts";
import { shownOf } from "../model.ts";
import { metricName } from "../names.ts";
import { Failed, TopBar } from "../parts.tsx";
import { srcName } from "../source-name.ts";
import { Value } from "../value.tsx";
import { SleepLine } from "./sleep-chart.tsx";
import { DayEnds, Section, Stat } from "./sleep-page.tsx";
import { dayText, Range, STEPS, TODAY_CODES, usualText, whole } from "./today.tsx";

const t = domain("health");

const RANGES = [30, 90, 365] as const;
type Span = (typeof RANGES)[number];
const LISTED = 30;

export const codeIn = (sub: string): string => {
  try {
    return decodeURIComponent(sub.slice(sub.indexOf("/") + 1));
  } catch {
    return "";
  }
};

function spanName(r: Span): string {
  switch (r) {
    case 30:
      return t("30 days");
    case 90:
      return t("90 days");
    default:
      return t("1 year");
  }
}

function meaningOf(code: string): string {
  switch (code) {
    case STEPS:
      return t("All the steps your phone or watch counted in a day. Today is added once the day is over.");
    case "x:recovery_score":
      return t("WHOOP’s score for how ready your body is today, worked out from your HRV, resting heart rate, breathing and sleep.");
    default:
      return t(
        "How many times your heart beats in a minute at rest. A few days well above your usual can come with illness, poor sleep, alcohol or hard training.",
      );
  }
}

const place = (v: number, { low, high }: { low: number; high: number }): string =>
  Math.round(v) < Math.round(low)
    ? t("Below your usual range")
    : Math.round(v) > Math.round(high)
      ? t("Above your usual range")
      : t("Within your usual range");

export function UsualPage({
  deps,
  code,
  row,
  stamp,
  on,
  failed,
  retry,
  back,
}: {
  deps: Deps;
  code: string;
  row: LatestRow | null | undefined;
  stamp: number;
  on: boolean;
  failed: boolean;
  retry: () => void;
  back: () => void;
}) {
  const today = localToday(useToday());
  const known = TODAY_CODES.includes(code);
  const [span, setSpan] = useState<Span>(30);
  const [all, setAll] = useState<DayValue[] | null>(null);
  const [missed, setMissed] = useState(false);
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stamp and again ask for the days again
  useEffect(() => {
    if (!on || !known) return;
    let live = true;
    void deps.db.rpc.recentDays({ codes: [code], from: addDays(today, -Math.max(...RANGES) - USUAL_DAYS - FRESH_DAYS), to: today }).then(
      (r) => {
        if (!live) return;
        setAll(r);
        setMissed(false);
      },
      () => live && setMissed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, on, known, code, today, stamp, again]);
  const past = useMemo(() => (all ? all.filter((d) => code !== STEPS || d.day < today) : null), [all, code, today]);
  const name = metricName(code, row?.name ?? "");
  const bar = (
    <TopBar title={known ? name : t("Compared with your usual")} {...(row ? { sub: srcName(row) } : {})} back="page" onBack={back} />
  );
  if (!known || row === null)
    return (
      <div className="h-page">
        {bar}
        <p className="h-help">{t("No data in this period yet.")}</p>
      </div>
    );
  if ((missed && !all) || (failed && row === undefined))
    return (
      <div className="h-page">
        {bar}
        <Failed
          title={t("Can’t read the data.")}
          retry={() => {
            setAgain((n) => n + 1);
            retry();
          }}
        />
      </div>
    );
  if (!past || row === undefined)
    return (
      <div className="h-page">
        {bar}
        <Placeholder shape="heart">
          <BoneCard h={150} />
          <BoneCard h={300} />
        </Placeholder>
      </div>
    );
  const show = (v: number) => <Value s={shownOf({ ...row, value: Math.round(v) })} />;
  const usual = usualOf(past, today, code === STEPS);
  const days = Array.from({ length: span }, (_, i) => addDays(today, i - span + (code === STEPS ? 0 : 1)));
  const points = past.filter((d) => d.day >= (days[0] ?? "") && d.day <= today);
  const avg = points.length ? points.reduce((s, d) => s + d.value, 0) / points.length : null;
  const top = points.reduce<DayValue | null>((a, d) => (a && a.value >= d.value ? a : d), null);
  const low = points.reduce<DayValue | null>((a, d) => (a && a.value <= d.value ? a : d), null);
  const dayOf = (day: string) => dayText(day, today) ?? t("Today");
  const range = usual?.range ?? null;
  const shown = usual?.shown ?? (row.value === null ? null : { day: localDay(row.start_ms, row.tz_min), value: Number(row.value) });
  const band = range ? usualText(range) : "";
  return (
    <div className="h-page h-usual-p">
      {bar}
      {shown ? (
        <section className="h-sec" aria-label={name}>
          <p className="h-lab-big">
            <b>{show(shown.value)}</b>
            <span>{dayOf(shown.day)}</span>
          </p>
          {range ? (
            <>
              <Range range={range} v={shown.value} />
              <p className="h-help">
                {place(shown.value, range)} · {t("Usually {value}", { value: band })}
              </p>
            </>
          ) : usual?.missing ? (
            <p className="h-help">
              {t("{n, plural, one {Compared after # more day} other {Compared after # more days}}", { n: usual.missing })}
            </p>
          ) : null}
        </section>
      ) : null}
      <fieldset className="h-segctl h-slp-range" aria-label={t("Range")}>
        {RANGES.map((r) => (
          <button key={r} type="button" aria-pressed={r === span} onClick={() => setSpan(r)}>
            {spanName(r)}
          </button>
        ))}
      </fieldset>
      <Section title={t("Trend")} {...(range ? { about: t("Shaded band: your usual, {value}", { value: band }) } : {})}>
        {points.length ? (
          <>
            {points.length >= LEAST ? (
              <div>
                <SleepLine points={points} days={days} avg={avg} band={range} label={name} show={(v) => whole(v)} />
                <DayEnds days={days} />
              </div>
            ) : null}
            <div className="h-slp-key">
              <Stat label={t("Average", { $ctx: "mean" })}>{avg === null ? "–" : show(avg)}</Stat>
              {top ? (
                <Stat label={t("Highest")} hint={dayOf(top.day)}>
                  {show(top.value)}
                </Stat>
              ) : null}
              {low ? (
                <Stat label={t("Lowest")} hint={dayOf(low.day)}>
                  {show(low.value)}
                </Stat>
              ) : null}
            </div>
          </>
        ) : (
          <p className="h-help">{t("No data in this period yet.")}</p>
        )}
      </Section>
      <Section title={t("What it means")}>
        <p className="h-help">{meaningOf(code)}</p>
      </Section>
      {points.length ? (
        <section className="h-sec h-lab-p" aria-label={t("Day by day")}>
          <header className="h-sec-h">
            <h2>{t("Day by day")}</h2>
          </header>
          <ul>
            {points
              .slice(-LISTED)
              .reverse()
              .map((d) => (
                <li key={d.day} className="h-lab-r">
                  <div className="h-lab-o">
                    <span className="h-n">{dayOf(d.day)}</span>
                    <span className="h-v">{show(d.value)}</span>
                  </div>
                </li>
              ))}
          </ul>
          {points.length > LISTED ? <p className="h-note">{t("Showing the newest {n, number}", { n: LISTED })}</p> : null}
        </section>
      ) : null}
    </div>
  );
}
