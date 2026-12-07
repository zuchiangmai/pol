import {
  type CityHold,
  type CitySpace,
  EVENT_SPAN_MS,
  effectiveSpaceEnd,
  findSpaceConflict as findHoldConflict,
  LIVE_GRACE_MS,
  matchCitySpace,
  type SpaceSlot,
  type SpaceTranslate,
} from "@pol/app-kit";
import type { Ev, EvCity } from "./model.ts";

export { effectiveSpaceEnd, matchCitySpace };

const HOUR = 3_600_000;
const DAY_MS = 86_400_000;

interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly wd: number;
  readonly key: string;
}

const fmts = new Map<string, Intl.DateTimeFormat>();
const fmtOf = (tz: string): Intl.DateTimeFormat => {
  let f = fmts.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone: "UTC",
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    fmts.set(tz, f);
  }
  return f;
};

function wall(ts: number, tz: string): Wall {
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
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ts / 60_000) * 60_000;
};

function zoned(value: string, tz: string): number {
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

export function gmt(ts: number, tz: string): string {
  const o = Math.round(offsetOf(ts, tz) / 60_000);
  const h = Math.trunc(Math.abs(o) / 60);
  const m = Math.abs(o) % 60;
  return `GMT${o < 0 ? "-" : "+"}${h}${m ? `:${two(m)}` : ""}`;
}

function shiftDay(day: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10);
}

const plus = (key: string, days: number): string => new Date(Date.parse(`${key}T12:00Z`) + days * 24 * HOUR).toISOString().slice(0, 10);

export function zoneOf(list: readonly { readonly tz: string }[], fallback: string): string {
  const n = new Map<string, number>();
  for (const e of list) if (e.tz) n.set(e.tz, (n.get(e.tz) || 0) + 1);
  let best = fallback;
  let most = 0;
  for (const [tz, k] of n) {
    if (k > most) {
      best = tz;
      most = k;
    }
  }
  return best;
}

export function groupOf(start: number, now: number, tz: string, ws: number): "today" | "week" | "later" {
  const today = wall(now, tz);
  const key = wall(start, tz).key;
  if (key <= today.key) return "today";
  return key < plus(today.key, (ws - today.wd + 7) % 7 || 7) ? "week" : "later";
}

const listed = (e: Ev): boolean => e.review === "" || e.review === "ok";
const hostedIn = (c: EvCity, e: Ev): boolean =>
  !!e.src || !!e.archived || c.members.has(e.host) || c.allowVisitors !== false || e.review === "ok";
const inCity = (e: Ev, c: EvCity | null): boolean => !!c && e.polis === c.id && hostedIn(c, e) && listed(e);
export const ofCity = (e: Ev, c: EvCity): boolean => inCity(e, c) && (e.scope === "public" || (e.scope === "polis" && c.member));
export const isHost = (e: Ev, who: string): boolean => !!who && e.hosts.includes(who);

const endOf = (e: Pick<Ev, "start" | "end">): number => e.end ?? e.start + EVENT_SPAN_MS;
const lastStep = (e: Ev, now: number): Ev["steps"][number] | null => {
  let cur: Ev["steps"][number] | null = null;
  for (const x of e.steps) if (x.at <= now && (!cur || x.at > cur.at)) cur = x;
  return cur;
};

export function phaseOf(e: Ev, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  const st = lastStep(e, now);
  if (st && st.at >= (e.stateAt || 0)) {
    if (st.i >= e.agenda.length) return "ended";
    return now > Math.max(endOf(e), st.at) + LIVE_GRACE_MS ? "past" : "live";
  }
  if (e.state === "live" && now > Math.max(endOf(e), e.stateAt || 0) + LIVE_GRACE_MS) return "past";
  if (e.state === "live") return e.state;
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}

export const isOver = (e: Ev, now: number): boolean => {
  const p = phaseOf(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > endOf(e));
};

const byStart = (a: Ev, b: Ev): number => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function seasonsOf(k: { readonly world: ReadonlyMap<string, Ev>; readonly city: EvCity | null }): Ev[] {
  const c = k.city;
  return [...k.world.values()]
    .filter((e) => e.kind === "season" && e.state !== "cancelled" && (c ? inCity(e, c) : e.review !== "wait" && e.review !== "no"))
    .sort(byStart);
}

export function eventsIn(k: { readonly world: ReadonlyMap<string, Ev>; readonly city: EvCity | null }, id: string): Ev[] {
  const c = k.city;
  return [...k.world.values()].filter((e) => e.season === id && e.state !== "cancelled" && (!c || ofCity(e, c))).sort(byStart);
}

export type HostFace = { readonly who: string } | { readonly name: string; readonly image: string; readonly url: string };

export function hostFaces(e: Pick<Ev, "src" | "srcHosts">): HostFace[] {
  if (!e.src) return [];
  const fallback = e.src.host || e.src.group || e.src.from;
  const out: HostFace[] = [];
  const seenWho = new Set<string>();
  const theirs = e.srcHosts.length ? e.srcHosts : fallback ? [{ id: "", name: fallback, image: "", url: e.src.url }] : [];
  for (const x of theirs) {
    if (x.who) {
      if (!seenWho.has(x.who)) {
        seenWho.add(x.who);
        out.push({ who: x.who });
      }
      continue;
    }
    const name = x.name || fallback;
    if (name) out.push({ name, image: x.image, url: x.url });
  }
  return out;
}

export interface SpaceConflictInfo {
  readonly start: number;
  readonly end: number;
  readonly timeText: string;
  readonly message: string;
  readonly day?: string;
}

export function findSpaceConflict(
  t: SpaceTranslate,
  holds: readonly CityHold[],
  space: CitySpace | undefined,
  slots: readonly SpaceSlot[],
  tz: string,
  ignoreEventRef?: string,
): SpaceConflictInfo | undefined {
  const hit = findHoldConflict(t, holds, space, slots, tz, ignoreEventRef, { anonymous: true });
  if (!hit) return undefined;
  return {
    start: hit.hold.start,
    end: hit.hold.end,
    timeText: hit.timeText,
    message: hit.message,
    ...(hit.day === undefined ? {} : { day: hit.day }),
  };
}

export function spaceRuleHint(t: SpaceTranslate, space: CitySpace | undefined): string | undefined {
  if (!space || space.rule === "direct") return undefined;
  return t("This space needs a space officer’s approval. Until then you can still save the event and share it in the city.");
}

export function buildDraftSpaceSlots(
  draft: { readonly start: string; readonly end: string; readonly tz: string; readonly allDay?: boolean },
  activeDays: readonly string[],
): readonly SpaceSlot[] {
  const [sDay = "", sTime = "19:00"] = draft.start.split("T");
  const baseStart = draft.allDay ? zoned(`${sDay}T00:00`, draft.tz) : zoned(draft.start, draft.tz);
  if (!Number.isFinite(baseStart)) return [];
  const eDayRaw = (draft.end.split("T")[0] ?? "") || sDay;
  const eTime = draft.end.split("T")[1] ?? "";
  const baseEnd = draft.allDay ? zoned(`${eDayRaw}T23:59`, draft.tz) : draft.end ? zoned(draft.end, draft.tz) : Number.NaN;
  const hasExplicitEnd = Number.isFinite(baseEnd);
  if (activeDays.length <= 1) {
    return [{ ...(sDay ? { day: sDay } : {}), start: baseStart, end: hasExplicitEnd ? baseEnd : null }];
  }
  const spanDays = Math.max(0, Math.round((Date.parse(`${eDayRaw}T00:00Z`) - Date.parse(`${sDay}T00:00Z`)) / DAY_MS));
  return activeDays.map((occDay) => {
    const occStart = draft.allDay ? zoned(`${occDay}T00:00`, draft.tz) : zoned(`${occDay}T${sTime}`, draft.tz);
    const occEndDay = spanDays > 0 ? shiftDay(occDay, spanDays) : occDay;
    const occEnd = draft.allDay ? zoned(`${occEndDay}T23:59`, draft.tz) : hasExplicitEnd ? zoned(`${occEndDay}T${eTime}`, draft.tz) : null;
    return { day: occDay, start: occStart, end: occEnd };
  });
}
