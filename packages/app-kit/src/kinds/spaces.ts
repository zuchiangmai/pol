import type { CityView } from "@pol/contract/city";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, retractPath, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { AppServices } from "../context.ts";
import { type Item, newKey, type RecordType, record } from "../record.ts";
import { refusal } from "../refusal.ts";
import { type Infer, s } from "../schema.ts";
import { calendarOf, eventRecordsOf, type Happening, heldByType, type SyncState } from "./events.ts";
import { type ResolvedFormDef, submitFormEntry, validateFormAnswers } from "./forms.ts";
import { parseHeld, v02FromHeld } from "./v02.ts";

export type SpaceRule = "direct" | "review" | "open";
export type SpaceKind = "public" | "room";
export type HoldStanding = "ok" | "wait" | "no";

const SpaceItemBody = s.object({
  name: s.text(80),
  place: s.optional(s.string(120)),
  kind: s.optional(s.oneOf("public", "room")),
  cap: s.optional(s.int()),
  hours: s.optional(s.string(60)),
  rule: s.oneOf("direct", "review", "open"),
  about: s.optional(s.string(400)),
  screenForm: s.optional(s.string(200)),
  order: s.optional(s.int()),
  off: s.optional(s.boolean()),
});
export type SpaceItemBody = Infer<typeof SpaceItemBody>;

const SpaceHoldBody = s.object({
  space: s.string(200),
  start: s.int(),
  end: s.int(),
  tz: s.optional(s.string(64)),
  title: s.text(120),
  from: s.optional(s.string(40)),
  ref: s.optional(s.string(600)),
  screen: s.optional(s.boolean()),
});
export type SpaceHoldBody = Infer<typeof SpaceHoldBody>;

const SpaceReviewBody = s.object({
  ok: s.boolean(),
  why: s.optional(s.string(400)),
  space: s.optional(s.string(200)),
  start: s.optional(s.int()),
  end: s.optional(s.int()),
});
export type SpaceReviewBody = Infer<typeof SpaceReviewBody>;

const SpacePlacesBody = s.object({
  places: s.array(s.text(120), 200),
});
export type SpacePlacesBody = Infer<typeof SpacePlacesBody>;

export const SpaceItems = record("space/item", SpaceItemBody);
export const SpaceHolds = record("space/hold", SpaceHoldBody);
export const SpaceReviews = record("space/review", SpaceReviewBody);
export const SpacePlaces = record("ev/places", SpacePlacesBody);

/** One space in the city after folding office records per key. */
export interface CitySpace {
  readonly id: string;
  readonly name: string;
  readonly place: string;
  readonly kind: SpaceKind;
  readonly cap: number;
  readonly hours: string;
  readonly rule: SpaceRule;
  readonly about: string;
  readonly screenForm?: string;
  readonly order: number;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
}

/** One time-slot hold or request on a space, whether written directly or linked from an event. */
export interface CityHold {
  readonly id: string;
  readonly key: string;
  readonly space: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly title: string;
  readonly by: string;
  readonly at: number;
  readonly standing: HoldStanding;
  readonly why: string;
  readonly reviewBy: string;
  readonly reviewAt: number;
  readonly from: string;
  readonly ref: string;
  readonly screen?: boolean;
  readonly eventHold: boolean;
  readonly pending: boolean;
}

export interface FoldedSpaces {
  readonly spaces: readonly CitySpace[];
  readonly holds: readonly CityHold[];
}

/** Default duration (60 minutes) when an event or booking omits an explicit end timestamp. */
export const DEFAULT_SPACE_HOLD_MS = 3_600_000;

function isExcludedEvent(ev: Happening): boolean {
  return (
    ev.standing === "declined" ||
    ev.standing === "cancelled" ||
    ev.binned !== undefined ||
    ev.body.cancelled === true ||
    ev.body.state === "cancelled" ||
    ev.body.state === "removed"
  );
}

function newer<T>(a: Item<T>, b: Item<T>): boolean {
  return a.at > b.at || (a.at === b.at && compareCid(a.cid, b.cid) > 0);
}

function judged(rev: Item<SpaceReviewBody> | undefined, space: string, start: number, end: number): Item<SpaceReviewBody> | undefined {
  if (!rev) return undefined;
  const { body } = rev;
  if (body.space !== undefined && body.space !== space) return undefined;
  if (body.start !== undefined && body.start !== start) return undefined;
  if (body.end !== undefined && body.end !== end) return undefined;
  return rev;
}

function normPlace(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Deterministic Zu key for a space lifted from `ev/places`, so editing or hiding it writes to the same path. */
export function placeSpaceKey(name: string): string {
  const norm = normPlace(name);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let sample = "";
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    h1 = Math.imul(h1 ^ (c & 0xff), 0x01000193) >>> 0;
    h1 = Math.imul(h1 ^ (c >>> 8), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
    if (sample.length < 24 && ((c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x7a))) {
      sample += norm[i];
    }
  }
  const tag = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return sample ? `place-${sample}-${tag}` : `place-${tag}`;
}

function guessPlaceKind(name: string): SpaceKind {
  return /室|房|间|room|studio|pod|booth/i.test(name) ? "room" : "public";
}

/** Whether `person` holds an office that manages spaces and reviews space requests in `city`. */
export function canManageSpaces(city: CityView, person: string | undefined): boolean {
  if (person === undefined) return false;
  return city.holders.coordinator.includes(person) || city.holders.curator.includes(person);
}

/** Pure order-invariant fold of a city's spaces, holds, reviews, usual places, and space-linked events. */
export function foldSpaces(
  city: CityView,
  input: {
    readonly items: readonly Item<SpaceItemBody>[];
    readonly holds: readonly Item<SpaceHoldBody>[];
    readonly reviews: readonly Item<SpaceReviewBody>[];
    readonly events?: readonly Happening[];
    readonly places?: readonly Item<SpacePlacesBody>[];
  },
): FoldedSpaces {
  const officers = new Set([...city.holders.coordinator, ...city.holders.curator]);

  const latestItem = new Map<string, Item<SpaceItemBody>>();
  const firstAt = new Map<string, number>();
  for (const item of input.items) {
    if (!officers.has(item.by)) continue;
    const prevFirst = firstAt.get(item.key);
    if (prevFirst === undefined || item.at < prevFirst) firstAt.set(item.key, item.at);
    const had = latestItem.get(item.key);
    if (!had || newer(item, had)) latestItem.set(item.key, item);
  }

  const knownItemNames = new Set<string>();
  const spaces: CitySpace[] = [];
  for (const [key, item] of latestItem) {
    const name = item.body.name.trim();
    const norm = normPlace(name);
    if (norm !== "") knownItemNames.add(norm);
    if (item.body.off === true || name === "") continue;
    const screenForm = (item.body.screenForm ?? "").trim();
    spaces.push({
      id: key,
      name,
      place: (item.body.place ?? "").trim(),
      kind: item.body.kind ?? "room",
      cap: item.body.cap && item.body.cap > 0 ? item.body.cap : 0,
      hours: (item.body.hours ?? "").trim(),
      rule: item.body.rule,
      about: (item.body.about ?? "").trim(),
      ...(screenForm ? { screenForm } : {}),
      order: item.body.order ?? 0,
      by: item.by,
      at: item.at,
      pending: item.pending,
    });
  }

  let keptOfficerPlaces: Item<SpacePlacesBody> | undefined;
  let keptArchivedPlaces: Item<SpacePlacesBody> | undefined;
  for (const p of input.places ?? []) {
    if (p.key !== "list") continue;
    if (officers.has(p.by)) {
      if (!keptOfficerPlaces || newer(p, keptOfficerPlaces)) keptOfficerPlaces = p;
    } else if (p.archived === true) {
      if (!keptArchivedPlaces || newer(p, keptArchivedPlaces)) keptArchivedPlaces = p;
    }
  }
  const keptPlaces = keptOfficerPlaces ?? keptArchivedPlaces;
  if (keptPlaces) {
    const seenPlaceNorms = new Set<string>();
    let idx = 0;
    for (const raw of keptPlaces.body.places) {
      const name = raw.trim();
      const norm = normPlace(name);
      if (norm === "" || seenPlaceNorms.has(norm)) continue;
      seenPlaceNorms.add(norm);
      const key = placeSpaceKey(name);
      if (latestItem.has(key) || knownItemNames.has(norm)) continue;
      spaces.push({
        id: key,
        name,
        place: "",
        kind: guessPlaceKind(name),
        cap: 0,
        hours: "",
        rule: "direct",
        about: "",
        order: 1000 + idx,
        by: keptPlaces.by,
        at: keptPlaces.at,
        pending: keptPlaces.pending,
      });
      idx += 1;
    }
  }

  spaces.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    const fa = firstAt.get(a.id) ?? a.at;
    const fb = firstAt.get(b.id) ?? b.at;
    if (fa !== fb) return fa - fb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const spaceById = new Map(spaces.map((sp) => [sp.id, sp]));
  const spaceByName = new Map<string, CitySpace>();
  for (const sp of spaces) {
    const k = normPlace(sp.name);
    if (k !== "" && !spaceByName.has(k)) spaceByName.set(k, sp);
  }

  const latestReview = new Map<string, Item<SpaceReviewBody>>();
  for (const rev of input.reviews) {
    if (!officers.has(rev.by)) continue;
    const had = latestReview.get(rev.key);
    if (!had || newer(rev, had)) latestReview.set(rev.key, rev);
  }

  interface Candidate {
    readonly id: string;
    readonly key: string;
    readonly cid: string;
    readonly space: string;
    readonly start: number;
    readonly end: number;
    readonly tz: string;
    readonly title: string;
    readonly by: string;
    readonly at: number;
    readonly baseStanding: HoldStanding;
    readonly priority: number;
    readonly why: string;
    readonly reviewBy: string;
    readonly reviewAt: number;
    readonly from: string;
    readonly ref: string;
    readonly screen: boolean;
    readonly eventHold: boolean;
    readonly pending: boolean;
  }

  const candidates: Candidate[] = [];
  const linkedEventRefs = new Set<string>();
  const excludedEventRefs = new Set<string>();
  const slotOf = new Map<
    string,
    { readonly space: CitySpace; readonly start: number; readonly end: number; readonly hosts: ReadonlySet<string> }
  >();
  for (const ev of input.events ?? []) {
    if (isExcludedEvent(ev)) {
      excludedEventRefs.add(ev.ref);
      continue;
    }
    const sp =
      (ev.body.space ? spaceById.get(ev.body.space) : undefined) ?? (ev.body.place ? spaceByName.get(normPlace(ev.body.place)) : undefined);
    if (!sp) continue;
    const start = ev.body.start;
    const end = ev.body.end && ev.body.end > start ? ev.body.end : start + DEFAULT_SPACE_HOLD_MS;
    slotOf.set(ev.ref, { space: sp, start, end, hosts: new Set(ev.hosts ?? [ev.host]) });
  }
  const standsFor = (h: Item<SpaceHoldBody>, ref: string): boolean => {
    const slot = slotOf.get(ref);
    if (!slot) return false;
    return slot.hosts.has(h.by) && slot.space.id === h.body.space && slot.start === h.body.start && slot.end === h.body.end;
  };

  for (const h of input.holds) {
    if (h.body.ref && excludedEventRefs.has(h.body.ref)) continue;
    const sp = spaceById.get(h.body.space);
    const title = h.body.title.trim();
    if (!sp || title === "" || !(h.body.end > h.body.start)) continue;
    const id = `${h.by}~${h.key}`;
    const ref = h.body.ref && standsFor(h, h.body.ref) ? h.body.ref : "";
    if (ref !== "") linkedEventRefs.add(ref);
    const rev = judged(latestReview.get(id), sp.id, h.body.start, h.body.end);
    const byOfficer = officers.has(h.by);
    const needsReview = h.body.screen === true || Boolean(sp.screenForm);
    let baseStanding: HoldStanding;
    let priority = 2;
    if (rev) {
      baseStanding = rev.body.ok ? "ok" : "no";
      priority = 0;
    } else if (needsReview) {
      baseStanding = "wait";
      priority = 3;
    } else if (byOfficer) {
      baseStanding = "ok";
      priority = 1;
    } else if (sp.rule === "direct") {
      baseStanding = "ok";
      priority = 2;
    } else {
      baseStanding = "wait";
      priority = 3;
    }
    candidates.push({
      id,
      key: h.key,
      cid: h.cid,
      space: sp.id,
      start: h.body.start,
      end: h.body.end,
      tz: h.body.tz ?? "",
      title,
      by: h.by,
      at: h.at,
      baseStanding,
      priority,
      why: rev?.body.why?.trim() ?? "",
      reviewBy: rev?.by ?? "",
      reviewAt: rev?.at ?? 0,
      from: h.body.from ?? "",
      ref,
      screen: h.body.screen === true,
      eventHold: false,
      pending: h.pending || rev?.pending === true,
    });
  }

  for (const ev of input.events ?? []) {
    const slot = slotOf.get(ev.ref);
    if (!slot || linkedEventRefs.has(ev.ref)) continue;
    const { space: sp, start, end } = slot;
    const title = ev.body.title.trim();
    if (title === "") continue;
    const id = `ev:${ev.ref}`;
    const rev = judged(latestReview.get(id), sp.id, start, end);
    let baseStanding: HoldStanding;
    let priority = 1;
    if (rev) {
      baseStanding = rev.body.ok ? "ok" : "no";
      priority = 0;
    } else if (ev.host === city.did && ev.body.src !== undefined && ev.standing === "on") {
      baseStanding = "ok";
      priority = 1;
    } else if (sp.screenForm) {
      baseStanding = "wait";
      priority = 3;
    } else if (officers.has(ev.host)) {
      baseStanding = "ok";
      priority = 1;
    } else if (sp.rule === "direct") {
      baseStanding = "ok";
      priority = 2;
    } else {
      baseStanding = "wait";
      priority = 3;
    }
    candidates.push({
      id,
      key: ev.key,
      cid: ev.ref,
      space: sp.id,
      start,
      end,
      tz: ev.body.tz ?? "",
      title,
      by: ev.host,
      at: ev.at,
      baseStanding,
      priority,
      why: rev?.body.why?.trim() ?? "",
      reviewBy: rev?.by ?? "",
      reviewAt: rev?.at ?? 0,
      from: "events",
      ref: ev.ref,
      screen: false,
      eventHold: true,
      pending: rev?.pending === true,
    });
  }

  const okCandidates = candidates
    .filter((c) => c.baseStanding === "ok")
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.priority === 0 && a.reviewAt !== b.reviewAt) return b.reviewAt - a.reviewAt;
      if (a.at !== b.at) return a.at - b.at;
      const cidCmp = compareCid(a.cid, b.cid);
      if (cidCmp !== 0) return cidCmp;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const acceptedBySpace = new Map<string, { readonly start: number; readonly end: number }[]>();
  const conflictLost = new Set<string>();
  for (const c of okCandidates) {
    const taken = acceptedBySpace.get(c.space) ?? [];
    const hit = taken.some((slot) => c.start < slot.end && c.end > slot.start);
    if (hit) {
      conflictLost.add(c.id);
    } else {
      taken.push({ start: c.start, end: c.end });
      acceptedBySpace.set(c.space, taken);
    }
  }

  const holds: CityHold[] = candidates
    .map((c): CityHold => {
      const lost = conflictLost.has(c.id);
      return {
        id: c.id,
        key: c.key,
        space: c.space,
        start: c.start,
        end: c.end,
        tz: c.tz,
        title: c.title,
        by: c.by,
        at: c.at,
        standing: lost ? "no" : c.baseStanding,
        why: lost ? "该时段已有安排" : c.why,
        reviewBy: c.reviewBy,
        reviewAt: c.reviewAt,
        from: c.from,
        ref: c.ref,
        ...(c.screen ? { screen: true } : {}),
        eventHold: c.eventHold,
        pending: c.pending,
      };
    })
    .sort((a, b) => (a.start !== b.start ? a.start - b.start : a.at !== b.at ? a.at - b.at : a.id < b.id ? -1 : 1));

  return { spaces, holds };
}

/** Match an enabled `CitySpace` by explicit id or normalized exact name. */
export function matchCitySpace(spaces: readonly CitySpace[] | undefined, place: string, spaceId?: string): CitySpace | undefined {
  if (!spaces || spaces.length === 0) return undefined;
  if (spaceId) {
    const byId = spaces.find((s) => s.id === spaceId);
    if (byId) return byId;
  }
  const key = normPlace(place);
  if (key === "") return undefined;
  return spaces.find((s) => normPlace(s.name) === key);
}

/** Where an event's managed space stands: the hold that counts for it and the newest office review of that hold. */
export type EventSpaceStatus = Readonly<{
  spaceId: string;
  spaceName: string;
  rule: SpaceRule;
  holdId: string;
  standing: HoldStanding;
  why?: string;
  sync: SyncState;
}>;

/**
 * The space status of the event at `eventRef`, from folded spaces (foldSpaces): the newest explicit `space/hold` that a
 * host of the event signed for its current space and time (time, then id), else the hold the event makes itself
 * (`ev:<ref>`); its standing already carries the newest review by a space officer, and an approved event does not
 * approve its space, save one the city took in from Social Layer and listed, which holds it at once. Undefined when
 * the event holds no managed space.
 */
export function eventSpaceStatus(folded: Pick<FoldedSpaces, "spaces" | "holds">, eventRef: string): EventSpaceStatus | undefined {
  let hold: CityHold | undefined;
  let derived: CityHold | undefined;
  for (const h of folded.holds) {
    if (h.eventHold) {
      if (h.id === `ev:${eventRef}`) derived = h;
    } else if (h.ref === eventRef && (!hold || h.at > hold.at || (h.at === hold.at && h.id > hold.id))) hold = h;
  }
  const chosen = hold ?? derived;
  if (!chosen) return undefined;
  const space = folded.spaces.find((sp) => sp.id === chosen.space);
  if (!space) return undefined;
  return {
    spaceId: space.id,
    spaceName: space.name,
    rule: space.rule,
    holdId: chosen.id,
    standing: chosen.standing,
    ...(chosen.why === "" ? {} : { why: chosen.why }),
    sync: chosen.pending ? "pending" : "synced",
  };
}

/** First accepted hold on `spaceId` overlapping `[start, end)`, falling back to `DEFAULT_SPACE_HOLD_MS` when `end` is omitted and ignoring `holdId` or event `ref`. */
export function spaceConflict(
  holds: readonly CityHold[],
  spaceId: string,
  start: number,
  end: number | null | undefined,
  ignore?: { readonly holdId?: string; readonly eventRef?: string },
): CityHold | undefined {
  const effectiveEnd = end ?? start + DEFAULT_SPACE_HOLD_MS;
  if (!Number.isFinite(start) || !Number.isFinite(effectiveEnd) || !(effectiveEnd > start)) return undefined;
  const ignoreRef = ignore?.eventRef;
  return holds.find(
    (h) =>
      h.space === spaceId &&
      h.standing === "ok" &&
      h.end > h.start &&
      h.id !== ignore?.holdId &&
      (ignoreRef === undefined || (h.ref !== ignoreRef && h.id !== `ev:${ignoreRef}`)) &&
      start < h.end &&
      effectiveEnd > h.start,
  );
}

/** Whether a city space is marked as a podcast room or configured with a screening form. */
export function isPodcastSpace(space: Pick<CitySpace, "id" | "name" | "about" | "screenForm">): boolean {
  return Boolean(space.screenForm?.trim()) || /播客|podcast/i.test(`${space.id} ${space.name} ${space.about}`);
}

/** Filters `spaces` down to rooms configured for podcast booking or compliance screening. */
export function podcastSpacesOf(spaces: readonly CitySpace[]): readonly CitySpace[] {
  return spaces.filter(isPodcastSpace);
}

export type SpaceTranslate = (s: string, values?: Record<string, string | number>) => string;

export interface SpaceSlot {
  readonly day?: string;
  readonly start: number;
  readonly end?: number | null;
}

export interface DayHoldBar {
  readonly hold: CityHold;
  readonly leftPct: number;
  readonly widthPct: number;
  readonly timeText: string;
  readonly pending: boolean;
  readonly conflicting: boolean;
}

export interface DaySchedule {
  readonly day: string;
  readonly dayStartMs: number;
  readonly dayEndMs: number;
  readonly zone: string;
  readonly items: readonly DayHoldBar[];
  readonly pick: { readonly leftPct: number; readonly widthPct: number } | null;
}

export interface SpaceConflictInfo {
  readonly hold: CityHold;
  readonly timeText: string;
  readonly message: string;
  readonly day?: string;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function safeZone(zone: string | undefined): string {
  const candidate = zone?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}

function zoneWall(ms: number, zone: string): { y: number; mo: number; d: number; h: number; mi: number; day: string } {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const out: Record<string, string> = {};
  for (const part of fmt.formatToParts(ms)) {
    if (part.type !== "literal") out[part.type] = part.value;
  }
  const y = Number(out.year);
  const mo = Number(out.month);
  const d = Number(out.day);
  const h = Number(out.hour) % 24;
  const mi = Number(out.minute);
  return { y, mo, d, h, mi, day: `${out.year}-${out.month}-${out.day}` };
}

function zoneOffsetMs(ms: number, zone: string): number {
  const w = zoneWall(ms, zone);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ms / 60_000) * 60_000;
}

function shiftYmd(day: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10);
}

function zonedMidnight(day: string, zone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return Number.NaN;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0);
  const before = zoneOffsetMs(guess - 36 * HOUR_MS, zone);
  const after = zoneOffsetMs(guess + 36 * HOUR_MS, zone);
  const fits = [...new Set([guess - before, guess - after])].filter((ts) => {
    const w = zoneWall(ts, zone);
    return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) === guess;
  });
  return fits.length > 0 ? Math.min(...fits) : guess - before;
}

function offsetDay(ms: number, offsetMin: number): string {
  const d = new Date(ms + offsetMin * 60_000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function offsetClock(ms: number, offsetMin: number): string {
  const d = new Date(ms + offsetMin * 60_000);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function clockInTz(ms: number, tz: string | number): string {
  if (typeof tz === "number") return offsetClock(ms, tz);
  const w = zoneWall(ms, safeZone(tz));
  return `${pad2(w.h)}:${pad2(w.mi)}`;
}

function formatOffsetLabel(offsetMin: number): string {
  if (offsetMin === 0) return "UTC";
  const sign = offsetMin > 0 ? "+" : "-";
  const abs = Math.abs(Math.trunc(offsetMin));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${pad2(m)}`;
}

/** Formats a `[start, end]` span as `HH:MM–HH:MM` in an IANA timezone or numeric minute offset. */
export function formatHoldSpan(start: number, end: number, tz: string | number): string {
  return `${clockInTz(start, tz)}–${clockInTz(end, tz)}`;
}

/** Resolves an optional hold end timestamp using `DEFAULT_SPACE_HOLD_MS` when omitted. */
export function effectiveSpaceEnd(startMs: number, endMs?: number | null): number {
  if (!Number.isFinite(startMs)) return Number.NaN;
  if (endMs !== undefined && endMs !== null && Number.isFinite(endMs)) return endMs;
  return startMs + DEFAULT_SPACE_HOLD_MS;
}

function ignoreOpt(
  ignore?: string | { readonly holdId?: string; readonly eventRef?: string },
): { readonly holdId?: string; readonly eventRef?: string } | undefined {
  if (ignore === undefined) return undefined;
  return typeof ignore === "string" ? { eventRef: ignore } : ignore;
}

/**
 * Finds the first conflicting accepted hold across one or more candidate time slots. With `anonymous` the message says
 * only when the space is taken, never the title of what holds it.
 */
export function findSpaceConflict(
  t: SpaceTranslate,
  holds: readonly CityHold[],
  space: CitySpace | undefined,
  slots: readonly SpaceSlot[],
  tz: string | number,
  ignore?: string | { readonly holdId?: string; readonly eventRef?: string },
  options?: { readonly anonymous?: boolean },
): SpaceConflictInfo | undefined {
  if (!space || holds.length === 0) return undefined;
  const ignoreArg = ignoreOpt(ignore);
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot || !Number.isFinite(slot.start)) continue;
    const hit = spaceConflict(holds, space.id, slot.start, slot.end, ignoreArg);
    if (!hit) continue;
    const effectiveTz = typeof tz === "number" ? tz : safeZone(tz || hit.tz);
    const timeText = formatHoldSpan(hit.start, hit.end, effectiveTz);
    const dated = i > 0 && slot.day !== undefined && slot.day !== "";
    const message = options?.anonymous
      ? dated
        ? t("{date} 该时段已被占用（{time}）", { date: slot.day ?? "", time: timeText })
        : t("该时段已被占用（{time}）", { time: timeText })
      : dated
        ? t("{date} 与《{title}》（{time}）时间冲突", { date: slot.day ?? "", title: hit.title, time: timeText })
        : t("与《{title}》（{time}）时间冲突", { title: hit.title, time: timeText });
    return {
      hold: hit,
      timeText,
      message,
      ...(slot.day === undefined ? {} : { day: slot.day }),
    };
  }
  return undefined;
}

/** Builds a 24-hour day occupancy bar model for `<SpaceSchedulePanel />` around `[startMs, endMs)`. */
export function buildDaySchedule(
  space: CitySpace | undefined,
  holds: readonly CityHold[],
  startMs: number,
  endMs: number | null | undefined,
  tz: string | number,
  ignore?: string | { readonly holdId?: string; readonly eventRef?: string },
): DaySchedule | null {
  if (!space || !Number.isFinite(startMs)) return null;
  let day: string;
  let dayStartMs: number;
  let dayEndMs: number;
  let zoneLabel: string;
  if (typeof tz === "number") {
    day = offsetDay(startMs, tz);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    dayStartMs = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - tz * 60_000 : startMs;
    dayEndMs = dayStartMs + DAY_MS;
    zoneLabel = formatOffsetLabel(tz);
  } else {
    zoneLabel = safeZone(tz);
    day = zoneWall(startMs, zoneLabel).day;
    const nextDay = shiftYmd(day, 1);
    const rawStart = zonedMidnight(day, zoneLabel);
    const rawEnd = zonedMidnight(nextDay, zoneLabel);
    dayStartMs = Number.isFinite(rawStart) ? rawStart : startMs;
    dayEndMs = Number.isFinite(rawEnd) && rawEnd > dayStartMs ? rawEnd : dayStartMs + DAY_MS;
  }

  const span = dayEndMs - dayStartMs;
  const slotEnd = effectiveSpaceEnd(startMs, endMs);
  const hasSlot = Number.isFinite(slotEnd) && slotEnd > startMs;
  const ignoreArg = ignoreOpt(ignore);

  const dayHolds = holds
    .filter(
      (h) =>
        h.space === space.id &&
        h.standing !== "no" &&
        h.end > h.start &&
        h.id !== ignoreArg?.holdId &&
        (ignoreArg?.eventRef === undefined || (h.ref !== ignoreArg.eventRef && h.id !== `ev:${ignoreArg.eventRef}`)) &&
        h.end > dayStartMs &&
        h.start < dayEndMs,
    )
    .sort((a, b) => a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const items: DayHoldBar[] = dayHolds.map((hold) => {
    const s = Math.max(hold.start, dayStartMs);
    const e = Math.min(hold.end, dayEndMs);
    const leftPct = ((s - dayStartMs) / span) * 100;
    const widthPct = Math.max(1.5, ((e - s) / span) * 100);
    const conflicting = hold.standing === "ok" && hasSlot && startMs < hold.end && slotEnd > hold.start;
    return {
      hold,
      leftPct,
      widthPct,
      timeText: formatHoldSpan(hold.start, hold.end, tz),
      pending: hold.standing === "wait",
      conflicting,
    };
  });

  let pick: { readonly leftPct: number; readonly widthPct: number } | null = null;
  if (hasSlot && slotEnd > dayStartMs && startMs < dayEndMs) {
    const ps = Math.max(startMs, dayStartMs);
    const pe = Math.min(slotEnd, dayEndMs);
    pick = {
      leftPct: ((ps - dayStartMs) / span) * 100,
      widthPct: Math.max(1.5, ((pe - ps) / span) * 100),
    };
  }

  return { day, dayStartMs, dayEndMs, zone: zoneLabel, items, pick };
}

/** View object returned by `citySpacesUnit` once resolved against a `CityView`. */
export interface SpaceSlice {
  readonly fold: (city: CityView) => FoldedSpaces;
}

function isSpaceRelevant(type: string): boolean {
  return type.startsWith("space/") || type.startsWith("ev/") || type === "sola/auto" || type === "v02/link";
}

/** Pure order-invariant fold unit for a city's spaces, holds, reviews, usual places, and space-linked events. */
export function citySpacesUnit(city: string, key = "spaces.records"): Unit<Paths<HeldRecord>, SpaceSlice> {
  return {
    key,
    reads: [
      { to: city, type: "space/*" },
      { to: city, type: "ev/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isSpaceRelevant(rec.header.type)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state): SpaceSlice {
      const all = entriesOf(state).map((e) => e.value);
      const byType = heldByType(all);
      const of = <T>(kind: RecordType<T>) => parseHeld(byType.get(kind.type) ?? [], kind, city);
      const items = of(SpaceItems);
      const holds = of(SpaceHolds);
      const spaceReviews = of(SpaceReviews);
      const v02 = v02FromHeld(all, city);
      const placesList = v02.with(SpacePlaces, of(SpacePlaces)).filter((p) => p.key === "list");
      const events = eventRecordsOf(all, city, v02, byType);
      return {
        fold: (view: CityView) =>
          foldSpaces(view, {
            items,
            holds,
            reviews: spaceReviews,
            events: calendarOf(view, events),
            places: placesList,
          }),
      };
    },
  };
}

/** Options accepted by `submitScreenedSpaceHold`. */
export interface ScreenedSpaceHoldInput {
  readonly city: string;
  readonly space: Pick<CitySpace, "id">;
  readonly holds: readonly CityHold[];
  readonly start: number;
  readonly end: number;
  readonly tz?: string;
  readonly zoneOffset?: number;
  readonly title: string;
  readonly from?: string;
  readonly now: number;
  readonly def: Pick<ResolvedFormDef, "id" | "scope" | "target" | "open" | "fields">;
  readonly answers: Readonly<Record<string, unknown>>;
}

/** Validates time-slot conflict and screening answers, then writes `SpaceHolds` + `FormEntries` atomically with rollback on error. */
export async function submitScreenedSpaceHold(
  store: AppServices["store"],
  input: ScreenedSpaceHoldInput,
): Promise<{ readonly holdId: string; readonly holdKey: string; readonly entryId: string; readonly entryKey: string }> {
  const cleanTitle = input.title.trim().slice(0, 120);
  if (cleanTitle === "") throw refusal("请填写用途");
  if (!Number.isFinite(input.start) || !Number.isFinite(input.end) || !(input.end > input.start)) {
    throw refusal("结束时间须晚于开始时间");
  }
  const hit = spaceConflict(input.holds, input.space.id, input.start, input.end);
  if (hit) {
    const tzArg = input.tz?.trim() || input.zoneOffset || hit.tz || 0;
    throw refusal("与《{title}》（{time}）时间冲突", {
      title: hit.title,
      time: formatHoldSpan(hit.start, hit.end, tzArg),
    });
  }
  if (!input.def.open) throw refusal("表单已关闭");
  const errors = validateFormAnswers(input.def.fields, input.answers);
  const firstError = Object.values(errors)[0];
  if (firstError !== undefined) throw new Error(firstError);

  const holdBody: SpaceHoldBody = {
    space: input.space.id,
    start: Math.floor(input.start),
    end: Math.floor(input.end),
    title: cleanTitle,
    screen: true,
    ...(input.tz?.trim() ? { tz: input.tz.trim().slice(0, 64) } : {}),
    ...(input.from?.trim() ? { from: input.from.trim().slice(0, 40) } : {}),
  };
  if (!SpaceHolds.fits(holdBody)) throw refusal("预约内容格式不对");

  const holdKey = newKey(input.now, `${input.space.id}:${cleanTitle}`);
  const holdHeader = await store.write({
    type: SpaceHolds.type,
    key: holdKey,
    to: input.city,
    body: holdBody,
  });
  const holdId = `${holdHeader.by}~${holdHeader.key}`;
  try {
    const entry = await submitFormEntry(store, {
      def: input.def,
      city: input.city,
      answers: input.answers,
      at: input.now,
      target: holdId,
      ref: holdId,
      by: holdHeader.by,
    });
    return { holdId, holdKey: holdHeader.key, entryId: entry.id, entryKey: entry.key };
  } catch (err) {
    await SpaceHolds.remove(store, { key: holdHeader.key, to: input.city }).catch(() => undefined);
    throw err;
  }
}
