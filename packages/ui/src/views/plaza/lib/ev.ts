// The few time helpers 广场's view takes from V0.2's events library (sibian-os
// src/lib/ev.js): an instant's wall time in a zone, and how a day and a
// time of day are written in the person's language. As they were, but for
// one thing: an event with no zone, or one Intl does not know, is drawn in
// the device's.

import { locale } from "../../../v02/lib/i18n.js";

export interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  wd: number;
  key: string;
}

const deviceZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const known = new Map<string, boolean>();
/** Whether a zone is named and Intl knows it: an event's zone is what its host wrote. */
export function zoneOk(tz: string): boolean {
  if (!tz) return false;
  let ok = known.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    if (known.size >= 512) known.clear();
    known.set(tz, ok);
  }
  return ok;
}

const fmts = new Map<string, Intl.DateTimeFormat>();
const fmtOf = (tz: string): Intl.DateTimeFormat => {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    fmts.set(tz, f);
  }
  return f;
};

/** An instant's wall time in a zone; no zone, or one Intl does not know, is the device's. */
export function wall(ts: number, tz: string): Wall {
  const p = Object.fromEntries(
    fmtOf(zoneOk(tz) ? tz : deviceZone())
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );
  const y = +p.year;
  const mo = +p.month;
  const d = +p.day;
  const h = +p.hour % 24;
  const mi = +p.minute;
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}

const two = (n: number): string => String(n).padStart(2, "0");
const hm = (w: Wall): string => `${two(w.h)}:${two(w.mi)}`;

// Days and months in the person's language; the wall time is already in its zone, so the day is formatted as UTC's.
const labels = new Map<string, Intl.DateTimeFormat>();
const df = (opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const loc = locale() as string;
  const k = loc + JSON.stringify(opts);
  let f = labels.get(k);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(loc, { ...opts, timeZone: "UTC" });
    } catch {
      f = new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" });
    }
    labels.set(k, f);
  }
  return f;
};

/** A wall time (y, mo, and d when given) formatted with Intl's options. */
export const wallFmt = (w: Pick<Wall, "y" | "mo"> & { d?: number }, opts: Intl.DateTimeFormatOptions): string =>
  df(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));

const cycles = new Map<string, boolean>();
const twelve = (): boolean => {
  const loc = locale() as string;
  let c = cycles.get(loc);
  if (c === undefined) {
    let cycle = "h23";
    try {
      cycle = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23";
    } catch {
      // A language Intl does not know reads the 24-hour clock.
    }
    c = cycle === "h11" || cycle === "h12";
    cycles.set(loc, c);
  }
  return c;
};

/** A time of day as the language writes it: 19:30, or 7:30 PM. */
export const clock = (w: Wall): string => (twelve() ? df({ hour: "numeric", minute: "2-digit" }).format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)) : hm(w));

/** A day with its weekday: 9月28日周一, Mon, Sep 28. */
export const dayLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });
