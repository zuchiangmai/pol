import type { Element as PptxElement, Slide } from "pptxtojson/dist/index.js";
import { createPdfWorker, type PdfAnswer, type PdfAsk, type PdfHello } from "./pdf-worker.ts";

export interface OpenedDeckSlides {
  readonly count: number;
  readonly ratio: number;
  readonly slideTexts: ReadonlyMap<number, string>;
  drawToCanvas(page: number, canvas: HTMLCanvasElement, width: number): Promise<void>;
  renderSlideJpeg(
    page: number,
    width?: number,
  ): Promise<{ readonly bytes: Uint8Array; readonly width: number; readonly height: number } | undefined>;
  close(): void;
}

const PDF_TEXT_PAGES = 24;

const PT = 4 / 3;
const HEX_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i;

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const colorOf = (v: unknown, fallback = ""): string => (typeof v === "string" && HEX_COLOR.test(v.trim()) ? v.trim() : fallback);
const plainHtml = (html: unknown): string =>
  String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

function elementsOf(slide: Slide): readonly PptxElement[] {
  return [...(slide.layoutElements ?? []), ...(slide.elements ?? [])];
}

function extractPptxSlideText(slide: Slide): string {
  const out: string[] = [];
  const walk = (e: PptxElement, depth = 0): void => {
    if (!e || depth > 8) return;
    if ("content" in e && e.content) out.push(plainHtml(e.content));
    if (e.type === "table") {
      for (const row of e.data) {
        for (const cell of row) if (cell?.text) out.push(plainHtml(cell.text));
      }
    }
    if ("elements" in e) for (const child of e.elements) walk(child, depth + 1);
  };
  for (const item of elementsOf(slide)) walk(item);
  return out.filter(Boolean).join("\n").slice(0, 10_000);
}

function loadDataImg(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined" || !src?.startsWith("data:image/")) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

type SlideCanvas = HTMLCanvasElement | OffscreenCanvas;
type SlideContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function wrapText(ctx: SlideContext, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const part of paragraph.trim().match(/[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|\S|\s+/gu) ?? []) {
      const next = line + part;
      if (line && ctx.measureText(next).width > width) {
        lines.push(line.trimEnd());
        line = part.trimStart();
      } else {
        line = next;
      }
    }
    if (line) lines.push(line.trimEnd());
  }
  return lines;
}

function drawText(
  ctx: SlideContext,
  html: string,
  align: string,
  scale: number,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const text = plainHtml(html);
  if (!text || width <= 0 || height <= 0) return;
  const fontMatch = /font-size\s*:\s*([\d.]+)\s*(pt|px)/i.exec(html);
  const rawSize = Number.parseFloat(fontMatch?.[1] ?? "18") || 18;
  const weight = /font-weight:\s*(bold|[6-9]00)/i.test(html) ? 600 : 400;
  const pad = Math.min(8 * scale, width * 0.04, height * 0.08);
  const maxWidth = width - pad * 2;
  const maxHeight = height - pad * 2;
  let size = Math.min(rawSize * (fontMatch?.[2]?.toLowerCase() === "px" ? 1 : PT) * scale, maxHeight / 1.15);
  let lines: string[] = [];
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  for (let attempt = 0; attempt < 12; attempt++) {
    ctx.font = `${weight} ${size}px -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif`;
    lines = wrapText(ctx, text, maxWidth);
    if (lines.length * size * 1.15 <= maxHeight || attempt === 11) break;
    size *= 0.9;
  }
  const lineHeight = size * 1.15;
  const spare = Math.max(0, maxHeight - lines.length * lineHeight);
  let top = y + pad + (align === "mid" ? spare / 2 : align === "down" ? spare : 0);
  ctx.fillStyle = /color\s*:\s*(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))/i.exec(html)?.[1] ?? "#171C23";
  ctx.textBaseline = "top";
  ctx.textAlign = /text-align:\s*center/i.test(html) ? "center" : /text-align:\s*right/i.test(html) ? "right" : "left";
  const at = x + (ctx.textAlign === "center" ? width / 2 : ctx.textAlign === "right" ? width - pad : pad);
  for (const line of lines) {
    ctx.fillText(line, at, top, maxWidth);
    top += lineHeight;
  }
  ctx.restore();
}

async function drawPptxSlideToCanvas(
  slide: Slide,
  size: { width: number; height: number },
  canvas: SlideCanvas,
  targetWidth: number,
): Promise<void> {
  const baseW = Math.max(100, num(size.width, 960) * PT);
  const baseH = Math.max(100, num(size.height, 540) * PT);
  const scale = targetWidth / baseW;
  const outW = Math.max(1, Math.round(targetWidth));
  const outH = Math.max(1, Math.round(baseH * scale));
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const fill = slide.fill;
  const background = fill?.type === "color" ? fill.value : fill?.type === "gradient" ? fill.value.colors[0]?.color : "";
  const bg = colorOf(background, "#FAF9F5");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, outW, outH);

  if (fill?.type === "image") {
    const bgImg = await loadDataImg(fill.value.base64);
    if (bgImg) ctx.drawImage(bgImg, 0, 0, outW, outH);
  }

  const drawElement = async (e: PptxElement, ox = 0, oy = 0, depth = 0): Promise<void> => {
    if (depth > 6) return;
    const x = (ox + num(e.left)) * PT * scale;
    const y = (oy + num(e.top)) * PT * scale;
    const w = Math.max(0, num(e.width) * PT * scale);
    const h = Math.max(0, num(e.height) * PT * scale);
    if (e.type === "group" || e.type === "diagram") {
      for (const child of e.elements) {
        await drawElement(child, ox + num(e.left), oy + num(e.top), depth + 1);
      }
      return;
    }

    if (e.type === "image" || e.type === "math") {
      const img = await loadDataImg(e.type === "image" ? e.base64 : e.picBase64);
      if (img && w > 0 && h > 0) ctx.drawImage(img, x, y, w, h);
      return;
    }

    if (e.type !== "shape" && e.type !== "text") return;
    const ef = e.fill;
    const shapeFill = ef?.type === "color" ? colorOf(ef.value) : "";
    if (shapeFill && w > 0 && h > 0) {
      ctx.fillStyle = shapeFill;
      ctx.fillRect(x, y, w, h);
    }
    const bw = num(e.borderWidth);
    const bc = colorOf(e.borderColor);
    if (bw > 0 && bc && w > 0 && h > 0) {
      ctx.strokeStyle = bc;
      ctx.lineWidth = Math.max(1, bw * scale);
      ctx.strokeRect(x, y, w, h);
    }

    if (e.content) drawText(ctx, e.content, e.vAlign, scale, x, y, w, h);
  };

  for (const item of elementsOf(slide)) await drawElement(item);
}

async function renderJpeg(draw: (canvas: OffscreenCanvas) => Promise<void>) {
  if (typeof OffscreenCanvas === "undefined") return undefined;
  const canvas = new OffscreenCanvas(1, 1);
  await draw(canvas);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}

async function openPdfDeckSlidesWorker(bytes: Uint8Array, extractText: boolean): Promise<OpenedDeckSlides> {
  const worker = createPdfWorker();
  const channel = new MessageChannel();
  const port = channel.port1;
  const waiting = new Map<number, { ok(a: PdfAnswer): void; no(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let next = 0;
  let closed = false;
  const failAll = (e: Error): void => {
    for (const w of waiting.values()) {
      clearTimeout(w.timer);
      w.no(e);
    }
    waiting.clear();
  };
  port.onmessage = (ev: MessageEvent<PdfAnswer>) => {
    const a = ev.data;
    const w = waiting.get(a.id);
    if (!w) {
      if (a.kind === "drawn") a.bitmap.close();
      return;
    }
    clearTimeout(w.timer);
    waiting.delete(a.id);
    if (a.kind === "failed") w.no(new Error(a.message));
    else w.ok(a);
  };
  port.onmessageerror = () => failAll(new Error("PDF worker message error"));
  worker.addEventListener("error", () => failAll(new Error("PDF worker failed")));

  const ask = (make: (id: number) => PdfAsk, transfer: Transferable[] = [], timeoutMs = 8_000): Promise<PdfAnswer> =>
    new Promise((ok, no) => {
      if (closed) return no(new Error("PDF closed"));
      const id = next++;
      const timer = setTimeout(() => {
        if (!waiting.has(id)) return;
        waiting.delete(id);
        no(new Error("PDF worker timed out"));
      }, timeoutMs);
      waiting.set(id, { ok, no, timer });
      port.postMessage(make(id), transfer);
    });

  const close = (): void => {
    if (closed) return;
    closed = true;
    failAll(new Error("PDF closed"));
    port.close();
    worker.terminate();
  };

  let opened: PdfAnswer;
  try {
    const hello: PdfHello = { port: channel.port2 };
    worker.postMessage(hello, [channel.port2]);
    const copy = new Uint8Array(bytes);
    opened = await ask((id) => ({ id, op: "open", bytes: copy }), [copy.buffer]);
  } catch (error) {
    close();
    throw error;
  }
  if (opened.kind !== "opened") {
    close();
    throw new Error("PDF could not be opened");
  }

  const slideTexts = new Map<number, string>();
  const textLimit = extractText ? Math.min(opened.count, PDF_TEXT_PAGES) : 0;
  for (let start = 0; start < textLimit; start += 6) {
    const batch = Array.from({ length: Math.min(6, textLimit - start) }, (_, offset) => start + offset);
    const answers = await Promise.all(
      batch.map((pageIdx) => ask((id) => ({ id, op: "text", page: pageIdx }), [], 4_000).catch(() => undefined)),
    );
    for (let j = 0; j < batch.length; j++) {
      const ans = answers[j];
      const pageIdx = batch[j];
      if (pageIdx !== undefined && ans?.kind === "text" && ans.text.trim()) {
        slideTexts.set(pageIdx + 1, ans.text.trim());
      }
    }
  }

  const ratio = opened.width > 0 ? opened.height / opened.width : 9 / 16;

  return {
    count: opened.count,
    ratio,
    slideTexts,
    async drawToCanvas(page, canvas, width) {
      const idx = Math.max(0, Math.min(opened.count - 1, page - 1));
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      const ans = await ask((id) => ({ id, op: "draw", page: idx, width: Math.max(200, Math.round(width * dpr)) }));
      if (ans.kind !== "drawn") return;
      try {
        canvas.width = ans.bitmap.width;
        canvas.height = ans.bitmap.height;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(ans.bitmap, 0, 0);
      } finally {
        ans.bitmap.close();
      }
    },
    async renderSlideJpeg(page, width = 1600) {
      const idx = Math.max(0, Math.min(opened.count - 1, page - 1));
      const ans = await ask((id) => ({ id, op: "jpeg", page: idx, width }));
      if (ans.kind !== "jpeg") return undefined;
      return { bytes: ans.bytes, width: ans.width, height: ans.height };
    },
    close,
  };
}

async function openPdfDeckSlidesDirect(bytes: Uint8Array, extractText: boolean): Promise<OpenedDeckSlides> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!pdfjs.GlobalWorkerOptions.workerPort && typeof Worker !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerPort = createPdfWorker();
  }
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    enableXfa: false,
    disableAutoFetch: true,
    disableFontFace: true,
  });
  try {
    const doc = await task.promise;
    const firstPage = await doc.getPage(1);
    const firstViewport = firstPage.getViewport({ scale: 1 });
    const ratio = firstViewport.width > 0 ? firstViewport.height / firstViewport.width : 9 / 16;
    const slideTexts = new Map<number, string>();
    const textLimit = extractText ? Math.min(doc.numPages, PDF_TEXT_PAGES) : 0;
    for (let p = 1; p <= textLimit; p++) {
      const pg = p === 1 ? firstPage : await doc.getPage(p);
      const content = await pg.getTextContent().catch(() => undefined);
      if (content) {
        const line = content.items
          .map((it) => ("str" in it && typeof it.str === "string" ? it.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (line) slideTexts.set(p, line.slice(0, 20_000));
      }
    }
    const renderPageToCanvas = async (page: number, canvas: SlideCanvas, targetWidth: number): Promise<void> => {
      const clamped = Math.max(1, Math.min(doc.numPages, page));
      const pg = await doc.getPage(clamped);
      const v1 = pg.getViewport({ scale: 1 });
      const vp = pg.getViewport({ scale: Math.max(200, targetWidth) / Math.max(1, v1.width) });
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      const drawable: {
        render(params: { canvas: SlideCanvas | null; viewport: typeof vp; annotationMode?: number | undefined }): {
          promise: Promise<void>;
        };
      } = pg;
      await drawable.render({ canvas, viewport: vp, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
    };
    return {
      count: doc.numPages,
      ratio,
      slideTexts,
      async drawToCanvas(page, canvas, width) {
        const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
        await renderPageToCanvas(page, canvas, Math.round(width * dpr));
      },
      async renderSlideJpeg(page, width = 1600) {
        return renderJpeg((canvas) => renderPageToCanvas(page, canvas, width));
      },
      close() {
        void task.destroy().catch(() => {});
      },
    };
  } catch (error) {
    await task.destroy().catch(() => {});
    throw error;
  }
}

async function openPdfDeckSlides(bytes: Uint8Array, extractText: boolean): Promise<OpenedDeckSlides> {
  if (typeof Worker !== "undefined") {
    try {
      return await openPdfDeckSlidesWorker(bytes, extractText);
    } catch {}
  }
  return openPdfDeckSlidesDirect(bytes, extractText);
}

async function openPptxDeckSlides(bytes: Uint8Array, extractText: boolean): Promise<OpenedDeckSlides> {
  const { parse } = await import("pptxtojson/dist/index.js");
  const { slides, size } = await parse(new Uint8Array(bytes).buffer, { imageMode: "base64", videoMode: "none", audioMode: "none" });
  if (!slides.length) throw new Error("No slides");
  const slideTexts = new Map<number, string>();
  if (extractText) {
    for (const [i, page] of slides.entries()) {
      const text = extractPptxSlideText(page);
      if (text) slideTexts.set(i + 1, text);
    }
  }
  const at = (page: number) => {
    const slide = slides[Math.max(0, Math.min(slides.length - 1, page - 1))];
    if (!slide) throw new Error("Presentation closed");
    return slide;
  };
  const ratio = num(size.height, 540) / Math.max(1, num(size.width, 960));

  return {
    count: slides.length,
    ratio,
    slideTexts,
    async drawToCanvas(page, canvas, width) {
      await drawPptxSlideToCanvas(at(page), size, canvas, width);
    },
    async renderSlideJpeg(page, width = 1600) {
      return renderJpeg((canvas) => drawPptxSlideToCanvas(at(page), size, canvas, width));
    },
    close() {
      slides.length = 0;
    },
  };
}

export async function openDeckSlides(
  bytes: Uint8Array,
  mime: string,
  { extractText = false }: { readonly extractText?: boolean } = {},
): Promise<OpenedDeckSlides | undefined> {
  if (typeof window === "undefined") return undefined;
  const lower = mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  try {
    if (lower === "application/pdf" && typeof Worker !== "undefined") {
      return await openPdfDeckSlides(bytes, extractText);
    }
    if (lower.includes("presentation") || lower.includes("powerpoint") || lower.endsWith("pptx")) {
      return await openPptxDeckSlides(bytes, extractText);
    }
  } catch {
    return undefined;
  }
  return undefined;
}
