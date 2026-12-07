import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { extForMime, mimeForExt } from "../src/archive.ts";

const AUDIO = ["audio/mpeg", "audio/webm", "audio/ogg", "audio/wav", "audio/flac", "audio/mp4"] as const;
const AUDIO_EXTS = ["mp3", "webm", "ogg", "opus", "wav", "flac", "m4a"] as const;

const spelled = (text: string, upper: readonly boolean[]): string =>
  [...text].map((char, i) => (upper[i % upper.length] ? char.toUpperCase() : char)).join("");

const caseArb = fc.array(fc.boolean(), { minLength: 1, maxLength: 12 });

describe("the type of a tape part through its file name in the mirror folder", () => {
  test("every audio type a tape part may have comes back from its file extension as the same type, however the type is spelled or qualified (fix ecc2c88b6)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...AUDIO),
        caseArb,
        fc.constantFrom("", ";codecs=opus", " ; codecs=flac", "; rate=48000"),
        (mime, upper, more) => {
          const ext = extForMime(`${spelled(mime, upper)}${more}`);
          expect(ext).not.toBe("bin");
          expect(mimeForExt(ext)).toBe(mime);
        },
      ),
      { numRuns: 100 },
    );
  });

  test("every audio extension a tape part may be saved under names an audio type that keeps itself through another round, with or without its dot and in any case (fix ecc2c88b6)", () => {
    fc.assert(
      fc.property(fc.constantFrom(...AUDIO_EXTS), caseArb, fc.boolean(), (ext, upper, dotted) => {
        const mime = mimeForExt(`${dotted ? "." : ""}${spelled(ext, upper)}`);
        expect(mime.startsWith("audio/")).toBe(true);
        expect(mimeForExt(extForMime(mime))).toBe(mime);
      }),
      { numRuns: 100 },
    );
  });
});
