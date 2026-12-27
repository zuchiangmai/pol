import { expect, test } from "vitest";
import { againstUsual, heroOf } from "../src/client/board/sleep-hero-when.ts";
import type { RoomNight } from "../src/client/lib/health/score/room/report.ts";
import type { Night } from "../src/client/lib/health/score/sleep/night.ts";

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 27, 1);
const slept = { day: "2026-12-27", asleepMs: 7 * H, bedMs: 8 * H } as Night;
const night = (o: Partial<RoomNight> = {}) => ({ sleep: slept, window: { start: NOW - 9 * H, end: NOW - H, tz: 420 }, ...o }) as RoomNight;

test("the morning leads with last night, and the rest of the day with the room", () => {
  const at = { uneasy: false, night: night(), now: NOW };
  expect(heroOf({ ...at, greeting: "morning" })).toBe("night");
  expect(heroOf({ ...at, greeting: null })).toBe("room");
  expect(heroOf({ ...at, greeting: "evening" })).toBe("room");
});

test("a room that needs attention comes first, even in the morning", () => {
  expect(heroOf({ uneasy: true, night: night(), greeting: "morning", now: NOW })).toBe("room");
});

test("the morning leads with the room when last night has no sleep, or is not in yet", () => {
  const at = { uneasy: false, greeting: "morning", now: NOW } as const;
  expect(heroOf({ ...at, night: night({ sleep: null }) })).toBe("room");
  expect(heroOf({ ...at, night: night({ window: { start: NOW - 33 * H, end: NOW - 25 * H, tz: 420 } }) })).toBe("room");
  expect(heroOf({ ...at, night: undefined })).toBe("room");
  expect(heroOf({ ...at, night: null })).toBe("night");
});

const trend = (n: number, asleep: number | null, bed = 480) =>
  Array.from({ length: n }, (_, i) => ({
    day: `2026-12-${String(27 - i).padStart(2, "0")}`,
    asleep,
    bed,
    shifted: false,
    sourceId: 1,
    efficiency: null,
  }));

test("a night is set against the other nights, never against itself", () => {
  const nights = trend(11, 400).map((n, i) => (i ? n : { ...n, asleep: 900 }));
  expect(againstUsual(night(), nights)).toEqual({ way: "more", min: 20 });
  expect(againstUsual(night({ sleep: { ...slept, asleepMs: 6 * H } }), nights)).toEqual({ way: "less", min: 40 });
  expect(againstUsual(night({ sleep: { ...slept, asleepMs: 405 * 60_000 } }), nights)?.way).toBe("same");
});

test("time asleep and time in bed are never compared with each other", () => {
  expect(againstUsual(night(), trend(20, null))).toBeNull();
  expect(againstUsual(night({ sleep: { ...slept, asleepMs: null } }), trend(20, null))).toEqual({ way: "same", min: 0 });
  expect(againstUsual(night(), trend(7, 400))).toBeNull();
  expect(againstUsual(night(), null)).toBeNull();
  expect(againstUsual(night({ sleep: null }), trend(20, 400))).toBeNull();
});

test("a night that isn't complete yet, or was cut short, is not compared", () => {
  const nights = trend(11, 500);
  expect(againstUsual(night(), nights)?.way).toBe("less");
  for (const part of [{ early: true }, { brief: true }, { cut: true }]) expect(againstUsual(night(part), nights)).toBeNull();
});
