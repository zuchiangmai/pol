import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { mergeAttached } from "../src/client/lib/health/db/merge.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const WEIGHT = "loinc:29463-7";
const AT = Date.UTC(2026, 10, 18, 4);
const HOUR = 3_600_000;
const TZ = 480;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function rig(file?: string) {
  const db = freshDb(file);
  seedMetrics(db);
  const h = createHandlers(db, { now: () => AT + HOUR });
  return { db, h };
}

type H = ReturnType<typeof createHandlers>;
const enter = (h: H, value: number, ms = AT, unit = "kg") =>
  h.enterManual({ entries: [{ metric: WEIGHT, value, unit, at: { ms, tz_min: TZ } }] });
const entry = (value: number, ms = AT, unit = "kg") => ({ metric: WEIGHT, value, unit, at: { ms, tz_min: TZ } });
const key = (start_ms = AT) => ({ code: WEIGHT, start_ms });
const weights = (db: NodeDb) =>
  db
    .all<{ start_ms: number; value: number }>(
      "SELECT o.start_ms, o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = ? ORDER BY o.start_ms",
      [WEIGHT],
    )
    .map((r) => [Number(r.start_ms), Number(r.value)]);

describe("an entry made by hand", () => {
  it("is opened as typed, and a change at the same time replaces its value", () => {
    const { db, h } = rig();
    enter(h, 150, AT, "[lb_av]");
    expect(h.latest().find((r) => r.code === WEIGHT)?.raw).toEqual({ value: 150, unit: "[lb_av]" });
    h.editManual({ key: key(), entry: entry(68) });
    expect(weights(db)).toEqual([[AT, 68]]);
    expect(h.latest().find((r) => r.code === WEIGHT)).toMatchObject({ value: 68, raw: { value: 68, unit: "kg" }, connector: "manual" });
  });

  it("moved to another time leaves nothing at the old one", () => {
    const { db, h } = rig();
    enter(h, 111);
    h.editManual({ key: key(), entry: entry(71, AT - HOUR) });
    expect(weights(db)).toEqual([[AT - HOUR, 71]]);
  });

  it("deleted, is gone and the one before it shows; a backup taken before does not bring it back", () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-health-"));
    dirs.push(dir);
    const { db, h } = rig(join(dir, "device.db"));
    enter(h, 70, AT - 24 * HOUR);
    enter(h, 111);
    const backup = join(dir, "backup.db");
    db.exec("VACUUM INTO ?", [backup]);

    h.removeManual({ key: key() });
    expect(weights(db)).toEqual([[AT - 24 * HOUR, 70]]);
    expect(h.latest().find((r) => r.code === WEIGHT)?.value).toBe(70);

    db.exec("ATTACH DATABASE ? AS plain", [backup]);
    try {
      mergeAttached(db, "plain", { now: AT + 2 * HOUR });
    } finally {
      db.exec("DETACH DATABASE plain");
    }
    expect(weights(db)).toEqual([[AT - 24 * HOUR, 70]]);
    db.close();
  });

  it("is the only thing a change or a deletion touches: a value refused changes nothing, and another source's value is not one", () => {
    const { db, h } = rig();
    enter(h, 111);
    expect(() => h.editManual({ key: key(), entry: { ...entry(1), value: 2 ** 60 } })).toThrow(/rejected/);
    expect(weights(db)).toEqual([[AT, 111]]);

    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: WEIGHT, start_ms: AT - HOUR, tz_min: TZ, value: 80, unit: "kg" }] });
    expect(() => h.removeManual({ key: key(AT - HOUR) })).toThrow(/no_row/);
    expect(() => h.editManual({ key: key(AT - HOUR), entry: entry(81, AT - HOUR) })).toThrow(/no_row/);
    expect(weights(db)).toEqual([
      [AT - HOUR, 80],
      [AT, 111],
    ]);
  });

  it("is deleted or moved on its own when it was saved together with others, and a backup does not bring it back", () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-health-"));
    dirs.push(dir);
    const { db, h } = rig(join(dir, "device.db"));
    h.enterManual({ entries: [entry(150, AT, "[lb_av]"), entry(70, AT - HOUR), entry(71, AT - 2 * HOUR)] });
    const detail = () => db.all<{ detail: string }>("SELECT detail FROM observation WHERE start_ms = ?", [AT])[0]?.detail;
    const typed = detail();
    const backup = join(dir, "backup.db");
    db.exec("VACUUM INTO ?", [backup]);

    h.removeManual({ key: key(AT - HOUR) });
    h.editManual({ key: key(AT - 2 * HOUR), entry: entry(72, AT - 3 * HOUR) });
    db.exec("ATTACH DATABASE ? AS plain", [backup]);
    try {
      mergeAttached(db, "plain", { now: Date.now() });
    } finally {
      db.exec("DETACH DATABASE plain");
    }
    const left = weights(db);
    expect(left.map(([at]) => at)).toEqual([AT - 3 * HOUR, AT]);
    expect(left[1]?.[1]).toBeCloseTo(68.0389, 3);
    expect(detail()).toBe(typed);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    db.close();
  });
});
