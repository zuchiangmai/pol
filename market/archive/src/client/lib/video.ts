import { bytesOf } from "./image.ts";
import { ATTACH_MAX, videoType } from "./intake.ts";

interface ReadVideo {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly w?: number;
  readonly h?: number;
  readonly dur?: number;
  readonly cover?: {
    readonly bytes: Uint8Array;
    readonly type: string;
    readonly w: number;
    readonly h: number;
  };
}

const ISO_ATOMS = new Set(["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot", "pict", "uuid", "styp"]);
const PROBE_TIMEOUT_MS = 3500;
const POSTER_MAX_SIDE = 640;
const POSTER_MAX_BYTES = 90_000;

function hasValidContainerHeader(bytes: Uint8Array, type: string): boolean {
  if (type === "video/webm") {
    return bytes.byteLength >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  }
  if (bytes.byteLength < 8) return false;
  const atom = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0);
  return ISO_ATOMS.has(atom);
}

function capturePosterFrame(video: HTMLVideoElement): ReadVideo["cover"] | undefined {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || (typeof video.readyState === "number" && video.readyState < 2)) return undefined;
  const scale = Math.min(1, POSTER_MAX_SIDE / Math.max(vw, vh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(vw * scale));
  canvas.height = Math.max(1, Math.round(vh * scale));
  const g = canvas.getContext("2d");
  if (!g) return undefined;
  try {
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    let dataUrl = canvas.toDataURL("image/webp", 0.8);
    if (!dataUrl.startsWith("data:image/") || dataUrl.length > POSTER_MAX_BYTES * 1.37) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.72);
    }
    if (!dataUrl.startsWith("data:image/")) return undefined;
    const decoded = bytesOf(dataUrl, "Can’t read this file.");
    return { ...decoded, w: canvas.width, h: canvas.height };
  } catch {
    return undefined;
  }
}

async function probeVideoElement(file: Blob, type: string): Promise<Omit<ReadVideo, "bytes" | "type">> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return {};
  const video = document.createElement("video");
  const probeType = type === "video/quicktime" ? "video/mp4" : type;
  const directPlayable = typeof video.canPlayType === "function" && video.canPlayType(type) !== "";
  if (typeof video.canPlayType !== "function" || (!directPlayable && video.canPlayType(probeType) === "")) return {};
  const probeBlob = directPlayable || probeType === type ? file : new Blob([file], { type: probeType });
  const url = URL.createObjectURL(probeBlob);
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  try {
    const ready = await new Promise<boolean>((resolve) => {
      let settled = false;
      let seeked = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.onloadeddata = null;
        video.onloadedmetadata = null;
        video.onseeked = null;
        video.onerror = null;
        resolve(ok);
      };
      const seekPosterFrame = (): boolean => {
        if (seeked || video.currentTime !== 0) return false;
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const target = dur > 0.6 ? Math.min(0.5, dur / 3) : dur > 0.2 ? Math.min(0.15, dur / 3) : 0;
        if (target <= 0) return false;
        seeked = true;
        video.onseeked = () => finish(true);
        try {
          video.currentTime = target;
          return true;
        } catch {
          video.onseeked = null;
          return false;
        }
      };
      const timer = setTimeout(() => finish(video.readyState >= 1), PROBE_TIMEOUT_MS);
      video.onerror = () => finish(false);
      video.onloadeddata = () => {
        if (video.onseeked || seekPosterFrame()) return;
        finish(true);
      };
      video.onloadedmetadata = () => {
        if (video.readyState >= 2) {
          video.onloadeddata?.(new Event("loadeddata"));
          return;
        }
        seekPosterFrame();
      };
      video.src = url;
    });
    if (!ready) return {};
    const w = video.videoWidth > 0 ? video.videoWidth : undefined;
    const h = video.videoHeight > 0 ? video.videoHeight : undefined;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 1000) : undefined;
    const cover = capturePosterFrame(video);
    return {
      ...(w !== undefined && h !== undefined ? { w, h } : {}),
      ...(dur !== undefined ? { dur } : {}),
      ...(cover ? { cover } : {}),
    };
  } finally {
    video.removeAttribute("src");
    video.load?.();
    URL.revokeObjectURL(url);
  }
}

export async function readVideo(file: File): Promise<ReadVideo> {
  const type = videoType(file);
  if (!type) throw new Error("Only images, videos, PDF and PPTX are supported.");
  if (file.size === 0) throw new Error("Can’t read this file.");
  if (file.size > ATTACH_MAX) throw new Error("This file is over the 200 MB limit.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasValidContainerHeader(bytes, type)) throw new Error("Can’t read this file.");
  const meta = await probeVideoElement(file, type).catch(() => ({}));
  return { bytes, type, ...meta };
}
