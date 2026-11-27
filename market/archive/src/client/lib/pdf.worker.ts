// pdf.js on a thread of its own. The device page freezes the language's shared objects before anything else runs
// (packages/boot sandbox/page.ts, `lockdown()`), and pdf.js changes some of them as it loads: the legacy build's
// core-js assigns to WeakMap and Function.prototype.toString, the modern build adds Iterator.prototype.join. On the
// page that throws ("Cannot assign to read only property 'get' of object '[object WeakMap]'") and no PDF opens.
// A dedicated worker is a realm of its own that is not locked down, the same standing as pdf.js's own parsing
// worker. Only bytes, numbers, strings, blobs and bitmaps cross, by structured clone, so none of this realm's
// objects reach the page.
//
// The page and this worker talk over a MessageChannel handed over in the first message: pdf.js here runs its
// parsing half in this same thread (there is no window, so it sets up its "fake worker"), and that half binds to
// this global's messages.

import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import workerSrc from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export type PdfAsk =
  | { readonly id: number; readonly op: "open"; readonly bytes: Uint8Array }
  /** Draws a page `width` device pixels wide. */
  | { readonly id: number; readonly op: "draw"; readonly page: number; readonly width: number }
  | { readonly id: number; readonly op: "text"; readonly page: number }
  /** The first page `width` pixels wide, as a WebP (or what the browser encodes instead). */
  | { readonly id: number; readonly op: "cover"; readonly width: number };

export type PdfAnswer =
  /** The first page's size at scale 1, in PDF points. */
  | { readonly id: number; readonly kind: "opened"; readonly count: number; readonly width: number; readonly height: number }
  | { readonly id: number; readonly kind: "drawn"; readonly bitmap: ImageBitmap }
  | { readonly id: number; readonly kind: "text"; readonly text: string }
  | { readonly id: number; readonly kind: "cover"; readonly blob: Blob | null }
  | { readonly id: number; readonly kind: "failed"; readonly message: string };

/** The handover: the page's end of the channel this worker answers on. */
export interface PdfHello {
  readonly port: MessagePort;
}

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

/** Canvases for pdf.js's own scratch work (patterns, masks): there is no document here. */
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

/** pdf.js's SVG filters need a document; without one every filter is "none", as pdf.js's own base factory says. */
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

/** A page drawn onto an OffscreenCanvas: pdf.js takes one at run time (it asks the canvas for its own 2D context),
 *  though its types name only HTMLCanvasElement. A page is one of these as it stands. */
interface Drawable {
  getViewport(params: { scale: number }): ReturnType<Page["getViewport"]>;
  render(params: {
    canvas: OffscreenCanvas | HTMLCanvasElement | null;
    viewport: ReturnType<Page["getViewport"]>;
    annotationMode?: number | undefined;
  }): { promise: Promise<void> };
}

/** Answers the page on `port`: one PDF per worker, opened by the first ask. */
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

  /** Draws page `i` `width` pixels wide onto a canvas of its own. */
  const drawn = async (i: number, width: number): Promise<OffscreenCanvas> => {
    const p: Drawable = await page(i);
    const v1 = p.getViewport({ scale: 1 });
    const v = p.getViewport({ scale: width / v1.width });
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(v.width)), Math.max(1, Math.floor(v.height)));
    await p.render({ canvas, viewport: v, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
    return canvas;
  };

  const answer = async (ask: PdfAsk): Promise<void> => {
    try {
      if (ask.op === "open") {
        // isEvalSupported: no fonts compiled with eval. disableFontFace: glyphs are drawn as paths, since FontFace
        // needs a document's font set; that also turns off system fonts, so a PDF is drawn from its own fonts.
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
        const bitmap = (await drawn(ask.page, ask.width)).transferToImageBitmap();
        port.postMessage({ id: ask.id, kind: "drawn", bitmap } satisfies PdfAnswer, [bitmap]);
      } else if (ask.op === "text") {
        const content = await (await page(ask.page)).getTextContent();
        const text = content.items
          .map((x) => ("str" in x ? x.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 20000);
        port.postMessage({ id: ask.id, kind: "text", text } satisfies PdfAnswer);
      } else {
        const blob = await (await drawn(0, ask.width)).convertToBlob({ type: "image/webp", quality: 0.82 });
        port.postMessage({ id: ask.id, kind: "cover", blob } satisfies PdfAnswer);
      }
    } catch (err) {
      port.postMessage({ id: ask.id, kind: "failed", message: err instanceof Error ? err.message : String(err) } satisfies PdfAnswer);
    }
  };

  port.onmessage = (e: MessageEvent<PdfAsk>) => void answer(e.data);
};

/* pdf.js's parsing half listens on this global too; only the first message carrying a port is the page's. */
const hello = (event: MessageEvent<Partial<PdfHello>>): void => {
  const handed = event.data?.port;
  if (!(handed instanceof MessagePort)) return;
  removeEventListener("message", hello);
  serve(handed);
};
addEventListener("message", hello);
