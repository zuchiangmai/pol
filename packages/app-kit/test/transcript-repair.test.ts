import { describe, expect, test } from "vitest";
import { fillTranscriptGaps, transcriptGaps } from "../src/index.ts";

const cue = (t: number, d: number, text = "Original") => ({ t, d, text, sp: "1" });

describe("repairing a recording transcript", () => {
  test("a transcript ending at the break leaves the second half unchecked", () => {
    const early = [cue(0, 3_739_800)];
    const gaps = transcriptGaps(early, 8_388_600);
    expect(gaps).toEqual([{ startMs: 3_739_800, endMs: 8_388_600 }]);
    const late = cue(4_648_000, 6400, "The next slide");
    expect(fillTranscriptGaps(early, [cue(2_900_000, 3400), late], gaps)).toEqual([...early, late]);
  });

  test("gaps include the opening and internal missing speech, not pauses or overlapping captions", () => {
    const segs = [cue(210_000, 60_000), cue(80_000, 5000), cue(70_000, 80_000), cue(177_000, 1000, "  ")];
    expect(transcriptGaps(segs, 311_000)).toEqual([
      { startMs: 0, endMs: 70_000 },
      { startMs: 150_000, endMs: 210_000 },
    ]);
    expect(transcriptGaps([], 23_000)).toEqual([{ startMs: 0, endMs: 23_000 }]);
    expect(transcriptGaps([], 0)).toEqual([]);
  });

  test("preserves existing timings, rejects untimed whole-part and blank results, and adds a new line only once", () => {
    const old = [cue(0, 5000), cue(90_000, 0)];
    const gaps = transcriptGaps(old, 180_000);
    const first = cue(60_000, 4000, "Opening");
    const second = cue(124_000, 1500, "Closing");
    const raw = [second, cue(0, 180_000), first, first, cue(90_000, 6000, "Repeat"), cue(120_000, 300, " "), cue(180_000, 0)];
    const restored = fillTranscriptGaps(old, raw, gaps);
    expect(restored).toEqual([old[0], first, old[1], second]);
    expect(fillTranscriptGaps(restored, raw, gaps)).toEqual(restored);
    expect(fillTranscriptGaps(old, [], gaps)).toEqual(old);
  });
});
