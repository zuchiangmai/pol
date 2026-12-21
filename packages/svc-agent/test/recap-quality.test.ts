import { type RecapSource, readTranscript, transcriptBytes } from "@pol/app-kit";
import { expect, test } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { prepareRecapRecording, recapCaptions } from "../src/recap-delivery.ts";
import { checkRecapSpeech, draftOmissions } from "../src/recap-quality.ts";

const recordingParts = ["opening", "middle", "ending"].map((cid, i) => ({ cid, offset: i * 30_000, mime: "audio/wav" }));
const source: RecapSource = {
  id: "b1".repeat(16),
  event: "did:zu:example~one",
  from: ["did:zu:example~recording"],
  pictures: [],
  audio: "opening",
  transcript: "saved",
  durationMs: 90_000,
  parts: recordingParts,
  recordingParts,
};

const cue = (t: number, d: number, text: string) => ({ t, d, text, sp: "presenter" });
const recognized = (startMs: number, endMs: number, text: string) => ({ index: 1, timeLabel: "0:00", startMs, endMs, text });
const opening = cue(0, 30_000, "Opening");
const ending = cue(60_000, 30_000, "Ending");
const healthy = [opening, cue(30_000, 30_000, "Middle"), ending];

test("does not bill for a healthy recording", async () => {
  const store = new HostAttachmentStore();
  await prepareRecapRecording(
    source,
    store,
    "healthy",
    async () => {
      throw new Error("Unexpected speech request");
    },
    healthy,
  );
  expect(recapCaptions(store, "healthy")).toEqual(healthy);
});

test.each(
  [
    [cue(30_000, 0, "Broken timing")],
    [cue(30_000, 10_000, "[inaudible]")],
    [cue(30_000, 30_000, " ")],
    [cue(30_000, -500, "Reversed timing")],
    [cue(30_000, 80_000, "Outside recording")],
    [cue(30_000, 30_000, "Thanks for watching! ".repeat(5))],
    [30_000, 40_000, 50_000].map((t) => cue(t, 10_000, "Thanks for watching.")),
  ].map((damaged) => ({ damaged })),
)("repairs just the affected audio and retains the original speakers ($damaged)", async ({ damaged }) => {
  const store = new HostAttachmentStore();
  const calls: string[] = [];
  const original = [opening, ...damaged, ending];
  const run = () =>
    prepareRecapRecording(
      source,
      store,
      "repair",
      async (cid) => {
        calls.push(cid);
        return { segments: [recognized(1000, 2000, "Repaired"), recognized(1000, 2000, "Repaired")] };
      },
      original,
    );
  await run();
  await run();
  expect(calls).toEqual(["middle"]);
  expect(recapCaptions(store, "repair")).toEqual([opening, { t: 31_000, d: 1000, sp: "", text: "Repaired" }, ending]);
  expect(original).toEqual([opening, ...damaged, ending]);
});

test.each(
  [
    [],
    [recognized(1000, 1000, "Missing duration")],
    [recognized(-100, 1000, "Before the part")],
    [recognized(1000, 31_000, "Crossed the following healthy part")],
    [recognized(1000, 9000, "Thanks for watching! ".repeat(5))],
  ].map((segments) => ({ segments })),
)("rejects bad recognition even with healthy text on each side ($segments)", async ({ segments }) => {
  const store = new HostAttachmentStore();
  const selected = { ...source, audio: "middle", parts: recordingParts.slice(1, 2) };
  const run = () => prepareRecapRecording(selected, store, "bad", async () => ({ segments }), [opening, cue(30_000, 0, "Broken"), ending]);
  await expect(run()).rejects.toThrow(/incomplete|speech/i);
  expect(recapCaptions(store, "bad")).toBeUndefined();
});

test("an interior gap in fresh speech fails closed and the next attempt replaces the bad part", async () => {
  const store = new HostAttachmentStore();
  const parts = [
    { cid: "first", offset: 0, mime: "audio/wav" },
    { cid: "second", offset: 30_000, mime: "audio/wav" },
  ];
  const raw = { ...source, transcript: "old", durationMs: 150_000, parts, recordingParts: parts, audio: "first" };
  const calls: string[] = [];
  const run = () =>
    prepareRecapRecording(
      raw,
      store,
      "gap",
      async (cid) => {
        calls.push(cid);
        if (cid === "first") return { segments: [recognized(11_000, 29_000, "First")] };
        const bridge = calls.length > 2 ? [recognized(50_000, 60_000, "Recovered")] : [];
        return { segments: [recognized(0, 2000, "Start"), ...bridge, recognized(100_000, 110_000, "End")] };
      },
      [cue(0, 10_000, "Original")],
    );
  await expect(run()).rejects.toThrow(/incomplete/i);
  expect(recapCaptions(store, "gap")).toBeUndefined();
  await run();
  await run();
  expect(calls).toEqual(["first", "second", "second"]);
  expect(recapCaptions(store, "gap")?.map((s) => s.t)).toEqual([0, 11_000, 30_000, 80_000, 130_000]);
});

test("a short repair cannot be replaced with speech from an intact section of the same part", async () => {
  const store = new HostAttachmentStore();
  const selected = { ...source, audio: "middle", parts: recordingParts.slice(1, 2) };
  const original = [opening, cue(30_000, 5000, "Protected"), cue(35_000, 0, "Broken"), ending];
  const run = () =>
    prepareRecapRecording(selected, store, "wrong", async () => ({ segments: [recognized(0, 3000, "Wrong zone")] }), original);
  await expect(run()).rejects.toThrow(/incomplete/);
  expect(recapCaptions(store, "wrong")).toBeUndefined();
});

test("an older partial checkpoint cannot bypass a required short repair", async () => {
  const store = new HostAttachmentStore();
  store.stageFiles("saved", [{ path: "inputs/recap-captions.json", bytes: transcriptBytes({ segs: [opening, ending] }) }]);
  const calls: string[] = [];
  await prepareRecapRecording(
    source,
    store,
    "saved",
    async (cid) => {
      calls.push(cid);
      return { segments: [recognized(0, 2000, "New speech")] };
    },
    [opening, cue(30_000, 0, "Broken"), ending],
  );
  expect(calls).toEqual(["middle"]);
  expect(recapCaptions(store, "saved")?.map((line) => line.text)).toEqual(["Opening", "New speech", "Ending"]);
});

test("caps small recognition padding at the true next part without replacing any healthy speech", async () => {
  const store = new HostAttachmentStore();
  const selected = { ...source, audio: "middle", parts: recordingParts.slice(1, 2) };
  await prepareRecapRecording(
    selected,
    store,
    "padding",
    async () => ({
      segments: [recognized(1000, 30_700, "Repaired words")],
    }),
    [opening, cue(30_000, 0, "Broken"), ending],
  );
  expect(recapCaptions(store, "padding")).toEqual([opening, { t: 31_000, d: 29_000, sp: "", text: "Repaired words" }, ending]);
});

test("a confirmed pause separates fresh speech without becoming a quote or triggering a second paid call", async () => {
  const store = new HostAttachmentStore();
  const raw = { id: source.id, event: source.event, from: source.from, pictures: [], durationMs: 150_000, audio: "one" };
  let calls = 0;
  const run = () =>
    prepareRecapRecording(raw, store, "pause", async () => {
      calls++;
      return {
        segments: [
          recognized(0, 5000, "[ Inaudible Remark ]"),
          recognized(5000, 30_000, "Opening"),
          recognized(30_000, 60_000, "[SILENCE]"),
          recognized(60_000, 110_000, "[Pause]"),
          recognized(110_000, 125_000, "[INAUDIBLE] [INAUDIBLE]"),
          recognized(125_000, 146_000, "Closing"),
          recognized(146_000, 152_100, "[BLANK_AUDIO]"),
        ],
      };
    });
  await run();
  await run();
  expect(calls).toBe(1);
  expect(recapCaptions(store, "pause")?.map((s) => s.text)).toEqual(["Opening", "Closing"]);
});

test.each(["[ Inaudible Remark ]", "[INAUDIBLE] [INAUDIBLE]", "[Pause]", "[BLANK_AUDIO]", "[ Background noise ]"])(
  "an annotation alone cannot replace damaged speech (%s)",
  async (text) => {
    const store = new HostAttachmentStore();
    const run = () =>
      prepareRecapRecording(
        source,
        store,
        "annotation",
        async () => ({
          segments: [recognized(0, 29_000, text)],
        }),
        [opening, cue(30_000, 0, "Broken"), ending],
      );
    await expect(run()).rejects.toThrow(/incomplete/);
    expect(recapCaptions(store, "annotation")).toBeUndefined();
  },
);

test("a long inaudible stretch cannot be reclassified as a pause", async () => {
  const store = new HostAttachmentStore();
  const raw = { id: source.id, event: source.event, from: source.from, pictures: [], durationMs: 150_000, audio: "one" };
  const run = () =>
    prepareRecapRecording(raw, store, "unresolved", async () => ({
      segments: [
        recognized(0, 15_000, "Opening"),
        recognized(15_000, 140_000, "[ Inaudible Remark ]"),
        recognized(140_000, 150_000, "Closing"),
      ],
    }));
  await expect(run()).rejects.toThrow(/incomplete/);
  expect(recapCaptions(store, "unresolved")).toBeUndefined();
});

test("fresh timed silence can account for a natural gap without being quoted or billed twice", async () => {
  const store = new HostAttachmentStore();
  let calls = 0;
  const original = [cue(0, 10_000, "Opening"), cue(90_000, 10_000, "Closing")];
  const parts = [
    { cid: "one", offset: 0 },
    { cid: "gap", offset: 10_000 },
    { cid: "last", offset: 90_000 },
  ];
  const run = () =>
    prepareRecapRecording(
      { ...source, audio: "gap", durationMs: 100_000, parts: [{ cid: "gap", offset: 10_000, mime: "audio/wav" }], recordingParts: parts },
      store,
      "silent-part",
      async () => {
        calls++;
        return { segments: [recognized(0, 80_000, "[Silence]")] };
      },
      original,
    );
  await run();
  await run();
  expect(calls).toBe(1);
  expect(recapCaptions(store, "silent-part")).toEqual(original);
});

test("a repair on a different part does not turn a confirmed natural pause into missing speech", async () => {
  const store = new HostAttachmentStore();
  const original = [cue(0, 10_000, "Opening"), cue(90_000, 10_000, "Closing"), cue(100_000, 0, "Broken"), cue(110_000, 10_000, "Goodbye")];
  const parts = [0, 10_000, 90_000, 100_000, 110_000].map((offset) => ({ cid: String(offset), offset, mime: "audio/wav" }));
  const selected = {
    ...source,
    audio: "10000",
    durationMs: 120_000,
    recordingParts: parts,
    parts: parts.filter((p) => p.offset === 10_000 || p.offset === 100_000),
  };
  const calls: string[] = [];
  const run = () =>
    prepareRecapRecording(
      selected,
      store,
      "mixed",
      async (cid) => {
        calls.push(cid);
        return { segments: cid === "10000" ? [recognized(0, 80_000, "[Silence]")] : [recognized(0, 10_000, "Restored")] };
      },
      original,
    );
  await run();
  await run();
  expect(calls).toEqual(["10000", "100000"]);
  expect(recapCaptions(store, "mixed")?.map((c) => c.text)).toEqual(["Opening", "Closing", "Restored", "Goodbye"]);
});

test("an overhanging final word in a five minute recording stays within the actual audio", async () => {
  const store = new HostAttachmentStore();
  const raw = { id: source.id, event: source.event, from: source.from, pictures: [], audio: "one", durationMs: 300_000 };
  const segments = Array.from({ length: 10 }, (_, i) => recognized(i * 30_000, i * 30_000 + 27_000, "Part " + i));
  await prepareRecapRecording(raw, store, "trim", async () => ({ segments: [...segments, recognized(297_100, 301_100, "Final words")] }));
  expect(recapCaptions(store, "trim")?.at(-1)).toMatchObject({ t: 297_100, d: 2900 });
});

test("trailing silence after the final spoken Q&A cue does not deadlock Recap preparation or trigger repeat billing", async () => {
  const store = new HostAttachmentStore();
  let calls = 0;
  const original = [cue(0, 60_000, "Opening mechanism"), cue(60_000, 60_000, "Cohort results"), cue(120_000, 30_000, "Final Q&A answer")];
  const parts = [
    { cid: "p0", offset: 0, mime: "audio/wav" },
    { cid: "p1", offset: 120_000, mime: "audio/wav" },
  ];
  const trailingSource: RecapSource = {
    ...source,
    audio: "p1",
    durationMs: 240_000,
    recordingParts: parts,
    parts: [parts[1]!],
  };
  const run = () =>
    prepareRecapRecording(
      trailingSource,
      store,
      "trailing-silence",
      async () => {
        calls += 1;
        return { segments: [recognized(0, 30_000, "Final Q&A answer")] };
      },
      original,
    );
  await run();
  await run();
  expect(calls).toBe(1);
  expect(recapCaptions(store, "trailing-silence")?.map((s) => s.text)).toEqual(["Opening mechanism", "Cohort results", "Final Q&A answer"]);
});

test("only short, isolated anonymous omissions in substantial speech qualify for a private reading draft", () => {
  const lines = Array.from({ length: 110 }, (_, i) => cue(i * 4000, 3800, "Line " + i));
  const marker = { t: 40_000, d: 2400, sp: "", text: "…" };
  const omit = (input: typeof lines) => draftOmissions(input, checkRecapSpeech(input, 440_000), transcriptBytes({ segs: input }));
  const draft = lines.with(10, marker);
  expect(omit(draft)).toEqual([{ startMs: 40_000, endMs: 44_000 }]);
  const overlap = draft.with(9, cue(36_000, 4300, "Overlap"));
  expect(omit(overlap)).toEqual([{ startMs: 40_300, endMs: 44_000 }]);
  expect(omit(overlap.with(10, { ...marker, d: 250 }))).toBeUndefined();
  expect(omit(overlap.with(10, { ...marker, sp: "2" }))).toBeUndefined();
  expect(omit(overlap.with(10, { ...marker, t: 38_900 }))).toBeUndefined();
  for (const symbol of ["🎶", "~~~", "[music]", "【音乐】", "（掌声）", "［音乐］"]) {
    expect(omit(draft.with(9, cue(36_000, 3800, symbol)))).toBeUndefined();
    expect(omit(draft.with(11, cue(44_000, 3800, symbol)))).toBeUndefined();
  }
  const malformed = new TextEncoder().encode(JSON.stringify({ segs: draft.map((s, i) => (i === 10 ? { ...s, sp: 22 } : s)) }));
  const decoded = readTranscript(malformed)?.segs ?? [];
  expect(decoded).toEqual(draft);
  expect(draftOmissions(decoded, checkRecapSpeech(decoded, 440_000), malformed)).toBeUndefined();
  for (const invalid of [
    { d: 1000, text: "No start" },
    { t: 80_000, d: 3000, text: 4 },
  ]) {
    const bytes = new TextEncoder().encode(JSON.stringify({ segs: [...draft, invalid] }));
    const input = readTranscript(bytes)?.segs ?? [];
    expect(input).toHaveLength(draft.length);
    expect(draftOmissions(input, checkRecapSpeech(input, 440_000), bytes)).toBeUndefined();
  }
  expect(omit(draft.with(10, { ...marker, text: "[inaudible]" }))).toBeUndefined();
  expect(omit(draft.with(10, { ...marker, sp: "1" }))).toBeUndefined();
  expect(omit(draft.with(10, { ...marker, d: 0 }))).toBeUndefined();
  expect(omit(draft.with(10, { ...marker, d: 5500 }))).toBeUndefined();
  expect(omit(draft.with(11, { ...marker, t: 44_000 }))).toBeUndefined();
  expect(omit(draft.with(20, { ...marker, t: 80_000 }))).toBeUndefined();
  expect(omit(draft.with(20, cue(80_000, 0, "Unusable timing")))).toBeUndefined();
  expect(omit(draft.filter((_, i) => i !== 11))).toBeUndefined();
  expect(omit(draft.slice(0, 75))).toBeUndefined();
  expect(omit(lines.with(0, { ...marker, t: 0 }))).toBeUndefined();
  expect(omit(lines.with(-1, { ...marker, t: 436_000 }))).toBeUndefined();
});
