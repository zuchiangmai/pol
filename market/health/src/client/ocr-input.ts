import { sha256Hex } from "./lib/health/ocr/models.ts";
import type { Img } from "./lib/health/ocr/types.ts";

const MAX_SIDE = 3200;
const MAX_PAGES = 12;
const MAX_BYTES = 40 * 1024 * 1024;

export interface Input {
  /** 原始文件的 SHA-256（判断是不是导入过） */
  sha: string;
  pages: Img[];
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
  pdf(bytes: Uint8Array): Promise<Img[]>;
}

const fit = (w: number, h: number) => {
  const r = Math.min(1, MAX_SIDE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * r)), h: Math.max(1, Math.round(h * r)) };
};

const realDecoders: Decoders = {
  async image(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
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
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    if (!pdfjs.GlobalWorkerOptions.workerSrc)
      pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
    const { PDF_ASSET_OPTIONS } = await import("./pdf-assets.ts");
    const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false, disableAutoFetch: true, ...PDF_ASSET_OPTIONS });
    const out: Img[] = [];
    try {
      const doc = await task.promise;
      for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
        const p = await doc.getPage(i);
        const v1 = p.getViewport({ scale: 1 });
        const v = p.getViewport({ scale: Math.min(3, MAX_SIDE / Math.max(v1.width, v1.height)) });
        const c = document.createElement("canvas");
        c.width = Math.floor(v.width);
        c.height = Math.floor(v.height);
        try {
          const g = c.getContext("2d", { willReadFrequently: true });
          if (!g) throw new Error("canvas");
          await p.render({ canvas: c, canvasContext: g, viewport: v, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
          const d = g.getImageData(0, 0, c.width, c.height);
          out.push({ data: d.data, width: c.width, height: c.height });
        } finally {
          c.width = 0;
          c.height = 0;
          p.cleanup();
        }
      }
    } finally {
      void task.destroy();
    }
    return out;
  },
};

export async function readInput(file: File, dec: Decoders = realDecoders): Promise<Input> {
  if (file.size > MAX_BYTES) throw new InputFail("too_big");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha = await sha256Hex(bytes);
  const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!pdf && !file.type.startsWith("image/")) throw new InputFail("unsupported");
  try {
    const pages = pdf ? await dec.pdf(bytes) : [await dec.image(file)];
    if (!pages.length) throw new InputFail("unreadable");
    return { sha, pages };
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
