import { MAX_POST_VIDEO_BYTES } from "../video.ts";

interface ReadPostVideo {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly poster?: {
    readonly bytes: Uint8Array;
    readonly mime: string;
  };
}

const ISO_ATOMS: ReadonlySet<string> = new Set(["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot", "pict", "uuid", "styp"]);

const PROBE_TIMEOUT_MS = 3500;
const POSTER_MAX_SIDE = 640;

export function isLocalVideoFile(file: Pick<File, "type" | "name">): boolean {
  const mime = file.type.trim().toLowerCase();
  if (mime.startsWith("video/")) return true;
  return /\.(mp4|mov|m4v|webm)$/i.test(file.name);
}

function normalizedVideoMime(file: Pick<File, "type" | "name">): string | undefined {
  const mime = (file.type.split(";")[0] ?? "").trim().toLowerCase();
  if (mime === "video/mp4" || mime === "video/quicktime") return mime;
  if (mime === "video/webm") return "video/webm";
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".webm")) return "video/webm";
  return undefined;
}

function hasIsoHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const atom = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0);
  return ISO_ATOMS.has(atom);
}

async function capturePoster(video: HTMLVideoElement): Promise<{ readonly bytes: Uint8Array; readonly mime: string } | undefined> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || typeof document === "undefined" || (typeof video.readyState === "number" && video.readyState < 2)) return undefined;
  const scale = Math.min(1, POSTER_MAX_SIDE / Math.max(vw, vh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(vw * scale));
  canvas.height = Math.max(1, Math.round(vh * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob !== "function") {
        resolve(null);
        return;
      }
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.8);
    });
    if (!blob) return undefined;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: "image/jpeg" };
  } catch {
    return undefined;
  }
}

async function probeVideoMeta(file: Blob, mime: string): Promise<Omit<ReadPostVideo, "bytes" | "mime">> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return {};
  const video = document.createElement("video");
  const probeMime = mime === "video/quicktime" ? "video/mp4" : mime;
  if (typeof video.canPlayType !== "function" || (video.canPlayType(mime) === "" && video.canPlayType(probeMime) === "")) return {};
  const url = URL.createObjectURL(file);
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
        const target = dur > 0.2 ? Math.min(0.15, dur / 3) : 0;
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
    const width = video.videoWidth > 0 ? video.videoWidth : undefined;
    const height = video.videoHeight > 0 ? video.videoHeight : undefined;
    const durationMs = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 1000) : undefined;
    const poster = await capturePoster(video);
    return {
      ...(width !== undefined && height !== undefined ? { width, height } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(poster ? { poster } : {}),
    };
  } finally {
    video.removeAttribute("src");
    video.load?.();
    URL.revokeObjectURL(url);
  }
}

export async function readPostVideo(file: File): Promise<ReadPostVideo> {
  const mime = normalizedVideoMime(file);
  if (!mime || (mime !== "video/mp4" && mime !== "video/quicktime")) {
    throw new Error("Only MP4 or MOV short videos are supported right now");
  }
  if (file.size === 0) throw new Error("Unable to read this video file");
  if (file.size > MAX_POST_VIDEO_BYTES) throw new Error("Short video is too large (50 MB limit)");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasIsoHeader(bytes)) throw new Error("Could not recognize this video file. Please make sure it is a valid MP4 or MOV.");
  const meta = await probeVideoMeta(file, mime).catch(() => ({}));
  return { bytes, mime, ...meta };
}
