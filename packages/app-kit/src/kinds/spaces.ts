import { type CityView, resolveCityDid } from "@pol/contract/city";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, retractPath, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { AppServices } from "../context.ts";
import { type Item, newKey, type RecordType, record } from "../record.ts";
import { refusal } from "../refusal.ts";
import { type Infer, s } from "../schema.ts";
import { boundsOfYmd, epochOf, ymdOf } from "../time.ts";
import {
  BadgeDefs,
  BadgeGrants,
  type CohortAtomId,
  CohortDefs,
  CohortExprSchema,
  evalCohort,
  evalPersonCohort,
  type FoldedCohorts,
  foldCohorts,
  inspectSimpleAccessPolicy,
  PoapClaimFacts,
  PoapDropFacts,
  PoapGrantFacts,
  verifySpaceCheckinProof,
  withCooldownUsers,
} from "./cohorts.ts";
import {
  calendarOf,
  type DomainCalendarSnap,
  eventRecordsOf,
  type FileRef,
  FileRefSchema,
  fileCid,
  type Happening,
  heldByType,
  resolveEventInitiators,
  type SyncState,
} from "./events.ts";
import { type ResolvedFormDef, resolveSpaceScreenDef, submitFormEntry, validateFormAnswers } from "./forms.ts";
import { parseHeld, v02FromHeld } from "./v02.ts";

export type SpaceRule = "direct" | "review" | "open";
export type SpaceKind = "public" | "room";
export type HoldStanding = "ok" | "wait" | "no";

/** Functional space categories used for filtering, visual scenes, and cross-plugin discovery. */
export const SPACE_CATEGORIES = ["studio", "venue", "booth", "meeting", "commons", "coliving"] as const;
export type SpaceCategory = (typeof SPACE_CATEGORIES)[number];

const SpacePhotoItemSchema = s.object({
  image: FileRefSchema,
  caption: s.optional(s.string(120)),
});
/** On-record representation of a space or exhibition photograph (`space/item.photos`). */
export type SpacePhotoItem = Infer<typeof SpacePhotoItemSchema>;

const SpaceItemBody = s.object({
  name: s.text(80),
  place: s.optional(s.string(120)),
  kind: s.optional(s.oneOf("public", "room")),
  category: s.optional(s.oneOf(...SPACE_CATEGORIES)),
  cap: s.optional(s.int()),
  hours: s.optional(s.string(60)),
  rule: s.oneOf("direct", "review", "open"),
  about: s.optional(s.string(400)),
  exhibition: s.optional(s.string(160)),
  highlights: s.optional(s.array(s.string(60), 8)),
  photos: s.optional(s.array(SpacePhotoItemSchema, 8)),
  graceMin: s.optional(s.int()),
  cooldownDays: s.optional(s.int()),
  checkinPub: s.optional(s.string(120)),
  maxHours: s.optional(s.int()),
  reviewMaxHours: s.optional(s.int()),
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
  note: s.optional(s.string(400)),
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

const SpacePolicyBody = s.object({
  space: s.text(200),
  stewards: s.optional(CohortExprSchema),
  instant: s.optional(CohortExprSchema),
  review: s.optional(CohortExprSchema),
  instantMaxHours: s.optional(s.int()),
  reviewMaxHours: s.optional(s.int()),
});
/** Record body schema for per-space cohort booking rules and delegated stewards (`space/policy`). */
export type SpacePolicyBody = Infer<typeof SpacePolicyBody>;

const SpaceCheckinBody = s.object({
  space: s.text(200),
  holdId: s.text(320),
  at: s.int(),
  proof: s.optional(s.string(256)),
  bySteward: s.optional(s.boolean()),
});
/** Record body schema for a cryptographic QR or steward space arrival check-in (`space/checkin`). */
export type SpaceCheckinBody = Infer<typeof SpaceCheckinBody>;

const SpacePlacesBody = s.object({
  places: s.array(s.text(120), 200),
});
export type SpacePlacesBody = Infer<typeof SpacePlacesBody>;

export const SpaceItems = record("space/item", SpaceItemBody);
export const SpaceHolds = record("space/hold", SpaceHoldBody);
export const SpaceReviews = record("space/review", SpaceReviewBody);
export const SpacePolicies = record("space/policy", SpacePolicyBody);
export const SpaceCheckins = record("space/checkin", SpaceCheckinBody);
export const SpacePlaces = record("ev/places", SpacePlacesBody);

/** Resolved photograph entry on a folded `CitySpace`. */
export interface SpacePhoto {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly caption: string;
  readonly ref: FileRef;
}

/** One space in the city after folding office and steward records per key. */
export interface CitySpace {
  readonly id: string;
  readonly name: string;
  readonly place: string;
  readonly kind: SpaceKind;
  readonly category?: SpaceCategory;
  readonly cap: number;
  readonly hours: string;
  readonly rule: SpaceRule;
  readonly about: string;
  readonly exhibition?: string;
  readonly highlights?: readonly string[];
  readonly photos?: readonly SpacePhoto[];
  readonly graceMin?: number;
  readonly cooldownDays?: number;
  readonly checkinPub?: string;
  readonly maxHours?: number;
  readonly reviewMaxHours?: number;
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
  readonly note?: string;
  readonly by: string;
  readonly requesterDid?: string;
  readonly requesterLabel?: string;
  readonly at: number;
  readonly standing: HoldStanding;
  readonly why: string;
  /** Another hold won this time: the person reads SLOT_TAKEN, and `why` is empty. */
  readonly lost?: true;
  readonly reviewBy: string;
  readonly reviewAt: number;
  readonly from: string;
  readonly ref: string;
  readonly screen?: boolean;
  readonly checkedIn?: boolean;
  readonly eventHold: boolean;
  readonly pending: boolean;
}

export interface FoldedSpaces {
  readonly spaces: readonly CitySpace[];
  readonly holds: readonly CityHold[];
  readonly policies?: ReadonlyMap<string, SpacePolicyBody>;
  readonly cohorts?: FoldedCohorts;
}

/** Default duration (60 minutes) when an event or booking omits an explicit end timestamp. */
export const DEFAULT_SPACE_HOLD_MS = 3_600_000;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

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

/** Resolves the effective `SpaceCategory` of a space, inferring a sensible category when legacy records omit it. */
export function spaceCategoryOf(
  space: Pick<CitySpace, "name" | "kind" | "about"> & { readonly category?: SpaceCategory; readonly screenForm?: string },
): SpaceCategory {
  if (space.category) return space.category;
  const text = `${space.name} ${space.about}`;
  if (space.screenForm?.trim() || /播客|录音|podcast|studio/i.test(text)) return "studio";
  if (/电话亭|隔音仓|静音舱|phone|booth|pod/i.test(text)) return "booth";
  if (/院|宿|住|coliving|villa|house/i.test(text)) return "coliving";
  if (/展|厅|剧场|舞台|广场|event\s*space|library|hall|stage|gallery|venue/i.test(text)) return "venue";
  if (space.kind === "public" || /工位|客厅|花园|露台|commons|cowork|lounge/i.test(text)) return "commons";
  return "meeting";
}

/** Whether `person` holds a city office (`coordinator` or `curator`) that manages spaces across the city. */
export function canManageSpaces(city: CityView, person: string | undefined): boolean {
  if (person === undefined || person === "") return false;
  const resolved = resolveCityDid(city, person);
  return city.holders.coordinator.includes(resolved) || city.holders.curator.includes(resolved);
}

/** Whether `person` manages `spaceId` either via city office or via delegated `stewards` on `space/policy`. */
export function canManageSpace(
  city: CityView,
  spaceId: string,
  policies: ReadonlyMap<string, SpacePolicyBody> | undefined,
  cohorts: FoldedCohorts | undefined,
  person: string | undefined,
): boolean {
  if (!person) return false;
  const resolved = resolveCityDid(city, person);
  if (canManageSpaces(city, resolved)) return true;
  const pol = policies?.get(spaceId);
  if (!pol?.stewards || !cohorts) return false;
  return evalPersonCohort(pol.stewards, cohorts, resolved);
}

/** Whether `person` manages at least one space in `spaces` (or holds a city space office). */
export function canManageAnySpace(
  city: CityView,
  spaces: readonly Pick<CitySpace, "id">[],
  policies: ReadonlyMap<string, SpacePolicyBody> | undefined,
  cohorts: FoldedCohorts | undefined,
  person: string | undefined,
): boolean {
  if (!person) return false;
  if (canManageSpaces(city, person)) return true;
  return spaces.some((sp) => canManageSpace(city, sp.id, policies, cohorts, person));
}

function withinInstantHours(space: CitySpace, policy: SpacePolicyBody | undefined, start: number, end: number) {
  const maximum = policy
    ? policy.instantMaxHours && policy.instantMaxHours > 0
      ? policy.instantMaxHours
      : (space.maxHours ?? 4)
    : space.maxHours;
  return maximum === undefined || (end - start) / HOUR_MS <= maximum + 1e-6;
}

/** Effective booking capability for one person on one space, expressed in plain user-facing terms. */
export interface SpacePersonAccess {
  readonly canManage: boolean;
  readonly instant: boolean;
  readonly open: boolean;
  readonly maxHours: number;
  readonly blockedByCooldown: boolean;
  readonly missingAny: readonly CohortAtomId[];
}

/** Evaluates how `person` can book or manage `space` given optional `policy` and `cohorts`. */
export function evaluateSpaceForPerson(
  city: CityView,
  space: CitySpace,
  policy: SpacePolicyBody | undefined,
  cohorts: FoldedCohorts | undefined,
  person: string | undefined,
): SpacePersonAccess {
  const resolved = person ? resolveCityDid(city, person) : undefined;
  const singleMap = policy ? new Map<string, SpacePolicyBody>([[space.id, policy]]) : undefined;
  const canManage = canManageSpace(city, space.id, singleMap, cohorts, resolved);
  const instantMax = policy?.instantMaxHours && policy.instantMaxHours > 0 ? policy.instantMaxHours : (space.maxHours ?? 4);
  const reviewMax = policy?.reviewMaxHours && policy.reviewMaxHours > 0 ? policy.reviewMaxHours : (space.reviewMaxHours ?? instantMax);

  if (space.rule === "open") {
    return { canManage, instant: canManage, open: true, maxHours: reviewMax, blockedByCooldown: false, missingAny: [] };
  }
  const mandatoryScreen = Boolean(space.screenForm?.trim());
  if (canManage && !mandatoryScreen) {
    return { canManage: true, instant: true, open: false, maxHours: instantMax, blockedByCooldown: false, missingAny: [] };
  }
  if (mandatoryScreen) {
    return { canManage, instant: false, open: false, maxHours: reviewMax, blockedByCooldown: false, missingAny: [] };
  }
  if (policy && cohorts) {
    if (!policy.instant) {
      return { canManage, instant: false, open: false, maxHours: reviewMax, blockedByCooldown: false, missingAny: [] };
    }
    const okNow = resolved ? evalPersonCohort(policy.instant, cohorts, resolved) : false;
    if (okNow) {
      return { canManage, instant: true, open: false, maxHours: instantMax, blockedByCooldown: false, missingAny: [] };
    }
    let blockedByCooldown = false;
    if (resolved) {
      const pAtoms = cohorts.atomsByPerson.get(resolved);
      if (pAtoms?.has("fact:spaces:cooldown")) {
        const withoutCooldown = new Set(pAtoms);
        withoutCooldown.delete("fact:spaces:cooldown");
        if (evalCohort(policy.instant, cohorts.knownAtoms, withoutCooldown, cohorts.cohorts, 1)) {
          blockedByCooldown = true;
        }
      }
    }
    const spec = inspectSimpleAccessPolicy(policy.instant);
    const missingAny =
      !blockedByCooldown && spec.needAny.length > 0 && resolved
        ? spec.needAny.every((id) => !(cohorts.atomsByPerson.get(resolved)?.has(id) ?? false))
          ? spec.needAny
          : []
        : [];
    return { canManage, instant: false, open: false, maxHours: reviewMax, blockedByCooldown, missingAny };
  }
  const legacyInstant = space.rule === "direct";
  return {
    canManage,
    instant: legacyInstant,
    open: false,
    maxHours: legacyInstant ? instantMax : reviewMax,
    blockedByCooldown: false,
    missingAny: [],
  };
}

function foldPoliciesFor(
  officers: ReadonlySet<string>,
  policies: readonly Item<SpacePolicyBody>[] | undefined,
  cohorts: FoldedCohorts | undefined,
): Map<string, SpacePolicyBody> {
  const out = new Map<string, SpacePolicyBody>();
  if (!policies || policies.length === 0) return out;

  const latestOfficerPolicy = new Map<string, Item<SpacePolicyBody>>();
  for (const p of policies) {
    if (!officers.has(p.by)) continue;
    const spaceId = p.body.space.trim() || p.key;
    if (!spaceId) continue;
    const had = latestOfficerPolicy.get(spaceId);
    if (!had || newer(p, had)) latestOfficerPolicy.set(spaceId, p);
  }

  for (const [spaceId, item] of latestOfficerPolicy) {
    out.set(spaceId, item.body);
  }

  const latestAuthorized = new Map<string, Item<SpacePolicyBody>>();
  for (const p of policies) {
    const spaceId = p.body.space.trim() || p.key;
    if (!spaceId) continue;
    const officerBase = latestOfficerPolicy.get(spaceId)?.body;
    const isSteward =
      officers.has(p.by) || Boolean(officerBase?.stewards && cohorts && evalPersonCohort(officerBase.stewards, cohorts, p.by));
    if (!isSteward) continue;
    const had = latestAuthorized.get(spaceId);
    if (!had || newer(p, had)) latestAuthorized.set(spaceId, p);
  }

  for (const [spaceId, item] of latestAuthorized) {
    const officerStewards = latestOfficerPolicy.get(spaceId)?.body.stewards;
    const merged: SpacePolicyBody = {
      ...item.body,
      space: spaceId,
      ...(officers.has(item.by)
        ? item.body.stewards
          ? { stewards: item.body.stewards }
          : {}
        : officerStewards
          ? { stewards: officerStewards }
          : {}),
    };
    out.set(spaceId, merged);
  }
  return out;
}

/** Inputs accepted by `foldSpaces`. */
export interface FoldSpacesInput {
  readonly items: readonly Item<SpaceItemBody>[];
  readonly holds: readonly Item<SpaceHoldBody>[];
  readonly reviews: readonly Item<SpaceReviewBody>[];
  readonly policies?: readonly Item<SpacePolicyBody>[];
  readonly checkins?: readonly Item<SpaceCheckinBody>[];
  readonly cohorts?: FoldedCohorts;
  readonly cooldownAfterMs?: number;
  readonly events?: readonly Happening[];
  readonly places?: readonly Item<SpacePlacesBody>[];
}

/** Pure order-invariant fold of a city's spaces, policies, holds, reviews, check-ins, usual places, and space-linked events. */
export function foldSpaces(city: CityView, input: FoldSpacesInput): FoldedSpaces {
  const officers = new Set([...city.holders.coordinator, ...city.holders.curator]);
  const policiesMap = foldPoliciesFor(officers, input.policies, input.cohorts);

  const officerCreatedSpaces = new Set<string>();
  const firstAt = new Map<string, number>();
  for (const item of input.items) {
    if (!officers.has(item.by)) continue;
    officerCreatedSpaces.add(item.key);
    const prevFirst = firstAt.get(item.key);
    if (prevFirst === undefined || item.at < prevFirst) firstAt.set(item.key, item.at);
  }

  const latestItem = new Map<string, Item<SpaceItemBody>>();
  for (const item of input.items) {
    const allowed =
      officers.has(item.by) || (officerCreatedSpaces.has(item.key) && canManageSpace(city, item.key, policiesMap, input.cohorts, item.by));
    if (!allowed) continue;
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
    const exhibition = (item.body.exhibition ?? "").trim();
    const highlights = (item.body.highlights ?? []).map((x) => x.trim()).filter((x) => x !== "");
    const photos: SpacePhoto[] = (item.body.photos ?? []).map((p) => ({
      cid: fileCid(p.image),
      mime: p.image.mime,
      size: Number(p.image.size),
      caption: (p.caption ?? "").trim(),
      ref: p.image,
    }));
    const graceMin = item.body.graceMin !== undefined && item.body.graceMin > 0 ? item.body.graceMin : undefined;
    const cooldownDays = item.body.cooldownDays !== undefined && item.body.cooldownDays > 0 ? item.body.cooldownDays : undefined;
    const checkinPub = (item.body.checkinPub ?? "").trim();
    const maxHours = item.body.maxHours !== undefined && item.body.maxHours > 0 ? item.body.maxHours : undefined;
    const reviewMaxHours = item.body.reviewMaxHours !== undefined && item.body.reviewMaxHours > 0 ? item.body.reviewMaxHours : undefined;
    spaces.push({
      id: key,
      name,
      place: (item.body.place ?? "").trim(),
      kind: item.body.kind ?? "room",
      ...(item.body.category ? { category: item.body.category } : {}),
      cap: item.body.cap && item.body.cap > 0 ? item.body.cap : 0,
      hours: (item.body.hours ?? "").trim(),
      rule: item.body.rule,
      about: (item.body.about ?? "").trim(),
      ...(exhibition ? { exhibition } : {}),
      ...(highlights.length > 0 ? { highlights } : {}),
      ...(photos.length > 0 ? { photos } : {}),
      ...(graceMin !== undefined ? { graceMin } : {}),
      ...(cooldownDays !== undefined ? { cooldownDays } : {}),
      ...(checkinPub ? { checkinPub } : {}),
      ...(maxHours !== undefined ? { maxHours } : {}),
      ...(reviewMaxHours !== undefined ? { reviewMaxHours } : {}),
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

  const reviewsByHold = new Map<string, Item<SpaceReviewBody>[]>();
  for (const rev of input.reviews) {
    const list = reviewsByHold.get(rev.key);
    if (list) list.push(rev);
    else reviewsByHold.set(rev.key, [rev]);
  }
  const pickLatestReview = (holdId: string, spaceId: string): Item<SpaceReviewBody> | undefined => {
    const list = reviewsByHold.get(holdId);
    if (!list) return undefined;
    let best: Item<SpaceReviewBody> | undefined;
    for (const rev of list) {
      if (!canManageSpace(city, spaceId, policiesMap, input.cohorts, rev.by)) continue;
      if (!best || newer(rev, best)) best = rev;
    }
    return best;
  };

  interface Candidate {
    readonly id: string;
    readonly key: string;
    readonly cid: string;
    readonly space: string;
    readonly start: number;
    readonly end: number;
    readonly tz: string;
    readonly title: string;
    readonly note: string;
    readonly by: string;
    readonly requesterDid?: string;
    readonly requesterLabel?: string;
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
    slotOf.set(ev.ref, {
      space: sp,
      start,
      end,
      hosts: new Set((ev.hosts ?? [ev.host]).map((d) => resolveCityDid(city, d))),
    });
  }
  const standsFor = (h: Item<SpaceHoldBody>, refId: string): boolean => {
    const slot = slotOf.get(refId);
    if (!slot) return false;
    return slot.hosts.has(h.by) && slot.space.id === h.body.space && slot.start === h.body.start && slot.end === h.body.end;
  };

  const evaluateInstantForHold = (sp: CitySpace, who: string, start: number, end: number): boolean => {
    const resolved = resolveCityDid(city, who);
    const pol = policiesMap.get(sp.id);
    if (!withinInstantHours(sp, input.cohorts ? pol : undefined, start, end)) return false;
    if (pol && input.cohorts) {
      if (!pol.instant) return false;
      if (input.cooldownAfterMs !== undefined && start <= input.cooldownAfterMs) {
        const pAtoms = input.cohorts.atomsByPerson.get(resolved);
        if (pAtoms?.has("fact:spaces:cooldown")) {
          const withoutCooldown = new Set(pAtoms);
          withoutCooldown.delete("fact:spaces:cooldown");
          return evalCohort(pol.instant, input.cohorts.knownAtoms, withoutCooldown, input.cohorts.cohorts, 1);
        }
      }
      return evalPersonCohort(pol.instant, input.cohorts, resolved);
    }
    return sp.rule === "direct";
  };

  for (const h of input.holds) {
    if (h.body.ref && excludedEventRefs.has(h.body.ref)) continue;
    const sp = spaceById.get(h.body.space);
    const title = h.body.title.trim();
    if (!sp || title === "" || !(h.body.end > h.body.start)) continue;
    const id = `${h.by}~${h.key}`;
    const refId = h.body.ref && standsFor(h, h.body.ref) ? h.body.ref : "";
    if (refId !== "") linkedEventRefs.add(refId);
    const rev = judged(pickLatestReview(id, sp.id), sp.id, h.body.start, h.body.end);
    const byManager = canManageSpace(city, sp.id, policiesMap, input.cohorts, h.by);
    const needsReview = h.body.screen === true || Boolean(sp.screenForm);
    let baseStanding: HoldStanding;
    let priority = 2;
    if (rev) {
      baseStanding = rev.body.ok ? "ok" : "no";
      priority = 0;
    } else if (needsReview) {
      baseStanding = "wait";
      priority = 3;
    } else if (byManager) {
      baseStanding = "ok";
      priority = 1;
    } else if (evaluateInstantForHold(sp, h.by, h.body.start, h.body.end)) {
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
      note: (h.body.note ?? "").trim(),
      by: h.by,
      requesterDid: h.by,
      at: h.at,
      baseStanding,
      priority,
      why: rev?.body.why?.trim() ?? "",
      reviewBy: rev?.by ?? "",
      reviewAt: rev?.at ?? 0,
      from: h.body.from ?? "",
      ref: refId,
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
    const rev = judged(pickLatestReview(id, sp.id), sp.id, start, end);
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
    } else if (canManageSpace(city, sp.id, policiesMap, input.cohorts, ev.host)) {
      baseStanding = "ok";
      priority = 1;
    } else if (evaluateInstantForHold(sp, ev.host, start, end)) {
      baseStanding = "ok";
      priority = 2;
    } else {
      baseStanding = "wait";
      priority = 3;
    }
    const initiators = resolveEventInitiators(ev, city);
    const firstAccount = initiators.find((x): x is Extract<typeof x, { readonly kind: "account" }> => x.kind === "account");
    const nonAccountLabels = firstAccount
      ? []
      : initiators
          .filter((x): x is Exclude<typeof x, { readonly kind: "account" }> => x.kind !== "account")
          .map((x) => x.name.trim())
          .filter(Boolean);
    const requesterLabel = nonAccountLabels.length > 0 ? nonAccountLabels.join(", ") : undefined;
    candidates.push({
      id,
      key: ev.key,
      cid: ev.ref,
      space: sp.id,
      start,
      end,
      tz: ev.body.tz ?? "",
      title,
      note: "",
      by: ev.host,
      ...(firstAccount ? { requesterDid: firstAccount.did } : requesterLabel ? { requesterLabel } : {}),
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

  const checkinsByHold = new Map<string, Item<SpaceCheckinBody>[]>();
  for (const ci of input.checkins ?? []) {
    const list = checkinsByHold.get(ci.body.holdId);
    if (list) list.push(ci);
    else checkinsByHold.set(ci.body.holdId, [ci]);
  }

  const holds: CityHold[] = candidates
    .map((c): CityHold => {
      const lost = conflictLost.has(c.id);
      const standing: HoldStanding = lost ? "no" : c.baseStanding;
      const sp = spaceById.get(c.space);
      let checkedIn = false;
      let checkinPending = false;
      if (sp && !c.eventHold) {
        for (const ci of checkinsByHold.get(c.id) ?? []) {
          if (ci.body.space !== sp.id) continue;
          const byHolderWithProof =
            ci.by === c.by &&
            verifySpaceCheckinProof(
              sp.checkinPub,
              { city: city.did, space: sp.id, holdId: c.id, by: ci.by, at: ci.body.at },
              ci.body.proof,
            );
          const bySteward = ci.body.bySteward === true && canManageSpace(city, sp.id, policiesMap, input.cohorts, ci.by);
          if (byHolderWithProof || bySteward) {
            checkedIn = true;
            if (ci.pending) checkinPending = true;
          }
        }
      }
      return {
        id: c.id,
        key: c.key,
        space: c.space,
        start: c.start,
        end: c.end,
        tz: c.tz,
        title: c.title,
        ...(c.note ? { note: c.note } : {}),
        by: c.by,
        ...(c.requesterDid ? { requesterDid: c.requesterDid } : {}),
        ...(c.requesterLabel ? { requesterLabel: c.requesterLabel } : {}),
        at: c.at,
        standing,
        why: lost ? "" : c.why,
        ...(lost ? { lost: true as const } : {}),
        reviewBy: c.reviewBy,
        reviewAt: c.reviewAt,
        from: c.from,
        ref: c.ref,
        ...(c.screen ? { screen: true } : {}),
        ...(checkedIn ? { checkedIn: true } : {}),
        eventHold: c.eventHold,
        pending: c.pending || checkinPending,
      };
    })
    .sort((a, b) => (a.start !== b.start ? a.start - b.start : a.at !== b.at ? a.at - b.at : a.id < b.id ? -1 : 1));

  return {
    spaces,
    holds,
    ...(policiesMap.size > 0 ? { policies: policiesMap } : {}),
    ...(input.cohorts ? { cohorts: input.cohorts } : {}),
  };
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

/** What the person reads for a hold another hold won the time of. */
export const SLOT_TAKEN = "This time slot is already booked.";

/** Where an event's managed space stands: the hold that counts for it and the newest office review of that hold. */
export type EventSpaceStatus = Readonly<{
  spaceId: string;
  spaceName: string;
  rule: SpaceRule;
  holdId: string;
  standing: HoldStanding;
  why?: string;
  /** Another hold won this time: the person reads SLOT_TAKEN. */
  lost?: true;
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
    ...(chosen.lost ? { lost: true as const } : {}),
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

const VENUE_LIMIT = 20;

export const venueOptionsArgs = s.object({
  id: s.optional(s.doc(s.string(200), "Look up one visible space by its ID")),
  limit: s.optional(s.doc(s.int(), "Maximum venues per page, from 1 to 20")),
  cursor: s.optional(s.doc(s.string(200), "Last venue ID from the previous page of this search")),
  start: s.optional(s.doc(s.int(), "Start of the proposed time slot in epoch milliseconds")),
  end: s.optional(s.doc(s.int(), "End of the proposed time slot in epoch milliseconds")),
  count: s.optional(s.doc(s.int(), "Expected number of attendees")),
  query: s.optional(s.doc(s.string(120), "Search by venue name or address")),
});

const venueOption = s.object({
  id: s.text(200),
  name: s.text(120),
  detail: s.optional(s.string(120)),
  capacity: s.optional(s.int()),
  state: s.optional(s.oneOf("available", "busy", "review", "mine", "pending", "small", "closed")),
});

export const venueOptionsResult = s.object({
  items: s.array(venueOption, VENUE_LIMIT),
  nextCursor: s.optional(s.text(200)),
});

export interface VenueBoard {
  readonly policies?: ReadonlyMap<string, SpacePolicyBody> | undefined;
  readonly cohorts?: FoldedCohorts | undefined;
  readonly spaces: readonly CitySpace[];
  readonly holds: readonly CityHold[];
  readonly me: string;
  readonly now: number;
  readonly closed?: boolean;
  readonly accessBySpace?: ReadonlyMap<string, SpacePersonAccess> | undefined;
  readonly screenDefs?: ReadonlyMap<string, ResolvedFormDef> | undefined;
}

function venueState(
  space: CitySpace,
  board: VenueBoard,
  { start, end, count }: Infer<typeof venueOptionsArgs>,
): Infer<typeof venueOption>["state"] {
  if (board.closed || !board.me) return "closed";
  if (start !== undefined && end !== undefined && end > start) {
    const hit = spaceConflict(board.holds, space.id, start, end);
    if (hit) return hit.by === board.me && !hit.eventHold && !hit.ref ? "mine" : "busy";
    if (board.holds.some((h) => h.space === space.id && h.by === board.me && h.standing === "wait" && start < h.end && end > h.start))
      return "pending";
  }
  if (space.cap > 0 && count !== undefined && count > space.cap) return "small";
  if (space.screenForm && !resolveSpaceScreenDef(space, board.screenDefs).open) return "closed";
  if (start === undefined || end === undefined || end <= start || (count !== undefined && count < 1)) return;
  if (start < board.now) return "closed";
  const access = board.accessBySpace?.get(space.id);
  if (!access) return;
  const policy = board.cohorts ? board.policies?.get(space.id) : undefined;
  if (space.screenForm || (!access.canManage && (!access.instant || !withinInstantHours(space, policy, start, end)))) return "review";
  if (!space.hours) return "available";
}

export function venueOptions(board: VenueBoard, args: Infer<typeof venueOptionsArgs>): Infer<typeof venueOptionsResult> {
  const needle = normPlace(args.query ?? "");
  const exact: CitySpace[] = [];
  const matches: CitySpace[] = [];
  for (const space of board.spaces) {
    if (!space.id.trim() || space.id.length > 200 || (args.id !== undefined && args.id !== space.id)) continue;
    if (needle && normPlace(space.name) === needle) exact.push(space);
    else if (!needle || normPlace(`${space.name} ${space.place}`).includes(needle)) matches.push(space);
    if (args.id !== undefined) break;
  }
  const ordered = exact.length ? exact.concat(matches) : matches;
  const after = args.cursor ? ordered.findIndex((sp) => sp.id === args.cursor) : -1;
  if (args.cursor && after < 0) return { items: [] };
  const limit = Math.max(1, Math.min(VENUE_LIMIT, args.limit ?? VENUE_LIMIT));
  const page = ordered.slice(after + 1, after + 1 + limit);
  const items = page.map((space) => {
    const state = venueState(space, board, args);
    const address = normPlace(space.place) === normPlace(space.name) ? "" : space.place;
    const detail = [address, space.hours].filter(Boolean).join(" · ").slice(0, 120);
    return {
      id: space.id,
      name: space.name,
      ...(detail ? { detail } : {}),
      ...(space.cap > 0 ? { capacity: space.cap } : {}),
      ...(state ? { state } : {}),
    };
  });
  const last = items.at(-1);
  return last && after + 1 + items.length < ordered.length ? { items, nextCursor: last.id } : { items };
}

/** Finds the earliest genuinely free 1-hour start slot on `dayYmd` so booking sheets never default onto a busy slot. */
export function firstFreeSlotStart(
  holds: readonly CityHold[],
  spaceId: string,
  dayYmd: string,
  zone: number,
  minStartMs = 0,
  preferredHour?: number,
  openHour = 8,
  closeHour = 22,
): { readonly hour: number; readonly hm: string; readonly startMs: number } | null {
  const hourToSlot = (h: number): { readonly hour: number; readonly hm: string; readonly startMs: number } | null => {
    if (h < openHour || h >= closeHour) return null;
    const hm = `${String(h).padStart(2, "0")}:00`;
    const startMs = epochOf(dayYmd, hm, zone);
    if (!Number.isFinite(startMs) || startMs + HOUR_MS <= minStartMs) return null;
    if (minStartMs > 0 && startMs < minStartMs) return null;
    if (spaceConflict(holds, spaceId, startMs, startMs + HOUR_MS)) return null;
    return { hour: h, hm, startMs };
  };
  if (preferredHour !== undefined) {
    const preferred = hourToSlot(preferredHour);
    if (preferred) return preferred;
  }
  for (let h = openHour; h < closeHour; h++) {
    const cand = hourToSlot(h);
    if (cand) return cand;
  }
  return null;
}

/** Computes the maximum consecutive free integer hours starting at `startMs` before either `closeHour` or the next booking. */
export function maxFreeHoursFrom(
  holds: readonly CityHold[],
  spaceId: string,
  dayYmd: string,
  startMs: number,
  zone: number,
  capHours = 4,
  closeHour = 22,
): number {
  if (!Number.isFinite(startMs) || capHours <= 0) return 0;
  const closeHm = `${String(closeHour).padStart(2, "0")}:00`;
  const closeMs = epochOf(dayYmd, closeHm, zone);
  const hardEnd = Number.isFinite(closeMs) ? closeMs : boundsOfYmd(ymdOf(startMs, zone), zone)[1];
  let best = 0;
  const limit = Math.min(8, Math.max(1, Math.floor(capHours)));
  for (let dur = 1; dur <= limit; dur++) {
    const candEnd = startMs + dur * HOUR_MS;
    if (candEnd > hardEnd) break;
    if (spaceConflict(holds, spaceId, startMs, candEnd)) break;
    best = dur;
  }
  return best;
}

/** Whether a city space is marked as a podcast/recording studio or configured with a screening form. */
export function isPodcastSpace(
  space: Pick<CitySpace, "id" | "name" | "about" | "screenForm"> & { readonly category?: SpaceCategory },
): boolean {
  return (
    space.category === "studio" ||
    Boolean(space.screenForm?.trim()) ||
    /播客|录音|podcast|studio/i.test(`${space.id} ${space.name} ${space.about}`)
  );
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
        ? t("{date}: this time is already taken ({time}).", { date: slot.day ?? "", time: timeText })
        : t("This time is already taken ({time}).", { time: timeText })
      : dated
        ? t("{date}: conflicts with “{title}” ({time}).", { date: slot.day ?? "", title: hit.title, time: timeText })
        : t("Conflicts with “{title}” ({time}).", { title: hit.title, time: timeText });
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
    const st = Math.max(hold.start, dayStartMs);
    const en = Math.min(hold.end, dayEndMs);
    const leftPct = ((st - dayStartMs) / span) * 100;
    const widthPct = Math.max(1.5, ((en - st) / span) * 100);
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

/** View object returned by `citySpacesUnit` once resolved against a `CityView` and optional clock `evalNow`. */
export interface SpaceSlice {
  readonly fold: (city: CityView, evalNow?: number, sharedCalendar?: DomainCalendarSnap) => FoldedSpaces;
}

function isSpaceRelevant(type: string, includeEvents: boolean): boolean {
  if (type.startsWith("space/") || type.startsWith("id/") || type.startsWith("poap/") || type === "v02/link") {
    return true;
  }
  if (!includeEvents) return false;
  return type.startsWith("ev/") || type === "sola/auto";
}

/** Pure order-invariant fold unit for a city's spaces, policies, holds, reviews, check-ins, cohorts, POAP facts, and events. */
export function citySpacesUnit(city: string, key = "spaces.records", includeEvents = true): Unit<Paths<HeldRecord>, SpaceSlice> {
  return {
    key,
    reads: [
      { to: city, type: "space/*" },
      { to: city, type: "id/*" },
      { to: city, type: "poap/*" },
      ...(includeEvents
        ? [
            { to: city, type: "ev/*" },
            { to: city, type: "sola/auto" },
            { to: city, by: city, type: "ev/*" },
          ]
        : []),
      { to: city, by: city, type: "v02/link" },
    ],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isSpaceRelevant(rec.header.type, includeEvents)) return state;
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
      const policies = of(SpacePolicies);
      const checkins = of(SpaceCheckins);
      const badges = of(BadgeDefs);
      const grants = of(BadgeGrants);
      const cohortDefs = of(CohortDefs);
      const poapDrops = of(PoapDropFacts);
      const poapClaims = of(PoapClaimFacts);
      const poapGrants = of(PoapGrantFacts);
      const v02 = v02FromHeld(all, city);
      const placesList = v02.with(SpacePlaces, of(SpacePlaces)).filter((p) => p.key === "list");
      const eventRecs = eventRecordsOf(all, city, v02, byType);

      return {
        fold: (view: CityView, evalNow?: number, sharedCalendar?: DomainCalendarSnap) => {
          const happenings = sharedCalendar ? sharedCalendar.happenings : calendarOf(view, eventRecs);
          const resolvedPlaces = sharedCalendar ? (sharedCalendar.places ?? placesList) : placesList;
          const cohorts0 = foldCohorts(view, {
            badges,
            grants,
            cohorts: cohortDefs,
            poapDrops,
            poapClaims,
            poapGrants,
            events: happenings,
            ...(evalNow !== undefined ? { now: evalNow } : {}),
          });
          const pass1 = foldSpaces(view, {
            items,
            holds,
            reviews: spaceReviews,
            policies,
            checkins,
            cohorts: cohorts0,
            events: happenings,
            places: resolvedPlaces,
          });
          if (evalNow === undefined) return pass1;

          const spaceById = new Map(pass1.spaces.map((sp) => [sp.id, sp]));
          const cooldownUsers = new Set<string>();
          for (const h of pass1.holds) {
            if (h.eventHold || h.standing !== "ok" || h.checkedIn) continue;
            const sp = spaceById.get(h.space);
            if (!sp?.graceMin || sp.graceMin <= 0) continue;
            const deadline = h.start + sp.graceMin * 60_000;
            const until = deadline + (sp.cooldownDays ?? 7) * DAY_MS;
            if (evalNow >= deadline && evalNow < until) {
              cooldownUsers.add(h.by);
            }
          }
          if (cooldownUsers.size === 0) return pass1;

          const cohortsFinal = withCooldownUsers(cohorts0, cooldownUsers);
          return foldSpaces(view, {
            items,
            holds,
            reviews: spaceReviews,
            policies,
            checkins,
            cohorts: cohortsFinal,
            cooldownAfterMs: evalNow,
            events: happenings,
            places: resolvedPlaces,
          });
        },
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
  readonly note?: string;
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
  if (cleanTitle === "") throw refusal("Enter a purpose.");
  if (!Number.isFinite(input.start) || !Number.isFinite(input.end) || !(input.end > input.start)) {
    throw refusal("Choose an end time after the start time.");
  }
  const hit = spaceConflict(input.holds, input.space.id, input.start, input.end);
  if (hit) {
    const tzArg = input.tz?.trim() || input.zoneOffset || hit.tz || 0;
    throw refusal("Conflicts with “{title}” ({time}).", {
      title: hit.title,
      time: formatHoldSpan(hit.start, hit.end, tzArg),
    });
  }
  if (!input.def.open) throw refusal("This form is closed.");
  const errors = validateFormAnswers(input.def.fields, input.answers);
  const firstError = Object.values(errors)[0];
  if (firstError !== undefined) throw new Error(firstError);

  const cleanNote = input.note?.trim().slice(0, 400);
  const holdBody: SpaceHoldBody = {
    space: input.space.id,
    start: Math.floor(input.start),
    end: Math.floor(input.end),
    title: cleanTitle,
    screen: true,
    ...(cleanNote ? { note: cleanNote } : {}),
    ...(input.tz?.trim() ? { tz: input.tz.trim().slice(0, 64) } : {}),
    ...(input.from?.trim() ? { from: input.from.trim().slice(0, 40) } : {}),
  };
  if (!SpaceHolds.fits(holdBody)) throw refusal("The reservation details aren’t in the expected format.");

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
