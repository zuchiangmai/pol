import { describe, expect, it } from "vitest";
import type { ObsRow } from "../src/client/lib/health/db/write.ts";
import { CATALOG } from "../src/client/lib/health/metrics/catalog.data.ts";
import { decode as ouraDecode } from "../src/client/lib/health/oura/decode.ts";
import { decode as polarDecode } from "../src/client/lib/health/polar/decode.ts";
import { goalFor, robustZ } from "../src/client/lib/health/score/sleep/baseline.ts";
import { circMean, circSd, localNoon } from "../src/client/lib/health/score/sleep/clock.ts";
import {
  asleepSpans,
  buildNights,
  pickNights,
  SLEEP_METRICS,
  type SleepRow,
  type Span,
} from "../src/client/lib/health/score/sleep/night.ts";
import { bandOf, bedtimeSd, sri } from "../src/client/lib/health/score/sleep/regularity.ts";
import { summarize } from "../src/client/lib/health/score/sleep/summary.ts";
import { shiftedDays, socialJetlag } from "../src/client/lib/health/score/sleep/timing.ts";
import { decode as whoopDecode } from "../src/client/lib/health/whoop/decode.ts";
import { decode as withingsDecode } from "../src/client/lib/health/withings/decode.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (day: string, hm: string, tz = 0): number => Date.parse(`${day}T${hm}:00Z`) - tz * MIN;
const span = (start: number, end: number, tz = 0): Span => ({ start, end, tz });
const row = (metric: string, sourceId: number, start: number, end: number | null, value: number | null = null, tz = 0): SleepRow => ({
  metric,
  sourceId,
  start,
  end,
  tz,
  value,
});
const dayOf = (base: string, i: number): string => new Date(Date.parse(`${base}T00:00:00Z`) + i * 24 * HOUR).toISOString().slice(0, 10);
const nightly = (base: string, n: number, bed: string, wake: string): Span[] =>
  Array.from({ length: n }, (_, i) => span(at(dayOf(base, i), bed) - (bed > wake ? 24 * HOUR : 0), at(dayOf(base, i), wake)));

describe("sleep regularity index", () => {
  const from = localNoon("2026-03-01", 0);

  it("is 100 when every day is the same", () => {
    expect(sri(nightly("2026-03-02", 8, "23:00", "07:00"), from, 8)?.value).toBeCloseTo(100, 6);
  });

  it("is -100 when asleep for a whole day and awake the next, repeating", () => {
    const asleep = [0, 2, 4, 6].map((d) => span(from + d * 24 * HOUR, from + (d + 1) * 24 * HOUR));
    const awakeFiller = [1, 3, 5, 7].map((d) => span(from + d * 24 * HOUR, from + d * 24 * HOUR + 1));
    const got = sri([...asleep, ...awakeFiller], from, 8);
    expect(got?.value).toBeLessThan(-99.5);
  });

  it("matches the hand calculation for 23:00-07:00 followed by 00:00-08:00", () => {
    const nights = Array.from({ length: 8 }, (_, i) =>
      i % 2
        ? span(at(dayOf("2026-03-02", i), "00:00"), at(dayOf("2026-03-02", i), "08:00"))
        : span(at(dayOf("2026-03-01", i), "23:00"), at(dayOf("2026-03-02", i), "07:00")),
    );
    expect(sri(nights, from, 8)?.value).toBeCloseTo(-100 + (200 * 1320) / 1440, 6);
  });

  it("drops both pairs around a day with no record", () => {
    const all = nightly("2026-03-02", 8, "23:00", "07:00");
    const missing = all.filter((_, i) => i !== 3);
    const got = sri(missing, from, 8);
    expect(got?.days).toBe(5);
    expect(got?.value).toBeCloseTo(100, 6);
  });

  it("returns nothing under five days of valid pairs", () => {
    expect(sri(nightly("2026-03-02", 5, "23:00", "07:00"), from, 5)).toBeNull();
  });

  it("pairs by absolute time across a one-hour clock change", () => {
    const nights = Array.from({ length: 8 }, (_, i) => {
      const tz = i >= 4 ? 60 : 0;
      return span(at(dayOf("2026-03-01", i), "23:00", tz), at(dayOf("2026-03-02", i), "07:00", tz), tz);
    });
    const got = sri(nights, from, 8);
    expect(got?.days).toBe(7);
    expect(got?.value).toBeCloseTo(-100 + (200 * (7 * 1440 - 120)) / (7 * 1440), 6);
  });

  it("skips pairs across a time-zone jump over two hours", () => {
    const home = nightly("2026-03-02", 4, "23:00", "07:00");
    const away = nightly("2026-03-06", 4, "23:00", "07:00").map((s) => ({
      ...s,
      start: s.start - 8 * HOUR,
      end: s.end - 8 * HOUR,
      tz: 480,
    }));
    expect(sri([...home, ...away], from, 8)?.days).toBe(6);
  });
});

describe("bedtime variability", () => {
  it("treats 23:50 and 00:10 as twenty minutes apart, not most of a day", () => {
    const starts = Array.from({ length: 8 }, (_, i) => ({ start: at(dayOf("2026-03-01", i), i % 2 ? "00:10" : "23:50"), tz: 0 }));
    const got = bedtimeSd(starts);
    expect(got?.sd).toBeGreaterThan(9);
    expect(got?.sd).toBeLessThan(11);
    expect(got?.band).toBe(1);
  });

  it("does not split night-shift bedtimes at noon", () => {
    const starts = Array.from({ length: 8 }, (_, i) => ({ start: at(dayOf("2026-03-01", i), i % 2 ? "11:30" : "12:30"), tz: 0 }));
    expect(bedtimeSd(starts)?.sd).toBeLessThan(35);
  });

  it("needs five nights and bands at 30, 60 and 90 minutes", () => {
    expect(bedtimeSd([{ start: 0, tz: 0 }])).toBeNull();
    expect([30, 31, 60, 61, 90, 91].map(bandOf)).toEqual([1, 2, 2, 3, 3, 4]);
  });

  it("uses a circular mean across midnight", () => {
    expect(circMean([1430, 10])).toBeCloseTo(0, 6);
    expect(circSd([600, 600, 600])).toBeCloseTo(0, 3);
  });
});

describe("nights", () => {
  it("files Sunday 23:00 to Monday 07:00 under Monday", () => {
    const n = buildNights([row("x:sleep_asleep_core", 1, at("2026-03-01", "23:00"), at("2026-03-02", "07:00"))]);
    expect(n.map((x) => x.day)).toEqual(["2026-03-02"]);
  });

  it("files by the wake time in the record's own zone", () => {
    const n = buildNights([row("x:sleep_asleep_core", 1, at("2026-03-01", "23:00", 480), at("2026-03-02", "07:00", 480), null, 480)]);
    expect(n[0]?.day).toBe("2026-03-02");
  });

  it("merges a 40-minute awakening into one sleep and counts only asleep time", () => {
    const n = buildNights([
      row("x:sleep_asleep_core", 1, at("2026-03-01", "22:30"), at("2026-03-02", "01:00")),
      row("x:sleep_awake", 1, at("2026-03-02", "01:00"), at("2026-03-02", "01:40")),
      row("x:sleep_asleep_deep", 1, at("2026-03-02", "01:40"), at("2026-03-02", "06:40")),
    ]);
    expect(n).toHaveLength(1);
    expect(n[0]?.asleepMs).toBe(7.5 * HOUR);
    expect(n[0]?.stages?.awake).toBe(40 * MIN);
    expect(n[0]?.naps).toEqual([]);
  });

  it("keeps a night-shift day sleep as the main sleep and the evening one as a nap", () => {
    const n = buildNights([
      row("x:sleep_asleep_core", 1, at("2026-03-02", "08:00"), at("2026-03-02", "15:00")),
      row("x:sleep_asleep_core", 1, at("2026-03-02", "19:00"), at("2026-03-02", "20:00")),
    ]);
    expect(n[0]?.start).toBe(at("2026-03-02", "08:00"));
    expect(n[0]?.napMs).toBe(HOUR);
  });

  it("does not count overlapping stage records twice", () => {
    const n = buildNights([
      row("x:sleep_asleep_core", 1, at("2026-03-01", "23:00"), at("2026-03-02", "07:00")),
      row("x:sleep_asleep_core", 1, at("2026-03-02", "06:00"), at("2026-03-02", "07:00")),
    ]);
    expect(n[0]?.asleepMs).toBe(8 * HOUR);
  });

  it("works out efficiency from an overlapping in-bed record", () => {
    const n = buildNights([
      row("loinc:103213-5", 1, at("2026-03-01", "22:00"), at("2026-03-02", "07:00")),
      row("x:sleep_asleep_core", 1, at("2026-03-01", "23:00"), at("2026-03-02", "06:30")),
    ]);
    expect(n[0]?.bedMs).toBe(9 * HOUR);
    expect(n[0]?.efficiency).toBeCloseTo((7.5 / 9) * 100, 6);
  });

  it("treats an in-bed record with no stages as time in bed only", () => {
    const n = buildNights([
      row("x:sleep_asleep_core", 1, at("2026-03-01", "23:00"), at("2026-03-02", "07:00")),
      row("loinc:103213-5", 1, at("2026-03-02", "23:00"), at("2026-03-03", "07:00")),
    ]);
    expect(n.map((x) => [x.day, x.kind, x.asleepMs])).toEqual([
      ["2026-03-02", "staged", 8 * HOUR],
      ["2026-03-03", "bed", null],
    ]);
  });

  it("reads a vendor summary at the wake time and falls back to light + deep + REM", () => {
    const wake = at("2026-03-02", "07:00");
    const n = buildNights([
      row("loinc:103213-5", 2, at("2026-03-01", "23:00"), wake),
      row("x:daily_light_sleep", 2, wake, null, 4 * HOUR),
      row("x:daily_deep_sleep", 2, wake, null, HOUR),
      row("x:daily_rem_sleep", 2, wake, null, 2 * HOUR),
      row("x:sleep_efficiency", 2, wake, null, 88),
    ]);
    expect(n[0]?.kind).toBe("total");
    expect(n[0]?.asleepMs).toBe(7 * HOUR);
    expect(n[0]?.efficiency).toBe(88);
  });

  it("leaves the time asleep unknown when one stage total is missing", () => {
    const wake = at("2026-03-02", "07:00");
    const n = buildNights([
      row("loinc:103213-5", 2, at("2026-03-01", "23:00"), wake),
      row("x:daily_light_sleep", 2, wake, null, 4 * HOUR),
      row("x:daily_deep_sleep", 2, wake, null, HOUR),
    ]);
    expect(n[0]?.kind).toBe("bed");
    expect(n[0]?.asleepMs).toBeNull();
  });

  it("adds vendor-marked naps to the day they end", () => {
    const n = buildNights([
      row("loinc:103213-5", 2, at("2026-03-01", "23:00"), at("2026-03-02", "07:00")),
      row("x:sleep_nap", 2, at("2026-03-02", "13:00"), at("2026-03-02", "13:25"), 25 * MIN),
    ]);
    expect(n[0]?.napMs).toBe(25 * MIN);
  });

  it("prefers staged over a summary, unless another source is chosen", () => {
    const wake = at("2026-03-02", "07:00");
    const n = buildNights([
      row("x:sleep_asleep_core", 1, at("2026-03-01", "23:10"), wake),
      row("loinc:103213-5", 2, at("2026-03-01", "23:00"), wake),
      row("x:daily_total_sleep_time", 2, wake, null, 7 * HOUR),
    ]);
    expect(pickNights(n, null)[0]?.sourceId).toBe(1);
    expect(pickNights(n, 2)[0]?.sourceId).toBe(2);
  });

  it("adds up two back-to-back sessions from one source instead of keeping only the last", () => {
    const mid = at("2026-03-02", "03:00");
    const wake = at("2026-03-02", "07:00");
    const n = buildNights([
      row("loinc:103213-5", 2, at("2026-03-01", "23:00"), mid),
      row("x:daily_total_sleep_time", 2, mid, null, 3.5 * HOUR),
      row("x:sleep_efficiency", 2, mid, null, 90),
      row("loinc:103213-5", 2, mid, wake),
      row("x:daily_total_sleep_time", 2, wake, null, 3 * HOUR),
      row("x:sleep_efficiency", 2, wake, null, 80),
    ]);
    expect(n).toHaveLength(1);
    expect(n[0]?.asleepMs).toBe(6.5 * HOUR);
    expect(n[0]?.bedMs).toBe(8 * HOUR);
    expect(n[0]?.efficiency).toBe(85);
  });

  it("keeps only the later of two overlapping sessions from one source, so a revised night is not counted twice", () => {
    const n = buildNights([
      row("loinc:103213-5", 2, at("2026-03-01", "23:00"), at("2026-03-02", "07:00")),
      row("x:daily_total_sleep_time", 2, at("2026-03-02", "07:00"), null, 7 * HOUR),
      row("loinc:103213-5", 2, at("2026-03-01", "23:30"), at("2026-03-02", "07:30")),
      row("x:daily_total_sleep_time", 2, at("2026-03-02", "07:30"), null, 6.5 * HOUR),
      row("x:sleep_efficiency", 2, at("2026-03-02", "07:30"), null, 87.3),
    ]);
    expect(n).toHaveLength(1);
    expect(n[0]?.asleepMs).toBe(6.5 * HOUR);
    expect(n[0]?.efficiency).toBe(87.3);
  });

  it("gives SRI the raw asleep spans, awake gaps excluded", () => {
    const rows = [
      row("x:sleep_asleep_core", 1, at("2026-03-01", "23:00"), at("2026-03-02", "01:00")),
      row("x:sleep_awake", 1, at("2026-03-02", "01:00"), at("2026-03-02", "01:10")),
      row("x:sleep_asleep_rem", 1, at("2026-03-02", "01:10"), at("2026-03-02", "07:00")),
    ];
    expect(asleepSpans(rows, 1)).toHaveLength(2);
  });
});

describe("social jetlag", () => {
  const week = (base: string, workMid: string, freeMid: string, freeExtraH = 0) =>
    Array.from({ length: 14 }, (_, i) => {
      const day = dayOf(base, i);
      const free = [5, 6].includes((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7);
      const dur = (8 + (free ? freeExtraH : 0)) * HOUR;
      return { day, start: at(day, free ? freeMid : workMid) - dur / 2, tz: 0, durMs: dur };
    });

  it("is +120 minutes when free-day midsleep is two hours later", () => {
    const got = socialJetlag(week("2026-03-02", "03:00", "05:00"), 0b0011111);
    expect(got?.sjl).toBeCloseTo(120, 6);
    expect(got?.msfSc).toBeCloseTo(got?.msf ?? 0, 6);
  });

  it("corrects free-day midsleep for catch-up sleep", () => {
    const got = socialJetlag(week("2026-03-02", "03:00", "05:00", 2), 0b0011111);
    expect(got?.msfSc).toBeLessThan(got?.msf ?? 0);
  });

  it("needs three workday and two free-day nights", () => {
    expect(socialJetlag(week("2026-03-02", "03:00", "05:00").slice(0, 4), 0b0011111)).toBeNull();
  });
});

describe("baseline and goal", () => {
  it("returns no z when every night is the same", () => {
    expect(robustZ(400, Array(28).fill(420))).toBeNull();
  });

  it("needs fourteen nights", () => {
    expect(
      robustZ(
        400,
        Array.from({ length: 13 }, (_, i) => 400 + i),
      ),
    ).toBeNull();
  });

  it("uses 7-8 hours from 65 and a custom goal first", () => {
    expect(goalFor(70, { min: null, max: null })).toEqual({ min: 420, max: 480, custom: false });
    expect(goalFor(30, { min: null, max: null })).toEqual({ min: 420, max: 540, custom: false });
    expect(goalFor(null, { min: null, max: null })).toBeNull();
    expect(goalFor(16, { min: null, max: null })).toBeNull();
    expect(goalFor(30, { min: 450, max: 510 })).toEqual({ min: 450, max: 510, custom: true });
  });
});

describe("summary", () => {
  const staged = (n: number, end: string): SleepRow[] =>
    Array.from({ length: n }, (_, i) => {
      const day = dayOf(end, i - n + 1);
      return row("x:sleep_asleep_core", 1, at(day, "07:00") - 8 * HOUR - (i % 3) * 10 * MIN, at(day, "07:00"));
    });

  it("scores the latest night only while it is at most 2 days old", () => {
    const rows = staged(40, "2026-03-31");
    const on = (today: string) =>
      summarize({
        candidates: buildNights(rows),
        preferred: null,
        today,
        age: 40,
        goal: { min: null, max: null },
        workdays: 0b0011111,
        asleepOf: (id) => asleepSpans(rows, id),
      }).score;
    expect(on("2026-04-02")?.day).toBe("2026-03-31");
    expect(on("2026-04-03")).toBeNull();
  });

  it("fills the card from staged data", () => {
    const rows = staged(40, "2026-03-31");
    const s = summarize({
      candidates: buildNights(rows),
      preferred: null,
      today: "2026-03-31",
      age: 40,
      goal: { min: null, max: null },
      workdays: 0b0011111,
      asleepOf: (id) => asleepSpans(rows, id),
    });
    expect(s.duration?.n).toBe(7);
    expect(s.duration?.bedOnly).toBe(false);
    expect(s.regularity?.kind).toBe("sri");
    expect(s.trend).toHaveLength(30);
    expect(s.goal?.max).toBe(540);
  });

  it("uses bedtime variability and no goal for in-bed-only data", () => {
    const rows = Array.from({ length: 20 }, (_, i) => {
      const day = dayOf("2026-03-12", i);
      return row("loinc:103213-5", 3, at(day, "07:00") - 8 * HOUR, at(day, "07:00"));
    });
    const s = summarize({
      candidates: buildNights(rows),
      preferred: null,
      today: "2026-03-31",
      age: 40,
      goal: { min: null, max: null },
      workdays: 0b0011111,
      asleepOf: (id) => asleepSpans(rows, id),
    });
    expect(s.duration?.bedOnly).toBe(true);
    expect(s.duration?.asleep).toBeNull();
    expect(s.goal).toBeNull();
    expect(s.regularity?.kind).toBe("bedtime");
  });

  it("shows no duration with fewer than five of the last seven nights", () => {
    const rows = staged(4, "2026-03-31");
    const s = summarize({
      candidates: buildNights(rows),
      preferred: null,
      today: "2026-03-31",
      age: 40,
      goal: { min: null, max: null },
      workdays: 0b0011111,
      asleepOf: (id) => asleepSpans(rows, id),
    });
    expect(s.duration).toBeNull();
    expect(s.trend).toBeNull();
  });
  it("flags a week well below the earlier 28 nights", () => {
    const rows = Array.from({ length: 35 }, (_, i) => {
      const day = dayOf("2026-02-25", i);
      const hours = i >= 28 ? 6 : 8 + ((i % 5) - 2) * 0.1;
      return row("x:sleep_asleep_core", 1, at(day, "07:00") - hours * HOUR, at(day, "07:00"));
    });
    const s = summarize({
      candidates: buildNights(rows),
      preferred: null,
      today: "2026-03-31",
      age: 40,
      goal: { min: null, max: null },
      workdays: 0b0011111,
      asleepOf: (id) => asleepSpans(rows, id),
    });
    expect(s.deviation?.flag).toBe(true);
    expect(s.deviation?.delta).toBeCloseTo(-120, 6);
  });
});

describe("decoder output", () => {
  const toRows = (rows: ObsRow[], sourceId: number): SleepRow[] =>
    rows.map((r) => ({
      metric: r.metric,
      sourceId,
      start: r.start_ms,
      end: r.end_ms ?? null,
      tz: r.tz_min,
      value: typeof r.value === "number" || typeof r.value === "string" ? r.value : null,
    }));

  it("uses only metric codes the catalog knows", () => {
    const known = new Set(CATALOG.map(([code]) => code));
    expect(SLEEP_METRICS.filter((c) => !known.has(c))).toEqual([]);
  });

  it("reads an Oura night with its total and a separate nap", () => {
    const rows = ouraDecode({
      sleeps: [
        {
          id: "s-1",
          type: "long_sleep",
          day: "2026-12-06",
          bedtime_start: "2026-12-05T23:00:00+08:00",
          bedtime_end: "2026-12-06T07:00:00+08:00",
          light_sleep_duration: 14_400,
          deep_sleep_duration: 5_400,
          rem_sleep_duration: 7_200,
          total_sleep_duration: 27_000,
          efficiency: 90,
        },
        {
          id: "n-1",
          type: "late_nap",
          day: "2026-12-06",
          bedtime_start: "2026-12-06T13:00:00+08:00",
          bedtime_end: "2026-12-06T13:30:00+08:00",
        },
      ],
    });
    const [n] = buildNights(toRows(rows, 2));
    expect(n).toMatchObject({
      day: "2026-12-06",
      kind: "total",
      asleepMs: 27_000_000,
      bedMs: 8 * HOUR,
      efficiency: 90,
      napMs: 30 * MIN,
      tz: 480,
    });
  });

  it("reads a Polar night from its asleep span and stage totals", () => {
    const rows = polarDecode({
      sleeps: [
        {
          date: "2026-12-06",
          sleep_start_time: "2026-12-05T23:30:00+02:00",
          sleep_end_time: "2026-12-06T07:00:00+02:00",
          light_sleep: 14_000,
          deep_sleep: 5_000,
          rem_sleep: 6_000,
        },
      ],
    });
    const [n] = buildNights(toRows(rows, 3));
    expect(n).toMatchObject({ day: "2026-12-06", kind: "total", asleepMs: 25_000_000, bedMs: 7.5 * HOUR });
  });

  it("reads a scored WHOOP night and drops an unscored one", () => {
    const base = { timezone_offset: "+00:00", nap: false };
    const rows = whoopDecode({
      sleeps: [
        {
          ...base,
          id: "w-1",
          start: "2026-12-05T23:00:00Z",
          end: "2026-12-06T07:00:00Z",
          score_state: "SCORED",
          score: {
            stage_summary: {
              total_light_sleep_time_milli: 4 * HOUR,
              total_slow_wave_sleep_time_milli: HOUR,
              total_rem_sleep_time_milli: 2 * HOUR,
            },
          },
        },
        { ...base, id: "w-2", start: "2026-12-06T23:00:00Z", end: "2026-12-07T07:00:00Z", score_state: "PENDING_SCORE" },
      ],
    });
    const nights = buildNights(toRows(rows, 4));
    expect(nights.map((n) => [n.day, n.kind, n.asleepMs])).toEqual([["2026-12-06", "total", 7 * HOUR]]);
  });
  it("reads a Withings night from its in-bed span, total sleep and efficiency", () => {
    const start = Date.parse("2026-12-05T23:00:00+01:00") / 1000;
    const end = Date.parse("2026-12-06T07:00:00+01:00") / 1000;
    const rows = withingsDecode({
      sleeps: [
        {
          id: 9,
          startdate: start,
          enddate: end,
          timezone: "Europe/Paris",
          data: {
            lightsleepduration: 14_400,
            deepsleepduration: 5_400,
            remsleepduration: 6_300,
            wakeupduration: 2_700,
            total_sleep_time: 26_100,
            sleep_efficiency: 0.91,
          },
        },
      ],
    });
    const [n] = buildNights(toRows(rows, 5));
    expect(n).toMatchObject({ day: "2026-12-06", kind: "total", asleepMs: 26_100_000, bedMs: 8 * HOUR, efficiency: 91, tz: 60 });
  });
});

describe("shifted nights", () => {
  it("marks a night that starts over three hours from the usual time", () => {
    const nights = Array.from({ length: 10 }, (_, i) => {
      const day = dayOf("2026-03-01", i);
      return { day, start: at(day, i === 9 ? "04:00" : "00:00"), tz: 0 };
    });
    expect([...shiftedDays(nights)]).toEqual([dayOf("2026-03-01", 9)]);
  });

  it("does not mark anything without five earlier nights", () => {
    const nights = [0, 1, 2].map((i) => ({
      day: dayOf("2026-03-01", i),
      start: at(dayOf("2026-03-01", i), i === 2 ? "08:00" : "00:00"),
      tz: 0,
    }));
    expect(shiftedDays(nights).size).toBe(0);
  });
});
