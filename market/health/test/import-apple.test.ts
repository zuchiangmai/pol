import { deflateSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { type AppleRow, createAppleParser } from "../src/client/lib/health/import/apple.ts";
import { entryChunks, listEntries, mainXml } from "../src/client/lib/health/import/zip.ts";

const enc = new TextEncoder();
const blobRead = (b: Uint8Array) => async (pos: number, len: number) => b.subarray(pos, pos + len);

describe("zip", () => {
  it("lists entries from the central directory and inflates one entry in small chunks", async () => {
    const big = "x".repeat(200_000);
    const zip = zipSync({
      "apple_health_export/导出.xml": enc.encode(`<HealthData>${big}</HealthData>`),
      "apple_health_export/export_cda.xml": enc.encode("<cda/>"),
      "apple_health_export/electrocardiograms/ecg.csv": enc.encode("a,b"),
    });
    const read = blobRead(zip);
    const entries = await listEntries(read, zip.length);
    expect(entries.map((e) => e.name).sort()).toEqual([
      "apple_health_export/electrocardiograms/ecg.csv",
      "apple_health_export/export_cda.xml",
      "apple_health_export/导出.xml",
    ]);
    const main = mainXml(entries);
    expect(main?.name).toBe("apple_health_export/导出.xml");
    let text = "";
    const dec = new TextDecoder();
    for await (const chunk of entryChunks(read, main as NonNullable<typeof main>, 4096)) text += dec.decode(chunk, { stream: true });
    expect(text).toBe(`<HealthData>${big}</HealthData>`);
  });

  it("picks the English export.xml too, and rejects something that is not a zip", async () => {
    const zip = zipSync({ "apple_health_export/export.xml": enc.encode("<HealthData/>") });
    expect(mainXml(await listEntries(blobRead(zip), zip.length))?.name).toBe("apple_health_export/export.xml");
    const junk = deflateSync(enc.encode("not a zip"));
    await expect(listEntries(blobRead(junk), junk.length)).rejects.toMatchObject({ code: "not_zip" });
  });
});

const rec = (type: string, attrs: Record<string, string>, close = "/>") =>
  ` <Record type="${type}" ${Object.entries(attrs)
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ")}${close}`;
const W = "Watch &amp; Co";
const WD = "Watch & Co";

function parse(lines: string[], chunk = 37) {
  const out: AppleRow[] = [];
  const p = createAppleParser({ onRows: (rows) => out.push(...rows) });
  const text = `<?xml version="1.0"?>\n<HealthData locale="zh_CN">\n${lines.join("\n")}\n</HealthData>\n`;
  for (let i = 0; i < text.length; i += chunk) p.push(text.slice(i, i + chunk));
  p.end();
  return { out, stats: p.stats() };
}

describe("createAppleParser", () => {
  it("maps instant readings with the local offset, converts Apple's units, and decodes the source name", () => {
    const { out } = parse([
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: W,
        unit: "count/min",
        startDate: "2026-11-18 07:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "62",
      }),
      rec("HKQuantityTypeIdentifierOxygenSaturation", {
        sourceName: W,
        unit: "%",
        startDate: "2026-11-18 07:01:00 +0800",
        endDate: "2026-11-18 07:01:00 +0800",
        value: "0.97",
      }),
      rec("HKQuantityTypeIdentifierWalkingSpeed", {
        sourceName: "iPhone",
        unit: "km/hr",
        startDate: "2026-11-18 07:02:00 -0530",
        endDate: "2026-11-18 07:03:00 -0530",
        value: "3.6",
      }),
      rec(
        "HKQuantityTypeIdentifierHeight",
        { sourceName: "iPhone", unit: "cm", startDate: "2026-11-18 08:00:00 +0800", endDate: "2026-11-18 08:00:00 +0800", value: "174" },
        ">",
      ),
      '  <MetadataEntry key="HKWasUserEntered" value="1"/>',
      " </Record>",
    ]);
    expect(out).toEqual([
      { source: WD, metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 17, 23, 0), tz_min: 480, value: 62, unit: "/min" },
      { source: WD, metric: "loinc:59408-5", start_ms: Date.UTC(2026, 10, 17, 23, 1), tz_min: 480, value: 97, unit: "%" },
      { source: "iPhone", metric: "x:walking_speed", start_ms: Date.UTC(2026, 10, 18, 12, 32), tz_min: -330, value: 3.6, unit: "km/h" },
      { source: "iPhone", metric: "loinc:8302-2", start_ms: Date.UTC(2026, 10, 18, 0, 0), tz_min: 480, value: 174, unit: "cm" },
    ]);
  });

  it("adds cumulative counts per source and 15-minute slot, and writes sleep stages as intervals", () => {
    const step = (src: string, at: string, v: string) =>
      rec("HKQuantityTypeIdentifierStepCount", {
        sourceName: src,
        unit: "count",
        startDate: `2026-11-18 ${at} +0800`,
        endDate: `2026-11-18 ${at} +0800`,
        value: v,
      });
    const { out } = parse([
      step(W, "09:05:00", "100"),
      step(W, "09:55:00", "50"),
      step("iPhone", "09:10:00", "120"),
      step(W, "10:01:00", "7"),
      rec("HKQuantityTypeIdentifierDistanceWalkingRunning", {
        sourceName: W,
        unit: "km",
        startDate: "2026-11-18 09:00:00 +0800",
        endDate: "2026-11-18 09:10:00 +0800",
        value: "0.5",
      }),
      rec("HKCategoryTypeIdentifierSleepAnalysis", {
        sourceName: W,
        startDate: "2026-11-17 23:30:00 +0800",
        endDate: "2026-11-18 00:10:00 +0800",
        value: "HKCategoryValueSleepAnalysisAsleepDeep",
      }),
      rec("HKCategoryTypeIdentifierSleepAnalysis", {
        sourceName: W,
        startDate: "2026-11-17 23:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "HKCategoryValueSleepAnalysisInBed",
      }),
    ]);
    const h9 = Date.UTC(2026, 10, 18, 1);
    const Q = 15 * 60_000;
    const steps = out
      .filter((r) => r.metric === "loinc:55423-8")
      .sort((a, b) => a.start_ms - b.start_ms || a.source.localeCompare(b.source));
    expect(steps).toEqual([
      { source: "iPhone", metric: "loinc:55423-8", start_ms: h9, end_ms: h9 + Q, tz_min: 480, value: 120, unit: "{#}" },
      { source: WD, metric: "loinc:55423-8", start_ms: h9, end_ms: h9 + Q, tz_min: 480, value: 100, unit: "{#}" },
      { source: WD, metric: "loinc:55423-8", start_ms: h9 + 3 * Q, end_ms: h9 + 4 * Q, tz_min: 480, value: 50, unit: "{#}" },
      { source: WD, metric: "loinc:55423-8", start_ms: h9 + 4 * Q, end_ms: h9 + 5 * Q, tz_min: 480, value: 7, unit: "{#}" },
    ]);
    expect(out.find((r) => r.metric === "loinc:112427-0")).toMatchObject({ value: 500, unit: "m", start_ms: h9 });
    expect(out.find((r) => r.metric === "x:sleep_asleep_deep")).toEqual({
      source: WD,
      metric: "x:sleep_asleep_deep",
      start_ms: Date.UTC(2026, 10, 17, 15, 30),
      end_ms: Date.UTC(2026, 10, 17, 16, 10),
      tz_min: 480,
      value: null,
    });
    expect(out.find((r) => r.metric === "loinc:103213-5")).toMatchObject({ value: null });
  });

  it("counts records it does not import, and skips broken lines instead of failing", () => {
    const { out, stats } = parse([
      rec("HKQuantityTypeIdentifierDietaryProtein", {
        sourceName: W,
        unit: "g",
        startDate: "2026-11-18 07:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "10",
      }),
      rec("HKQuantityTypeIdentifierHeartRate", { sourceName: W, unit: "count/min", startDate: "garbage", endDate: "garbage", value: "62" }),
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: W,
        unit: "count/min",
        startDate: "2026-11-18 07:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "NaN",
      }),
      ' <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30"/>',
    ]);
    expect(out).toEqual([]);
    expect(stats).toMatchObject({ records: 3, mapped: 0, skippedTypes: { HKQuantityTypeIdentifierDietaryProtein: 1 }, broken: 2 });
  });
});

describe("复查第一轮（Apple 导入，2026-11-18）", () => {
  it("buckets cumulative counts in 15-minute UTC slots: never across a local midnight in any zone, and the same sample keeps its slot whatever zone the export was made in", () => {
    const at = (when: string) =>
      parse([
        rec("HKQuantityTypeIdentifierStepCount", { sourceName: "iPhone", unit: "count", startDate: when, endDate: when, value: "500" }),
      ]).out[0] as AppleRow;
    const a = at("2026-11-19 09:10:00 +0800");
    const b = at("2026-11-19 06:40:00 +0530");
    expect(a.start_ms).toBe(b.start_ms);
    expect(a.end_ms).toBe(a.start_ms + 15 * 60_000);
    const c = at("2026-11-19 00:10:00 +0530");
    expect(new Date(c.start_ms + c.tz_min * 60_000).toISOString().slice(0, 16)).toBe("2026-11-19T00:00");
  });
  it("spreads a long sample over the slots it covers, so steps after midnight count on the next day", () => {
    const { out } = parse([
      rec("HKQuantityTypeIdentifierStepCount", {
        sourceName: "iPhone",
        unit: "count",
        startDate: "2026-11-18 23:50:00 +0800",
        endDate: "2026-11-19 08:50:00 +0800",
        value: "9000",
      }),
    ]);
    const midnight = Date.parse("2026-11-19T00:00:00+08:00");
    const sum = (rows: AppleRow[]) => rows.reduce((n, r) => n + (r.value as number), 0);
    expect(sum(out)).toBe(9000);
    expect(sum(out.filter((r) => r.start_ms < midnight))).toBe(167);
    expect(out.every((r) => Number.isInteger(r.value))).toBe(true);
  });
  it("rejects impossible dates and survives an out-of-range character entity", () => {
    const { out, stats } = parse([
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: "&#x110000;",
        unit: "count/min",
        startDate: "2026-11-18 07:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "60",
      }),
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: "W",
        unit: "count/min",
        startDate: "2026-02-30 07:00:00 +0800",
        endDate: "2026-02-30 07:00:00 +0800",
        value: "60",
      }),
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: "W",
        unit: "count/min",
        startDate: "2026-11-18 24:00:00 +0800",
        endDate: "2026-11-18 24:00:00 +0800",
        value: "60",
      }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.source).toBe("&#x110000;");
    expect(stats.broken).toBe(2);
  });
});

describe("zip with a comment", () => {
  it("does not mistake end-record bytes inside the comment for the real end record", async () => {
    const zip = zipSync({ "apple_health_export/export.xml": enc.encode("<HealthData/>") });
    const comment = new Uint8Array(22);
    comment.set([0x50, 0x4b, 0x05, 0x06], 4);
    const withComment = new Uint8Array(zip.length + comment.length);
    withComment.set(zip);
    withComment.set(comment, zip.length);
    withComment[zip.length - 2] = comment.length;
    const entries = await listEntries(blobRead(withComment), withComment.length);
    expect(entries.map((e) => e.name)).toEqual(["apple_health_export/export.xml"]);
  });
});

describe("importApple（库）", () => {
  const xml = (hr: string) =>
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<HealthData>",
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: W,
        unit: "count/min",
        startDate: "2026-11-18 07:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: hr,
      }),
      rec("HKQuantityTypeIdentifierStepCount", {
        sourceName: "iPhone",
        unit: "count",
        startDate: "2026-11-18 09:05:00 +0800",
        endDate: "2026-11-18 09:06:00 +0800",
        value: "100",
      }),
      rec("HKQuantityTypeIdentifierStepCount", {
        sourceName: "iPhone",
        unit: "count",
        startDate: "2026-11-18 09:15:00 +0800",
        endDate: "2026-11-18 09:16:00 +0800",
        value: "20",
      }),
      rec("HKCategoryTypeIdentifierSleepAnalysis", {
        sourceName: W,
        startDate: "2026-11-17 23:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "HKCategoryValueSleepAnalysisInBed",
      }),
      rec("HKQuantityTypeIdentifierDietaryProtein", {
        sourceName: W,
        unit: "g",
        startDate: "2026-11-18 07:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "10",
      }),
      "</HealthData>",
    ].join("\n");
  const zipOf = (hr: string) =>
    new Blob([zipSync({ "apple_health_export/导出.xml": enc.encode(xml(hr)), "apple_health_export/export_cda.xml": enc.encode("<x/>") })]);

  it("imports each device as its own source, sums steps per 15-minute slot, reports progress, and a second import of a newer export updates instead of adding rows", async () => {
    const { createHandlers } = await import("../src/client/db/handlers.ts");
    const { seedMetrics } = await import("../src/client/lib/health/metrics/catalog.ts");
    const { freshDb } = await import("./sqlite.ts");
    const db = freshDb();
    seedMetrics(db);
    const progress: number[] = [];
    const h = createHandlers(db, { now: () => Date.UTC(2026, 10, 18), progress: (p) => progress.push(p.done / p.total) });
    const r = await h.importApple({ file: zipOf("62") });
    expect(r).toMatchObject({ written: 4, rejected: {}, records: 5, skipped: 1, broken: 0, sources: 2 });
    expect(progress.at(-1)).toBe(1);
    const latest = Object.fromEntries((await h.latest()).map((x) => [x.code, x]));
    expect(latest["loinc:8867-4"]).toMatchObject({ value: 62, connector: "apple_health", sourceName: "Watch & Co" });
    expect(latest["loinc:55423-8"]).toMatchObject({ value: 120, connector: "apple_health", sourceName: "iPhone" });
    const count = () => Number(db.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0]?.n);
    const slots = db.all<{ value: number }>(
      "SELECT o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = 'loinc:55423-8' ORDER BY o.start_ms",
    );
    expect(slots.map((r) => Number(r.value))).toEqual([100, 20]);
    const n = count();
    await h.importApple({ file: zipOf("64") });
    expect(count()).toBe(n);
    expect(Object.fromEntries((await h.latest()).map((x) => [x.code, x]))["loinc:8867-4"]?.value).toBe(64);
  });

  it("refuses a file that is not an Apple Health export, and leaves nothing half-written", async () => {
    const { createHandlers } = await import("../src/client/db/handlers.ts");
    const { seedMetrics } = await import("../src/client/lib/health/metrics/catalog.ts");
    const { freshDb } = await import("./sqlite.ts");
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, {});
    await expect(h.importApple({ file: new Blob([enc.encode("hello")]) })).rejects.toMatchObject({ code: "not_apple" });
    await expect(h.importApple({ file: new Blob([zipSync({ "x/readme.txt": enc.encode("hi") })]) })).rejects.toMatchObject({
      code: "not_apple",
    });
    expect(db.all("SELECT * FROM import")).toEqual([]);
  });

  it("a re-import that fails halfway (or a crash) leaves the earlier import's data exactly as it was", async () => {
    const { createHandlers } = await import("../src/client/db/handlers.ts");
    const { seedMetrics } = await import("../src/client/lib/health/metrics/catalog.ts");
    const { freshDb } = await import("./sqlite.ts");
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, {});
    await h.importApple({ file: zipOf("62") });
    const before = db.all("SELECT metric_id, start_ms, source_id, value, import_id FROM observation ORDER BY 1, 2, 3");
    let sawOverwrite = false;
    const many = Array.from({ length: 6000 }, (_, i) =>
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: W,
        unit: "count/min",
        startDate: `2026-11-1${(i % 9) + 1} 0${i % 10}:${String(i % 60).padStart(2, "0")}:00 +0800`,
        endDate: "x",
        value: String(60 + (i % 30)),
      }),
    );
    const good = zipSync({ "apple_health_export/导出.xml": enc.encode([xml("99"), ...many, "</HealthData>"].join("\n")) }, { level: 0 });
    const half = good.length * 0.85;
    const flaky = {
      size: good.length,
      slice: (a: number, b: number) => ({
        arrayBuffer: async () => {
          if (a > half && b - a === 64 * 1024) {
            sawOverwrite = Number(db.all<{ n: number }>("SELECT count(*) AS n FROM observation WHERE value = 99")[0]?.n) > 0;
            throw new Error("read failed");
          }
          return good.slice(a, b).buffer;
        },
      }),
    } as unknown as Blob;
    await expect(h.importApple({ file: flaky })).rejects.toBeTruthy();
    expect(sawOverwrite).toBe(true);
    expect(db.all("SELECT metric_id, start_ms, source_id, value, import_id FROM observation ORDER BY 1, 2, 3")).toEqual(before);
    expect(db.all("SELECT count(*) AS n FROM import WHERE status <> 'done'")).toEqual([{ n: 0 }]);
  });
});

describe("复查第四轮（Apple 导入，2026-11-18）", () => {
  it("converts US units, keeps percentages free of float noise, and rejects second 60", () => {
    const { out, stats } = parse([
      rec("HKQuantityTypeIdentifierWalkingSpeed", {
        sourceName: "W",
        unit: "mi/hr",
        startDate: "2026-11-18 07:00:00 +0800",
        endDate: "2026-11-18 07:00:00 +0800",
        value: "3",
      }),
      rec("HKQuantityTypeIdentifierStairAscentSpeed", {
        sourceName: "W",
        unit: "ft/s",
        startDate: "2026-11-18 07:01:00 +0800",
        endDate: "2026-11-18 07:01:00 +0800",
        value: "1",
      }),
      rec("HKQuantityTypeIdentifierBodyMass", {
        sourceName: "W",
        unit: "st",
        startDate: "2026-11-18 07:02:00 +0800",
        endDate: "2026-11-18 07:02:00 +0800",
        value: "10",
      }),
      rec("HKQuantityTypeIdentifierOxygenSaturation", {
        sourceName: "W",
        unit: "%",
        startDate: "2026-11-18 07:03:00 +0800",
        endDate: "2026-11-18 07:03:00 +0800",
        value: "0.29",
      }),
      rec("HKQuantityTypeIdentifierHeartRate", {
        sourceName: "W",
        unit: "count/min",
        startDate: "2026-11-18 07:04:60 +0800",
        endDate: "x",
        value: "60",
      }),
    ]);
    expect(out.map((r) => [r.metric, r.unit, r.value])).toEqual([
      ["x:walking_speed", "[mi_i]/h", 3],
      ["loinc:112431-2", "[ft_i]/s", 1],
      ["loinc:29463-7", "[stone_av]", 10],
      ["loinc:59408-5", "%", 29],
    ]);
    expect(stats.broken).toBe(1);
  });

  it("decodes a multi-byte name split across inflate chunks", async () => {
    const name = "张三的 Apple Watch".repeat(50);
    const zip = zipSync({ "apple_health_export/导出.xml": enc.encode(name) });
    const read = blobRead(zip);
    const main = mainXml(await listEntries(read, zip.length)) as NonNullable<ReturnType<typeof mainXml>>;
    const dec = new TextDecoder();
    let text = "";
    for await (const c of entryChunks(read, main, 7)) text += dec.decode(c, { stream: true });
    text += dec.decode();
    expect(text).toBe(name);
  });
});

describe("importApple（库）复查第四轮", () => {
  const open = async () => {
    const { createHandlers } = await import("../src/client/db/handlers.ts");
    const { seedMetrics } = await import("../src/client/lib/health/metrics/catalog.ts");
    const { freshDb } = await import("./sqlite.ts");
    const db = freshDb();
    seedMetrics(db);
    return { db, h: createHandlers(db, {}) };
  };
  const stepsZip = (tz: string, at: string) =>
    new Blob([
      zipSync({
        "apple_health_export/导出.xml": enc.encode(
          [
            "<HealthData>",
            rec("HKQuantityTypeIdentifierStepCount", {
              sourceName: "iPhone",
              unit: "count",
              startDate: `2026-11-18 ${at} ${tz}`,
              endDate: `2026-11-18 ${at} ${tz}`,
              value: "100",
            }),
            "</HealthData>",
          ].join("\n"),
        ),
      }),
    ]);

  it("fills the daily totals, says how many rows are new, and a re-import from another time zone overwrites instead of adding", async () => {
    const { db, h } = await open();
    const r1 = await h.importApple({ file: stepsZip("+0800", "09:10:00") });
    expect(r1).toMatchObject({ added: 1 });
    const daily = () =>
      db.all<{ day: string; sum: number }>(
        "SELECT d.day, d.sum FROM daily d JOIN metric m ON m.id = d.metric_id WHERE m.code = 'loinc:55423-8'",
      );
    expect(daily()).toEqual([{ day: "2026-11-18", sum: 100 }]);
    const r2 = await h.importApple({ file: stepsZip("+0530", "06:40:00") });
    expect(r2).toMatchObject({ added: 0 });
    expect(db.all("SELECT count(*) AS n FROM observation")).toEqual([{ n: 1 }]);
    expect(daily().reduce((a, x) => a + Number(x.sum), 0)).toBe(100);
  });

  it("a broken ZIP64 end record is not an Apple export, and a file it cannot read is a failed import rather than a wrong file", async () => {
    const { h } = await open();
    const eocd = new Uint8Array(22);
    eocd.set([0x50, 0x4b, 0x05, 0x06]);
    eocd.set([0xff, 0xff], 10);
    await expect(h.importApple({ file: new Blob([eocd]) })).rejects.toMatchObject({ code: "not_apple" });
    const whole = zipSync({ "apple_health_export/export.xml": enc.encode("<HealthData/>".repeat(50)) });
    await expect(h.importApple({ file: new Blob([whole.slice(0, whole.length - 40)]) })).rejects.toMatchObject({ code: "damaged" });
    const unreadable = {
      size: 1000,
      slice: () => ({ arrayBuffer: async () => Promise.reject(new Error("not downloaded")) }),
    } as unknown as Blob;
    await expect(h.importApple({ file: unreadable })).rejects.toMatchObject({ code: "import_failed" });
  });
});

function zip64Of(name: string, data: Uint8Array): Uint8Array {
  const n = enc.encode(name);
  const parts: number[] = [];
  const u16 = (v: number) => parts.push(v & 0xff, (v >>> 8) & 0xff);
  const u32 = (v: number) => {
    u16(v & 0xffff);
    u16(v >>> 16);
  };
  const u64 = (v: number) => {
    u32(v >>> 0);
    u32(Math.floor(v / 2 ** 32));
  };
  u32(0x04034b50);
  u16(45);
  u16(0);
  u16(0);
  u16(0);
  u16(0);
  u32(0);
  u32(0xffffffff);
  u32(0xffffffff);
  u16(n.length);
  u16(20);
  parts.push(...n);
  u16(0x0001);
  u16(16);
  u64(data.length);
  u64(data.length);
  parts.push(...data);
  const cdOff = parts.length;
  u32(0x02014b50);
  u16(45);
  u16(45);
  u16(0);
  u16(0);
  u16(0);
  u16(0);
  u32(0);
  u32(0xffffffff);
  u32(0xffffffff);
  u16(n.length);
  u16(28);
  u16(0);
  u16(0);
  u16(0);
  u32(0);
  u32(0xffffffff);
  parts.push(...n);
  u16(0x0001);
  u16(24);
  u64(data.length);
  u64(data.length);
  u64(0);
  const cdSize = parts.length - cdOff;
  const z64 = parts.length;
  u32(0x06064b50);
  u64(44);
  u16(45);
  u16(45);
  u32(0);
  u32(0);
  u64(1);
  u64(1);
  u64(cdSize);
  u64(cdOff);
  u32(0x07064b50);
  u32(0);
  u64(z64);
  u32(1);
  u32(0x06054b50);
  u16(0xffff);
  u16(0xffff);
  u16(0xffff);
  u16(0xffff);
  u32(0xffffffff);
  u32(0xffffffff);
  u16(0);
  return new Uint8Array(parts);
}

describe("ZIP64", () => {
  it("reads entries whose sizes and offsets live in the ZIP64 extra field", async () => {
    const xml = enc.encode("<HealthData>hello</HealthData>");
    const zip = zip64Of("apple_health_export/export.xml", xml);
    const read = blobRead(zip);
    const entries = await listEntries(read, zip.length);
    expect(entries).toMatchObject([{ name: "apple_health_export/export.xml", method: 0, csize: xml.length, usize: xml.length, local: 0 }]);
    let text = "";
    for await (const c of entryChunks(read, entries[0] as never, 5)) text += new TextDecoder().decode(c);
    expect(text).toBe("<HealthData>hello</HealthData>");
  });
});

describe("PR #531 审查的小问题", () => {
  it("a blood-pressure Correlation repeats its readings: only the standalone records count", () => {
    const sys = (close = "/>") =>
      rec(
        "HKQuantityTypeIdentifierBloodPressureSystolic",
        { sourceName: W, unit: "mmHg", startDate: "2026-11-18 07:00:00 +0800", endDate: "2026-11-18 07:00:00 +0800", value: "120" },
        close,
      );
    const { out, stats } = parse([
      ' <Correlation type="HKCorrelationTypeIdentifierBloodPressure" sourceName="x" startDate="2026-11-18 07:00:00 +0800" endDate="2026-11-18 07:00:00 +0800">',
      `  ${sys()}`,
      " </Correlation>",
      sys(),
    ]);
    expect(stats.records).toBe(1);
    expect(out).toHaveLength(1);
  });

  it("a file with no line breaks is not an Apple export, instead of growing a line until memory runs out", () => {
    const p = createAppleParser({ onRows: () => {} });
    expect(() => {
      for (let i = 0; i < 40; i++) p.push("x".repeat(64 * 1024));
    }).toThrow(expect.objectContaining({ code: "not_apple" }));
  });

  it("an entry that ends before its stated size is a broken file", async () => {
    const data = enc.encode("<HealthData/>");
    const zip = zipSync({ "a/export.xml": data }, { level: 0 });
    const [e] = await listEntries(blobRead(zip), zip.length);
    if (!e) throw new Error("no entry");
    const chunks = async () => {
      for await (const _ of entryChunks(blobRead(zip), { ...e, usize: e.usize + 5 } as never)) void _;
    };
    await expect(chunks()).rejects.toMatchObject({ code: "broken" });
  });

  it("a zip whose XML has no records leaves the database as it was", async () => {
    const { createHandlers } = await import("../src/client/db/handlers.ts");
    const { seedMetrics } = await import("../src/client/lib/health/metrics/catalog.ts");
    const { freshDb } = await import("./sqlite.ts");
    const db = freshDb();
    seedMetrics(db);
    const h = createHandlers(db, {});
    const imports = () => db.all<{ n: number }>("SELECT count(*) AS n FROM import")[0]?.n;
    const before = imports();
    const file = new Blob([zipSync({ "apple_health_export/export.xml": enc.encode("<HealthData>\n</HealthData>") })]);
    await expect(h.importApple({ file })).rejects.toMatchObject({ code: "not_apple" });
    expect(imports()).toBe(before);
  });
});

describe("own source (the native client's lab results in Apple Health)", () => {
  it("skips every record whose source is exactly PhysiMind after decode and trim, counts it as own, and imports Health, 健康 and other names as before", () => {
    const at = { startDate: "2026-11-18 07:00:00 +0800", endDate: "2026-11-18 07:00:00 +0800" };
    const { out, stats } = parse([
      rec("HKQuantityTypeIdentifierBodyMass", { sourceName: "PhysiMind", unit: "kg", ...at, value: "70" }),
      rec("HKQuantityTypeIdentifierBodyMass", { sourceName: "  PhysiMind ", unit: "kg", ...at, value: "71" }),
      rec("HKQuantityTypeIdentifierDietaryProtein", { sourceName: "PhysiMind", unit: "g", ...at, value: "10" }),
      rec("HKQuantityTypeIdentifierBodyMass", {
        sourceName: "PhysiMind",
        unit: "kg",
        startDate: "garbage",
        endDate: "garbage",
        value: "70",
      }),
      rec("HKCategoryTypeIdentifierSleepAnalysis", {
        sourceName: "PhysiMind",
        startDate: "2026-11-18 01:00:00 +0800",
        endDate: "2026-11-18 02:00:00 +0800",
        value: "HKCategoryValueSleepAnalysisAsleepDeep",
      }),
      rec("HKQuantityTypeIdentifierBodyMass", { sourceName: "Health", unit: "kg", ...at, value: "72" }),
      rec("HKQuantityTypeIdentifierBodyMass", { sourceName: "健康", unit: "kg", ...at, value: "73" }),
      rec("HKQuantityTypeIdentifierBodyMass", { sourceName: "PhysiMind Lab", unit: "kg", ...at, value: "74" }),
    ]);
    expect(out.map((r) => [r.source, r.value])).toEqual([
      ["Health", 72],
      ["健康", 73],
      ["PhysiMind Lab", 74],
    ]);
    expect(stats).toEqual({ records: 8, mapped: 3, skippedTypes: {}, broken: 0, own: 5 });
  });
});
