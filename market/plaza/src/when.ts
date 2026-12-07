import { LIVE_GRACE_MS } from "@pol/app-kit";
import type { Plaza, PlazaEvent, PlazaRule, ShowcaseEvent } from "./model.ts";
import { ruleRankOf, rulesOf } from "./rules.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SOON_AHEAD = 21 * DAY;
const SOON_MAX = 12;

export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

export function zoneOk(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function wall(ts: number, tz: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zoneOk(tz) ? tz : undefined,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(ts);
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: part("year"), mo: part("month"), d: part("day"), h: part("hour") % 24, mi: part("minute") };
}

function phaseOf(e: PlazaEvent, now: number): "cancelled" | "ended" | "live" | "past" | "due" | "upcoming" {
  if (e.state === "cancelled") return "cancelled";
  if (e.state === "ended") return "ended";
  if (e.state === "live") return now > e.end + LIVE_GRACE_MS ? "past" : "live";
  if (now > e.end) return "past";
  if (e.end - e.start > 36 * HOUR) return now >= e.start + 12 * HOUR ? "past" : now >= e.start ? "due" : "upcoming";
  if (now >= e.start) return "due";
  return "upcoming";
}

export const under = (e: PlazaEvent, now: number): boolean => {
  const phase = phaseOf(e, now);
  return phase === "live" || phase === "due";
};

export function soonOf(coming: readonly PlazaEvent[], now: number, dedup = true): PlazaEvent[] {
  const seenSeries = new Set<string>();
  const out: PlazaEvent[] = [];
  for (const e of coming) {
    if (e.end < now || e.start > now + SOON_AHEAD) continue;
    if (dedup && e.seriesKey) {
      if (seenSeries.has(e.seriesKey)) continue;
      seenSeries.add(e.seriesKey);
    }
    out.push(e);
    if (out.length >= SOON_MAX) break;
  }
  return out;
}

export const startedAt = (e: ShowcaseEvent, now: number): boolean =>
  e.pinned || e.explicit === "shown" || e.state === "live" || e.state === "ended" || e.start <= now;

export const isStageReady = (e: ShowcaseEvent): boolean =>
  e.photos.length > 0 || (e.materials ?? []).some((m) => m.kind === "audio" || m.kind === "deck");

export function splitShowcase(
  events: readonly ShowcaseEvent[],
  rules: readonly PlazaRule[],
  now: number,
): {
  readonly heroes: readonly ShowcaseEvent[];
  readonly scenes: readonly ShowcaseEvent[];
  readonly chronicles: readonly ShowcaseEvent[];
  readonly shownCount: number;
} {
  const shown = events.filter((e) => e.shown && startedAt(e, now));
  const stagePool = shown.filter(isStageReady);
  const chronicles = shown.filter((e) => !isStageReady(e));
  const firstActiveRuleId = rules.find((r) => r.on)?.id ?? "";

  const rankedForHero = [...stagePool].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aOrder = a.pinOrder ?? 0;
    const bOrder = b.pinOrder ?? 0;
    if (a.pinned && aOrder !== bOrder) return aOrder - bOrder;

    const aLive = under(a, now) ? 1 : 0;
    const bLive = under(b, now) ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;

    const aRealCount = a.realPhotos ?? 0;
    const bRealCount = b.realPhotos ?? 0;
    const aMajor = a.count >= 12 || aRealCount >= 4 || (firstActiveRuleId !== "" && a.ruleId === firstActiveRuleId && a.count >= 3) ? 1 : 0;
    const bMajor = b.count >= 12 || bRealCount >= 4 || (firstActiveRuleId !== "" && b.ruleId === firstActiveRuleId && b.count >= 3) ? 1 : 0;
    if (aMajor !== bMajor) return bMajor - aMajor;
    if (aMajor === 1) {
      const aVisual = a.photos.length > 0 ? 1 : 0;
      const bVisual = b.photos.length > 0 ? 1 : 0;
      if (aVisual !== bVisual) return bVisual - aVisual;
      const aSceneGallery = aRealCount >= 4 ? 1 : 0;
      const bSceneGallery = bRealCount >= 4 ? 1 : 0;
      if (aSceneGallery !== bSceneGallery) return bSceneGallery - aSceneGallery;
    }

    const aDeep = a.count >= 6 ? 1 : 0;
    const bDeep = b.count >= 6 ? 1 : 0;
    if (aDeep !== bDeep) return bDeep - aDeep;

    const aReal = aRealCount > 0 ? 1 : 0;
    const bReal = bRealCount > 0 ? 1 : 0;
    if (aReal !== bReal) return bReal - aReal;

    const aRank = ruleRankOf(a, rules);
    const bRank = ruleRankOf(b, rules);
    if (aRank !== bRank) return aRank - bRank;

    if (a.count !== b.count) return b.count - a.count;
    return b.start - a.start || (a.id < b.id ? -1 : 1);
  });

  const heroes = rankedForHero.slice(0, 3);
  const heroIds = new Set(heroes.map((h) => h.id));
  const scenes = stagePool
    .filter((e) => !heroIds.has(e.id))
    .sort((a, b) => {
      const aRank = ruleRankOf(a, rules);
      const bRank = ruleRankOf(b, rules);
      if (aRank !== bRank) return aRank - bRank;
      return b.start - a.start || (a.id < b.id ? -1 : 1);
    });
  return { heroes, scenes, chronicles, shownCount: shown.length };
}

export type Exposure =
  | { readonly key: "pinned"; readonly event: ShowcaseEvent }
  | { readonly key: "shown"; readonly event: ShowcaseEvent; readonly by: "curator" | "rule" | "media"; readonly rule: string }
  | { readonly key: "hidden"; readonly series: boolean }
  | { readonly key: "passed"; readonly event: ShowcaseEvent }
  | { readonly key: "coming" }
  | { readonly key: "none" };

export function exposureOf(
  p: Pick<Plaza, "events" | "coming" | "config"> & { readonly hidden?: Plaza["hidden"] | undefined },
  id: string,
): Exposure {
  const event = p.events.find((e) => e.id === id);
  if (event?.pinned) return { key: "pinned", event };
  const hid = p.hidden?.find((h) => h.id === id);
  if (hid || event?.explicit === "hidden" || event?.explicit === "series-hidden")
    return { key: "hidden", series: hid ? hid.series : event?.explicit === "series-hidden" };
  if (event?.shown) {
    if (event.explicit === "shown") return { key: "shown", event, by: "curator", rule: "" };
    const rule = event.ruleId ? rulesOf(p.config).find((r) => r.id === event.ruleId) : undefined;
    return rule ? { key: "shown", event, by: "rule", rule: rule.label } : { key: "shown", event, by: "media", rule: "" };
  }
  if (event) return { key: "passed", event };
  if (p.coming.some((e) => e.id === id)) return { key: "coming" };
  return { key: "none" };
}
