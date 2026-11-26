// Cleaning a track keeps it in step with the session: the model's output is moved back by its delay, and the
// length stays what went in. (The model itself runs in the browser; measured there: 30 ms late, 轻 pushes noise
// down 12 dB, 标准 takes it out, speech within 1 dB.)

import { expect, test } from "vitest";
import { ATTENUATION, aligned, NOISE_DELAY, noiseKey } from "../src/client/noise.ts";

test("a cleaned track is moved back by the model's delay and keeps its length", () => {
  const out = new Float32Array(NOISE_DELAY + 10).map((_, i) => (i >= NOISE_DELAY ? i - NOISE_DELAY + 1 : 0));
  const moved = aligned(out);
  expect(moved.length).toBe(out.length);
  expect([...moved.subarray(0, 3)]).toEqual([1, 2, 3]);
  expect([...moved.subarray(10)].every((v) => v === 0)).toBe(true);
  expect(NOISE_DELAY).toBe(1440);
});

test("each level has its own cleaned copy and its own limit", () => {
  expect(noiseKey("bafy", "light")).not.toBe(noiseKey("bafy", "standard"));
  expect(ATTENUATION).toEqual({ light: 12, standard: 100 });
});
