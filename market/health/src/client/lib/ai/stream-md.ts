const FENCE = /^\s*```/;

/**
 * Splits an answer still being written into a stable part, whose blocks are done and will not change as more text
 * arrives, and the tail: the last block, which may. The cut is the last blank line outside an open code block.
 */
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
const RULE = /^\s*\|?\s*:?-{2,}[-:|\s]*\|\s*$/;

function heldTable(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && !(lines[end - 1] as string).trim()) end--;
  let start = end;
  while (start > 0 && ROW.test(lines[start - 1] as string)) start--;
  if (start === end) return lines;
  const run = lines.slice(start, end);
  if (run.length < 2 || !RULE.test(run[1] as string)) return lines.slice(0, start);
  const last = run.at(-1) as string;
  return run.length > 2 && !/^\s*\|.*\|\s*$/.test(last) ? lines.slice(0, end - 1) : lines;
}

function heldLine(line: string): string {
  if (/^\s{0,3}(#{1,6}|[-*+]|\d{1,9}[.)]|>)\s*$/.test(line)) return "";
  return line
    .replace(/!?\[[^\]\n]*\]\([^)\s]*$/, (m) => /^!?\[([^\]]*)\]/.exec(m)?.[1] ?? "")
    .replace(/\[r?\d{0,4}$/, "")
    .replace(/!?\[([^\]\n]*)$/, "$1")
    .replace(/[*`]+$/, "");
}

function healLine(line: string): string {
  let out = line;
  if ((out.match(/`/g) ?? []).length % 2) out += "`";
  const bare = out.replace(/`[^`]*`/g, "");
  if ((bare.match(/\*\*/g) ?? []).length % 2) out += "**";
  return out;
}

/**
 * What to draw of the tail while it is still being written: characters whose meaning the next words decide are held
 * back (a lone `**`, a heading or list mark with nothing after it, a link or citation half written, a table before its
 * rule line, a table row not yet ended), and bold or code left open is closed, so no bare markdown mark shows.
 * Inside an open code block nothing is changed: the block draws as code while it grows.
 */
export function tailView(tail: string): string {
  const lines = tail.split("\n");
  const fences = lines.filter((l) => FENCE.test(l)).length;
  if (fences % 2) return tail;
  const kept = heldTable(lines);
  const last = kept.length - 1;
  if (last < 0) return "";
  if (kept.length < lines.length) return kept.join("\n");
  kept[last] = healLine(heldLine(kept[last] as string));
  return kept.join("\n");
}
