import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bikePage, ENDED_SHOWN_MS } from "../src/client/devices/bike/bike-model.ts";

type PageIn = Parameters<typeof bikePage>[0];

const NOW = Date.UTC(2026, 11, 3, 12);
const arbReadiness = fc.constantFrom<PageIn["readiness"]>("ready", "no_hr", "no_bike", "down", "waiting", "releasing", "in_use");
const arbMine = (state: fc.Arbitrary<"open" | "closed">): fc.Arbitrary<NonNullable<PageIn["mine"]>> =>
  fc
    .record({
      state,
      ago: fc.integer({ min: 0, max: 4 * ENDED_SHOWN_MS }),
      length: fc.integer({ min: 0, max: 3_600_000 }),
      ended: fc.boolean(),
      reason: fc.constantFrom(null, "stopped", "timeout"),
      result: fc.constantFrom<NonNullable<PageIn["mine"]>["result"]>("pending", "ready", "empty", null),
    })
    .map(({ state: s, ago, length, ended, reason, result }) => ({
      state: s,
      from: NOW - ago - length,
      to: s === "closed" && ended ? NOW - ago : null,
      reason,
      result,
    }));
const arbPage = (mine: fc.Arbitrary<PageIn["mine"]>, unsaved: fc.Arbitrary<boolean>): fc.Arbitrary<PageIn> =>
  fc.record({
    readiness: arbReadiness,
    mine,
    lastHr: fc.option(fc.integer({ min: NOW - 3_600_000, max: NOW }), { nil: null }),
    refused: fc.boolean(),
    unsaved,
    bad: fc.boolean(),
    connected: fc.boolean(),
    now: fc.constant(NOW),
  });

describe("the ride page, over generated states", () => {
  it("shows an ended ride whose result is not stored yet as unsaved and never offers a new start, however long ago it ended (fix 319308140)", () => {
    fc.assert(
      fc.property(arbPage(arbMine(fc.constant("closed")), fc.constant(true)), fc.integer({ min: 1, max: 60_000 }), (p, warn) => {
        const page = bikePage(p, warn);
        expect(page.phase).toBe("unsaved");
        expect(page.canStart).toBe(false);
        expect(page.hrWarn).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it("offers a start exactly when no ride is on, nothing waits to be stored and the devices are ready (fix 319308140)", () => {
    fc.assert(
      fc.property(
        arbPage(fc.option(arbMine(fc.constantFrom("open", "closed")), { nil: null }), fc.boolean()),
        fc.integer({ min: 1, max: 60_000 }),
        (p, warn) => {
          const page = bikePage(p, warn);
          const riding = p.mine?.state === "open";
          const waiting = p.mine?.state === "closed" && p.unsaved;
          expect(page.phase === "riding").toBe(riding);
          expect(page.phase === "unsaved").toBe(waiting);
          expect(page.canStart).toBe(!riding && !waiting && p.readiness === "ready");
          expect(page.elapsed).toBeGreaterThanOrEqual(0);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("a bike someone else is riding", () => {
  const T = 1_800_000_000_000;
  const base = { lastHr: null, refused: false, unsaved: false, bad: false, connected: true, now: T };
  it("asks before a ride and stays quiet over the rider's own finished ride", () => {
    expect(bikePage({ ...base, readiness: "in_use", mine: null }, 15_000)).toMatchObject({
      phase: "idle",
      hint: "in_use",
      canStart: false,
    });
    const done = {
      id: "s",
      state: "closed" as const,
      from: T - 600_000,
      to: T - 60_000,
      reason: "user" as const,
      result: "ready" as const,
    };
    expect(bikePage({ ...base, readiness: "in_use", mine: done }, 15_000)).toMatchObject({ phase: "saved", hint: null });
  });
});
