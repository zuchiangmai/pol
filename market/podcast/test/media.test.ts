// Episodes encoded with Mediabunny: an MP3 opens with one ID3 tag (title, chapters) and then its frames; an M4A
// carries its title. Mediabunny's MP3 and AAC encoders run here as they do on a page without them in WebCodecs.

import { expect, test } from "vitest";
import { encodeEpisode } from "../src/client/media.ts";

const RATE = 32_000;
const tone = (seconds: number): Float32Array =>
  new Float32Array(RATE * seconds).map((_, i) => Math.sin((2 * Math.PI * 220 * i) / RATE) * 0.3);
const latin1 = (b: Uint8Array): string => new TextDecoder("latin1").decode(b);

test("an MP3 opens with one ID3 tag holding the title and chapters, then MPEG frames", async () => {
  const file = await encodeEpisode(tone(3), RATE, "mp3", false, {
    title: "第 12 期",
    chapters: [
      { atMs: 0, title: "开场" },
      { atMs: 1500, title: "第二段" },
    ],
    totalMs: 3000,
  });
  expect([file.mime, file.ext]).toEqual(["audio/mpeg", "mp3"]);
  const b = file.bytes;
  expect(latin1(b.subarray(0, 3))).toBe("ID3");
  const size = ((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0);
  const tag = latin1(b.subarray(0, 10 + size));
  expect(tag).toContain("TIT2");
  expect(tag.split("CHAP")).toHaveLength(3);
  // Right after the tag: an MPEG audio frame's sync bits, not a second tag.
  expect(b[10 + size]).toBe(0xff);
  expect((b[11 + size] ?? 0) & 0xe0).toBe(0xe0);
  expect(latin1(b).indexOf("ID3", 3)).toBe(-1);
}, 60_000);

test("an M4A is an MP4 file with its title, and a stereo export is larger than mono", async () => {
  const mono = await encodeEpisode(tone(3), RATE, "m4a", false, { title: "山谷来信", chapters: [], totalMs: 3000 });
  expect([mono.mime, mono.ext]).toEqual(["audio/mp4", "m4a"]);
  expect(latin1(mono.bytes.subarray(4, 8))).toBe("ftyp");
  expect(latin1(mono.bytes)).toContain("©nam");
  const stereo = await encodeEpisode(tone(3), RATE, "m4a", true, { chapters: [], totalMs: 3000 });
  expect(stereo.bytes.length).toBeGreaterThan(mono.bytes.length);
}, 60_000);
