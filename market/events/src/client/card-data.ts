import { EVENT_SPAN_MS } from "@pol/app-kit";
import { eventsIn, zoneOf } from "../helpers.ts";
import type { Ev, EvCity } from "../model.ts";
import { coverOf } from "./kit.ts";
import { inCity, isHost, localTz, over, phase, placeKey, shiftDay, wall } from "./lib/ev.ts";

const DAY_MS = 86_400_000;
export const PULSE_START_MIN = 420;
export const PULSE_END_MIN = 1320;
export const PULSE_SPAN_MIN = PULSE_END_MIN - PULSE_START_MIN;

export const listedInCity = (e: Ev, city: EvCity | null): boolean =>
  e.kind !== "season" && e.scope !== "link" && !e.removed && inCity(e, city);

export function recurringTitlesOf(events: Iterable<Ev>): ReadonlySet<string> {
  const daysByTitle = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.kind === "season" || e.removed || e.state === "cancelled") continue;
    const norm = e.title.trim().toLowerCase();
    if (!norm) continue;
    const set = daysByTitle.get(norm) ?? new Set<string>();
    set.add(wall(e.start, e.tz).key);
    daysByTitle.set(norm, set);
  }
  const out = new Set<string>();
  for (const [norm, days] of daysByTitle) {
    if (days.size >= 2) out.add(norm);
  }
  return out;
}

export function isRecurring(e: Pick<Ev, "series" | "src" | "title">, repeated?: ReadonlySet<string>): boolean {
  if (e.series && e.series.trim() !== "") return true;
  if (e.src?.series && e.src.series.trim() !== "") return true;
  if (e.title.includes("↻")) return true;
  const norm = e.title.trim().toLowerCase();
  return Boolean(norm && repeated?.has(norm));
}

export function venueCode(place: string): string {
  const clean = place.trim();
  if (!clean) return "";
  const latin = clean.match(/[A-Za-z0-9]+/g);
  if (latin?.some((w) => /[A-Za-z]/.test(w))) {
    const words = latin.filter((w) => !/^\d+[FfBb]$/.test(w) && !/^[FfBb]\d+$/.test(w));
    const pick = words.length > 0 ? words : latin;
    const w0 = pick[0] ?? "";
    const w1 = pick[1] ?? "";
    const w2 = pick[2] ?? "";
    if (pick.length >= 3) return `${w0[0] ?? ""}${w1[0] ?? ""}${w2[0] ?? ""}`.toUpperCase();
    if (pick.length === 2) return `${w0.slice(0, 2)}${w1[0] ?? ""}`.toUpperCase();
    return w0.slice(0, 3).toUpperCase();
  }
  return [...clean.replace(/[\s·•\-/]+/g, "")].slice(0, 3).join("");
}

export function canQuickJoin(e: Pick<Ev, "going" | "hosts" | "approve" | "cap" | "state">, me: string): boolean {
  if (!me || e.state === "cancelled" || e.approve) return false;
  if (e.going.has(me) || e.hosts.includes(me)) return false;
  if (e.cap !== null && e.going.size >= e.cap) return false;
  return true;
}

export interface VenueSession {
  readonly ev: Ev;
  readonly live: boolean;
  readonly pct: number;
}

export interface VenueColumn {
  readonly key: string;
  readonly name: string;
  readonly code: string;
  readonly liveCount: number;
  readonly coverEvent?: Ev;
  readonly sessions: readonly VenueSession[];
}

export function liveVenuesOf(world: ReadonlyMap<string, Ev>, city: EvCity | null, me: string, now: number): readonly VenueColumn[] {
  const byVenue = new Map<
    string,
    {
      name: string;
      liveCount: number;
      earliest: number;
      coverEvent?: Ev;
      sessions: VenueSession[];
    }
  >();

  for (const e of world.values()) {
    if (e.kind === "season" || e.removed || e.state === "cancelled" || over(e, now)) continue;
    const mine = me !== "" && (e.going.has(me) || isHost(e, me));
    if (!mine && !listedInCity(e, city)) continue;
    const rawPlace = e.place.trim().replace(/\s+/g, " ");
    const key = placeKey(rawPlace);
    if (!key) continue;
    const p = phase(e, now);
    const live = p === "live" || p === "due";
    const isToday = live || wall(e.start, e.tz).key === wall(now, e.tz).key;
    if (!isToday) continue;

    const endMs = Math.max(e.start + 60_000, e.end ?? e.start + EVENT_SPAN_MS);
    const pct = live ? Math.max(4, Math.min(100, Math.round(((now - e.start) / (endMs - e.start)) * 100))) : 0;

    const group = byVenue.get(key) ?? {
      name: rawPlace,
      liveCount: 0,
      earliest: e.start,
      sessions: [],
    };
    if (live) group.liveCount += 1;
    if (e.start < group.earliest) group.earliest = e.start;
    if (!group.coverEvent && coverOf(e) !== null) group.coverEvent = e;
    group.sessions.push({ ev: e, live, pct });
    byVenue.set(key, group);
  }

  const cols = [...byVenue.entries()]
    .map(([key, g]): VenueColumn => {
      const sorted = [...g.sessions].sort(
        (a, b) => Number(b.live) - Number(a.live) || a.ev.start - b.ev.start || a.ev.id.localeCompare(b.ev.id),
      );
      return {
        key,
        name: g.name,
        code: venueCode(g.name),
        liveCount: g.liveCount,
        ...(g.coverEvent ? { coverEvent: g.coverEvent } : {}),
        sessions: sorted.slice(0, 2),
      };
    })
    .sort(
      (a, b) => b.liveCount - a.liveCount || (a.sessions[0]?.ev.start ?? 0) - (b.sessions[0]?.ev.start ?? 0) || a.key.localeCompare(b.key),
    );

  return cols.slice(0, 3);
}

export interface WeekSession {
  readonly ev: Ev;
  readonly recurring: boolean;
}

export interface WeekDayBucket {
  readonly index: number;
  readonly key: string;
  readonly wd: number;
  readonly dayOfMonth: number;
  readonly isToday: boolean;
  readonly isPeak: boolean;
  readonly fresh: number;
  readonly recurring: number;
  readonly total: number;
  readonly items: readonly WeekSession[];
}

export interface WeekSummary {
  readonly tz: string;
  readonly todayKey: string;
  readonly maxTotal: number;
  readonly peakTotal: number;
  readonly peakIndex: number;
  readonly days: readonly WeekDayBucket[];
}

export function weekBucketsOf(world: ReadonlyMap<string, Ev>, city: EvCity | null, now: number): WeekSummary {
  const qualifying = [...world.values()].filter((e) => listedInCity(e, city) && e.state !== "cancelled");
  const tz = zoneOf(qualifying, localTz());
  const repeated = recurringTitlesOf(qualifying);
  const today = wall(now, tz);
  const mondayOffset = (today.wd + 6) % 7;
  const monKey = shiftDay(today.key, -mondayOffset);

  const rawDays = Array.from({ length: 7 }, (_, index) => {
    const key = shiftDay(monKey, index);
    const wd = (index + 1) % 7;
    const dayOfMonth = Number(key.slice(8, 10));
    return {
      index,
      key,
      wd,
      dayOfMonth,
      isToday: key === today.key,
      fresh: 0,
      recurring: 0,
      items: [] as WeekSession[],
    };
  });

  const byKey = new Map(rawDays.map((d) => [d.key, d]));
  for (const e of qualifying) {
    const eKey = wall(e.start, e.tz).key;
    const bucket = byKey.get(eKey);
    if (!bucket) continue;
    const rec = isRecurring(e, repeated);
    if (rec) bucket.recurring += 1;
    else bucket.fresh += 1;
    bucket.items.push({ ev: e, recurring: rec });
  }

  let peakTotal = 0;
  let peakIndex = rawDays.findIndex((d) => d.isToday);
  if (peakIndex < 0) peakIndex = 0;

  for (const d of rawDays) {
    d.items.sort((a, b) => a.ev.start - b.ev.start || a.ev.id.localeCompare(b.ev.id));
    const tot = d.fresh + d.recurring;
    if (tot > peakTotal || (tot === peakTotal && tot > 0 && d.isToday)) {
      peakTotal = tot;
      peakIndex = d.index;
    }
  }

  const maxTotal = Math.max(1, peakTotal);
  const days: readonly WeekDayBucket[] = rawDays.map((d) => ({
    index: d.index,
    key: d.key,
    wd: d.wd,
    dayOfMonth: d.dayOfMonth,
    isToday: d.isToday,
    isPeak: peakTotal > 0 && d.index === peakIndex,
    fresh: d.fresh,
    recurring: d.recurring,
    total: d.fresh + d.recurring,
    items: d.items,
  }));

  return { tz, todayKey: today.key, maxTotal, peakTotal, peakIndex, days };
}

export interface PulsePill {
  readonly ev: Ev;
  readonly recurring: boolean;
  readonly past: boolean;
  readonly startMin: number;
  readonly endMin: number;
  readonly leftPct: number;
  readonly widthPct: number;
}

export interface PulseLane {
  readonly key: string;
  readonly name: string;
  readonly pills: readonly PulsePill[];
}

export interface PulsePoint {
  readonly x: number;
  readonly y: number;
  readonly min: number;
  readonly live: number;
}

export interface PulseSummary {
  readonly tz: string;
  readonly todayKey: string;
  readonly nowMin: number;
  readonly nowX: number;
  readonly nowY: number;
  readonly nowLive: number;
  readonly peakLive: number;
  readonly points: readonly PulsePoint[];
  readonly polyline: string;
  readonly area: string;
  readonly lanes: readonly PulseLane[];
  readonly sessions: readonly { readonly ev: Ev; readonly recurring: boolean; readonly startMin: number; readonly endMin: number }[];
}

export function fmtMinuteClock(min: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(min)));
  const h = String(Math.floor(clamped / 60)).padStart(2, "0");
  const m = String(clamped % 60).padStart(2, "0");
  return `${h}:${m}`;
}

export function liveAtMinute(sessions: readonly { readonly startMin: number; readonly endMin: number }[], min: number): number {
  let count = 0;
  for (const s of sessions) {
    if (s.startMin <= min && s.endMin > min) count += 1;
  }
  return count;
}

export function curveYForX(points: readonly PulsePoint[], x: number): number {
  if (points.length === 0) return 38;
  const clamped = Math.max(0, Math.min(600, x));
  const pos = (clamped / 600) * (points.length - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(points.length - 1, i0 + 1);
  const t = pos - i0;
  const y0 = points[i0]?.y ?? 38;
  const y1 = points[i1]?.y ?? 38;
  return y0 + (y1 - y0) * t;
}

export function pulseTodayOf(world: ReadonlyMap<string, Ev>, city: EvCity | null, now: number): PulseSummary {
  const qualifying = [...world.values()].filter((e) => listedInCity(e, city) && e.state !== "cancelled");
  const tz = zoneOf(qualifying, localTz());
  const repeated = recurringTitlesOf(qualifying);
  const today = wall(now, tz);
  const todayKey = today.key;

  const sessions: {
    readonly ev: Ev;
    readonly recurring: boolean;
    readonly startMin: number;
    readonly endMin: number;
  }[] = [];

  for (const e of qualifying) {
    const startW = wall(e.start, tz);
    const endMs = Math.max(e.start + 30 * 60_000, e.end ?? e.start + EVENT_SPAN_MS);
    const endW = wall(endMs - 1, tz);
    if (startW.key > todayKey || endW.key < todayKey) continue;
    const rawStart = e.allDay || startW.key < todayKey ? PULSE_START_MIN : startW.h * 60 + startW.mi;
    const rawEnd = e.allDay || endW.key > todayKey ? PULSE_END_MIN : Math.max(rawStart + 30, endW.h * 60 + endW.mi + 1);
    sessions.push({
      ev: e,
      recurring: isRecurring(e, repeated),
      startMin: rawStart,
      endMin: rawEnd,
    });
  }

  sessions.sort((a, b) => a.startMin - b.startMin || a.ev.start - b.ev.start || a.ev.id.localeCompare(b.ev.id));

  const steps = 60;
  const rawCounts: number[] = [];
  let peakLive = 0;
  for (let i = 0; i <= steps; i++) {
    const min = PULSE_START_MIN + (i / steps) * PULSE_SPAN_MIN;
    const c = liveAtMinute(sessions, min);
    if (c > peakLive) peakLive = c;
    rawCounts.push(c);
  }

  const weights = [0.18, 0.55, 1, 0.55, 0.18];
  const smoothed = rawCounts.map((_, idx) => {
    let sum = 0;
    let wSum = 0;
    for (let k = -2; k <= 2; k++) {
      const w = weights[k + 2] ?? 0;
      const sample = rawCounts[Math.max(0, Math.min(steps, idx + k))] ?? 0;
      sum += sample * w;
      wSum += w;
    }
    return wSum > 0 ? sum / wSum : 0;
  });

  const maxSmooth = Math.max(1, ...smoothed);
  const points: PulsePoint[] = smoothed.map((val, i) => {
    const x = Math.round((i / steps) * 600 * 10) / 10;
    const min = PULSE_START_MIN + (i / steps) * PULSE_SPAN_MIN;
    const y = peakLive === 0 ? 38 : Math.round((38 - (val / maxSmooth) * 31) * 10) / 10;
    return { x, y, min, live: rawCounts[i] ?? 0 };
  });

  const coords = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const polyline = coords;
  const area = `0,41 ${coords} 600,41`;

  const nowMin = today.h * 60 + today.mi;
  const clampedNow = Math.max(PULSE_START_MIN, Math.min(PULSE_END_MIN, nowMin));
  const nowX = Math.round(((clampedNow - PULSE_START_MIN) / PULSE_SPAN_MIN) * 600 * 10) / 10;
  const nowY = Math.round(curveYForX(points, nowX) * 10) / 10;
  const nowLive = liveAtMinute(sessions, nowMin);

  const byVenue = new Map<string, { name: string; list: typeof sessions }>();
  for (const s of sessions) {
    if (s.endMin <= PULSE_START_MIN || s.startMin >= PULSE_END_MIN) continue;
    const rawPlace = s.ev.place.trim().replace(/\s+/g, " ");
    const key = placeKey(rawPlace) || "__city__";
    const group = byVenue.get(key) ?? { name: rawPlace, list: [] };
    group.list.push(s);
    byVenue.set(key, group);
  }

  const lanes: PulseLane[] = [...byVenue.entries()]
    .sort((a, b) => b[1].list.length - a[1].list.length || (a[1].list[0]?.startMin ?? 0) - (b[1].list[0]?.startMin ?? 0))
    .slice(0, 3)
    .map(([key, group]) => {
      const pills: PulsePill[] = [];
      let cursor = PULSE_START_MIN;
      for (const item of group.list) {
        const clampedStart = Math.max(PULSE_START_MIN, cursor, item.startMin);
        const clampedEnd = Math.min(PULSE_END_MIN, Math.max(item.endMin, clampedStart));
        if (clampedEnd - clampedStart < 25) continue;
        const leftPct = ((clampedStart - PULSE_START_MIN) / PULSE_SPAN_MIN) * 100;
        const rawWidth = ((clampedEnd - clampedStart) / PULSE_SPAN_MIN) * 100;
        const widthPct = Math.max(6.5, Math.min(100 - leftPct, rawWidth - 0.6));
        cursor = clampedStart + Math.round((widthPct / 100) * PULSE_SPAN_MIN) + 6;
        pills.push({
          ev: item.ev,
          recurring: item.recurring,
          past: over(item.ev, now),
          startMin: item.startMin,
          endMin: item.endMin,
          leftPct: Math.round(leftPct * 10) / 10,
          widthPct: Math.round(widthPct * 10) / 10,
        });
      }
      return { key, name: group.name, pills };
    })
    .filter((lane) => lane.pills.length > 0);

  return {
    tz,
    todayKey,
    nowMin,
    nowX,
    nowY,
    nowLive,
    peakLive,
    points,
    polyline,
    area,
    lanes,
    sessions,
  };
}

export type SeasonTickState = "past" | "today" | "event" | "future";

export interface SeasonTick {
  readonly index: number;
  readonly day: number;
  readonly state: SeasonTickState;
  readonly major: boolean;
}

export interface SeasonProgress {
  readonly active: boolean;
  readonly day: number;
  readonly total: number;
  readonly ticks: readonly SeasonTick[];
}

export function seasonProgressOf(world: ReadonlyMap<string, Ev>, city: EvCity | null, season: Ev, now: number): SeasonProgress {
  const endMs = Math.max(season.start + DAY_MS, season.end ?? season.start + DAY_MS);
  const total = Math.max(1, Math.round((endMs - season.start) / DAY_MS));
  const p = phase(season, now);
  const active = p === "live" || p === "due" || (now >= season.start && now < endMs);
  const day = active ? Math.min(total, Math.max(1, Math.floor((now - season.start) / DAY_MS) + 1)) : 0;

  const children = eventsIn({ world, city }, season.id);
  const eventDays = new Set<number>();
  for (const child of children) {
    const d = Math.floor((child.start - season.start) / DAY_MS) + 1;
    if (d >= 1 && d <= total) eventDays.add(d);
  }

  const tickCount = Math.min(36, Math.max(7, total));
  const ticks: SeasonTick[] = Array.from({ length: tickCount }, (_, index) => {
    const mappedDay = total <= tickCount ? index + 1 : Math.min(total, Math.max(1, Math.round(((index + 0.5) / tickCount) * total)));
    const nextMapped = total <= tickCount ? mappedDay : Math.min(total, Math.max(mappedDay, Math.round(((index + 1) / tickCount) * total)));
    let hasToday = false;
    let hasEvent = false;
    for (let d = mappedDay; d <= nextMapped; d++) {
      if (active && d === day) hasToday = true;
      if (eventDays.has(d)) hasEvent = true;
    }
    const state: SeasonTickState = hasToday ? "today" : hasEvent ? "event" : active && mappedDay < day ? "past" : "future";
    return {
      index,
      day: mappedDay,
      state,
      major: mappedDay % 7 === 0 || mappedDay === 1 || mappedDay === total,
    };
  });

  if (active && !ticks.some((tk) => tk.state === "today") && ticks.length > 0) {
    const targetIdx = Math.min(ticks.length - 1, Math.max(0, Math.round(((day - 1) / Math.max(1, total - 1)) * (ticks.length - 1))));
    const prev = ticks[targetIdx];
    if (prev) ticks[targetIdx] = { ...prev, state: "today" };
  }

  return { active, day, total, ticks };
}

export function quickFeaturedList(world: ReadonlyMap<string, Ev>, city: EvCity | null, me: string, now: number): readonly Ev[] {
  const candidates = [...world.values()].filter((e) => {
    if (e.kind === "season" || e.removed || e.state === "cancelled" || over(e, now)) return false;
    const mine = me !== "" && (e.going.has(me) || isHost(e, me));
    return mine || listedInCity(e, city);
  });

  candidates.sort((a, b) => {
    const aLive = phase(a, now) === "live" || phase(a, now) === "due" ? 0 : 1;
    const bLive = phase(b, now) === "live" || phase(b, now) === "due" ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    const aMine = me !== "" && (a.going.has(me) || isHost(a, me)) ? 0 : 1;
    const bMine = me !== "" && (b.going.has(me) || isHost(b, me)) ? 0 : 1;
    if (aLive === 0 && aMine !== bMine) return aMine - bMine;
    return a.start - b.start || aMine - bMine || a.id.localeCompare(b.id);
  });

  return candidates.slice(0, 4);
}
