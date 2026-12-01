import type { CityView } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import type { Happening, SyncState } from "./events.ts";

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
    spaces.push({
      id: key,
      name,
      place: (item.body.place ?? "").trim(),
      kind: item.body.kind ?? "room",
      cap: item.body.cap && item.body.cap > 0 ? item.body.cap : 0,
      hours: (item.body.hours ?? "").trim(),
      rule: item.body.rule,
      about: (item.body.about ?? "").trim(),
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
    let baseStanding: HoldStanding;
    let priority = 2;
    if (rev) {
      baseStanding = rev.body.ok ? "ok" : "no";
      priority = 0;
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
 * approve its space. Undefined when the event holds no managed space.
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
