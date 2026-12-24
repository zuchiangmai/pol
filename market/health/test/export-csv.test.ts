import { describe, expect, it } from "vitest";
import { type CsvLabels, csvHead, csvRows, type ExportRow } from "../src/client/export/export-csv.ts";
import { GROUPS, groupOf } from "../src/client/export-groups.ts";
import { sourceName } from "../src/client/names.ts";

const m = (code: string, name: string, unit = "") => ({ code, name, unit });

describe("groupOf", () => {
  it("puts wearables, body composition and routine labs in the ordinary groups", () => {
    expect(groupOf(m("loinc:29463-7", "Body Weight", "kg"))).toBe("body");
    expect(groupOf(m("x:seca/phase_angle", "seca Phase Angle", "deg"))).toBe("body");
    expect(groupOf(m("x:daily_deep_sleep", "Daily Deep Sleep", "ms"))).toBe("sleep");
    expect(groupOf(m("x:hrv_rmssd", "HRV Rmssd", "ms"))).toBe("cardio");
    expect(groupOf(m("x:recovery_score", "Recovery Score", "%"))).toBe("cardio");
    expect(groupOf(m("x:strain", "Strain", "{score}"))).toBe("activity");
    for (const code of ["loinc:2345-7", "loinc:718-7", "loinc:2093-3", "loinc:1742-6", "loinc:2160-0", "loinc:5803-2", "loinc:62292-8"])
      expect(groupOf(m(code, "x", "mg/dL")), code).toBe("lab");
  });

  it("puts infectious tests, tumour markers, user-created metrics and any other lab in the sensitive groups", () => {
    expect(groupOf(m("loinc:16935-9", "HBV surface Ab Ser-aCnc", "m[IU]/mL"))).toBe("infectious");
    expect(groupOf(m("loinc:22322-2", "Hepatitis B virus surface Ab [Presence] in Serum"))).toBe("infectious");
    expect(groupOf(m("loinc:19171-8", "AFP Amn-aCnc", "[IU]/mL"))).toBe("tumor");
    expect(groupOf(m("x:ocr/rdw-sd.fl", "RDW-SD", "fL"))).toBe("custom");
    expect(groupOf(m("loinc:5196-1", "Hepatitis B virus surface Ag [Presence] in Serum", ""))).toBe("infectious");
    expect(groupOf(m("loinc:2039-6", "Carcinoembryonic Ag [Mass/volume] in Serum or Plasma", "ng/mL"))).toBe("tumor");
    expect(groupOf(m("loinc:2986-8", "Testosterone [Mass/volume] in Serum or Plasma", "ng/dL"))).toBe("repro");
    expect(groupOf(m("loinc:2276-4", "Ferritin [Mass/volume] in Serum or Plasma", "ng/mL"))).toBe("lab_other");
    expect(groupOf(m("x:something_odd", "Something Odd", ""))).toBe("other");
    const sensitive = GROUPS.filter((g) => g.sensitive).map((g) => g.key);
    expect(sensitive).toEqual(["infectious", "tumor", "repro", "custom", "lab_other", "other"]);
  });
});

const H = 3_600_000;
const AT = Date.UTC(2026, 10, 18, 0, 30);
const row = (over: Partial<ExportRow> = {}): ExportRow => ({
  code: "loinc:29463-7",
  name: "Body Weight",
  unit: "kg",
  agg: "instant",
  start_ms: AT,
  end_ms: null,
  tz_min: 420,
  value: 87.25,
  corrected: false,
  source: "whoop",
  ...over,
});
const labels = {
  head: ["日期", "时间", "时区", "结束时间", "类别", "指标", "数值", "单位", "参考范围", "高低", "来源", "指标编号"],
  group: (g: string) => `组:${g}`,
  name: (code: string, name: string) => (code === "loinc:29463-7" ? "体重" : name),
  unit: (u: string) => (u === "/min" ? "次/分" : u),
  text: (s: string) => (s === "Positive" ? "阳性" : s),
  source: (s: string) => `源:${s}`,
  sex: "性别",
  birth: "出生年月",
};
const parse = (csv: string) => csv.replace(/^﻿/, "").trimEnd().split("\r\n");

const buildCsv = (rows: ExportRow[], o: { dateOnly: boolean; labels: CsvLabels; basic?: { sex: string; birth: string } }) =>
  csvHead(o) + csvRows(rows, o);

describe("buildCsv", () => {
  it("starts with a BOM, uses the interface-language header, local date, time and offset, and sorts by time", () => {
    const csv = buildCsv([row({ start_ms: AT + H, value: 86 }), row()], { dateOnly: false, labels });
    expect(csv.startsWith("﻿")).toBe(true);
    const lines = parse(csv);
    expect(lines[0]).toBe(labels.head.join(","));
    expect(lines[1]).toBe("2026-11-18,07:30,+07:00,,组:body,体重,87.25,kg,,,源:whoop,loinc:29463-7");
    expect(lines[2]).toContain(",08:30,");
  });

  it("writes durations kept in ms as minutes, intervals as their length with an end time, and only the date when asked", () => {
    const sleep = row({ code: "x:daily_deep_sleep", name: "Daily Deep Sleep", unit: "ms", value: 4_352_140 });
    const bed = row({
      code: "loinc:103213-5",
      name: "Sleep In Bed",
      unit: "",
      agg: "interval",
      value: null,
      start_ms: AT - 8 * H,
      end_ms: AT,
    });
    const [, a, b] = parse(buildCsv([sleep, bed], { dateOnly: false, labels }));
    expect(b).toContain(",72.5,min,");
    expect(a).toBe("2026-11-17,23:30,+07:00,2026-11-18 07:30,组:sleep,Sleep In Bed,480,min,,,源:whoop,loinc:103213-5");
    const [, d] = parse(buildCsv([bed], { dateOnly: true, labels }));
    expect(d?.startsWith("2026-11-17,,,2026-11-18,")).toBe(true);
  });

  it("keeps a censored value's comparator, translates text results, and carries the printed range and flag", () => {
    const lines = parse(
      buildCsv(
        [
          row({ code: "loinc:1742-6", name: "ALT", unit: "U/L", value: 0.5, cmp: "<", ref: "0-40", flag: "L" }),
          row({ code: "loinc:22322-2", name: "HBsAb", unit: "", agg: "none", value: "Positive", start_ms: AT + 1 }),
          row({ code: "loinc:8867-4", name: "Heart Rate", unit: "/min", value: 61.000000000000014, start_ms: AT + 2 }),
        ],
        { dateOnly: false, labels },
      ),
    );
    expect(lines[1]).toContain(",<0.5,U/L,0-40,↓,");
    expect(lines[2]).toContain(",阳性,,");
    expect(lines[3]).toContain(",61,次/分,");
  });

  it("quotes commas, quotes and line breaks, and defuses spreadsheet formulas but not negative numbers", () => {
    const lines = buildCsv(
      [
        row({ code: "x:ocr/a", name: 'A, "B"\nC', agg: "none", value: "=HYPERLINK(1)" }),
        row({ code: "x:ocr/b", name: "B", agg: "none", value: "-", start_ms: AT + 1 }),
        row({ code: "x:seca/z", name: "Z", value: -0.2, start_ms: AT + 2 }),
        row({ code: "x:ocr/c", name: "C", agg: "none", value: "@SUM", start_ms: AT + 3 }),
      ],
      { dateOnly: false, labels },
    );
    expect(lines).toContain('"A, ""B""\nC"');
    expect(lines).toContain(",'=HYPERLINK(1),");
    expect(lines).toContain(",-,");
    expect(lines).toContain(",-0.2,");
    expect(lines).toContain(",'@SUM,");
  });

  it("adds sex and birth month as the first rows only when given", () => {
    const lines = parse(buildCsv([row()], { dateOnly: false, labels, basic: { sex: "男", birth: "1990-05" } }));
    expect(lines[1]).toBe(",,,,,性别,男,,,,,");
    expect(lines[2]).toBe(",,,,,出生年月,1990-05,,,,,");
    expect(parse(buildCsv([row()], { dateOnly: false, labels })).length).toBe(2);
  });
});

describe("exportRows（库）", () => {
  it("returns confirmed rows from the start time on, with the corrected value, only the needed fields, and never the identifiers kept in detail", async () => {
    const { createHandlers } = await import("../src/client/db/handlers.ts");
    const { seedMetrics } = await import("../src/client/lib/health/metrics/catalog.ts");
    const { begin, finish, write } = await import("../src/client/lib/health/db/write.ts");
    const { freshDb } = await import("./sqlite.ts");
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, { now: () => AT });
    const put = (src: { connector: string; externalId: string }, rows: Parameters<typeof write>[2]) => {
      const { importId } = begin(db, src, "test");
      write(db, importId, rows);
      finish(db, importId);
    };
    put({ connector: "whoop", externalId: "10129" }, [
      { metric: "x:recovery_score", start_ms: AT, tz_min: 420, value: 44, detail: { whoop: "93845" } },
    ]);
    put({ connector: "ocr", externalId: "" }, [
      {
        metric: "loinc:1742-6",
        start_ms: AT - H,
        tz_min: 420,
        value: 0.5,
        unit: "U/L",
        detail: { comparator: "<", printed: { name: "谷丙转氨酶", ref: "0-40", flag: "L", text: "姓名：张三 谷丙转氨酶 <0.5 U/L" } },
      },
    ]);
    put({ connector: "manual", externalId: "" }, [
      {
        metric: "loinc:29463-7",
        start_ms: AT - 100 * 24 * H,
        tz_min: 420,
        value: 70,
        unit: "kg",
        detail: { raw: { value: 70, unit: "kg" } },
      },
    ]);
    const rows = h.exportRows({ from: AT - 30 * 24 * H });
    expect(rows.map((r) => r.code).sort()).toEqual(["loinc:1742-6", "x:recovery_score"]);
    const alt = rows.find((r) => r.code === "loinc:1742-6");
    expect(alt).toEqual({
      code: "loinc:1742-6",
      name: "Alanine aminotransferase",
      unit: "U/L",
      agg: "instant",
      start_ms: AT - H,
      end_ms: null,
      tz_min: 420,
      value: 0.5,
      corrected: false,
      source: "ocr",
      cmp: "<",
      ref: "0-40",
      flag: "L",
    });
    const json = JSON.stringify(rows);
    for (const leak of ["10129", "93845", "张三", "姓名", "raw"]) expect(json, leak).not.toContain(leak);
    expect(h.exportRows({ from: 0 }).length).toBe(3);
  });
});

describe("复查第一轮（2026-11-18）", () => {
  it("files reproductive and menstrual records, any unusual lab and every infection where they belong", () => {
    expect(groupOf(m("x:reproductive_sexual_activity", "Reproductive Sexual Activity"))).toBe("repro");
    expect(groupOf(m("x:female_menstrual_cycle_phase", "Female Menstrual Cycle Phase"))).toBe("repro");
    expect(groupOf(m("x:reproductive_menstruation_flow", "Reproductive Menstruation Flow"))).toBe("repro");
    for (const [code, name] of [
      ["loinc:1795-4", "Amylase [Enzymatic activity/volume] in Serum or Plasma"],
      ["loinc:2915-7", "Renin [Enzymatic activity/volume] in Plasma"],
      ["loinc:1777-2", "Alkaline phosphatase.bone [Enzymatic activity/volume] in Serum or Plasma"],
    ] as const)
      expect(groupOf(m(code, name, "U/L")), code).toBe("lab_other");
    expect(groupOf(m("loinc:23876-6", "HIV1 RNA [#/volume] in Plasma", "{copies}/mL"))).toBe("infectious");
    expect(groupOf(m("loinc:5334-8", "Rubella virus IgG Ab", "[IU]/mL"))).toBe("infectious");
    expect(groupOf(m("loinc:x1", "Helicobacter pylori Ab", ""))).toBe("infectious");
    expect(groupOf(m("loinc:x2", "Cladosporium sphaerospermum IgE Ab", "k[IU]/L"))).not.toBe("repro");
  });

  it("defuses a leading minus unless the whole cell is a number, and defuses units too", () => {
    const csv = buildCsv(
      [
        row({ code: "x:ocr/a", name: "A", agg: "none", value: "-2+3+cmd|' /C calc'!A0" }),
        row({ code: "x:ocr/b", name: "B", unit: "=1+1", value: 5, start_ms: AT + 1 }),
        row({ code: "x:ocr/c", name: "C", agg: "none", value: "-1.5", start_ms: AT + 2 }),
      ],
      { dateOnly: false, labels },
    );
    expect(csv).toContain(",'-2+3+cmd|' /C calc'!A0,");
    expect(csv).toContain(",5,'=1+1,");
    expect(csv).toContain(",-1.5,");
  });

  it("a corrected value drops the old comparator, flag and printed range; a date-only entry has no time", () => {
    const [, a, b] = parse(
      buildCsv(
        [
          row({ code: "loinc:1742-6", name: "ALT", unit: "U/L", value: 0.3, cmp: "<", ref: "0-40", flag: "L", corrected: true }),
          row({ code: "loinc:29463-7", value: 70, dayOnly: true, start_ms: AT + 1 }),
        ],
        { dateOnly: false, labels },
      ),
    );
    expect(a).toContain(",0.3,U/L,,,");
    expect(b?.startsWith("2026-11-18,,,")).toBe(true);
  });

  it("writes every duration of a metric in minutes, but leaves heart rate variability in ms", () => {
    const lines = parse(
      buildCsv(
        [
          row({ code: "x:daily_rem_sleep", name: "Daily REM Sleep", unit: "ms", value: 30_000 }),
          row({ code: "x:hrv_rmssd", name: "HRV Rmssd", unit: "ms", value: 70_000, start_ms: AT + 1 }),
        ],
        { dateOnly: false, labels },
      ),
    );
    expect(lines[1]).toContain(",0.5,min,");
    expect(lines[2]).toContain(",70000,ms,");
  });
});

describe("复查第二轮（2026-11-18）", () => {
  it("puts hormone indices with reproductive health, and routine glucose codes with routine labs", () => {
    expect(groupOf(m("x:sleep_female_hormone_index", "Sleep Female Hormone Index"))).toBe("repro");
    for (const code of ["loinc:15074-8", "loinc:32016-8", "loinc:17856-6"]) expect(groupOf(m(code, "Glucose", "mmol/L")), code).toBe("lab");
  });
  it("converts only real sleep durations to minutes: sleep HRV and timestamps keep their unit; a formula after spaces is defused", () => {
    const lines = parse(
      buildCsv(
        [
          row({ code: "x:daily_sleep_avg_hrv", name: "Daily Sleep Avg HRV", unit: "ms", value: 45 }),
          row({ code: "x:sleep_start_time", name: "Sleep Start Time", unit: "ms", value: 1_700_000_000_000, start_ms: AT + 1 }),
          row({ code: "x:daily_awake_time", name: "Daily Awake Time", unit: "ms", value: 600_000, start_ms: AT + 2 }),
          row({ code: "x:ocr/z", name: "Z", agg: "none", value: "  =cmd", start_ms: AT + 3 }),
        ],
        { dateOnly: false, labels },
      ),
    );
    expect(lines[1]).toContain(",45,ms,");
    expect(lines[2]).toContain(",1700000000000,ms,");
    expect(lines[3]).toContain(",10,min,");
    expect(lines[4]).toContain(",'  =cmd,");
  });
});

describe("buildCsv, the code and source columns", () => {
  it("defuses a spreadsheet formula in the measure code and in the source, as a merged backup could carry them", () => {
    const csv = buildCsv([row({ code: "=HYPERLINK(1)", source: "@cmd" })], {
      dateOnly: false,
      labels: { ...labels, source: (s: string) => s },
    });
    expect(csv).toContain(",'@cmd,'=HYPERLINK(1)\r\n");
  });
});

it("names every source a person can have in their own words, never by its code", () => {
  for (const c of ["manual", "ocr", "apple_health", "lab", "staff", "room", "survey", "something_new"]) expect(sourceName(c)).not.toBe(c);
});
