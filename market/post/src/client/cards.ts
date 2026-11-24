// Browser-side helpers for `@pol-market/post`'s interface plugin (`client/index.ts`):
// renders pure-text thread segments onto 1080×1350 (4:5) offscreen canvases as
// `image/jpeg` bytes for Instagram carousel publishing, reads selected image files,
// and copies links to the clipboard.

import type { ThreadSegment } from "../model.ts";

// Minimal valid 1×1 JPEG fallback for headless/happy-dom test environments without 2D canvas.
const MINIMAL_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14,
  0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12, 0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33,
  0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
  0x7f, 0xff, 0xd9,
]);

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

/** Renders one 1080×1350 (4:5) minimalist typography card as `image/jpeg` bytes. */
export async function renderSlideJpeg(opts: {
  readonly text: string;
  readonly handle: string;
  readonly index: number;
  readonly total: number;
  readonly dark: boolean;
  readonly footer: string;
}): Promise<Uint8Array> {
  if (typeof document === "undefined") return MINIMAL_JPEG;
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return MINIMAL_JPEG;

  const bg = opts.dark ? "#101828" : "#f8f9fc";
  const fg = opts.dark ? "#f8f9fc" : "#101828";
  const muted = opts.dark ? "#98a2b3" : "#667085";

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1080, 1350);

  ctx.fillStyle = muted;
  ctx.font = '500 34px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(`@${opts.handle.replace(/^@/, "")}`, 96, 132);

  ctx.fillStyle = fg;
  ctx.font = '500 46px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  const lines = wrapParagraphs(ctx, opts.text.trim(), 888).slice(0, 14);
  let y = 260;
  for (const line of lines) {
    if (line === "") {
      y += 34;
      continue;
    }
    ctx.fillText(line, 96, y);
    y += 68;
  }

  ctx.fillStyle = muted;
  ctx.font = '400 30px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(opts.footer, 96, 1254);
  if (opts.total > 1) {
    const pager = `${opts.index + 1} / ${opts.total}`;
    const w = ctx.measureText(pager).width;
    ctx.fillText(pager, 984 - w, 1254);
  }

  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92);
  });
  if (!blob) return MINIMAL_JPEG;
  return new Uint8Array(await blob.arrayBuffer());
}

/** Renders all non-empty segments into 4:5 JPEG card byte arrays (up to 10 slides). */
export async function renderThreadSlides(opts: {
  readonly segments: readonly ThreadSegment[];
  readonly handle: string;
  readonly dark: boolean;
  readonly footer: string;
}): Promise<Uint8Array[]> {
  const nonEmpty = opts.segments.filter((s) => s.text.trim().length > 0).slice(0, 10);
  const out: Uint8Array[] = [];
  for (let i = 0; i < nonEmpty.length; i++) {
    const seg = nonEmpty[i];
    if (!seg) continue;
    out.push(
      await renderSlideJpeg({
        text: seg.text,
        handle: opts.handle,
        index: i,
        total: nonEmpty.length,
        dark: opts.dark,
        footer: opts.footer,
      }),
    );
  }
  return out;
}

export async function readFileBytes(file: File): Promise<{ bytes: Uint8Array; mime: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = file.type?.startsWith("image/") ? file.type : "image/jpeg";
  return { bytes, mime };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back when clipboard permission is unavailable.
  }
  return false;
}
