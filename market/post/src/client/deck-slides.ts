import { buildDeckChapters, type DeckChapter } from "@pol/app-kit";
import { createPdfWorker, type PdfAnswer, type PdfAsk, type PdfHello } from "@pol/ui-kit/pdf-worker";
import type { DeckSlideAttachment, DraftFormat, MaterialItem, MediaAttachment, MediaOrigin } from "../model.ts";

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

type El = Record<string, unknown>;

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

function extractPptxSlideText(slide: El | undefined): string {
  if (!slide) return "";
  const out: string[] = [];
  const walk = (e: El | undefined, depth = 0): void => {
    if (!e || depth > 8) return;
    if (typeof e.content === "string") {
      const t = plainHtml(e.content);
      if (t) out.push(t);
    }
    if (Array.isArray(e.data)) {
      for (const row of e.data) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          if (cell && typeof cell === "object" && "text" in cell && typeof (cell as { text?: unknown }).text === "string") {
            const t = plainHtml((cell as { text: string }).text);
            if (t) out.push(t);
          }
        }
      }
    }
    if (Array.isArray(e.elements)) {
      for (const child of e.elements) {
        if (child && typeof child === "object") walk(child as El, depth + 1);
      }
    }
  };
  const layoutEls = Array.isArray(slide.layoutElements) ? slide.layoutElements : [];
  const els = Array.isArray(slide.elements) ? slide.elements : [];
  for (const raw of [...layoutEls, ...els]) {
    if (raw && typeof raw === "object") walk(raw as El);
  }
  return out.join("\n").slice(0, 10_000);
}

function loadDataImg(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined" || !src.startsWith("data:image/")) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function drawPptxSlideToCanvas(slide: El | undefined, size: El, canvas: HTMLCanvasElement, targetWidth: number): Promise<void> {
  const baseW = Math.max(100, num(size.width, 960) * PT);
  const baseH = Math.max(100, num(size.height, 540) * PT);
  const scale = targetWidth / baseW;
  const outW = Math.max(1, Math.round(targetWidth));
  const outH = Math.max(1, Math.round(baseH * scale));
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const fill = slide?.fill as El | undefined;
  const bg =
    fill?.type === "color"
      ? colorOf(fill.value, "#FAF9F5")
      : fill?.type === "gradient" && Array.isArray((fill.value as El | undefined)?.colors)
        ? colorOf(((fill.value as { colors: El[] }).colors[0] as El | undefined)?.color, "#FAF9F5")
        : "#FAF9F5";
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, outW, outH);

  if (fill?.type === "image") {
    const fv = fill.value as El | undefined;
    const b64 = typeof fv?.base64 === "string" ? fv.base64 : typeof fv?.picBase64 === "string" ? fv.picBase64 : "";
    const bgImg = b64 ? await loadDataImg(b64) : null;
    if (bgImg) ctx.drawImage(bgImg, 0, 0, outW, outH);
  }

  const drawElement = async (e: El, ox = 0, oy = 0, depth = 0): Promise<void> => {
    if (depth > 6) return;
    const x = (ox + num(e.left)) * PT * scale;
    const y = (oy + num(e.top)) * PT * scale;
    const w = Math.max(0, num(e.width) * PT * scale);
    const h = Math.max(0, num(e.height) * PT * scale);
    const type = String(e.type ?? "");

    if (type === "group" && Array.isArray(e.elements)) {
      for (const child of e.elements) {
        if (child && typeof child === "object") await drawElement(child as El, ox + num(e.left), oy + num(e.top), depth + 1);
      }
      return;
    }

    if (type === "image" && typeof e.src === "string") {
      const img = await loadDataImg(e.src);
      if (img && w > 0 && h > 0) ctx.drawImage(img, x, y, w, h);
      return;
    }

    const ef = e.fill as El | undefined;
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

    if (typeof e.content === "string" && w > 12) {
      const rawText = plainHtml(e.content);
      if (rawText) {
        const fontMatch = /font-size\s*:\s*([\d.]+)\s*(pt|px)/i.exec(e.content);
        const rawSize = fontMatch ? Number.parseFloat(fontMatch[1] ?? "18") : 18;
        const unit = (fontMatch?.[2] ?? "pt").toLowerCase();
        const pxSize = Math.max(12, Math.round((unit === "pt" ? rawSize * PT : rawSize) * scale));
        const colorMatch = /color\s*:\s*(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))/i.exec(e.content);
        ctx.fillStyle = colorMatch?.[1] ?? "#171C23";
        ctx.font = `600 ${pxSize}px -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif`;
        const pad = Math.round(8 * scale);
        const maxLineW = Math.max(20, w - pad * 2);
        const lineH = Math.round(pxSize * 1.38);
        let cy = y + pad + pxSize;
        for (const para of rawText.split("\n")) {
          let line = "";
          for (const ch of para) {
            const cand = line + ch;
            if (ctx.measureText(cand).width > maxLineW && line) {
              if (cy <= y + h + lineH) ctx.fillText(line, x + pad, cy);
              cy += lineH;
              line = ch;
            } else {
              line = cand;
            }
          }
          if (line && cy <= y + h + lineH) {
            ctx.fillText(line, x + pad, cy);
            cy += lineH;
          }
        }
      }
    }
  };

  const layoutEls = Array.isArray(slide?.layoutElements) ? slide.layoutElements : [];
  const els = Array.isArray(slide?.elements) ? slide.elements : [];
  for (const raw of [...layoutEls, ...els]) {
    if (raw && typeof raw === "object") await drawElement(raw as El);
  }
}

async function canvasToJpegBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | undefined> {
  if (typeof canvas.toBlob !== "function") return undefined;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92));
  if (!blob) return undefined;
  return new Uint8Array(await blob.arrayBuffer());
}

async function openPdfDeckSlidesWorker(bytes: Uint8Array): Promise<OpenedDeckSlides> {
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
    if (!w) return;
    clearTimeout(w.timer);
    waiting.delete(a.id);
    if (a.kind === "failed") w.no(new Error(a.message));
    else w.ok(a);
  };
  port.onmessageerror = () => failAll(new Error("PDF worker message error"));
  worker.addEventListener("error", () => failAll(new Error("PDF worker failed")));
  const hello: PdfHello = { port: channel.port2 };
  worker.postMessage(hello, [channel.port2]);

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

  const copy = bytes.slice();
  const opened = await ask((id) => ({ id, op: "open", bytes: copy }), [copy.buffer]).catch((err: unknown) => {
    close();
    throw err;
  });
  if (opened.kind !== "opened") {
    close();
    throw new Error("PDF could not be opened");
  }

  const slideTexts = new Map<number, string>();
  const textLimit = Math.min(opened.count, 24);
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

async function openPdfDeckSlidesDirect(bytes: Uint8Array): Promise<OpenedDeckSlides> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!pdfjs.GlobalWorkerOptions.workerPort && typeof Worker !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerPort = createPdfWorker();
  }
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    enableXfa: false,
    disableAutoFetch: true,
    disableFontFace: true,
  });
  const doc = await task.promise;
  const firstPage = await doc.getPage(1);
  const firstViewport = firstPage.getViewport({ scale: 1 });
  const ratio = firstViewport.width > 0 ? firstViewport.height / firstViewport.width : 9 / 16;
  const slideTexts = new Map<number, string>();
  const textLimit = Math.min(doc.numPages, 24);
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
  const renderPageToCanvas = async (page: number, canvas: HTMLCanvasElement, targetWidth: number): Promise<void> => {
    const clamped = Math.max(1, Math.min(doc.numPages, page));
    const pg = await doc.getPage(clamped);
    const v1 = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: Math.max(200, targetWidth) / Math.max(1, v1.width) });
    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    await pg.render({ canvas, viewport: vp, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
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
      if (typeof document === "undefined") return undefined;
      const canvas = document.createElement("canvas");
      await renderPageToCanvas(page, canvas, width);
      const jpeg = await canvasToJpegBytes(canvas);
      if (!jpeg) return undefined;
      return { bytes: jpeg, width: canvas.width, height: canvas.height };
    },
    close() {
      void task.destroy().catch(() => {});
    },
  };
}

async function openPdfDeckSlides(bytes: Uint8Array): Promise<OpenedDeckSlides> {
  if (typeof Worker !== "undefined") {
    try {
      return await openPdfDeckSlidesWorker(bytes);
    } catch {}
  }
  return openPdfDeckSlidesDirect(bytes);
}

async function openPptxDeckSlides(bytes: Uint8Array): Promise<OpenedDeckSlides> {
  const { parse } = await import("pptxtojson");
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const json = (await parse(buf, { imageMode: "base64", videoMode: "none", audioMode: "none" })) as El;
  const size: El = (json.size as El | undefined) ?? { width: 960, height: 540 };
  const slides: El[] = Array.isArray(json.slides) ? (json.slides as El[]) : [];
  const slideTexts = new Map<number, string>();
  for (let i = 0; i < slides.length; i++) {
    const t = extractPptxSlideText(slides[i]);
    if (t) slideTexts.set(i + 1, t);
  }
  const ratio = num(size.height, 540) / Math.max(1, num(size.width, 960));

  return {
    count: Math.max(1, slides.length),
    ratio,
    slideTexts,
    async drawToCanvas(page, canvas, width) {
      const idx = Math.max(0, Math.min(slides.length - 1, page - 1));
      await drawPptxSlideToCanvas(slides[idx], size, canvas, width);
    },
    async renderSlideJpeg(page, width = 1600) {
      if (typeof document === "undefined") return undefined;
      const idx = Math.max(0, Math.min(slides.length - 1, page - 1));
      const canvas = document.createElement("canvas");
      await drawPptxSlideToCanvas(slides[idx], size, canvas, width);
      const jpeg = await canvasToJpegBytes(canvas);
      if (!jpeg) return undefined;
      return { bytes: jpeg, width: canvas.width, height: canvas.height };
    },
    close() {},
  };
}

export async function openDeckSlides(bytes: Uint8Array, mime: string): Promise<OpenedDeckSlides | undefined> {
  if (typeof window === "undefined") return undefined;
  const lower = mime.trim().toLowerCase();
  try {
    if (lower === "application/pdf" && typeof Worker !== "undefined") {
      return await openPdfDeckSlides(bytes);
    }
    if (lower.includes("presentation") || lower.includes("powerpoint") || lower.endsWith("pptx")) {
      return await openPptxDeckSlides(bytes);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function extractDeckAssetsForDraft(input: {
  readonly item: MaterialItem;
  readonly format: DraftFormat;
  readonly preloadedChapters?: readonly DeckChapter[];
  readonly openedDeck?: OpenedDeckSlides;
  readonly loadDeckChapters?: (itemId: string) => Promise<readonly DeckChapter[]>;
  readonly readMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly saveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
}): Promise<{
  readonly chapters: readonly DeckChapter[];
  readonly slides: readonly DeckSlideAttachment[];
  readonly slideTexts: Readonly<Record<number, string>>;
}> {
  const { item, format, preloadedChapters, loadDeckChapters, readMaterialFile, saveMedia } = input;
  let activeSlides = input.openedDeck;
  let ownsSlides = false;
  const deckFiles = item.deck?.files ?? [];
  const firstFile = deckFiles[0];

  try {
    if (!activeSlides && firstFile && readMaterialFile && !firstFile.type.toLowerCase().startsWith("image/")) {
      const bytes = await readMaterialFile(firstFile.cid).catch(() => undefined);
      if (bytes) {
        activeSlides = await openDeckSlides(bytes, firstFile.type);
        ownsSlides = Boolean(activeSlides);
      }
    }

    const totalPages = Math.max(1, activeSlides?.count ?? item.deck?.pages ?? Math.max(1, deckFiles.length));
    let chapters = preloadedChapters ?? [];
    if (chapters.length === 0 && loadDeckChapters) {
      chapters = await loadDeckChapters(item.id).catch(() => []);
    }
    if (chapters.length === 0 || (chapters.length === 1 && activeSlides && activeSlides.slideTexts.size > 1)) {
      chapters = buildDeckChapters({
        title: item.title,
        ...(item.excerpt ? { about: item.excerpt } : {}),
        pages: totalPages,
        ...(item.deck?.flips ? { flips: item.deck.flips } : {}),
        ...(item.deck?.flipEnd !== undefined ? { flipEnd: item.deck.flipEnd } : {}),
        ...(activeSlides && activeSlides.slideTexts.size > 0 ? { slideTexts: activeSlides.slideTexts } : {}),
      });
    }

    const maxSlides = format === "article" ? 20 : 6;
    const distinctPages = [...new Set(chapters.map((c) => c.slide).filter((p) => p >= 1 && p <= totalPages))];
    const targetPages =
      distinctPages.length <= maxSlides
        ? distinctPages
        : Array.from({ length: maxSlides }, (_, idx) => distinctPages[Math.floor((idx * distinctPages.length) / maxSlides)]).filter(
            (page): page is number => page !== undefined,
          );
    if (targetPages.length === 0) targetPages.push(1);

    const slides: DeckSlideAttachment[] = [];
    const origin: MediaOrigin = item.source === "private" ? "pod" : "archive";

    if (activeSlides) {
      for (const page of targetPages) {
        const rendered = await activeSlides.renderSlideJpeg(page, 1600);
        if (!rendered) continue;
        const saved = await saveMedia(rendered.bytes, "image/jpeg", `${item.title} — P${page}`, {
          origin,
          fromRef: item.ref,
          width: rendered.width,
          height: rendered.height,
        });
        slides.push({ page, media: saved });
      }
    } else if (deckFiles.some((f) => f.type.toLowerCase().startsWith("image/"))) {
      const imgFiles = deckFiles.filter((f) => f.type.toLowerCase().startsWith("image/"));
      for (const page of targetPages) {
        const f = imgFiles[page - 1];
        if (!f) continue;
        slides.push({
          page,
          media: {
            cid: f.cid,
            mime: f.type,
            alt: `${item.title} — P${page}`,
            origin,
            fromRef: item.ref,
          },
        });
      }
    }

    const slideTexts: Record<number, string> = {};
    if (activeSlides) {
      for (const [k, v] of activeSlides.slideTexts.entries()) {
        slideTexts[k] = v;
      }
    }

    return { chapters, slides, slideTexts };
  } finally {
    if (ownsSlides) activeSlides?.close();
  }
}
