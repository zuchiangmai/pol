import { createPdfWorker } from "@pol/ui-kit/pdf-worker";
import { imageShare, type TextRun, textLines, usable } from "../lib/health/ocr/pdf-text.ts";
import type { Img, OcrLine } from "../lib/health/ocr/types.ts";
import { sha256Hex } from "../lib/health/packs.ts";
import { inTime } from "../lib/limits.ts";

const MAX_SIDE = 3200;

const MAX_PAGES = 12;
const IMAGE_SHARE = 0.2;
const MAX_BYTES = 40 * 1024 * 1024;

type Page = { img: Img } | { lines: OcrLine[] };

export interface Input {
  sha: string;
  pages: Page[];
  total: number;
}

type InputError = "too_big" | "unsupported" | "unreadable" | "password" | "load";

export class InputFail extends Error {
  code: InputError;
  constructor(code: InputError) {
    super(code);
    this.code = code;
    this.name = "InputFail";
  }
}

export interface Decoders {
  image(file: Blob): Promise<Img>;
  pdf(bytes: Uint8Array): Promise<{ pages: Page[]; total: number }>;
}

const fit = (w: number, h: number) => {
  const r = Math.min(1, MAX_SIDE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * r)), h: Math.max(1, Math.round(h * r)) };
};

const realDecoders: Decoders = {
  async image(file) {
    const bmp = await inTime(createImageBitmap(file, { imageOrientation: "from-image" }), 60_000);
    const { w, h } = fit(bmp.width, bmp.height);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (!g) throw new Error("canvas");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const d = g.getImageData(0, 0, w, h);
    c.width = 0;
    c.height = 0;
    return { data: d.data, width: w, height: h };
  },
  async pdf(bytes) {
    const pdfjs = await inTime(import("pdfjs-dist/legacy/build/pdf.mjs"), 60_000);
    if (!pdfjs.GlobalWorkerOptions.workerPort) pdfjs.GlobalWorkerOptions.workerPort = createPdfWorker();
    const { PDF_ASSET_OPTIONS } = await inTime(import("./pdf-assets.ts"), 60_000);
    const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false, disableAutoFetch: true, ...PDF_ASSET_OPTIONS });
    const out: Page[] = [];
    let total = 0;
    try {
      const doc = await inTime(task.promise, 60_000);
      total = doc.numPages;
      for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
        const p = await inTime(doc.getPage(i), 60_000);
        const v1 = p.getViewport({ scale: 1 });
        const v = p.getViewport({ scale: Math.min(3, MAX_SIDE / Math.max(v1.width, v1.height)) });
        const lines = textLines(runsOf(await inTime(p.getTextContent(), 60_000), v.transform, pdfjs.Util.transform));
        if (usable(lines) && imageShare(await inTime(p.getOperatorList(), 60_000), pdfjs.OPS, v1.width * v1.height) < IMAGE_SHARE) {
          out.push({ lines });
          p.cleanup();
          continue;
        }
        const c = document.createElement("canvas");
        c.width = Math.floor(v.width);
        c.height = Math.floor(v.height);
        try {
          const g = c.getContext("2d", { willReadFrequently: true });
          if (!g) throw new Error("canvas");
          await inTime(
            p.render({ canvas: c, canvasContext: g, viewport: v, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise,
            60_000,
          );
          const d = g.getImageData(0, 0, c.width, c.height);
          out.push({ img: { data: d.data, width: c.width, height: c.height } });
        } finally {
          c.width = 0;
          c.height = 0;
          p.cleanup();
        }
      }
    } finally {
      void task.destroy();
    }
    return { pages: out, total };
  },
};

type Mat = number[];
interface TextContent {
  items: readonly unknown[];
}

function runsOf(tc: TextContent, view: Mat, mul: (a: Mat, b: Mat) => Mat): TextRun[] {
  const out: TextRun[] = [];
  for (const it of tc.items) {
    if (!it || typeof it !== "object" || !("str" in it) || !("transform" in it)) continue;
    const { str, transform, width } = it as { str: unknown; transform: unknown; width: unknown };
    if (typeof str !== "string" || !Array.isArray(transform) || typeof width !== "number") continue;
    const t = mul(view, transform as Mat);
    const [, , c = 0, dd = 0, e = 0, f = 0] = t;
    const h = Math.hypot(c, dd);
    const scale = Math.hypot(view[0] ?? 0, view[1] ?? 0);
    out.push({ str, x: e, y: f, w: width * scale, h });
  }
  return out;
}

export async function readInput(file: File, dec: Decoders = realDecoders): Promise<Input> {
  if (file.size > MAX_BYTES) throw new InputFail("too_big");
  const bytes = new Uint8Array(await inTime(file.arrayBuffer(), 60_000));
  const sha = await sha256Hex(bytes);
  const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!pdf && !file.type.startsWith("image/")) throw new InputFail("unsupported");
  try {
    const { pages, total } = pdf ? await dec.pdf(bytes) : { pages: [{ img: await dec.image(file) }], total: 1 };
    if (!pages.length) throw new InputFail("unreadable");
    return { sha, pages, total: Math.max(total, pages.length) };
  } catch (e) {
    if (e instanceof InputFail) throw e;
    console.warn("health: cannot read file", e);
    throw new InputFail(whyNot(e));
  }
}

function whyNot(e: unknown): InputError {
  const err = e as { name?: unknown; message?: unknown } | null;
  if (err?.name === "PasswordException") return "password";
  const msg = typeof err?.message === "string" ? err.message : "";
  if (/dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg)) return "load";
  return "unreadable";
}
