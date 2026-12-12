import { stripVTControlCharacters } from "node:util";

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

export function clean(value: string): string {
  return stripVTControlCharacters(value)
    .replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu, " ")
    .trim();
}

function cells(segment: string): number {
  if (/^\p{Mark}+$/u.test(segment)) return 0;
  return /\uFE0F|[\p{Emoji_Presentation}\p{Regional_Indicator}\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u.test(
    segment,
  )
    ? 2
    : 1;
}

export function width(str: string): number {
  const raw = stripVTControlCharacters(str);
  if (/^[ -~]*$/.test(raw)) return raw.length;
  let n = 0;
  for (const { segment } of graphemes.segment(raw)) n += cells(segment);
  return n;
}

export function fit(str: string, size: number): string {
  if (size <= 0) return "";
  const raw = clean(str);
  let used = 0;
  let cut = 0;
  for (const { segment, index } of graphemes.segment(raw)) {
    used += cells(segment);
    if (used > size) return `${raw.slice(0, cut)}…`;
    if (used < size) cut = index + segment.length;
  }
  return raw;
}

export function wrap(str: string, size: number): string[] {
  const lines: string[] = [];
  for (const p of str.split(/\r?\n/)) {
    const indent = Math.min(p.match(/^ +/)?.[0].length ?? 0, Math.floor(size / 3));
    let line = " ".repeat(indent);
    let used = indent;
    for (const { segment } of graphemes.segment(clean(p))) {
      const n = cells(segment);
      if (used + n > size && line) {
        const split = line.lastIndexOf(" ");
        if (split > size / 2) {
          lines.push(line.slice(0, split));
          line = line.slice(split + 1);
          used = width(line);
        } else {
          lines.push(line);
          line = "";
          used = 0;
        }
      }
      if (used || segment !== " ") {
        line += segment;
        used += n;
      }
    }
    lines.push(line);
  }
  return lines;
}

export const color = {
  badge: "1;38;2;40;42;54;48;2;189;147;249",
  page: "38;2;4;181;117",
  menu: "38;2;255;202;128",
  box: "38;2;189;147;249",
  key: "38;2;238;111;248",
  error: "38;2;237;86;122",
  bold: "1",
  select: "7",
  muted: "2",
};

export type Tone = keyof typeof color;

export function paint(tone: Tone, text: string): string {
  if (process.env.NO_COLOR && tone !== "select" && tone !== "bold") return text;
  return `\x1b[${color[tone]}m${text}\x1b[0m`;
}

export function pad(str: string, size: number): string {
  return str + " ".repeat(Math.max(0, size - width(str)));
}

export function panel(label: string, cols: number, rows: number, content: string[], tone: Tone = "box"): string[] {
  const title = `─ ${fit(label, cols - 6)} `;
  const head = paint(tone, `╭${title}${"─".repeat(cols - 2 - width(title))}╮`);
  const side = paint(tone, "│");
  const body = Array.from({ length: rows - 2 }, (_, i) => `${side} ${pad(content[i] ?? "", cols - 4)} ${side}`);
  return [head, ...body, paint(tone, `╰${"─".repeat(cols - 2)}╯`)];
}

export function footer(keys: string[], size: number): string {
  let line = "";
  for (const pair of keys) {
    const [key, ...rest] = pair.split(" ");
    const next = `${line + (line ? paint("muted", " • ") : "") + paint("key", key ?? "")} ${rest.join(" ")}`;
    if (width(next) <= size) line = next;
  }
  return line;
}
