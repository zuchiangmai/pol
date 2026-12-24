import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { cvdRecord } from "../src/client/lib/health/db/cvd.ts";
import { exportPlain, mergeFrom, upgradeForMerge } from "../src/client/lib/health/db/merge.ts";
import { begin, finish, type ObsRow, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const T = Date.UTC(2026, 11, 13, 12);
const DAY = 86_400_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const device = (): NodeDb => {
  const db = freshDb();
  seedMetrics(db);
  upgradeForMerge(db, T);
  return db;
};
const put = (db: NodeDb, src: { connector: string; externalId: string; name?: string }, rows: ObsRow[]) => {
  const { importId } = begin(db, src, "test");
  write(db, importId, rows);
  finish(db, importId, { now: T });
};
const LAB = { connector: "lab", externalId: "r1", name: "Lab" };
const WATCH = { connector: "apple", externalId: "w", name: "Watch" };
const SURVEY = {
  smoking: "never",
  diabetes: "no",
  bpMed: "no",
  lipidMed: "no",
  known: "no",
  fh: "no",
  ckd: "no",
  family: "no",
} as const;

describe("cvd record", () => {
  it("pairs total and HDL cholesterol entered by hand for one blood test and reads waist and eGFR entered by hand", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    const on = { date: "2026-05-02", tz_min: 480 };
    h.enterManual({
      entries: [
        { metric: "loinc:2093-3", value: 5.6, unit: "mmol/L", at: on },
        { metric: "loinc:2085-9", value: 1.3, unit: "mmol/L", at: on },
        { metric: "x:waist_circumference", value: 88, unit: "cm", at: on },
        { metric: "loinc:98979-8", value: 75, unit: "mL/min/{1.73_m2}", at: on },
      ],
    });
    const r = cvdRecord(db, T);
    expect(r.lipids?.tc.value).toBeCloseTo(5.6 * 38.6654, 1);
    expect(r.lipids?.hdl.value).toBeCloseTo(1.3 * 38.6654, 1);
    expect(r.lipids?.tc.at).toBe(r.lipids?.hdl.at);
    expect(r.waist?.value).toBeCloseTo(0.88, 5);
    expect(r.labs.egfr?.value).toBe(75);
  });

  it("writes answers and residence in one step and reads the latest answer", () => {
    const db = device();
    let now = T - 10 * DAY;
    const h = createHandlers(db, { now: () => now });
    h.cvdSurvey({ answers: SURVEY, settings: { "board.panel.cvd": "on", "cvd.region": "CN", "cvd.cn.chinese": "yes" }, tz_min: 480 });
    now = T - DAY;
    h.cvdSurvey({ answers: { ...SURVEY, smoking: "current" }, settings: {}, tz_min: 480 });
    const r = cvdRecord(db, T);
    expect(r).toMatchObject({ panel: true, region: "CN", chinese: "yes", north: null, answeredAt: T - DAY });
    expect(r.answers).toMatchObject({ smoking: "current", diabetes: "no", pregnant: null });
    const src = db.all<{ connector: string; n: number }>(
      "SELECT s.connector, count(*) AS n FROM observation o JOIN source s ON s.id = o.source_id GROUP BY 1",
    );
    expect(src).toEqual([{ connector: "survey", n: 16 }]);
  });

  it("rejects unknown answers and settings without writing anything", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    expect(() => h.cvdSurvey({ answers: { ...SURVEY, smoking: "yes" as "never" }, settings: {}, tz_min: 0 })).toThrow();
    expect(() => h.cvdSurvey({ answers: SURVEY, settings: { "cvd.region": "china" }, tz_min: 0 })).toThrow();
    expect(db.all("SELECT 1 FROM observation")).toEqual([]);
    expect(db.all("SELECT 1 FROM setting")).toEqual([]);
  });

  it("lets answers expire: pregnancy after 300 days, the rest after a year", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T - 320 * DAY });
    h.cvdSurvey({ answers: { ...SURVEY, pregnant: "no" }, settings: {}, tz_min: 0 });
    expect(cvdRecord(db, T).answers).toMatchObject({ pregnant: null, smoking: "never" });
    expect(cvdRecord(db, T + 60 * DAY).answers.smoking).toBeNull();
  });

  it("reads lab values in mg/dL from either unit, with flags and comparators", () => {
    const db = device();
    put(db, LAB, [
      { metric: "loinc:2093-3", start_ms: T - 30 * DAY, tz_min: 0, value: 5.2, unit: "mmol/L", detail: { printed: { flag: "H" } } },
      { metric: "loinc:2085-9", start_ms: T - 30 * DAY, tz_min: 0, value: 50, unit: "mg/dL" },
      { metric: "loinc:62238-1", start_ms: T - 30 * DAY, tz_min: 0, value: 90, detail: { comparator: ">" } },
      { metric: "loinc:43583-4", start_ms: T - 30 * DAY, tz_min: 0, value: 130 },
    ]);
    put(db, WATCH, [{ metric: "x:cholesterol_hdl", start_ms: T - 400 * DAY, tz_min: 0, value: 1.0 }]);
    const r = cvdRecord(db, T);
    expect(r.labs.tc?.value).toBeCloseTo(5.2 * 38.6654, 3);
    expect(r.labs.tc).toMatchObject({ unit: "mg/dL", flag: "H", connector: "lab", source: "Lab" });
    expect(r.labs.hdl).toMatchObject({ value: 50, at: T - 30 * DAY });
    expect(r.labs.egfr).toMatchObject({ value: 90, cmp: ">" });
    expect(r.labs.lpaMol).toMatchObject({ value: 130, unit: "nmol/L" });
    expect(r.labs.lpaMass).toBeUndefined();
  });

  it("skips a result dated in the future, keeping the latest real one", () => {
    const db = device();
    const row = (metric: string, at: number, value: number, unit: string): ObsRow => ({ metric, start_ms: at, tz_min: 0, value, unit });
    put(db, LAB, [
      row("loinc:2093-3", T - 30 * DAY, 200, "mg/dL"),
      row("loinc:2085-9", T - 30 * DAY, 50, "mg/dL"),
      row("loinc:2093-3", T + 400 * DAY, 300, "mg/dL"),
      row("loinc:2085-9", T + 400 * DAY, 90, "mg/dL"),
      row("loinc:18262-6", T + 6 * 3_600_000, 120, "mg/dL"),
    ]);
    const r = cvdRecord(db, T);
    expect(r.labs.tc?.value).toBe(200);
    expect(r.lipids).toMatchObject({ tc: { value: 200 }, hdl: { value: 50 } });
    expect(r.labs.ldl?.value).toBe(120);
  });

  it("averages blood pressure over the 7 days that end at the latest reading", () => {
    const db = device();
    const rows: ObsRow[] = [];
    for (const [d, s, dia] of [
      [20, 160, 100],
      [6, 130, 80],
      [4, 134, 84],
      [4.1, 138, 88],
      [2, 140, 90],
    ] as const) {
      rows.push({ metric: "loinc:8480-6", start_ms: T - d * DAY, tz_min: 0, value: s });
      rows.push({ metric: "loinc:8462-4", start_ms: T - d * DAY, tz_min: 0, value: dia });
    }
    put(db, WATCH, rows);
    const bp = cvdRecord(db, T).bp;
    expect(bp).toMatchObject({ value: 135.5, dbp: 85.5, n: 4, at: T - 2 * DAY, from: T - 6 * DAY, source: "Watch" });
    expect(bp?.days).toBe(3);
  });

  it("counts a blood pressure reading once when two sources hold it", () => {
    const db = device();
    const at = T - DAY;
    put(db, LAB, [
      { metric: "loinc:8480-6", start_ms: at, tz_min: 0, value: 150 },
      { metric: "loinc:8462-4", start_ms: at, tz_min: 0, value: 95 },
    ]);
    put(db, WATCH, [
      { metric: "loinc:8480-6", start_ms: at + 30_000, tz_min: 0, value: 150 },
      { metric: "loinc:8462-4", start_ms: at + 30_000, tz_min: 0, value: 95 },
      { metric: "loinc:8480-6", start_ms: T - 2 * DAY, tz_min: 0, value: 120 },
      { metric: "loinc:8462-4", start_ms: T - 2 * DAY, tz_min: 0, value: 75 },
    ]);
    expect(cvdRecord(db, T).bp).toMatchObject({ value: 135, dbp: 85, n: 2 });
  });

  it("pairs the newest total and HDL cholesterol from the same draw, skipping later single or bounded results", () => {
    const db = device();
    put(db, LAB, [
      { metric: "loinc:2093-3", start_ms: T - 30 * DAY, tz_min: 0, value: 220 },
      { metric: "loinc:2085-9", start_ms: T - 30 * DAY, tz_min: 0, value: 50 },
      { metric: "loinc:2093-3", start_ms: T - 2 * DAY, tz_min: 0, value: 230 },
      { metric: "loinc:2085-9", start_ms: T - DAY, tz_min: 0, value: 45, detail: { comparator: "<" } },
    ]);
    const r = cvdRecord(db, T);
    expect(r.labs.tc?.value).toBe(230);
    expect(r.lipids).toMatchObject({ tc: { value: 220, at: T - 30 * DAY }, hdl: { value: 50, at: T - 30 * DAY } });
  });

  it("averages resting heart rate and HRV over 30 days", () => {
    const db = device();
    put(db, WATCH, [
      { metric: "loinc:40443-4", start_ms: T - 40 * DAY, tz_min: 0, value: 90 },
      { metric: "loinc:40443-4", start_ms: T - 10 * DAY, tz_min: 0, value: 60 },
      { metric: "loinc:40443-4", start_ms: T - 5 * DAY, tz_min: 0, value: 62 },
      { metric: "x:hrv", start_ms: T - 5 * DAY, tz_min: 0, value: 40 },
    ]);
    const r = cvdRecord(db, T);
    expect(r.restingHr?.value).toBe(61);
    expect(r.hrv?.value).toBe(40);
  });

  it("syncs answers and settings to another device", () => {
    const a = device();
    createHandlers(a, { now: () => T }).cvdSurvey({
      answers: SURVEY,
      settings: { "board.panel.cvd": "on", "cvd.region": "FR", "cvd.nudge.lpa": T },
      tz_min: 60,
    });
    const b = device();
    const dir = mkdtempSync(join(tmpdir(), "pol-cvd-"));
    dirs.push(dir);
    const path = join(dir, "a.db");
    exportPlain(a, path);
    mergeFrom(b, path, { now: Math.max(T, Date.now()) });
    const r = cvdRecord(b, T);
    expect(r).toMatchObject({ panel: true, region: "FR", dismissed: { add: null, lpa: T, bp: null, flag: null } });
    expect(r.answers).toEqual(cvdRecord(a, T).answers);
  });
});
