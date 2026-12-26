import { describe, expect, it } from "vitest";
import { asymmetry } from "../src/client/devices/dynamo/dynamo-model.ts";
import { type DynamoSecond, repsOf } from "../src/client/lib/health/lab/dynamo.ts";

const sec = (k: number, v: number[], peak = Math.max(...v), bad = false): DynamoSecond => ({ at: 1_000_000 + k * 1000, v, peak, bad });

describe("DynaMo reps and peaks", () => {
  it("counts no rep while the zeroed device rests, even with negative drift", () => {
    const rest = [sec(0, [-3, -2, -2, -2, -2], 9), sec(1, [-2, -1, -1, -2, -2], -0.6), sec(2, [1, 1, 2, 1, 1], 2.2)];
    expect(repsOf("force", rest)).toEqual({ reps: [], best: null, bad: 0 });
  });

  it("splits force pushes on 20 N up and 10 N down, taking each push's raw peak across seconds", () => {
    const t = repsOf("force", [
      sec(0, [1, 1, 1, 1, 1], 2),
      sec(1, [1, 15, 150, 250, 280], 284),
      sec(2, [290, 300, 295, 60, 2], 303.4),
      sec(3, [3, 4, 50, 160, 220], 231),
      sec(4, [250, 245, 240, 200, 12], 258.1),
      sec(5, [8, 4, 4, 4, 5], 5.5),
    ]);
    expect(t.reps.map((r) => r.peak)).toEqual([303.4, 258.1]);
    expect(t.reps.map((r) => [r.from - 1_000_000, r.to === null ? null : r.to - 1_000_000])).toEqual([
      [1400, 2800],
      [3400, 5000],
    ]);
    expect(t.best).toBe(303.4);
  });

  it("counts a range of motion from 10 degrees out to 5 degrees back, keeping the held top angle", () => {
    const t = repsOf("rom", [
      sec(0, [1, 0, 0, 0, 1], 0.8),
      sec(1, [2, 4, 7, 12, 22], 27),
      sec(2, [40, 70, 95, 120, 150], 158),
      sec(3, [170, 181, 182, 182, 181], 182.4),
      sec(4, [180, 120, 60, 20, 4], 181.2),
      sec(5, [3, 3, 3, 3, 3], 3.2),
    ]);
    expect(t.reps).toHaveLength(1);
    expect(t.best).toBe(182.4);
  });

  it("keeps a rep that has not come back yet and counts seconds with lost data", () => {
    const t = repsOf("rom", [sec(0, [1, 1, 1, 1, 1]), sec(1, [10, 30, 60, 90, 110], 112, true), sec(2, [111, 111, 111], 111.5)]);
    expect(t.reps).toEqual([{ from: 1_001_000, to: null, peak: 112 }]);
    expect(t.bad).toBe(1);
  });

  it("orders seconds by time before counting", () => {
    const a = sec(0, [0, 30, 40, 5, 0]);
    const b = sec(1, [0, 25, 45, 5, 0]);
    expect(repsOf("force", [b, a]).reps.map((r) => r.peak)).toEqual([40, 45]);
  });
});

describe("DynaMo left/right asymmetry", () => {
  it("is (larger - smaller) / larger, as the VALD app shows 18% for 133 and 109 degrees", () => {
    expect(asymmetry(133, 109)).toBe(18);
    expect(asymmetry(109, 133)).toBe(18);
    expect(asymmetry(200, 200)).toBe(0);
  });

  it("needs both sides measured", () => {
    expect(asymmetry(120, null)).toBeNull();
    expect(asymmetry(null, 120)).toBeNull();
    expect(asymmetry(0, 0)).toBeNull();
  });
});
