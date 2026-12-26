import { applyLanguages } from "@pol/locale/words";
import { beforeAll, expect, test } from "vitest";
import type { RoomNight } from "../src/client/lib/health/score/room/report.ts";
import { headingOf, leadOf } from "../src/client/room/night-heading.ts";

const H = 3_600_000;
const END = Date.UTC(2026, 11, 7, 0);
const night = (o: Partial<Pick<RoomNight, "kind" | "sleep" | "window">> = {}): RoomNight =>
  ({
    day: "2026-12-07",
    kind: "night",
    window: { start: END - 8 * H, end: END, tz: 420 },
    sleep: null,
    ...o,
  }) as Partial<RoomNight> as RoomNight;
const slept = (asleepMs: number | null) =>
  night({ sleep: { asleepMs, bedMs: 8 * H } as Partial<NonNullable<RoomNight["sleep"]>> as RoomNight["sleep"] });
const at = { now: END + H, from: END - 30 * H, past: false };

beforeAll(async () => {
  await applyLanguages(["en"]);
});

test("a night is last night for twelve hours, and its date after that or once the stay is over", () => {
  expect(headingOf(night(), at)).toBe("Last night");
  expect(headingOf(night(), { ...at, now: END + 12 * H })).toBe("Last night");
  expect(headingOf(night(), { ...at, now: END + 12 * H + 1 })).toBe("Mon, Dec 7");
  expect(headingOf(night(), { ...at, past: true })).toBe("Mon, Dec 7");
});

test("a report that isn't a night says what it covers", () => {
  expect(headingOf(night({ kind: "nap" }), at)).toBe("Nap");
  const so = night({ kind: "stay" });
  expect(headingOf(so, { ...at, from: so.window.start })).toBe("Since you checked in");
  expect(headingOf(so, { ...at, from: so.window.start, past: true })).toBe("This stay");
  expect(headingOf(so, at)).toBe("Last 24 hours");
});

test("good morning is said only in the morning, and time in bed is never called sleep", () => {
  expect(leadOf(slept(7 * H), { ...at, morning: true }).text).toBe("Good morning. Last night you slept");
  expect(leadOf(slept(null), { ...at, morning: true }).text).toBe("Good morning. Last night you were in bed for");
  expect(leadOf(slept(7 * H), { ...at, morning: false }).text).toBe("Mon, Dec 7, asleep for");
  expect(leadOf(slept(null), { ...at, morning: false }).text).toBe("Mon, Dec 7, in bed for");
  expect(leadOf(slept(7 * H), { ...at, now: END + 40 * H, morning: true }).text).toBe("Mon, Dec 7, asleep for");
  expect(leadOf(night(), { ...at, morning: true }).text).toBe("No sleep record for this night");
});
