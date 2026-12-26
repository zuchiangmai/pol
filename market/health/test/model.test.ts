import { fmt } from "@pol/locale/words";
import { describe, expect, it, vi } from "vitest";
import type { MetricHit } from "../src/client/db/handlers.ts";
import type { LatestRow } from "../src/client/lib/health/db/latest.ts";
import { CATALOG } from "../src/client/lib/health/metrics/catalog.data.ts";
import { allowedUnits } from "../src/client/lib/health/metrics/units.ts";
import { checkManual, localInput, needsUnit, parseLocal, parseNumber, unitsOf } from "../src/client/manual-form.ts";
import { categoryOf, dbView, digits, groupLatest, shownOf, sourceKind, unitLabel } from "../src/client/model.ts";
import { createPoller, FAST_MS, nextDelay, SLOW_MS } from "../src/client/poll.ts";
import { initLines, lineReady, reviewReady, reviewRows } from "../src/client/review-form.ts";

const hit = (code: string): MetricHit => {
  const [c, name, unit, agg] = CATALOG.find((r) => r[0] === code) as readonly string[] as [string, string, string, string];
  return { code: c, name, unit, agg, units: allowedUnits({ code: c, unit }) };
};

describe("categories and grouping", () => {
  it("puts known metrics in the groups the home page shows, and the rest in other", () => {
    const of = (code: string) => {
      const [c, name, unit] = CATALOG.find((r) => r[0] === code) as unknown as readonly [string, string, string];
      return categoryOf({ code: c, name, unit });
    };
    expect(of("loinc:29463-7")).toBe("body");
    expect(of("loinc:41982-0")).toBe("body");
    expect(of("loinc:8480-6")).toBe("cardio");
    expect(of("loinc:8867-4")).toBe("cardio");
    expect(of("x:sleep_asleep_deep")).toBe("sleep");
    expect(of("loinc:2339-0")).toBe("lab");
    expect(categoryOf({ code: "x:zzz", name: "Zzz", unit: "" })).toBe("other");
  });

  it("every catalog metric gets some category (no throw) and the fallback is not the majority", () => {
    const counts = new Map<string, number>();
    for (const [code, name, unit] of CATALOG)
      counts.set(categoryOf({ code, name, unit }), (counts.get(categoryOf({ code, name, unit })) ?? 0) + 1);
    expect((counts.get("other") ?? 0) / CATALOG.length).toBeLessThan(0.7);
  });

  const row = (code: string, name: string, patch: Partial<LatestRow> = {}): LatestRow => ({
    code,
    name,
    unit: "kg",
    agg: "instant",
    start_ms: 1,
    end_ms: null,
    tz_min: 0,
    value: 1,
    corrected: false,
    connector: "manual",
    externalId: "",
    sourceName: "manual",
    ...patch,
  });
  it("orders the groups fixed, drops empty ones, and sorts rows by name", () => {
    const g = groupLatest([row("a", "Sleep B", { unit: "" }), row("b", "Weight"), row("c", "Body Fat Percentage"), row("d", "Heart Rate")]);
    expect(g.map((x) => x.category)).toEqual(["body", "cardio", "sleep"]);
    expect(g[0]?.rows.map((r) => r.name)).toEqual(["Body Fat Percentage", "Weight"]);
  });
});

describe("display", () => {
  it("turns UCUM units into what people write, and drops braces and brackets it does not know", () => {
    expect(unitLabel("mm[Hg]")).toBe("mmHg");
    expect(unitLabel("[lb_av]")).toBe("lb");
    expect(unitLabel("Cel")).toBe("°C");
    expect(unitLabel("{#}")).toBe("");
    expect(unitLabel("1")).toBe("");
    expect(unitLabel("kg")).toBe("kg");
    expect(unitLabel("[arb'U]/mL")).toBe("arb'U/mL");
    expect(unitLabel("10*3/uL")).toBe("10³/µL");
    expect(unitLabel("[ft_i]/s")).toBe("ft/s");
    expect(unitLabel("10*12/L")).toBe("10¹²/L");
  });
  it("shows numbers with units, intervals as hours, text as text, and a no-reading level as nothing", () => {
    expect(shownOf({ agg: "instant", value: 68.4, unit: "kg", start_ms: 0, end_ms: null })).toEqual({
      kind: "num",
      value: 68.4,
      unit: "kg",
    });
    expect(shownOf({ agg: "interval", value: null, unit: "", start_ms: 0, end_ms: 7_200_000 })).toEqual({
      kind: "duration",
      ms: 7_200_000,
    });
    expect(shownOf({ agg: "none", value: "abc", unit: "", start_ms: 0, end_ms: null })).toEqual({ kind: "text", text: "abc" });
    const m = (value: number, code?: string) =>
      shownOf({ agg: "instant", value, unit: "m", start_ms: 0, end_ms: null, ...(code ? { code } : {}) });
    expect(m(1.75, "loinc:8302-2")).toEqual({ kind: "num", value: 175, unit: "cm" });
    expect(m(4322)).toEqual({ kind: "num", value: 4.322, unit: "km" });
    expect(m(820)).toEqual({ kind: "num", value: 820, unit: "m" });
    expect(shownOf({ agg: "level", value: null, unit: "ppm", start_ms: 0, end_ms: null })).toEqual({ kind: "none" });
  });
  it("shows long durations kept in ms or min as hours and minutes, but a short one (HRV) as a number", () => {
    expect(shownOf({ agg: "instant", value: 4_352_140, unit: "ms", start_ms: 0, end_ms: null })).toEqual({
      kind: "duration",
      ms: 4_352_140,
    });
    expect(shownOf({ agg: "cumulative", value: 95, unit: "min", start_ms: 0, end_ms: null })).toEqual({
      kind: "duration",
      ms: 95 * 60_000,
    });
    expect(shownOf({ agg: "instant", value: 14.303, unit: "ms", start_ms: 0, end_ms: null })).toEqual({
      kind: "num",
      value: 14.303,
      unit: "ms",
    });
  });
  it("rounds to what a person reads: whole numbers from 100 up, one decimal from 10, three below 10, and a lab value only below 1, to three significant digits", () => {
    expect([916.219, 98.367, 14.303, 1.74, 0.001, 4.5, 13.67, 1234.5, 1.025].map((v) => digits(v))).toEqual([
      { maximumFractionDigits: 0 },
      { maximumFractionDigits: 1 },
      { maximumFractionDigits: 1 },
      { maximumFractionDigits: 3 },
      { maximumFractionDigits: 3 },
      { maximumFractionDigits: 3 },
      { maximumFractionDigits: 1 },
      { maximumFractionDigits: 0 },
      { maximumFractionDigits: 3 },
    ]);
    expect([1.025, 54.13156, 189.46046, 1234.5].map((v) => fmt.number(v, digits(v, true)))).toEqual(["1.025", "54.13", "189.5", "1,234.5"]);
    expect([0.809169, 0.0012, -0.45678].map((v) => fmt.number(v, digits(v, true)))).toEqual(["0.809", "0.0012", "-0.457"]);
  });
  it("puts recovery and strain with the heart and activity cards, skin temperature with the body, and orders key values first", () => {
    expect(categoryOf({ code: "x:recovery_score", name: "Recovery Score", unit: "%" })).toBe("cardio");
    expect(categoryOf({ code: "x:strain", name: "Strain", unit: "{score}" })).toBe("activity");
    expect(categoryOf({ code: "x:skin_temperature", name: "Skin Temperature", unit: "Cel" })).toBe("body");
    expect(categoryOf({ code: "loinc:59408-5", name: "Blood Oxygen", unit: "%" })).toBe("cardio");
    expect(categoryOf({ code: "x:daily_awake_time", name: "Daily Awake Time", unit: "ms" })).toBe("sleep");
    expect(categoryOf({ code: "loinc:1795-4", name: "Amylase [Enzymatic activity/volume] in Serum or Plasma", unit: "U/L" })).toBe("lab");
    expect(categoryOf({ code: "loinc:1777-2", name: "Alkaline phosphatase.bone [Enzymatic activity/volume]", unit: "U/L" })).toBe("lab");
    expect(categoryOf({ code: "loinc:2339-0", name: "Blood Glucose", unit: "mg/dL" })).toBe("lab");
    expect(categoryOf({ code: "loinc:41982-0", name: "Body Fat Percentage", unit: "%" })).toBe("body");
    const row = (code: string, name: string, start_ms = 0) =>
      ({
        code,
        name,
        unit: "",
        agg: "instant",
        start_ms,
        end_ms: null,
        tz_min: 0,
        value: 1,
        corrected: false,
        connector: "whoop",
        externalId: "1",
        sourceName: "WHOOP",
      }) as const;
    const [g] = groupLatest([
      row("x:daily_deep_sleep", "Daily Deep Sleep", 5),
      row("x:sleep_performance", "Sleep Performance"),
      row("loinc:103213-5", "Sleep In Bed"),
    ]);
    expect(g?.rows.map((r) => r.code)).toEqual(["loinc:103213-5", "x:sleep_performance", "x:daily_deep_sleep"]);
  });
  it("names the source kind", () => {
    expect(["lab", "staff", "manual", "room", "apple_export"].map((c) => sourceKind({ connector: c }))).toEqual([
      "lab",
      "staff",
      "manual",
      "room",
      "other",
    ]);
  });
  it("maps the database status for the home page", () => {
    expect(dbView({ state: "idle" })).toBe("opening");
    expect(dbView({ state: "opening" })).toBe("opening");
    expect(dbView({ state: "ready" })).toBe("ready");
    expect(dbView({ state: "fail", code: "busy" })).toBe("busy");
    expect(dbView({ state: "fail", code: "nostore" })).toBe("nostore");
    expect(dbView({ state: "fail", code: "crash" })).toBe("broken");
    expect(dbView({ state: "fail", code: "key" })).toBe("broken");
  });
});

describe("manual entry validation", () => {
  const weight = hit("loinc:29463-7");
  const single = hit("loinc:8867-4");
  const draft = (p = {}) => ({ metric: weight, value: "68", unit: null as string | null, when: "2026-11-14T09:30", ...p });

  it("a multi-unit metric cannot be saved without a unit, and the unit is not preselected", () => {
    expect(needsUnit(weight)).toBe(true);
    expect(weight.units.length).toBeGreaterThan(1);
    expect(checkManual(draft())).toEqual({ ok: false, why: "unit" });
    expect(checkManual(draft({ unit: "furlong" }))).toEqual({ ok: false, why: "unit" });
    const ok = checkManual(draft({ unit: "[lb_av]" }));
    expect(ok.ok && ok.entry).toMatchObject({ metric: "loinc:29463-7", value: 68, unit: "[lb_av]" });
  });

  it("a body mass is typed in kg or lb only; other metrics keep every unit the database converts", () => {
    expect(unitsOf(weight)).toEqual(["kg", "[lb_av]"]);
    expect(unitsOf(hit("loinc:73708-0"))).toEqual(["kg", "[lb_av]"]);
    expect(checkManual(draft({ unit: "mg" }))).toEqual({ ok: false, why: "unit" });
    expect(checkManual(draft({ unit: "[oz_av]" }))).toEqual({ ok: false, why: "unit" });
    const glucose = hit("loinc:2339-0");
    expect(unitsOf(glucose)).toEqual(glucose.units);
  });

  it("a single-unit metric needs no choice and uses its own unit", () => {
    expect(needsUnit(single)).toBe(false);
    const ok = checkManual(draft({ metric: single, unit: null }));
    expect(ok.ok && ok.entry.unit).toBe(single.units[0]);
  });

  it("reports the first missing thing, in the order the form is filled", () => {
    expect(checkManual(draft({ metric: null }))).toEqual({ ok: false, why: "metric" });
    expect(checkManual(draft({ value: "" }))).toEqual({ ok: false, why: "value" });
    expect(checkManual(draft({ value: "abc" }))).toEqual({ ok: false, why: "value" });
    expect(checkManual(draft({ unit: "kg", when: "yesterday" }))).toEqual({ ok: false, why: "time" });
  });

  it("reads a comma as a thousands separator or as a decimal point, and refuses the one case it cannot tell", () => {
    expect(parseNumber("10,000")).toBeNull();
    expect(parseNumber("12,345")).toBeNull();
    expect(parseNumber("1,234.5")).toBe(1234.5);
    expect(parseNumber("1,000,000")).toBe(1_000_000);
    expect(parseNumber("68,4")).toBe(68.4);
    expect(parseNumber("1,5")).toBe(1.5);
    expect(parseNumber("1,2345")).toBe(1.2345);
    expect(parseNumber("-1,234.5")).toBe(-1234.5);
    for (const bad of ["1,,2", "1,23,4", ",", "1,", "12,34,567"]) expect(parseNumber(bad), bad).toBeNull();
  });

  it("refuses a time more than a day in the future, since a wrong year would pin the latest value for good", () => {
    const now = new Date("2026-11-15T10:00").getTime();
    const ok = (when: string) => checkManual(draft({ when, now, unit: "kg" }));
    expect(ok("2026-11-15T10:30").ok).toBe(true);
    expect(ok("2026-11-16T09:00").ok).toBe(true);
    expect(ok("2026-11-16T11:00")).toEqual({ ok: false, why: "future" });
    expect(ok("2099-01-01T00:00")).toEqual({ ok: false, why: "future" });
    expect(checkManual(draft({ when: "2099-01-01T00:00", unit: "kg" })).ok).toBe(true);
  });

  it("reads numbers with a comma or a sign, and refuses what is not a plain number", () => {
    expect(parseNumber("68,4")).toBe(68.4);
    expect(parseNumber(" -0.5 ")).toBe(-0.5);
    expect(parseNumber(".5")).toBe(0.5);
    expect(parseNumber("1e3")).toBe(1000);
    for (const bad of ["", "Infinity", "NaN", "1,2,3", "0x10", "1 2", "--1"]) expect(parseNumber(bad), bad).toBeNull();
  });

  it("reads the local time with the local offset", () => {
    const p = parseLocal("2026-11-14T09:30");
    expect(p).not.toBeNull();
    expect(p?.ms).toBe(new Date("2026-11-14T09:30").getTime());
    expect(p?.tz_min).toBe(-new Date(p?.ms ?? 0).getTimezoneOffset());
    expect(parseLocal("2026-11-14")).toBeNull();
    expect(localInput(new Date("2026-11-14T09:05").getTime())).toBe("2026-11-14T09:05");
  });
});

describe("shown values", () => {
  it("carries the comparator of a censored value", () => {
    expect(shownOf({ agg: "instant", value: 0.5, unit: "mg/dL", start_ms: 0, end_ms: null, cmp: "<" })).toMatchObject({
      kind: "num",
      value: 0.5,
      cmp: "<",
    });
    expect(shownOf({ agg: "instant", value: 0.5, unit: "mg/dL", start_ms: 0, end_ms: null })).not.toHaveProperty("cmp");
  });
});

describe("review lines", () => {
  const known = new Map([["loinc:29463-7", hit("loinc:29463-7")]]);
  const cand = {
    kind: "result" as const,
    src: "lab:x-1",
    at: 1000,
    tz: 480,
    lines: [
      { code: "loinc:29463-7", v: 150, u: "[lb_av]" },
      { code: "x:unheard", v: 5, u: "mg" },
      { code: "loinc:29463-7", v: 68, u: "furlong", t: 2000 },
    ],
  };

  it("preselects what the result already says: a known code, and a printed unit that is allowed", () => {
    const s = initLines(cand, known);
    expect(s[0]).toMatchObject({ metric: { code: "loinc:29463-7" }, unit: "[lb_av]" });
    expect(s[1]).toMatchObject({ metric: null, unit: null });
    expect(s[2]).toMatchObject({ metric: { code: "loinc:29463-7" }, unit: null });
  });

  it("is not ready until every line is matched, has a unit when it needs one, or is skipped; and one line must remain", () => {
    const s = initLines(cand, known);
    expect(lineReady(cand, cand.lines[1]!, s[1]!)).toBe(false);
    expect(reviewReady(cand, s)).toBe(false);
    s[1]!.skip = true;
    expect(reviewReady(cand, s)).toBe(false);
    s[2]!.unit = "kg";
    expect(reviewReady(cand, s)).toBe(true);
    for (const x of s) x.skip = true;
    expect(reviewReady(cand, s)).toBe(false);
  });

  it("builds the rows to write: time, end, offset, the chosen unit, and the printed name kept in detail", () => {
    const s = initLines(cand, known);
    s[1]!.skip = true;
    s[2]!.unit = "kg";
    const rows = reviewRows(cand, s);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ metric: "loinc:29463-7", start_ms: 1000, tz_min: 480, value: 150, unit: "[lb_av]" });
    expect(rows[1]).toMatchObject({ start_ms: 2000, unit: "kg", detail: { printed: { code: "loinc:29463-7", unit: "furlong" } } });
  });
});

describe("review lines: units that do not match, values the library would refuse, duplicates (data-flow analysis 2026-11-16)", () => {
  const wbc = hit("loinc:26464-8");
  const glu = hit("loinc:2345-7");
  const one = (lines: object[]) => ({ kind: "result" as const, src: "lab:x-1", at: 1000, tz: 480, lines: lines as never[] });

  it("a single-unit metric whose printed unit does not match is not preselected and not ready until the user picks", () => {
    const bmi = hit("loinc:39156-5");
    expect(bmi.units).toHaveLength(1);
    const c = one([{ code: bmi.code, v: 22, u: "kg" }]);
    const s = initLines(c, new Map([[bmi.code, bmi]]));
    expect(s[0]?.unit).toBeNull();
    expect(reviewReady(c, s)).toBe(false);
    expect(initLines(one([{ code: wbc.code, v: 5600, u: "/uL" }]), new Map([[wbc.code, wbc]]))[0]?.unit).toBe("/uL");
    const c2 = one([{ code: wbc.code, v: 5.6, u: "10^9/L" }]);
    expect(initLines(c2, new Map([[wbc.code, wbc]]))[0]?.unit).toBe(wbc.units[0]);
    expect(initLines(one([{ code: wbc.code, v: 5.6 }]), new Map([[wbc.code, wbc]]))[0]?.unit).toBeNull();
    const bmiNone = hit("loinc:39156-5");
    expect(initLines(one([{ code: bmiNone.code, v: 22 }]), new Map([[bmiNone.code, bmiNone]]))[0]?.unit).toBe(bmiNone.units[0]);
  });

  it("a unitless numeric metric (unit is the empty string) is ready without a unit", () => {
    const row = CATALOG.find((r) => r[2] === "" && r[3] !== "none" && r[3] !== "interval") as readonly string[];
    const m = hit(row[0] as string);
    const c = one([{ code: m.code, v: 1 }]);
    const s = initLines(c, new Map([[m.code, m]]));
    expect(s[0]?.unit).toBe("");
    expect(reviewReady(c, s)).toBe(true);
  });

  it("a text value matched to a numeric metric is not ready (it would be rejected and lost)", () => {
    const c = one([{ code: glu.code, v: "positive", u: "mg/dL" }]);
    const s = initLines(c, new Map([[glu.code, glu]]));
    expect(reviewReady(c, s)).toBe(false);
  });

  it("two lines on the same metric at the same time are blocked; the same metric at different times is a series and is fine", () => {
    const k = new Map([[glu.code, glu]]);
    const same = one([
      { code: glu.code, v: 90, u: "mg/dL" },
      { code: glu.code, v: 140, u: "mg/dL" },
    ]);
    expect(reviewReady(same, initLines(same, k))).toBe(false);
    const series = one([
      { code: glu.code, v: 90, u: "mg/dL", t: 1000 },
      { code: glu.code, v: 140, u: "mg/dL", t: 2000 },
    ]);
    expect(reviewReady(series, initLines(series, k))).toBe(true);
  });
});

describe("poll schedule", () => {
  it("is every 5 minutes, and every 30 seconds for an hour after the code was shown", () => {
    expect(nextDelay(0, 0)).toBe(SLOW_MS);
    expect(nextDelay(10, 100)).toBe(FAST_MS);
    expect(nextDelay(100, 100)).toBe(SLOW_MS);
  });

  function rig() {
    let t = 0;
    let visible = true;
    const timers: { fn: () => void; at: number; id: number }[] = [];
    let seq = 0;
    let onVis: () => void = () => {};
    const run = vi.fn(async () => {});
    const p = createPoller({
      run,
      now: () => t,
      visible: () => visible,
      onVisible: (fn) => {
        onVis = fn;
        return () => {
          onVis = () => {};
        };
      },
      setTimer: (fn, ms) => {
        const id = ++seq;
        timers.push({ fn, at: t + ms, id });
        return id;
      },
      clearTimer: (id) => {
        const i = timers.findIndex((x) => x.id === id);
        if (i >= 0) timers.splice(i, 1);
      },
    });
    const flush = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    const advance = async (ms: number) => {
      await flush();
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        t = next.at;
        next.fn();
        await flush();
      }
      t = end;
    };
    return {
      p,
      run,
      advance,
      timers,
      hide: () => (visible = false),
      show: () => {
        visible = true;
        onVis();
      },
    };
  }

  it("fetches once on open, then every 5 minutes", async () => {
    const r = rig();
    r.p.start();
    expect(r.run).toHaveBeenCalledTimes(1);
    await r.advance(SLOW_MS - 1);
    expect(r.run).toHaveBeenCalledTimes(1);
    await r.advance(1);
    expect(r.run).toHaveBeenCalledTimes(2);
    await r.advance(SLOW_MS);
    expect(r.run).toHaveBeenCalledTimes(3);
  });

  it("goes to every 30 seconds after boost, for one hour, then back to 5 minutes", async () => {
    const r = rig();
    r.p.start();
    r.p.boost();
    await r.advance(FAST_MS * 4);
    expect(r.run).toHaveBeenCalledTimes(1 + 4);
    await r.advance(60 * 60_000 - FAST_MS * 4);
    const during = r.run.mock.calls.length;
    expect(during).toBeGreaterThan(100);
    await r.advance(FAST_MS * 2);
    expect(r.run.mock.calls.length - during).toBeLessThanOrEqual(1);
  });

  it("does not fetch while the page is hidden, and fetches once when it comes back", async () => {
    const r = rig();
    r.p.start();
    r.hide();
    await r.advance(SLOW_MS * 3);
    expect(r.run).toHaveBeenCalledTimes(1);
    r.show();
    expect(r.run).toHaveBeenCalledTimes(2);
  });

  it("stop() clears the timer, ignores later visibility changes, and start() twice is one loop", async () => {
    const r = rig();
    r.p.start();
    r.p.start();
    expect(r.run).toHaveBeenCalledTimes(1);
    expect(r.timers.length).toBeLessThanOrEqual(1);
    r.p.stop();
    expect(r.timers).toHaveLength(0);
    r.show();
    await r.advance(SLOW_MS * 2);
    expect(r.run).toHaveBeenCalledTimes(1);
  });

  it("keeps going after a failed run", async () => {
    const r = rig();
    r.run.mockRejectedValueOnce(new Error("net"));
    r.p.start();
    await r.advance(SLOW_MS);
    expect(r.run).toHaveBeenCalledTimes(2);
  });
});
