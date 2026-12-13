export async function pdfTextByPage(bytes: Uint8Array, pageCount: number) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableAutoFetch: true,
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    useWasm: false,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages !== pageCount) throw new Error("Presentation page count changed.");
    const pages = new Map<number, string[]>();
    let remaining = 4_000_000;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      if (!page.ref) throw new Error("Missing page reference.");
      const { items } = await page.getTextContent();
      const lines: string[] = [];
      let line = "";
      for (const item of items) {
        if (!("str" in item)) continue;
        remaining -= item.str.length + 1;
        if (remaining < 0) throw new Error("Presentation text is too long.");
        line += item.str;
        if (item.hasEOL) {
          if (line) lines.push(line);
          line = "";
        }
      }
      if (line) lines.push(line);
      pages.set(page.ref.num, lines);
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

function pdfMetadata(source: string) {
  let title: string | undefined;
  let slides = false;
  let count = 0;
  for (const match of source.matchAll(/\/(Title|Creator|Producer)\s*(?:\(([^)]{1,480})|<([a-f\d]{2,960})>)/gi)) {
    const bytes = match[3]
      ? Buffer.from(match[3], "hex")
      : Buffer.from(
          (match[2] ?? "").replace(/\\([0-7]{1,3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8))),
          "latin1",
        );
    const encoding = bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : "utf-8";
    const text = new TextDecoder(encoding).decode(bytes);
    if (match[1]?.toLowerCase() === "title") title ??= text;
    else if (/\b(?:PowerPoint|Keynote|Impress|Google Slides)\b/i.test(text)) slides = true;
    if (++count >= 16) break;
  }
  return { title: title ?? "", slides };
}

export function pdfPurpose(bytes: Uint8Array): "slides" | "document" | "unknown" {
  if (bytes.length > 50 * 1024 * 1024) return "unknown";
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!raw.subarray(0, 1024).includes("%PDF-")) return "unknown";
  const source = raw.toString("latin1");
  const meta = pdfMetadata(source);
  if (/\b(?:meeting minutes|transcript|event recap)\b|整理稿|讲座回顾|图文稿|圖文稿/i.test(meta.title)) return "document";
  if (/\b(?:checklist|worksheet|handout)\b|清单|清單|练习表|練習表/i.test(meta.title) && !/\/Count\s+(?:[3-9]|\d{2,})\b/.test(source))
    return "document";
  const rotated = /\/Rotate\s+(?:90|270|-90)\b/.test(source);
  if (rotated && /\/Rotate\s+(?:0|180)\b/.test(source)) return "unknown";
  let landscape = 0;
  let portrait = 0;
  let total = 0;
  for (const match of source.matchAll(/\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/g)) {
    const w = Number(match[3]) - Number(match[1]);
    const h = Number(match[4]) - Number(match[2]);
    if (!(w > 0 && h > 0)) continue;
    const ratio = rotated ? h / w : w / h;
    if (ratio >= 1.2) landscape++;
    if (ratio <= 0.9) portrait++;
    if (++total >= 100) break;
  }
  if (total && portrait / total >= 0.75) return "document";
  if (meta.slides) return "slides";
  if (!total) return "unknown";
  if (landscape / total >= 0.75 && /\/(?:Count\s+(?:[2-9]|\d{2,})\b|PageMode\s*\/FullScreen)/.test(source)) return "slides";
  return "unknown";
}
