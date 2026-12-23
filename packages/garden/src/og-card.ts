import type { GardenOgCardSpec } from "@pol/app-kit/kinds";

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;
const PAD_X = 88;
const PAD_Y = 76;

function tokenizeForWrap(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const tokens: string[] = [];
  let buf = "";
  for (const ch of clean) {
    const code = ch.codePointAt(0) ?? 0;
    const isCjk =
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef);
    if (isCjk) {
      if (buf) {
        tokens.push(buf);
        buf = "";
      }
      tokens.push(ch);
    } else if (ch === " ") {
      if (buf) {
        tokens.push(`${buf} `);
        buf = "";
      }
    } else {
      buf += ch;
    }
  }
  if (buf) tokens.push(buf);
  return tokens;
}

function wrapTextLines(measure: (s: string) => number, text: string, maxWidth: number, maxLines: number): string[] {
  const tokens = tokenizeForWrap(text);
  if (tokens.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] ?? "";
    const candidate = current + tok;
    if (current !== "" && measure(candidate.trimEnd()) > maxWidth) {
      lines.push(current.trimEnd());
      if (lines.length >= maxLines) {
        const last = lines[maxLines - 1] ?? "";
        let trimmed = last;
        while (trimmed.length > 1 && measure(`${trimmed}…`) > maxWidth) {
          trimmed = trimmed.slice(0, -1).trimEnd();
        }
        lines[maxLines - 1] = `${trimmed}…`;
        return lines;
      }
      current = tok.trimStart();
    } else {
      current = candidate;
    }
  }
  if (current.trim()) lines.push(current.trimEnd());
  return lines.slice(0, maxLines);
}

export async function renderGardenOgPng(spec: GardenOgCardSpec): Promise<Uint8Array> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(OG_WIDTH, OG_HEIGHT);
  const ctx = canvas.getContext("2d");

  const bg = spec.bg || "#faf8f4";
  const ink = spec.ink || "#1f1d1a";
  const accent = spec.accent || "#2f6f55";

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, OG_WIDTH, OG_HEIGHT);

  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, OG_WIDTH, 10);

  const innerW = OG_WIDTH - PAD_X * 2;
  const kicker = spec.tagLabel ? `${spec.tagLabel.toUpperCase()}  ·  @${spec.handle}` : `@${spec.handle}`;
  ctx.font = '600 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = accent;
  ctx.textBaseline = "top";
  ctx.fillText(kicker, PAD_X, PAD_Y);

  ctx.font = '700 62px Georgia, "Noto Serif SC", serif';
  ctx.fillStyle = ink;
  const titleLines = wrapTextLines((s) => ctx.measureText(s).width, spec.title || spec.siteName, innerW, 3);
  let y = PAD_Y + 62;
  for (const line of titleLines) {
    ctx.fillText(line, PAD_X, y);
    y += 78;
  }

  if (spec.subtitle && spec.subtitle.trim() !== "" && spec.subtitle.trim() !== spec.title.trim()) {
    ctx.font = '400 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.globalAlpha = 0.76;
    const subLines = wrapTextLines((s) => ctx.measureText(s).width, spec.subtitle, innerW, 2);
    y += 14;
    for (const line of subLines) {
      if (y > OG_HEIGHT - 140) break;
      ctx.fillText(line, PAD_X, y);
      y += 42;
    }
    ctx.globalAlpha = 1;
  }

  ctx.globalAlpha = 0.16;
  ctx.fillStyle = ink;
  ctx.fillRect(PAD_X, OG_HEIGHT - PAD_Y - 54, innerW, 1.5);
  ctx.globalAlpha = 1;

  ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = ink;
  ctx.fillText(spec.siteName || `@${spec.handle}`, PAD_X, OG_HEIGHT - PAD_Y - 32);

  return Uint8Array.from(canvas.toBuffer("image/png"));
}
