import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import "pdfjs-dist/legacy/build/pdf.worker.mjs";

export type PdfAsk =
  | { readonly id: number; readonly op: "open"; readonly bytes: Uint8Array }
  | { readonly id: number; readonly op: "draw"; readonly page: number; readonly width: number }
  | { readonly id: number; readonly op: "text"; readonly page: number; readonly lines?: boolean }
  | { readonly id: number; readonly op: "cover"; readonly width: number }
  | { readonly id: number; readonly op: "jpeg"; readonly page: number; readonly width: number };

export type PdfAnswer =
  | { readonly id: number; readonly kind: "opened"; readonly count: number; readonly width: number; readonly height: number }
  | { readonly id: number; readonly kind: "drawn"; readonly bitmap: ImageBitmap }
  | { readonly id: number; readonly kind: "text"; readonly text: string }
  | { readonly id: number; readonly kind: "cover"; readonly blob: Blob | null }
  | { readonly id: number; readonly kind: "jpeg"; readonly bytes: Uint8Array; readonly width: number; readonly height: number }
  | { readonly id: number; readonly kind: "failed"; readonly message: string };

export interface PdfHello {
  readonly port: MessagePort;
}

class Canvases {
  create(width: number, height: number): { canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D | null } {
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext("2d", { willReadFrequently: true }) };
  }
  reset(pair: { canvas: OffscreenCanvas | null }, width: number, height: number): void {
    if (!pair.canvas) throw new Error("Canvas is not specified");
    pair.canvas.width = width;
    pair.canvas.height = height;
  }
  destroy(pair: { canvas: OffscreenCanvas | null; context: OffscreenCanvasRenderingContext2D | null }): void {
    if (pair.canvas) pair.canvas.width = pair.canvas.height = 0;
    pair.canvas = null;
    pair.context = null;
  }
}

class NoFilters {
  addFilter(): string {
    return "none";
  }
  addHCMFilter(): string {
    return "none";
  }
  addAlphaFilter(): string {
    return "none";
  }
  addLuminosityFilter(): string {
    return "none";
  }
  addKnockoutFilter(): string {
    return "none";
  }
  addHighlightHCMFilter(): string {
    return "none";
  }
  addSelectionHCMFilter(): string {
    return "none";
  }
  addSelectionFilter(): string {
    return "none";
  }
  createSelectionStyle(): null {
    return null;
  }
  destroy(): void {}
}

type Doc = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
type Page = Awaited<ReturnType<Doc["getPage"]>>;
type Viewport = ReturnType<Page["getViewport"]>;

interface OffscreenDrawable {
  getViewport(params: { scale: number }): Viewport;
  render(params: { canvas: OffscreenCanvas | HTMLCanvasElement | null; viewport: Viewport; annotationMode?: number | undefined }): {
    promise: Promise<void>;
  };
}

const serve = (port: MessagePort): void => {
  let doc: Doc | null = null;
  const pages = new Map<number, Page>();

  const page = async (i: number): Promise<Page> => {
    if (!doc) throw new Error("No PDF is open");
    const had = pages.get(i);
    if (had) return had;
    const got = await doc.getPage(i + 1);
    pages.set(i, got);
    return got;
  };

  const drawnAtWidth = async (i: number, width: number): Promise<OffscreenCanvas> => {
    const p: OffscreenDrawable = await page(i);
    const v1 = p.getViewport({ scale: 1 });
    const v = p.getViewport({ scale: width / v1.width });
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(v.width)), Math.max(1, Math.floor(v.height)));
    await p.render({ canvas, viewport: v, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
    return canvas;
  };

  const answer = async (ask: PdfAsk): Promise<void> => {
    try {
      if (ask.op === "open") {
        const options = {
          data: ask.bytes,
          isEvalSupported: false,
          enableXfa: false,
          disableAutoFetch: true,
          disableFontFace: true,
          CanvasFactory: Canvases,
          FilterFactory: NoFilters,
        };
        doc = await pdfjs.getDocument(options as Parameters<typeof pdfjs.getDocument>[0]).promise;
        const first = (await page(0)).getViewport({ scale: 1 });
        port.postMessage({ id: ask.id, kind: "opened", count: doc.numPages, width: first.width, height: first.height } satisfies PdfAnswer);
      } else if (ask.op === "draw") {
        const bitmap = (await drawnAtWidth(ask.page, ask.width)).transferToImageBitmap();
        port.postMessage({ id: ask.id, kind: "drawn", bitmap } satisfies PdfAnswer, [bitmap]);
      } else if (ask.op === "jpeg") {
        const canvas = await drawnAtWidth(ask.page, ask.width);
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        port.postMessage({ id: ask.id, kind: "jpeg", bytes, width: canvas.width, height: canvas.height } satisfies PdfAnswer, [
          bytes.buffer,
        ]);
      } else if (ask.op === "text") {
        const content = await (await page(ask.page)).getTextContent();
        const text = content.items
          .map((x) => ("str" in x ? x.str + (ask.lines && x.hasEOL ? "\n" : "") : ""))
          .join(" ")
          .replace(ask.lines ? /[^\S\n]+/g : /\s+/g, " ")
          .trim()
          .slice(0, 20000);
        port.postMessage({ id: ask.id, kind: "text", text } satisfies PdfAnswer);
      } else {
        const blob = await (await drawnAtWidth(0, ask.width)).convertToBlob({ type: "image/webp", quality: 0.82 });
        port.postMessage({ id: ask.id, kind: "cover", blob } satisfies PdfAnswer);
      }
    } catch (err) {
      port.postMessage({ id: ask.id, kind: "failed", message: err instanceof Error ? err.message : String(err) } satisfies PdfAnswer);
    }
  };

  port.onmessage = (e: MessageEvent<PdfAsk>) => void answer(e.data);
};

const awaitPageHello = (event: MessageEvent<Partial<PdfHello>>): void => {
  const handed = event.data?.port;
  if (!(handed instanceof MessagePort)) return;
  removeEventListener("message", awaitPageHello);
  serve(handed);
};
addEventListener("message", awaitPageHello);
