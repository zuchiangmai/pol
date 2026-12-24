import {
  type CityHold,
  type CitySpace,
  EVENT_SPAN_MS,
  type EventInitiatorCity,
  effectiveSpaceEnd,
  findSpaceConflict as findHoldConflict,
  isStandIn,
  LIVE_GRACE_MS,
  matchCitySpace,
  eventZoneOffset as offsetOf,
  resolveEventInitiators,
  type SpaceSlot,
  type SpaceTranslate,
  scheduledEventPhase,
  shiftEventDay as shiftDay,
  eventWall as wall,
  zonedEventTime as zoned,
  eventCalendarZone as zoneOf,
} from "@pol/app-kit";
import type { Ev, EvCity } from "./model.ts";

export { effectiveSpaceEnd, matchCitySpace, zoneOf };

const DAY_MS = 86_400_000;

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

export function groupOf(start: number, now: number, tz: string, ws: number): "today" | "week" | "later" {
  const today = wall(now, tz);
  const key = wall(start, tz).key;
  if (key <= today.key) return "today";
  return key < shiftDay(today.key, (ws - today.wd + 7) % 7 || 7) ? "week" : "later";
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
  return scheduledEventPhase(e.start, endOf(e), now);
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

export function hostFaces(
  e: Pick<Ev, "src" | "srcHosts"> & Partial<Pick<Ev, "host" | "hosts" | "polis" | "hostLog">>,
  city?: EventInitiatorCity,
): HostFace[] {
  const cityDid = city?.did ?? (e.polis || undefined);
  const effectiveCity: EventInitiatorCity | undefined = city || cityDid ? { ...city, did: cityDid } : undefined;
  const filteredHosts = e.hosts?.filter((h) => h !== cityDid && !(e.src && isStandIn(h)));
  const hasExplicit =
    e.hostLog && e.hostLog.length > 0 ? e.hostLog.length > 1 : e.src && e.srcHosts.some((h) => Boolean(h.who)) ? false : undefined;
  const initiators = resolveEventInitiators(
    {
      host: e.host ?? "",
      ...(filteredHosts !== undefined ? { hosts: filteredHosts } : {}),
      ...(hasExplicit !== undefined ? { explicitHosts: hasExplicit } : {}),
      src: e.src,
      srcHosts: e.srcHosts,
    },
    effectiveCity,
  );
  return initiators.map((init): HostFace => {
    if (init.kind === "account") return { who: init.did };
    if (init.kind === "city_official") return { name: init.name, image: "", url: "" };
    return { name: init.name, image: init.image ?? "", url: init.url ?? "" };
  });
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
