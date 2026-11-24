// What 策展's page computes from an event (V0.2's lib/ev.js, the part its
// curate view drew with): wall-clock time in an event's zone, where an event
// stands now, the colour of its cover, the usual places and search. Pure
// functions of an event (model.ts CurateEvent) and the time; the fold itself
// is the app's (src/desk.ts). Two things are pol's, marked where they are:
// an event with no zone is shown in the viewer's own, and an id that is not
// a fingerprint still gets a colour.

import { lang } from "@pol/locale/words";
import type { CurateEvent } from "../../model.ts";

/** A translate function, as the page's registration gives it. */
export type Say = (src: string, values?: Readonly<Record<string, unknown>>) => string;

export const HOUR = 3_600_000;

/** Who sees an event: the keys are what records hold, the names in the person's words (V0.2's os words). */
export const SCOPES = (t: Say): Readonly<Record<string, string>> => ({
  public: t("公开", { $key: true, $ctx: "活动的日历范围：进城的日历和公告栏" }),
  polis: t("仅本城居民", { $key: true, $ctx: "活动的日历范围" }),
  link: t("不公开 · 凭链接", { $key: true, $ctx: "活动的日历范围：不进任何列表，有链接才打得开" }),
});

// ---------- time: an instant and a zone name; shown as the wall clock in that zone ----------

const localTz = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
const zones = new Map<string, boolean>();
const validTz = (tz: string): boolean => {
  let ok = zones.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    if (zones.size >= 512) zones.clear();
    zones.set(tz, ok);
  }
  return ok;
};
/* pol: an event with no zone (pol's events may carry none) is shown in the viewer's own */
const zoneOf = (tz: string): string => (tz && validTz(tz) ? tz : localTz());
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

/** A wall clock: year, month, day, hour, minute, weekday (0 is Sunday), and the day as YYYY-MM-DD. */
export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly wd: number;
  readonly key: string;
}

/** The wall clock in `tz` (the viewer's when none) at `ts`. */
export function wall(ts: number, tz: string): Wall {
  const p: Record<string, string> = Object.fromEntries(
    fmtOf(zoneOf(tz))
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );
  const y = Number(p.year);
  const mo = Number(p.month);
  const d = Number(p.day);
  const h = Number(p.hour) % 24;
  const mi = Number(p.minute);
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}
const offsetOf = (ts: number, tz: string): number => {
  const w = wall(ts, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ts / 60000) * 60000;
};
const two = (n: number): string => String(n).padStart(2, "0");
const hm = (w: Wall): string => `${two(w.h)}:${two(w.mi)}`;

/** The language dates are written in: the person's, or English for the pseudo-language translators check with. */
const localeNow = (): string => {
  const l = lang();
  return l === "en-XA" ? "en" : l;
};
/* 星期、月、日按现在的语言排（Intl）。墙上时间已经换好了时区，这里把那一天当 UTC 的那一天排，不再换 */
const labels = new Map<string, Intl.DateTimeFormat>();
const df = (opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const loc = localeNow();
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
/** A wall clock (with at least its year and month; no day is the 1st) as Intl's options say. */
export const wallFmt = (w: Pick<Wall, "y" | "mo"> & { readonly d?: number }, opts: Intl.DateTimeFormatOptions): string =>
  df(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));
/* 给人看的钟点，按语言的习惯 */
const cycles = new Map<string, boolean>();
const twelve = (): boolean => {
  const loc = localeNow();
  let c = cycles.get(loc);
  if (c === undefined) {
    let cycle = "h23";
    try {
      cycle = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23";
    } catch {
      // A language Intl does not know: 24 hours.
    }
    c = cycle === "h11" || cycle === "h12";
    cycles.set(loc, c);
  }
  return c;
};
/** The time of day, as the person's language writes it. */
export const clock = (w: Wall): string =>
  twelve() ? df({ hour: "numeric", minute: "2-digit" }).format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)) : hm(w);
/** 9月28日周一 / Mon, Sep 28 */
export const dayLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });
/** 2026年10月 / October 2026: the heading of a month in a list grouped by month. */
export const monthLabel = (w: Wall): string => wallFmt(w, { year: "numeric", month: "long" });
/** The zone's offset from UTC at `ts`: GMT+7, GMT-3:30. */
export function gmt(ts: number, tz: string): string {
  const o = Math.round(offsetOf(ts, tz) / 60000);
  const h = Math.trunc(Math.abs(o) / 60);
  const m = Math.abs(o) % 60;
  return `GMT${o < 0 ? "-" : "+"}${h}${m ? `:${two(m)}` : ""}`;
}

// ---------- where an event stands now ----------

/** Its end: the end written, else three hours after the start. */
const endOf = (e: CurateEvent): number => e.end ?? e.start + 3 * HOUR;
/** Called off; over; begun; or still to come. pol's events in 策展 carry no live or ended state of their own. */
export type Phase = "cancelled" | "past" | "due" | "upcoming";
export function phase(e: CurateEvent, now: number): Phase {
  if (e.state === "cancelled") return "cancelled";
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}
/** Over: past its end, called off or not. */
export const over = (e: CurateEvent, now: number): boolean => now > endOf(e);

/** The events whose title, place or host's name has these letters, in any case (策展's 待审核 and 日历). */
export function findEvents(list: readonly CurateEvent[], q: string, name: (did: string) => string): CurateEvent[] {
  const s = q.trim().toLowerCase();
  if (!s) return [...list];
  const has = (x: string): boolean => x.toLowerCase().includes(s);
  return list.filter(
    (e) =>
      has(e.title) ||
      has(e.place) ||
      (e.src ? has(e.src.host) || has(e.src.group) : (e.hosts.length ? e.hosts : [e.host]).some((id) => has(name(id)))),
  );
}

/* pol: an id is a ref (<did>~<key>), not a hex fingerprint: its colour is a hash of the text */
const hue = (id: string): number => {
  if (/^[0-9a-f]{4}/.test(id)) return Number.parseInt(id.slice(0, 4), 16) % 360;
  let n = 0;
  for (const ch of id) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return n % 360;
};
const TINTS: Readonly<Record<string, number>> = { wine: 345, brick: 12, amber: 36, olive: 75, pine: 150, teal: 185, ocean: 212, plum: 272 };
/** The hue of an event's cover: the ground its hosts picked, else one worked out from its id. */
export const hueOf = (e: CurateEvent): number => (e.tint && Object.hasOwn(TINTS, e.tint) ? (TINTS[e.tint] ?? 0) : hue(e.id));

// ---------- the city's places ----------

/** A place as it is compared: trimmed, its runs of spaces one, in any case. */
export const placeKey = (p: string): string => p.trim().replace(/\s+/g, " ").toLowerCase();
/** Where to look a place up on a map: it is words, not a point, so they are searched for. None for an address on the web. */
export function mapLinks(p: string): { readonly name: string; readonly href: string }[] {
  const q = p.trim().replace(/\s+/g, " ");
  if (!q || /^[a-z][\w+.-]*:\/\//i.test(q)) return [];
  const s = encodeURIComponent(q);
  return [
    { name: "OpenStreetMap", href: `https://www.openstreetmap.org/search?query=${s}` },
    { name: "Google Maps", href: `https://www.google.com/maps/search/?api=1&query=${s}` },
  ];
}
/** The places the hosts wrote: how often each (one place by placeKey, named as it was written most), most first; those taken in do not count. */
export function placeCounts(list: readonly CurateEvent[]): { readonly key: string; readonly n: number; readonly name: string }[] {
  const by = new Map<string, { n: number; names: Map<string, number> }>();
  for (const e of list) {
    const k = placeKey(e.place);
    if (!k || e.src) continue;
    let x = by.get(k);
    if (!x) {
      x = { n: 0, names: new Map() };
      by.set(k, x);
    }
    const name = e.place.trim().replace(/\s+/g, " ");
    x.n++;
    x.names.set(name, (x.names.get(name) ?? 0) + 1);
  }
  return [...by.entries()]
    .map(([key, x]) => ({
      key,
      n: x.n,
      name: [...x.names.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? "",
    }))
    .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
}
