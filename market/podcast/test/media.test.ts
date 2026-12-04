import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSource,
  BufferSource,
  BufferTarget,
  EncodedPacket,
  EncodedVideoPacketSource,
  Input,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
} from "mediabunny";
import { expect, test } from "vitest";
import { compressForStt, encodeEpisode, importSoundFile, isVideoFile } from "../src/client/media.ts";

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

async function makeSyntheticVideo(withAudio: boolean): Promise<Uint8Array> {
  const output = new Output({
    format: withAudio ? new MovOutputFormat({ fastStart: "in-memory" }) : new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const video = new EncodedVideoPacketSource("avc");
  output.addVideoTrack(video);
  const audio = withAudio ? new AudioSampleSource({ codec: "pcm-s16" }) : null;
  if (audio) output.addAudioTrack(audio);

  await output.start();
  const sps = new Uint8Array([0x67, 0x42, 0x00, 0x1e, 0xab, 0x40, 0xf0, 0x28]);
  const pps = new Uint8Array([0x68, 0xce, 0x38, 0x80]);
  const description = new Uint8Array([1, 0x42, 0x00, 0x1e, 0xff, 0xe1, 0, sps.length, ...sps, 1, 0, pps.length, ...pps]);
  const idr = new Uint8Array([0, 0, 0, 4, 0x65, 0x88, 0x84, 0x21]);
  await video.add(new EncodedPacket(idr, "key", 0, 1), {
    decoderConfig: { codec: "avc1.42001e", codedWidth: 64, codedHeight: 64, description },
  });
  await video.add(new EncodedPacket(idr, "key", 1, 1));
  video.close();

  if (audio) {
    const samples = tone(2);
    const step = RATE;
    for (let at = 0; at < samples.length; at += step) {
      const piece = samples.subarray(at, Math.min(samples.length, at + step));
      const data = new Float32Array(piece.length);
      data.set(piece);
      const sample = new AudioSample({
        data,
        format: "f32-planar",
        numberOfChannels: 1,
        sampleRate: RATE,
        timestamp: at / RATE,
      });
      await audio.add(sample);
      sample.close();
    }
    audio.close();
  }

  await output.finalize();
  return new Uint8Array(output.target.buffer ?? new ArrayBuffer(0));
}

function streamingVideoFile(bytes: Uint8Array, name: string, type: string): File {
  const blob = new Blob([bytes.slice()], { type });
  const fake = new File([blob], name, { type });
  Object.defineProperty(fake, "arrayBuffer", {
    value: () => Promise.reject(new Error("arrayBuffer must not be called on video files")),
  });
  return fake;
}

test("importSoundFile streams video via BlobSource without calling arrayBuffer, discards video, and outputs lightweight MP3", async () => {
  expect(isVideoFile({ name: "clip.mp4", type: "video/mp4" })).toBe(true);
  expect(isVideoFile({ name: "clip.mov", type: "" })).toBe(true);
  expect(isVideoFile({ name: "clip.mkv", type: "" })).toBe(true);
  expect(isVideoFile({ name: "voice.webm", type: "audio/webm" })).toBe(false);
  expect(isVideoFile({ name: "song.mp3", type: "audio/mpeg" })).toBe(false);

  const bytes = await makeSyntheticVideo(true);
  const file = streamingVideoFile(bytes, "interview.mov", "video/quicktime");
  const seen: number[] = [];
  const imported = await importSoundFile(file, (p) => seen.push(p));

  expect(imported.extractedFromVideo).toBe(true);
  expect(imported.mime).toBe("audio/mpeg");
  expect(imported.durationMs).toBeGreaterThanOrEqual(1800);
  expect(imported.durationMs).toBeLessThanOrEqual(2400);
  expect(imported.peaks.length).toBe(240);
  expect(Math.max(...imported.peaks)).toBeGreaterThan(5);
  expect(seen.length).toBeGreaterThan(0);

  const check = new Input({ source: new BufferSource(imported.bytes), formats: ALL_FORMATS });
  try {
    expect(await check.getPrimaryVideoTrack()).toBeNull();
    const audioTrack = await check.getPrimaryAudioTrack();
    expect(audioTrack?.codec).toBe("mp3");
    expect(audioTrack?.numberOfChannels).toBe(1);
  } finally {
    check.dispose();
  }
}, 60_000);

test("importSoundFile rejects a video file without an audio track with a clear message", async () => {
  const bytes = await makeSyntheticVideo(false);
  const file = streamingVideoFile(bytes, "silent.mp4", "video/mp4");
  await expect(importSoundFile(file)).rejects.toThrow("This video has no audio track.");
});

test("compressForStt splits audio into lightweight 16 kHz mono MP3 chunks safely under 8 MiB", async () => {
  const progress: number[] = [];
  const chunks = await compressForStt(tone(4.5), RATE, "s1", { chunkMs: 2000 }, (p) => progress.push(p));
  expect(chunks.map((c) => [c.session, c.startMs, c.mime])).toEqual([
    ["s1", 0, "audio/mpeg"],
    ["s1", 2000, "audio/mpeg"],
    ["s1", 4000, "audio/mpeg"],
  ]);
  expect(progress.at(-1)).toBe(1);
  for (const chunk of chunks) {
    expect(chunk.bytes.byteLength).toBeGreaterThan(100);
    expect(chunk.bytes.byteLength).toBeLessThan(6 * 1024 * 1024);
    const check = new Input({ source: new BufferSource(chunk.bytes), formats: ALL_FORMATS });
    try {
      const track = await check.getPrimaryAudioTrack();
      expect(track?.codec).toBe("mp3");
      expect(track?.sampleRate).toBe(16_000);
      expect(track?.numberOfChannels).toBe(1);
    } finally {
      check.dispose();
    }
  }
}, 60_000);
