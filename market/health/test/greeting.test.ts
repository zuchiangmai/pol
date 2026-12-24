import { describe, expect, it } from "vitest";
import { guidedMoves, restingMoves } from "../src/client/flower/frames.ts";
import { brushOf, paint } from "../src/client/ink/circle.ts";
import { nightMark } from "../src/client/ink/night.ts";
import type { Finding, RoomNight } from "../src/client/lib/health/score/room/report.ts";
import { breathAt, glowAt, LENGTHS, TOTAL_S } from "../src/client/room/breaths.ts";
import { markLeft, takeLeft } from "../src/client/room/door.tsx";
import { greetingOf, morningOf, paceOf } from "../src/client/room/greeting-when.ts";

const MIN = 60_000;
const H = 60 * MIN;
const NOW = Date.UTC(2026, 11, 7, 1);

describe("which greeting shows", () => {
  const at = (hour: number, stayed: number) => greetingOf({ from: NOW - stayed, now: NOW, minute: hour * 60 });
  it("welcomes for the first half hour, whatever the time", () => {
    expect(at(23, 29 * MIN)).toBe("arrive");
    expect(at(8, 0)).toBe("arrive");
    expect(at(23, 30 * MIN)).toBe("evening");
  });
  it("says good morning only to someone who was here before five", () => {
    expect(at(8, 4 * H)).toBe("morning");
    expect(at(8, 2 * H)).toBeNull();
    expect(at(5, 1 * H)).toBe("morning");
    expect(at(12, 20 * H)).toBeNull();
  });
  it("offers a quiet moment from nine in the evening to five", () => {
    expect([at(20, H), at(21, H), at(0, H), at(4.9, H), at(5, 5 * H)]).toEqual([null, "evening", "late", "late", "morning"]);
  });
});

describe("what the morning says first", () => {
  const night = (o: Partial<Pick<RoomNight, "early" | "findings" | "vitals">> = {}) =>
    ({
      window: { start: NOW - 9 * H, end: NOW - H, tz: 0 },
      early: false,
      findings: [],
      vitals: [],
      ...o,
    }) as Partial<RoomNight> as RoomNight;
  const vitals: Finding = { id: "vitals", items: [], run: 1, early: false };
  const air: Finding = { id: "air:x:room_co2", code: "x:room_co2", way: "over", avg: 1250, from: 0, to: H, awake: null };
  it("puts body data above a result still coming in, and that above the air", () => {
    expect(morningOf(night({ early: true, findings: [air, vitals] }), false, NOW)).toBe("note");
    expect(morningOf(night({ early: true, findings: [air] }), false, NOW)).toBe("early");
    expect(morningOf(night({ findings: [air] }), false, NOW)).toBe("air");
    expect(morningOf(night({ findings: [{ id: "short", asleep: 4 * H }] }), false, NOW)).toBe("calm");
  });
  it("asks for the side first, and doesn't pass off an older night as last night", () => {
    expect(morningOf(undefined, true, NOW)).toBe("side");
    expect(morningOf(undefined, false, NOW)).toBe("wait");
    expect(morningOf(night(), false, NOW + 11 * H)).toBe("calm");
    expect(morningOf(night(), false, NOW + 11 * H + 1)).toBe("wait");
  });
  it("shows a breathing pace only when it is a believable one", () => {
    const breath = (value: number) => paceOf(night({ vitals: [{ key: "breath", value } as RoomNight["vitals"][number]] }));
    expect([breath(14.5), breath(5), breath(31), paceOf(night())]).toEqual([14.5, null, null, null]);
  });
});

describe("slow breathing", () => {
  it("slows from five seconds to ten and ends after 175", () => {
    expect([LENGTHS.length, TOTAL_S]).toEqual([19, 175]);
    expect([0, 1.9, 2, 5, 34.9, 35, 174.9, 175].map((s) => Object.values(breathAt(s)).join(" "))).toEqual([
      "in 0",
      "in 0",
      "out 0",
      "in 1",
      "out 4",
      "in 5",
      "out 18",
      "done 19",
    ]);
  });
  it("opens and closes the flower in step with the words, dimming, and only changes its light when motion is off", () => {
    const moves = guidedMoves(LENGTHS, false, glowAt);
    const offsets = moves.petal.map((f) => Number(f.offset));
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect([offsets[0], offsets.at(-1), moves.ms]).toEqual([0, 1, TOTAL_S * 1000]);
    expect(breathAt((offsets[1] ?? 0) * TOTAL_S + 0.01).phase).toBe("out");
    expect(moves.petal[1]?.transform).toContain("scale(1)");
    expect(Number(moves.glow.at(-2)?.opacity)).toBeLessThan(Number(moves.glow[1]?.opacity) * 0.6);
    const trail = moves.trail.map((f) => Number(f.offset));
    expect(trail).toEqual([...trail].sort((a, b) => a - b));
    const still = guidedMoves(LENGTHS, true, glowAt);
    expect([still.petal, still.turn, still.trail]).toEqual([[], [], []]);
    expect(Number(still.glow[0]?.opacity)).toBeLessThan(Number(still.glow[1]?.opacity));
  });
  it("plays last night's pace from open to open", () => {
    const moves = restingMoves(15, 5);
    expect(moves.ms).toBeCloseTo(20_000);
    expect(moves.petal).toHaveLength(11);
    expect(moves.petal[0]?.transform).toBe(moves.petal.at(-1)?.transform);
    expect(moves.petal[1]?.offset).toBeCloseTo(2.4 / 20);
  });
});

function drawn(id: string, mark: Parameters<typeof paint>[2]) {
  const lines: string[] = [];
  const ctx = {
    beginPath() {},
    moveTo: (x: number, y: number) => lines.push(`${x.toFixed(2)},${y.toFixed(2)}`),
    lineTo() {},
    stroke() {},
  } as Partial<CanvasRenderingContext2D> as CanvasRenderingContext2D;
  paint(ctx, brushOf(id, 72), mark, "#000");
  return lines;
}

describe("the brush", () => {
  const window = { start: 0, end: 8 * H };
  it("draws the same night the same way, and another night differently", () => {
    const mark = nightMark([], window, "a");
    expect(drawn("2026-12-06", mark)).toEqual(drawn("2026-12-06", mark));
    expect(drawn("2026-12-06", mark)).not.toEqual(drawn("2026-12-07", mark));
  });
  it("is thicker where sleep was deeper, and even without stages", () => {
    const mark = nightMark(
      [
        { start: 0, end: 4 * H, stage: "awake" },
        { start: 4 * H, end: 8 * H, stage: "deep" },
      ],
      window,
      "a",
    );
    expect([mark.width(0.2), mark.width(0.8)]).toEqual([0.55, 0.55 + 0.9]);
    const even = nightMark([], window, "a");
    expect(even.width(0.1)).toBe(even.width(0.9));
  });
});

it("hands over a stay just left once, to that stay only", () => {
  markLeft("a");
  expect([takeLeft("b"), takeLeft("a")]).toEqual([false, false]);
  markLeft("a");
  expect([takeLeft("a"), takeLeft("a")]).toEqual([true, false]);
});
