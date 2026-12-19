import type { RecapSource } from "@pol/app-kit";
import { expect, test } from "vitest";
import { bindRecapEdition } from "../src/recap-delivery.ts";
import { buildTranscriptPromptLines, formatClock, slideSample } from "../src/recap-transcript.ts";

const ref = "did:zu:editor~slides";
const slide = (page: number) => ({ cid: `slide-${page}`, slide: page, size: 200, mime: "image/png", ref });
const photo = { cid: "photo", size: 22, mime: "image/jpeg", ref: "did:zu:editor~photo" };
const source: RecapSource = {
  id: "b1".repeat(16),
  event: "did:zu:city~event",
  from: [ref, photo.ref],
  pictures: [photo, slide(2), slide(1)],
};
const cues = [
  { t: 1000, d: 800, sp: "1", text: "Opening." },
  { t: 1700, d: 2000, sp: "1", text: "A  precise phrase." },
  { t: 66000, d: 600, sp: "2", text: "Why?" },
  { t: 100_000, d: 200, sp: "1", text: "Closing words." },
];

test("formats clock times, aligns prompt lines to slide flips and speakers, and samples slides across full range", () => {
  expect(formatClock(-500)).toBe("0:00");
  expect(formatClock(65_900)).toBe("1:05");
  const lines = buildTranscriptPromptLines(
    [...cues, { t: 105_000, d: 100, sp: "", text: "   " }],
    [
      { t: 1200, page: 1 },
      { t: 65_900, page: 2 },
    ],
    new Map([["1", "Alice"]]),
  );
  expect(lines).toEqual([
    "[0:01](#1)[Alice] Opening.",
    "[0:01](#1)[Alice] A precise phrase.",
    "[1:06](#2)[2] Why?",
    "[1:40](#2)[Alice] Closing words.",
  ]);
  const sampled = slideSample(
    Array.from({ length: 360 }, (_, i) => i + 1),
    5,
  );
  expect(sampled).toEqual([1, 91, 181, 270, 360]);
});

test("bindRecapEdition rejects manuscript editions, missing speech, and unedited transcripts", () => {
  expect(() => bindRecapEdition(source, { edition: "manuscript" }, [], cues)).toThrow(/manuscript/i);
  expect(() =>
    bindRecapEdition(
      source,
      {
        lang: "en",
        blocks: [
          { kind: "paragraph", text: "Edited." },
          { kind: "image", asset: 1 },
        ],
      },
      [],
      [],
    ),
  ).toThrow(/transcript|speech/i);
  const unedited = { edition: "story", blocks: [{ kind: "image", asset: 1 }, ...cues.map(({ text }) => ({ kind: "paragraph", text }))] };
  expect(() => bindRecapEdition(source, unedited, [], cues)).toThrow(/edited article/i);
});
