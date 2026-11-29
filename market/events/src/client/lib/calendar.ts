import { HOUR, wall } from "./ev.ts";

const plus = (key: string, days: number) => new Date(Date.parse(`${key}T12:00Z`) + days * 24 * HOUR).toISOString().slice(0, 10);

export function zoneOf(list: { tz: string }[], fallback: string): string {
  const n = new Map<string, number>();
  for (const e of list) if (e.tz) n.set(e.tz, (n.get(e.tz) || 0) + 1);
  let best = fallback,
    most = 0;
  for (const [tz, k] of n)
    if (k > most) {
      best = tz;
      most = k;
    }
  return best;
}

export function groupOf(start: number, now: number, tz: string, ws: number): "today" | "week" | "later" {
  const today = wall(now, tz),
    key = wall(start, tz).key;
  if (key <= today.key) return "today";
  return key < plus(today.key, (ws - today.wd + 7) % 7 || 7) ? "week" : "later";
}
