import { ARCHIVE_TEXT_LIMIT, FileMaterials, isArchiveText, Materials, presentationBinary, presentationMime } from "@pol/app-kit/kinds";
import { SvcFailure } from "@pol/svc-kit";
import { blobRef, type ValueMap } from "@pol/zu";
import type { Submit } from "./contract.ts";

export const CHUNK = 4 * 1024 * 1024;
const MAX_FILE = 200 * 1024 * 1024;

interface Base {
  title: string;
  size: number;
}
export type Material = Base &
  (
    | { kind: "text" | "questions" | "transcript"; text: string }
    | { kind: "link"; url: string }
    | { kind: "image" | "video" | "audio" | "file"; mime: string; name: string; w?: number; h?: number; dur?: number; pages?: number }
  );

const formats: Record<string, readonly [extension: string, matches: (head: Buffer) => boolean]> = {
  "image/jpeg": ["jpg", (b) => b[0] === 255 && b[1] === 216 && b[2] === 255],
  "image/png": ["png", (b) => b.toString("hex", 0, 8) === "89504e470d0a1a0a"],
  "image/gif": ["gif", (b) => /^GIF8[79]a$/.test(b.toString("latin1", 0, 6))],
  "image/webp": ["webp", (b) => riff(b, "WEBP")],
  "video/mp4": ["mp4", iso],
  "video/quicktime": ["mov", iso],
  "video/webm": ["webm", webm],
  "audio/webm": ["webm", webm],
  "audio/mp4": ["m4a", iso],
  "audio/wav": ["wav", (b) => riff(b, "WAVE")],
  "audio/aac": ["aac", (b) => b.toString("latin1", 0, 4) === "ADIF" || mpeg(b)],
  "audio/mpeg": ["mp3", mpeg],
  "audio/ogg": ["ogg", (b) => b.toString("latin1", 0, 4) === "OggS"],
  "audio/flac": ["flac", (b) => b.toString("latin1", 0, 4) === "fLaC"],
  [presentationMime("pdf")]: ["pdf", (b) => b.toString("latin1", 0, 5) === "%PDF-"],
  [presentationMime("ppt")]: ["ppt", (b) => b.toString("hex", 0, 8) === "d0cf11e0a1b11ae1"],
  [presentationMime("pptx")]: ["pptx", zip],
  [presentationMime("key")]: ["key", zip],
};
function riff(b: Buffer, kind: string) {
  return b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === kind;
}
function iso(b: Buffer) {
  return ["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(b.toString("latin1", 4, 8));
}
function webm(b: Buffer) {
  return b.toString("hex", 0, 4) === "1a45dfa3";
}
function mpeg(b: Buffer) {
  return b.toString("latin1", 0, 3) === "ID3" || (b[0] === 255 && ((b[1] ?? 0) & 224) === 224);
}
function zip(b: Buffer) {
  return b.toString("hex", 0, 4) === "504b0304";
}

export function bad(): never {
  throw new SvcFailure("bad", "Invalid guest submission.");
}
export function numberOf(n: number | bigint, max = MAX_FILE): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) bad();
  if (n > max) throw new SvcFailure("big");
  return n;
}

export function parsePart(input: Submit): { item: Material; offset: number; bytes?: Uint8Array } {
  const { kind, bytes, mime, name } = input;
  const size = numberOf(input.size);
  const offset = numberOf(input.offset);
  if (input.title.length > 120) bad();
  const title = input.title.trim();
  if (isArchiveText(kind) || kind === "link") {
    if (bytes || size || offset || mime || name) bad();
    if (kind === "link") {
      const url = input.url?.trim();
      if (!url || input.text || url.length > 2000 || !/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) bad();
      const u = new URL(url);
      if (u.username || u.password) bad();
      return { item: { kind, size, title: title || u.hostname.slice(0, 120), url }, offset };
    }
    const text = input.text;
    if (!text?.trim() || input.url || text.length > ARCHIVE_TEXT_LIMIT) bad();
    return { item: { kind, size, title: title || text.trim().split("\n", 1)[0]?.slice(0, 120) || "Note", text }, offset };
  }
  if (kind !== "image" && kind !== "video" && kind !== "file" && kind !== "audio") bad();
  if (!bytes?.length || offset + bytes.length > size || input.text || input.url) bad();
  if (bytes.length > CHUNK) throw new SvcFailure("big");
  if (name && (name.length > 120 || /[\\/\p{Cc}\p{Bidi_Control}]/u.test(name))) bad();
  if (!mime || !Object.hasOwn(formats, mime) || !mime.startsWith(kind === "file" ? "application/" : `${kind}/`)) bad();
  const format = formats[mime];
  if (!format || (!offset && !format[1](Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)))) bad();
  const suffix = `.${format[0]}`;
  const base = name?.trim() || "Guest";
  const filename = base.toLowerCase().endsWith(suffix) ? base : base.slice(0, 120 - suffix.length) + suffix;
  return {
    item: {
      kind,
      size,
      mime,
      title: title || name?.trim() || "File",
      name: filename,
      ...(input.w !== undefined ? { w: numberOf(input.w, 100000) } : {}),
      ...(input.h !== undefined ? { h: numberOf(input.h, 100000) } : {}),
      ...(input.dur !== undefined ? { dur: numberOf(input.dur) } : {}),
      ...(input.pages !== undefined ? { pages: numberOf(input.pages, 100000) } : {}),
    },
    offset,
    bytes,
  };
}

export function archiveRecord(event: string, item: Material, bytes?: Uint8Array): { type: string; body: ValueMap } {
  const { size, ...fields } = item;
  const common = { event, sharer: { who: "Guest" } };
  if ("mime" in fields) {
    if (!bytes || bytes.length !== size) bad();
    const { mime, name, ...meta } = fields;
    if (fields.kind === "file") {
      const format = presentationBinary(bytes);
      if (!format || presentationMime(format) !== mime) bad();
    }
    const blob = blobRef(bytes, mime);
    const body = { ...common, ...meta, file: { name, blob, cid: blob.ref.toString(), type: mime, size } };
    if (!FileMaterials.fits(body)) bad();
    return { type: FileMaterials.type, body };
  }
  const body = { ...common, ...fields };
  if (!Materials.fits(body)) bad();
  return { type: Materials.type, body };
}
