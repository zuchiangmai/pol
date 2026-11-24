/* 演示文稿：PDF、PPTX 在这台设备上逐页画出来（档案馆的文件素材用），还有第一页的字和封面。文件不出这台设备，也不连别的网站（V0.2 的 lib/deck.js）。
   - PDF：Mozilla 的 pdf.js（pdfjs-dist 的 legacy 版，老一点的浏览器也能跑），每一页画进一张 canvas。不画注释层（链接、表单），
     不让它用 eval 编字体（isEvalSupported: false）。
   - PPTX：pptxtojson 把幻灯片解析成带坐标的元素（文字、形状、图片、表格、组合），这里拼成一份独立的小页面（slideDoc），
     放进 sandbox="" 的框里（不运行脚本、不同源、不能跳转、不能弹窗），页面里一条 CSP 不许取任何外面的东西（图片只认 data:）。
     库已经把正文转义过；这里再按白名单清一遍标签和样式（clean），双保险。版式、字体、动画和 PowerPoint 会有出入，图表、视频只留一个框。
   两个库都很大，第一次打开文稿时才载入（import()），不进首屏。它们装在 @pol/ui 里（V0.2 的版本）。
   坐标：pptxtojson 给的是磅（pt），页面里照写 pt；整页先排成 W×H 磅，再按框的宽度缩放（scale 由外面算好交进来，框里不跑脚本）。
   pol: this runs on the page, in the interface plugin (index.ts opens a deck for a component); the component hands it
   the canvas or the frame it draws into, by a ref. */

/** One deck, opened: how many pages, each page's height over its width, a page drawn into a canvas (PDF) or a frame (PPTX). */
export interface Deck {
  readonly kind: "pdf" | "pptx";
  readonly count: number;
  ratio(i: number): number;
  draw(i: number, el: HTMLCanvasElement | HTMLIFrameElement, width: number): Promise<void> | void;
  /** The words on a page. */
  text(i: number): Promise<string>;
  /** The first page drawn as a picture (a deck's cover); null for a PPTX, which is drawn in a frame. */
  cover(width?: number): Promise<Blob | null>;
  close(): void;
}

export const PT = 4 / 3; // 1 磅 = 4/3 像素
const HEX_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|transparent)$/i;
/* 留下的标签：文字排版用的几样；别的标签去掉、里面的字留着 */
const TAGS = new Set(["p", "span", "div", "br", "b", "strong", "i", "em", "u", "s", "sub", "sup", "ul", "ol", "li", "a"]);
const VOID = new Set(["br"]);

/** What pptxtojson hands back for an element: its own JSON, read field by field and checked here. */
type El = Record<string, any>;

const escAttr = (s: string): string => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const color = (v: unknown): string => (typeof v === "string" && HEX_COLOR.test(v.trim()) ? v.trim() : "");
const dataImage = (v: unknown): string =>
  typeof v === "string" && /^data:image\/(png|jpeg|gif|webp|bmp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : "";

/* 一段样式：去掉能取外面东西、能跑东西的写法；字体后面补上本机的无衬线字体（演示文稿里的字体这台设备上多半没有） */
export function cleanStyle(style: unknown): string {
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

/* 标签之间的字：库给的已经是转义过的；剩下零散的 < > 再转义一遍 */
const text = (s: string): string => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* 一段 HTML：只留白名单里的标签和它们的 style；a 变成 span（框里不能跳转，也不该让人以为能点） */
export function clean(html: unknown): string {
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
    case "text":
      return `<div class="el" style="${at(e)}${turn(e)}${fillCss(e.fill)}${border(e)}">${words(e)}</div>`;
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
    default: // 图表、视频、音频：留一个框
      return `<div class="el ph" style="${at(e)}"></div>`;
  }
}

/* 一页幻灯片拼成的小页面。size 是整份的大小（磅），scale 是缩放（框宽 ÷ 页宽的像素数，外面算） */
export function slideDoc(slide: El | undefined, size: El | undefined, scale = 1): string {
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
    `.tx p{margin:0}.shp{position:absolute;inset:0;width:100%;height:100%;overflow:visible}.ph{border:1pt dashed #bbb;background:#f4f4f4}` +
    `table{width:100%;height:100%;border-collapse:collapse;table-layout:fixed}td{padding:3pt 5pt;overflow:hidden}td p{margin:0}` +
    `</style></head><body><div class="sl">${els.map((e) => element(e)).join("")}</div></body></html>`
  );
}

/* 一段 HTML 里的字（PPTX 的文字框、表格、演讲者备注）：去掉标签、解开常见的转义，空白并成一个 */
export function plain(html: unknown): string {
  return String(html || "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
/* PPTX 一页上所有的字：文字框、形状里的字、表格、组合里的，加上演讲者备注 */
export function slideText(slide: El | undefined): string {
  const out: string[] = [];
  const walk = (e: El | undefined, depth = 0): void => {
    if (!e || typeof e !== "object" || depth > 8) return;
    if (typeof e.content === "string") out.push(plain(e.content));
    if (Array.isArray(e.data)) {
      const dataRows: readonly unknown[] = e.data;
      for (const row of dataRows)
        for (const c of Array.isArray(row) ? (row as El[]) : []) if (c && typeof c.text === "string") out.push(plain(c.text));
    }
    if (Array.isArray(e.elements)) for (const x of e.elements as El[]) walk(x, depth + 1);
  };
  for (const e of [...((slide?.layoutElements as El[] | undefined) || []), ...((slide?.elements as El[] | undefined) || [])]) walk(e);
  if (slide?.note) out.push(plain(slide.note));
  return out.filter(Boolean).join(" ").slice(0, 20000);
}

/* ---------- 打开一份文稿（只在浏览器里） ---------- */
export async function openDeck(bytes: Uint8Array, type: string): Promise<Deck> {
  if (type === "application/pdf") return openPdf(bytes);
  return openPptx(bytes);
}

async function openPdf(bytes: Uint8Array): Promise<Deck> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!pdfjs.GlobalWorkerOptions.workerSrc)
    pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  // V0.2's options, isEvalSupported among them, which pdf.js still reads though its types no longer name it.
  const options = { data: bytes.slice(), isEvalSupported: false, enableXfa: false, disableAutoFetch: true };
  const doc = await pdfjs.getDocument(options as Parameters<typeof pdfjs.getDocument>[0]).promise;
  type Page = Awaited<ReturnType<typeof doc.getPage>>;
  const pages = new Map<number, Page>();
  const page = async (i: number): Promise<Page> => {
    const had = pages.get(i);
    if (had) return had;
    const got = await doc.getPage(i + 1);
    pages.set(i, got);
    return got;
  };
  const first = (await page(0)).getViewport({ scale: 1 });
  /* 每张画布上一次还没画完的：同一张画布换页、换宽就不画旧的了；一屏有好几张画布，各画各的 */
  const tasks = new WeakMap<HTMLCanvasElement, { cancel(): void }>();
  return {
    kind: "pdf",
    count: doc.numPages,
    ratio: () => first.height / first.width,
    async draw(i, el, width) {
      const canvas = el as HTMLCanvasElement;
      const p = await page(i);
      const v1 = p.getViewport({ scale: 1 });
      const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
      const v = p.getViewport({ scale: (width / v1.width) * dpr });
      try {
        tasks.get(canvas)?.cancel();
      } catch {
        /* 上一页还在画：不画了 */
      }
      canvas.width = Math.floor(v.width);
      canvas.height = Math.floor(v.height);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${v.height / dpr}px`;
      const context = canvas.getContext("2d");
      if (!context) return;
      const task = p.render({ canvas, canvasContext: context, viewport: v, annotationMode: pdfjs.AnnotationMode.DISABLE });
      tasks.set(canvas, task);
      try {
        await task.promise;
      } catch (e) {
        if ((e as { name?: unknown } | null)?.name !== "RenderingCancelledException") throw e;
      }
    },
    async text(i) {
      try {
        const c = await (await page(i)).getTextContent();
        return c.items
          .map((x) => ("str" in x ? x.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 20000);
      } catch {
        return "";
      }
    },
    async cover(width = 640) {
      const p = await page(0);
      const v1 = p.getViewport({ scale: 1 });
      const v = p.getViewport({ scale: width / v1.width });
      const c = document.createElement("canvas");
      c.width = Math.floor(v.width);
      c.height = Math.floor(v.height);
      const context = c.getContext("2d");
      if (!context) return null;
      await p.render({ canvas: c, canvasContext: context, viewport: v, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
      return new Promise<Blob | null>((ok) => c.toBlob((b) => ok(b), "image/webp", 0.82));
    },
    close: () => {
      try {
        if ("destroy" in doc && typeof doc.destroy === "function") void doc.destroy();
      } catch {
        /* 已经关了 */
      }
    },
  };
}

async function openPptx(bytes: Uint8Array): Promise<Deck> {
  const { parse } = await import("pptxtojson");
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const json = (await parse(buf, { imageMode: "base64", videoMode: "none", audioMode: "none" } as never)) as El;
  const size: El = json.size || { width: 960, height: 540 };
  const slides: El[] = Array.isArray(json.slides) ? json.slides : [];
  return {
    kind: "pptx",
    count: slides.length,
    ratio: () => num(size.height, 540) / num(size.width, 960),
    draw(i, el, width) {
      (el as HTMLIFrameElement).srcdoc = slideDoc(slides[i], size, width / (num(size.width, 960) * PT));
    },
    text: async (i) => slideText(slides[i]),
    cover: async () => null,
    close: () => {},
  };
}
