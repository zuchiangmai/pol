import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import type { ObsRow } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const MIN = 60_000;
const H = 60 * MIN;
const EVE = Date.UTC(2026, 11, 6, 13);
const MORNING = EVE + 12 * H;
const TZ = "Asia/Bangkok";
const pt = (metric: string, start_ms: number, value: number): ObsRow => ({ metric, start_ms, end_ms: null, tz_min: 420, value });
const air = (at: number) => [pt("x:room_co2", at, 700), pt("x:room_temperature", at, 23)];

it("keeps both halves of a night when the person moves rooms in the middle of it", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => MORNING });
  const move = EVE + 6 * H;
  h.importRoom({
    room: "room-a",
    name: "A",
    stay: "AAAAAAAAAAAAAAAAAAAAAQ",
    rows: [...air(EVE), pt("x:bed_occupied", EVE + H, 1), pt("x:bed_occupied", move - 10 * MIN, 0)],
    end: { ms: move, tz_min: 420 },
  });
  h.importRoom({
    room: "room-b",
    name: "B",
    stay: "BBBBBBBBBBBBBBBBBBBBBQ",
    rows: [...air(move), ...air(move + 5 * H), pt("x:bed_occupied", move + 10 * MIN, 1), pt("x:bed_occupied", move + 5 * H, 0)],
  });
  const first = h.roomReport({ room: "room-a", from: EVE, to: move, ended: true, tz: TZ });
  const second = h.roomReport({ room: "room-b", from: move, to: MORNING, ended: false, tz: TZ, heard: MORNING });
  expect(first.nights.at(-1)?.sleep?.bedMs).toBe(5 * H - 10 * MIN);
  expect(second.nights.at(-1)?.sleep?.bedMs).toBe(5 * H - 10 * MIN);
  const [night, ...rest] = h.sleepPage({ today: "2026-12-07", age: null, days: 3 }).nights;
  expect(rest).toEqual([]);
  expect(night).toMatchObject({ start: EVE + H, end: move + 5 * H, bedMs: 10 * H - 20 * MIN });
});
