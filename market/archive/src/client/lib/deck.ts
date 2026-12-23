import { presentationBinary, presentationFile, readPresentationPages } from "@pol/app-kit";
import { createPdfWorker, type PdfAnswer, type PdfAsk, type PdfHello } from "@pol/ui-kit/pdf-worker";

import { readPptx } from "./pptx-reader.ts";

export interface Deck {
  readonly kind: "pdf" | "pptx" | "ppt" | "key";
  readonly count: number;
  ratio(i: number): number;
  draw(i: number, el: HTMLCanvasElement | HTMLIFrameElement, width: number): Promise<void> | void;
  text(i: number, includeNotes?: boolean): Promise<string>;
  cover(width?: number, page?: number): Promise<Blob | null>;
  close(): void;
}

const PT = 4 / 3;
const HEX_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|transparent)$/i;
const TAGS = new Set(["p", "span", "div", "br", "b", "strong", "i", "em", "u", "s", "sub", "sup", "ul", "ol", "li", "a"]);
const VOID = new Set(["br"]);

type El = Record<string, any>;

const escAttr = (s: string): string => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const color = (v: unknown): string => (typeof v === "string" && HEX_COLOR.test(v.trim()) ? v.trim() : "");
const dataImage = (v: unknown): string =>
  typeof v === "string" && /^data:image\/(png|jpeg|gif|webp|bmp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : "";

function cleanStyle(style: unknown): string {
  return String(style || "")
    .replace(/url\s*\([^)]*\)/gi, "none")
    .replace(/expression\s*\(/gi, "")
    .replace(/@import/gi, "")
    .replace(/[<>]/g, "")
    .replace(
      /(font-family\s*:\s*)([^;]+)/gi,
      (_m, k: string, v: string) => `${k}${v.trim()}, system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif`,
    );
}

const text = (s: string): string =>
  s
    .replace(/&nbsp;|\u00a0/g, " ")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

function clean(html: unknown): string {
  let out = "";
  const src = String(html || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|template|iframe|object|svg|math)\b[\s\S]*?<\/\1\s*>/gi, "");
  let i = 0;
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    out += text(src.slice(i, m.index));
    i = re.lastIndex;
    const close = m[1];
    let tag = (m[2] ?? "").toLowerCase();
    const attrs = m[3];
    if (!TAGS.has(tag)) continue;
    if (tag === "a") tag = "span";
    if (close) {
      if (!VOID.has(tag)) out += `</${tag}>`;
      continue;
    }
    const st = /\sstyle\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs || "");
    const style = st ? cleanStyle(st[2] ?? st[3]) : "";
    out += `<${tag}${style ? ` style="${escAttr(style)}"` : ""}>`;
  }
  return out + text(src.slice(i));
}

function fillCss(fill: El | undefined): string {
  if (!fill || typeof fill !== "object") return "";
  if (fill.type === "color") {
    const c = color(fill.value);
    return c ? `background:${c};` : "";
  }
  if (fill.type === "image") {
    const u = dataImage(fill.value?.base64 || fill.value?.picBase64);
    return u ? `background:url("${u}") center/cover no-repeat;` : "";
  }
  if (fill.type === "gradient" && Array.isArray(fill.value?.colors)) {
    const stops = (fill.value.colors as El[])
      .map((c) => {
        const k = color(c.color);
        const p = Number.parseFloat(c.pos);
        return k ? `${k} ${Number.isFinite(p) ? p : 0}%` : "";
      })
      .filter(Boolean);
    if (stops.length > 1)
      return fill.value.path === "line" || !fill.value.path
        ? `background:linear-gradient(${num(fill.value.rot) + 90}deg, ${stops.join(", ")});`
        : `background:radial-gradient(${stops.join(", ")});`;
    return stops.length ? `background:${(stops[0] ?? "").split(" ")[0]};` : "";
  }
  if (fill.type === "pattern") {
    const c = color(fill.value?.backgroundColor);
    return c ? `background:${c};` : "";
  }
  return "";
}
const fillColor = (fill: El | undefined): string =>
  fill?.type === "color" ? color(fill.value) : fill?.type === "gradient" ? color(fill.value?.colors?.[0]?.color) : "";
const border = (e: El): string =>
  num(e.borderWidth) > 0 && color(e.borderColor)
    ? `border:${num(e.borderWidth)}pt ${["dashed", "dotted"].includes(e.borderType) ? e.borderType : "solid"} ${color(e.borderColor)};`
    : "";
const turn = (e: El): string => {
  const r = num(e.rotate);
  const h = e.isFlipH ? -1 : 1;
  const v = e.isFlipV ? -1 : 1;
  return r || h < 0 || v < 0 ? `transform:rotate(${r}deg) scale(${h},${v});` : "";
};
const at = (e: El): string =>
  `left:${num(e.left)}pt;top:${num(e.top)}pt;width:${Math.max(0, num(e.width))}pt;height:${Math.max(0, num(e.height))}pt;`;
const VALIGN: Readonly<Record<string, string>> = {
  up: "flex-start",
  top: "flex-start",
  mid: "center",
  middle: "center",
  down: "flex-end",
  bottom: "flex-end",
};
const inset = (e: El): string => {
  const x: El = e.textInset || {};
  return `padding:${num(x.t, 3.6)}pt ${num(x.r, 7.2)}pt ${num(x.b, 3.6)}pt ${num(x.l, 7.2)}pt;`;
};
const words = (e: El): string =>
  `<div class="tx" style="justify-content:${VALIGN[e.vAlign] || "flex-start"};${inset(e)}${e.isVertical ? "writing-mode:vertical-rl;" : ""}">${clean(e.content)}</div>`;
const VALIGN_TD: Readonly<Record<string, string>> = { up: "top", mid: "middle", down: "bottom" };

function element(e: El | undefined, depth = 0): string {
  if (!e || typeof e !== "object" || depth > 8) return "";
  switch (e.type) {
    case "text": {
      const f = fillCss(e.fill);
      const b = border(e);
      return `<div class="el" style="${at(e)}${turn(e)}${f}${b}${!f && !b ? "overflow:visible;" : ""}">${words(e)}</div>`;
    }
    case "shape": {
      const path = typeof e.path === "string" && /^[MmLlHhVvCcSsQqTtAaZz0-9\s.,eE+-]*$/.test(e.path) ? e.path : "";
      if (!path) return `<div class="el" style="${at(e)}${turn(e)}${fillCss(e.fill)}${border(e)}">${words(e)}</div>`;
      const vb: El = e.pathViewBox || { x: 0, y: 0, width: num(e.width), height: num(e.height) };
      const stroke =
        num(e.borderWidth) > 0 && color(e.borderColor) ? `stroke="${color(e.borderColor)}" stroke-width="${num(e.borderWidth) * PT}"` : "";
      const fill = e.strokeOnly ? "none" : fillColor(e.fill) || "none";
      return `<div class="el" style="${at(e)}${turn(e)}overflow:visible"><svg class="shp" viewBox="${num(vb.x)} ${num(vb.y)} ${Math.max(1, num(vb.width))} ${Math.max(1, num(vb.height))}" preserveAspectRatio="none"><path d="${path}" fill="${fill}" ${stroke} vector-effect="non-scaling-stroke"/></svg>${words(e)}</div>`;
    }
    case "image":
    case "math": {
      const src = dataImage(e.type === "math" ? e.picBase64 : e.base64);
      if (!src) return `<div class="el ph" style="${at(e)}"></div>`;
      const r: El = e.rect || {};
      const l = num(r.l);
      const t = num(r.t);
      const w = 100 - l - num(r.r);
      const h = 100 - t - num(r.b);
      const crop =
        w > 0 && h > 0 && (l || t || w < 100 || h < 100)
          ? `position:absolute;width:${(100 / w) * 100}%;height:${(100 / h) * 100}%;left:${(-l / w) * 100}%;top:${(-t / h) * 100}%;`
          : "width:100%;height:100%;";
      return `<div class="el" style="${at(e)}${turn(e)}${border(e)}${e.geom === "ellipse" ? "border-radius:50%;" : ""}"><img alt="" src="${src}" style="${crop}object-fit:fill"></div>`;
    }
    case "table": {
      const colWidths: readonly unknown[] = Array.isArray(e.colWidths) ? e.colWidths : [];
      const cols = colWidths.map((w) => `<col style="width:${num(w)}pt">`).join("");
      const dataRows: readonly unknown[] = Array.isArray(e.data) ? e.data : [];
      const rows = dataRows
        .map(
          (row, i) =>
            `<tr style="height:${num(e.rowHeights?.[i])}pt">${(Array.isArray(row) ? (row as El[]) : [])
              .map((c) => {
                if (!c || c.hMerge || c.vMerge) return "";
                const b: El = c.borders || {};
                const side = (k: string): string =>
                  b[k] && color(b[k].borderColor) ? `border-${k}:${num(b[k].borderWidth, 1)}pt solid ${color(b[k].borderColor)};` : "";
                const span = `${c.colSpan > 1 ? ` colspan="${Math.min(50, c.colSpan | 0)}"` : ""}${c.rowSpan > 1 ? ` rowspan="${Math.min(50, c.rowSpan | 0)}"` : ""}`;
                return `<td${span} style="vertical-align:${VALIGN_TD[c.vAlign] || "top"};${color(c.fillColor) ? `background:${color(c.fillColor)};` : ""}${color(c.fontColor) ? `color:${color(c.fontColor)};` : ""}${c.fontBold ? "font-weight:bold;" : ""}${["top", "bottom", "left", "right"].map(side).join("")}">${clean(c.text)}</td>`;
              })
              .join("")}</tr>`,
        )
        .join("");
      return `<div class="el" style="${at(e)}"><table><colgroup>${cols}</colgroup>${rows}</table></div>`;
    }
    case "group":
    case "diagram":
      return `<div class="el" style="${at(e)}${turn(e)}overflow:visible">${(Array.isArray(e.elements) ? (e.elements as El[]) : [])
        .slice(0, 400)
        .map((x) => element(x, depth + 1))
        .join("")}</div>`;
    default:
      return `<div class="el ph" style="${at(e)}"></div>`;
  }
}

function slideDoc(slide: El | undefined, size: El | undefined, scale = 1): string {
  const W = Math.max(1, num(size?.width, 960));
  const H = Math.max(1, num(size?.height, 540));
  const els = [
    ...(Array.isArray(slide?.layoutElements) ? (slide.layoutElements as El[]) : []),
    ...(Array.isArray(slide?.elements) ? (slide.elements as El[]) : []),
  ]
    .slice(0, 800)
    .sort((a, b) => num(a?.order) - num(b?.order));
  const bg = fillCss(slide?.fill) || "background:#fff;";
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">` +
    `<style>html,body{margin:0;padding:0;overflow:hidden;background:#fff}` +
    `.sl{position:relative;width:${W}pt;height:${H}pt;transform:scale(${num(scale, 1)});transform-origin:0 0;overflow:hidden;color:#000;` +
    `font-family:system-ui,-apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif;${bg}}` +
    `.el{position:absolute;box-sizing:border-box;overflow:hidden}.tx{position:relative;display:flex;flex-direction:column;width:100%;height:100%;box-sizing:border-box;word-wrap:break-word}` +
    `.tx p{margin:0;white-space:pre-wrap;word-break:normal;overflow-wrap:break-word}.shp{position:absolute;inset:0;width:100%;height:100%;overflow:visible}.ph{border:1pt dashed #bbb;background:#f4f4f4}` +
    `table{width:100%;height:100%;border-collapse:collapse;table-layout:fixed}td{padding:3pt 5pt;overflow:hidden}td p{margin:0}` +
    `</style></head><body><div class="sl">${els.map((e) => element(e)).join("")}</div></body></html>`
  );
}

function plain(html: unknown, lines: boolean): string {
  return String(html || "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, lines ? "\n" : " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(lines ? /[^\S\n]+/g : /\s+/g, " ")
    .trim();
}
function slideText(slide: El | undefined, includeNotes: boolean): string {
  const out: string[] = [];
  const walk = (e: El | undefined, depth = 0): void => {
    if (!e || typeof e !== "object" || depth > 8) return;
    if (typeof e.content === "string") out.push(plain(e.content, !includeNotes));
    if (Array.isArray(e.data)) {
      const dataRows: readonly unknown[] = e.data;
      for (const row of dataRows)
        for (const c of Array.isArray(row) ? (row as El[]) : [])
          if (c && typeof c.text === "string") out.push(plain(c.text, !includeNotes));
    }
    if (Array.isArray(e.elements)) for (const x of e.elements as El[]) walk(x, depth + 1);
  };
  for (const e of [...((slide?.layoutElements as El[] | undefined) || []), ...((slide?.elements as El[] | undefined) || [])]) walk(e);
  if (includeNotes && slide?.note) out.push(plain(slide.note, false));
  return out
    .filter(Boolean)
    .join(includeNotes ? " " : "\n")
    .slice(0, 20000);
}

export async function openDeck(bytes: Uint8Array, type: string): Promise<Deck> {
  const format = presentationBinary(bytes) ?? presentationFile({ type });
  if (format === "pdf") return openPdf(bytes);
  if (format !== "ppt" && format !== "key") return openPptxReader(bytes);
  const pages = await readPresentationPages(bytes, format);
  return {
    kind: format,
    count: pages.length,
    ratio: () => 9 / 16,
    draw(i, el) {
      if (!("srcdoc" in el)) return;
      const [title, ...lines] = pages[i]?.lines ?? [];
      el.srcdoc = `<meta charset="utf-8"><style>body{padding:4vw 6vw;font:2.5vw/1.45 system-ui;overflow-wrap:anywhere;color:#202124;background:white}h1{font-size:4.4vw;line-height:1.15;margin:0 0 3vw}p{margin:0 0 1.4vw}</style><h1>${escAttr(title ?? "")}</h1>${lines.map((line) => `<p>${escAttr(line)}</p>`).join("")}`;
    },
    text: async (i, includeNotes = true) => {
      const page = pages[i];
      if (!page) return "";
      return [...page.lines, ...(includeNotes && page.notes ? [page.notes] : [])].join("\n");
    },
    cover: async () => null,
    close: () => {},
  };
}

async function openPdf(bytes: Uint8Array): Promise<Deck> {
  const worker = createPdfWorker();
  const channel = new MessageChannel();
  const port = channel.port1;
  const waiting = new Map<number, { ok(a: PdfAnswer): void; no(e: Error): void }>();
  let next = 0;
  let closed = false;
  const fail = (e: Error): void => {
    for (const w of waiting.values()) w.no(e);
    waiting.clear();
  };
  port.onmessage = (event: MessageEvent<PdfAnswer>) => {
    const a = event.data;
    const w = waiting.get(a.id);
    if (!w) return;
    waiting.delete(a.id);
    if (a.kind === "failed") w.no(new Error(a.message));
    else w.ok(a);
  };
  worker.addEventListener("error", () => fail(new Error("PDF worker failed")));
  const hello: PdfHello = { port: channel.port2 };
  worker.postMessage(hello, [channel.port2]);
  const ask = (make: (id: number) => PdfAsk, transfer: Transferable[] = []): Promise<PdfAnswer> =>
    new Promise((ok, no) => {
      if (closed) return no(new Error("PDF is closed"));
      const id = next++;
      waiting.set(id, { ok, no });
      port.postMessage(make(id), transfer);
    });
  const close = (): void => {
    if (closed) return;
    closed = true;
    fail(new Error("PDF is closed"));
    port.close();
    worker.terminate();
  };

  const data = bytes.slice();
  const opened = await ask((id) => ({ id, op: "open", bytes: data }), [data.buffer]).catch((e: unknown) => {
    close();
    throw e;
  });
  if (opened.kind !== "opened") {
    close();
    throw new Error("PDF did not open");
  }
  const newestDrawOn = new WeakMap<HTMLCanvasElement, object>();
  return {
    kind: "pdf",
    count: opened.count,
    ratio: () => opened.height / opened.width,
    async draw(i, el, width) {
      const canvas = el as HTMLCanvasElement;
      const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
      const mine = {};
      newestDrawOn.set(canvas, mine);
      const a = await ask((id) => ({ id, op: "draw", page: i, width: Math.max(1, Math.floor(width * dpr)) }));
      if (a.kind !== "drawn") return;
      const { bitmap } = a;
      try {
        if (newestDrawOn.get(canvas) !== mine) return;
        const context = canvas.getContext("2d");
        if (!context) return;
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${bitmap.height / dpr}px`;
        context.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
    },
    async text(i, includeNotes = true) {
      try {
        const a = await ask((id) => ({ id, op: "text", page: i, lines: !includeNotes }));
        return a.kind === "text" ? a.text : "";
      } catch {
        return "";
      }
    },
    async cover(width = 640) {
      const a = await ask((id) => ({ id, op: "cover", width }));
      return a.kind === "cover" ? a.blob : null;
    },
    close,
  };
}

async function slideCover(slide: El | undefined, size: El, width: number): Promise<Blob | null> {
  if (!slide || typeof document === "undefined") return null;
  const w = Math.max(1, num(size.width, 960));
  const h = Math.max(1, num(size.height, 540));
  const scale = Math.min(1280, Math.max(1, width)) / (Math.max(w, h) * PT);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * PT * scale));
  canvas.height = Math.max(1, Math.round(h * PT * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const doc = new DOMParser().parseFromString(slideDoc(slide, size, scale), "text/html");
  const style = doc.querySelector("style");
  if (style) doc.body.prepend(style);
  const body = new XMLSerializer().serializeToString(doc.body);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    canvas.width +
    '" height="' +
    canvas.height +
    '"><foreignObject width="100%" height="100%">' +
    body +
    "</foreignObject></svg>";
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  ctx.drawImage(image, 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
}

async function openPptx(bytes: Uint8Array): Promise<Deck> {
  const { parse } = await import("pptxtojson/dist/index.js");
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const json = (await parse(buf, { imageMode: "base64", videoMode: "none", audioMode: "none" })) as El;
  const size: El = json.size || { width: 960, height: 540 };
  const slides: El[] = Array.isArray(json.slides) ? json.slides : [];
  return {
    kind: "pptx",
    count: slides.length,
    ratio: () => num(size.height, 540) / num(size.width, 960),
    draw(i, el, width) {
      (el as HTMLIFrameElement).srcdoc = slideDoc(slides[i], size, width / (num(size.width, 960) * PT));
    },
    text: async (i, includeNotes = true) => slideText(slides[i], includeNotes),
    cover: (width = 640, page = 0) => slideCover(slides[page], size, width).catch(() => null),
    close: () => {},
  };
}

async function openPptxReader(bytes: Uint8Array): Promise<Deck> {
  const reader = await readPptx(bytes).catch(() => null);
  if (!reader) return openPptx(bytes);
  const pending = new WeakMap<HTMLIFrameElement, object>();
  return {
    kind: "pptx",
    count: reader.count,
    ratio: () => reader.ratio,
    async draw(index, frame, width) {
      if (!("srcdoc" in frame)) return;
      const request = {};
      pending.set(frame, request);
      const { slide, size } = await reader.page(index);
      if (pending.get(frame) === request) frame.srcdoc = slideDoc(slide, size, width / (size.width * PT));
    },
    async text(index, includeNotes = true) {
      return slideText((await reader.page(index)).slide, includeNotes);
    },
    async cover(width = 640, index = 0) {
      const { slide, size } = await reader.page(index);
      return slideCover(slide, size, width).catch(() => null);
    },
    close: reader.close,
  };
}

const IDLE_MS = 30000;
export function recentPresentation() {
  let idle: { file: string; deck: Deck; timer: ReturnType<typeof setTimeout> } | undefined;
  const clear = () => {
    if (!idle) return;
    clearTimeout(idle.timer);
    idle.deck.close();
    idle = undefined;
  };
  let disposed = false;
  return {
    dispose() {
      disposed = true;
      clear();
    },
    async open(file: string, load: () => Promise<Uint8Array>): Promise<Deck> {
      let deck: Deck;
      if (idle?.file === file) {
        clearTimeout(idle.timer);
        deck = idle.deck;
        idle = undefined;
      } else {
        clear();
        deck = await openPptxReader(await load());
      }
      let closed = false;
      let failed = false;
      return {
        ...deck,
        async draw(index, el, width) {
          try {
            await deck.draw(index, el, width);
          } catch (error) {
            failed = true;
            if (idle?.deck === deck) clear();
            throw error;
          }
        },
        close() {
          if (closed) return;
          closed = true;
          if (disposed || failed) {
            deck.close();
            return;
          }
          clear();
          idle = { file, deck, timer: setTimeout(clear, IDLE_MS) };
        },
      };
    },
  };
}
