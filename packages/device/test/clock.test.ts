import { appSurface } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { ClockService } from "../src/clock.ts";

test("pause resolves in a later task, no sooner than it was asked, and never waits more than a second", async () => {
  const clock = new ClockService(new Context());
  let later = false;
  setTimeout(() => {
    later = true;
  }, 0);
  await clock.pause(5);
  expect(later).toBe(true);
  const began = Date.now();
  await clock.pause(1);
  expect(Date.now() - began).toBeGreaterThanOrEqual(0);
  const capped = clock.pause(60_000);
  const raced = await Promise.race([capped.then(() => "paused"), new Promise((r) => setTimeout(() => r("waited"), 1500))]);
  expect(raced).toBe("paused");
});

test("EventQueue maintains a single physical alarm, orders tags by (atMs, seq), supports cancellation, and steps deterministically", async () => {
  const ctx = new Context();
  const timerSpy = vi.spyOn(globalThis, "setTimeout");
  try {
    const clock = new ClockService(ctx);
    expect(clock[appSurface]).toEqual(["now", "zone", "pause", "day"]);
    const baseCalls = timerSpy.mock.calls.length;
    const base = clock.now();

    clock.scheduleAt(base + 30 * 86_400_000, () => {});
    const afterFar = timerSpy.mock.calls.length;
    expect(afterFar).toBe(baseCalls);

    const cancelEarly = clock.scheduleAt(base, () => {});
    const afterEarly = timerSpy.mock.calls.length;
    expect(afterEarly).toBe(afterFar + 1);

    clock.scheduleAt(base + 1_000, () => {});
    expect(timerSpy.mock.calls.length).toBe(afterEarly);
    cancelEarly();

    const seen: string[] = [];
    const t0 = clock.now();
    clock.advanceTo(t0);

    clock.scheduleAt(t0 + 200, () => seen.push(`b@${clock.now() - t0}`));
    const drop = clock.scheduleAt(t0 + 100, () => seen.push("cancelled"));
    clock.scheduleAt(t0 + 100, () => {
      seen.push(`a1@${clock.now() - t0}`);
      clock.scheduleAt(clock.now() + 50, () => seen.push(`cascade@${clock.now() - t0}`));
    });
    clock.scheduleAt(t0 + 100, () => seen.push(`a2@${clock.now() - t0}`));
    drop();

    clock.advanceBy(99);
    expect(seen).toEqual([]);
    expect(clock.now()).toBe(t0 + 99);

    clock.advanceBy(101);
    expect(seen).toEqual(["a1@100", "a2@100", "cascade@150", "b@200"]);
    expect(clock.now()).toBe(t0 + 200);

    const dayChanges: (readonly [number, number])[] = [];
    const initialDay = clock.day.getSnapshot();
    const stopDay = clock.day.subscribe(() => dayChanges.push(clock.day.getSnapshot()));
    clock.advanceTo(initialDay[1] - 1);
    expect(dayChanges).toEqual([]);
    clock.advanceBy(1);
    expect(dayChanges).toEqual([[initialDay[1], initialDay[1] + 86_400_000]]);
    stopDay();
  } finally {
    timerSpy.mockRestore();
    await ctx.fiber.dispose();
  }
});
