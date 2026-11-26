// Sound on the page: WAV reading with recorder markers, track alignment,
// BS.1770 loudness and true peak, mastering, WAV and ID3 chapter writing, and
// rendering a draft's clips into the finished episode.

import { expect, test } from "vitest";
import { alignOffsetMs, encodeWav, id3Tag, integratedLufs, master, parseWavBytes, truePeakDb } from "../src/client/audio.ts";
import { RATE, renderEpisode } from "../src/client/render.ts";
import type { EpisodeDraft } from "../src/model.ts";

function tone(rate: number, ms: number, hz: number, amp: number, from = 0, to = ms): Float32Array {
  const out = new Float32Array(Math.round((rate * ms) / 1000));
  for (let i = 0; i < out.length; i++) {
    const t = (i / rate) * 1000;
    if (t >= from && t < to) out[i] = Math.sin((2 * Math.PI * hz * i) / rate) * amp;
  }
  return out;
}

/** Adds a `cue ` chunk and a `LIST/adtl/labl` label to a WAV file, as a recorder does. */
function withCue(wav: Uint8Array, sample: number, label: string): Uint8Array {
  const cue = new Uint8Array(8 + 4 + 24);
  const cv = new DataView(cue.buffer);
  cue.set(new TextEncoder().encode("cue "), 0);
  cv.setUint32(4, 28, true);
  cv.setUint32(8, 1, true);
  cv.setUint32(12, 1, true);
  cv.setUint32(32, sample, true);
  const text = new TextEncoder().encode(`${label}\0`);
  const lablSize = 4 + text.length;
  const list = new Uint8Array(8 + 4 + 8 + lablSize + (lablSize % 2));
  const lv = new DataView(list.buffer);
  list.set(new TextEncoder().encode("LIST"), 0);
  lv.setUint32(4, list.length - 8, true);
  list.set(new TextEncoder().encode("adtl"), 8);
  list.set(new TextEncoder().encode("labl"), 12);
  lv.setUint32(16, lablSize, true);
  lv.setUint32(20, 1, true);
  list.set(text, 24);
  const out = new Uint8Array(wav.length + cue.length + list.length);
  out.set(wav, 0);
  out.set(cue, wav.length);
  out.set(list, wav.length + cue.length);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

test("reads a WAV file with the recorder's marker", () => {
  const wav = withCue(encodeWav(tone(48_000, 2000, 440, 0.5), 48_000, false), 48_000, "嘉宾入场");
  const d = parseWavBytes(wav);
  expect(d?.durationMs).toBe(2000);
  expect(d?.sampleRate).toBe(48_000);
  expect(d?.cues).toEqual([{ atMs: 1000, label: "嘉宾入场" }]);
});

test("finds how far one track starts after another", () => {
  const rate = 16_000;
  const a = tone(rate, 8000, 300, 0.4, 1000, 1600);
  const b = tone(rate, 8000, 300, 0.4, 1350, 1950);
  const sound = (s: Float32Array) => ({ sampleRate: rate, samples: s, durationMs: 8000, peaks: [], cues: [] });
  expect(Math.abs(alignOffsetMs(sound(a), sound(b)) + 350)).toBeLessThanOrEqual(10);
});

test("measures loudness as BS.1770 does, and masters to the target under the ceiling", () => {
  // A full-scale 997 Hz sine on one channel reads -3.01 LUFS.
  expect(integratedLufs(tone(48_000, 5000, 997, 1), 48_000)).toBeCloseTo(-3.01, 1);
  expect(integratedLufs(new Float32Array(48_000), 48_000)).toBe(-70);
  const quiet = tone(RATE, 6000, 220, 0.05);
  master(quiet, RATE, -16);
  expect(Math.abs(integratedLufs(quiet, RATE) + 16)).toBeLessThan(0.5);
  const loud = tone(RATE, 6000, 220, 0.9);
  for (let i = 1000; i < 1100; i++) loud[i] = 1;
  master(loud, RATE, -14);
  expect(truePeakDb(loud)).toBeLessThanOrEqual(-0.9);
});

test("writes the chapters as an ID3 CTOC and one CHAP each", () => {
  const tag = id3Tag({
    chapters: [
      { atMs: 60_000, title: "第二段" },
      { atMs: 0, title: "开场" },
    ],
    totalMs: 120_000,
  });
  const text = new TextDecoder("latin1").decode(tag);
  expect(text.startsWith("ID3")).toBe(true);
  expect(text.indexOf("CTOC")).toBeGreaterThan(0);
  expect(text.split("CHAP")).toHaveLength(3);
  // The first CHAP frame: 10 bytes of frame header, then "chp0\0", then start and end in ms.
  const first = text.indexOf("CHAP");
  const view = new DataView(tag.buffer, first + 10 + 5, 8);
  expect([view.getUint32(0, false), view.getUint32(4, false)]).toEqual([0, 60_000]);
});

test("writes the title and the front cover before the chapters, and nothing when there is nothing to say", () => {
  const cover = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const tag = id3Tag({ title: "第 12 期", cover: { bytes: cover, mime: "image/jpeg" }, chapters: [], totalMs: 1000 });
  const text = new TextDecoder("latin1").decode(tag);
  expect(text.indexOf("TIT2")).toBe(10);
  const apic = text.indexOf("APIC");
  // APIC: header, encoding 0, the MIME type and its end, picture type 3 (front cover), an empty description, the bytes.
  expect(text.slice(apic + 11, apic + 21)).toBe("image/jpeg");
  expect(tag[apic + 22]).toBe(3);
  expect([...tag.subarray(apic + 24)]).toEqual([...cover]);
  expect(id3Tag({ chapters: [], totalMs: 1000 })).toHaveLength(0);
});

function draftOf(over: Partial<EpisodeDraft>): EpisodeDraft {
  return {
    v: 2,
    id: "d",
    title: "",
    about: "",
    episodeNumber: 0,
    assets: [],
    sessions: [],
    clips: [],
    music: [],
    mutes: [],
    chapters: [],
    export: { format: "wav", stereo: false, lufs: -16, chapters: true, tags: true },
    editedAt: 0,
    updatedAt: 0,
    ...over,
  };
}

test("renders the clips once each, at the target loudness, with chapters in episode time", async () => {
  const files = new Map<string, Uint8Array>([
    ["host", encodeWav(tone(RATE, 10_000, 200, 0.3), RATE, false)],
    ["guest", encodeWav(tone(RATE, 10_000, 330, 0.3), RATE, false)],
    ["jingle", encodeWav(tone(RATE, 2000, 880, 0.2), RATE, false)],
  ]);
  const asset = (id: string, kind: "voice" | "music") => ({
    id,
    name: id,
    kind,
    speaker: "",
    session: kind === "voice" ? "s1" : "",
    offsetMs: 0,
    source: "file" as const,
    cid: id,
    mime: "audio/wav",
    size: 1,
    durationMs: id === "jingle" ? 2000 : 10_000,
    peaks: [],
    muted: false,
  });
  const draft = draftOf({
    assets: [asset("host", "voice"), asset("guest", "voice"), asset("jingle", "music")],
    sessions: [{ id: "s1", at: 0, durationMs: 10_000 }],
    // Session 0–3 s, then 6–10 s: 3 s were cut.
    clips: [
      { id: "c1", session: "s1", fromMs: 0, toMs: 3000 },
      { id: "c2", session: "s1", fromMs: 6000, toMs: 10_000 },
    ],
    music: [{ id: "m", asset: "jingle", atMs: 0, fromMs: 0, toMs: 2000, fadeInMs: 0, fadeOutMs: 500 }],
    mutes: [{ id: "mu", asset: "guest", fromMs: 7000, toMs: 8000 }],
    chapters: [
      { id: "a", session: "s1", atMs: 7000, title: "后半" },
      { id: "b", session: "s1", atMs: 4000, title: "被删掉的" },
    ],
  });
  const steps: string[] = [];
  const r = await renderEpisode(
    draft,
    async (cid) => files.get(cid),
    (step) => steps.push(step),
  );
  expect(r.durationMs).toBe(7000);
  expect(Math.abs(r.lufs + 16)).toBeLessThan(0.6);
  expect(r.peakDb).toBeLessThanOrEqual(-0.9);
  expect(r.chapters).toEqual([{ atMs: 4000, title: "后半" }]);
  expect(steps).toContain("master");
  await expect(renderEpisode(draft, async () => undefined)).rejects.toThrow();
});
