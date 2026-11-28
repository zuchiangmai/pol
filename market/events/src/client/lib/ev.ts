// What 活动's page computes from an event (V0.2's lib/ev.js, the part its
// views used): wall-clock time in an event's zone, where an event stands now,
// who is who on it, the poster's colours, the .ics file and the names typed
// in bulk. Pure functions of an event (model.ts Ev) and the time; the fold
// itself is the app's (src/fold.ts).

import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import type { Ev, EvCity, Person } from "../../model.ts";

/** A translate function, as the page's registration gives it. */
export type Say = (src: string, values?: Readonly<Record<string, unknown>>) => string;

export const HOUR = 3_600_000;

/** The language dates are written in: the person's, or English for the pseudo-language translators check with. */
export const localeNow = (): string => {
  const l = lang();
  return l === "en-XA" ? "en" : l;
};

/** Who sees an event: the keys are what records hold, the names in the person's words (V0.2's os words). */
export const SCOPES = (t: Say): Readonly<Record<string, string>> => ({
  public: t("公开", { $key: true, $ctx: "活动的日历范围：进城的日历和公告栏" }),
  polis: t("仅本城居民", { $key: true, $ctx: "活动的日历范围" }),
  link: t("不公开 · 凭链接", { $key: true, $ctx: "活动的日历范围：不进任何列表，有链接才打得开" }),
});
/** The grey line under each in the picker, saying who sees it. */
export const SCOPE_HINTS = (t: Say): Readonly<Record<string, string>> => ({
  public: t("进城的日历和公告栏，所有人都能看到", { $key: true }),
  polis: t("只有本城居民看得到", { $key: true }),
  link: t("不进任何列表，只有收到链接的人能打开和报名", { $key: true }),
});

// ---------- time: an instant and a zone name; shown as the wall clock in that zone ----------

export const localTz = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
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

/** The wall clock in `tz` at `ts`. */
export function wall(ts: number, tz: string): Wall {
  const p = Object.fromEntries(
    fmtOf(tz)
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
/**
 * The instant a wall clock in `tz` names (a datetime-local value). Of two instants a clock turned back names, the
 * first; a time a clock skipped (New York's 02:30 in March) is read with the offset before the change.
 */
export function zoned(value: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || "");
  if (!m) return Number.NaN;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const before = offsetOf(guess - 36 * HOUR, tz);
  const after = offsetOf(guess + 36 * HOUR, tz);
  const fits = [...new Set([guess - before, guess - after])].filter((ts) => {
    const w = wall(ts, tz);
    return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) === guess;
  });
  return fits.length ? Math.min(...fits) : guess - before;
}
const two = (n: number): string => String(n).padStart(2, "0");
export const inputValue = (ts: number, tz: string): string => {
  const w = wall(ts, tz);
  return `${w.key}T${two(w.h)}:${two(w.mi)}`;
};
export const hm = (w: Wall): string => `${two(w.h)}:${two(w.mi)}`;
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
/** A wall clock (its day the 1st when it has none) written with Intl's options; the zone is the wall clock's already. */
export const wallFmt = (w: Pick<Wall, "y" | "mo"> & { readonly d?: number }, opts: Intl.DateTimeFormatOptions): string =>
  df(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));
/** The name of a weekday, 0 being Sunday (2023-01-01 was one). */
export const weekday = (wd: number, style: "short" | "long" | "narrow" = "short"): string =>
  df({ weekday: style }).format(Date.UTC(2023, 0, 1 + wd));
/** The day a week starts on, as the language has it (Monday for Simplified Chinese, Sunday for English); Sunday when the browser cannot say. */
export function weekStart(): number {
  try {
    const l = new Intl.Locale(localeNow()) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const w = l.getWeekInfo ? l.getWeekInfo() : l.weekInfo;
    return w ? w.firstDay % 7 : 0;
  } catch {
    return 0;
  }
}
/** A time of day, written one way everywhere (fmt.clock); the wall clock is in its zone already. */
export const clock = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");
/** 9月28日 / Sep 28 */
export const mdLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric" });
/** 9月28日周一 / Mon, Sep 28 */
export const dayLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });
/** 2026年10月 / October 2026 */
export const monthLabel = (w: Wall): string => wallFmt(w, { year: "numeric", month: "long" });
export function gmt(ts: number, tz: string): string {
  const o = Math.round(offsetOf(ts, tz) / 60000);
  const h = Math.trunc(Math.abs(o) / 60);
  const m = Math.abs(o) % 60;
  return `GMT${o < 0 ? "-" : "+"}${h}${m ? `:${two(m)}` : ""}`;
}

// ---------- tags ----------

export const TAGS_MAX = 3;
export const TAG_LEN = 20;
/** A host's tags: trimmed, at most 20 characters each, the same tag once whatever its case, at most three. */
export function cleanTags(list: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const s = [...x.trim()].slice(0, TAG_LEN).join("").trim();
    const k = s.toLowerCase();
    if (!s || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length === TAGS_MAX) break;
  }
  return out;
}
/** The tags these events use, the most used first, each as it was first written. */
export function tagCounts(list: readonly Pick<Ev, "tags">[]): string[] {
  const by = new Map<string, { name: string; n: number }>();
  for (const e of list) {
    for (const x of e.tags) {
      const k = x.toLowerCase();
      const had = by.get(k) ?? { name: x, n: 0 };
      had.n += 1;
      by.set(k, had);
    }
  }
  return [...by.values()].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)).map((x) => x.name);
}

// ---------- where an event stands ----------

const hostsAt = (e: Ev): readonly string[] => e.hosts;

/** Who it is checked in, scanned, by hand, walked in, waiting; and the rate of those going at its start who came. */
export function tally(e: Ev): {
  checked: number;
  scan: number;
  manual: number;
  registered: number;
  walkIn: number;
  pending: number;
  rate: number | null;
} {
  let checked = 0;
  let scan = 0;
  let manual = 0;
  let walkIn = 0;
  let pending = 0;
  const registered = e.atStart.size;
  for (const p of e.people.values()) {
    if (p.status === "pending") pending++;
    if (p.status !== "checked") continue;
    checked++;
    if (p.kind === "scan") scan++;
    else manual++;
    if (!p.start) walkIn++;
  }
  return { checked, scan, manual, registered, walkIn, pending, rate: registered ? (checked - walkIn) / registered : null };
}
/** The rows of the list as a file: name, the first 16 of the DID, status, sign-up, approval and check-in times, how. By sign-up. */
export function csvRows(e: Ev, nameOf: (who: string) => string): [string, string, string, number | "", number | "", number | "", string][] {
  return [...e.people.values()]
    .sort((a, b) => (a.joinAt ?? a.checkAt ?? 0) - (b.joinAt ?? b.checkAt ?? 0) || (a.who < b.who ? -1 : 1))
    .map((p) => [nameOf(p.who), p.who.slice(0, 16), p.status, p.joinAt ?? "", p.okAt ?? "", p.checkAt ?? "", p.kind]);
}

/** On the city's calendar: no review is needed, or it passed. */
export const listed = (e: Ev): boolean => e.review === "" || e.review === "ok";
/** Held in this city: its host lives here, visitors may publish, it passed review, it was taken in, or V0.2 kept it. */
export const hostedIn = (c: EvCity, e: Ev): boolean =>
  !!e.src || !!e.archived || c.members.has(e.host) || c.allowVisitors !== false || e.review === "ok";
/** It belongs to this city and is on its calendar. */
export const inCity = (e: Ev, c: EvCity | null): boolean => !!c && e.polis === c.id && hostedIn(c, e) && listed(e);
export const endOf = (e: Pick<Ev, "start" | "end">): number => e.end ?? e.start + 3 * HOUR;
/** A host who pressed 开始 and never 结束 has it over half a day after its end. */
export const LIVE_GRACE = 12 * HOUR;
const lastStep = (e: Ev, now: number): Ev["steps"][number] | null => {
  let cur: Ev["steps"][number] | null = null;
  for (const x of e.steps) if (x.at <= now && (!cur || x.at > cur.at)) cur = x;
  return cur;
};
/** Where it stands: what its hosts pressed, else the clock. */
export function phase(e: Ev, now = Date.now()): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  const st = lastStep(e, now);
  if (st && st.at >= (e.stateAt || 0)) {
    if (st.i >= e.agenda.length) return "ended";
    return now > Math.max(endOf(e), st.at) + LIVE_GRACE ? "past" : "live";
  }
  if (e.state === "live" && now > Math.max(endOf(e), e.stateAt || 0) + LIVE_GRACE) return "past";
  if (e.state === "live") return e.state;
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}
export const over = (e: Ev, now = Date.now()): boolean => {
  const p = phase(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > endOf(e));
};
/** The day of it: under way, or from two hours before its start to its end. */
export const checkInOpen = (e: Ev, now = Date.now()): boolean => {
  const p = phase(e, now);
  return p === "live" || p === "due" || (p === "upcoming" && e.start - now <= 2 * HOUR);
};
/**
 * Not held because its city closed first (zumind 0184): `closed` is when the city closed (ms), and the event was to
 * start on a later day than that one, both days read in the event's own time zone. A cancelled one is not counted.
 */
export const unheld = (e: Ev, closed: number | undefined): boolean =>
  closed !== undefined && e.state !== "cancelled" && wall(e.start, e.tz).key > wall(closed, e.tz).key;
/** The moment a page is laid out by: before, day, after, cancelled. */
export function moment(e: Ev, now = Date.now()): "cancelled" | "after" | "day" | "before" {
  if (phase(e, now) === "cancelled") return "cancelled";
  if (over(e, now)) return "after";
  return checkInOpen(e, now) ? "day" : "before";
}

/** .ics: text escaped, lines folded at 75 bytes (RFC 5545); UID the event's id (RFC 7986 §5.3). */
const icsText = (v: string): string =>
  String(v || "")
    .replace(/\\/g, "\\\\")
    .replace(/([,;])/g, "\\$1")
    .replace(/\r?\n/g, "\\n");
const icsTime = (ts: number): string =>
  new Date(ts)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
function icsFold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = "";
  let n = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (n + b > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      n = 0;
    }
    cur += ch;
    n += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}
export function ics(e: Ev, url: string, now = Date.now()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Sibian//Events//ZH",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${e.id}`,
    `DTSTAMP:${icsTime(now)}`,
    `SEQUENCE:${e.sequence || 0}`,
    `LAST-MODIFIED:${icsTime(e.updated ?? e.at ?? now)}`,
    `DTSTART:${icsTime(e.start)}`,
    `DTEND:${icsTime(endOf(e))}`,
    `SUMMARY:${icsText(e.title)}`,
    ...(e.place ? [`LOCATION:${icsText(e.place)}`] : []),
    `DESCRIPTION:${icsText([e.about, e.link, url].filter(Boolean).join("\n\n"))}`,
    `URL:${url}`,
    ...(e.state === "cancelled" ? ["STATUS:CANCELLED"] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(icsFold).join("\r\n")}\r\n`;
}
/** A stamp: they checked in, and a host saw them. */
export const stamped = (e: Ev, who: string): boolean => e.here.has(who) && e.seen.has(who);
/** A host now (an event taken in from elsewhere is managed by the city's reviewers, who are not on its list). */
export const isHost = (e: Ev, who: string): boolean => !!who && hostsAt(e).includes(who);
/** A host named on the list: of an event taken in, only those on its list; of the city's own, every host. */
export const namedHost = (e: Ev, who: string): boolean => !!who && (e.src ? e.hosts.includes(who) : isHost(e, who));
/** Who the person is on it: host, steward (a reviewer managing one taken in), mod, crew, or "". */
export const partOf = (e: Ev, who: string): string =>
  namedHost(e, who) ? "host" : isHost(e, who) ? "steward" : !who ? "" : e.mods.includes(who) ? "mod" : e.crew.includes(who) ? "crew" : "";

/** What this device remembers the person has seen. */
type SeenMarks = { readonly since: number; readonly ids: Readonly<Record<string, string>> };

/** The reviews of the person's own events (not those taken in) not seen on this device, the newest first. */
export const unseenReviews = (w: ReadonlyMap<string, Ev>, me: string, seen: SeenMarks): Ev[] =>
  [...w.values()]
    .filter((e) => !e.src && !!e.reviewRec && isHost(e, me) && e.reviewAt >= (seen.since || 0) && seen.ids[e.id] !== e.reviewRec)
    .sort((a, b) => b.reviewAt - a.reviewAt);
/** Where the person's sign-up stands, when a host decided on it: let in, or not with why; `mark` is that decision. */
export function decisionOf(e: Ev, me: string): { ok: boolean; why: string; at: number; mark: string } | null {
  const p: Person | undefined = namedHost(e, me) ? undefined : e.people.get(me);
  if (p?.status === "going" && p.okAt != null && p.okBy !== me) return { ok: true, why: "", at: p.okAt, mark: `ok:${p.okAt}` };
  if (p?.status === "rejected" && p.noAt != null && p.noBy !== me) return { ok: false, why: p.why || "", at: p.noAt, mark: `no:${p.noAt}` };
  return null;
}
/** The decisions on the person's sign-ups not seen on this device, the newest first. */
export const unseenDecisions = (w: ReadonlyMap<string, Ev>, me: string, seen: SeenMarks): Ev[] =>
  [...w.values()]
    .map((e) => [e, decisionOf(e, me)] as const)
    .filter(([e, d]) => d && d.at >= (seen.since || 0) && seen.ids[e.id] !== d.mark)
    .sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
    .map(([e]) => e);
/** The events whose title, place or host's name has `q`, whatever its case. */
export function findEvents(
  list: readonly Ev[],
  q: string,
  name: ((who: string) => string) & { readonly handle?: (who: string) => string | undefined },
): Ev[] {
  const raw = q.trim().toLowerCase();
  const s = raw.startsWith("@") ? raw.slice(1) : raw;
  if (!s) return [...list];
  const has = (x: string): boolean =>
    String(x || "")
      .toLowerCase()
      .includes(s);
  return list.filter(
    (e) =>
      has(e.title) ||
      has(e.place) ||
      (e.src
        ? has(e.src.host) || has(e.src.group) || e.srcHosts.some((x) => has(x.name))
        : (e.hosts.length ? e.hosts : [e.host]).some((id) => has(name(id)) || has(name.handle?.(id) ?? ""))),
  );
}
/** Whom a host may pick: anyone with an identity to sign up; for the crew, only residents and those on it already. */
export const pickable = (
  e: Ev,
  who: string,
  { city, mine, going }: { city: EvCity | null; mine: readonly string[]; going: boolean },
): boolean => !isHost(e, who) && (going || !city || city.members.has(who) || mine.includes(who));
/** Who may record it: its hosts, its crew, and the residents of its city. */
export const mayRecord = (e: Ev, city: EvCity | null, who: string): boolean =>
  !!who && (isHost(e, who) || e.crew.includes(who) || (inCity(e, city) && !!city?.members.has(who)));
const lastStepIn = (e: Ev, now: number): Ev["steps"][number] | null => lastStep(e, now);
/** Which part of the run sheet it is in now: under way only. */
export function nowIn(e: Ev, now = Date.now()): number {
  const p = phase(e, now);
  if (p !== "live" && p !== "due") return -1;
  const st = lastStepIn(e, now);
  if (st && st.i < e.agenda.length) return st.i;
  let at = -1;
  e.agenda.forEach((x, i) => {
    if (x.at <= now) at = i;
  });
  return at;
}
/**
 * Names typed in bulk (separated by commas, 、, semicolons, lines), matched whatever their case: those to add, and
 * those not added and why (none, many of that name, in already, full).
 */
export function matchNames(
  text: string,
  candidates: readonly string[],
  nameOf: (who: string) => string,
  going: ReadonlyMap<string, unknown>,
  room: number,
): { add: string[]; miss: { name: string; why: "none" | "many" | "in" | "full" }[] } {
  const add: string[] = [];
  const miss: { name: string; why: "none" | "many" | "in" | "full" }[] = [];
  const key = (s: string): string => s.trim().toLowerCase();
  const names = [
    ...new Map(
      String(text || "")
        .split(/[,，、;；\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => [key(s), s]),
    ).values(),
  ];
  for (const name of names) {
    const hits = candidates.filter((who) => key(nameOf(who)) === key(name));
    const hit = hits[0];
    if (hit === undefined) miss.push({ name, why: "none" });
    else if (hits.length > 1) miss.push({ name, why: "many" });
    else if (going.has(hit) || add.includes(hit)) miss.push({ name, why: "in" });
    else if (add.length >= room) miss.push({ name, why: "full" });
    else add.push(hit);
  }
  return { add, miss };
}

// ---------- the poster ----------

export const hue = (id: string): number => {
  if (/^[0-9a-f]{4}/.test(id)) return Number.parseInt(id.slice(0, 4), 16) % 360;
  // pol: a ref, not a fingerprint — the same sum of its characters, always the same hue
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
};
/** The poster's grounds, by the key written in tint, as hues. */
export const TINTS: Readonly<Record<string, number>> = {
  wine: 345,
  brick: 12,
  amber: 36,
  olive: 75,
  pine: 150,
  teal: 185,
  ocean: 212,
  plum: 272,
};
/** The poster's hue: the tint picked, else the id's. */
export const hueOf = (e: { readonly id: string; readonly tint?: string }): number =>
  e.tint && Object.hasOwn(TINTS, e.tint) ? (TINTS[e.tint] ?? 0) : hue(e.id);
/** The poster's patterns, by the key written in motif (drawn by events.css); rings when none. */
export const MOTIFS: readonly string[] = ["rings", "stripes", "dots", "grid", "waves", "colonnade"];
export const motifOf = (e: { readonly motif?: string }): string => (e.motif && MOTIFS.includes(e.motif) ? e.motif : "rings");
/** A ground and a pattern at random. */
export const randomStyle = (pick = Math.random): { tint: string; motif: string } => {
  const tints = Object.keys(TINTS);
  return { tint: tints[Math.floor(pick() * tints.length)] ?? "teal", motif: MOTIFS[Math.floor(pick() * MOTIFS.length)] ?? "rings" };
};
/** Display names for poster ground tints. */
export const TINT_NAMES = (t: Say): Readonly<Record<string, string>> => ({
  wine: t("酒红"),
  brick: t("砖红"),
  amber: t("琥珀"),
  olive: t("橄榄绿"),
  pine: t("松绿"),
  teal: t("青绿"),
  ocean: t("海蓝"),
  plum: t("紫", { $ctx: "海报底色的名字" }),
});
/** Display names for poster motif patterns. */
export const MOTIF_NAMES = (t: Say): Readonly<Record<string, string>> => ({
  rings: t("圆环"),
  stripes: t("条纹"),
  dots: t("点阵"),
  grid: t("网格"),
  waves: t("波浪"),
  colonnade: t("柱廊"),
});

/** Extracts the first https/http URL when pasting a meeting invitation (e.g. Tencent Meeting / Zoom). */
export function extractMeetingLink(raw: string): { readonly url: string; readonly extracted: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { url: raw, extracted: false };
  const match = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i.exec(trimmed);
  if (!match?.[0]) return { url: raw, extracted: false };
  const url = match[0].replace(/[.,;:!?)}\]]+$/, "");
  return url !== trimmed ? { url, extracted: true } : { url: raw, extracted: false };
}

/** Formats the duration between startMs and endMs cleanly (e.g. "2h", "1h 30m", "30m", "全天"). */
export function formatDuration(t: Say, startMs: number, endMs: number, allDay = false): string {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return "";
  if (allDay) {
    const days = Math.max(1, Math.round((endMs - startMs) / (24 * HOUR)));
    return days > 1 ? t("{n} 天", { n: days }) : t("全天");
  }
  const mins = Math.round((endMs - startMs) / 60_000);
  if (mins <= 0) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 24 && m === 0 && h % 24 === 0) return t("{n} 天", { n: h / 24 });
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Shifts a YYYY-MM-DD date string by `days` calendar days in UTC. */
export function shiftDay(day: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10);
}

/** Builds YYYY-MM-DD occurrence dates for a daily or weekly recurring series. */
export function buildSeriesDates(startDay: string, mode: "daily" | "weekly", count: number): string[] {
  const step = mode === "daily" ? 1 : 7;
  const total = Math.max(2, Math.min(12, Math.round(count)));
  return Array.from({ length: total }, (_, i) => shiftDay(startDay, i * step));
}

// ---------- places ----------

/** A place as one: trimmed, its spaces one, whatever its case. */
export const placeKey = (p: string): string =>
  String(p || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
/** Where to look a place up on a map; none for an address on the web. */
export function mapLinks(p: string): { name: string; href: string }[] {
  const q = String(p || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!q || /^[a-z][\w+.-]*:\/\//i.test(q)) return [];
  const s = encodeURIComponent(q);
  return [
    { name: "OpenStreetMap", href: `https://www.openstreetmap.org/search?query=${s}` },
    { name: "Google Maps", href: `https://www.google.com/maps/search/?api=1&query=${s}` },
  ];
}
/** The places hosts wrote, each once with how often and its most written form, the most written first; none taken in. */
export function placeCounts(list: readonly Ev[]): { key: string; n: number; name: string }[] {
  const by = new Map<string, { n: number; names: Map<string, number> }>();
  for (const e of list) {
    const k = placeKey(e.place);
    if (!k || e.src) continue;
    const x = by.get(k) ?? { n: 0, names: new Map<string, number>() };
    by.set(k, x);
    const name = String(e.place).trim().replace(/\s+/g, " ");
    x.n++;
    x.names.set(name, (x.names.get(name) ?? 0) + 1);
  }
  return [...by.entries()]
    .map(([key, x]) => ({ key, n: x.n, name: [...x.names.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? "" }))
    .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
}
/** A copy's start: the next same weekday after the event and after now, at the same wall clock in its zone. */
export function weekOn(e: Ev, now = Date.now()): number {
  const [day = "", hhmm = ""] = inputValue(e.start, e.tz).split("T");
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  for (let k = 1; ; k++) {
    const s = zoned(`${new Date(Date.UTC(y, m - 1, d + 7 * k)).toISOString().slice(0, 10)}T${hhmm}`, e.tz);
    if (s > now) return s;
  }
}
