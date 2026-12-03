import smartcrop from "smartcrop";
import type { CoverFocal } from "../../model.ts";

/** Computes a portrait-aware focal point `{ x, y }` (`0..100`) for an image `Blob` or `File` via `smartcrop`. */
export async function detectPortraitFocal(blob: Blob): Promise<CoverFocal> {
  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof document === "undefined") {
    return { x: 50, y: 38 };
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image load failed"));
      el.src = url;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (w <= 0 || h <= 0) return { x: 50, y: 38 };
    const res = await smartcrop.crop(img, { width: 320, height: 220 });
    const cx = ((res.topCrop.x + res.topCrop.width * 0.5) / w) * 100;
    const cy = ((res.topCrop.y + res.topCrop.height * 0.42) / h) * 100;
    return {
      x: Math.max(0, Math.min(100, Math.round(cx))),
      y: Math.max(0, Math.min(100, Math.round(cy))),
    };
  } catch {
    return { x: 50, y: 38 };
  } finally {
    URL.revokeObjectURL(url);
  }
}
