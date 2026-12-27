import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { erase } from "../src/client/lib/health/db/erase.ts";
import { exportPlain, mergeFrom, upgradeForMerge } from "../src/client/lib/health/db/merge.ts";
import { exportPart, exportSubset } from "../src/client/lib/health/db/subset.ts";
import { digest, inventory } from "../src/client/lib/health/db/sync.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const T = Date.UTC(2026, 11, 1);
const DEVICE = "seca-mbca-01";
const UID = "scan-1";
const PDF = new TextEncoder().encode("%PDF-1.7 a made-up report");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const file = () => {
  if (!dirs.length) dirs.push(mkdtempSync(join(tmpdir(), "pol-report-")));
  return join(dirs[0] as string, `${Math.random().toString(36).slice(2)}.db`);
};
function device(): NodeDb {
  const db = freshDb();
  seedMetrics(db);
  upgradeForMerge(db, T);
  return db;
}
const of = (db: NodeDb) => createHandlers(db, { now: () => T });
const measure = (db: NodeDb, extra: { code: string; v: number }[] = []) =>
  of(db).ingest({ doc: { id: UID, src: `lab:${DEVICE}`, at: T, tz: 0, obs: [{ code: "x:seca/zsmi", v: 0.5, u: "{#}" }, ...extra] } });
const keep = (db: NodeDb, bytes = PDF, uid?: string) => of(db).keepReportFile({ device: DEVICE, at: T, uid, bytes });
const read = (db: NodeDb) => {
  const got = of(db).reportFile({ device: DEVICE, at: T });
  return got && new TextDecoder().decode(got.bytes);
};
const state = (db: NodeDb) => digest(inventory(db, () => true));

describe("the PDF kept with a measurement", () => {
  it("is found by the measurement, once kept is not replaced, and needs a measurement and a real PDF", () => {
    const db = device();
    expect(keep(db)).toBe(false);
    measure(db);
    expect(read(db)).toBeNull();
    expect(keep(db, new TextEncoder().encode("<html>"))).toBe(false);
    expect(keep(db)).toBe(true);
    expect(keep(db, new TextEncoder().encode("%PDF-2.0 another"))).toBe(true);
    expect(read(db)).toBe("%PDF-1.7 a made-up report");
  });

  it("belongs to a result still waiting to be confirmed, by its id", () => {
    const db = device();
    expect(measure(db, [{ code: "x:seca/unheard_of", v: 1 }]).outcome).toBe("review");
    expect(keep(db)).toBe(false);
    expect(keep(db, PDF, UID)).toBe(true);
    expect(db.all("SELECT import_uid FROM report_file")).toEqual([{ import_uid: UID }]);
    const { importId } = of(db).reviews()[0] as { importId: number };
    of(db).confirmReview({ importId, rows: [{ metric: "x:seca/zsmi", start_ms: T, tz_min: 0, value: 0.5 }] });
    expect(read(db)).toBe("%PDF-1.7 a made-up report");
  });

  it("goes into a backup and comes back from it, and a backup made before it existed still restores", () => {
    const from = device();
    measure(from);
    keep(from);
    const path = file();
    exportPlain(from, path);
    const to = device();
    mergeFrom(to, path, { now: T });
    expect(read(to)).toBe("%PDF-1.7 a made-up report");

    const old = file();
    const plain = freshDb(old);
    plain.exec("DROP TABLE report_file");
    plain.close();
    expect(() => mergeFrom(to, old, { now: T })).not.toThrow();
    expect(read(to)).toBe("%PDF-1.7 a made-up report");
  });

  it("reaches another device that already has the measurement, by either kind of sync pack, and then both agree", () => {
    for (const pack of [
      (db: NodeDb, path: string) => exportSubset(db, [UID], false, path),
      (db: NodeDb, path: string) => void exportPart(db, UID, null, 10, path),
    ]) {
      const a = device();
      const b = device();
      measure(a);
      measure(b);
      expect(state(a)).toBe(state(b));
      keep(a);
      expect(state(a)).not.toBe(state(b));
      const path = file();
      pack(a, path);
      mergeFrom(b, path, { now: T });
      expect(read(b)).toBe("%PDF-1.7 a made-up report");
      expect(state(a)).toBe(state(b));
    }
  });

  it("two devices with different files settle on the same one", () => {
    const a = device();
    const b = device();
    for (const [db, text] of [
      [a, "%PDF-1.7 one"],
      [b, "%PDF-1.7 two"],
    ] as const) {
      measure(db);
      keep(db, new TextEncoder().encode(text));
    }
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const path = file();
      exportSubset(from, [UID], false, path);
      mergeFrom(to, path, { now: T });
    }
    expect(read(a)).toBe(read(b));
  });

  it("a file whose bytes don't match its hash isn't taken from a pack", () => {
    const a = device();
    measure(a);
    keep(a);
    a.exec("UPDATE report_file SET bytes = ?", [new TextEncoder().encode("%PDF-1.7 changed")]);
    const path = file();
    exportPlain(a, path);
    const b = device();
    mergeFrom(b, path, { now: T });
    expect(read(b)).toBeNull();
  });

  it("is deleted with the measurement, here and on the device that hears of it, and doesn't come back", () => {
    const a = device();
    const b = device();
    measure(a);
    keep(a);
    const before = file();
    exportPlain(a, before);
    mergeFrom(b, before, { now: T });
    const id = Number(a.all<{ id: number }>("SELECT id FROM import WHERE uid = ?", [UID])[0]?.id);
    erase(a, id, { now: T });
    const after = file();
    exportSubset(a, [UID], false, after);
    mergeFrom(b, after, { now: T });
    mergeFrom(a, before, { now: T });
    for (const db of [a, b]) expect(db.all("SELECT 1 FROM report_file")).toEqual([]);
  });

  it("an older database gets the table with the definition a new one has", () => {
    const old = device();
    measure(old);
    old.exec("DROP TABLE report_file");
    old.exec("PRAGMA user_version = 5");
    upgradeForMerge(old, T);
    const def = (db: NodeDb) => db.all<{ sql: string }>("SELECT sql FROM sqlite_schema WHERE name = 'report_file'");
    expect(def(old)).toEqual(def(device()));
    expect(keep(old)).toBe(true);
  });
});
