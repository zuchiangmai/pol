import { detectCameraContainer, isCameraPhotoFileLike, probeImageMeta, withJpegOrientation } from "@pol/app-kit";
import { drawOrientedImageOnCanvas, prepareCameraImageBlob } from "@pol/ui/helpers";
import { type InsFrame, type InsTheme, mediaForPlatform, type ThreadSegment } from "../model.ts";

const MINIMAL_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14,
  0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12, 0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33,
  0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0xff,
  0xd9,
]);

interface ThemePalette {
  readonly bg: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly border: string;
  readonly pillBg: string;
}

const INS_PALETTES: Readonly<Record<InsTheme, ThemePalette>> = {
  paper: {
    bg: "#FAF9F5",
    ink: "#111318",
    muted: "#667085",
    accent: "#1570EF",
    border: "#E4E2DA",
    pillBg: "#EFECE4",
  },
  noir: {
    bg: "#0D1117",
    ink: "#F5F6F8",
    muted: "#9499A6",
    accent: "#3B82F6",
    border: "#222936",
    pillBg: "#181E29",
  },
  sand: {
    bg: "#F3ECE1",
    ink: "#231F1A",
    muted: "#756A5C",
    accent: "#B54708",
    border: "#DCD0BE",
    pillBg: "#E8DEC9",
  },
  emerald: {
    bg: "#0E2821",
    ink: "#ECFDF5",
    muted: "#86B8A7",
    accent: "#34D399",
    border: "#1E463B",
    pillBg: "#15382E",
  },
};

function wrapParagraphs(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    if (para.trim() === "") {
      lines.push("");
      continue;
    }
    let current = "";
    for (const ch of para) {
      const next = current + ch;
      if (ctx.measureText(next).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

async function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((b) => resolve(b), "image/jpeg", 0.93);
  });
  if (!blob) return MINIMAL_JPEG;
  return new Uint8Array(await blob.arrayBuffer());
}

function drawEditorialChrome(ctx: CanvasRenderingContext2D, palette: ThemePalette, opts: { readonly insetBorder: boolean }): void {
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, 1080, 1350);

  if (opts.insetBorder) {
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, 44, 44, 992, 1262, 24);
    ctx.stroke();
  }
}

async function renderSlideJpeg(opts: {
  readonly text: string;
  readonly handle: string;
  readonly index: number;
  readonly total: number;
  readonly theme: InsTheme;
  readonly isCover: boolean;
  readonly footer: string;
}): Promise<Uint8Array> {
  if (typeof document === "undefined") return MINIMAL_JPEG;
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return MINIMAL_JPEG;

  const palette = INS_PALETTES[opts.theme];
  drawEditorialChrome(ctx, palette, {
    insetBorder: opts.theme === "sand" || opts.theme === "paper",
  });

  const cleanText = opts.text.trim();
  const charCount = cleanText.length;

  let fontSize: number;
  let fontWeight: number;
  let lineHeight: number;

  if (opts.isCover) {
    fontWeight = 650;
    fontSize = charCount <= 36 ? 68 : charCount <= 75 ? 56 : charCount <= 140 ? 46 : 40;
    lineHeight = Math.round(fontSize * 1.44);
    ctx.fillStyle = palette.accent;
    drawRoundedRect(ctx, 92, 232, 72, 8, 4);
    ctx.fill();
  } else {
    fontWeight = 500;
    fontSize = charCount <= 90 ? 48 : charCount <= 180 ? 42 : 36;
    lineHeight = Math.round(fontSize * 1.58);
  }

  ctx.fillStyle = palette.ink;
  ctx.font = `${fontWeight} ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", "Noto Sans SC", sans-serif`;
  const lines = wrapParagraphs(ctx, cleanText, 896).slice(0, 16);
  const blockHeight = lines.reduce((sum, l) => sum + (l === "" ? Math.round(lineHeight * 0.55) : lineHeight), 0);
  const startY = opts.isCover ? Math.max(320, Math.min(520, Math.round((1350 - blockHeight) / 2) + 20)) : 268;

  let y = startY;
  for (const line of lines) {
    if (line === "") {
      y += Math.round(lineHeight * 0.55);
      continue;
    }
    if (y > 1185) break;
    ctx.fillText(line, 92, y);
    y += lineHeight;
  }

  return canvasToJpeg(canvas);
}

async function loadImageElement(blobUrl: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined") return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = blobUrl;
  });
}

async function renderFramedPhotoJpeg(opts: {
  readonly imageUrl: string;
  readonly captionOverlay?: string;
  readonly handle: string;
  readonly index: number;
  readonly total: number;
  readonly theme: InsTheme;
  readonly frame: InsFrame;
  readonly footer: string;
}): Promise<Uint8Array> {
  if (typeof document === "undefined") return MINIMAL_JPEG;
  const img = await loadImageElement(opts.imageUrl);
  if (!img || img.naturalWidth === 0 || img.naturalHeight === 0) return MINIMAL_JPEG;

  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return MINIMAL_JPEG;

  const palette = INS_PALETTES[opts.theme];

  if (opts.frame === "crop") {
    const targetRatio = 1080 / 1350;
    const srcRatio = img.naturalWidth / img.naturalHeight;
    let sx = 0;
    let sy = 0;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (srcRatio > targetRatio) {
      sw = Math.round(img.naturalHeight * targetRatio);
      sx = Math.round((img.naturalWidth - sw) / 2);
    } else {
      sh = Math.round(img.naturalWidth / targetRatio);
      sy = Math.round((img.naturalHeight - sh) / 2);
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 1080, 1350);
  } else {
    drawEditorialChrome(ctx, palette, {
      insetBorder: opts.theme === "sand" || opts.theme === "paper",
    });
    const boxX = 84;
    const boxY = 120;
    const boxW = 912;
    const boxH = 1110;
    const scale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
    const dw = Math.round(img.naturalWidth * scale);
    const dh = Math.round(img.naturalHeight * scale);
    const dx = boxX + Math.round((boxW - dw) / 2);
    const dy = boxY + Math.round((boxH - dh) / 2);
    ctx.save();
    drawRoundedRect(ctx, dx, dy, dw, dh, 24);
    ctx.clip();
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.restore();
  }

  return canvasToJpeg(canvas);
}

export async function renderWaveQuoteJpeg(opts: {
  readonly quote: string;
  readonly speaker: string;
  readonly timeLabel: string;
  readonly title: string;
  readonly footer: string;
  readonly theme: InsTheme;
  readonly wave?: string;
}): Promise<Uint8Array> {
  if (typeof document === "undefined") return MINIMAL_JPEG;
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return MINIMAL_JPEG;

  const palette = INS_PALETTES[opts.theme];
  drawEditorialChrome(ctx, palette, {
    insetBorder: opts.theme === "sand" || opts.theme === "paper",
  });

  if (opts.speaker.trim()) {
    ctx.fillStyle = palette.muted;
    ctx.font = '500 30px -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif';
    ctx.fillText(opts.speaker.trim(), 92, 154);
  }

  ctx.fillStyle = palette.accent;
  ctx.font = '600 28px ui-monospace, "SF Mono", Menlo, monospace';
  ctx.fillText(`[${opts.timeLabel}] · ${opts.title.slice(0, 26)}`, 92, 224);

  ctx.fillStyle = palette.ink;
  ctx.font = '500 46px -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif';
  const lines = wrapParagraphs(ctx, `「${opts.quote.trim()}」`, 896).slice(0, 10);
  let y = 310;
  for (const line of lines) {
    if (line === "") {
      y += 32;
      continue;
    }
    ctx.fillText(line, 92, y);
    y += 70;
  }

  const barCount = 36;
  const barGap = 25;
  const waveDigits = opts.wave && opts.wave.length > 0 ? opts.wave : "257489635874269537846258943675248635";
  const baseY = 1130;
  ctx.fillStyle = palette.accent;
  for (let i = 0; i < barCount; i++) {
    const ch = waveDigits[i % waveDigits.length] ?? "5";
    const lv = Number.parseInt(ch, 10);
    const norm = Number.isFinite(lv) ? Math.max(1, Math.min(9, lv)) : 4;
    const h = 16 + norm * 10;
    drawRoundedRect(ctx, 92 + i * barGap, baseY - h, 11, h, 5);
    ctx.fill();
  }

  return canvasToJpeg(canvas);
}

export async function renderCarouselPack(opts: {
  readonly segments: readonly ThreadSegment[];
  readonly resolveMediaUrl?: (cid: string, mime: string) => string | undefined;
  readonly handle: string;
  readonly theme: InsTheme;
  readonly coverFirst: boolean;
  readonly frame: InsFrame;
  readonly footer: string;
}): Promise<Uint8Array[]> {
  const specs: Array<{ kind: "photo"; url: string } | { kind: "text"; text: string; first: boolean }> = [];

  for (let sIdx = 0; sIdx < opts.segments.length && specs.length < 10; sIdx++) {
    const seg = opts.segments[sIdx];
    if (!seg) continue;
    if (seg.media.length > 0 && opts.resolveMediaUrl) {
      let addedPhotos = 0;
      for (const m of seg.media) {
        if (specs.length >= 10) break;
        const resolved = mediaForPlatform(m, "ins");
        const url = opts.resolveMediaUrl(resolved.cid, resolved.mime);
        if (url) {
          specs.push({ kind: "photo", url });
          addedPhotos++;
        }
      }
      if (addedPhotos === 0 && seg.text.trim().length > 0 && specs.length < 10) {
        specs.push({ kind: "text", text: seg.text, first: specs.length === 0 });
      }
    } else if (seg.text.trim().length > 0) {
      specs.push({ kind: "text", text: seg.text, first: specs.length === 0 });
    }
  }

  const out: Uint8Array[] = [];
  for (let i = 0; i < specs.length; i++) {
    const item = specs[i];
    if (!item) continue;
    if (item.kind === "photo") {
      out.push(
        await renderFramedPhotoJpeg({
          imageUrl: item.url,
          handle: opts.handle,
          index: i,
          total: specs.length,
          theme: opts.theme,
          frame: opts.frame,
          footer: opts.footer,
        }),
      );
    } else {
      out.push(
        await renderSlideJpeg({
          text: item.text,
          handle: opts.handle,
          index: i,
          total: specs.length,
          theme: opts.theme,
          isCover: opts.coverFirst && item.first,
          footer: opts.footer,
        }),
      );
    }
  }
  return out;
}

const POST_MAX_IMAGE_DIM = 2048;
const POST_MAX_IMAGE_BYTES = 1_500_000;

function toArrayBufBytes(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(raw.byteLength);
  out.set(raw);
  return out;
}

async function encodeCanvasJpegUnderLimit(canvas: HTMLCanvasElement, maxBytes: number): Promise<Uint8Array | null> {
  if (typeof canvas.toBlob === "function") {
    let last: Blob | null = null;
    for (let q = 0.86; q >= 0.44; q -= 0.14) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", q));
      if (!blob || blob.size === 0) break;
      last = blob;
      if (blob.size <= maxBytes) return new Uint8Array(await blob.arrayBuffer());
    }
    if (last) return new Uint8Array(await last.arrayBuffer());
  }
  if (typeof canvas.toDataURL === "function") {
    for (let q = 0.86; q >= 0.44; q -= 0.14) {
      const src = canvas.toDataURL("image/jpeg", q);
      const m = /^data:image\/jpeg;base64,(.*)$/.exec(src);
      if (!m) break;
      const raw = atob(m[1] ?? "");
      if (raw.length <= maxBytes || q - 0.14 < 0.44) {
        return Uint8Array.from(raw, (c) => c.charCodeAt(0));
      }
    }
  }
  return null;
}

async function shrinkBlobToJpegBytes(
  blob: Blob,
  orientation: number,
  maxDim = POST_MAX_IMAGE_DIM,
  maxBytes = POST_MAX_IMAGE_BYTES,
): Promise<Uint8Array | null> {
  if (typeof document === "undefined") return null;
  const probe = document.createElement("canvas");
  if (!probe.getContext("2d")) return null;

  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(blob);
      try {
        if (bmp.width > 0 && bmp.height > 0) {
          const k = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
          const ctx = drawOrientedImageOnCanvas(probe, bmp, bmp.width * k, bmp.height * k, orientation);
          if (ctx) {
            if (blob.type !== "image/jpeg") {
              ctx.globalCompositeOperation = "destination-over";
              ctx.fillStyle = "#FFFFFF";
              ctx.fillRect(0, 0, probe.width, probe.height);
            }
            const encoded = await encodeCanvasJpegUnderLimit(probe, maxBytes);
            if (encoded && encoded.byteLength > 0) return encoded;
          }
        }
      } finally {
        bmp.close();
      }
    } catch {}
  }

  if (typeof URL.createObjectURL !== "function") return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImageElement(url);
    if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
    const k = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const ctx = drawOrientedImageOnCanvas(probe, img, img.naturalWidth * k, img.naturalHeight * k, orientation);
    if (!ctx) return null;
    if (blob.type !== "image/jpeg") {
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, probe.width, probe.height);
    }
    return await encodeCanvasJpegUnderLimit(probe, maxBytes);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function readFileBytes(file: File): Promise<{ bytes: Uint8Array; mime: string }> {
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const kind = detectCameraContainer(head);
  const isCamera =
    kind === "cr3" ||
    kind === "cr2" ||
    kind === "crw" ||
    kind === "tiff-raw" ||
    kind === "heif" ||
    (kind === undefined && isCameraPhotoFileLike(file));

  if (isCamera) {
    const prepared = await prepareCameraImageBlob(file, file.name, { neutralizeExif: true });
    const shrunk = await shrinkBlobToJpegBytes(prepared.blob, prepared.orientation);
    if (shrunk) return { bytes: shrunk, mime: "image/jpeg" };
    const rawJpeg = new Uint8Array(await prepared.blob.arrayBuffer());
    const oriented = prepared.orientation !== 1 ? withJpegOrientation(rawJpeg, prepared.orientation) : rawJpeg;
    return { bytes: oriented, mime: "image/jpeg" };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const meta = probeImageMeta(bytes);
  const mime = file.type?.startsWith("image/") ? file.type : (meta?.type ?? "image/jpeg");
  const oversized =
    bytes.byteLength > POST_MAX_IMAGE_BYTES || (meta !== undefined && (meta.w > POST_MAX_IMAGE_DIM || meta.h > POST_MAX_IMAGE_DIM));
  if (oversized) {
    const orientation = kind === "jpeg" && meta ? meta.orientation : 1;
    const neutral = orientation !== 1 ? withJpegOrientation(bytes, 1) : bytes;
    const shrunk = await shrinkBlobToJpegBytes(new Blob([toArrayBufBytes(neutral)], { type: mime }), orientation);
    if (shrunk) return { bytes: shrunk, mime: "image/jpeg" };
  }
  return { bytes, mime };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    if (typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.select();
      const copied = typeof document.execCommand === "function" ? document.execCommand("copy") : true;
      ta.remove();
      return copied;
    }
  } catch {}
  return false;
}

export async function copyRichClipboard(opts: {
  readonly html: string | Promise<string>;
  readonly plainText: string | Promise<string>;
}): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      const htmlBlob = Promise.resolve(opts.html).then((h) => new Blob([h], { type: "text/html" }));
      const plainBlob = Promise.resolve(opts.plainText).then((p) => new Blob([p], { type: "text/plain" }));
      const item = new ClipboardItem({
        "text/html": htmlBlob,
        "text/plain": plainBlob,
      });
      await navigator.clipboard.write([item]);
      return true;
    }
  } catch {}
  const resolvedPlain = await Promise.resolve(opts.plainText).catch(() => "");
  return copyText(resolvedPlain);
}

async function blobToPngBlob(sourceBlob: Blob): Promise<Blob | null> {
  if (sourceBlob.type === "image/png") return sourceBlob;
  if (typeof document === "undefined") return null;
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(sourceBlob);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(bmp, 0, 0);
          const png = await new Promise<Blob | null>((resolve) =>
            typeof canvas.toBlob === "function" ? canvas.toBlob((b) => resolve(b), "image/png") : resolve(null),
          );
          if (png) return png;
        }
      } finally {
        bmp.close();
      }
    } catch {}
  }
  if (typeof URL.createObjectURL !== "function") return null;
  const tempUrl = URL.createObjectURL(sourceBlob);
  try {
    const img = await loadImageElement(tempUrl);
    if (!img || img.naturalWidth === 0 || img.naturalHeight === 0) return null;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob | null>((resolve) =>
      typeof canvas.toBlob === "function" ? canvas.toBlob((b) => resolve(b), "image/png") : resolve(null),
    );
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

export async function copyImageSourceToClipboard(input: {
  readonly readBytes?: () => Promise<Uint8Array | undefined>;
  readonly mime?: string;
  readonly imageUrl?: string;
}): Promise<boolean> {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write || typeof document === "undefined") {
      return false;
    }
    const buildPng = async (): Promise<Blob> => {
      if (input.readBytes) {
        const bytes = await input.readBytes().catch(() => undefined);
        if (bytes && bytes.byteLength > 0) {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const rawBlob = new Blob([copy], { type: input.mime || "image/jpeg" });
          const png = await blobToPngBlob(rawBlob);
          if (png) return png;
        }
      }
      if (input.imageUrl) {
        if (typeof fetch === "function") {
          const res = await fetch(input.imageUrl).catch(() => undefined);
          if (res?.ok) {
            const fetched = await res.blob();
            const png = await blobToPngBlob(fetched);
            if (png) return png;
          }
        }
        const img = await loadImageElement(input.imageUrl);
        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(img, 0, 0);
            const png = await new Promise<Blob | null>((resolve) =>
              typeof canvas.toBlob === "function" ? canvas.toBlob((b) => resolve(b), "image/png") : resolve(null),
            );
            if (png) return png;
          }
        }
      }
      throw new Error("Could not encode PNG");
    };
    await navigator.clipboard.write([new ClipboardItem({ "image/png": buildPng() })]);
    return true;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename: string, content: string, mime = "text/html;charset=utf-8"): void {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
