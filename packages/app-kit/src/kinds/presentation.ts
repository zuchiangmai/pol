import { inflateSync, unzipSync, unzlibSync } from "fflate";

const PRESENTATIONS = [
  { format: "pdf", mime: "application/pdf", label: "PDF" },
  { format: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", label: "PPTX" },
  { format: "ppt", mime: "application/vnd.ms-powerpoint", label: "PPT" },
  { format: "key", mime: "application/vnd.apple.keynote", label: "Keynote" },
  { format: "gslides", mime: "application/vnd.google-apps.presentation", label: "Google Slides" },
] as const;

export type PresentationFormat = (typeof PRESENTATIONS)[number]["format"];
export type PresentationProvider = "google-slides" | "gamma" | "keynote";

export const PRESENTATION_ACCEPT = PRESENTATIONS.map(({ format, mime }) => `.${format},${mime}`).join(",");
export const SLIDE_FILE_ACCEPT = PRESENTATIONS.filter((p) => p.format !== "gslides")
  .map(({ format, mime }) => `.${format},${mime}`)
  .join(",");

export function presentationFile(file: { readonly name?: string; readonly type?: string }): PresentationFormat | undefined {
  const name = file.name?.trim().toLowerCase();
  const type = file.type?.split(";", 1)[0]?.trim().toLowerCase();
  return (
    PRESENTATIONS.find((p) => name?.endsWith(`.${p.format}`))?.format ??
    PRESENTATIONS.find((p) => type === p.mime)?.format ??
    (type === "application/x-iwork-keynote-sffkey" || type === "application/x-iwork-keynote-sffkey-template" ? "key" : undefined)
  );
}
export const presentationMime = (format: PresentationFormat) =>
  PRESENTATIONS.find((p) => p.format === format)?.mime ?? "application/octet-stream";
export const presentationLabel = (format: PresentationFormat) => PRESENTATIONS.find((p) => p.format === format)?.label ?? "";

export type DocumentMaterialRole = "slides" | "file";

const DOC_FILE_LABEL_RE =
  /\b(?:transcript|subtitles?|captions?|minutes|recap|summary|handout|paper|worksheet|whitepaper)\b|逐字稿|字幕文稿|字幕|纪要|总结|回[顾顧]稿|整理稿|讲义|白皮书/iu;
const SLIDE_LABEL_RE = /\.(?:pptx?|key)\.pdf$|\b(?:slides?|presentation|deck|pptx?|keynote)\b|课件|幻灯片/iu;

export interface DocumentRoleInput {
  readonly title?: string | undefined;
  readonly fileName?: string | undefined;
  readonly mime?: string | undefined;
  readonly pages?: number | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly explicitRole?: DocumentMaterialRole | undefined;
}

export function documentRoleNeedsPdfBytes(input: DocumentRoleInput): boolean {
  if (input.explicitRole === "slides" || input.explicitRole === "file") return false;
  const format = presentationFile({
    ...(input.fileName !== undefined ? { name: input.fileName } : {}),
    ...(input.mime !== undefined ? { type: input.mime } : {}),
  });
  if (format !== "pdf") return false;
  const fileName = input.fileName?.trim() ?? "";
  if (/\.(?:pptx?|key)\.pdf$/iu.test(fileName)) return false;
  const label = `${input.title ?? ""} ${fileName}`.trim();
  if (DOC_FILE_LABEL_RE.test(label)) return false;
  const w = input.width ?? 0;
  const h = input.height ?? 0;
  if (w > 0 && h > 0) return false;
  return (input.pages ?? 2) > 1 || SLIDE_LABEL_RE.test(label);
}

export function classifyDocumentRole(input: DocumentRoleInput): DocumentMaterialRole {
  if (input.explicitRole === "slides" || input.explicitRole === "file") return input.explicitRole;
  const format = presentationFile({
    ...(input.fileName !== undefined ? { name: input.fileName } : {}),
    ...(input.mime !== undefined ? { type: input.mime } : {}),
  });
  if (!format) return "file";
  if (format !== "pdf") return "slides";
  const fileName = input.fileName?.trim() ?? "";
  if (/\.(?:pptx?|key)\.pdf$/iu.test(fileName)) return "slides";
  const label = `${input.title ?? ""} ${fileName}`.trim();
  if (DOC_FILE_LABEL_RE.test(label)) return "file";
  const w = input.width ?? 0;
  const h = input.height ?? 0;
  if (w > 0 && h > 0) {
    if (w <= h * 1.12) return "file";
    if ((input.pages ?? 2) > 1) return "slides";
  }
  if (SLIDE_LABEL_RE.test(label)) return "slides";
  return (input.pages ?? 0) > 1 && w === 0 && h === 0 ? "slides" : "file";
}

export function pdfBoxAspectRatio(bytes: Uint8Array): number | undefined {
  if (bytes.byteLength < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46 || bytes[4] !== 0x2d) return;
  const sampleLimit = 262_144;
  const decoder = new TextDecoder("latin1");
  const text =
    bytes.byteLength <= sampleLimit * 2
      ? decoder.decode(bytes)
      : `${decoder.decode(bytes.subarray(0, sampleLimit))}\n${decoder.decode(bytes.subarray(bytes.byteLength - sampleLimit))}`;
  const boxRe =
    /\/(CropBox|MediaBox)\s*\[\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\]/g;
  let mediaRatio: number | undefined;
  for (const match of text.matchAll(boxRe)) {
    const rawW = Math.abs(Number(match[4]) - Number(match[2]));
    const rawH = Math.abs(Number(match[5]) - Number(match[3]));
    if (!(rawW > 0 && rawH > 0)) continue;
    const around = text.slice(Math.max(0, (match.index ?? 0) - 240), Math.min(text.length, (match.index ?? 0) + 240));
    const rotateMatch = /\/Rotate\s+(-?\d+)\b/.exec(around);
    const rot = rotateMatch ? ((Number(rotateMatch[1]) % 360) + 360) % 360 : 0;
    const swapped = rot === 90 || rot === 270;
    const w = swapped ? rawH : rawW;
    const h = swapped ? rawW : rawH;
    const ratio = w / h;
    if (match[1] === "CropBox") return ratio;
    if (mediaRatio === undefined) mediaRatio = ratio;
  }
  return mediaRatio;
}

const googlePath = /^\/presentation\/(?:u\/\d+\/)?d\/((?:e\/)?[\w-]+)(?:\/|$)/;

export function presentationLink(value: string): PresentationProvider | undefined {
  if (value.length > 2000) return;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return;
  if (u.hostname === "docs.google.com" && googlePath.test(u.pathname)) return "google-slides";
  if ((u.hostname === "gamma.app" || u.hostname === "www.gamma.app") && /^\/(?:docs|embed|public|present)\/[\w%-]+\/?$/.test(u.pathname))
    return "gamma";
  if (/^(?:(?:www|share)\.)?icloud\.com$/.test(u.hostname) && (/^\/keynote\/[\w-]+/.test(u.pathname) || /^#keynote\/[\w-]+/.test(u.hash)))
    return "keynote";
  return;
}

export function googlePresentationId(value: string) {
  if (presentationLink(value) !== "google-slides") return;
  return googlePath.exec(new URL(value).pathname)?.[1];
}

export function googleSlidesShortcut(bytes: Uint8Array): string | undefined {
  if (!bytes.length || bytes.length > 64 * 1024) return;
  try {
    const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || typeof data !== "object") return;
    const id =
      "url" in data && typeof data.url === "string"
        ? googlePresentationId(data.url)
        : "doc_id" in data && typeof data.doc_id === "string" && /^[\w-]{1,300}$/.test(data.doc_id)
          ? data.doc_id
          : undefined;
    if (!id) return;
    return `https://docs.google.com/presentation/d/${id}${id.startsWith("e/") ? "/pub" : "/edit"}`;
  } catch {
    return;
  }
}

export interface PresentationPage {
  readonly lines: readonly string[];
  readonly notes?: string;
}

export function presentationBinary(bytes: Uint8Array): Exclude<PresentationFormat, "gslides"> | undefined {
  if (bytes.length < 8) return;
  if ([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((x, i) => x === bytes[i])) return "ppt";
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    if (new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-")) return "pdf";
    return;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const decoder = new TextDecoder();
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) !== 0x06054b50) continue;
    let cursor = view.getUint32(i + 16, true);
    const entries = view.getUint16(i + 10, true);
    for (let n = 0; n < entries && cursor + 46 <= i; n++) {
      if (view.getUint32(cursor, true) !== 0x02014b50) return;
      const end = cursor + 46 + view.getUint16(cursor + 28, true);
      const path = decoder.decode(bytes.subarray(cursor + 46, end));
      if (/^ppt\/(?:presentation\.xml|slides\/slide\d+\.xml)$/i.test(path)) return "pptx";
      if (/^(?:Index\/(?:Document|Slide[-\d]*)\.iwa|Index\.zip|index\.apxl(?:\.gz)?)$/i.test(path)) return "key";
      cursor = end + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    }
    break;
  }
  return;
}

export async function readPresentationPages(bytes: Uint8Array, format: "ppt" | "key"): Promise<readonly PresentationPage[]> {
  const { nativeSlides } = await import("../native-presentation.ts");
  return nativeSlides(bytes, format);
}

const MAX_INFER_UNZIP_BYTES = 64 * 1024 * 1024;
const MAX_INFER_PAGES = 2000;

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractPptxSlideXmlText(xml: string): string {
  const paragraphs: string[] = [];
  for (const pMatch of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const runs: string[] = [];
    for (const tMatch of (pMatch[1] ?? "").matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
      const piece = decodeXmlEntities(tMatch[1] ?? "");
      if (piece) runs.push(piece);
    }
    const line = runs.join("").replace(/\s+/g, " ").trim();
    if (line) paragraphs.push(line);
  }
  if (paragraphs.length > 0) return paragraphs.join("\n");
  const fallback: string[] = [];
  for (const tMatch of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
    const piece = decodeXmlEntities(tMatch[1] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (piece) fallback.push(piece);
  }
  return fallback.join(" ");
}

function inferPptxSlides(bytes: Uint8Array): { readonly pages: number; readonly texts: readonly string[] } | undefined {
  let remaining = MAX_INFER_UNZIP_BYTES;
  let entries = 0;
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (++entries > 10_000) return false;
        const keep =
          name === "ppt/presentation.xml" || name === "ppt/_rels/presentation.xml.rels" || /^ppt\/slides\/slide\d+\.xml$/i.test(name);
        if (!keep) return false;
        if (originalSize > remaining) return false;
        remaining -= originalSize;
        return true;
      },
    });
  } catch {
    return undefined;
  }
  const decoder = new TextDecoder();
  const slideEntries = new Map<string, string>();
  for (const [name, content] of Object.entries(unzipped)) {
    if (/^ppt\/slides\/slide\d+\.xml$/i.test(name)) {
      slideEntries.set(name.replace(/^\/+/, ""), decoder.decode(content));
    }
  }
  if (slideEntries.size === 0) return undefined;
  const orderedPaths: string[] = [];
  const presXml = unzipped["ppt/presentation.xml"] ? decoder.decode(unzipped["ppt/presentation.xml"]) : "";
  const relsXml = unzipped["ppt/_rels/presentation.xml.rels"] ? decoder.decode(unzipped["ppt/_rels/presentation.xml.rels"]) : "";
  if (presXml && relsXml) {
    const targetByRid = new Map<string, string>();
    for (const rel of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
      const attrs = rel[1] ?? "";
      const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
      const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !target) continue;
      const normalized = target.startsWith("/") ? target.replace(/^\/+/, "") : `ppt/${target.replace(/^\.\//, "")}`;
      if (slideEntries.has(normalized)) targetByRid.set(id, normalized);
    }
    for (const sld of presXml.matchAll(/<p:sldId\b([^>]*?)\/?>/g)) {
      const rid = /\br:id="([^"]+)"/.exec(sld[1] ?? "")?.[1];
      const path = rid ? targetByRid.get(rid) : undefined;
      if (path && !orderedPaths.includes(path)) orderedPaths.push(path);
    }
  }
  if (orderedPaths.length === 0) {
    const numeric = [...slideEntries.keys()].sort((a, b) => {
      const na = Number(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? 0);
      const nb = Number(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? 0);
      return na - nb;
    });
    orderedPaths.push(...numeric);
  }
  const capped = orderedPaths.slice(0, MAX_INFER_PAGES);
  const texts = capped.map((p) => extractPptxSlideXmlText(slideEntries.get(p) ?? ""));
  return texts.length > 0 ? { pages: texts.length, texts } : undefined;
}

function unescapePdfLiteral(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b" || next === "f") out += " ";
    else if (next >= "0" && next <= "7") {
      let oct = next;
      while (oct.length < 3 && i + 1 < raw.length && (raw[i + 1] ?? "") >= "0" && (raw[i + 1] ?? "") <= "7") {
        oct += raw[++i];
      }
      const code = Number.parseInt(oct, 8);
      if (code >= 32) out += String.fromCharCode(code);
    } else if (next !== "\n" && next !== "\r") {
      out += next;
    }
  }
  return out;
}

function decodePdfHexText(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (clean.length < 2) return "";
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = new Uint8Array(padded.length / 2);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < buf.length; i += 2) {
      const code = ((buf[i] ?? 0) << 8) | (buf[i + 1] ?? 0);
      if (code >= 32) out += String.fromCharCode(code);
    }
    return out;
  }
  let ascii = "";
  for (const b of buf) {
    if (b >= 32 && b <= 126) ascii += String.fromCharCode(b);
  }
  return ascii;
}

function extractPdfContentText(content: string): string {
  const chunks: string[] = [];
  for (const bt of content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    const block = bt[1] ?? "";
    for (const tok of block.matchAll(/\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]{2,})>/g)) {
      const piece = tok[1] !== undefined ? unescapePdfLiteral(tok[1]) : decodePdfHexText(tok[2] ?? "");
      const trimmed = piece.replace(/\s+/g, " ").trim();
      if (trimmed) chunks.push(trimmed);
    }
  }
  return chunks.join(" ").replace(/\s+/g, " ").trim();
}

function decompressFlate(slice: Uint8Array): Uint8Array | undefined {
  let start = 0;
  if (slice[start] === 0x0d && slice[start + 1] === 0x0a) start += 2;
  else if (slice[start] === 0x0a || slice[start] === 0x0d) start += 1;
  let end = slice.length;
  if (end > start && (slice[end - 1] === 0x0a || slice[end - 1] === 0x0d)) end--;
  if (end > start && slice[end - 1] === 0x0d) end--;
  const trimmed = slice.subarray(start, end);
  if (trimmed.length === 0) return undefined;
  try {
    return unzlibSync(trimmed);
  } catch {
    try {
      return inflateSync(trimmed);
    } catch {
      return undefined;
    }
  }
}

function inferPdfSlides(bytes: Uint8Array): { readonly pages: number; readonly texts: readonly string[] } | undefined {
  const latin1 = new TextDecoder("latin1");
  if (!latin1.decode(bytes.subarray(0, Math.min(bytes.length, 1024))).includes("%PDF-")) return undefined;
  const raw = latin1.decode(bytes);
  let pageObjects = 0;
  for (const _ of raw.matchAll(/\/Type\s*\/Page\b(?![A-Za-z])/g)) pageObjects++;
  let maxPagesCount = 0;
  for (const dict of raw.matchAll(/<<([\s\S]*?)>>/g)) {
    const body = dict[1] ?? "";
    if (!/\/Type\s*\/Pages\b(?![A-Za-z])/.test(body)) continue;
    const count = Number(/\/Count\s+(\d+)\b/.exec(body)?.[1] ?? 0);
    if (count > maxPagesCount && count <= MAX_INFER_PAGES) maxPagesCount = count;
  }
  const streamTexts: string[] = [];
  let remainingInflate = MAX_INFER_UNZIP_BYTES;
  const streamRe = /<<([\s\S]*?)>>\s*stream\b/g;
  for (let m = streamRe.exec(raw); m; m = streamRe.exec(raw)) {
    const dict = m[1] ?? "";
    const dataStart = m.index + m[0].length;
    const endIdx = raw.indexOf("endstream", dataStart);
    if (endIdx < 0) break;
    streamRe.lastIndex = endIdx + 9;
    const isFlate = /\/Filter\s*(?:\/FlateDecode|\[\s*\/FlateDecode\s*\])/.test(dict);
    const isImage = /\/Subtype\s*\/(?:Image|Form|XML)\b|\/Type\s*\/(?:XRef|Metadata)\b/.test(dict);
    if (isImage) continue;
    const isObjStm = /\/Type\s*\/ObjStm\b/.test(dict);
    let decodedText = "";
    if (isFlate) {
      const rawSlice = bytes.subarray(dataStart, endIdx);
      if (rawSlice.byteLength > remainingInflate) continue;
      const inflated = decompressFlate(rawSlice);
      if (!inflated || inflated.byteLength > remainingInflate) continue;
      remainingInflate -= inflated.byteLength;
      decodedText = latin1.decode(inflated);
    } else if (!/\/Filter\b/.test(dict)) {
      decodedText = raw.slice(dataStart, endIdx);
    }
    if (!decodedText) continue;
    if (isObjStm) {
      for (const _ of decodedText.matchAll(/\/Type\s*\/Page\b(?![A-Za-z])/g)) pageObjects++;
      for (const sub of decodedText.matchAll(/<<([\s\S]*?)>>/g)) {
        const body = sub[1] ?? "";
        if (!/\/Type\s*\/Pages\b(?![A-Za-z])/.test(body)) continue;
        const count = Number(/\/Count\s+(\d+)\b/.exec(body)?.[1] ?? 0);
        if (count > maxPagesCount && count <= MAX_INFER_PAGES) maxPagesCount = count;
      }
      continue;
    }
    if (/\bBT\b/.test(decodedText)) {
      const text = extractPdfContentText(decodedText);
      if (text) streamTexts.push(text);
    }
  }
  const pages = Math.min(MAX_INFER_PAGES, pageObjects > 0 ? pageObjects : maxPagesCount);
  if (pages < 1) return undefined;
  const texts = Array.from({ length: pages }, (_, i) => streamTexts[i] ?? "");
  return { pages, texts };
}

export function inferPresentationSlides(
  bytes: Uint8Array,
  file?: { readonly name?: string; readonly type?: string },
): { readonly pages: number; readonly texts: readonly string[] } | undefined {
  const format = presentationBinary(bytes) ?? (file ? presentationFile(file) : undefined);
  if (format === "pptx") return inferPptxSlides(bytes);
  if (format === "pdf") return inferPdfSlides(bytes);
  return undefined;
}
