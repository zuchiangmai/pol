import type { ArcTape, ArcTapePart } from "../../model.ts";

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

/** Uppercase display label for a recording's container format. */
export function audioFormatLabel(mime: string): string {
  return audioExt(mime).toUpperCase();
}

/** Filesystem-safe stem derived from a recording or event title. */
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

/** Local download filename for one part (or the sole file) of a recording. */
export function audioPartFileName(title: string, part: ArcTapePart, totalParts: number, index: number): string {
  const stem = cleanDownloadStem(title, "recording");
  const ext = audioExt(part.mime);
  return totalParts > 1 ? `${stem}-part-${index + 1}.${ext}` : `${stem}.${ext}`;
}

/** Local download filename for an exported plain-text transcript. */
export function transcriptFileName(title: string): string {
  return `${cleanDownloadStem(title, "transcript")}.txt`;
}

/** Who spoke: their name when they were given one, else 「说话人 1」. */
export const speaker = (tp: ArcTape, sp: string, t: T): string => (sp ? (tp.names.get(sp) ?? t("Speaker {sp}", { sp })) : "");

/** Which file a moment (milliseconds from the start) falls in, and where in it. */
export function locate(tp: ArcTape, ms: number): { readonly part: ArcTapePart; readonly at: number } | null {
  for (const p of tp.parts) if (ms < p.t0 + p.dur) return { part: p, at: Math.max(0, ms - p.t0) };
  const last = tp.parts[tp.parts.length - 1];
  return last ? { part: last, at: last.dur } : null;
}

/** A length written as 12:31 or 1:12:08. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}

/** Plain-text export of a recording's transcript with timestamps, speaker display names, and revised segment text. */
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

/** Encodes planar float32 PCM channels into a standard 16-bit little-endian RIFF/WAVE byte array. */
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

/** The wave: the loudness of every file joined, pressed into n bars from 0 to 1. */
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
