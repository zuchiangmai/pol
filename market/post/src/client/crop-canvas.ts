import { type CropState, computeCropRect, computeOutputSize } from "./crop-math.ts";

type CropOutputFormat = "image/jpeg" | "image/webp";

interface ExportedCrop {
  readonly bytes: Uint8Array;
  readonly mime: CropOutputFormat;
  readonly width: number;
  readonly height: number;
}

const MAX_POST_UPLOAD_BYTES = 5 * 1024 * 1024;
const DEFAULT_QUALITY = 0.92;
const FALLBACK_QUALITY = 0.8;

function loadImage(src: string): Promise<HTMLImageElement> {
  if (typeof Image === "undefined") {
    return Promise.reject(new Error("Could not load image. Please try again."));
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img);
      else reject(new Error("Could not load image. Please try again."));
    };
    img.onerror = () => reject(new Error("Could not load image. Please try again."));
    img.src = src;
  });
}

async function resolveImage(source: HTMLImageElement | string): Promise<HTMLImageElement> {
  if (typeof source === "string") return loadImage(source);
  if (source.complete && source.naturalWidth > 0 && source.naturalHeight > 0) return source;
  if (source.src) return loadImage(source.src);
  throw new Error("Could not load image. Please try again.");
}

function drawCroppedTo2D(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  img: HTMLImageElement,
  state: CropState,
  width: number,
  height: number,
  mime: CropOutputFormat,
): void {
  const rect = computeCropRect(state);
  if (mime === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.clearRect(0, 0, width, height);
  }
  ctx.save();
  ctx.scale(width / rect.sw, height / rect.sh);
  ctx.translate(-rect.sx, -rect.sy);
  ctx.translate(rect.rotW / 2, rect.rotH / 2);
  ctx.rotate((state.rotation * Math.PI) / 180);
  ctx.drawImage(img, -state.naturalW / 2, -state.naturalH / 2, state.naturalW, state.naturalH);
  ctx.restore();
}

async function encodeViaOffscreen(
  img: HTMLImageElement,
  state: CropState,
  width: number,
  height: number,
  mime: CropOutputFormat,
  quality: number,
): Promise<Uint8Array | undefined> {
  if (typeof OffscreenCanvas === "undefined") return undefined;
  const canvas = new OffscreenCanvas(width, height);
  if (typeof canvas.convertToBlob !== "function") return undefined;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  drawCroppedTo2D(ctx, img, state, width, height, mime);
  const blob = await canvas.convertToBlob({ type: mime, quality });
  return new Uint8Array(await blob.arrayBuffer());
}

async function encodeViaHtmlCanvas(
  img: HTMLImageElement,
  state: CropState,
  width: number,
  height: number,
  mime: CropOutputFormat,
  quality: number,
): Promise<Uint8Array> {
  if (typeof document === "undefined") throw new Error("Could not load image. Please try again.");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not load image. Please try again.");
  drawCroppedTo2D(ctx, img, state, width, height, mime);
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((b) => resolve(b), mime, quality);
  });
  if (!blob) throw new Error("Could not load image. Please try again.");
  return new Uint8Array(await blob.arrayBuffer());
}

async function renderOnce(
  img: HTMLImageElement,
  state: CropState,
  width: number,
  height: number,
  mime: CropOutputFormat,
  quality: number,
): Promise<Uint8Array> {
  const offscreenBytes = await encodeViaOffscreen(img, state, width, height, mime, quality).catch(() => undefined);
  if (offscreenBytes && offscreenBytes.byteLength > 0) return offscreenBytes;
  return encodeViaHtmlCanvas(img, state, width, height, mime, quality);
}

/** Exports a rotated and cropped region using `OffscreenCanvas` (or `<canvas>` fallback) as JPEG or WebP bytes. */
export async function exportCroppedImage(
  source: HTMLImageElement | string,
  state: CropState,
  options?: { readonly format?: CropOutputFormat; readonly quality?: number },
): Promise<ExportedCrop> {
  const img = await resolveImage(source);
  const alignedState: CropState =
    img.naturalWidth > 0 && img.naturalHeight > 0 ? { ...state, naturalW: img.naturalWidth, naturalH: img.naturalHeight } : state;
  const rect = computeCropRect(alignedState);
  const { width, height } = computeOutputSize(rect.sw, rect.sh);
  const mime: CropOutputFormat = options?.format ?? "image/jpeg";
  const initialQuality = options?.quality ?? DEFAULT_QUALITY;

  let bytes = await renderOnce(img, alignedState, width, height, mime, initialQuality);
  if (bytes.byteLength > MAX_POST_UPLOAD_BYTES && initialQuality > FALLBACK_QUALITY) {
    bytes = await renderOnce(img, alignedState, width, height, mime, FALLBACK_QUALITY);
  }
  if (bytes.byteLength > MAX_POST_UPLOAD_BYTES) {
    throw new Error("Each image must be 5 MB or smaller.");
  }
  return { bytes, mime, width, height };
}
