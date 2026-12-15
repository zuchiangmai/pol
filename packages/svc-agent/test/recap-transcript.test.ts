import { type RecapSource, readRecapEdition } from "@pol/app-kit";
import { expect, test } from "vitest";
import { bindRecapEdition } from "../src/recap-delivery.ts";
import { slideSample, sourceTranscript } from "../src/recap-transcript.ts";

const ref = "did:zu:editor~slides";
const slide = (page: number) => ({ cid: `slide-${page}`, slide: page, size: 200, mime: "image/png", ref });
const photo = { cid: "photo", size: 22, mime: "image/jpeg", ref: "did:zu:editor~photo" };
const source: RecapSource = {
  id: "b1".repeat(16),
  event: "did:zu:city~event",
  from: [ref, photo.ref],
  pictures: [photo, slide(2), slide(1)],
};
const opening = { t: 1000, d: 800, sp: "1", text: "Opening." };
const cues = [
  opening,
  { t: 1700, d: 2000, sp: "1", text: "A  precise phrase." },
  { t: 66000, d: 600, sp: "2", text: "Why?" },
  { t: 100_000, d: 200, sp: "1", text: "Closing words." },
];
const deliver = (input = source, speech = cues) => sourceTranscript(input, speech);

test("only the host can supply actual source lines, slide pages and times", () => {
  const result = deliver(
    {
      ...source,
      flips: [
        { t: 1200, page: 1 },
        { t: 65_900, page: 2 },
      ],
      flipEnd: 83_000,
    },
    cues,
  );
  expect(result).toMatchObject({ edition: "manuscript", verbatim: true, slideCount: 2 });
  expect(result.blocks).toMatchObject([
    { kind: "paragraph", text: "[0:01] 1 · Opening.", timeLabel: "0:01" },
    { kind: "image", cid: "slide-1", slide: 1, timeLabel: "0:01" },
    { kind: "paragraph", text: "[0:01] 1 · A  precise phrase.", slide: 1 },
    { kind: "image", cid: "slide-2", slide: 2, timeLabel: "1:05" },
    { kind: "paragraph", text: "[1:06] 2 · Why?", slide: 2 },
    { kind: "paragraph", text: "[1:40] 1 · Closing words." },
  ]);
  expect(result.blocks[0]).not.toHaveProperty("slide");
  expect(result.blocks.at(-1)).not.toHaveProperty("slide");
  expect(() => bindRecapEdition(source, { edition: "manuscript" }, [], cues)).toThrow(/manuscript/i);
});

test("without recorded page changes, the deck stays in page order without synthetic timings", () => {
  const result = deliver();
  expect(result.blocks.slice(0, 2)).toMatchObject([{ kind: "image", slide: 1 }, { kind: "paragraph" }]);
  const images = result.blocks.filter((b) => b.kind === "image");
  expect(images).toMatchObject([{ cid: "slide-1" }, { cid: "slide-2" }]);
  for (const block of result.blocks) {
    if (block.kind === "image") expect(block).not.toHaveProperty("timeLabel");
    else expect(block).not.toHaveProperty("slide");
  }
  expect(() => deliver({ ...source, pictures: [photo] })).toThrow(/slide/i);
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
});

test("long talks preserve every cue once across Post blocks and keep a linkable deck count", () => {
  const speech = Array.from({ length: 1800 }, (_, i) => ({
    t: i * 2000,
    d: 1500,
    sp: "A",
    text: `Source line ${i} with  spaces and words.`,
  }));
  const deck = {
    ...source,
    slideCount: 360,
    pictures: slideSample(
      Array.from({ length: 360 }, (_, i) => slide(i + 1)),
      200,
    ),
    flips: Array.from({ length: 360 }, (_, i) => ({ t: i * 10_000, page: i + 1 })),
  };
  const result = deliver(deck, speech);
  const raw = JSON.stringify(result);
  expect(raw.length).toBeLessThanOrEqual(200_000);
  const read = readRecapEdition(raw, deck);
  expect(read?.slideCount).toBe(360);
  const images = read?.blocks.filter((b) => b.kind === "image");
  expect(images?.[0]?.slide).toBe(1);
  expect(images?.at(-1)?.slide).toBe(360);
  expect(read?.blocks.length).toBeLessThanOrEqual(120);
  const text = read?.blocks.map((b) => b.text).join("\n");
  expect(text?.match(/Source line \d+ with {2}spaces and words\./gu)).toEqual(speech.map((s) => s.text));
});

test("a single long utterance is split without damaging unicode and an over-limit transcript never claims completion", () => {
  const words = "🍊".repeat(4600);
  const result = deliver(source, [{ ...opening, text: words }]);
  const parts = result.blocks.flatMap((b) => (b.kind === "paragraph" ? [b.text] : []));
  expect(parts.join("")).toBe(`[0:01] 1 · ${words}`);
  for (const part of parts) expect(part).not.toMatch(/[\uD800-\uDFFF]/u);
  expect(() => deliver(source, [{ ...opening, text: "A".repeat(200_001) }])).toThrow(/too long|too large/i);
});

test("placing an image over an unchanged transcript cannot pass as an edited article", () => {
  const unedited = { edition: "story", blocks: [{ kind: "image", asset: 1 }, ...cues.map(({ text }) => ({ kind: "paragraph", text }))] };
  expect(() => bindRecapEdition(source, unedited, [], cues)).toThrow(/edited article/i);
});

test("a trailing space just past a block boundary does not make Post reject the whole transcript", () => {
  for (const n of [4993, 9993]) {
    const words = `${"x".repeat(n)} `;
    const result = deliver(source, [{ ...opening, t: 0, sp: "", text: words }]);
    const draft = readRecapEdition(JSON.stringify(result), source);
    expect(draft?.blocks.map((b) => b.text).join("")).toBe(`[0:00] ${words}`);
  }
});

test("the verified caption track keeps precise timing when two sentences share a second", () => {
  const input = { ...source, audio: "a", recordingParts: [{ cid: "a", offset: 0 }], durationMs: 110_000 };
  const result = deliver(input);
  const stored = readRecapEdition(JSON.stringify(result), input);
  expect(stored?.cueTimes).toEqual(cues.flatMap((line) => [line.t, line.d]));
  expect(stored?.blocks.filter((b) => b.kind === "paragraph")[0]?.text).toContain("[0:01] 1 · Opening.");
  expect(deliver()).not.toHaveProperty("cueTimes");
});
