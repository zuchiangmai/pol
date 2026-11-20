// Reading a health export on this device (client/lib/read.ts, what the
// import's worker runs): Apple Health's export.xml, as it is or in its zip
// (stored or deflated), and Health Connect's SQLite database, as it is or in
// its zip, each made into the nights V0.2's algorithm finds; a file that is
// none of them, is damaged, or holds no sleep says which.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { expect, test, vi } from "vitest";
import { appleDate, readSleep } from "../src/client/lib/read.ts";
import { columnsOf, open } from "../src/client/lib/sqlite.ts";

const MIN = 60_000;

/** A zip of `files`, each stored or deflated, as an export's would be (no checksums: the reader does not read them). */
function zip(files: readonly { readonly name: string; readonly bytes: Uint8Array; readonly deflate?: boolean }[]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const dir: Uint8Array[] = [];
  let at = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const body = f.deflate ? new Uint8Array(deflateRawSync(f.bytes)) : f.bytes;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, f.deflate ? 8 : 0, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, f.bytes.length, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(10, f.deflate ? 8 : 0, true);
    central.setUint32(20, body.length, true);
    central.setUint32(24, f.bytes.length, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, at, true);
    parts.push(new Uint8Array(local.buffer), name, body);
    dir.push(new Uint8Array(central.buffer), name);
    at += 30 + name.length + body.length;
  }
  const size = dir.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, at, true);
  const all = [...parts, ...dir, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const part of all) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

const record = (type: string, value: string, from: string, to: string, source = "Ada&apos;s Watch"): string =>
  `<Record type="${type}" sourceName="${source}" unit="count/min" startDate="${from}" endDate="${to}" value="${value}"/>`;
const sleep = (value: string, from: string, to: string): string =>
  record("HKCategoryTypeIdentifierSleepAnalysis", `HKCategoryValueSleepAnalysis${value}`, from, to);

/** Apple Health's export.xml: one night in stages, and a heart rate in between that is skipped. */
const APPLE = new TextEncoder().encode(
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE HealthData [ <!ELEMENT HealthData (Record)*> ]>",
    '<HealthData locale="zh_CN">',
    sleep("InBed", "2026-11-17 23:00:00 +0800", "2026-11-18 07:10:00 +0800"),
    sleep("AsleepCore", "2026-11-17 23:10:00 +0800", "2026-11-18 01:00:00 +0800"),
    record("HKQuantityTypeIdentifierHeartRate", "58", "2026-11-18 00:00:00 +0800", "2026-11-18 00:00:00 +0800"),
    sleep("AsleepDeep", "2026-11-18 01:00:00 +0800", "2026-11-18 02:30:00 +0800"),
    sleep("AsleepCore", "2026-11-18 02:30:00 +0800", "2026-11-18 04:00:00 +0800"),
    sleep("Awake", "2026-11-18 04:00:00 +0800", "2026-11-18 04:20:00 +0800"),
    sleep("AsleepREM", "2026-11-18 04:20:00 +0800", "2026-11-18 06:00:00 +0800"),
    sleep("AsleepCore", "2026-11-18 06:00:00 +0800", "2026-11-18 07:05:00 +0800"),
    "</HealthData>",
  ].join("\n"),
);

test("Apple Health's export, as it is and in its zip, is read into the night V0.2 finds", async () => {
  expect(appleDate("2026-09-27 07:12:03 +0800")).toEqual([Date.UTC(2026, 8, 26, 23, 12, 3), 480]);
  expect(appleDate("not a date")).toBeNull();
  const seen: number[] = [];
  const plain = await readSleep(new Blob([APPLE]), (p) => seen.push(p));
  expect(plain.kind).toBe("apple");
  expect(plain.samples).toBe(7);
  expect(seen.at(-1)).toBe(1);
  const [night] = plain.nights;
  const s = Date.UTC(2026, 10, 17, 15, 10);
  expect(night).toEqual({
    day: "2026-11-18",
    s,
    e: Date.UTC(2026, 10, 17, 23, 5),
    off: 480,
    src: "Ada's Watch",
    asleep: 455,
    awake: 20,
    light: 265,
    deep: 90,
    rem: 100,
    eff: 0.958,
    mid: Math.round((s + Date.UTC(2026, 10, 17, 23, 5)) / 2 / MIN + 480 - Date.UTC(2026, 10, 18) / MIN),
    segs: [
      [0, 110, 1],
      [110, 90, 2],
      [200, 90, 1],
      [290, 20, 0],
      [310, 100, 3],
      [410, 65, 1],
    ],
  });
  // In its zip, beside the clinical records (not read), stored or deflated: the same night.
  for (const deflate of [false, true]) {
    const packed = zip([
      { name: "apple_health_export/export_cda.xml", bytes: new TextEncoder().encode("<ClinicalDocument/>".repeat(400)) },
      { name: "apple_health_export/导出.xml", bytes: APPLE, deflate },
    ]);
    const read = await readSleep(new Blob([packed]));
    expect(read.kind).toBe("apple");
    expect(read.nights).toEqual(plain.nights);
  }
});

test("Health Connect's database, as it is and in its zip, is read into its nights, by the app that wrote them", async () => {
  vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "pol-sleep-"));
  try {
    const file = join(dir, "health_connect_export.db");
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE application_info_table (row_id INTEGER PRIMARY KEY, package_name TEXT, app_name TEXT);
      CREATE TABLE sleep_session_record_table (row_id INTEGER PRIMARY KEY, start_time INTEGER, end_time INTEGER,
        start_zone_offset INTEGER, end_zone_offset INTEGER, app_info_id INTEGER);
      CREATE TABLE sleep_stages_table (parent_key INTEGER, stage_start_time INTEGER, stage_end_time INTEGER, stage_type INTEGER);
      ALTER TABLE sleep_session_record_table ADD COLUMN title TEXT DEFAULT 'night';
    `);
    db.prepare("INSERT INTO application_info_table (row_id, package_name, app_name) VALUES (?, ?, ?)").run(
      1,
      "com.sec.android.app.shealth",
      "三星健康",
    );
    const start = Date.UTC(2026, 10, 17, 15, 0);
    const session = db.prepare(
      "INSERT INTO sleep_session_record_table (row_id, start_time, end_time, start_zone_offset, end_zone_offset, app_info_id) VALUES (?, ?, ?, ?, ?, ?)",
    );
    // One night in stages (times in milliseconds), one with none (times in seconds).
    session.run(7, start, start + 480 * MIN, 28800, 28800, 1);
    session.run(8, (start - 86_400_000) / 1000, (start - 86_400_000 + 420 * MIN) / 1000, 28800, 28800, 1);
    const stage = db.prepare(
      "INSERT INTO sleep_stages_table (parent_key, stage_start_time, stage_end_time, stage_type) VALUES (?, ?, ?, ?)",
    );
    stage.run(7, start, start + 200 * MIN, 4);
    stage.run(7, start + 200 * MIN, start + 300 * MIN, 5);
    stage.run(7, start + 300 * MIN, start + 310 * MIN, 1);
    stage.run(7, start + 310 * MIN, start + 480 * MIN, 6);
    db.close();
    const bytes = new Uint8Array(readFileSync(file));

    const plain = await readSleep(new Blob([bytes]));
    expect(plain.kind).toBe("hc");
    expect(plain.nights.map((n) => [n.day, n.src, n.off, n.asleep, n.awake, n.light, n.deep, n.rem])).toEqual([
      ["2026-11-17", "三星健康", 480, 420, 0, 0, 0, 0],
      ["2026-11-18", "三星健康", 480, 470, 10, 200, 100, 170],
    ]);
    const packed = await readSleep(new Blob([zip([{ name: "Health Connect/health_connect_export.db", bytes, deflate: true }])]));
    expect(packed.kind).toBe("hc");
    expect(packed.nights).toEqual(plain.nights);

    // A column added later is read with its default where the rows were written before it.
    const read = open(bytes);
    expect(
      read
        .tables()
        .find((t) => t.name === "sleep_session_record_table")
        ?.columns.at(-1),
    ).toBe("title");
    expect([...read.rows("sleep_session_record_table")].map((r) => [r.row_id, r.title])).toEqual([
      [7, "night"],
      [8, "night"],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a column's default is read as SQLite reads it, after the column's type", () => {
  expect(
    columnsOf(
      "CREATE TABLE t (id INTEGER PRIMARY KEY, \"a b\" TEXT DEFAULT 12, c REAL DEFAULT (-1.5), d DEFAULT x'0a', e INT DEFAULT '7')",
    ),
  ).toEqual({
    columns: ["id", "a b", "c", "d", "e"],
    key: 0,
    defaults: [null, "12", -1.5, new Uint8Array([10]), 7],
  });
});

test("a file that is no export known here, one that is damaged, and one with no sleep in it each say so", async () => {
  const code = (blob: Blob): Promise<unknown> =>
    readSleep(blob).then(
      () => "read",
      (e: { code?: unknown }) => e.code,
    );
  expect(await code(new Blob(["just some words, more than sixty-four characters of them, and no markup at all"]))).toBe("unknown");
  expect(await code(new Blob([zip([{ name: "notes.txt", bytes: new TextEncoder().encode("hello") }])]))).toBe("unknown");
  // Its central directory says where the export is, and the export's local header is not there.
  const note = new TextEncoder().encode("read me");
  const broken = zip([
    { name: "a.txt", bytes: note },
    { name: "export.xml", bytes: APPLE, deflate: true },
  ]);
  broken[30 + "a.txt".length + note.length] = 0;
  expect(await code(new Blob([broken]))).toBe("broken");
  const steps = new TextEncoder().encode(
    `<?xml version="1.0"?>\n<HealthData>${record("HKQuantityTypeIdentifierStepCount", "12", "2026-11-18 08:00:00 +0800", "2026-11-18 08:10:00 +0800")}</HealthData>`,
  );
  expect(await code(new Blob([steps]))).toBe("nosleep");
});
