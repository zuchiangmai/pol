import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Storage } from "@pol/host";
import { Cid, RAW, toHex } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import * as sources from "../src/recap-sources.ts";
import { AgentStore } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools } from "../src/tools.ts";
import { writingBrief } from "../src/writing-skill.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const transcript = { id: "a".repeat(32), event: "talk", from: ["talk"], pictures: [], transcript: "captions", durationMs: 3000 };
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
async function fixture() {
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
  const recordingParts = [0, 1, 2].map((n) => {
    const wav = Buffer.alloc(32044);
    wav.write("RIFF");
    wav.writeUInt32LE(32036, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(32000, 40);
    for (let i = 0; i < 16000; i++) wav.writeInt16LE(n * 10000 + (i % 10000), 44 + 2 * i);
    const cid = Cid.of(RAW, wav);
    const path = join(dir, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, wav);
    return { cid: cid.toString(), offset: n * 1000 };
  });
  const source = { ...transcript, recordingParts };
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
  expect(writingBrief(f.source, "zh-Hans")).toContain("pol_transcribe_audio");
  expect(writingBrief(transcript, "zh-Hans")).not.toContain("pol_transcribe_audio");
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
    .mockResolvedValueOnce({ segments: [{ index: 1, timeLabel: "0:00", startMs: 10, endMs: 501, text: "outside" }] });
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
