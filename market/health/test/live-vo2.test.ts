import { expect, it } from "vitest";
import { drawnSpan, sceneOf } from "../src/client/devices/bike/live-scene.ts";
import { type LiveVo2, liveVo2, record, traceFor } from "../src/client/devices/bike/live-vo2.ts";
import { blockOf, effortsOf, type Point, peakOf, vo2Of } from "../src/client/lib/health/score/fitness/vo2max.ts";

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
  expect(live).toMatchObject({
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

function follow(id: string, seconds: number, at: (s: number) => [watts: number, beat: number | null]) {
  const t = traceFor(id, T0);
  const seen: { sec: number; scene: string; live: LiveVo2 }[] = [];
  let heard = 0;
  for (let s = 0; s < seconds; s++) {
    const [power, hr] = at(s);
    if (hr !== null) heard = s;
    record(t, { at: T0 + s * 1000, power, cadence: 80, speed: null, distance: null, hr });
    if ((s + 1) % 5) continue;
    const live = liveVo2(t, BASE, [], 40);
    seen.push({ sec: s + 1, scene: sceneOf(live, 60_000 - (s + 1) * 1000, s - heard >= 15), live });
  }
  return seen;
}
const order = (seen: { scene: string }[]) => seen.map((x) => x.scene).filter((x, i, all) => x !== all[i - 1]);

it("draws the three minutes that gave the result, and keeps them when a later sprint changes the result", () => {
  const seen = follow("block", 420, (s) => (s < 60 ? [60, 95] : s < 300 ? [130, 130] : [330, 190]));
  const done = seen.filter((x) => x.live.result.ok);
  expect(done[0]?.sec).toBe(240);
  for (const { live, scene } of done) {
    expect(live.block).toEqual({ from: T0 + 60_000, to: T0 + 240_000 });
    if (scene === "done") expect(drawnSpan(live, "done")).toEqual(live.block);
  }
  const { live } = done[0] as (typeof done)[number];
  expect(blockOf(live.power, live.hr, T0, T0 + 240_000, live.result)).toEqual(live.block);
  expect(blockOf(live.power, live.hr, T0, T0 + 200_000, live.result)).toBeNull();
  expect(blockOf(live.power, live.hr, T0, T0 + 240_000, { ok: false, why: "steady" })).toBeNull();
});

it("walks a rider from warm-up to a result", () => {
  expect(order(follow("ideal", 300, (s) => (s < 60 ? [60, 95] : [130, 130])))).toEqual(["warm", "rise", "hold", "done"]);
});

it("says the time moved back after a sprint, for twenty seconds", () => {
  const seen = follow("slip", 260, (s) => [s >= 150 && s < 165 ? 300 : 130, 130]);
  expect(order(seen)).toEqual(["warm", "hold", "back", "hold"]);
  const back = seen.filter((x) => x.scene === "back");
  expect(back.length).toBeGreaterThanOrEqual(4);
});

it("asks for more or less effort, and washes the ink while the heart rate is out of range", () => {
  expect(order(follow("low", 120, () => [30, 100]))).toEqual(["warm", "low"]);
  expect(order(follow("rise", 120, () => [70, 100]))).toEqual(["warm", "rise"]);
  expect(order(follow("ease", 120, () => [200, 172]))).toEqual(["warm", "ease"]);
});

it("notices a strap that stops, before and after the warm-up", () => {
  expect(order(follow("strap", 150, (s) => [130, s < 20 ? 110 : null]))).toEqual(["warm", "nohr"]);
  expect(order(follow("lost", 150, (s) => [130, s < 100 ? 130 : null]))).toEqual(["warm", "hold", "nohr"]);
});

it("waits for the heart rate to settle when the pace is already steady", () => {
  expect(order(follow("settle", 260, (s) => [130, Math.round(121 + s * 0.13)]))).toEqual(["warm", "hold", "settle"]);
});

it("draws nothing before thirty steady seconds, or when there can be no result", () => {
  const seen = follow("short", 90, () => [130, 130]);
  expect(drawnSpan(seen.find((x) => x.sec === 70)?.live ?? null, "hold")).toBeNull();
  const { live } = seen.at(-1) as (typeof seen)[number];
  expect(drawnSpan(live, "hold")).toEqual({ from: T0 + 60_000, to: T0 + 90_000 });
  expect(drawnSpan(live, "low")).toBeNull();
  expect(sceneOf({ ...live, result: { ok: false, why: "weight" } }, 0, true)).toBe("blocked");
  expect(sceneOf(null, 30_000, false)).toBe("warm");
  expect(sceneOf(null, 0, false)).toBe("wait");
});
