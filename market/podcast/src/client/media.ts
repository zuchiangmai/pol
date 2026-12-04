import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferSource,
  BufferTarget,
  Conversion,
  canEncodeAudio,
  Input,
  Mp3OutputFormat,
  Mp4OutputFormat,
  Output,
} from "mediabunny";
import type { ExportFormat, SttChunkInput } from "../model.ts";
import {
  bitrateOf,
  computePeaks,
  type DecodedSound,
  decodeWithBrowser,
  encodeWav,
  type FileTags,
  id3Tag,
  parseWavBytes,
  resampleMono,
} from "./audio.ts";
import { readFileBytes } from "./browser.ts";

const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|avi|webm)$/i;
const STT_RATE = 16_000;
const STT_BITRATE = 24_000;
const STT_CHUNK_MS = 20 * 60_000;

interface ImportedSound {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly durationMs: number;
  readonly peaks: readonly number[];
  readonly cues: readonly { readonly atMs: number; readonly label: string }[];
  readonly extractedFromVideo: boolean;
  readonly sampleRate: number;
  readonly alignSamples: Float32Array;
}

/** True when a picked file is a video container whose primary audio track should be extracted. */
export function isVideoFile(file: { readonly name: string; readonly type: string }): boolean {
  if (file.type.startsWith("audio/")) return false;
  if (file.type.startsWith("video/")) return true;
  return VIDEO_EXT.test(file.name);
}

async function ensureEncoder(codec: "mp3" | "aac", numberOfChannels: number, sampleRate: number, bitrate: number): Promise<void> {
  if (await canEncodeAudio(codec, { numberOfChannels, sampleRate, bitrate })) return;
  if (codec === "mp3") (await import("@mediabunny/mp3-encoder")).registerMp3Encoder();
  else (await import("@mediabunny/aac-encoder")).registerAacEncoder();
}

async function feedSamples(
  source: AudioSampleSource,
  samples: Float32Array,
  channels: number,
  rate: number,
  onProgress: (share: number) => void = () => undefined,
): Promise<void> {
  for (let at = 0; at < samples.length; at += rate) {
    const piece = samples.subarray(at, Math.min(samples.length, at + rate));
    const data = new Float32Array(piece.length * channels);
    for (let c = 0; c < channels; c++) data.set(piece, c * piece.length);
    const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: channels, sampleRate: rate, timestamp: at / rate });
    await source.add(sample);
    sample.close();
    onProgress(Math.min(1, (at + piece.length) / samples.length));
  }
}

async function extractVideoSound(file: File, onProgress: (share: number) => void): Promise<ImportedSound> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const audioTrack = await input.getPrimaryAudioTrack();
    if (!audioTrack) throw new Error("This video has no audio track.");

    const rate = 44_100;
    const bitrate = 96_000;
    await ensureEncoder("mp3", 1, rate, bitrate);

    const totalSec = Math.max(0.001, await input.computeDuration().catch(() => 0));
    const peakBins = new Float32Array(240);
    const alignRate = 2000;
    const alignBuf = new Float32Array(alignRate * 120);
    let alignEnd = 0;
    let maxEndSec = 0;
    let plane = new Float32Array(0);

    const output = new Output({ format: new Mp3OutputFormat(), target: new BufferTarget() });
    const conversion = await Conversion.init({
      input,
      output,
      tracks: "primary",
      showWarnings: false,
      video: { discard: true },
      audio: {
        codec: "mp3",
        numberOfChannels: 1,
        sampleRate: rate,
        bitrate,
        forceTranscode: true,
        process: (sample) => {
          const frames = sample.numberOfFrames;
          if (frames > 0) {
            if (plane.length < frames) plane = new Float32Array(frames);
            sample.copyTo(plane, { planeIndex: 0, format: "f32-planar" });
            const startSec = Math.max(0, sample.timestamp);
            const durSec = frames / sample.sampleRate;
            maxEndSec = Math.max(maxEndSec, startSec + durSec);

            for (let i = 0; i < frames; i++) {
              const t = startSec + i / sample.sampleRate;
              const bin = Math.min(239, Math.max(0, Math.floor((t / totalSec) * 240)));
              const a = Math.abs(plane[i] ?? 0);
              if (a > (peakBins[bin] ?? 0)) peakBins[bin] = a;
            }

            if (startSec < 120) {
              const outStart = Math.floor(startSec * alignRate);
              const outCount = Math.min(alignBuf.length - outStart, Math.round(durSec * alignRate));
              for (let k = 0; k < outCount; k++) {
                const srcIdx = Math.min(frames - 1, Math.floor((k / Math.max(1, outCount)) * frames));
                alignBuf[outStart + k] = plane[srcIdx] ?? 0;
              }
              alignEnd = Math.max(alignEnd, outStart + outCount);
            }
          }
          return sample;
        },
      },
    });

    if (!conversion.isValid) {
      const reasons = conversion.discardedTracks.map((t) => t.reason);
      if (reasons.includes("undecodable_source_codec") || reasons.includes("unknown_source_codec")) {
        throw new Error("Couldn’t decode the audio format in this video.");
      }
      throw new Error("Couldn’t extract the audio track.");
    }

    conversion.onProgress = (p) => onProgress(Math.max(0, Math.min(1, p)));
    await conversion.execute();
    onProgress(1);

    const buffer = output.target.buffer;
    if (!buffer || buffer.byteLength === 0) throw new Error("Couldn’t extract the audio track.");
    const durationMs = maxEndSec > 0 ? Math.round(maxEndSec * 1000) : Math.round(totalSec * 1000);
    return {
      name: file.name,
      bytes: new Uint8Array(buffer),
      mime: "audio/mpeg",
      durationMs,
      peaks: Array.from(peakBins, (v) => Math.min(100, Math.round(v * 100))),
      cues: [],
      extractedFromVideo: true,
      sampleRate: alignRate,
      alignSamples: alignBuf.subarray(0, alignEnd),
    };
  } finally {
    input.dispose();
  }
}

/**
 * Imports an audio file directly or extracts the primary audio track from a video container
 * using Mediabunny `BlobSource` streaming without reading the full video into memory.
 */
export async function importSoundFile(file: File, onProgress: (share: number) => void = () => undefined): Promise<ImportedSound> {
  if (isVideoFile(file)) return extractVideoSound(file, onProgress);
  const { bytes, mime, name } = await readFileBytes(file);
  const decoded = await decodeSound(bytes);
  onProgress(1);
  return {
    name,
    bytes,
    mime: mime.startsWith("audio/") ? mime : "audio/wav",
    durationMs: decoded.durationMs,
    peaks: decoded.peaks,
    cues: decoded.cues,
    extractedFromVideo: false,
    sampleRate: decoded.sampleRate,
    alignSamples: decoded.samples.subarray(0, decoded.sampleRate * 120),
  };
}

/**
 * Compresses speech audio to lightweight 16 kHz 24 kbps mono MP3 chunks capped at `chunkMs`
 * (~3.6 MB per 20 minutes) so each `svc.stt` call fits within the host's request limit.
 */
export async function compressForStt(
  samples: Float32Array,
  rate: number,
  session: string,
  options: { readonly chunkMs?: number } = {},
  onProgress: (share: number) => void = () => undefined,
): Promise<SttChunkInput[]> {
  if (samples.length === 0) return [];
  await ensureEncoder("mp3", 1, STT_RATE, STT_BITRATE);
  const chunkMs = Math.max(1000, options.chunkMs ?? STT_CHUNK_MS);
  const span = Math.max(1, Math.round((chunkMs / 1000) * rate));
  const out: SttChunkInput[] = [];
  const total = Math.ceil(samples.length / span);

  for (let start = 0, idx = 0; start < samples.length; start += span, idx += 1) {
    const end = Math.min(samples.length, start + span);
    const mono16 = resampleMono(samples.subarray(start, end), rate, STT_RATE);
    const output = new Output({ format: new Mp3OutputFormat(), target: new BufferTarget() });
    const source = new AudioSampleSource({ codec: "mp3", bitrate: STT_BITRATE });
    output.addAudioTrack(source);
    await output.start();
    await feedSamples(source, mono16, 1, STT_RATE);
    source.close();
    await output.finalize();
    const buffer = output.target.buffer;
    if (!buffer || buffer.byteLength === 0) throw new Error("Couldn’t compress audio for transcription.");
    out.push({
      session,
      startMs: Math.round((start / rate) * 1000),
      bytes: new Uint8Array(buffer),
      mime: "audio/mpeg",
    });
    onProgress((idx + 1) / total);
  }
  return out;
}

/**
 * Mono, at the file's own rate: WAV read here, anything else decoded one piece at a time, so a stereo file never
 * sits in memory as two channels. A browser without WebCodecs decodes it whole with its own decoder.
 */
export async function decodeSound(bytes: Uint8Array): Promise<DecodedSound> {
  const wav = parseWavBytes(bytes);
  if (wav) return wav;
  const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error("This file has no sound.");
    if (!(await track.canDecode())) return decodeWithBrowser(bytes);
    const rate = track.sampleRate;
    const seconds = await input.computeDuration();
    let mono = new Float32Array(Math.ceil(seconds * rate) + rate);
    let end = 0;
    let plane = new Float32Array(0);
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        const frames = sample.numberOfFrames;
        const at = Math.max(0, Math.round(sample.timestamp * rate));
        if (at + frames > mono.length) {
          const grown = new Float32Array(at + frames + rate);
          grown.set(mono);
          mono = grown;
        }
        if (plane.length < frames) plane = new Float32Array(frames);
        const channels = sample.numberOfChannels;
        for (let c = 0; c < channels; c++) {
          sample.copyTo(plane, { planeIndex: c, format: "f32-planar" });
          for (let i = 0; i < frames; i++) mono[at + i] = (mono[at + i] ?? 0) + (plane[i] ?? 0) / channels;
        }
        end = Math.max(end, at + frames);
      } finally {
        sample.close();
      }
    }
    if (end === 0) throw new Error("Couldn’t read this audio file.");
    const samples = mono.subarray(0, end);
    return { sampleRate: rate, samples, durationMs: Math.round((end / rate) * 1000), peaks: computePeaks(samples, 240), cues: [] };
  } finally {
    input.dispose();
  }
}

const MIME: Readonly<Record<ExportFormat, string>> = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };

/** An episode's file: MP3 with an ID3 tag, M4A with its title and cover, or 16-bit WAV with an `id3 ` chunk. */
export async function encodeEpisode(
  samples: Float32Array,
  rate: number,
  format: ExportFormat,
  stereo: boolean,
  tags: FileTags,
  progress: (share: number) => void = () => undefined,
): Promise<{ bytes: Uint8Array; mime: string; ext: ExportFormat }> {
  if (format === "wav") return { bytes: encodeWav(samples, rate, stereo, id3Tag(tags)), mime: MIME.wav, ext: "wav" };
  const codec = format === "mp3" ? "mp3" : "aac";
  const channels = stereo ? 2 : 1;
  await ensureEncoder(codec, channels, rate, bitrateOf(stereo));
  const output = new Output({
    format: format === "mp3" ? new Mp3OutputFormat() : new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const source = new AudioSampleSource({ codec, bitrate: bitrateOf(stereo) });
  output.addAudioTrack(source);
  if (format === "m4a" && (tags.title || tags.cover)) {
    output.setMetadataTags({
      ...(tags.title ? { title: tags.title } : {}),
      ...(tags.cover ? { images: [{ data: tags.cover.bytes, mimeType: tags.cover.mime, kind: "coverFront" as const }] } : {}),
    });
  }
  await output.start();
  await feedSamples(source, samples, channels, rate, progress);
  source.close();
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("Couldn’t export.");
  const body = new Uint8Array(buffer);
  if (format === "m4a") return { bytes: body, mime: MIME.m4a, ext: "m4a" };
  const tag = id3Tag(tags);
  const bytes = new Uint8Array(tag.length + body.length);
  bytes.set(tag, 0);
  bytes.set(body, tag.length);
  return { bytes, mime: MIME.mp3, ext: "mp3" };
}
