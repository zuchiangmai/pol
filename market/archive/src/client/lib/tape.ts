import { useCallback, useEffect, useRef, useState } from "react";
import type { Archive, ArchiveModel, ArcTape, ArcTapePart, Block } from "../../model.ts";

export function useRecordingFiles(w: Archive, b: Block | undefined, load: ArchiveModel["loadTapes"]): void {
  const isWorkBlock = b?.kind === "deck" || b?.kind === "recap" || b?.kind === "article";
  const id = !b || b.state === "drop" || !b.may.see ? "" : isWorkBlock ? b.id : b.take;
  const tape = b?.take ? w.tapes.get(b.take) : undefined;
  const retryDeck = isWorkBlock && Boolean(tape?.text && tape.segs.length === 0);
  const revision = JSON.stringify([w.here?.id, w.me, id, isWorkBlock ? b?.revision : "", b?.take, tape?.revision, w.syncing ?? false]);
  const fetched = useRef("");
  useEffect(() => {
    if (!id || !load) {
      fetched.current = "";
      return;
    }
    if (fetched.current === revision) return;
    fetched.current = revision;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void load([id])
      .catch(() => undefined)
      .then(() => {
        if (!active || !retryDeck) return;
        retry = setTimeout(() => {
          if (active) void load([id]).catch(() => undefined);
        }, 1500);
      });
    return () => {
      active = false;
      clearTimeout(retry);
    };
  }, [id, revision, retryDeck, load]);
}

type T = (s: string, v?: Record<string, unknown>) => string;

const AUDIO_EXT_BY_MIME: Readonly<Record<string, string>> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
};

function audioExt(mime: string): string {
  const clean = (mime.split(";")[0] ?? "").trim().toLowerCase();
  const mapped = AUDIO_EXT_BY_MIME[clean];
  if (mapped) return mapped;
  const sub = clean.startsWith("audio/") ? clean.slice(6).replace(/^x-/, "") : "";
  return /^[a-z0-9]{2,5}$/.test(sub) ? sub : "webm";
}

export function audioFormatLabel(mime: string): string {
  return audioExt(mime).toUpperCase();
}

export function isOggOpusMime(mime: string | undefined): boolean {
  if (!mime) return false;
  const clean = (mime.split(";")[0] ?? "").trim().toLowerCase();
  return clean === "audio/ogg" || clean === "audio/opus";
}

export function canPlayOggOpus(): boolean {
  if (typeof HTMLAudioElement === "undefined" || typeof Audio !== "function") return false;
  try {
    return new Audio().canPlayType('audio/ogg; codecs="opus"') !== "";
  } catch {
    return false;
  }
}

export function usePlayableAudioUrl(rawUrl: string | undefined, mime: string | undefined): string | undefined {
  const needsFallback = Boolean(rawUrl && isOggOpusMime(mime) && !canPlayOggOpus());
  const [fallbackUrl, setFallbackUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!needsFallback || !rawUrl) {
      setFallbackUrl(undefined);
      return undefined;
    }
    let cancelled = false;
    let objectUrl: string | undefined;
    const convert = async (): Promise<void> => {
      if (typeof AudioContext === "undefined" || typeof fetch !== "function" || typeof URL.createObjectURL !== "function") {
        setFallbackUrl(undefined);
        return;
      }
      const ctx = new AudioContext();
      try {
        const res = await fetch(rawUrl);
        if (!res.ok || cancelled) return;
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        const decoded = await ctx.decodeAudioData(buf);
        if (cancelled) return;
        const channels: Float32Array[] = [];
        for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
          channels.push(decoded.getChannelData(ch));
        }
        const wavBytes = encodeWav16(channels, decoded.sampleRate);
        objectUrl = URL.createObjectURL(new Blob([wavBytes.slice()], { type: "audio/wav" }));
        if (!cancelled) setFallbackUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      } catch {
        if (!cancelled) setFallbackUrl(undefined);
      } finally {
        void ctx.close().catch(() => undefined);
      }
    };
    void convert();
    return () => {
      cancelled = true;
      if (objectUrl && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [needsFallback, rawUrl]);

  return needsFallback ? fallbackUrl : rawUrl;
}

export function cleanDownloadStem(raw: string, fallback: string): string {
  let sanitized = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    sanitized += code <= 0x1f || '\\/:*?"<>|'.includes(ch) ? "-" : ch;
  }
  const collapsed = sanitized
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 96)
    .trim();
  return collapsed || fallback;
}

export function audioPartFileName(title: string, part: ArcTapePart, totalParts: number, index: number): string {
  const stem = cleanDownloadStem(title, "recording");
  const ext = audioExt(part.mime);
  return totalParts > 1 ? `${stem}-part-${index + 1}.${ext}` : `${stem}.${ext}`;
}

export function transcriptFileName(title: string): string {
  return `${cleanDownloadStem(title, "transcript")}.txt`;
}

export const speaker = (tp: ArcTape, sp: string, t: T): string => (sp ? (tp.names.get(sp) ?? t("Speaker {sp}", { sp })) : "");

function locate(tp: ArcTape, ms: number): { readonly part: ArcTapePart; readonly at: number } | null {
  for (const p of tp.parts) if (ms < p.t0 + p.dur) return { part: p, at: Math.max(0, ms - p.t0) };
  const last = tp.parts[tp.parts.length - 1];
  return last ? { part: last, at: last.dur } : null;
}

export function useRecordingPosition(tp: ArcTape | undefined, momentMs: number | undefined) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const after = useRef<{ at: number; play: boolean } | null>(null);
  const [n, setN] = useState(() => (tp && momentMs !== undefined ? locate(tp, momentMs)?.part.n : undefined));
  const [cur, setCur] = useState(momentMs ?? 0);
  const part = tp?.parts.find((p) => p.n === n) ?? tp?.parts[0];
  const seek = useCallback(
    (ms: number, play = true): void => {
      setCur(ms);
      const hit = tp && locate(tp, ms);
      if (!hit) return;
      const el = audio.current;
      if (hit.part.n !== part?.n || !el || (!play && el.readyState < 1)) {
        after.current = { at: hit.at, play };
        setN(hit.part.n);
        return;
      }
      after.current = null;
      el.currentTime = hit.at / 1000;
      if (play) el.play().catch(() => {});
    },
    [tp, part],
  );
  const applied = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (momentMs === undefined) {
      applied.current = undefined;
      return;
    }
    if (applied.current === momentMs) return;
    seek(momentMs, false);
    if (part) applied.current = momentMs;
  }, [momentMs, part, seek]);
  return { audio, after, part, setN, cur, setCur, seek };
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}

export function formatTranscriptText(tp: ArcTape, title: string, t: T, trHeading?: string): string {
  const lines: string[] = [];
  const head = title.trim();
  if (head) {
    lines.push(head, "");
  }
  for (const seg of tp.segs) {
    const who = seg.sp ? speaker(tp, seg.sp, t) : "";
    lines.push(who ? `[${clock(seg.t)}] ${who}: ${seg.text}` : `[${clock(seg.t)}] ${seg.text}`);
  }
  if (tp.trText.length > 0 && !tp.langs.has(tp.tr)) {
    lines.push("", `--- ${trHeading || tp.tr} ---`);
    for (const trLine of tp.trText) {
      lines.push(`[${clock(trLine.t)}] ${trLine.text}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export interface AudioUploadPart {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly dur: number;
  readonly lv?: string;
}

const WAV_PART_MAX_BYTES = 20 * 1024 * 1024;
const MAX_WAV_PARTS = 200;
const AUDIO_LIMIT_ERR = "Audio file is invalid or exceeds the 200 MB limit.";

interface ParsedWavFmt {
  readonly rawChunk: Uint8Array;
  readonly chunkSize: number;
  readonly effectiveTag: number;
  readonly channels: number;
  readonly sampleRate: number;
  readonly blockAlign: number;
  readonly bitsPerSample: number;
}

function readAscii(bytes: Uint8Array, offset: number, len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}

function writeAsciiBytes(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

function computePcmLevels(
  pcm: Uint8Array,
  fmt: Pick<ParsedWavFmt, "effectiveTag" | "channels" | "sampleRate" | "blockAlign" | "bitsPerSample">,
  frameCount: number,
): string {
  const totalSec = Math.min(3600, Math.max(1, Math.round(frameCount / fmt.sampleRate)));
  if ((fmt.effectiveTag !== 1 || fmt.bitsPerSample !== 16) && (fmt.effectiveTag !== 3 || fmt.bitsPerSample !== 32)) {
    return "5".repeat(totalSec);
  }
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const step = Math.max(1, Math.floor(fmt.sampleRate / 400));
  const isFloat32 = fmt.effectiveTag === 3 && fmt.bitsPerSample === 32;
  const sampleBytes = isFloat32 ? 4 : 2;
  let lv = "";
  for (let sec = 0; sec < totalSec; sec++) {
    const startFrame = sec * fmt.sampleRate;
    if (startFrame >= frameCount) {
      lv += "0";
      continue;
    }
    const endFrame = Math.min(frameCount, startFrame + fmt.sampleRate);
    let sumSq = 0;
    let count = 0;
    for (let f = startFrame; f < endFrame; f += step) {
      const base = f * fmt.blockAlign;
      for (let ch = 0; ch < fmt.channels; ch++) {
        const off = base + ch * sampleBytes;
        if (off + sampleBytes > pcm.byteLength) break;
        const sample = isFloat32 ? view.getFloat32(off, true) : view.getInt16(off, true) / 32768;
        const safe = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
        sumSq += safe * safe;
        count += 1;
      }
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const bucket = rms <= 0.001 ? 0 : Math.min(9, Math.max(1, Math.round(Math.sqrt(rms) * 14)));
    lv += String(bucket);
  }
  return lv;
}

function buildWavPartBytes(fmt: ParsedWavFmt, pcmSlice: Uint8Array): Uint8Array {
  const fmtPad = fmt.chunkSize % 2;
  const dataLen = pcmSlice.byteLength;
  const dataPad = dataLen % 2;
  const riffBodyBytes = 4 + fmt.rawChunk.byteLength + fmtPad + 8 + dataLen + dataPad;
  const out = new Uint8Array(8 + riffBodyBytes);
  const view = new DataView(out.buffer);
  writeAsciiBytes(view, 0, "RIFF");
  view.setUint32(4, riffBodyBytes, true);
  writeAsciiBytes(view, 8, "WAVE");
  out.set(fmt.rawChunk, 12);
  const dataHeaderOffset = 12 + fmt.rawChunk.byteLength + fmtPad;
  writeAsciiBytes(view, dataHeaderOffset, "data");
  view.setUint32(dataHeaderOffset + 4, dataLen, true);
  out.set(pcmSlice, dataHeaderOffset + 8);
  return out;
}

export async function splitWavBlob(
  blob: Blob,
  maxPartBytes = WAV_PART_MAX_BYTES,
  singleFileMax = 200 * 1024 * 1024,
): Promise<AudioUploadPart[] | null> {
  if (blob.size < 44) return null;
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (head.byteLength < 12 || readAscii(head, 0, 4) !== "RIFF" || readAscii(head, 8, 4) !== "WAVE") {
    return null;
  }
  let fmt: ParsedWavFmt | undefined;
  let dataOffset = -1;
  let rawDataBytes = 0;
  let pos = 12;
  while (pos + 8 <= blob.size) {
    const hdr = new Uint8Array(await blob.slice(pos, pos + 8).arrayBuffer());
    if (hdr.byteLength < 8) break;
    const hdrView = new DataView(hdr.buffer, hdr.byteOffset, 8);
    const id = readAscii(hdr, 0, 4);
    const chunkSize = hdrView.getUint32(4, true);
    if (id === "fmt ") {
      if (chunkSize < 16 || chunkSize > 4096 || pos + 8 + chunkSize > blob.size) {
        throw new Error(AUDIO_LIMIT_ERR);
      }
      const rawChunk = new Uint8Array(await blob.slice(pos, pos + 8 + chunkSize).arrayBuffer());
      const fv = new DataView(rawChunk.buffer, rawChunk.byteOffset + 8, chunkSize);
      const formatTag = fv.getUint16(0, true);
      const channels = fv.getUint16(2, true);
      const sampleRate = fv.getUint32(4, true);
      const blockAlign = fv.getUint16(12, true);
      const bitsPerSample = fv.getUint16(14, true);
      const effectiveTag = formatTag === 0xfffe && chunkSize >= 40 ? fv.getUint16(24, true) : formatTag;
      if (channels < 1 || channels > 32 || sampleRate < 800 || sampleRate > 384_000 || blockAlign < 1 || blockAlign > 256) {
        throw new Error(AUDIO_LIMIT_ERR);
      }
      fmt = { rawChunk, chunkSize, effectiveTag, channels, sampleRate, blockAlign, bitsPerSample };
      if (dataOffset >= 0) break;
    } else if (id === "data") {
      dataOffset = pos + 8;
      const available = Math.max(0, blob.size - dataOffset);
      rawDataBytes = chunkSize === 0xffffffff ? available : Math.min(chunkSize, available);
      if (fmt !== undefined) break;
    }
    const step = 8 + chunkSize + (chunkSize % 2);
    if (step <= 0 || pos + step <= pos) break;
    pos += step;
  }
  if (!fmt || dataOffset < 0) {
    throw new Error(AUDIO_LIMIT_ERR);
  }
  if (fmt.effectiveTag !== 1 && fmt.effectiveTag !== 3) {
    if (blob.size <= singleFileMax) return null;
    throw new Error(AUDIO_LIMIT_ERR);
  }
  const usableBytes = rawDataBytes - (rawDataBytes % fmt.blockAlign);
  const totalFrames = Math.floor(usableBytes / fmt.blockAlign);
  if (totalFrames <= 0) {
    throw new Error(AUDIO_LIMIT_ERR);
  }
  const headerOverhead = 12 + fmt.rawChunk.byteLength + (fmt.chunkSize % 2) + 8 + 2;
  const maxDataBytes = Math.max(fmt.blockAlign, maxPartBytes - headerOverhead);
  const maxFrames = Math.max(1, Math.floor(maxDataBytes / fmt.blockAlign));
  const wholeSeconds = Math.floor(maxFrames / fmt.sampleRate);
  const framesPerPart = wholeSeconds >= 1 ? wholeSeconds * fmt.sampleRate : maxFrames;
  const partCount = Math.ceil(totalFrames / framesPerPart);
  if (partCount > MAX_WAV_PARTS) {
    throw new Error(AUDIO_LIMIT_ERR);
  }
  const parts: AudioUploadPart[] = [];
  for (let startFrame = 0; startFrame < totalFrames; startFrame += framesPerPart) {
    const partFrames = Math.min(framesPerPart, totalFrames - startFrame);
    const byteStart = dataOffset + startFrame * fmt.blockAlign;
    const byteLen = partFrames * fmt.blockAlign;
    const pcmSlice = new Uint8Array(await blob.slice(byteStart, byteStart + byteLen).arrayBuffer());
    const wavBytes = buildWavPartBytes(fmt, pcmSlice);
    const dur = Math.max(1000, Math.round((partFrames / fmt.sampleRate) * 1000));
    const lv = computePcmLevels(pcmSlice, fmt, partFrames);
    parts.push({ bytes: wavBytes, mime: "audio/wav", dur, lv });
  }
  return parts;
}

async function probeAudioDurationMs(file: Blob): Promise<number> {
  if (typeof Audio === "undefined" || typeof URL.createObjectURL !== "function") return 60_000;
  const u = URL.createObjectURL(file);
  try {
    return await new Promise<number>((resolve) => {
      let settled = false;
      const done = (ms: number): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ms);
      };
      const timer = setTimeout(() => done(60_000), 3_000);
      const el = new Audio();
      el.preload = "metadata";
      el.onloadedmetadata = () => done(Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : 60_000);
      el.onerror = () => done(60_000);
      el.src = u;
    });
  } finally {
    URL.revokeObjectURL(u);
  }
}

async function decodeLargeAudioToWavParts(file: Blob): Promise<AudioUploadPart[]> {
  if (typeof AudioContext === "undefined" || typeof OfflineAudioContext === "undefined" || file.size > 250 * 1024 * 1024) {
    throw new Error(AUDIO_LIMIT_ERR);
  }
  const ctxAudio = new AudioContext();
  try {
    const raw = await file.arrayBuffer();
    const decoded = await ctxAudio.decodeAudioData(raw);
    const targetRate = 16_000;
    const totalOutFrames = Math.max(1, Math.round(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, totalOutFrames, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const mono = rendered.getChannelData(0);
    const framesPerPart = 5 * 60 * targetRate;
    const parts: AudioUploadPart[] = [];
    for (let start = 0; start < mono.length; start += framesPerPart) {
      const slice = mono.subarray(start, Math.min(mono.length, start + framesPerPart));
      const wavBytes = encodeWav16([slice], targetRate);
      const dur = Math.max(1000, Math.round((slice.length / targetRate) * 1000));
      const pcmView = wavBytes.subarray(44);
      const lv = computePcmLevels(
        pcmView,
        { effectiveTag: 1, channels: 1, sampleRate: targetRate, blockAlign: 2, bitsPerSample: 16 },
        slice.length,
      );
      parts.push({ bytes: wavBytes, mime: "audio/wav", dur, lv });
    }
    if (parts.length === 0 || parts.length > MAX_WAV_PARTS) throw new Error(AUDIO_LIMIT_ERR);
    return parts;
  } catch {
    throw new Error(AUDIO_LIMIT_ERR);
  } finally {
    void ctxAudio.close().catch(() => undefined);
  }
}

export async function prepareDeckAudioParts(
  file: File,
  maxSingleBytes: number,
  maxWavPartBytes = WAV_PART_MAX_BYTES,
): Promise<AudioUploadPart[]> {
  if (file.size <= 0) throw new Error(AUDIO_LIMIT_ERR);
  const wavParts = await splitWavBlob(file, maxWavPartBytes, maxSingleBytes);
  if (wavParts !== null) return wavParts;
  if (/\.wav$/i.test(file.name) && file.size > maxSingleBytes) {
    throw new Error(AUDIO_LIMIT_ERR);
  }
  if (file.size > maxSingleBytes) {
    return decodeLargeAudioToWavParts(file);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxSingleBytes) {
    throw new Error(AUDIO_LIMIT_ERR);
  }
  const dur = await probeAudioDurationMs(file);
  return [{ bytes, mime: file.type || "audio/mpeg", dur }];
}

export function encodeWav16(channels: readonly Float32Array[], sampleRate: number): Uint8Array {
  const numChannels = Math.max(1, channels.length);
  const frameCount = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const raw = channels[ch]?.[i] ?? 0;
      const clamped = Math.max(-1, Math.min(1, raw));
      view.setInt16(offset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

export function bars(tp: ArcTape, n = 120): number[] {
  const lv = tp.parts.map((p) => p.lv.padEnd(Math.round(p.dur / 1000), "0")).join("");
  if (!lv) return [];
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * lv.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * lv.length) / n));
    let m = 0;
    for (let j = a; j < b; j++) m = Math.max(m, Number(lv[j]));
    out.push(m / 9);
  }
  return out;
}
