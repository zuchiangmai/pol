import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { createToolbox } from "../src/client/lib/ai/tools.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { decode } from "../src/client/lib/health/whoop/decode.ts";
import { freshDb } from "./sqlite.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 20, 6);
const WEIGHT = "loinc:29463-7";
const sleep = (rem: number, deep = 1_800_000) => ({
  id: "s-1",
  cycle_id: 7,
  start: "2026-12-19T15:00:00.000Z",
  end: "2026-12-19T23:00:00.000Z",
  timezone_offset: "+08:00",
  nap: false,
  score_state: "SCORED",
  score: { sleep_efficiency_percentage: 90, stage_summary: { total_rem_sleep_time_milli: rem, total_slow_wave_sleep_time_milli: deep } },
});

function device() {
  const db = freshDb();
  seedMetrics(db);
  let now = T0;
  const h = createHandlers(db, { now: () => now });
  const sync = (at: number, d: Parameters<typeof decode>[0]) => {
    now = at;
    return h.importLink({ connector: "whoop", userId: "7", rows: decode({ tz: 480, ...d }, at) }).written;
  };
  const weights = () =>
    db
      .all<{ value: number; connector: string }>(
        "SELECT o.value, s.connector FROM observation o JOIN source s ON s.id = o.source_id JOIN metric m ON m.id = o.metric_id WHERE m.code = ? ORDER BY o.start_ms",
        [WEIGHT],
      )
      .map((r) => `${r.connector} ${r.value}`);
  return { db, h, sync, weights };
}

it("stores a service's profile weight once, again when it changes, and never over a real measurement", () => {
  const d = device();
  for (let i = 0; i < 3; i++) d.sync(T0 + i * DAY, { body: { weight_kilogram: 75 } });
  expect(d.weights()).toEqual(["whoop 75"]);
  d.sync(T0 + 3 * DAY, { body: { weight_kilogram: 74 } });
  expect(d.weights()).toEqual(["whoop 75", "whoop 74"]);
  const other = device();
  other.h.enterManual({ entries: [{ metric: WEIGHT, value: 82, unit: "kg", at: { ms: T0 - 3_600_000, tz_min: 480 } }] });
  other.sync(T0, { body: { weight_kilogram: 75 } });
  expect(other.weights()).toEqual(["manual 82"]);
});

it("writes nothing and opens no batch when a sync brings nothing new, and rewrites a whole record when part of it changed", () => {
  const d = device();
  const first = d.sync(T0, { sleeps: [sleep(3_600_000)] });
  expect(first).toBeGreaterThan(3);
  expect(d.sync(T0 + 3_600_000, { sleeps: [sleep(3_600_000)] })).toBe(0);
  expect(d.db.all("SELECT 1 FROM import")).toHaveLength(1);
  expect(d.sync(T0 + 7_200_000, { sleeps: [sleep(4_000_000)] })).toBe(first);
  const kept = d.db.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0]?.n;
  expect(Number(kept)).toBe(first);
});

it("tells the model how long a sleep lasted, on the day it ended", async () => {
  const d = device();
  d.sync(T0, { sleeps: [sleep(3_600_000)] });
  const box = createToolbox(d.h as unknown as Parameters<typeof createToolbox>[0], () => T0);
  const { text } = await box.run("query_health_indicators", JSON.stringify({ keywords: ["sleep"] }));
  expect(text).toMatch(/2026-12-20 \| [^|]*Bed[^|]* \| 8 h 0 min/);
  expect(text).toContain("1 h 0 min");
  expect(text).not.toMatch(/\d ms\b/);
});

it("never lets an older stamp replace a newer one", () => {
  const d = device();
  d.h.setSettings({ values: { "stamp.seca": 2_000 } });
  d.h.setSettings({ values: { "stamp.seca": 1_000 } });
  expect(d.h.getSettings({ keys: ["stamp.seca"] })).toEqual({ "stamp.seca": 2_000 });
});
