import type { TranscriptSeg } from "@pol/app-kit";
import { recapSpeechOnly, usableRecapSpeech } from "@pol/svc-kit/archive-materials";
import { expect, test } from "vitest";

const cue = (t: number, d: number, text: string, sp = "presenter"): TranscriptSeg => ({ t, d, text, sp });
const opening = cue(0, 30_000, "Opening");
const ending = cue(60_000, 30_000, "Ending");

test("usableRecapSpeech preserves healthy cues with natural pauses or trailing silence without gap-repair rejection", () => {
  expect(usableRecapSpeech([opening, ending], 300_000)).toEqual([opening, ending]);
});

test.each(
  [
    [cue(30_000, 0, "Broken timing")],
    [cue(30_000, 10_000, "[inaudible]")],
    [cue(30_000, 10_000, "[Silence]")],
    [cue(30_000, 10_000, "…")],
    [cue(30_000, 30_000, " ")],
    [cue(30_000, -500, "Reversed timing")],
    [cue(30_000, 80_000, "Outside recording")],
    [cue(30_000, 30_000, "Thanks for watching! ".repeat(5))],
    [30_000, 40_000, 50_000].map((t) => cue(t, 10_000, "Thanks for watching.")),
  ].map((damaged) => ({ damaged })),
)("usableRecapSpeech drops corrupt or hallucinated cues while retaining valid surrounding speech ($damaged)", ({ damaged }) => {
  expect(usableRecapSpeech([opening, ...damaged, ending], 90_000)).toEqual([opening, ending]);
});

test("usableRecapSpeech clamps small trailing encoder padding and recapSpeechOnly strips bracketed annotations", () => {
  const padded = usableRecapSpeech([opening, cue(297_100, 4_000, "Final words")], 300_000);
  expect(padded).toEqual([opening, cue(297_100, 2_900, "Final words")]);
  expect(recapSpeechOnly([opening, cue(30_000, 5_000, "[Pause]"), cue(35_000, 5_000, "【背景噪声】"), ending])).toEqual([opening, ending]);
});
