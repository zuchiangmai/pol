// pol: merging two devices' databases again and again (lib/health/db/merge.ts), as LAN sync will, under the rules
// agreed with the desktop app (the health repo's docs/merge-fixes.md v3: R1–R8, G1–G4 and the web parity fixes
// P1–P4). Each case builds two devices on node:sqlite, merges them both ways and checks that both hold the same rows,
// that daily is what a full rebuild makes, and that merging once more changes nothing. Every value is invented.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { uuidTimeStrict } from "../src/client/lib/health/db/batches.ts";
import { rebuildDaily, type Scope } from "../src/client/lib/health/db/daily.ts";
import { erase } from "../src/client/lib/health/db/erase.ts";
import { HLC_SHIFT } from "../src/client/lib/health/db/hlc.ts";
import { MAX_SKEW_MS, type MergeReport, mergeAttached, stampSources } from "../src/client/lib/health/db/merge.ts";
import { addAlias } from "../src/client/lib/health/db/review.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const WEIGHT = "loinc:29463-7";
const HEIGHT = "loinc:8302-2";
const NOW = Date.UTC(2026, 10, 23, 6);
const AT = NOW - 3 * 3_600_000;
const TZ = 480;
const SHA = (c: string) => c.repeat(64);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Device {
  db: NodeDb;
  h: ReturnType<typeof createHandlers>;
  file: string;
}

/** A device's database in a file of its own; `shift` puts metrics ahead of the catalog, so its metric ids differ */
function device(name: string, shift = 0): Device {
  if (!dirs.length) dirs.push(mkdtempSync(join(tmpdir(), "pol-merge-")));
  const file = join(dirs[0] as string, `${name}-${Math.random().toString(36).slice(2)}.db`);
  const db = freshDb(file);
  for (let i = 0; i < shift; i++)
    db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, 'kg', 'instant')", [`x:ocr/pad${i}`, `pad${i}`]);
  seedMetrics(db);
  return { db, h: createHandlers(db, { now: () => NOW }), file };
}

/** `into` ← `from` */
function merge(into: Device, from: Device, now = NOW): MergeReport {
  into.db.exec("ATTACH DATABASE ? AS plain", [from.file]);
  try {
    return mergeAttached(into.db, "plain", { now });
  } finally {
    into.db.exec("DETACH DATABASE plain");
  }
}

/** What the target property compares, by identity rather than local ids */
function snap(d: Device) {
  const q = (sql: string) =>
    d.db.all<Record<string, unknown>>(sql).map((r) => JSON.stringify(r, (_, v) => (typeof v === "bigint" ? String(v) : v)));
  return {
    observation:
      q(`SELECT m.code, s.connector, s.external_id, o.start_ms, i.uid, o.end_ms, o.tz_min, typeof(o.value) AS t, o.value, o.detail
        FROM observation o JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id JOIN import i ON i.id = o.import_id
       ORDER BY 1, 2, 3, 4`),
    import: q("SELECT uid, status, blob FROM import ORDER BY uid"),
    source:
      q(`SELECT connector, external_id, name, priority, json_extract(meta, '$.set_at') AS set_at, json_extract(meta, '$.set_by') AS set_by
        FROM source ORDER BY 1, 2`),
    correction: q(`SELECT m.code, s.connector, s.external_id, c.start_ms, CAST(c.at AS TEXT) AS at, typeof(c.value) AS t, c.value
        FROM correction c JOIN metric m ON m.id = c.metric_id JOIN source s ON s.id = c.source_id ORDER BY 1, 2, 3, 4`),
    genotype: q("SELECT i.uid, g.chrom, g.pos, g.rsid, g.genotype FROM genotype g JOIN import i ON i.id = g.import_id ORDER BY 1, 2, 3"),
    report: q("SELECT i.uid, t.text FROM report_text t JOIN import i ON i.id = t.rowid ORDER BY 1"),
    alias: q("SELECT a.alias, a.unit, m.code FROM metric_alias a JOIN metric m ON m.id = a.metric_id ORDER BY 1, 2"),
    daily: daily(d),
  };
}

const daily = (d: Device) =>
  d.db
    .all<Record<string, unknown>>(
      `SELECT m.code, s.connector, s.external_id, dd.day, dd.n, dd.sum, dd.min, dd.max, dd.seconds
         FROM daily dd JOIN metric m ON m.id = dd.metric_id JOIN source s ON s.id = dd.source_id ORDER BY 1, 2, 3, 4`,
    )
    .map((r) => JSON.stringify(r, (_, v) => (typeof v === "bigint" ? String(v) : v)));

/** daily as a rebuild of everything makes it */
function rebuilt(d: Device) {
  const pairs = d.db.all<{ metric_id: number; source_id: number }>(
    "SELECT DISTINCT metric_id, source_id FROM observation UNION SELECT DISTINCT metric_id, source_id FROM daily",
  );
  const scopes: Scope[] = pairs.map((p) => ({ metricId: Number(p.metric_id), sourceId: Number(p.source_id), from: 0, to: 2 ** 52 }));
  rebuildDaily(d.db, scopes, { now: NOW });
  return daily(d);
}

/** Both ways and back again: both devices the same, daily as rebuilt, and one more round changes nothing */
function converge(a: Device, b: Device) {
  merge(a, b);
  merge(b, a);
  merge(a, b);
  const sa = snap(a);
  expect(snap(b)).toEqual(sa);
  merge(a, b);
  merge(b, a);
  expect(snap(a)).toEqual(sa);
  expect(snap(b)).toEqual(sa);
  expect(rebuilt(a)).toEqual(sa.daily);
  return sa;
}

const weight = (d: Device) =>
  d.db
    .all<{ start_ms: number; value: number }>(
      "SELECT o.start_ms, o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = ? ORDER BY 1",
      [WEIGHT],
    )
    .map((r) => [Number(r.start_ms), Number(r.value)]);

const entry = (value: number, ms = AT) => ({ metric: WEIGHT, value, unit: "kg", at: { ms, tz_min: TZ } });
const result = (id: string, obs: Record<string, unknown>[], src = "lab:scale-1") => ({ v: 1, id, src, at: AT, tz: TZ, obs });

describe("merging two devices, again and again", () => {
  it("R8: a done import on both keeps this side's span, so erasing it here still finds its rows", () => {
    const a = device("a");
    const b = device("b", 3);
    b.h.importWhoop({ userId: "w-1", rows: [{ metric: WEIGHT, start_ms: AT, tz_min: TZ, value: 80, unit: "kg" }] });
    merge(a, b);
    merge(a, b);
    const id = Number((a.db.all<{ id: number }>("SELECT id FROM import WHERE status = 'done'")[0] as { id: number }).id);
    erase(a.db, id, { now: NOW });
    expect(weight(a)).toEqual([]);
    converge(a, b);
    expect(weight(b)).toEqual([]);
  });

  it("R7: an entry changed and then deleted on one device does not come back from the other", () => {
    const a = device("a");
    const b = device("b");
    a.h.enterManual({ entries: [entry(70)] });
    merge(b, a);
    a.h.editManual({ key: { code: WEIGHT, start_ms: AT }, entry: entry(71) });
    expect(a.db.all("SELECT 1 FROM import WHERE status = 'done'").length).toBe(1);
    a.h.removeManual({ key: { code: WEIGHT, start_ms: AT } });
    converge(a, b);
    expect(weight(a)).toEqual([]);
    expect(weight(b)).toEqual([]);
  });

  it("R7: a new entry at a time that has one erases the import it emptied", () => {
    const a = device("a");
    a.h.enterManual({ entries: [entry(70)] });
    a.h.enterManual({ entries: [entry(72)] });
    expect(a.db.all<{ status: string }>("SELECT status FROM import ORDER BY uid").map((r) => r.status)).toEqual(["erased", "done"]);
    expect(weight(a)).toEqual([[AT, 72]]);
  });

  it("R1: the same import with different rows on two devices ends the same on both, decided by value", () => {
    const a = device("a");
    const b = device("b", 2);
    a.h.ingest({
      doc: result("r-1", [
        { code: WEIGHT, v: 70, u: "kg" },
        { code: HEIGHT, v: 170, u: "cm" },
      ]),
    });
    b.h.ingest({
      doc: result("r-1", [
        { code: WEIGHT, v: 70.5, u: "kg" },
        { code: HEIGHT, v: 170, u: "cm", s: "x" },
      ]),
    });
    const s = converge(a, b);
    const rows = Object.fromEntries(s.observation.map((r) => JSON.parse(r) as { code: string }).map((r) => [r.code, r]));
    expect(rows[WEIGHT]).toMatchObject({ value: 70.5 });
    expect(rows[HEIGHT]).toMatchObject({ value: 1.7, detail: '{"s":"x"}' });
  });

  it("R1: 5 against 5.0 on the same import: REAL wins on both", () => {
    const a = device("a");
    const b = device("b");
    a.h.ingest({ doc: result("r-2", [{ code: WEIGHT, v: 5, u: "kg" }]) });
    b.h.ingest({ doc: result("r-2", [{ code: WEIGHT, v: 5, u: "kg" }]) });
    b.db.exec("UPDATE observation SET value = 5.0");
    const s = converge(a, b);
    expect(JSON.parse(s.observation[0] as string)).toMatchObject({ t: "real" });
  });

  it("R1: genotypes and the full text of one import on both sides are decided by value", () => {
    const a = device("a");
    const b = device("b");
    const both = (d: Device, g: string, text: string | null) => {
      const { importId } = begin(d.db, { connector: "dna", externalId: "kit", name: "kit" }, "dna", null, {
        uid: "0190e2a0-0000-7000-8000-000000000001",
      });
      d.db.exec("INSERT INTO genotype (import_id, chrom, pos, rsid, genotype) VALUES (?, '1', 100, NULL, ?)", [importId, g]);
      if (text) d.db.exec("INSERT INTO report_text (rowid, text) VALUES (?, ?)", [importId, text]);
      finish(d.db, importId, { now: NOW });
    };
    both(a, "AA", null);
    both(b, "AG", "seen");
    const s = converge(a, b);
    expect(s.genotype.map((r) => (JSON.parse(r) as { genotype: string }).genotype)).toEqual(["AG"]);
    expect(s.report.map((r) => (JSON.parse(r) as { text: string }).text)).toEqual(["seen"]);
  });

  it("R2: a review confirmed on one device is confirmed on the other", () => {
    const a = device("a");
    const b = device("b", 1);
    const doc = result("r-3", [{ code: "x:unknown", v: 1 }]);
    a.h.ingest({ doc });
    merge(b, a);
    const id = Number((a.db.all<{ id: number }>("SELECT id FROM import WHERE status = 'review'")[0] as { id: number }).id);
    a.h.confirmReview({
      importId: id,
      rows: [{ metric: WEIGHT, start_ms: AT, end_ms: null, tz_min: TZ, value: 66, unit: "kg", detail: null }],
    });
    const r = merge(b, a);
    expect(r.confirmedReviews).toBe(1);
    converge(a, b);
    expect(weight(b)).toEqual([[AT, 66]]);
  });

  it("R3: a source's name and priority go to the edit with the larger set_at; one from the future is ignored", () => {
    const a = device("a");
    const b = device("b");
    a.h.enterManual({ entries: [entry(70)] });
    merge(b, a);
    const stamp = (d: Device, ms: number, priority: number, name: string) =>
      d.db.exec("UPDATE source SET name = ?, priority = ?, meta = ? WHERE connector = 'manual'", [
        name,
        priority,
        JSON.stringify({ set_at: (BigInt(ms) << HLC_SHIFT).toString(), set_by: "" }),
      ]);
    stamp(a, NOW - 2000, 5, "older");
    stamp(b, NOW - 1000, 7, "newer");
    const s = converge(a, b);
    expect(s.source.map((r) => JSON.parse(r) as { name: string; priority: number })).toMatchObject([{ name: "newer", priority: 7 }]);
    stamp(a, NOW + MAX_SKEW_MS + 60_000, 9, "future");
    merge(b, a);
    expect(b.db.all<{ name: string }>("SELECT name FROM source WHERE connector = 'manual'")[0]?.name).toBe("newer");
  });

  it("R3: the upgrade stamps a priority chosen before sync, once, so an unstamped default does not revert it", () => {
    const a = device("a");
    const b = device("b");
    a.h.enterManual({ entries: [entry(70)] });
    merge(b, a);
    a.db.exec("UPDATE source SET priority = 3 WHERE connector = 'manual'");
    stampSources(a.db, NOW);
    stampSources(a.db, NOW + 1000);
    expect(a.db.all<{ v: string }>("SELECT json_extract(meta, '$.set_at') AS v FROM source WHERE connector = 'manual'")[0]?.v).toBe(
      (BigInt(NOW) << HLC_SHIFT).toString(),
    );
    const s = converge(a, b);
    expect(s.source.map((r) => (JSON.parse(r) as { priority: number }).priority)).toEqual([3]);
  });

  it("G1 and R5: a correction from the future is refused; one merged for a point here rebuilds its day", () => {
    const a = device("a");
    const b = device("b");
    a.h.enterManual({ entries: [entry(70)] });
    merge(b, a);
    const put = (d: Device, ms: number, v: number) =>
      d.db.exec(
        "INSERT INTO correction (metric_id, source_id, start_ms, at, value) SELECT m.id, s.id, ?, ?, ? FROM metric m, source s WHERE m.code = ? AND s.connector = 'manual'",
        [AT, BigInt(ms) << HLC_SHIFT, v, WEIGHT],
      );
    put(b, NOW + MAX_SKEW_MS + 60_000, 99);
    expect(merge(a, b).refusedCorrections).toBe(1);
    expect(weight(a)).toEqual([[AT, 70]]);
    b.db.exec("DELETE FROM correction");
    put(b, NOW - 1000, 75);
    merge(a, b);
    expect(weight(a)).toEqual([[AT, 75]]);
    expect(rebuilt(a)).toEqual(daily(a));
    converge(a, b);
  });

  it("R6: one file under two uids has the smaller uid as its owner whichever arrives first, and goes when the owner is erased", () => {
    for (const order of ["small first", "large first"]) {
      const a = device("a");
      const b = device("b");
      const add = (d: Device, uid: string) => {
        const { importId } = begin(d.db, { connector: "ocr", externalId: "photo", name: "OCR" }, "ocr", SHA("f"), { uid });
        write(d.db, importId, [{ metric: WEIGHT, start_ms: AT, tz_min: TZ, value: 60, unit: "kg" }]);
        finish(d.db, importId, { now: NOW });
      };
      const small = "0190e2a0-0000-7000-8000-00000000000a";
      const large = "0190e2a0-0000-7000-8000-00000000000b";
      add(a, order === "small first" ? small : large);
      add(b, order === "small first" ? large : small);
      const s = converge(a, b);
      expect(s.import.map((r) => JSON.parse(r) as { uid: string; blob: string | null })).toEqual([
        { uid: small, status: "done", blob: SHA("f") },
        { uid: large, status: "done", blob: null },
      ]);
      const owner = Number((a.db.all<{ id: number }>("SELECT id FROM import WHERE uid = ?", [small])[0] as { id: number }).id);
      expect(erase(a.db, owner, { now: NOW }).orphanBlobs).toEqual([SHA("f")]);
      const t = converge(a, b);
      expect(t.import.map((r) => (JSON.parse(r) as { blob: string | null }).blob)).toEqual([null, null]);
    }
  });

  it("G3: one printed name mapped to two measures on two devices goes to the smaller code on both", () => {
    const a = device("a");
    const b = device("b");
    addAlias(a.db, "体重", "kg", WEIGHT);
    addAlias(b.db, "体重", "kg", HEIGHT);
    const s = converge(a, b);
    expect(s.alias.map((r) => (JSON.parse(r) as { code: string }).code)).toEqual([[HEIGHT, WEIGHT].sort()[0]]);
  });

  it("P1: an import from the future or under a crafted uid is refused; a signed result's own id is taken", () => {
    const a = device("a");
    const b = device("b");
    const future = `${(NOW + MAX_SKEW_MS + 60_000)
      .toString(16)
      .padStart(12, "0")
      .replace(/^(.{8})(.{4})$/, "$1-$2")}-7000-8000-000000000001`;
    for (const uid of [future, "zzzz", future.toUpperCase()]) {
      const { importId } = begin(b.db, { connector: "manual", externalId: "", name: "manual" }, "manual", null, { uid });
      finish(b.db, importId, { now: NOW });
    }
    b.h.ingest({ doc: result("signed-result-id", [{ code: WEIGHT, v: 70, u: "kg" }]) });
    const r = merge(a, b);
    expect(r.refusedImports).toBe(3);
    expect(a.db.all<{ uid: string }>("SELECT uid FROM import").map((x) => x.uid)).toEqual(["signed-result-id"]);
  });

  it("R4: measures whose unit or kind differ are reported in byte order", () => {
    const a = device("a");
    const b = device("b");
    for (const [code, unit] of [
      ["x:ocr/b", "mg"],
      ["x:ocr/a", "g"],
    ] as const) {
      a.db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, ?, 'instant')", [code, code, unit]);
      b.db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, 'kg', 'instant')", [code, code]);
    }
    expect(merge(a, b).skippedMetrics).toEqual(["x:ocr/a", "x:ocr/b"]);
  });

  it("reads a UUIDv7's time in the forms the desktop's parser takes, and nothing else", () => {
    const u = "0190e2a0-1234-7abc-8def-0123456789ab";
    const t = 0x0190e2a01234;
    for (const s of [u, u.toUpperCase(), `{${u}}`, `urn:uuid:${u}`, u.replace(/-/g, "")]) expect(uuidTimeStrict(s)).toBe(t);
    for (const s of [`URN:UUID:${u}`, u.replace("-7abc", "-4abc"), `${u}0`, "0190e2a01-234-7abc-8def-0123456789ab"])
      expect(uuidTimeStrict(s)).toBeNull();
  });

  it("works with the network down: nothing in a merge leaves the device", () => {
    const fetch = globalThis.fetch;
    globalThis.fetch = () => Promise.reject(new TypeError("offline"));
    try {
      const a = device("a");
      const b = device("b");
      b.h.enterManual({ entries: [entry(70)] });
      converge(a, b);
      expect(weight(a)).toEqual([[AT, 70]]);
    } finally {
      globalThis.fetch = fetch;
    }
  });
});
