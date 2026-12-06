import { fmt } from "@pol/ui/helpers";
import { TZDate } from "react-day-picker";

interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly wd: number;
  readonly key: string;
}

const known = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
export const zoneOk = (tz: string | undefined): tz is string => !!tz && known(tz);

const parts = (ts: number, tz: string | undefined): Record<string, string> =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zoneOk(tz) ? tz : undefined,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );

export function noonInZone(key: string, tz: string): Date | undefined {
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = key.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return undefined;
  return new TZDate(y, m - 1, d, 12, tz);
}

export function wall(ts: number, tz: string | undefined): Wall {
  const p = parts(ts, tz);
  const y = Number(p.year);
  const mo = Number(p.month);
  const d = Number(p.day);
  const h = Number(p.hour) % 24;
  const mi = Number(p.minute);
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}

const wallFmt = (w: { readonly y: number; readonly mo: number; readonly d?: number }, opts: Intl.DateTimeFormatOptions): string =>
  fmt.dateTime(Date.UTC(w.y, w.mo - 1, w.d ?? 1), { ...opts, timeZone: "UTC" });

export const weekday = (wd: number, style: "short" | "long" | "narrow" = "short"): string =>
  fmt.dateTime(Date.UTC(2023, 0, 1 + wd), { weekday: style, timeZone: "UTC" });

export const hourOf = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");

export const mdLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric" });

export const monLabel = (w: Wall): string => wallFmt(w, { month: "short" });

export const listed = (e: { readonly review?: string }): boolean => e.review === "" || e.review === "ok";

export function openDay(days: Iterable<string>, today: string): string | undefined {
  let past: string | undefined;
  let next: string | undefined;
  for (const d of days) {
    if (d <= today) {
      if (past === undefined || d > past) past = d;
    } else if (next === undefined || d < next) next = d;
  }
  return past ?? next;
}

type Start = { readonly start: number; readonly tz?: string | undefined };

export function byDay<X extends { readonly id: string }>(list: readonly X[], when: (x: X) => Start | undefined): Map<string, X[]> {
  const days = new Map<string, { x: X; at: number }[]>();
  for (const x of list) {
    const w = when(x);
    if (!w) continue;
    const key = wall(w.start, w.tz).key;
    const day = days.get(key);
    if (day) day.push({ x, at: w.start });
    else days.set(key, [{ x, at: w.start }]);
  }
  const out = new Map<string, X[]>();
  for (const [key, day] of days)
    out.set(
      key,
      day.sort((a, b) => a.at - b.at || (a.x.id < b.x.id ? -1 : 1)).map((d) => d.x),
    );
  return out;
}
