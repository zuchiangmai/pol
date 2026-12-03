const TYPE_MS = 110;
const HOLD_MS = 3_000;
const GAP_MS = 500;

/**
 * The example question typed into the empty compose box `ms` after it started: each line is typed a character at a
 * time, stays whole for HOLD_MS, is cleared, and after a short gap the next one starts, round and round.
 */
export function hintAt(lines: readonly string[], ms: number): string {
  const chars = lines.map((l) => [...l]);
  const spans = chars.map((c) => c.length * TYPE_MS + HOLD_MS + GAP_MS);
  const round = spans.reduce((a, b) => a + b, 0);
  if (!round) return "";
  let at = Math.max(0, ms) % round;
  for (const [i, c] of chars.entries()) {
    const span = spans[i] as number;
    if (at < span) return at >= c.length * TYPE_MS + HOLD_MS ? "" : c.slice(0, Math.min(c.length, Math.floor(at / TYPE_MS) + 1)).join("");
    at -= span;
  }
  return "";
}
