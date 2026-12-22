import { expect, it } from "vitest";
import { liveVo2, record, traceFor } from "../src/client/devices/bike/live-vo2.ts";
import { effortsOf, type Point, peakOf, vo2Of } from "../src/client/lib/health/score/fitness/vo2max.ts";

const T0 = Date.UTC(2026, 11, 7, 9);
const KG = 75;
const BASE = { kg: { value: KG, at: T0 }, rest: 60 };

function ride(drop = 0) {
  const power: Point[] = [];
  const hr: Point[] = [];
  let beat = 80;
  for (let s = 0; s < 12 * 60; s++) {
    const watts = s < 180 ? 80 : s < 450 ? 120 : 170;
    beat += (60 + watts * 0.55 - beat) / 40;
    if (drop && (s * 7919) % 100 < drop * 100) continue;
    power.push([T0 + s * 1000 + 300, watts + ((s * 7) % 11) - 5]);
    hr.push([T0 + s * 1000 + 300, Math.round(beat)]);
  }
  return { power, hr, end: T0 + 12 * 60_000 };
}

function feed(id: string, r: ReturnType<typeof ride>) {
  const t = traceFor(id, T0);
  for (const [i, [at, power]] of r.power.entries())
    record(t, { at, power, cadence: 80, speed: null, distance: null, hr: r.hr[i]?.[1] ?? null });
  return t;
}

it("gives the same estimate as the saved ride when it has the same seconds", () => {
  const r = ride();
  const live = liveVo2(feed("a", r), BASE, [], 40);
  const second = (p: Point[]): Point[] => p.map(([at, v]) => [Math.floor(at / 1000) * 1000, v]);
  const me = {
    start_ms: T0,
    fitness: { efforts: effortsOf(second(r.power), second(r.hr), T0, r.end), peak: peakOf(second(r.hr), T0, r.end), hasHr: true, ...BASE },
  };
  const saved = vo2Of(me, [me], 40);
  expect(saved.ok).toBe(true);
  expect(live).toEqual({
    result: saved,
    partial: false,
    steady: { seconds: expect.any(Number), watts: expect.any(Number), room: expect.any(Number), low: false, hr: expect.any(Number) },
    zone: { lo: 120, hi: 162 },
    rest: true,
  });
});

it("counts this ride's own peak heart rate, as the saved ride does", () => {
  const t = feed("peak", ride());
  for (let s = 0; s < 40; s++)
    record(t, { at: T0 + 12 * 60_000 + s * 1000, power: 300, cadence: 90, speed: null, distance: null, hr: 190 });
  const live = liveVo2(t, BASE, [], 40);
  expect(live.result.ok && live.result.hrMax).toBe(190);
});

it("stays within 1 mL/kg/min when a few seconds go missing", () => {
  const full = liveVo2(feed("b", ride()), BASE, [], 40).result;
  const gaps = liveVo2(feed("c", ride(0.05)), BASE, [], 40).result;
  if (!full.ok || !gaps.ok) throw new Error("no estimate");
  expect(Math.abs(full.value - gaps.value)).toBeLessThanOrEqual(1);
});

it("counts by the samples' own time, so a phone clock that runs slow or fast changes nothing", () => {
  const r = ride();
  const want = liveVo2(feed("e", r), BASE, [], 40);
  const t = traceFor("skew", T0 + 20_000);
  for (const [i, [at, power]] of r.power.entries())
    record(t, { at, power, cadence: 80, speed: null, distance: null, hr: r.hr[i]?.[1] ?? null });
  traceFor("skew", T0);
  expect(liveVo2(t, BASE, [], 40)).toEqual(want);
});

it("ignores old samples, counts each second once, starts again for a new ride, and says when it joined late", () => {
  const t = traceFor("d", T0);
  record(t, { at: T0 - 60_000, power: 300, cadence: 90, speed: null, distance: null, hr: 150 });
  record(t, { at: T0 + 60_100, power: 100, cadence: 90, speed: null, distance: null, hr: 100 });
  record(t, { at: T0 + 60_900, power: 110, cadence: 90, speed: null, distance: null, hr: 101 });
  expect([...t.power]).toEqual([[T0 + 60_000, 110]]);
  expect(liveVo2(t, BASE, [], 40).partial).toBe(true);
  expect(traceFor("d", T0).power.size).toBe(1);
  expect(traceFor("next", T0).power.size).toBe(0);
});

it("isn't fooled into saying it joined late by early seconds without readings", () => {
  const t = traceFor("blank", T0);
  record(t, { at: T0 + 1000, power: null, cadence: null, speed: null, distance: null, hr: null });
  record(t, { at: T0 + 40_000, power: 100, cadence: 80, speed: null, distance: null, hr: 100 });
  expect(liveVo2(t, BASE, [], 40).partial).toBe(false);
});
