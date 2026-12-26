import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { uuidTime } from "../src/client/lib/health/db/batches.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const WEIGHT = "loinc:29463-7";
const HR = "loinc:8867-4";
const AT = Date.UTC(2026, 10, 18, 4);
const HOUR = 3_600_000;
const TZ = 480;
const LAB_ID = "0193a1b2-0000-7000-8000-000000000001";

function rig() {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => AT + HOUR });
  return { db, h };
}
type H = ReturnType<typeof createHandlers>;

const enter = (h: H, value: number, ms: number) =>
  h.enterManual({ entries: [{ metric: WEIGHT, value, unit: "kg", at: { ms, tz_min: TZ } }] });
const lab = (h: H) =>
  h.ingest({ doc: { v: 1, id: LAB_ID, uid: "did:zu:me", src: "lab:seca-01", at: AT, tz: TZ, obs: [{ code: WEIGHT, v: 61.5, u: "kg" }] } });
const daily = (db: NodeDb) => Number(db.all<{ n: number }>("SELECT count(*) AS n FROM daily")[0]?.n);
const visible = (db: NodeDb) => Number(db.all<{ n: number }>("SELECT count(*) AS n FROM v_observation")[0]?.n);

describe("数据来源", () => {
  it("lists each connector once, with its batches newest first and what each holds", () => {
    const { h } = rig();
    enter(h, 70, AT);
    enter(h, 71, AT + 24 * HOUR);
    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: HR, start_ms: AT, tz_min: TZ, value: 60 }] });
    lab(h);

    expect(
      h
        .sources()
        .map((s) => [s.connector, s.batches])
        .sort(),
    ).toEqual([
      ["lab", 1],
      ["manual", 2],
      ["whoop", 1],
    ]);
    const manual = h.batches({ connector: "manual" });
    expect(manual).toHaveLength(2);
    expect(manual[0]?.importId).toBeGreaterThan(manual[1]?.importId as number);
    expect(manual[0]).toMatchObject({ metrics: 1, status: "done" });

    const one = h.batch({ importId: manual[0]!.importId });
    expect(one.rows).toBe(1);
    expect(one.items).toEqual([
      { code: WEIGHT, name: expect.any(String), unit: "kg", agg: "instant", start_ms: AT + 24 * HOUR, end_ms: null, value: 71 },
    ]);
    expect(h.batches({ connector: "lab" })[0]?.at).toBe(uuidTime(LAB_ID));
  });

  it("deletes one batch: its rows and the day they made go, the other batch stays", () => {
    const { db, h } = rig();
    enter(h, 70, AT);
    enter(h, 71, AT + 24 * HOUR);
    const [newer, older] = h.batches({ connector: "manual" });
    expect(daily(db)).toBe(2);

    expect(h.eraseBatch({ importId: newer!.importId })).toEqual({ deleted: 1 });
    expect(visible(db)).toBe(1);
    expect(daily(db)).toBe(1);
    expect(h.batches({ connector: "manual" }).map((b) => b.importId)).toEqual([older!.importId]);
    expect(() => h.eraseBatch({ importId: newer!.importId })).toThrow();
  });

  it("deletes a whole connector and leaves the others", () => {
    const { db, h } = rig();
    enter(h, 70, AT);
    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: HR, start_ms: AT, tz_min: TZ, value: 60 }] });
    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: HR, start_ms: AT + HOUR, tz_min: TZ, value: 62 }] });

    expect(h.eraseSource({ connector: "whoop" })).toEqual({ deleted: 2, batches: 2 });
    expect(h.sources().map((s) => s.connector)).toEqual(["manual"]);
    expect(visible(db)).toBe(1);
  });

  it("a lab result deleted is not taken in again when it is offered once more", () => {
    const { db, h } = rig();
    expect(lab(h).outcome).toBe("saved");
    const [only] = h.batches({ connector: "lab" });
    h.eraseBatch({ importId: only!.importId });
    expect(lab(h).outcome).toBe("seen");
    expect(visible(db)).toBe(0);
    expect(h.sources()).toEqual([]);
  });

  it("renumbers a deleted batch without checking every reading against it, and turns key checks back on", () => {
    const { db, h } = rig();
    enter(h, 70, AT);
    enter(h, 71, AT + 24 * HOUR);
    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: HR, start_ms: AT, tz_min: TZ, value: 60 }] });
    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: HR, start_ms: AT + HOUR, tz_min: TZ, value: 62 }] });
    const keys = () => Number(db.all<{ foreign_keys: number }>("PRAGMA foreign_keys")[0]?.foreign_keys);
    const during: number[] = [];
    const exec = db.exec;
    db.exec = (sql, params) => {
      if (sql.startsWith("UPDATE import SET status = 'erased'")) during.push(keys());
      exec(sql, params);
    };
    const [newer] = h.batches({ connector: "manual" });
    h.eraseBatch({ importId: newer!.importId });
    h.eraseSource({ connector: "whoop" });
    expect(during).toEqual([0, 0, 0]);
    expect(keys()).toBe(1);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(() => h.eraseBatch({ importId: newer!.importId })).toThrow(/no_import|import_state/);
    expect(keys()).toBe(1);
  });

  it("keeps one batch when a newer one delivered every row again, and none for a sync with nothing", () => {
    const { h } = rig();
    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: HR, start_ms: AT, tz_min: TZ, value: 60 }] });
    h.importLink({ connector: "whoop", userId: "w-1", rows: [{ metric: HR, start_ms: AT, tz_min: TZ, value: 61 }] });
    h.importLink({ connector: "whoop", userId: "w-1", rows: [] });
    const left = h.batches({ connector: "whoop" });
    expect(left.map((b) => b.metrics)).toEqual([1]);
    expect(h.batch({ importId: left[0]!.importId }).rows).toBe(1);
  });

  it("keeps records a provider sent without an id, since nothing says they are the same one", () => {
    const { db, h } = rig();
    for (const [i, id] of ["undefined", "undefined", "w1", "w1"].entries())
      h.importLink({
        connector: "wahoo",
        userId: "w-1",
        rows: [{ metric: HR, start_ms: AT + i * HOUR, tz_min: TZ, value: 60 + i, detail: { wahoo: id } }],
      });
    expect(db.all<{ value: number }>("SELECT value FROM observation ORDER BY start_ms").map((r) => r.value)).toEqual([60, 61, 63]);
  });

  it("reads a UUIDv7's time and nothing from other ids", () => {
    expect(uuidTime("0193a1b2-0000-7000-8000-000000000001")).toBe(0x0193a1b20000);
    expect(uuidTime("not-a-uuid")).toBeNull();
    expect(uuidTime("0193a1b2-0000-4000-8000-000000000001")).toBeNull();
  });
});
