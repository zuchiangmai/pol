import { lang } from "@pol/locale/words";

function zoneOf(tz: string | undefined): string {
  if (tz) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {}
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function parts(ts: number, tz: string | undefined): { y: number; mo: number; d: number; h: number; mi: number } {
  const got = new Intl.DateTimeFormat("en-US", {
    timeZone: zoneOf(tz),
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(ts);
  const n = (type: Intl.DateTimeFormatPartTypes): number => Number(got.find((p) => p.type === type)?.value ?? 0);
  return { y: n("year"), mo: n("month"), d: n("day"), h: n("hour") % 24, mi: n("minute") };
}

export function clockOf(ts: number, tz: string | undefined): string {
  const w = parts(ts, tz);
  return `${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`;
}

export function dateIsoDayOf(ts: number, tz: string | undefined): string {
  const w = parts(ts, tz);
  return `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

export function dayKeyOf(ts: number, tz: string | undefined): string {
  return dateIsoDayOf(ts, tz);
}

export function dayLabelOf(ts: number, tz: string | undefined, activeLang = lang(), referenceTs = ts): string {
  const w = parts(ts, tz);
  const refYear = parts(referenceTs, tz).y;
  const sameYear = w.y === refYear;
  const utcNoon = Date.UTC(w.y, w.mo - 1, w.d, 12);
  if (activeLang.toLowerCase().startsWith("zh")) {
    const weekday = new Intl.DateTimeFormat(activeLang, { weekday: "short", timeZone: "UTC" }).format(utcNoon);
    const prefix = sameYear ? "" : `${w.y}年`;
    return `${prefix}${w.mo}月${w.d}日 ${weekday}`;
  }
  return new Intl.DateTimeFormat(activeLang || "en", {
    weekday: "long",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(utcNoon);
}

export function minutesOf(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
