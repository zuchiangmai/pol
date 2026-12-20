import { type TakePart, type TranscriptSeg, textMark } from "@pol/app-kit/kinds";
import { Cid, RAW } from "@pol/zu";
import { expect, test } from "vitest";
import { makeSyntheticOpusPacket, muxOggOpus, sliceOggOpusBytes } from "../src/ogg.ts";
import { alignReplayCaptions, inspectReplay, verifyReplayAudio } from "../src/replay-quality.ts";

const original = muxOggOpus({
  packets: Array.from({ length: 55 }, (_, i) => makeSyntheticOpusPacket(i, 32)),
  preSkip: 4800,
});
const part = (fields: Partial<TakePart> = {}): TakePart => ({
  n: 0,
  t0: 0,
  dur: 1000,
  file: Cid.of(RAW, original).toString(),
  size: original.byteLength,
  mime: "audio/ogg",
  lv: "5",
  ...fields,
});
const line = (t: number, d: number, text = "The doors open at nine.", sp = "1"): TranscriptSeg => ({ t, d, text, sp });
const parts = [part(), part({ n: 1, t0: 1000 })];
const speech = [line(50, 600), line(1200, 600, "Can we come earlier?", "2")];
const opening = { wall: 1000, playback: 0 };
const restart = { wall: 90000, playback: 1000 };
const timeline = [opening, restart];

test("uses the edited playback clock across a removed break without accepting speech across the cut", () => {
  expect(inspectReplay(parts, speech, timeline)).toMatchObject({ ok: true, segs: speech, durationMs: 2000, repairs: 0, gaps: [] });
  expect(inspectReplay(parts, [line(500, 800)], timeline)).toMatchObject({ ok: false, reason: "speech_timeline" });
  expect(inspectReplay(parts, [line(500, 800)], [opening, { wall: 2000, playback: 1000 }]).ok).toBe(true);
  for (const invalid of [timeline.slice(1), [{ wall: 1000, playback: 5 }, restart], [opening, { wall: 1600, playback: 1000 }]]) {
    expect(inspectReplay(parts, speech, invalid)).toMatchObject({ ok: false, reason: "audio_timeline" });
  }
});

test("rejects missing, inconsistent, or noncontiguous audio parts", () => {
  for (const invalid of [
    [],
    [part({ dur: 0 })],
    [part({ size: -1 })],
    [part({ dur: Infinity })],
    [part({ mime: "image/png" })],
    [part({ file: "" })],
    [part({ blob: { $type: "blob", ref: Cid.of(RAW, original), mime: "audio/ogg", size: 1 } })],
  ]) {
    expect(inspectReplay(invalid, speech)).toMatchObject({ ok: false, reason: "audio_parts" });
  }
  for (const invalid of [[part({ n: 1 })], [part(), part({ n: 1, t0: 999 })], [part(), part({ n: 1, t0: 1001 })]]) {
    expect(inspectReplay(invalid, speech)).toMatchObject({ ok: false, reason: "audio_timeline" });
  }
});

test("verifies the held Opus bytes and their effective duration after pre-skip and packet slicing", async () => {
  const cut = sliceOggOpusBytes(original, 125, 835);
  const edited = part({ file: Cid.of(RAW, cut.bytes).toString(), size: cut.bytes.length, dur: cut.durationMs });
  expect(await verifyReplayAudio([part()], async () => original)).toBe(true);
  expect(await verifyReplayAudio([edited], async () => cut.bytes)).toBe(true);
  expect(await verifyReplayAudio([part({ dur: 1500 })], async () => original)).toBe(false);
  expect(await verifyReplayAudio(parts, async () => undefined)).toBe(false);
  expect(
    await verifyReplayAudio([part()], async () => {
      throw new Error("Unavailable");
    }),
  ).toBe(false);
  expect(await verifyReplayAudio([part({ file: edited.file })], async () => original)).toBe(false);
  const damaged = original.slice();
  damaged[damaged.length - 1] = 255;
  expect(await verifyReplayAudio([part({ file: Cid.of(RAW, damaged).toString() })], async () => damaged)).toBe(false);
});

test("repairs small boundary overshoots and identical retransmissions without changing original speech", () => {
  const raw = [line(-20, 640), line(-20, 640), line(600, 450, "The last entry is at noon.")];
  const check = inspectReplay([part()], raw);
  expect(check.ok).toBe(true);
  expect(check.repairs).toBeGreaterThan(0);
  expect(check.segs).toEqual([line(0, 600), line(600, 400, "The last entry is at noon.")]);
  expect(raw[0]?.t).toBe(-20);
  expect(inspectReplay([part()], check.segs)).toMatchObject({ ok: true, repairs: 0 });
});

test("does not rescale out-of-range speech, invent a duration or choose between conflicting cues", () => {
  for (const invalid of [
    [line(0, 0)],
    [line(NaN, 20)],
    [line(900, 300)],
    [line(2000, 50)],
    [line(-400, 600)],
    [line(30, 200), line(30, 200, "Different sentence")],
    [line(500, 200), line(300, 100)],
    [line(50, 600), line(400, 400)],
  ]) {
    expect(inspectReplay([part()], invalid)).toMatchObject({ ok: false, reason: "speech_timeline" });
  }
});

test("distinguishes speech from empty tracks, recognition artifacts and looping sentences", () => {
  for (const invalid of ["", "…", "[MUSIC]", "【音乐】", "(inaudible)", "[BLANK_AUDIO]", "♪", "〈silence〉", "�"]) {
    expect(inspectReplay([part()], [line(0, 200, invalid)])).toMatchObject({ ok: false, reason: "no_speech" });
  }
  for (const repeated of [[line(0, 500, "the time is now ".repeat(5))], [line(0, 200), line(300, 200), line(600, 200)]]) {
    expect(inspectReplay([part()], repeated)).toMatchObject({ ok: false, reason: "repeated_speech" });
  }
  expect(inspectReplay([part()], [line(0, 200, "Yes."), line(300, 200, "Yes."), line(600, 200, "Yes.")]).ok).toBe(true);
});

test("a musical interlude prompts a gap check and keeps the replay eligible", () => {
  const take = [part({ dur: 122000 })];
  const check = inspectReplay(take, [line(0, 1000, "العرض يبدأ الآن"), line(121000, 1000, "谢谢大家。")]);
  expect(inspectReplay(take, [line(0, 1000, "欢迎。"), line(1000, 120000, "[Music]"), line(121000, 1000, "谢谢。")]).ok).toBe(true);
  expect(check).toMatchObject({ ok: true, gaps: [{ startMs: 1000, endMs: 121000 }] });
});

test("binds reordered translations to actual speech and rejects missing, stale or ambiguous rows", () => {
  const first = { t: 50, text: "九点开门。", of: "The doors open at nine." };
  const last = { t: 1200, text: "可以早点来吗？", of: "Can we come earlier?" };
  expect(alignReplayCaptions(speech, [{ ...last, t: 1210, of: textMark(last.of) }, first])).toEqual([first, last]);
  expect(alignReplayCaptions(speech, [{ t: 50, text: first.text }, last])).toEqual([first, last]);
  expect(alignReplayCaptions([line(NaN, 500)], [first])).toBeUndefined();
  for (const track of [
    [first, { ...last, text: "[BLANK_AUDIO]" }],
    [first],
    [first, first],
    [first, last, last],
    [first, { ...last, of: "Stale" }],
    [first, { ...last, t: 1400 }],
    [first, { t: 1210, text: last.text }],
    [first, { ...last, text: " " }],
    [first, { ...last, t: NaN }],
  ]) {
    expect(alignReplayCaptions(speech, track)).toBeUndefined();
  }
});
