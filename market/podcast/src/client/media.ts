// Reading and writing audio files on the page, with Mediabunny (MPL-2.0): files of any common format decoded to
// mono a piece at a time, and episodes encoded to MP3 or M4A. WAV is read by `parseWavBytes` (it keeps a recorder's
// markers) and written by `encodeWav`. Nothing here leaves the device.
//
// Mediabunny's own MP3 and AAC encoders (1.6 MB of script) are loaded the first time an episode is written in a
// format the browser cannot encode itself, not with the app: the page's build keeps them under assets/ondemand/, which
// a device fetches, and its service worker keeps, only once asked for (apps/web vite.config.ts, public/sw.js).

import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  BufferSource,
  BufferTarget,
  canEncodeAudio,
  Input,
  Mp3OutputFormat,
  Mp4OutputFormat,
  Output,
} from "mediabunny";
import type { ExportFormat } from "../model.ts";
import { bitrateOf, computePeaks, type DecodedSound, decodeWithBrowser, encodeWav, type FileTags, id3Tag, parseWavBytes } from "./audio.ts";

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
    if (!track) throw new Error("这个文件里没有声音");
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
    if (end === 0) throw new Error("读不出这个音频文件");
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
  // Asked with the episode's own settings: a browser may encode AAC in general but not at this rate and bitrate.
  const settings = { numberOfChannels: stereo ? 2 : 1, sampleRate: rate, bitrate: bitrateOf(stereo) };
  if (!(await canEncodeAudio(codec, settings))) {
    if (codec === "mp3") (await import("@mediabunny/mp3-encoder")).registerMp3Encoder();
    else (await import("@mediabunny/aac-encoder")).registerAacEncoder();
  }
  const output = new Output({
    format: format === "mp3" ? new Mp3OutputFormat() : new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const source = new AudioSampleSource({ codec, bitrate: bitrateOf(stereo) });
  output.addAudioTrack(source);
  // M4A keeps its title and cover in its own boxes; an MP3's ID3 tag, chapters too, is put in front below.
  if (format === "m4a" && (tags.title || tags.cover)) {
    output.setMetadataTags({
      ...(tags.title ? { title: tags.title } : {}),
      ...(tags.cover ? { images: [{ data: tags.cover.bytes, mimeType: tags.cover.mime, kind: "coverFront" as const }] } : {}),
    });
  }
  await output.start();
  const channels = stereo ? 2 : 1;
  const step = rate;
  for (let at = 0; at < samples.length; at += step) {
    const piece = samples.subarray(at, Math.min(samples.length, at + step));
    const data = new Float32Array(piece.length * channels);
    for (let c = 0; c < channels; c++) data.set(piece, c * piece.length);
    const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: channels, sampleRate: rate, timestamp: at / rate });
    await source.add(sample);
    sample.close();
    progress(Math.min(1, (at + piece.length) / samples.length));
  }
  source.close();
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error("导出失败");
  const body = new Uint8Array(buffer);
  if (format === "m4a") return { bytes: body, mime: MIME.m4a, ext: "m4a" };
  const tag = id3Tag(tags);
  const bytes = new Uint8Array(tag.length + body.length);
  bytes.set(tag, 0);
  bytes.set(body, tag.length);
  return { bytes, mime: MIME.mp3, ext: "mp3" };
}
