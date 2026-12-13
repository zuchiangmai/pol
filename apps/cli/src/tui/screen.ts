import { fit, pad, width } from "@pol/command/terminal";

export { clean, fit, pad, width, wrap } from "@pol/command/terminal";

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

const hues = Object.values(color)
  .filter((code) => code.includes("38;"))
  .map((code) => `\x1b[${code}m`);

export function monochrome(row: string): string {
  return hues.reduce((line, code) => line.replaceAll(code, ""), row);
}

export function paint(tone: Tone, text: string): string {
  if (process.env.NO_COLOR && tone !== "select" && tone !== "bold") return text;
  return `\x1b[${color[tone]}m${text}\x1b[0m`;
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
