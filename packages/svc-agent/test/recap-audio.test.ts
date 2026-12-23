import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Storage } from "@pol/host";
import { Cid, RAW, toHex } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { recapBrief } from "../src/job-instructions.ts";
import * as sources from "../src/recap-sources.ts";
import { AgentStore } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const transcript = { id: "a".repeat(32), event: "talk", from: ["talk"], pictures: [], transcript: "captions", durationMs: 3000 };
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
function makeWav(n: number, samples = 16000) {
  const dataBytes = samples * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(n * 10000 + (i % 10000), 44 + 2 * i);
  return wav;
}

async function fixture(options?: {
  readonly parts?: readonly { readonly bytes: Buffer; readonly offset: number }[];
  readonly durationMs?: number;
}) {
  const dir = mkdtempSync(join(tmpdir(), "recap-clip-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(":memory:");
  const attachments = new HostAttachmentStore();
  onTestFinished(async () => {
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { job } = store.createJob({
    city,
    asker,
    owner: asker,
    bot: "author",
    role: "editor",
    profile: "writing",
    ask: "Draft",
    slot: "0",
    think: false,
    now: 1,
  });
  const rawParts = options?.parts ?? [0, 1, 2].map((n) => ({ bytes: makeWav(n), offset: n * 1000 }));
  const recordingParts = rawParts.map(({ bytes, offset }) => {
    const cid = Cid.of(RAW, bytes);
    const path = join(dir, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    return { cid: cid.toString(), offset };
  });
  const source = { ...transcript, durationMs: options?.durationMs ?? transcript.durationMs, recordingParts };
  store.appendEvent(job.id, "routine", { manual: true, recap: source }, 2);
  const vm = createPiVm(join(dir, "vm"));
  const sandbox = vm.sandbox();
  const stage = vi.spyOn(sandbox, "stageFiles");
  onTestFinished(async () => {
    await sandbox.closeSession?.(job.id);
  });
  const transcribeAudio = vi.fn(async ({ bytes }: { bytes: Uint8Array }) => {
    expect(bytes.length).toBe(16044);
    return { segments: [{ index: 1, timeLabel: "0:00", startMs: 100, endMs: 400, text: "A phrase" }] };
  });
  const tool = createBuiltinTools({ storage, store, attachments, transcribeAudio, getSandbox: () => sandbox, sandboxTimeoutMs: 8000 }).find(
    (x) => x.name === "transcribe_audio",
  );
  if (!tool) throw new Error("Missing transcription tool.");
  const ctx = { city, asker, owner: asker, jobId: job.id, store, attachments, signal: new AbortController().signal };
  return {
    source,
    get staged() {
      return stage.mock.calls.flatMap((call) => call[1].map((file) => file.path));
    },
    get dir() {
      return [...vm.vmDirs.values()][0]?.workspace ?? dir;
    },
    attachments,
    job,
    transcribeAudio,
    store,
    run: (input: Record<string, unknown>) => tool.execute(input, ctx),
  };
}
test("a completed transcript allows optional spot checks only when recording parts exist", async () => {
  const f = await fixture();
  expect(recapBrief(f.source, "zh-Hans")).toContain("pol_transcribe_audio");
  expect(recapBrief(transcript, "zh-Hans")).not.toContain("pol_transcribe_audio");
});
test("rejects unbound audio, source overrides and invalid windows without staging or charging", async () => {
  const f = await fixture();
  const range = { startMs: 750, endMs: 1250 };
  for (const input of [
    { ...range, cid: "other" },
    { ...range, path: "inputs/another.wav" },
    { ...range, transcriptText: "made up" },
    { startMs: 1 },
    { ...range, startMs: -1 },
    { ...range, endMs: 3001 },
    { ...range, endMs: 750 },
    { ...range, startMs: 0.5 },
    { ...range, clipOnly: "yes" },
  ]) {
    await expect(f.run(input)).rejects.toThrow();
  }
  f.store.appendEvent(f.job.id, "routine", { manual: true, recap: transcript }, 3);
  await expect(f.run(range)).rejects.toThrow();
  expect(f.staged).toEqual([]);
  expect(f.transcribeAudio).not.toHaveBeenCalled();
});
function allowRecording() {
  const visible = vi.spyOn(sources, "recapStillPublic").mockResolvedValue(true);
  onTestFinished(() => visible.mockRestore());
  return visible;
}

test("a cached blob with no live recording cannot be clipped", async () => {
  const f = await fixture();
  await expect(f.run({ startMs: 750, endMs: 1250, clipOnly: true })).rejects.toThrow(/no longer public/);
  expect(f.staged).toEqual([]);
  expect(f.transcribeAudio).not.toHaveBeenCalled();
});

test.runIf(hasFfmpeg)("losing access during a cut cancels the check before recognition", async () => {
  const f = await fixture();
  const visible = allowRecording();
  visible.mockResolvedValueOnce(true).mockResolvedValue(false);
  await expect(f.run({ startMs: 750, endMs: 1250 })).rejects.toThrow(/no longer public/);
  expect(f.transcribeAudio).not.toHaveBeenCalled();
});

test.runIf(hasFfmpeg)("a failed check or an out-of-range timestamp leaves captions intact and permits a retry", async () => {
  const f = await fixture();
  allowRecording();
  const range = { startMs: 750, endMs: 1250 };
  f.transcribeAudio
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ segments: [{ index: 1, timeLabel: "0:00", startMs: 10, endMs: 1500, text: "outside" }] });
  await expect(f.run(range)).rejects.toThrow();
  await expect(f.run(range)).rejects.toThrow(/outside/);
  expect(f.attachments.readFile(f.job.id, "inputs/recap-captions.json")).toBeUndefined();
  await expect(f.run(range)).resolves.toMatchObject({ segments: [{ startMs: 850, endMs: 1150 }] });
  expect(f.transcribeAudio).toHaveBeenCalledTimes(3);
});

test.runIf(hasFfmpeg)("real FFmpeg joins only selected samples across parts and returns original recording times", async () => {
  const f = await fixture();
  const range = { startMs: 750, endMs: 1250 };
  allowRecording();
  const clip = (await f.run({ ...range, clipOnly: true })) as { path: string };
  expect(f.transcribeAudio).not.toHaveBeenCalled();
  const pcm = readFileSync(join(f.dir, clip.path));
  expect(pcm.length).toBe(16044);
  expect([0, 3999, 4000, 7999].map((i) => pcm.readInt16LE(44 + 2 * i))).toEqual([2000, 5999, 10000, 13999]);
  expect(f.staged.filter((p) => p.startsWith("inputs/"))).toHaveLength(2);
  const expected = { ...range, segments: [{ startMs: 850, endMs: 1150, text: "A phrase" }] };
  await expect(f.run(range)).resolves.toMatchObject(expected);
  await expect(f.run(range)).resolves.toMatchObject(expected);
  expect(f.transcribeAudio).toHaveBeenCalledTimes(1);
  expect(f.attachments.readFile(f.job.id, "inputs/recap-captions.json")).toBeUndefined();
});

test.runIf(hasFfmpeg)("pads RFC 7845 Opus pre-skip shortfall across part boundaries and at recording end", async () => {
  const opusDir = mkdtempSync(join(tmpdir(), "recap-opus-"));
  onTestFinished(() => rmSync(opusDir, { recursive: true, force: true }));
  const encoded = spawnSync("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:a",
    "libopus",
    "-f",
    "segment",
    "-segment_time",
    "1",
    join(opusDir, "part%d.ogg"),
  ]);
  expect(encoded.status).toBe(0);
  const f = await fixture({
    durationMs: 2000,
    parts: [
      { bytes: readFileSync(join(opusDir, "part0.ogg")), offset: 0 },
      { bytes: readFileSync(join(opusDir, "part1.ogg")), offset: 1000 },
    ],
  });
  allowRecording();
  const across = (await f.run({ startMs: 750, endMs: 1250, clipOnly: true })) as { path: string };
  expect(readFileSync(join(f.dir, across.path)).length).toBe(16044);
  const tail = (await f.run({ startMs: 1500, endMs: 2000, clipOnly: true })) as { path: string };
  expect(readFileSync(join(f.dir, tail.path)).length).toBe(16044);
});

test.runIf(hasFfmpeg)("clamps speech timings that slightly overshoot clip end within STT grid tolerance", async () => {
  const f = await fixture();
  allowRecording();
  const range = { startMs: 750, endMs: 1250 };
  f.transcribeAudio.mockResolvedValueOnce({
    segments: [{ index: 1, timeLabel: "0:00", startMs: 100, endMs: 530, text: "Trailing word" }],
  });
  await expect(f.run(range)).resolves.toMatchObject({
    startMs: 750,
    endMs: 1250,
    segments: [{ startMs: 850, endMs: 1250, text: "Trailing word" }],
  });
});

test.runIf(hasFfmpeg)("truly truncated or corrupt recording parts still fail to cut", async () => {
  const fShort = await fixture({ parts: [{ bytes: makeWav(0, 8000), offset: 0 }], durationMs: 1000 });
  allowRecording();
  await expect(fShort.run({ startMs: 0, endMs: 1000, clipOnly: true })).rejects.toThrow(/Cannot cut a complete clip/);
  await expect(fShort.run({ startMs: 600, endMs: 1000, clipOnly: true })).rejects.toThrow(/Cannot cut a complete clip/);
  const fCorrupt = await fixture({ parts: [{ bytes: Buffer.from("not-valid-audio-data"), offset: 0 }], durationMs: 1000 });
  await expect(fCorrupt.run({ startMs: 0, endMs: 500, clipOnly: true })).rejects.toThrow(/Cannot cut a complete clip/);
});
