import { EVENT_SPAN_MS } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";

const locale = (): string => (lang() === "en-XA" ? "en" : lang());

interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly wd: number;
  readonly key: string;
}

export const localTz = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const parts = (tz: string): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

export function wall(ts: number, tz: string): Wall {
  const p = Object.fromEntries(
    parts(tz || localTz())
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  const y = Number(p.year);
  const mo = Number(p.month);
  const d = Number(p.day);
  return {
    y,
    mo,
    d,
    h: Number(p.hour) % 24,
    mi: Number(p.minute),
    wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(),
    key: `${p.year}-${p.month}-${p.day}`,
  };
}

export const wallOf = (key: string): Wall => {
  const y = Number(key.slice(0, 4));
  const mo = Number(key.slice(5, 7));
  const d = Number(key.slice(8, 10)) || 1;
  return { y, mo, d, h: 0, mi: 0, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key };
};

const label = (opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  try {
    return new Intl.DateTimeFormat(locale(), { ...opts, timeZone: "UTC" });
  } catch {
    return new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" });
  }
};

export const wallFmt = (w: Pick<Wall, "y" | "mo" | "d">, opts: Intl.DateTimeFormatOptions): string =>
  label(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));

export const weekday = (wd: number, style: "narrow" | "short" | "long" = "short"): string =>
  label({ weekday: style }).format(Date.UTC(2023, 0, 1 + wd));

export function weekStart(): number {
  try {
    const l = new Intl.Locale(locale()) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const w = l.getWeekInfo ? l.getWeekInfo() : l.weekInfo;
    return w ? w.firstDay % 7 : 0;
  } catch {
    return 0;
  }
}

export const clock = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");
export const mdLabel = (w: Pick<Wall, "y" | "mo" | "d">): string => wallFmt(w, { month: "short", day: "numeric" });
export const dayLabel = (w: Pick<Wall, "y" | "mo" | "d">): string => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });

export const over = (e: { readonly start: number; readonly end: number | null }, now: number): boolean =>
  now > (e.end ?? e.start + EVENT_SPAN_MS);

export const placeKey = (place: string): string =>
  String(place || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
