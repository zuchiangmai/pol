import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { mergeAttached } from "../src/client/lib/health/db/merge.ts";
import { digest, inventory } from "../src/client/lib/health/db/sync.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { decode as polar } from "../src/client/lib/health/polar/decode.ts";
import { decode as whoop } from "../src/client/lib/health/whoop/decode.ts";
import { freshDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 7, 6);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function device() {
  const dir = mkdtempSync(join(tmpdir(), "pol-moved-"));
  dirs.push(dir);
  const file = join(dir, "health.db");
  const db = freshDb(file);
  seedMetrics(db);
  return { db, file, h: createHandlers(db, { now: () => NOW }) };
}
type Device = ReturnType<typeof device>;

const days = (d: Device, code: string) =>
  d.db
    .all<{ day: string; n: number; sum: number }>(
      "SELECT day, n, sum FROM daily WHERE metric_id = (SELECT id FROM metric WHERE code = ?) ORDER BY day",
      [code],
    )
    .map((r) => [r.day, Number(r.n), Math.round(Number(r.sum))]);

const night = (id: string, end: string) => ({
  id,
  cycle_id: 7,
  start: "2026-12-05T15:00:00.000Z",
  end,
  timezone_offset: "+08:00",
  nap: false,
  score_state: "SCORED",
  score: { sleep_efficiency_percentage: 90, stage_summary: { total_rem_sleep_time_milli: 3_600_000 } },
});
const cycle = {
  id: 7,
  start: "2026-12-05T15:00:00.000Z",
  end: "2026-12-06T15:00:00.000Z",
  timezone_offset: "+08:00",
  score_state: "SCORED",
  score: { strain: 10, kilojoule: 8368 },
};
const slept = (end: string) => whoop({ cycles: [cycle], sleeps: [night("s-1", end)], tz: 480 }, NOW);
const importWhoop = (d: Device, end: string) => d.h.importLink({ connector: "whoop", userId: "7", rows: slept(end) });

function merge(into: Device, from: Device) {
  into.db.exec("ATTACH DATABASE ? AS plain", [from.file]);
  try {
    mergeAttached(into.db, "plain", { now: Date.now() });
  } finally {
    into.db.exec("DETACH DATABASE plain");
  }
}

describe("a provider record that comes back under another time", () => {
  it("counts a Polar day once after the time zone changes", () => {
    for (const [first, then] of [
      [420, 540],
      [540, 420],
    ] as const) {
      const d = device();
      const rows = (tz: number) => polar({ activities: [{ end_time: "2026-12-05T23:59:59", steps: 9000 }], tz }, NOW);
      expect(rows(first).length).toBeGreaterThan(0);
      d.h.importLink({ connector: "polar", userId: "1", rows: rows(first) });
      d.h.importLink({ connector: "polar", userId: "1", rows: rows(then) });
      expect(days(d, "x:daily_steps")).toEqual([["2026-12-05", 1, 9000]]);
    }
  });

  it("counts a WHOOP night and its day once after the wake time is edited, on either side of midnight", () => {
    const d = device();
    importWhoop(d, "2026-12-05T15:50:00.000Z");
    expect(days(d, "x:daily_calories_total")).toEqual([["2026-12-05", 1, 2000]]);
    importWhoop(d, "2026-12-05T23:30:00.000Z");
    expect(days(d, "x:daily_calories_total")).toEqual([["2026-12-06", 1, 2000]]);
    expect(days(d, "x:daily_rem_sleep")).toEqual([["2026-12-06", 1, 3_600_000]]);
    expect(d.h.sources().map((s) => s.connector)).toEqual(["whoop"]);
  });

  it("leaves other records and other people's sources alone", () => {
    const d = device();
    importWhoop(d, "2026-12-05T23:00:00.000Z");
    d.h.importLink({ connector: "whoop", userId: "8", rows: slept("2026-12-05T23:30:00.000Z") });
    d.h.importLink({
      connector: "whoop",
      userId: "7",
      rows: whoop({ sleeps: [night("s-2", "2026-12-05T23:40:00.000Z")], tz: 480 }, NOW),
    });
    expect(days(d, "x:daily_rem_sleep").map(([, n]) => n)).toEqual([2, 1]);
  });

  it("does not come back from another device that still has the old row, and both end up alike", () => {
    const a = device();
    const b = device();
    importWhoop(a, "2026-12-05T23:00:00.000Z");
    merge(b, a);
    importWhoop(a, "2026-12-05T23:30:00.000Z");
    merge(a, b);
    merge(b, a);
    for (const d of [a, b]) expect(days(d, "x:daily_calories_total")).toEqual([["2026-12-06", 1, 2000]]);
    const text = (d: Device) => digest(inventory(d.db, () => false));
    expect(text(a)).toBe(text(b));
  });
});
