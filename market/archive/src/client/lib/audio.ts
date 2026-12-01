import { ATTACH_MAX, audioType } from "./intake.ts";

interface ReadAudio {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly dur?: number;
}

const PROBE_TIMEOUT_MS = 3500;
const ISO_ATOMS = new Set(["ftyp", "moov", "mdat", "wide", "free", "skip", "styp"]);

const text = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));

function headerOk(bytes: Uint8Array, type: string): boolean {
  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  switch (type) {
    case "audio/mpeg":
      return text(bytes, 0, 3) === "ID3" || (b0 === 0xff && (b1 & 0xe0) === 0xe0);
    case "audio/aac":
      return text(bytes, 0, 4) === "ADIF" || text(bytes, 0, 3) === "ID3" || (b0 === 0xff && (b1 & 0xf6) === 0xf0);
    case "audio/mp4":
      return bytes.byteLength >= 8 && ISO_ATOMS.has(text(bytes, 4, 8));
    case "audio/wav":
      return text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 12) === "WAVE";
    case "audio/ogg":
      return text(bytes, 0, 4) === "OggS";
    case "audio/webm":
      return b0 === 0x1a && b1 === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    default:
      return false;
  }
}

async function probe(file: Blob, type: string): Promise<number | undefined> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return undefined;
  const audio = document.createElement("audio");
  if (typeof audio.canPlayType !== "function" || audio.canPlayType(type) === "") return undefined;
  const url = URL.createObjectURL(file);
  audio.preload = "metadata";
  try {
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(audio.readyState >= 1), PROBE_TIMEOUT_MS);
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve(true);
      };
      audio.onerror = () => {
        clearTimeout(timer);
        resolve(false);
      };
      audio.src = url;
    });
    return ok && Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration * 1000) : undefined;
  } finally {
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.removeAttribute("src");
    audio.load?.();
    URL.revokeObjectURL(url);
  }
}

/** Validates a recording (<= 50 MB, MP3/M4A/AAC/WAV/Ogg/WebM), checks its container header, and reads its length when the browser can. */
export async function readAudio(file: File): Promise<ReadAudio> {
  const type = audioType(file);
  if (!type) throw new Error("仅支持图片、视频、录音、PDF 和 PPTX");
  if (file.size === 0) throw new Error("无法读取此文件");
  if (file.size > ATTACH_MAX) throw new Error("文件过大，上限为 50 MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!headerOk(bytes, type)) throw new Error("无法读取此文件");
  const dur = await probe(file, type).catch(() => undefined);
  return dur === undefined ? { bytes, type } : { bytes, type, dur };
}
