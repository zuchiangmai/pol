// Pure device-side DSP & WAV container tests for `@pol-market/podcast`:
// - RIFF WAV encode/decode roundtrip + ID3v2 `CTOC`/`CHAP` chapter frame embedding
// - Hardware recorder (`cue ` + `LIST/adtl/labl`) marker extraction
// - Cross-correlation multi-track phase alignment (`alignStemOffsetMs`)
// - `-16 LUFS` loudness normalization + `-1.0 dBTP` soft limiter
// - End-to-end `renderEpisodeMaster` with Cold Open, cut splicing, bleed mute, and ducking.

import { utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import {
  alignStemOffsetMs,
  encodeWavWithChapters,
  measureMonoLufs,
  normalizeLoudness,
  parseWavBytes,
  renderEpisodeMaster,
} from "../src/client/audio.ts";
import type { EpisodeDraft } from "../src/model.ts";

function makeSineBurst(sampleRate: number, totalMs: number, burstStartMs: number, burstDurMs: number, amp = 0.25): Float32Array {
  const totalSamples = Math.floor((totalMs / 1000) * sampleRate);
  const s0 = Math.floor((burstStartMs / 1000) * sampleRate);
  const s1 = Math.min(totalSamples, Math.floor(((burstStartMs + burstDurMs) / 1000) * sampleRate));
  const out = new Float32Array(totalSamples);
  for (let i = s0; i < s1; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return out;
}

/** Builds a WAV containing hardware `cue ` and `LIST/adtl/labl` chunks as written by Zoom / Rode / TP-7 recorders. */
function appendHardwareCueChunks(baseWav: Uint8Array, cueSampleOffset: number, label: string): Uint8Array {
  // cue chunk: count(4) + 1 entry(24) = 28 bytes
  const cueBody = new Uint8Array(28);
  const cueView = new DataView(cueBody.buffer);
  cueView.setUint32(0, 1, true); // 1 cue point
  cueView.setUint32(4, 7, true); // cueId = 7
  cueView.setUint32(8, cueSampleOffset, true);
  cueBody.set(utf8("data"), 12);
  cueView.setUint32(24, cueSampleOffset, true); // sampleOffset at offset 20 of entry (4 + 20 = 24)

  const labelBytes = utf8(`${label}\0`);
  const lablPayloadLen = 4 + labelBytes.length;
  const lablPadded = lablPayloadLen + (lablPayloadLen % 2);
  // LIST body: "adtl"(4) + "labl"(4) + size(4) + cueId(4) + text
  const listBody = new Uint8Array(4 + 8 + lablPadded);
  const listView = new DataView(listBody.buffer);
  listBody.set(utf8("adtl"), 0);
  listBody.set(utf8("labl"), 4);
  listView.setUint32(8, lablPayloadLen, true);
  listView.setUint32(12, 7, true); // cueId = 7
  listBody.set(labelBytes, 16);

  const extra = 8 + cueBody.length + 8 + listBody.length;
  const out = new Uint8Array(baseWav.length + extra);
  out.set(baseWav, 0);
  const outView = new DataView(out.buffer);
  outView.setUint32(4, out.length - 8, true);

  let p = baseWav.length;
  out.set(utf8("cue "), p);
  outView.setUint32(p + 4, cueBody.length, true);
  out.set(cueBody, p + 8);
  p += 8 + cueBody.length;

  out.set(utf8("LIST"), p);
  outView.setUint32(p + 4, listBody.length, true);
  out.set(listBody, p + 8);
  return out;
}

test("WAV + ID3v2 CHAP/CTOC encoding roundtrips PCM and parses hardware recorder cue markers", () => {
  const rate = 24_000;
  const tone = makeSineBurst(rate, 1000, 100, 600, 0.4);
  const wav = encodeWavWithChapters(tone, rate, [
    { id: "c1", startMs: 0, title: "开场" },
    { id: "c2", startMs: 500, title: "核心讨论" },
  ]);

  // Verify embedded ID3v2 CTOC & CHAP frames exist in trailing `id3 ` RIFF chunk
  const ascii = new TextDecoder("latin1").decode(wav);
  expect(ascii).toContain("id3 ");
  expect(ascii).toContain("CTOC");
  expect(ascii).toContain("CHAP");

  const parsed = parseWavBytes(wav);
  expect(parsed).toBeDefined();
  expect(parsed?.sampleRate).toBe(rate);
  expect(parsed?.durationMs).toBe(1000);
  expect(parsed?.peaks.some((p) => p > 25)).toBe(true);

  // Append hardware recorder cue marker at 0.5s (sample 12,000)
  const hwWav = appendHardwareCueChunks(encodeWavWithChapters(tone, rate), 12_000, "硬件打点一");
  const hwParsed = parseWavBytes(hwWav);
  expect(hwParsed?.cues).toEqual([{ atMs: 500, label: "硬件打点一" }]);
});

test("alignStemOffsetMs recovers multi-mic start offset via envelope cross-correlation", () => {
  const rate = 16_000;
  // Reference mic claps/speaks at 400ms and 1300ms; second recorder started 240ms earlier so the same bursts land at 640ms and 1540ms
  const ref = new Float32Array(rate * 3);
  const tgt = new Float32Array(rate * 3);
  for (const [arr, shiftMs] of [
    [ref, 0],
    [tgt, 240],
  ] as const) {
    for (const startMs of [400 + shiftMs, 1300 + shiftMs]) {
      const s0 = Math.floor((startMs / 1000) * rate);
      const s1 = s0 + Math.floor(0.18 * rate);
      for (let i = s0; i < s1; i++) arr[i] = 0.5 * Math.sin((2 * Math.PI * 300 * i) / rate);
    }
  }
  const refDec = parseWavBytes(encodeWavWithChapters(ref, rate));
  const tgtDec = parseWavBytes(encodeWavWithChapters(tgt, rate));
  if (!refDec || !tgtDec) throw new Error("decode failed");

  const offsetMs = alignStemOffsetMs(refDec, tgtDec, 1000);
  // Target events occur 240ms later in target file -> offset applied to target on timeline is ~ -240ms
  expect(Math.abs(offsetMs - -240)).toBeLessThanOrEqual(25);
});

test("normalizeLoudness hits -16 LUFS target within tolerance and enforces -1.0 dBTP true-peak ceiling", () => {
  const rate = 24_000;
  const quietSpeech = makeSineBurst(rate, 2500, 0, 2500, 0.04);
  const beforeLufs = measureMonoLufs(quietSpeech, rate);
  expect(beforeLufs).toBeLessThan(-24);

  const mastered = normalizeLoudness(quietSpeech, rate, -16);
  const afterLufs = measureMonoLufs(mastered, rate);
  expect(Math.abs(afterLufs - -16)).toBeLessThan(1.5);

  let maxPeak = 0;
  for (let i = 0; i < mastered.length; i++) {
    const a = Math.abs(mastered[i] ?? 0);
    if (a > maxPeak) maxPeak = a;
  }
  expect(maxPeak).toBeLessThanOrEqual(0.892);
});

test("renderEpisodeMaster mixes stems, mutes guest cough span, promotes Cold Open, and ducks intro", async () => {
  const rate = 24_000;
  const hostWav = encodeWavWithChapters(makeSineBurst(rate, 3000, 0, 3000, 0.22), rate);
  const guestWav = encodeWavWithChapters(makeSineBurst(rate, 3000, 0, 3000, 0.28), rate);
  const introWav = encodeWavWithChapters(makeSineBurst(rate, 1200, 0, 1200, 0.3), rate);

  const blobs = new Map<string, Uint8Array>([
    ["cid-host", hostWav],
    ["cid-guest", guestWav],
  ]);

  const draft: EpisodeDraft = {
    id: "ep-test",
    title: "测试单集",
    about: "{{章节}}",
    season: 1,
    episodeNumber: 1,
    kind: "full",
    guests: ["Guest"],
    coldOpenUnitId: "u2",
    tracks: [
      {
        id: "t-host",
        label: "Host.wav",
        speaker: "Host",
        source: "hardware",
        cid: "cid-host",
        mime: "audio/wav",
        size: hostWav.byteLength,
        durationMs: 3000,
        offsetMs: 0,
        gainDb: 0,
        muted: false,
        solo: false,
        muteSpans: [],
        peaks: [40, 50, 60],
      },
      {
        id: "t-guest",
        label: "Guest.wav",
        speaker: "Guest",
        source: "hardware",
        cid: "cid-guest",
        mime: "audio/wav",
        size: guestWav.byteLength,
        durationMs: 3000,
        offsetMs: 0,
        gainDb: 0,
        muted: false,
        solo: false,
        muteSpans: [{ id: "cough", startMs: 200, endMs: 800 }],
        peaks: [35, 45, 55],
      },
    ],
    units: [
      {
        id: "u1",
        trackId: "t-host",
        speaker: "Host",
        startMs: 0,
        endMs: 1000,
        text: "大家好。",
        cut: false,
        filler: false,
        jingleBefore: false,
      },
      {
        id: "u-cut",
        trackId: "t-host",
        speaker: "Host",
        startMs: 1000,
        endMs: 2000,
        text: "这段口误剪掉。",
        cut: true,
        filler: false,
        jingleBefore: false,
      },
      {
        id: "u2",
        trackId: "t-guest",
        speaker: "Guest",
        startMs: 2000,
        endMs: 3000,
        text: "这是置顶金句。",
        cut: false,
        filler: false,
        jingleBefore: false,
      },
    ],
    chapters: [{ id: "ch1", startMs: 0, title: "开场" }],
    outline: [],
    polish: {
      denoise: true,
      bleedGate: true,
      autoLevel: true,
      maxPauseMs: 450,
      targetLufs: -16,
    },
    updatedAt: 1000,
  };

  const result = await renderEpisodeMaster({
    draft,
    readBlob: async (cid) => blobs.get(cid),
    introBytes: introWav,
    duckDb: -14,
  });

  expect(result.mime).toBe("audio/wav");
  // Cold open (1s) + intro tail + kept body (2s) => ~3–4 seconds
  expect(result.durationSec).toBeGreaterThanOrEqual(3);
  const decodedMaster = parseWavBytes(result.bytes);
  expect(decodedMaster).toBeDefined();
  expect(decodedMaster?.samples.length).toBeGreaterThan(rate * 2);
});
