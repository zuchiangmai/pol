const FENCE = /^\s*```/;

export function splitStable(text: string): { stable: string; tail: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let open = false;
  let cut = 0;
  let at = 0;
  for (const [i, line] of lines.entries()) {
    if (FENCE.test(line)) open = !open;
    else if (!open && !line.trim() && i < lines.length - 1) cut = at + line.length + 1;
    at += line.length + 1;
  }
  const flat = lines.join("\n");
  return { stable: flat.slice(0, cut), tail: flat.slice(cut) };
}

const ROW = /^\s*\|/;
const RULE = /^\s*\|?\s*:?-{2,}/;
const BLOCK = /^\s{0,3}(#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>|\|)/;

function heldTable(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && !(lines[end - 1] as string).trim()) end--;
  let start = end;
  while (start > 0 && ROW.test(lines[start - 1] as string)) start--;
  if (start === end) return lines;
  const run = lines.slice(start, end);
  if (run.length < 2 || !RULE.test(run[1] as string)) return lines.slice(0, start);
  return run.length > 2 && end === lines.length ? lines.slice(0, end - 1) : lines;
}

function heldLine(line: string): string {
  if (/^\s{0,3}(#{1,6}|[-*+]|\d{1,9}[.)]?|>)\s*$/.test(line)) return "";
  return line
    .replace(/!?\[[^\]\n]*\]\([^)\s]*$/, (m) => /^!?\[([^\]]*)\]/.exec(m)?.[1] ?? "")
    .replace(/!?\[[^\]\n]*\]?$/, "")
    .replace(/[*`]+$/, "");
}

function closers(text: string): string {
  let out = "";
  if ((text.match(/`/g) ?? []).length % 2) out += "`";
  const bare = `${text}${out}`.replace(/`[^`]*`/g, "");
  if ((bare.match(/\*\*/g) ?? []).length % 2) out += "**";
  return out;
}

export function tailView(tail: string): string {
  const lines = tail.split("\n");
  const fences = lines.filter((l) => FENCE.test(l)).length;
  if (fences % 2) return /^\s*`{1,2}$/.test(lines.at(-1) as string) ? lines.slice(0, -1).join("\n") : tail;
  const kept = heldTable(lines);
  if (kept.length < lines.length) return kept.join("\n");
  const last = kept.length - 1;
  if (last < 0 || FENCE.test(kept[last] as string) || ROW.test(kept[last] as string)) return kept.join("\n");
  kept[last] = heldLine(kept[last] as string);
  let first = last;
  if (!BLOCK.test(kept[last] as string))
    while (first > 0 && (kept[first - 1] as string).trim() && !BLOCK.test(kept[first - 1] as string)) first--;
  return kept.join("\n") + closers(kept.slice(first).join("\n"));
}
