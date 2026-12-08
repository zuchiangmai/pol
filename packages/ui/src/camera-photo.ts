import {
  detectCameraContainer,
  extractCameraJpegSlice,
  type HeifHevcDescriptor,
  isCameraPhotoFileLike,
  parseHeifContainer,
  withJpegOrientation,
} from "@pol/app-kit";

/** Browser-renderable `Blob` decoded or sliced from a camera RAW, HEIF/HIF, or standard image file. */
export interface PreparedCameraImage {
  /** Renderable image `Blob` (`image/jpeg` for camera RAW/HEIF containers, original `Blob` for raster images). */
  readonly blob: Blob;
  /** Effective EXIF orientation (`1..8`), or residual orientation to apply on `<canvas>` when `neutralizeExif` is set. */
  readonly orientation: number;
  /** `true` when `file` was extracted or transcoded from a camera RAW or HEIF/HIF container. */
  readonly isCamera: boolean;
}

/** Options passed to `prepareCameraImageBlob`. */
export interface PrepareCameraImageOptions {
  /**
   * When `true`, neutralizes embedded JPEG EXIF `Orientation` to `1` and returns the effective `orientation` (`1..8`)
   * so `<canvas>` callers can apply `drawOrientedImageOnCanvas` deterministically across browsers and test DOMs.
   */
  readonly neutralizeExif?: boolean;
}

const MAX_DECODE_DIM = 4096;
const BAD_IMAGE = "Couldn’t read this image.";

function toBlobBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function dataUrlToBlob(src: string): Blob | null {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/.exec(src);
  if (!m) return null;
  const raw = m[2] ? atob(m[3] ?? "") : decodeURIComponent(m[3] ?? "");
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return new Blob([out], { type: m[1] || "image/jpeg" });
}

async function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.92): Promise<Blob | null> {
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", quality));
    if (blob && blob.size > 0) return blob;
  }
  if (typeof canvas.toDataURL === "function") {
    return dataUrlToBlob(canvas.toDataURL("image/jpeg", quality));
  }
  return null;
}

/**
 * Configures `canvas` dimensions and draws `source` (`rawWidth × rawHeight` scaled to `scaledWidth × scaledHeight`)
 * applying EXIF `orientation` (`1..8`) once via 2D affine transform.
 */
export function drawOrientedImageOnCanvas(
  canvas: HTMLCanvasElement,
  source: CanvasImageSource,
  scaledWidth: number,
  scaledHeight: number,
  orientation = 1,
): CanvasRenderingContext2D | null {
  const sw = Math.max(1, Math.round(scaledWidth));
  const sh = Math.max(1, Math.round(scaledHeight));
  const transposed = orientation >= 5 && orientation <= 8;
  canvas.width = transposed ? sh : sw;
  canvas.height = transposed ? sw : sh;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (typeof ctx.transform === "function") {
    switch (orientation) {
      case 2:
        ctx.transform(-1, 0, 0, 1, sw, 0);
        break;
      case 3:
        ctx.transform(-1, 0, 0, -1, sw, sh);
        break;
      case 4:
        ctx.transform(1, 0, 0, -1, 0, sh);
        break;
      case 5:
        ctx.transform(0, 1, 1, 0, 0, 0);
        break;
      case 6:
        ctx.transform(0, 1, -1, 0, sh, 0);
        break;
      case 7:
        ctx.transform(0, -1, -1, 0, sh, sw);
        break;
      case 8:
        ctx.transform(0, -1, 1, 0, 0, sw);
        break;
      default:
        break;
    }
  }
  ctx.drawImage(source, 0, 0, sw, sh);
  if (typeof ctx.setTransform === "function") {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  return ctx;
}

function orientAndScaleCanvas(source: HTMLCanvasElement, orientation: number, maxDim = MAX_DECODE_DIM): HTMLCanvasElement {
  const scale = Math.min(1, maxDim / Math.max(1, source.width, source.height));
  const sw = Math.max(1, Math.round(source.width * scale));
  const sh = Math.max(1, Math.round(source.height * scale));
  if (orientation === 1 && sw === source.width && sh === source.height) return source;
  const out = document.createElement("canvas");
  return drawOrientedImageOnCanvas(out, source, sw, sh, orientation) ? out : source;
}

async function tryNativeHeifToJpeg(file: Blob): Promise<Blob | null> {
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") return null;
  const typed = file.type === "image/heif" || file.type === "image/heic" ? file : new Blob([file], { type: "image/heif" });
  try {
    const bmp = await createImageBitmap(typed);
    try {
      if (bmp.width <= 0 || bmp.height <= 0) return null;
      const scale = Math.min(1, MAX_DECODE_DIM / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      return await canvasToJpegBlob(canvas, 0.92);
    } finally {
      bmp.close();
    }
  } catch {
    return null;
  }
}

type WebCodecsFrameLike = CanvasImageSource & {
  close(): void;
};

interface WebCodecsConfigLike {
  readonly codec: string;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly description: Uint8Array;
}

interface WebCodecsDecoderLike {
  readonly state: string;
  configure(config: WebCodecsConfigLike): void;
  decode(chunk: unknown): void;
  flush(): Promise<void>;
  close(): void;
}

interface WebCodecsDecoderCtor {
  new (init: { output: (frame: WebCodecsFrameLike) => void; error: (err: unknown) => void }): WebCodecsDecoderLike;
  isConfigSupported(config: WebCodecsConfigLike): Promise<{ readonly supported?: boolean }>;
}

interface EncodedVideoChunkCtor {
  new (init: { readonly type: "key" | "delta"; readonly timestamp: number; readonly data: Uint8Array }): unknown;
}

async function tryWebCodecsHeifToJpeg(hevc: HeifHevcDescriptor, effectiveOrientation: number): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const g = globalThis as {
    readonly VideoDecoder?: WebCodecsDecoderCtor;
    readonly EncodedVideoChunk?: EncodedVideoChunkCtor;
  };
  const Decoder = g.VideoDecoder;
  const Chunk = g.EncodedVideoChunk;
  const first = hevc.tiles[0];
  if (!Decoder || !Chunk || !first) return null;

  const candidates = [...new Set([first.codec, "hvc1.1.6.L153.B0", "hvc1.2.4.L153.B0"])];
  let chosenConfig: WebCodecsConfigLike | undefined;
  for (const codec of candidates) {
    const cfg: WebCodecsConfigLike = {
      codec,
      codedWidth: first.width,
      codedHeight: first.height,
      description: toBlobBytes(first.hvcC),
    };
    try {
      const res = await Decoder.isConfigSupported(cfg);
      if (res?.supported) {
        chosenConfig = cfg;
        break;
      }
    } catch {}
  }
  if (!chosenConfig) return null;

  const gridCanvas = document.createElement("canvas");
  gridCanvas.width = hevc.outputWidth;
  gridCanvas.height = hevc.outputHeight;
  const gridCtx = gridCanvas.getContext("2d");
  if (!gridCtx) return null;

  let drawn = 0;
  let failed: unknown = null;
  const decoder = new Decoder({
    output(frame) {
      try {
        const idx = drawn++;
        const tile = hevc.tiles[idx];
        if (tile) {
          const row = Math.floor(idx / hevc.cols);
          const col = idx % hevc.cols;
          gridCtx.drawImage(frame, col * tile.width, row * tile.height);
        }
      } catch (err) {
        failed = err;
      } finally {
        frame.close();
      }
    },
    error(err) {
      failed = err;
    },
  });

  try {
    decoder.configure(chosenConfig);
    for (let i = 0; i < hevc.tiles.length; i++) {
      const tile = hevc.tiles[i];
      if (!tile) break;
      decoder.decode(
        new Chunk({
          type: "key",
          timestamp: i * 1000,
          data: toBlobBytes(tile.data),
        }),
      );
    }
    await decoder.flush();
  } catch (err) {
    failed = err;
  } finally {
    if (decoder.state !== "closed") {
      try {
        decoder.close();
      } catch {}
    }
  }

  if (failed || drawn !== hevc.tiles.length) return null;
  const finalCanvas = orientAndScaleCanvas(gridCanvas, effectiveOrientation, MAX_DECODE_DIM);
  return canvasToJpegBlob(finalCanvas, 0.92);
}

/**
 * Converts a camera RAW (`.CR3`, `.CR2`, `.CRW`, `.DNG`, `.NEF`, `.ARW`) or HEIF (`.HIF`, `.HEIC`, `.HEIF`)
 * `Blob` into an upright browser-renderable `image/jpeg` `Blob`, passing standard raster blobs through untouched.
 */
export async function prepareCameraImageBlob(
  file: Blob,
  fileName?: string,
  options?: PrepareCameraImageOptions,
): Promise<PreparedCameraImage> {
  const neutralize = options?.neutralizeExif === true;
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const kind = detectCameraContainer(head);
  if (kind === "cr3" || kind === "cr2" || kind === "crw" || kind === "tiff-raw") {
    const sliced = await extractCameraJpegSlice(file, { neutralizeExif: neutralize });
    if (!sliced) throw new Error(BAD_IMAGE);
    const headBytes = toBlobBytes(sliced.head);
    const tailPart: BlobPart | null =
      sliced.tail.size <= 0
        ? null
        : sliced.tail instanceof Blob
          ? sliced.tail
          : toBlobBytes(new Uint8Array(await sliced.tail.arrayBuffer()));
    const blob = tailPart ? new Blob([headBytes, tailPart], { type: "image/jpeg" }) : new Blob([headBytes], { type: "image/jpeg" });
    return { blob, orientation: sliced.orientation, isCamera: true };
  }
  if (kind === "heif") {
    const nativeJpeg = await tryNativeHeifToJpeg(file);
    if (nativeJpeg) return { blob: nativeJpeg, orientation: 1, isCamera: true };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseHeifContainer(bytes);
    if (!parsed) throw new Error(BAD_IMAGE);
    if (parsed.hevc) {
      const decoded = await tryWebCodecsHeifToJpeg(parsed.hevc, parsed.orientation);
      if (decoded) return { blob: decoded, orientation: 1, isCamera: true };
    }
    if (parsed.jpeg) {
      const jpegBytes = neutralize ? withJpegOrientation(parsed.jpeg, 1) : parsed.jpeg;
      return {
        blob: new Blob([toBlobBytes(jpegBytes)], { type: "image/jpeg" }),
        orientation: parsed.orientation,
        isCamera: true,
      };
    }
    throw new Error(BAD_IMAGE);
  }
  if (kind === undefined && isCameraPhotoFileLike({ type: file.type, ...(fileName !== undefined ? { name: fileName } : {}) })) {
    throw new Error(BAD_IMAGE);
  }
  return { blob: file, orientation: 1, isCamera: false };
}
