// Sound on the page, for `@pol-market/podcast`'s interface plugin: reading
// files (WAV markers included), lining tracks up, measuring and setting
// loudness (ITU-R BS.1770), writing WAV and ID3 tags, and recording from a
// microphone. Pure functions except `decodeWithBrowser` (the browser's decoder,
// for a browser that cannot decode with WebCodecs) and the recorder (the
// microphone). Nothing here leaves the device.

import { cell, type Source } from "@pol/app-kit";
import { utf8 } from "@pol/zu";

export interface AudioInputInfo {
  readonly deviceId: string;
  readonly label: string;
}

export interface DecodedSound {
  readonly sampleRate: number;
  readonly samples: Float32Array;
  readonly durationMs: number;
  readonly peaks: readonly number[];
  readonly cues: readonly { readonly atMs: number; readonly label: string }[];
}

export interface LiveRecorderState {
  readonly active: boolean;
  readonly elapsedMs: number;
  readonly levelDb: number;
  readonly marks: readonly number[];
}

const ASCII = new TextDecoder("ascii");
const UTF8_DEC = new TextDecoder("utf-8");

function fourCC(view: DataView, offset: number): string {
  if (offset + 4 > view.byteLength) return "";
  return ASCII.decode(new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

/**
 * Reads a RIFF WAV file directly (mono sum), with the markers a recorder wrote
 * into its `cue ` and `LIST/adtl/labl` chunks (Zoom, Tascam, TP-7 and others).
 */
export function parseWavBytes(bytes: Uint8Array): DecodedSound | undefined {
  if (bytes.byteLength < 44) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (fourCC(view, 0) !== "RIFF" || fourCC(view, 8) !== "WAVE") return undefined;
  let channels = 1;
  let sampleRate = 48_000;
  let bits = 16;
  let format = 1;
  let dataOffset = -1;
  let dataSize = 0;
  const cuePos = new Map<number, number>();
  const cueLabel = new Map<number, string>();
  let pos = 12;
  while (pos + 8 <= view.byteLength) {
    const id = fourCC(view, pos);
    const size = view.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === "data") {
      dataOffset = body;
      dataSize = Math.min(size, view.byteLength - body);
    } else if (body + size > view.byteLength) {
      break;
    } else if (id === "fmt " && size >= 16) {
      format = view.getUint16(body, true);
      channels = Math.max(1, view.getUint16(body + 2, true));
      sampleRate = Math.max(8000, view.getUint32(body + 4, true));
      bits = view.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
    } else if (id === "cue " && size >= 4) {
      const count = view.getUint32(body, true);
      for (let i = 0; i < count; i++) {
        const at = body + 4 + i * 24;
        if (at + 24 > body + size) break;
        cuePos.set(view.getUint32(at, true), view.getUint32(at + 20, true));
      }
    } else if (id === "LIST" && size >= 4 && fourCC(view, body) === "adtl") {
      let sub = body + 4;
      const end = body + size;
      while (sub + 8 <= end) {
        const subId = fourCC(view, sub);
        const subSize = view.getUint32(sub + 4, true);
        if (subId === "labl" && subSize >= 4 && sub + 8 + subSize <= end) {
          const raw = new Uint8Array(view.buffer, view.byteOffset + sub + 12, subSize - 4);
          const zero = raw.indexOf(0);
          cueLabel.set(view.getUint32(sub + 8, true), UTF8_DEC.decode(zero >= 0 ? raw.subarray(0, zero) : raw).trim());
        }
        sub += 8 + subSize + (subSize % 2);
      }
    }
    pos = body + size + (size % 2);
  }
  if (dataOffset < 0 || dataSize <= 0) return undefined;
  if (!(format === 1 || format === 3)) return undefined;
  const width = Math.max(1, bits >> 3);
  const frame = width * channels;
  const frames = Math.floor(dataSize / frame);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch++) {
      const off = dataOffset + i * frame + ch * width;
      let v = 0;
      if (format === 3 && bits === 32) v = view.getFloat32(off, true);
      else if (bits === 16) v = view.getInt16(off, true) / 32768;
      else if (bits === 24) v = ((view.getInt8(off + 2) << 16) | (view.getUint8(off + 1) << 8) | view.getUint8(off)) / 8_388_608;
      else if (bits === 32) v = view.getInt32(off, true) / 2_147_483_648;
      else if (bits === 8) v = (view.getUint8(off) - 128) / 128;
      sum += v;
    }
    mono[i] = sum / channels;
  }
  const cues = [...cuePos.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([id, at]) => ({ atMs: Math.round((at / sampleRate) * 1000), label: cueLabel.get(id) ?? "" }));
  return { sampleRate, samples: mono, durationMs: Math.round((frames / sampleRate) * 1000), peaks: computePeaks(mono, 240), cues };
}

/** `bins` peak values from 0 to 100. */
export function computePeaks(samples: Float32Array, bins = 240): number[] {
  if (samples.length === 0 || bins <= 0) return [];
  const count = Math.min(bins, samples.length);
  const step = samples.length / count;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(samples.length, Math.floor((i + 1) * step));
    let max = 0;
    for (let j = start; j < end; j++) {
      const a = Math.abs(samples[j] ?? 0);
      if (a > max) max = a;
    }
    out.push(Math.min(100, Math.round(max * 100)));
  }
  return out;
}

/** Decodes a whole file at once with the browser's own decoder, as mono: for a browser without WebCodecs. */
export async function decodeWithBrowser(bytes: Uint8Array): Promise<DecodedSound> {
  const Ctor = globalThis.AudioContext;
  if (typeof Ctor !== "function") throw new Error("这个浏览器不能读这种音频");
  const ctx = new Ctor();
  try {
    const copy = bytes.slice();
    const buf = await ctx.decodeAudioData(copy.buffer).catch(() => {
      throw new Error("读不出这个音频文件");
    });
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const data = buf.getChannelData(c);
      for (let i = 0; i < buf.length; i++) mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / buf.numberOfChannels;
    }
    return {
      sampleRate: buf.sampleRate,
      samples: mono,
      durationMs: Math.round(buf.duration * 1000),
      peaks: computePeaks(mono, 240),
      cues: [],
    };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/** Linear resampling of mono sound. */
export function resampleMono(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to || samples.length === 0) return samples;
  const ratio = from / to;
  const out = new Float32Array(Math.max(1, Math.round(samples.length / ratio)));
  for (let i = 0; i < out.length; i++) {
    const p = i * ratio;
    const i0 = Math.floor(p);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const f = p - i0;
    out[i] = (samples[i0] ?? 0) * (1 - f) + (samples[i1] ?? 0) * f;
  }
  return out;
}

/**
 * How far `target` starts after `reference`, in ms, from the cross-correlation
 * of their 5 ms energy envelopes over the first two minutes (within ±10 s).
 */
export function alignOffsetMs(reference: DecodedSound, target: DecodedSound, maxLagMs = 10_000): number {
  const rate = 200;
  const envelope = (x: DecodedSound): Float32Array => {
    const hop = Math.max(1, Math.floor(x.sampleRate / rate));
    const n = Math.floor(Math.min(x.samples.length, x.sampleRate * 120) / hop);
    const env = new Float32Array(n);
    let mean = 0;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let j = 0; j < hop; j++) sum += Math.abs(x.samples[i * hop + j] ?? 0);
      env[i] = sum / hop;
      mean += env[i] ?? 0;
    }
    mean /= Math.max(1, n);
    for (let i = 0; i < n; i++) env[i] = (env[i] ?? 0) - mean;
    return env;
  };
  const a = envelope(reference);
  const b = envelope(target);
  if (a.length < 10 || b.length < 10) return 0;
  const maxLag = Math.floor((maxLagMs / 1000) * rate);
  let best = 0;
  let bestScore = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let dot = 0;
    for (let i = Math.max(0, lag); i < a.length && i - lag < b.length; i++) dot += (a[i] ?? 0) * (b[i - lag] ?? 0);
    if (dot > bestScore) {
      bestScore = dot;
      best = lag;
    }
  }
  return Math.round((best / rate) * 1000);
}

// ---------------------------------------------------------------- loudness (ITU-R BS.1770-4)

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * The two K-weighting filters of BS.1770 at any sample rate, by the bilinear
 * transform the standard's 48 kHz coefficients come from (at 48 kHz these give
 * its table exactly: b 1.53512486, -2.69169619, 1.19839281; a -1.69065929, 0.73248077).
 */
function kWeighting(rate: number): [Biquad, Biquad] {
  const shelf = (() => {
    const G = 3.999843853973347;
    const Q = 0.7071752369554196;
    const fc = 1681.974450955533;
    const Vh = 10 ** (G / 20);
    const Vb = Vh ** 0.4996667741545416;
    const K = Math.tan((Math.PI * fc) / rate);
    const a0 = 1 + K / Q + K * K;
    return {
      b0: (Vh + (Vb * K) / Q + K * K) / a0,
      b1: (2 * (K * K - Vh)) / a0,
      b2: (Vh - (Vb * K) / Q + K * K) / a0,
      a1: (2 * (K * K - 1)) / a0,
      a2: (1 - K / Q + K * K) / a0,
    };
  })();
  const high = (() => {
    const Q = 0.5003270373238773;
    const fc = 38.13547087602444;
    const K = Math.tan((Math.PI * fc) / rate);
    const a0 = 1 + K / Q + K * K;
    return { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  })();
  return [shelf, high];
}

function filter(input: Float32Array, f: Biquad): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i] ?? 0;
    const y = f.b0 * x + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/** Gated integrated loudness of mono sound in LUFS; -70 for silence. */
export function integratedLufs(samples: Float32Array, rate: number): number {
  const [shelf, high] = kWeighting(rate);
  const k = filter(filter(samples, shelf), high);
  const block = Math.floor(rate * 0.4);
  const hop = Math.floor(rate * 0.1);
  if (k.length < block) {
    let sum = 0;
    for (let i = 0; i < k.length; i++) sum += (k[i] ?? 0) ** 2;
    const ms = sum / Math.max(1, k.length);
    return ms <= 1e-10 ? -70 : -0.691 + 10 * Math.log10(ms);
  }
  // Running sums of squares over 100 ms steps, four of them to a 400 ms block.
  const steps: number[] = [];
  for (let s = 0; s + hop <= k.length; s += hop) {
    let sum = 0;
    for (let i = s; i < s + hop; i++) sum += (k[i] ?? 0) ** 2;
    steps.push(sum);
  }
  const blocks: number[] = [];
  for (let i = 0; i + 4 <= steps.length; i++) {
    blocks.push(((steps[i] ?? 0) + (steps[i + 1] ?? 0) + (steps[i + 2] ?? 0) + (steps[i + 3] ?? 0)) / (hop * 4));
  }
  const loud = (ms: number): number => -0.691 + 10 * Math.log10(Math.max(1e-12, ms));
  const abs = blocks.filter((ms) => loud(ms) > -70);
  if (abs.length === 0) return -70;
  const rel = loud(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((ms) => loud(ms) > rel);
  return loud(gated.reduce((a, b) => a + b, 0) / Math.max(1, gated.length));
}

/** The highest true peak in dBTP, estimated by 4× oversampling (BS.1770-4 annex 2). */
export function truePeakDb(samples: Float32Array): number {
  const taps = 8;
  const phases = 4;
  const kernel: number[][] = [];
  for (let p = 0; p < phases; p++) {
    const row: number[] = [];
    for (let t = -taps; t < taps; t++) {
      const x = t - p / phases;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const w = 0.5 * (1 + Math.cos((Math.PI * x) / taps));
      row.push(sinc * w);
    }
    kernel.push(row);
  }
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.abs(samples[i] ?? 0);
    if (s > peak) peak = s;
    // Only around loud samples is an inter-sample peak worth looking for.
    if (s < peak * 0.7) continue;
    for (let p = 1; p < phases; p++) {
      let v = 0;
      const row = kernel[p] as number[];
      for (let t = -taps; t < taps; t++) v += (samples[i + t + 1] ?? 0) * (row[t + taps] ?? 0);
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
  }
  return peak <= 1e-9 ? -120 : 20 * Math.log10(peak);
}

/**
 * Brings sound to `targetLufs` and keeps its peaks under `ceilingDb` with a
 * look-ahead limiter. Works in place; returns what it measured before.
 */
export function master(samples: Float32Array, rate: number, targetLufs: number, ceilingDb = -1): { before: number } {
  const before = integratedLufs(samples, rate);
  if (before <= -69) return { before };
  const gain = 10 ** (Math.max(-30, Math.min(30, targetLufs - before)) / 20);
  for (let i = 0; i < samples.length; i++) samples[i] = (samples[i] ?? 0) * gain;
  // Sample peaks kept 0.5 dB under the ceiling leave room for the peaks between samples.
  const limit = 10 ** ((ceilingDb - 0.5) / 20);
  const look = Math.max(1, Math.floor(rate * 0.005));
  const release = Math.exp(-1 / (rate * 0.08));
  const n = samples.length;
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(samples[i] ?? 0);
    need[i] = a > limit ? limit / a : 1;
  }
  // The smallest gain needed from here to `look` samples ahead (a sliding minimum).
  const gain2 = new Float32Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let i = n - 1; i >= 0; i--) {
    while (tail > head && (need[queue[tail - 1] ?? 0] ?? 1) >= (need[i] ?? 1)) tail--;
    queue[tail++] = i;
    while ((queue[head] ?? 0) > i + look) head++;
    gain2[i] = need[queue[head] ?? i] ?? 1;
  }
  // Gain falls in a straight line over the look-ahead before a peak, then recovers slowly after it.
  const step = 1 / look;
  for (let i = n - 2; i >= 0; i--) gain2[i] = Math.min(gain2[i] ?? 1, (gain2[i + 1] ?? 1) + step);
  let g = 1;
  for (let i = 0; i < n; i++) {
    g = Math.min(gain2[i] ?? 1, 1 - (1 - g) * release);
    samples[i] = (samples[i] ?? 0) * g;
  }
  return { before };
}

// ---------------------------------------------------------------- what a file holds

/** The bitrate an MP3 or M4A episode is encoded at: speech in mono needs less than the same sound on two channels. */
export const bitrateOf = (stereo: boolean): number => (stereo ? 128_000 : 96_000);

/** What an exported file says about itself: its title, its cover, its chapters. */
export interface FileTags {
  readonly title?: string;
  readonly cover?: { readonly bytes: Uint8Array; readonly mime: string };
  readonly chapters: readonly { readonly atMs: number; readonly title: string }[];
  readonly totalMs: number;
}

const frameOf = (id: string, payload: Uint8Array): Uint8Array => {
  const out = new Uint8Array(10 + payload.length);
  out.set(utf8(id), 0);
  new DataView(out.buffer).setUint32(4, payload.length, false);
  out.set(payload, 10);
  return out;
};

/** A text frame: ID3v2.3 has no UTF-8, so UTF-16 with a byte order mark. */
function textFrame(id: string, text: string): Uint8Array {
  const body = new Uint8Array(3 + text.length * 2);
  body[0] = 0x01;
  body[1] = 0xff;
  body[2] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    body[3 + i * 2] = c & 0xff;
    body[4 + i * 2] = c >> 8;
  }
  return frameOf(id, body);
}

/** The front cover: `APIC` with Latin-1 text, the MIME type, picture type 3 and no description. */
function pictureFrame(cover: { readonly bytes: Uint8Array; readonly mime: string }): Uint8Array {
  const mime = utf8(cover.mime);
  const body = new Uint8Array(1 + mime.length + 1 + 1 + 1 + cover.bytes.length);
  body.set(mime, 1);
  body[2 + mime.length] = 0x03;
  body.set(cover.bytes, 4 + mime.length);
  return frameOf("APIC", body);
}

/**
 * An ID3v2.3 tag as podcast players read it: `TIT2`, `APIC`, and a `CTOC` with one `CHAP` per chapter. Empty when
 * there is nothing to say.
 */
export function id3Tag(tags: FileTags): Uint8Array {
  const frames: Uint8Array[] = [];
  if (tags.title) frames.push(textFrame("TIT2", tags.title));
  if (tags.cover) frames.push(pictureFrame(tags.cover));
  const sorted = [...tags.chapters].sort((a, b) => a.atMs - b.atMs);
  if (sorted.length > 0) {
    const ids = sorted.map((_, i) => utf8(`chp${i}\0`));
    const toc = utf8("toc\0");
    const ctoc = new Uint8Array(toc.length + 2 + ids.reduce((n, b) => n + b.length, 0));
    ctoc.set(toc, 0);
    ctoc[toc.length] = 0x03;
    ctoc[toc.length + 1] = sorted.length & 0xff;
    let at = toc.length + 2;
    for (const b of ids) {
      ctoc.set(b, at);
      at += b.length;
    }
    frames.push(frameOf("CTOC", ctoc));
    sorted.forEach((ch, i) => {
      const id = ids[i] ?? utf8("\0");
      const next = sorted[i + 1]?.atMs ?? Math.max(ch.atMs + 1000, tags.totalMs);
      const title = textFrame("TIT2", ch.title);
      const payload = new Uint8Array(id.length + 16 + title.length);
      payload.set(id, 0);
      const dv = new DataView(payload.buffer, id.length, 16);
      dv.setUint32(0, Math.max(0, Math.round(ch.atMs)), false);
      dv.setUint32(4, Math.max(Math.round(ch.atMs), Math.round(next)), false);
      dv.setUint32(8, 0xffffffff, false);
      dv.setUint32(12, 0xffffffff, false);
      payload.set(title, id.length + 16);
      frames.push(frameOf("CHAP", payload));
    });
  }
  if (frames.length === 0) return new Uint8Array(0);
  const bodyLen = frames.reduce((n, f) => n + f.length, 0);
  const tag = new Uint8Array(10 + bodyLen);
  tag.set(utf8("ID3"), 0);
  tag[3] = 3;
  tag[6] = (bodyLen >> 21) & 0x7f;
  tag[7] = (bodyLen >> 14) & 0x7f;
  tag[8] = (bodyLen >> 7) & 0x7f;
  tag[9] = bodyLen & 0x7f;
  let off = 10;
  for (const f of frames) {
    tag.set(f, off);
    off += f.length;
  }
  return tag;
}

/** 16-bit PCM WAV, mono or the same sound on both channels, with an optional `id3 ` chunk. */
export function encodeWav(
  samples: Float32Array,
  rate: number,
  stereo: boolean,
  id3: Uint8Array = new Uint8Array(0),
): Uint8Array<ArrayBuffer> {
  const channels = stereo ? 2 : 1;
  const data = samples.length * 2 * channels;
  const tail = id3.length > 0 ? 8 + id3.length + (id3.length % 2) : 0;
  const total = 44 + data + tail;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(utf8("RIFF"), 0);
  view.setUint32(4, total - 8, true);
  out.set(utf8("WAVE"), 8);
  out.set(utf8("fmt "), 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2 * channels, true);
  view.setUint16(32, 2 * channels, true);
  view.setUint16(34, 16, true);
  out.set(utf8("data"), 36);
  view.setUint32(40, data, true);
  let p = 44;
  for (let i = 0; i < samples.length; i++) {
    const c = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const v = c < 0 ? c * 0x8000 : c * 0x7fff;
    for (let ch = 0; ch < channels; ch++) {
      view.setInt16(p, v, true);
      p += 2;
    }
  }
  if (id3.length > 0) {
    out.set(utf8("id3 "), p);
    view.setUint32(p + 4, id3.length, true);
    out.set(id3, p + 8);
  }
  return out;
}

// ---------------------------------------------------------------- microphone

export async function listInputs(): Promise<readonly AudioInputInfo[]> {
  const md = globalThis.navigator?.mediaDevices;
  if (!md?.enumerateDevices) return [];
  try {
    const list = await md.enumerateDevices();
    return list.filter((d) => d.kind === "audioinput" && d.deviceId).map((d) => ({ deviceId: d.deviceId, label: d.label }));
  } catch {
    return [];
  }
}

/**
 * Records one track from a microphone, with the browser's echo cancelling,
 * noise suppression and gain control off (they colour speech), and the screen
 * kept on while it records.
 */
export function createRecorder() {
  const state = cell<LiveRecorderState>({ active: false, elapsedMs: 0, levelDb: -60, marks: [] });
  let media: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let audio: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let wake: { release(): Promise<void> } | null = null;
  let chunks: Blob[] = [];
  let startedAt = 0;

  const cleanup = async (): Promise<void> => {
    if (timer) clearInterval(timer);
    timer = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
    if (audio) await audio.close().catch(() => undefined);
    audio = null;
    if (wake) await wake.release().catch(() => undefined);
    wake = null;
  };

  return {
    state: state as Source<LiveRecorderState>,
    async start(deviceId?: string): Promise<void> {
      const md = globalThis.navigator?.mediaDevices;
      if (!md?.getUserMedia) throw new Error("这个浏览器不能录音");
      chunks = [];
      stream = await md.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const nav = globalThis.navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } };
      if (nav.wakeLock) wake = await nav.wakeLock.request("screen").catch(() => null);
      let analyser: AnalyserNode | null = null;
      const buf = new Float32Array(1024);
      if (typeof globalThis.AudioContext === "function") {
        audio = new AudioContext();
        analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        audio.createMediaStreamSource(stream).connect(analyser);
      }
      const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m));
      media = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 192_000 }) : new MediaRecorder(stream);
      media.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      media.start(1000);
      startedAt = Date.now();
      state.set({ active: true, elapsedMs: 0, levelDb: -60, marks: [] });
      timer = setInterval(() => {
        let db = -60;
        if (analyser) {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          db = Math.max(-60, Math.min(0, Math.round(20 * Math.log10(Math.max(1e-4, Math.sqrt(sum / buf.length))))));
        }
        state.set({ ...state.getSnapshot(), elapsedMs: Date.now() - startedAt, levelDb: db });
      }, 100);
    },
    mark(): void {
      const cur = state.getSnapshot();
      if (cur.active) state.set({ ...cur, marks: [...cur.marks, Date.now() - startedAt] });
    },
    async stop(): Promise<{ bytes: Uint8Array; mime: string; marks: readonly number[] } | undefined> {
      const snap = state.getSnapshot();
      const rec = media;
      media = null;
      if (!rec || !snap.active) {
        await cleanup();
        return undefined;
      }
      const mime = rec.mimeType || "audio/webm";
      const blob = await new Promise<Blob>((resolve) => {
        rec.onstop = () => resolve(new Blob(chunks, { type: mime }));
        rec.stop();
      });
      await cleanup();
      state.set({ active: false, elapsedMs: 0, levelDb: -60, marks: [] });
      return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: mime.split(";")[0] ?? mime, marks: snap.marks };
    },
    dispose(): void {
      media?.stop();
      media = null;
      void cleanup();
    },
  };
}
