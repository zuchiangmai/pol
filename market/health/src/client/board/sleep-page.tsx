import { domain, fmt, lang as locale } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ArrowDown, ArrowUp, Check, CircleAlert, CircleHelp, MessageCircle, Minus } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { BoneCard, Placeholder } from "../bones.tsx";
import { sleepData } from "../chat/chat-sleep.ts";
import { localToday, useToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import { LEAST } from "../devices/spark.tsx";
import type { SleepPage as PageData, SleepSource } from "../lib/health/db/sleep-night.ts";
import { goalFor } from "../lib/health/score/sleep/baseline.ts";
import { addDays, circMean, DEFAULT_WORKDAYS, localMinute } from "../lib/health/score/sleep/clock.ts";
import type { Night } from "../lib/health/score/sleep/night.ts";
import { shiftedDays } from "../lib/health/score/sleep/timing.ts";
import { Failed, TopBar } from "../parts.tsx";
import { ageOf } from "../profile.ts";
import { Duration } from "../value.tsx";
import { daysFrom, FEW, NightRows, SleepLine, SleepSpark, SleepTiming } from "./sleep-chart.tsx";
import { BedOnly, Deviation, hasLatest, LatestSleep, NEED, napText } from "./sleep-latest.tsx";
import { bandLabel, SleepSources } from "./sleep-words.tsx";

const t = domain("health");

const RANGES = [7, 30, 90, 365] as const;
type Range = (typeof RANGES)[number];
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const min = (ms: number): number => ms / 60_000;
const clockOf = (m: number): string => {
  const r = Math.round(m) % 1440;
  return `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
};

export function usualTimes(nights: readonly Night[]): string | null {
  if (!nights.length) return null;
  const bedtime = clockOf(circMean(nights.map((n) => localMinute(n.start, n.tz))));
  return `${bedtime} – ${clockOf(circMean(nights.map((n) => localMinute(n.end, n.tz))))}`;
}

function rangeLabel(r: Range): string {
  switch (r) {
    case 7:
      return t("7 days");
    case 30:
      return t("30 days");
    case 90:
      return t("90 days");
    default:
      return t("1 year");
  }
}

function weekdayName(i: number): string {
  return new Intl.DateTimeFormat(locale(), { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, 1 + i)));
}

export function Section({
  title,
  about,
  level = 2,
  children,
}: {
  title: string;
  about?: string | undefined;
  level?: 2 | 4;
  children: ReactNode;
}) {
  const Heading = `h${level}` as const;
  return (
    <section className="h-sec h-slp-sec" aria-label={title}>
      <header className="h-sec-h">
        <Heading>{title}</Heading>
        {about ? <span className="h-sec-ab">{about}</span> : null}
      </header>
      {children}
    </section>
  );
}

export function Stat({
  label,
  hint,
  about,
  change,
  children,
}: {
  label: string;
  hint?: string;
  about?: string;
  change?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="h-slp-stat">
      <b>{children}</b>
      <span>
        {label}
        {about ? (
          <button
            type="button"
            className="h-slp-why"
            aria-label={t("What is {name}?", { name: label })}
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
          >
            <CircleHelp aria-hidden="true" />
          </button>
        ) : null}
      </span>
      {hint ? <small>{hint}</small> : null}
      {change ?? null}
      {about ? (
        <p id={id} className="h-slp-about" hidden={!open}>
          {about}
        </p>
      ) : null}
    </div>
  );
}

function StagePie({ stages }: { stages: Array<{ k: (typeof STAGE_KEYS)[number]; v: number | null }> }) {
  const parts = stages.filter((x): x is { k: (typeof STAGE_KEYS)[number]; v: number } => x.v !== null && x.v > 0);
  const total = parts.reduce((a, x) => a + x.v, 0);
  const [on, setOn] = useState<string | null>(null);
  let from = 0;
  const point = (f: number): string => {
    const a = f * 2 * Math.PI - Math.PI / 2;
    return `${50 + 48 * Math.cos(a)} ${50 + 48 * Math.sin(a)}`;
  };
  return (
    <div className="h-slp-pie" data-on={on ?? undefined} onPointerLeave={() => setOn(null)}>
      <svg viewBox="0 0 100 100" role="img" aria-label={t("Sleep stages")}>
        {parts.map((x) => {
          const f = x.v / total;
          const d =
            f >= 0.9999 ? "M 50 2 A 48 48 0 1 1 49.99 2 Z" : `M 50 50 L ${point(from)} A 48 48 0 ${f > 0.5 ? 1 : 0} 1 ${point(from + f)} Z`;
          from += f;
          return <path key={x.k} data-stage={x.k} d={d} className={on === x.k ? "h-on" : undefined} onPointerEnter={() => setOn(x.k)} />;
        })}
      </svg>
      <ul className="h-slp-legend">
        {parts.map((x) => (
          <li key={x.k} data-stage={x.k} className={on === x.k ? "h-on" : undefined} onPointerEnter={() => setOn(x.k)}>
            <span>{stageLabel(x.k)}</span>
            <b>
              <Duration ms={x.v} /> <small>{t("{n, number}%", { n: Math.round((x.v / total) * 100) })}</small>
            </b>
          </li>
        ))}
      </ul>
    </div>
  );
}

const STAGE_KEYS = ["deep", "core", "rem", "awake"] as const;

function stageLabel(k: (typeof STAGE_KEYS)[number]): string {
  switch (k) {
    case "deep":
      return t("Deep");
    case "core":
      return t("Light");
    case "rem":
      return t("REM");
    default:
      return t("Awake");
  }
}

const BAND_RANGE = ["≤ 30", "31–60", "61–90", "> 90"];
const minText = (d: number): string => {
  const m = Math.round(Math.abs(d));
  return m >= 60 ? t("{h, number} hr {m, number} min", { h: Math.floor(m / 60), m: m % 60 }) : t("{n, number} min", { n: m });
};
const pointText = (d: number): string => t("{n, number}%", { n: Math.round(Math.abs(d)) });
const scoreText = (v: number): string => fmt.number(Math.round(v));

function Change({ d, show, period }: { d: number; show: (d: number) => string; period: string }) {
  const flat = show(d) === show(0);
  return (
    <span className="h-slp-chg" data-dir={flat ? "flat" : d > 0 ? "up" : "down"}>
      {flat ? <Minus aria-hidden="true" /> : d > 0 ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
      {flat
        ? t("Same as the previous {period}", { period })
        : d > 0
          ? t("{change} more than the previous {period}", { change: show(d), period })
          : t("{change} less than the previous {period}", { change: show(d), period })}
    </span>
  );
}

export function DayEnds({ days }: { days: string[] }) {
  const first = days[0];
  const last = days.at(-1);
  return first && last ? (
    <div className="h-sl-ticks" aria-hidden="true">
      <span>{fmt.date(new Date(`${first}T12:00:00`), "short")}</span>
      <span>{fmt.date(new Date(`${last}T12:00:00`), "short")}</span>
    </div>
  ) : null;
}

export const NIGHT_TRENDS: Array<{ key: string; codes: string[]; label: () => string; about?: () => string; show: (v: number) => string }> =
  [
    {
      key: "rmssd",
      codes: ["x:daily_sleep_avg_hrv", "x:hrv_rmssd"],
      label: () => t("HRV (RMSSD), during sleep"),
      about: () =>
        t(
          "RMSSD is how much the time between heartbeats changes from one beat to the next, measured during sleep. It mainly reflects the body’s rest-and-recover activity. Compare it with your own usual range: a drop over several nights can come with stress, illness, alcohol or hard training.",
        ),
      show: (v) => t("{n, number} ms", { n: Math.round(v) }),
    },
    {
      key: "sdnn",
      codes: ["loinc:112429-6"],
      label: () => t("HRV (SDNN), all day"),
      about: () =>
        t(
          "SDNN is the overall spread of the time between heartbeats across the day. It reflects both the stress and the recovery sides of the nervous system. Compare it only with your own earlier SDNN, not with RMSSD or with other people.",
        ),
      show: (v) => t("{n, number} ms", { n: Math.round(v) }),
    },
    {
      key: "resp",
      codes: ["x:daily_sleep_respiratory_rate"],
      label: () => t("Breathing rate during sleep"),
      about: () =>
        t(
          "Breaths per minute while asleep. It usually stays within a narrow range of your own from night to night. A rise of a few breaths per minute above your usual can come with illness or fever.",
        ),
      show: (v) => t("{n, number} /min", { n: Math.round(v * 10) / 10 }),
    },
    {
      key: "avghr",
      codes: ["loinc:8867-4"],
      label: () => t("Average heart rate during sleep"),
      show: (v) => t("{n, number} bpm", { n: Math.round(v) }),
    },
    {
      key: "lowhr",
      codes: ["x:daily_sleep_lowest_heart_rate"],
      label: () => t("Lowest heart rate during sleep"),
      show: (v) => t("{n, number} bpm", { n: Math.round(v) }),
    },
  ];

export function Trend({
  label,
  about,
  show,
  points,
  prev,
  days,
  period,
}: {
  label: string;
  about?: string | undefined;
  show: (v: number) => string;
  points: Array<{ day: string; value: number }>;
  prev: number | null;
  days: string[];
  period: string;
}) {
  const avg = mean(points.map((p) => p.value));
  const shown = daysFrom(points, days);
  return (
    <div className="h-slp-trend">
      <Stat
        label={label}
        {...(about ? { about } : {})}
        change={avg !== null && prev !== null ? <Change d={avg - prev} show={(d) => show(Math.abs(d))} period={period} /> : null}
      >
        {avg === null ? "–" : show(avg)}
      </Stat>
      {points.length < LEAST ? null : (
        <>
          <SleepLine points={points} days={shown} avg={avg} label={label} show={show} />
          <DayEnds days={shown} />
        </>
      )}
    </div>
  );
}

function stagesOf(nights: readonly Night[]) {
  const staged = nights.filter((n) => n.stages && n.stages.core + n.stages.deep + n.stages.rem > 0);
  return { staged, stages: STAGE_KEYS.map((k) => ({ k, v: mean(staged.map((n) => (n.stages ? n.stages[k] : 0))) })) };
}

export function StagesPie({ nights }: { nights: readonly Night[] }) {
  const { staged, stages } = stagesOf(nights);
  return staged.length ? (
    <Section title={t("Stages")} about={t("{n, plural, one {From # night} other {Average of # nights}}", { n: staged.length })} level={4}>
      <StagePie stages={stages} />
    </Section>
  ) : null;
}

function nightly(daily: PageData["daily"], codes: readonly string[]): PageData["daily"] {
  const days = new Map<string, PageData["daily"]>();
  for (const code of codes)
    for (const d of daily) {
      if (d.code !== code) continue;
      const had = days.get(d.day);
      if (!had) days.set(d.day, [d]);
      else if (had[0]?.code === code) had.push(d);
    }
  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, all]) => ({ code: (all[0] as (typeof all)[number]).code, day, value: mean(all.map((d) => d.value)) as number }));
}

export function SleepPageView({
  data,
  range,
  picked = range,
  unsaved = false,
  setRange,
  today,
  age = null,
  metrics,
  onSetting,
  onAsk,
}: {
  data: PageData | null;
  range: Range;
  picked?: Range;
  unsaved?: boolean;
  setRange: (r: Range) => void;
  today: string;
  metrics?: ReactNode;
  age?: number | null;
  onSetting: (values: Record<string, number | null>) => Promise<boolean> | undefined;
  onAsk: () => void;
}) {
  const nights: Night[] = data?.nights ?? [];
  const days = Array.from({ length: range }, (_, i) => addDays(today, i - range + 1));
  const since = daysFrom(nights, days);
  const s = data?.summary ?? null;
  const goal = s?.goal ?? null;
  const asleep = nights.map((n) => n.asleepMs).filter((v): v is number => v !== null);
  const avg = mean(asleep.length ? asleep : nights.map((n) => n.bedMs));
  const { staged, stages } = stagesOf(nights);
  const sjl = s?.jetlag ? Math.round(s.jetlag.sjl) : 0;
  const sjlSc = s?.jetlag ? Math.round(s.jetlag.sjlSc) : 0;
  const eff = mean(nights.map((n) => n.efficiency).filter((v): v is number => v !== null));
  const dailyMean = (codes: string[]) => mean(nightly(data?.daily ?? [], codes).map((d) => d.value));
  const shifted = shiftedDays(nights);
  const brands = [
    { code: "x:sleep_performance", label: t("WHOOP sleep performance") },
    { code: "x:sleep_overall_score", label: t("Overall sleep score") },
    { code: "x:sleep_consistency", label: t("WHOOP sleep consistency") },
    { code: "x:sleep_quality", label: t("Sleep quality score") },
    { code: "x:bed_sleep_quality_score", label: t("Eight Sleep sleep quality") },
    { code: "x:bed_sleep_fitness_score", label: t("Eight Sleep sleep fitness") },
    { code: "x:bed_sleep_routine_score", label: t("Eight Sleep sleep routine") },
  ]
    .map((b) => ({ ...b, v: dailyMean([b.code]) }))
    .filter((b) => b.v !== null);
  const savedDays = typeof data?.settings["sleep.workdays"] === "number" ? data.settings["sleep.workdays"] : DEFAULT_WORKDAYS;
  const [pickedDays, setPickedDays] = useState<number | null>(null);
  useEffect(() => {
    if (data) setPickedDays((p) => (p === savedDays ? null : p));
  }, [data, savedDays]);
  const workdays = pickedDays ?? savedDays;
  const freeDays = WEEKDAYS.filter((i) => ((workdays >> i) & 1) === 0).map(weekdayName);
  const freeText = freeDays.length
    ? t("Free days: {days}", { days: new Intl.ListFormat(locale(), { type: "conjunction" }).format(freeDays) })
    : t("No free days");
  const toggleDay = (i: number) => {
    const next = workdays ^ (1 << i);
    setPickedDays(next);
    void onSetting({ "sleep.workdays": next })?.then((ok) => {
      if (!ok) setPickedDays((p) => (p === next ? null : p));
    });
  };
  const goalMin = data?.settings["sleep.goal.min"];
  const goalMax = data?.settings["sleep.goal.max"];
  const [gMin, setGMin] = useState("");
  const [gMax, setGMax] = useState("");
  const [goalErr, setGoalErr] = useState<"pair" | "both" | null>(null);
  const goalBad = goalErr !== null;
  const ownGoal = typeof goalMin === "number" && typeof goalMax === "number";
  const advised = goalFor(age, { min: null, max: null });
  const fromRef = useRef<HTMLInputElement>(null);
  const saveIfChanged = (min: number | null, max: number | null) => {
    if ((goalMin ?? null) === min && (goalMax ?? null) === max) return;
    void onSetting({ "sleep.goal.min": min, "sleep.goal.max": max });
  };
  useEffect(() => {
    setGMin(typeof goalMin === "number" ? fmt.number(goalMin / 60) : "");
    setGMax(typeof goalMax === "number" ? fmt.number(goalMax / 60) : "");
  }, [goalMin, goalMax]);
  const hoursOf = (v: string): number | null => {
    const n = Number(v.replace(",", "."));
    return Number.isFinite(n) && n >= 1 && n <= 24 ? Math.round(n * 60) : null;
  };
  const saveGoal = () => {
    const a = hoursOf(gMin);
    const b = hoursOf(gMax);
    const filled = [gMin, gMax].filter((v) => v.trim()).length;
    if (a !== null && b !== null && b >= a) {
      setGoalErr(null);
      saveIfChanged(a, b);
    } else if (filled === 0) {
      setGoalErr(null);
      saveIfChanged(null, null);
    } else setGoalErr(filled === 1 ? "both" : "pair");
  };
  const used = [...new Set(nights.map((n) => n.sourceId))]
    .map((id) => data?.sources.find((x) => x.id === id))
    .filter((x): x is SleepSource => !!x);
  const usual = usualTimes(nights);
  const nap = napText(s?.duration ?? null);
  const before = data?.before ?? [];
  const beforeAsleep = before.map((n) => n.asleepMs).filter((v): v is number => v !== null);
  const avgBefore = asleep.length ? mean(beforeAsleep) : mean(before.map((n) => n.bedMs));
  const effBefore = mean(before.map((n) => n.efficiency).filter((v): v is number => v !== null));
  const period = rangeLabel(range);
  const trends = NIGHT_TRENDS.map((m) => ({
    ...m,
    points: nightly(data?.daily ?? [], m.codes),
    prev: mean(nightly(data?.dailyBefore ?? [], m.codes).map((d) => d.value)),
  })).filter((m) => m.points.length);
  const brandTrends = brands.map((b) => ({
    ...b,
    points: nightly(data?.daily ?? [], [b.code]),
    prev: mean(nightly(data?.dailyBefore ?? [], [b.code]).map((d) => d.value)),
  }));
  return (
    <>
      <div className="h-slp-bar">
        <fieldset className="h-slp-field h-slp-range">
          <legend>{t("Period")}</legend>
          <div className="h-segctl">
            {RANGES.map((r) => (
              <button key={r} type="button" aria-pressed={picked === r} onClick={() => setRange(r)}>
                {rangeLabel(r)}
              </button>
            ))}
          </div>
        </fieldset>
        {data && nights.length ? (
          <Button variant="primary" className="h-slp-ask" onClick={onAsk}>
            <MessageCircle aria-hidden="true" />
            {t("{n, plural, one {Analyze the last day of sleep} other {Analyze the last # days of sleep}}", { n: range })}
          </Button>
        ) : null}
      </div>
      {data === null ? (
        <Placeholder shape="moon">
          <BoneCard h={150} />
          <BoneCard h={480} />
        </Placeholder>
      ) : null}
      {data !== null && !nights.length ? <p className="h-note">{t("No data in this period")}</p> : null}
      {nights.length ? (
        <>
          <Section
            title={t("Key numbers")}
            about={t("{n, plural, one {# night with data} other {# nights with data}}", { n: nights.length })}
          >
            <div className="h-slp-key">
              {avg !== null ? (
                <Stat
                  label={
                    nights.length === 1
                      ? asleep.length
                        ? t("Asleep")
                        : t("In bed")
                      : asleep.length
                        ? t("Average asleep")
                        : t("Average in bed")
                  }
                  change={avgBefore === null ? null : <Change d={(avg - avgBefore) / 60_000} show={minText} period={period} />}
                >
                  <Duration ms={avg} />
                </Stat>
              ) : null}
              {eff !== null ? (
                <Stat
                  label={t("Efficiency")}
                  hint={t("Time asleep as a share of time in bed")}
                  change={effBefore === null ? null : <Change d={eff - effBefore} show={pointText} period={period} />}
                >
                  {fmt.number(Math.round(eff))}
                  <small>%</small>
                </Stat>
              ) : null}
              {usual ? (
                <Stat label={nights.length === 1 ? t("Bedtime and wake time") : t("Usual bedtime and wake time")}>{usual}</Stat>
              ) : null}
            </div>
            <BedOnly duration={s?.duration ?? null} />
            {nap ? <p className="h-cat-none">{nap}</p> : null}
            <Deviation deviation={s?.deviation ?? null} />
            <SleepSources sources={used} />
          </Section>
          {s && hasLatest(s) ? (
            <Section title={t("Latest night")}>
              <LatestSleep summary={s} />
            </Section>
          ) : null}
          {nights.length <= FEW ? (
            <Section
              title={t("Each night")}
              about={goal ? t("Goal {min}–{max} h", { min: fmt.number(goal.min / 60), max: fmt.number(goal.max / 60) }) : undefined}
            >
              <NightRows nights={nights.map((n) => ({ ...n, asleep: n.asleepMs === null ? null : min(n.asleepMs), bed: min(n.bedMs) }))} />
            </Section>
          ) : (
            <div className="h-slp-pair">
              <Section
                title={t("Duration")}
                about={
                  goal
                    ? t("Shaded band: goal {min}–{max} h", { min: fmt.number(goal.min / 60), max: fmt.number(goal.max / 60) })
                    : undefined
                }
              >
                <SleepSpark
                  nights={nights.map((n) => ({
                    day: n.day,
                    asleep: n.asleepMs === null ? null : min(n.asleepMs),
                    bed: min(n.bedMs),
                    efficiency: n.efficiency,
                  }))}
                  days={since}
                  goal={goal}
                  avg={avg === null ? null : min(avg)}
                />
                <DayEnds days={since} />
              </Section>
              <Section title={t("Timing")} about={t("Each line is one night")}>
                <SleepTiming nights={nights} days={since} shifted={shifted} />
                {shifted.size ? (
                  <p className="h-cat-none">{t("Highlighted nights began more than 3 hours away from the usual bedtime.")}</p>
                ) : null}
              </Section>
            </div>
          )}
          <Section title={t("Stages and regularity")}>
            <div className="h-slp-duo">
              {staged.length ? (
                <div className="h-slp-part">
                  <h3>
                    {t("Stages")}
                    <small>{t("{n, plural, one {From # night} other {Average of # nights}}", { n: staged.length })}</small>
                  </h3>
                  <StagePie stages={stages} />
                </div>
              ) : null}
              <div className="h-slp-part">
                <h3>{t("Regularity")}</h3>
                {s?.regularity ? (
                  s.regularity.kind === "sri" ? (
                    <div className="h-slp-reg">
                      <Stat label={t("Sleep regularity index")} hint={t("100 means sleeping and waking at the same times every day")}>
                        {fmt.number(Math.round(s.regularity.value))}
                      </Stat>
                      <div className="h-slp-meter" role="img" aria-label={t("Sleep regularity index")}>
                        <span style={{ insetInlineStart: `${Math.max(0, Math.min(100, s.regularity.value))}%` }} />
                      </div>
                      <div className="h-sl-ticks" aria-hidden="true">
                        <span>0</span>
                        <span>100</span>
                      </div>
                    </div>
                  ) : (
                    <div className="h-slp-reg">
                      <Stat label={t("Bedtime variability")} hint={bandLabel(s.regularity.band)}>
                        ±{fmt.number(Math.round(s.regularity.sd))}
                        <small>{t("min")}</small>
                      </Stat>
                      <ol className="h-slp-bands">
                        {([1, 2, 3, 4] as const).map((b) => (
                          <li
                            key={b}
                            data-band={b}
                            aria-current={s.regularity?.kind === "bedtime" && s.regularity.band === b ? "true" : undefined}
                          >
                            <span>{bandLabel(b)}</span>
                            <small>{`${BAND_RANGE[b - 1]} ${t("min")}`}</small>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )
                ) : (
                  <p className="h-cat-none">
                    {t("{n, plural, one {Needs # more night of data} other {Needs # more nights of data}}", {
                      n: s?.regularityNeeds ?? NEED,
                    })}
                  </p>
                )}
                {s?.jetlag ? (
                  <Stat
                    label={t("Social jetlag, last 28 days, corrected for catch-up sleep")}
                    hint={
                      sjl === 0
                        ? t("On free days and workdays, the middle of sleep is at about the same time")
                        : sjl > 0
                          ? t("On free days, the middle of sleep is {n, number} min later than on workdays", { n: sjl })
                          : t("On free days, the middle of sleep is {n, number} min earlier than on workdays", { n: -sjl })
                    }
                  >
                    {minText(sjlSc)}
                  </Stat>
                ) : s?.regularity ? (
                  <p className="h-cat-none">{t("Social jetlag needs 3 workday nights and 2 free-day nights in the last 28 days.")}</p>
                ) : null}
              </div>
            </div>
          </Section>
          {trends.length ? (
            <Section title={t("Night physiology")} about={t("Each day, with the average for this period as a dashed line")}>
              <div className="h-slp-trends">
                {trends.map((m) => (
                  <Trend
                    key={m.key}
                    label={m.label()}
                    about={m.about?.()}
                    show={m.show}
                    points={m.points}
                    prev={m.prev}
                    days={days}
                    period={period}
                  />
                ))}
              </div>
              {trends.some((m) => m.key === "rmssd") && trends.some((m) => m.key === "sdnn") ? (
                <p className="h-cat-none">{t("RMSSD and SDNN measure different things and can’t be compared.")}</p>
              ) : null}
            </Section>
          ) : null}
          {brandTrends.length ? (
            <Section title={t("Brand scores")} about={t("Brand algorithms, not public")}>
              <div className="h-slp-trends">
                {brandTrends.map((b) => (
                  <Trend key={b.code} label={b.label} show={scoreText} points={b.points} prev={b.prev} days={days} period={period} />
                ))}
              </div>
            </Section>
          ) : null}
        </>
      ) : null}
      {metrics}
      {data ? (
        <Section title={t("Sleep settings")}>
          {unsaved ? (
            <p className="h-slp-err" role="alert">
              <CircleAlert aria-hidden="true" />
              {t("Couldn't save it on this device.")}
            </p>
          ) : null}
          <fieldset className="h-slp-set">
            <legend>{t("Workdays")}</legend>
            <div className="h-slp-set-t">
              <p className="h-cat-none">{t("Used to compare sleep on workdays and free days.")}</p>
              <p className="h-slp-set-now">{freeText}</p>
            </div>
            <div className="h-slp-days">
              {WEEKDAYS.map((i) => {
                const on = ((workdays >> i) & 1) === 1;
                return (
                  <button key={i} type="button" aria-pressed={on} onClick={() => toggleDay(i)}>
                    {on ? <Check aria-hidden="true" /> : null}
                    {weekdayName(i)}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <fieldset
            className="h-slp-set"
            onBlur={(e) => {
              if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) saveGoal();
            }}
          >
            <legend>{t("Sleep goal")}</legend>
            <div className="h-slp-set-t">
              <p className="h-cat-none">{t("Time asleep to aim for each night.")}</p>
              <p className="h-slp-set-now">
                {ownGoal
                  ? t("Your own goal")
                  : advised
                    ? t("Recommended for your age: {from}–{to} hours", {
                        from: fmt.number(advised.min / 60),
                        to: fmt.number(advised.max / 60),
                      })
                    : age === null
                      ? t("Add your birth date to see the recommendation for your age.")
                      : t("No recommendation for your age. Enter your own goal.")}
                {ownGoal ? (
                  <button
                    type="button"
                    className="h-slp-reset"
                    onClick={() => {
                      setGMin("");
                      setGMax("");
                      setGoalErr(null);
                      fromRef.current?.focus();
                      void onSetting({ "sleep.goal.min": null, "sleep.goal.max": null });
                    }}
                  >
                    {advised ? t("Use the recommendation for your age") : t("Clear the goal")}
                  </button>
                ) : null}
              </p>
            </div>
            <div className="h-slp-goal">
              <input
                ref={fromRef}
                className="ui-field-box"
                inputMode="decimal"
                aria-label={t("Goal from, in hours")}
                value={gMin}
                aria-invalid={goalBad || undefined}
                aria-describedby={goalBad ? "h-slp-goal-err" : undefined}
                placeholder={advised ? fmt.number(advised.min / 60) : undefined}
                onChange={(e) => setGMin(e.target.value)}
              />
              <span aria-hidden="true">–</span>
              <input
                className="ui-field-box"
                inputMode="decimal"
                aria-label={t("Goal to, in hours")}
                value={gMax}
                aria-invalid={goalBad || undefined}
                aria-describedby={goalBad ? "h-slp-goal-err" : undefined}
                placeholder={advised ? fmt.number(advised.max / 60) : undefined}
                onChange={(e) => setGMax(e.target.value)}
              />
              <span className="h-slp-unit">{t("hours")}</span>
            </div>
            <p className="h-slp-err" id="h-slp-goal-err" role="status">
              {goalBad ? (
                <>
                  <CircleAlert aria-hidden="true" />
                  {goalErr === "both"
                    ? t("Enter both hours, or leave both empty.")
                    : t("Enter hours from 1 to 24, with the smaller number first.")}
                </>
              ) : null}
            </p>
          </fieldset>
        </Section>
      ) : null}
    </>
  );
}

export function SleepDetail({
  deps,
  back,
  go,
  metrics,
  stamp = 0,
}: {
  deps: Pick<Deps, "db" | "profile" | "draft">;
  back: () => void;
  go: (path: string) => void;
  metrics?: ReactNode;
  stamp?: number;
}) {
  const [picked, setPicked] = useState<Range>(30);
  const [got, setGot] = useState<{ data: PageData; range: Range; today: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [failed, setFailed] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [age, setAge] = useState<number | null>(null);
  const now = useToday();
  const today = localToday(now);
  useEffect(() => {
    let live = true;
    void tick;
    void stamp;
    void (async () => {
      const p = await deps.profile.get();
      const years = p.birth ? ageOf(p.birth, now) : null;
      const data = await deps.db.rpc.sleepPage({ today, age: years, days: picked });
      if (live) {
        setAge(years);
        setGot({ data, range: picked, today });
        setFailed(false);
      }
    })().catch(() => {
      if (live) setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [deps, now, today, picked, tick, stamp]);
  return (
    <div className="h-page h-slp">
      <TopBar title={t("Sleep")} back="page" onBack={back} />
      {failed ? <Failed title={t("Can’t read the data.")} retry={() => setTick((n) => n + 1)} /> : null}
      {failed && !got ? null : (
        <SleepPageView
          data={got?.data ?? null}
          range={got?.range ?? picked}
          picked={failed && got ? got.range : picked}
          unsaved={unsaved}
          setRange={setPicked}
          today={got?.today ?? today}
          metrics={metrics}
          age={age}
          onSetting={(values) =>
            deps.db.rpc
              .setSettings({ values })
              .then(() => {
                setUnsaved(false);
                setTick((n) => n + 1);
                return true;
              })
              .catch(() => {
                setUnsaved(true);
                return false;
              })
          }
          onAsk={() => {
            if (!got) return;
            deps.draft.put({
              text: t("Explain the sleep data for this period."),
              data: { label: t("Sleep summary · {range}", { range: rangeLabel(got.range) }), text: sleepData(got.data, got.range) },
            });
            go("health/chat/new");
          }}
        />
      )}
    </div>
  );
}
