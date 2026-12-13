export function pdfPurpose(bytes: Uint8Array): "slides" | "document" | "unknown" {
  if (bytes.length > 50 * 1024 * 1024) return "unknown";
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!raw.subarray(0, 1024).includes("%PDF-")) return "unknown";
  const source = raw.toString("latin1");
  const meta = (source.match(/\/(?:Title|Creator|Producer)\s*\([^)]{0,480}/g) ?? [])
    .slice(0, 16)
    .join("\n")
    .replaceAll("\0", "")
    .replaceAll("\\000", "");
  if (/\/Title\s*\([^)]{0,150}(?:\b(?:meeting minutes|transcript|event recap)\b|整理稿|讲座回顾|图文稿)/i.test(meta)) return "document";
  if (/\/(?:Creator|Producer)\s*\([^)]{0,120}(?:PowerPoint|Keynote|Impress|Google Slides)\b/i.test(meta)) return "slides";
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
  if (!total) return "unknown";
  if (portrait / total >= 0.75) return "document";
  if (landscape / total >= 0.75 && /\/(?:Count\s+(?:[2-9]|\d{2,})\b|PageMode\s*\/FullScreen)/.test(source)) return "slides";
  return "unknown";
}
