import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { begin, finish, type ObsRow, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const STEPS = "loinc:55423-8";
const TZ = 420;
const at = (day: number, hour: number) => Date.UTC(2026, 11, day, hour) - TZ * 60_000;
const steps = (day: number, hour: number, value: number): ObsRow => ({
  metric: STEPS,
  start_ms: at(day, hour),
  end_ms: at(day, hour) + 900_000,
  tz_min: TZ,
  value,
});

function rig() {
  const db = freshDb();
  seedMetrics(db);
  const add = (source: { connector: string; externalId: string; name: string; priority?: number }, rows: ObsRow[]) => {
    const { importId } = begin(db, source, "test");
    write(db, importId, rows);
    finish(db, importId);
  };
  const h = createHandlers(db, { now: () => at(24, 20) });
  return { add, latest: (code: string) => h.latest().find((r) => r.code === code) };
}

const PHONE = { connector: "apple_health", externalId: "phone", name: "Phone" };
const WATCH = { connector: "apple_health", externalId: "watch", name: "Watch" };

it("shows the whole day for something that adds up, not its last quarter of an hour", () => {
  const { add, latest } = rig();
  add(PHONE, [steps(23, 9, 9000), steps(24, 0, 100), steps(24, 9, 3000), steps(24, 18, 45)]);
  expect(latest(STEPS)).toMatchObject({ value: 3145, start_ms: at(24, 18), sourceName: "Phone" });
});

it("never adds two devices that counted the same steps", () => {
  const { add, latest } = rig();
  add(WATCH, [steps(24, 9, 2900), steps(24, 10, 100)]);
  add(PHONE, [steps(24, 9, 3000), steps(24, 18, 45)]);
  expect([3000, 3045]).toContain(latest(STEPS)?.value);
});

it("keeps each ride on the bike as its own ride", () => {
  const { add, latest } = rig();
  const ride = (hour: number, value: number): ObsRow => ({ metric: "x:bike/distance", start_ms: at(24, hour), tz_min: TZ, value });
  add({ connector: "lab", externalId: "bike-1", name: "Bike" }, [ride(9, 4000), ride(11, 2500)]);
  expect(latest("x:bike/distance")?.value).toBe(2500);
});
