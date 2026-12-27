import {
  type AppContext,
  Marks as ArchiveMarks,
  articleWorkGroupKey,
  type CityHold,
  type CitySpace,
  type CityView,
  capabilityKey,
  cell,
  cleanLine,
  clock,
  createServiceClient,
  DEFAULT_SPACE_HOLD_MS,
  Decisions,
  DeckArticles,
  DeckMaterials,
  type DomainCalendarSnap,
  defaultEventFeedbackDef,
  defaultHostApplyDef,
  defineTable,
  derive,
  deriveKept,
  Edits,
  EVENT_SPAN_MS,
  type EventBody,
  EventCapabilities,
  type EventSource,
  EventsTable,
  evaluateSpaceForPerson,
  eventCredits,
  FileMaterials,
  type FileRef,
  type FoldedForms,
  fileCid,
  type Guest,
  Hidden,
  HostLists,
  hostAt,
  isAccountHost,
  isCapabilityId,
  isStandIn,
  Joins,
  LIVE_GRACE_MS,
  LiveReports,
  liveReportArchiveKey,
  Materials,
  matchCitySpace,
  newKey,
  type PAGE_SERVICES,
  pruneAgentCollaborators,
  record,
  recordCodeMap,
  ref,
  refusal,
  refused,
  reservedNameOf,
  resolveCityDid,
  reviewersOf,
  runsAt,
  SEAT_RELEASE_TYPE,
  SeasonPicks,
  Seen,
  SelfCheckins,
  type Source,
  s,
  seatDid,
  spaceConflict,
  submitFormEntry,
  Takes,
  type Tile,
  localReady as unitReady,
  validAgentCollaborators,
  verifiedEventSignalsOf,
  verifiedHostSinceOf,
  verifiedHostsOf,
} from "@pol/app-kit";
import { checkTicket, mintTicket, readTicketCode, type TicketWhy, verifyTicket } from "@pol/app-kit/ticket";
import { actionErrorOf } from "@pol/contract/outcome";
import { INVITE_TYPE } from "@pol/zu";
import { eventsCommands } from "./commands.ts";
import { endOf, type Folded } from "./fold.ts";
import { notYet } from "./later.ts";
import {
  type ActionError,
  type ActionOutcome,
  type BatchGuestsOutcome,
  type BatchPersonResult,
  type CapabilityId,
  type CheckinMode,
  CREW_MAX,
  type Created,
  DRAFT_MAX,
  type Ev,
  type EvCity,
  type EventsFormsSnap,
  type EventsModel,
  type EventsSnap,
  type EvFields,
  GUESTS_MAX,
  MODS_MAX,
  type Person,
  PLAN_MAX,
  type SaveRulesInput,
  type Seen as SeenMarks,
  type SpaceSlotConflict,
  TITLE_MAX,
  WHY_MAX,
} from "./model.ts";
import { eventKeyOf, eventPhase, hasControls, publicEventOf, signupFor } from "./select.ts";
import { eventFormsUnit, eventsProofUnit, eventsUnit, eventVenuesUnit } from "./units.ts";

export const OPTIONAL = ["svc.link", "svc.geo", "svc.sola", "svc.eventinbox", "domain.services"] as const;
type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "pod" | "data" | "files" | "keys", (typeof OPTIONAL)[number]>;

export const PREF = "events/pref";
export const MARKS = "events/marks";
export const DRAFT = "events/draft";

const PrefTable = defineTable({
  type: PREF,
  reach: "device",
  schema: s.record(s.string()),
});

const MarksTable = defineTable({
  type: MARKS,
  reach: "device",
  schema: s.object({
    since: s.int(),
    ids: s.record(s.string()),
  }),
});

const withLive = (on: readonly CapabilityId[], live: boolean | undefined): readonly CapabilityId[] =>
  live === undefined ? on : live ? (on.includes("live") ? on : [...on, "live"]) : on.filter((id) => id !== "live");

function capabilityIds(given: unknown): readonly CapabilityId[] {
  if (!Array.isArray(given)) throw new Error("This feature isn’t available for this event.");
  const on: CapabilityId[] = [];
  for (const id of given) {
    if (typeof id !== "string" || !isCapabilityId(id)) throw new Error("This feature isn’t available for this event.");
    if (!on.includes(id)) on.push(id);
  }
  return on;
}

const DraftTable = defineTable({
  type: DRAFT,
  reach: "device",
  schema: s.object({ text: s.string(DRAFT_MAX) }),
});
const ArchiveConnects = record(
  "arc/connect",
  s.object({
    chan: s.string(600),
    to: s.string(600),
    off: s.optional(s.boolean()),
  }),
);
const DRAFT_KEY = /^[\w:~.-]{1,200}$/;

const DEFAULT_PREF: Readonly<Record<string, string>> = { when: "up", view: "list", f: "all" };
const SOLA = "Social Layer";
const GEO_LANGS = new Set(["en", "de", "fr"]);
const ARCHIVED = "This event is from the old version and its host hasn’t upgraded it yet, so you can’t sign up or manage it here for now.";
const NOT_RUN = {
  link: "Link cards aren’t turned on in this city.",
  geo: "Place suggestions aren’t turned on in this city.",
  sola: "Social Layer isn’t turned on in this city.",
} as const;

function phase(e: Ev, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (e.state === "live") return now > Math.max(endOf(e), e.stateAt) + LIVE_GRACE_MS ? "past" : "live";
  if (now > endOf(e)) return "past";
  return now >= e.start ? "due" : "upcoming";
}
const over = (e: Ev, now: number): boolean => {
  const p = phase(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > endOf(e));
};

const clip = (text: string, max: number): string => [...text].slice(0, max).join("");

const cleanTags = (list: readonly string[]): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const tag = clip(x.trim(), 20).trim();
    if (tag === "" || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length === 3) break;
  }
  return out;
};

const people = (list: readonly string[], max: number): string[] => [...new Set(list.filter((x) => x !== ""))].slice(0, max);

const cleanHostEntries = (list: readonly string[], seatCity?: Pick<CityView, "seatDids">): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const trimmed = raw.trim();
    if (trimmed === "" || isStandIn(trimmed)) continue;
    const resolved = isAccountHost(trimmed) ? resolveCityDid(seatCity, trimmed) : trimmed;
    const entry = isAccountHost(resolved) ? clip(resolved, 512) : clip(resolved, 80);
    const key = isAccountHost(entry) ? entry : entry.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length === 100) break;
  }
  return out;
};

function clockInZone(at: number, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
  }
}

function formatConflictSpan(start: number, end: number, zone: string): string {
  return `${clockInZone(start, zone)}–${clockInZone(end, zone)}`;
}

function resolveSpace(body: EventBody, fields: EvFields, base: EventBody | undefined, spaces: readonly CitySpace[] | undefined): EventBody {
  if (!spaces || spaces.length === 0 || body.kind === "season") return body;
  const placeChanged = fields.space === undefined && fields.place !== undefined && base !== undefined && body.place !== base.place;
  const requestedSpace = placeChanged ? undefined : body.space;
  const matched = matchCitySpace(spaces, body.place, requestedSpace);
  if (matched) {
    if (body.space === matched.id) return body;
    return { ...body, space: matched.id };
  }
  if (body.space === undefined) return body;
  const next: { -readonly [K in keyof EventBody]: EventBody[K] } = { ...body };
  delete next.space;
  return next;
}

export function bodyFor(
  fields: EvFields,
  base: EventBody | undefined,
  now: number,
  file?: FileRef,
  seatCity?: Pick<CityView, "seatDids">,
  hosts?: readonly string[],
): EventBody {
  const start = fields.start ?? base?.start ?? now;
  const title = clip((fields.title ?? base?.title ?? "").trim(), TITLE_MAX);
  if (title === "") throw new Error("Enter an event name first.");
  const end =
    fields.end === undefined
      ? base?.end !== undefined && base.end > start
        ? base.end
        : start + DEFAULT_SPACE_HOLD_MS
      : (fields.end ?? start + DEFAULT_SPACE_HOLD_MS);
  if (!(end > start)) throw new Error("Choose an end time after the start time.");
  const out: { -readonly [K in keyof EventBody]: EventBody[K] } = {
    ...(base ?? {}),
    title,
    start,
    end,
    place: clip((fields.place ?? base?.place ?? "").trim(), 120),
    about: clip(fields.about ?? base?.about ?? "", 4000),
  };
  if (fields.tz !== undefined) out.tz = clip(fields.tz, 64);
  if (fields.link !== undefined) {
    const v = clip(fields.link.trim(), 500);
    if (v === "") delete out.link;
    else out.link = v;
  }
  if (fields.allDay !== undefined) {
    if (fields.allDay) out.allDay = true;
    else delete out.allDay;
  }
  if (fields.series !== undefined) {
    const v = clip(fields.series.trim(), 120);
    if (v === "") delete out.series;
    else out.series = v;
  }
  if (fields.space !== undefined) {
    if (fields.space === "") delete out.space;
    else out.space = clip(fields.space, 200);
  }
  if (fields.scope !== undefined) out.scope = fields.scope;
  if (fields.agenda !== undefined) {
    out.agenda = fields.agenda.slice(0, 50).map((a) => ({
      at: a.at,
      title: clip(a.title, 120),
      who: clip(a.who, 80),
      ...(a.by === undefined ? {} : { by: isAccountHost(a.by) ? resolveCityDid(seatCity, a.by) : a.by }),
      ...(a.use === undefined ? {} : { use: a.use }),
    }));
  }
  if (fields.clearContributions) {
    delete out.agent;
    delete out.contributor;
  }
  if (fields.contributor) out.contributor = fields.contributor;
  if (fields.agent) out.agent = fields.agent;
  if (out.agent && hosts) {
    const roles = eventCredits(out.agenda ?? [], hosts);
    const extra = [...(roles.performer ?? []), ...(roles.organizer ?? [])];
    if (fields.agent && !validAgentCollaborators(out, extra)) {
      throw new Error("Choose collaborators credited on this event.");
    }
    const kept = pruneAgentCollaborators(out, extra).agent;
    if (kept) out.agent = kept;
  }
  if (fields.cover !== undefined) {
    delete out.cover;
    delete out.coverFile;
    if (file) out.coverFile = file;
    else if (fields.cover !== "") out.cover = fields.cover;
  }
  for (const key of ["tint", "motif"] as const) {
    const value = fields[key];
    if (value !== undefined) {
      if (value === "") delete out[key];
      else out[key] = value;
    }
  }
  if (fields.crew !== undefined)
    out.crew = people(
      fields.crew.map((x) => (isAccountHost(x) ? resolveCityDid(seatCity, x) : x)),
      CREW_MAX,
    );
  if (fields.mods !== undefined)
    out.mods = people(
      fields.mods.map((x) => (isAccountHost(x) ? resolveCityDid(seatCity, x) : x)),
      MODS_MAX,
    );
  if (fields.guests !== undefined) {
    const had = new Map((base?.guests ?? []).map((g) => [g.who, g.at]));
    out.guests = people(
      fields.guests.map((who) => resolveCityDid(seatCity, who)),
      GUESTS_MAX,
    ).map((who): Guest => ({ who, at: had.get(who) ?? now }));
  }
  if (fields.cap !== undefined) {
    if (!Number.isInteger(fields.cap) || fields.cap < 1 || fields.cap > PLAN_MAX)
      throw new Error("Choose a capacity between 1 and 999999.");
    out.cap = fields.cap;
  }
  if (!base && out.cap !== undefined && (out.guests?.length ?? 0) > out.cap) throw new Error("List full");
  if (fields.plan !== undefined) {
    if (fields.plan === null) delete out.plan;
    else if (Number.isInteger(fields.plan) && fields.plan >= 1 && fields.plan <= PLAN_MAX) out.plan = fields.plan;
    else throw new Error("The planned number must be a whole number from 1 to 999999.");
  }
  if (fields.approve !== undefined) {
    if (fields.approve && base?.approve !== true) out.approveSince = now;
    out.approve = fields.approve;
  }
  if (fields.checkin !== undefined) {
    if (fields.checkin === "off") {
      delete out.checkin;
    } else {
      out.checkin = fields.checkin;
      if (fields.checkin === "self" && !out.checkinCode && !fields.checkinCode) {
        out.checkinCode = newKey(now, title).slice(0, 12);
      }
    }
  }
  if (fields.checkinCode !== undefined) {
    const v = clip(fields.checkinCode.trim(), 64);
    if (v === "") delete out.checkinCode;
    else out.checkinCode = v;
  }
  if (fields.tags !== undefined) out.tags = cleanTags(fields.tags);
  if (fields.kind !== undefined) {
    if (fields.kind === "season") out.kind = "season";
    else delete out.kind;
  }
  if (fields.season !== undefined) {
    if (fields.season === "") delete out.season;
    else out.season = clip(fields.season, 600);
  }
  if (out.kind === "season") {
    delete out.space;
    delete out.season;
  }
  return out;
}

function groupOfUrl(text: string): string | undefined {
  const s = text.trim();
  if (/^[\w.:-]{1,80}$/.test(s)) return s;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return undefined;
  }
  const parts = url.pathname.split("/").filter((x) => x !== "");
  if (parts[0] === "event") return undefined;
  const id = parts[0] === "group" ? parts[1] : parts.length === 1 ? parts[0] : undefined;
  return id !== undefined && /^[\w.:-]{1,80}$/.test(id) ? id : undefined;
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? clip(v, max) : "");
const https = (v: unknown): string => (typeof v === "string" && /^https:\/\/\S{1,1990}$/.test(v) ? v : "");

function takenBody(x: Record<string, unknown>, group: string, now: number): EventBody | undefined {
  const id = text(x.id, 80);
  const start = Number(x.start);
  if (id === "" || !Number.isSafeInteger(start)) return undefined;
  const end = Number.isSafeInteger(Number(x.end)) && Number(x.end) > start ? Number(x.end) : start + EVENT_SPAN_MS;
  const src: EventSource = { from: SOLA, id, url: https(x.url), group, seen: now };
  const image = https(x.image);
  const tz = text(x.tz, 64);
  return {
    title: text(x.title, TITLE_MAX).trim() || SOLA,
    start,
    end,
    place: text(x.place, 120),
    about: text(x.about, 4000),
    ...(tz === "" ? {} : { tz }),
    ...(image === "" ? {} : { image }),
    src,
  };
}

const TICKET_WHY: Readonly<Record<Exclude<TicketWhy, "">, string>> = {
  bad: "This isn’t a ticket, or the ticket has been altered.",
  city: "This ticket is for a different event.",
  event: "This ticket is for a different event.",
  who: "The ticket doesn’t match the person showing it.",
  old: "The ticket has expired. It may be a screenshot. Ask them to open their ticket and show it live. If it still doesn’t work, ask them to set the correct time on their phone.",
  early: "Their phone’s clock is ahead of this device. Ask them to set the correct time, then show the ticket again.",
};

const ticketRefused = (why: Exclude<TicketWhy, "">): Error =>
  Object.assign(new Error(TICKET_WHY[why]), why === "old" ? { stale: true } : {});

interface Marks {
  review: SeenMarks;
  join: SeenMarks;
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const [k, v] of a) {
      const [k2, v2] = there[i++] ?? [];
      if (!Object.is(k, k2) || !same(v, v2)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const v of a) if (!same(v, there[i++])) return false;
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!(Array.isArray(a) && Array.isArray(b)) || a.length !== b.length) return false;
    return a.every((x, i) => same(x, b[i]));
  }
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function withKeptPeople(was: Ev, next: Ev): Ev {
  const people = new Map<string, Person>();
  let reused = false;
  for (const [who, p] of next.people) {
    const old = was.people.get(who);
    const kept = old !== undefined && same(old, p) ? old : p;
    if (kept !== p) reused = true;
    people.set(who, kept);
  }
  return reused ? { ...next, people } : next;
}

function keptWorld(was: ReadonlyMap<string, Ev>, next: ReadonlyMap<string, Ev>): ReadonlyMap<string, Ev> {
  const out = new Map<string, Ev>();
  const order = [...was.keys()];
  let changed = was.size !== next.size;
  let i = 0;
  for (const [id, e] of next) {
    const old = was.get(id);
    const kept = old === undefined ? e : same(old, e) ? old : withKeptPeople(old, e);
    if (kept !== old || order[i] !== id) changed = true;
    out.set(id, kept);
    i += 1;
  }
  return changed ? out : was;
}

const NOTHING_SEEN: SeenMarks = { since: 0, ids: {} };

const FORBIDDEN = refused("forbidden", "Only hosts can do this.");
const NOT_FOUND = refused("not_found", "Event not found");

const WHO_MAX = 512;
const whoOk = (who: unknown): who is string =>
  typeof who === "string" && who !== "" && who.length <= WHO_MAX && who.trim() === who && !hasControls(who);
const failed = (who: string, error: ActionError): BatchPersonResult => ({ who, status: "failed", error });
const done = (who: string): BatchPersonResult => ({ who, status: "ok" });
const notOnList = (who: string): BatchPersonResult =>
  failed(who, { code: "not_found", retryable: false, messageKey: "This person isn’t on the list." });
const conflict = (who: string, messageKey: string): BatchPersonResult => failed(who, { code: "conflict", retryable: false, messageKey });
const distinct = (whos: readonly unknown[]): unknown[] => [...new Set(whos)];
const named = (who: unknown): string => (typeof who === "string" ? who : typeof who);

const eventKeyOk = (key: unknown): key is { readonly city: string; readonly event: string } =>
  typeof key === "object" &&
  key !== null &&
  typeof (key as { city?: unknown }).city === "string" &&
  typeof (key as { event?: unknown }).event === "string";

type Rules = { -readonly [K in keyof SaveRulesInput["patch"]]: SaveRulesInput["patch"][K] };

const isCheckinMode = (v: unknown): v is CheckinMode => v === "off" || v === "self" || v === "host";
const badRule = (field: string, messageKey: string): ActionError<"invalid"> => ({ code: "invalid", field, retryable: false, messageKey });

function readRules(patch: unknown): Rules | ActionError<"invalid"> {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return badRule("patch", "This can’t be changed in the rules.");
  const out: Rules = {};
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (field === "approve" || field === "live") {
      if (typeof value !== "boolean") return badRule(field, "Choose on or off.");
      out[field] = value;
    } else if (field === "plan") {
      if (value !== null && !(typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= PLAN_MAX))
        return badRule(field, "The planned number must be a whole number from 1 to 999999.");
      out.plan = value;
    } else if (field === "checkin") {
      if (!isCheckinMode(value)) return badRule(field, "Choose a check-in method.");
      out.checkin = value;
    } else return badRule(field, "This can’t be changed in the rules.");
  }
  return out;
}

function changedRules(e: Ev, rules: Rules): EvFields {
  return {
    ...(rules.approve !== undefined && rules.approve !== e.approve ? { approve: rules.approve } : {}),
    ...(rules.plan !== undefined && rules.plan !== e.plan ? { plan: rules.plan } : {}),
    ...(rules.checkin !== undefined && rules.checkin !== e.checkin ? { checkin: rules.checkin } : {}),
  };
}

const liveRecordFor = (e: Ev, on: boolean): boolean =>
  e.capabilities.live.enabled !== on || (on && e.capabilities.live.source !== "record");

export function eventsBundleOf(ctx: Ctx): {
  readonly model: EventsModel;
  readonly calendar: Source<DomainCalendarSnap>;
} {
  const initialCity = ctx.city.now();
  const cityDid = initialCity.did;
  const linkClient = createServiceClient(ctx, "svc.link", { requiresAuth: false });
  const geoClient = createServiceClient(ctx, "svc.geo", { requiresAuth: false });
  const solaClient = createServiceClient(ctx, "svc.sola");
  const slice = ctx.projections.register(eventsUnit(cityDid));
  const proofSlice = ctx.projections.register(eventsProofUnit(cityDid));
  const formSlice = ctx.projections.register(eventFormsUnit(cityDid));
  if (!initialCity.loaded) void ctx.city.refresh().catch(() => undefined);

  let read: Folded | undefined;
  let world: ReadonlyMap<string, Ev> = new Map();
  let keptFrom: Folded | undefined;
  let cachedCodesWorld: ReadonlyMap<string, Ev> | undefined;
  let cachedCodes: ReadonlyMap<string, string> = new Map();
  let cachedExtraWorld: ReadonlyMap<string, Ev> | undefined;
  let cachedExtras: readonly Ev[] = [];
  let pref: Readonly<Record<string, string>> = DEFAULT_PREF;
  let marks: Marks | undefined;
  const localTick = cell(0);
  const publish = (): void => localTick.set(localTick.getSnapshot() + 1);
  const files = new Map<string, FileRef>();
  const offered = new Map<string, string>();

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  const to = (): string => ctx.city.source.getSnapshot().did;
  const now = (): number => ctx.clock.now();
  const reviewer = (who = me()): boolean => who !== "" && reviewersOf(ctx.city.source.getSnapshot()).has(who);
  const isHost = (e: Ev, who = me()): boolean => who !== "" && hostAt(read?.turns.get(e.id) ?? [], who);
  const namedHost = (e: Ev, who: string): boolean => who !== "" && (e.src ? e.hosts.includes(who) : isHost(e, who));
  const runs = (e: Ev, who = me()): boolean => who !== "" && runsAt(read?.turns.get(e.id) ?? [], ctx.city.source.getSnapshot(), who);

  const decisionMark = (e: Ev, who: string): { at: number; mark: string } | null => {
    if (namedHost(e, who)) return null;
    const p = e.people.get(who);
    if (p?.status === "going" && p.okAt !== null && p.okBy !== who) return { at: p.okAt, mark: `ok:${p.okAt}` };
    if (p?.status === "rejected" && p.noAt !== null && p.noBy !== who) return { at: p.noAt, mark: `no:${p.noAt}` };
    return null;
  };

  const tileOf = (s: EventsSnap): Tile => {
    const who = s.me;
    if (who === "" || !read) return {};
    const at = now();
    let waiting = 0;
    let unread = false;
    for (const e of read.world.values()) {
      if (isHost(e, who) && !over(e, at) && e.state !== "cancelled")
        for (const p of e.people.values()) if (p.status === "pending") waiting += 1;
      if (!e.src && e.reviewRec !== "" && isHost(e, who) && e.reviewAt >= s.reviewSeen.since && s.reviewSeen.ids[e.id] !== e.reviewRec)
        unread = true;
      const d = decisionMark(e, who);
      if (d && d.at >= s.joinSeen.since && s.joinSeen.ids[e.id] !== d.mark) unread = true;
    }
    return { waiting, ...(waiting > 0 ? { label: "{n, plural, one {# sign-up pending} other {# sign-ups pending}}" } : {}), unread };
  };

  const localReady = Promise.resolve()
    .then(() => Promise.all([PrefTable.get(ctx.pod, "pref"), MarksTable.query(ctx.pod)]))
    .then(([mine, kept]) => {
      if (mine) pref = { ...DEFAULT_PREF, ...mine.body };
      const at = now();
      const of = (key: string): SeenMarks => kept.find((x) => x.key === key)?.body ?? { since: at, ids: {} };
      marks = { review: of("review"), join: of("join") };
      publish();
    })
    .catch(() => undefined);

  let lastSnap: EventsSnap = {
    loaded: false,
    me: "",
    world,
    gone: new Set(),
    city: null,
    pref,
    reviewSeen: NOTHING_SEEN,
    joinSeen: NOTHING_SEEN,
  };
  let lastTile: Tile = {};

  const snap = derive(
    [slice, slice.status, proofSlice, formSlice, formSlice.status, ctx.city.source, localTick],
    (data, status, proofs, formData, formStatus, view): EventsSnap => {
      const formVerifiedSince =
        status.ready && formStatus.ready
          ? verifiedHostSinceOf(formData.fold(view).entries, verifiedEventSignalsOf(data.reviews, reviewersOf(view)))
          : undefined;
      const foldedSpaces = status.ready ? data.spaces(view, formVerifiedSince) : undefined;
      if (status.ready) {
        read = data.fold(view, proofs, formVerifiedSince);
        for (const body of read.bodies.values()) if (body.coverFile) files.set(fileCid(body.coverFile), body.coverFile);
        if (keptFrom !== read) {
          world = keptWorld(world, read.world);
          keptFrom = read;
        }
      }
      const was = lastSnap;
      const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
      const who = view.me ?? "";
      const city: EvCity | null =
        view.did === ""
          ? null
          : {
              id: view.did,
              name: view.label,
              loaded: view.loaded,
              members: new Set(view.residents),
              member: view.resident,
              reviewer: who !== "" && reviewersOf(view).has(who),
              curators: new Set(view.holders.curator),
              coordinators: new Set(view.holders.coordinator),
              ...(view.seatDids ? { seatDids: view.seatDids } : {}),
              allowVisitors: status.ready ? data.allowVisitors(view) : true,
              ...(foldedSpaces && foldedSpaces.spaces.length > 0 ? { spaces: foldedSpaces.spaces, spaceHolds: foldedSpaces.holds } : {}),
            };
      const next: EventsSnap = {
        loaded: read !== undefined,
        ...(status.syncing ? { syncing: true } : {}),
        me: who,
        world,
        gone: read ? keep(was.gone, read.gone) : was.gone,
        city: keep(was.city, city),
        pref,
        reviewSeen: marks?.review ?? NOTHING_SEEN,
        joinSeen: marks?.join ?? NOTHING_SEEN,
      };
      const changed =
        Boolean(next.syncing) !== Boolean(was.syncing) || (Object.keys(next) as (keyof EventsSnap)[]).some((k) => next[k] !== was[k]);
      if (changed) lastSnap = next;
      return lastSnap;
    },
  );

  const tile = derive([snap], (shown): Tile => {
    const said = tileOf(shown);
    if (!same(said, lastTile)) lastTile = said;
    return lastTile;
  });

  let lastFormsSnap: EventsFormsSnap = {
    loaded: false,
    defs: new Map(),
    entries: [],
    verifiedHosts: new Set(),
  };
  let foldedForms: FoldedForms | undefined;

  const formsSnap = derive(
    [formSlice, formSlice.status, slice, slice.status, ctx.city.source],
    (formData, formStatus, evData, evStatus, view): EventsFormsSnap => {
      if (!formStatus.ready) return lastFormsSnap;
      const evFold = evStatus.ready ? evData.fold(view) : read;
      const nextFold = formData.fold(view, {
        allowDef: (def) => def.body.scope === "event-feedback" && hostAt(evFold?.turns.get(def.body.target) ?? [], def.by),
      });
      foldedForms = nextFold;
      const signals = evStatus.ready ? verifiedEventSignalsOf(evData.reviews, reviewersOf(view)) : [];
      const prevVerified = lastFormsSnap.verifiedHosts ?? new Set<string>();
      const nextVerified = verifiedHostsOf(nextFold.entries, signals);
      const next: EventsFormsSnap = {
        loaded: true,
        defs: same(lastFormsSnap.defs, nextFold.defs) ? lastFormsSnap.defs : nextFold.defs,
        entries: same(lastFormsSnap.entries, nextFold.entries) ? lastFormsSnap.entries : nextFold.entries,
        verifiedHosts: same(prevVerified, nextVerified) ? prevVerified : nextVerified,
      };
      if (
        !lastFormsSnap.loaded ||
        next.defs !== lastFormsSnap.defs ||
        next.entries !== lastFormsSnap.entries ||
        next.verifiedHosts !== lastFormsSnap.verifiedHosts
      ) {
        lastFormsSnap = next;
      }
      return lastFormsSnap;
    },
  );

  const calendar = deriveKept<
    readonly [typeof slice, typeof slice.status, typeof formSlice, typeof formSlice.status, typeof ctx.city.source],
    DomainCalendarSnap
  >(
    { ready: false, happenings: [] },
    [slice, slice.status, formSlice, formSlice.status, ctx.city.source],
    (prev, data, status, formData, formStatus, view) => {
      if (!status.ready) return prev;
      const verifiedHostSince = formStatus.ready
        ? verifiedHostSinceOf(formData.fold(view).entries, verifiedEventSignalsOf(data.reviews, reviewersOf(view)))
        : undefined;
      return {
        ready: true,
        happenings: data.calendar(view, verifiedHostSince),
        seasonRefs: data.seasonRefs(view),
        unchecked: data.unchecked(view),
        places: data.spacePlaces,
        hereEvent: data.hereEvent,
      };
    },
  );

  const load = async (): Promise<void> => {
    await Promise.all([unitReady(slice), unitReady(proofSlice), unitReady(formSlice), localReady]);
    snap.getSnapshot();
    formsSnap.getSnapshot();
  };

  const codesNow = (): ReadonlyMap<string, string> => {
    if (cachedCodesWorld !== world) {
      cachedCodes = recordCodeMap(world.keys());
      cachedCodesWorld = world;
    }
    return cachedCodes;
  };

  const extrasNow = (): readonly Ev[] => {
    if (cachedExtraWorld !== world) {
      const list: Ev[] = [];
      for (const ev of world.values()) {
        if (ev.hosts.length > 1 || ev.archived === true) list.push(ev);
      }
      cachedExtras = list;
      cachedExtraWorld = world;
    }
    return cachedExtras;
  };

  const freshById = (eventId: string): Ev => {
    const x = read?.world.get(eventId);
    if (!x) throw new Error("Event not found");
    return x;
  };
  const openById = (eventId: string): Ev => {
    const x = freshById(eventId);
    if (x.archived === true) throw new Error(ARCHIVED);
    return x;
  };
  const mustHostById = (eventId: string): Ev => {
    const x = openById(eventId);
    if (!runs(x)) throw new Error("Only hosts can do this.");
    return x;
  };
  const mayHost = (x: Ev): boolean => {
    const who = me();
    return who !== "" && x.archived !== true && (who === x.host || runs(x, who));
  };
  const hostOf = async (key: unknown): Promise<Ev | ActionOutcome> => {
    await load();
    const x = eventKeyOk(key) ? read?.world.get(key.event) : undefined;
    if (!eventKeyOk(key) || !x || x.polis !== key.city) return NOT_FOUND;
    return mayHost(x) ? x : FORBIDDEN;
  };
  const everyone = (whos: unknown, error: ActionError): BatchGuestsOutcome => ({
    items: Array.isArray(whos) ? distinct(whos).map((who) => failed(named(who), error)) : [],
  });
  const batch = async (
    key: unknown,
    whos: unknown,
    one: (x: Ev, who: string) => Promise<BatchPersonResult>,
  ): Promise<BatchGuestsOutcome> => {
    if (!Array.isArray(whos)) return { items: [] };
    if (!eventKeyOk(key)) return everyone(whos, { code: "invalid", field: "key", retryable: false, messageKey: "Event not found" });
    const x = await hostOf(key);
    if ("ok" in x) return x.ok ? { items: [] } : everyone(whos, x.error);
    const items: BatchPersonResult[] = [];
    for (const who of distinct(whos)) {
      if (!whoOk(who)) {
        items.push(failed(named(who), { code: "invalid", field: "whos", retryable: false, messageKey: "This ID isn’t valid." }));
        continue;
      }
      try {
        items.push(await one(x, who));
      } catch (err) {
        items.push(failed(who, actionErrorOf(err)));
      }
    }
    if (items.some((item) => item.status === "ok")) await load();
    return { items };
  };
  const checkCapacity = (body: EventBody, space?: CitySpace) => {
    if (space && space.cap > 0 && Math.max(body.cap ?? 0, body.plan ?? 0) > space.cap) {
      throw refusal("Up to {n} people", { n: space.cap });
    }
  };
  const writeRules = async (x: Ev, fields: EvFields): Promise<void> => {
    if (Object.keys(fields).length === 0) return;
    const base = read?.bodies.get(x.id);
    if (!base) throw new Error("Event not found");
    const body = bodyFor(fields, base, now(), undefined, ctx.city.source.getSnapshot());
    if (fields.plan !== undefined && fields.plan !== null && body.kind !== "season") {
      checkCapacity(body, matchCitySpace(snap.getSnapshot().city?.spaces, body.place, body.space));
    }
    await write(x, body);
  };
  const writeCapability = (x: Pick<Ev, "id" | "polis">, capability: CapabilityId, enabled: boolean): Promise<void> =>
    EventCapabilities.put(ctx.store, {
      key: capabilityKey(x.id, capability),
      to: x.polis,
      body: { event: x.id, capability, enabled },
    });
  const unavailable = (err: unknown): ActionOutcome => ({ ok: false, error: actionErrorOf(err) });
  const write = async (e: Ev, body: EventBody): Promise<void> => {
    if (me() === e.host) await EventsTable.put(ctx.pod, { key: e.key, to: e.polis, body });
    else await Edits.put(ctx.store, { key: e.id, to: e.polis, body });
  };
  const coverFile = async (id: string | undefined): Promise<FileRef | undefined> => {
    if (id === undefined || id === "") return undefined;
    const known = files.get(id);
    if (known) return known;
    const type = offered.get(id);
    if (type === undefined) return undefined;
    const bytes = await ctx.files.read(id);
    if (!bytes) throw new Error("Can’t read this image right now. Try again later.");
    const kept = await ctx.files.put(bytes, type);
    const refFile: FileRef = kept.ref;
    files.set(kept.cid, refFile);
    return refFile;
  };
  type Slot = Pick<CityHold, "by" | "space" | "start" | "end">;
  const submitting = new Set<Slot>();
  const writeInSpace = async (
    body: EventBody,
    spaces: readonly CitySpace[],
    holds: readonly CityHold[],
    commit: () => Promise<void>,
    eventRef?: string,
  ): Promise<void> => {
    if (!body.space) return commit();
    const space = spaces.find((sp) => sp.id === body.space);
    const slot = { by: me(), space: body.space, start: body.start, end: body.end };
    const overlaps = (h: Slot) => h.by === slot.by && h.space === slot.space && h.end > slot.start && h.start < slot.end;
    const hit =
      spaceConflict(holds, slot.space, slot.start, slot.end, eventRef ? { eventRef } : undefined) ??
      holds.find((h) => h.standing === "wait" && h.ref !== eventRef && overlaps(h));
    if (!hit) {
      checkCapacity(body, space);
      for (const active of submitting) if (overlaps(active)) throw refusal("This time slot is already booked.");
      submitting.add(slot);
      try {
        return await commit();
      } finally {
        submitting.delete(slot);
      }
    }
    const rawZone = body.tz || hit.tz;
    const time = rawZone
      ? formatConflictSpan(hit.start, hit.end, rawZone)
      : `${clock(hit.start, ctx.clock.zone(hit.start))}–${clock(hit.end, ctx.clock.zone(hit.end))}`;
    const spaceName = space?.name;
    const conflict: SpaceSlotConflict = {
      space: hit.space,
      ...(spaceName === undefined ? {} : { spaceName }),
      holdId: hit.id,
      start: hit.start,
      end: hit.end,
      tz: rawZone,
      ...(hit.ref === "" ? {} : { ref: hit.ref }),
    };
    const error =
      hit.standing === "wait" && spaceName
        ? refusal("{space}: booking awaits approval", { space: spaceName })
        : refusal("This time is already taken ({time}).", { time });
    throw Object.assign(error, { conflict });
  };
  const spaceState = async (): Promise<{ readonly spaces: readonly CitySpace[]; readonly holds: readonly CityHold[] }> => {
    await unitReady(slice);
    const city = snap.getSnapshot().city;
    return { spaces: city?.spaces ?? [], holds: city?.spaceHolds ?? [] };
  };
  const hasArchiveMaterials = async (eventId: string, polis: string): Promise<boolean> => {
    const hereEvent = (raw: string): string => slice.getSnapshot().hereEvent(raw);
    const target = hereEvent(eventId);
    const q = { to: polis };
    const [items, filesList, decks, takes, reports, connects, hidden, put] = await Promise.all([
      Materials.list(ctx.store, q),
      FileMaterials.list(ctx.store, q),
      DeckMaterials.list(ctx.store, q),
      Takes.list(ctx.store, q),
      LiveReports.list(ctx.store, q),
      ArchiveConnects.list(ctx.store, q),
      Hidden.list(ctx.store, q),
      ArchiveMarks.list(ctx.store, q),
    ]);
    const city = ctx.city.now();
    const office = reviewersOf(city);
    const coordinators = new Set(city.holders.coordinator);
    const gone = new Set(hidden.filter((h) => office.has(h.by)).map((h) => h.key));
    const authors = new Map<string, string>();
    const privateRefs = new Set<string>();
    for (const it of items) {
      const k = ref(it.by, it.key);
      authors.set(k, it.by);
      if (it.body.private === true) privateRefs.add(k);
    }
    for (const f of filesList) {
      const k = ref(f.by, f.key);
      authors.set(k, f.by);
      if (f.body.private === true) privateRefs.add(k);
    }
    for (const d of decks) {
      const k = ref(d.by, d.key);
      authors.set(k, d.by);
      if (d.body.private === true) privateRefs.add(k);
    }
    for (const t of takes) {
      authors.set(ref(t.by, t.key), t.by);
      authors.set(ref(t.by, `tape-${t.key}`), t.by);
    }
    for (const rep of reports) {
      authors.set(ref(rep.by, rep.key), rep.by);
      authors.set(ref(rep.by, liveReportArchiveKey(rep.key)), rep.by);
    }
    const newest = new Map<string, string>();
    for (const m of put) {
      const k = `${m.key}\u0000${m.by}`;
      if (newest.has(k)) continue;
      newest.set(k, m.body.to);
      if (m.body.to === "open") {
        if (authors.get(m.key) === m.by) privateRefs.delete(m.key);
        continue;
      }
      if (authors.get(m.key) === m.by || (coordinators.has(m.by) && m.body.to !== "mine")) gone.add(m.key);
    }
    for (const it of items) {
      const k = ref(it.by, it.key);
      if (privateRefs.has(k) || gone.has(k)) continue;
      if (it.body.event !== undefined && hereEvent(it.body.event) === target) return true;
    }
    for (const f of filesList) {
      const k = ref(f.by, f.key);
      if (privateRefs.has(k) || gone.has(k)) continue;
      if (f.body.event !== undefined && hereEvent(f.body.event) === target) return true;
    }
    for (const d of decks) {
      const k = ref(d.by, d.key);
      if (privateRefs.has(k) || gone.has(k)) continue;
      if (d.body.event !== undefined && hereEvent(d.body.event) === target) return true;
    }
    for (const t of takes) {
      const tk = ref(t.by, t.key);
      const ck = ref(t.by, `tape-${t.key}`);
      if (gone.has(tk) || gone.has(ck) || privateRefs.has(ck)) continue;
      if (t.body.event !== "" && hereEvent(t.body.event) === target) return true;
    }
    for (const rep of reports) {
      const rk = ref(rep.by, rep.key);
      const ck = ref(rep.by, liveReportArchiveKey(rep.key));
      if (gone.has(rk) || gone.has(ck) || privateRefs.has(ck)) continue;
      if (rep.body.event !== "" && hereEvent(rep.body.event) === target) return true;
    }
    const latestConnect = new Map<string, { readonly chan: string; readonly to: string; readonly off: boolean }>();
    for (const c of [...connects].sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
      const chan = hereEvent(c.body.chan);
      const key = `${chan}|${c.body.to}`;
      if (!latestConnect.has(key)) latestConnect.set(key, { chan, to: c.body.to, off: c.body.off === true });
    }
    for (const conn of latestConnect.values()) {
      if (conn.chan === target && !conn.off && !gone.has(conn.to) && !privateRefs.has(conn.to)) return true;
    }
    return false;
  };
  const change = async (eventId: string, patch: EvFields): Promise<void> => {
    const x = mustHostById(eventId);
    if (patch.kind === "season" && x.kind !== "season" && (await hasArchiveMaterials(x.id, x.polis))) {
      throw new Error("This event already has Archive materials. Create a new Season and add this event to it.");
    }
    const base = read?.bodies.get(x.id);
    const file = await coverFile(patch.cover);
    const { spaces, holds } = await spaceState();
    const city = ctx.city.source.getSnapshot();
    const hosts = patch.hosts === undefined ? x.hosts : desiredHosts(patch.hosts);
    const body = resolveSpace(bodyFor(patch, base, now(), file, city, hosts), patch, base, spaces);
    if ((patch.guests !== undefined || patch.cap !== undefined) && body.cap !== undefined) {
      const previous = new Set(x.guests);
      const next = new Set(body.guests?.map(({ who }) => who));
      let confirmed = x.going.size;
      for (const [who, record] of x.going) if (record.type !== "ev/join" && !next.has(who)) confirmed--;
      for (const who of next) if (!previous.has(who) && !x.going.has(who)) confirmed++;
      if (confirmed > body.cap) throw new Error("List full");
    }
    await writeInSpace(body, spaces, holds, () => write(x, body), x.id);
  };
  const keepMarks = (key: "review" | "join"): void => {
    if (!marks) return;
    void MarksTable.put(ctx.pod, { key, body: marks[key] }).catch(() => undefined);
  };

  const finish = async (id: string, hosts: readonly string[] | null, on: readonly CapabilityId[]): Promise<Created> => {
    const unfinished: ("hosts" | CapabilityId)[] = [];
    if (hosts) await HostLists.put(ctx.store, { key: id, to: to(), body: { hosts } }).catch(() => unfinished.push("hosts"));
    for (const capability of on) await writeCapability({ id, polis: to() }, capability, true).catch(() => unfinished.push(capability));
    await load();
    return { id, unfinished };
  };
  const desiredHosts = (hosts: readonly string[]) => {
    const clean = cleanHostEntries(hosts, ctx.city.source.getSnapshot());
    return reviewer() && clean.length > 0 ? clean : clean.some(isAccountHost) ? clean : [me(), ...clean];
  };
  const make = async (fields: EvFields, hosts: readonly string[]): Promise<{ id: string; key: string }> => {
    const at = now();
    const file = await coverFile(fields.cover);
    const { spaces, holds } = await spaceState();
    const body = resolveSpace(bodyFor(fields, undefined, at, file, ctx.city.source.getSnapshot(), hosts), fields, undefined, spaces);
    const key = newKey(at, body.title);
    await writeInSpace(body, spaces, holds, () => EventsTable.put(ctx.pod, { key, to: to(), body }));
    return { id: ref(me(), key), key };
  };

  const check = async (e: Ev, who: string, undo: boolean, how: "manual" | "scan" = "manual"): Promise<void> => {
    await Seen.put(ctx.store, {
      key: `${e.key}~${who}`,
      to: e.polis,
      body: undo ? { who, event: e.id, undo: true } : { who, event: e.id, how },
    });
  };
  const admitTicket = async (e: Ev, who: string, ticketCode: string): Promise<void> => {
    let parsed: ReturnType<typeof readTicketCode>;
    try {
      parsed = readTicketCode(ticketCode);
    } catch {
      parsed = undefined;
    }
    if (!parsed) throw ticketRefused("bad");
    const why = checkTicket(parsed, { city: e.polis, event: e.id, who, now: now() });
    if (why !== "") throw ticketRefused(why);
    if (!(await ctx.store.verify(parsed.header).catch(() => false))) throw ticketRefused("bad");
  };

  const createEvent = async (fields: EvFields, capabilities: readonly CapabilityId[] = []): Promise<Created> => {
    await load();
    const on = withLive(capabilityIds(capabilities), fields.live);
    const desired = desiredHosts(fields.hosts ?? []);
    const { id } = await make(fields, desired);
    const hosts = fields.hosts !== undefined && desired.length > 0 && (desired.length !== 1 || desired[0] !== me()) ? desired : null;
    return finish(id, hosts, on);
  };

  const setCapabilityDirect = async (input: {
    readonly key?: unknown;
    readonly capability?: unknown;
    readonly enabled?: unknown;
  }): Promise<ActionOutcome> => {
    const { key, capability, enabled } = typeof input === "object" && input !== null ? input : {};
    if (!eventKeyOk(key)) return refused("invalid", "Event not found", "key");
    if (typeof capability !== "string" || !isCapabilityId(capability))
      return refused("invalid", "This feature isn’t available for this event.", "capability");
    if (typeof enabled !== "boolean") return refused("invalid", "Choose on or off.", "enabled");
    const x = await hostOf(key);
    if ("ok" in x) return x;
    try {
      await writeCapability(x, capability, enabled);
    } catch (err) {
      return unavailable(err);
    }
    await load();
    return { ok: true, data: undefined };
  };

  const submitFormDirect = async (options: {
    readonly def: Parameters<typeof submitFormEntry>[1]["def"];
    readonly answers: Readonly<Record<string, unknown>>;
    readonly key?: string;
    readonly ref?: string;
  }): Promise<{ readonly id: string; readonly key: string }> => {
    await load();
    const { def } = options;
    const base = def.scope === "event-feedback" ? defaultEventFeedbackDef(def.target) : defaultHostApplyDef(to());
    if (def.id !== base.id || def.scope !== base.scope || def.target !== base.target)
      throw new Error("Choose a form for this event or city.");
    if (def.scope === "event-feedback") {
      const event = openById(def.target);
      if (!publicEventOf(snap.getSnapshot(), eventKeyOf(event), now())?.access.canView) throw new Error("Event not found");
    }
    const activeDef = foldedForms?.defs.get(base.id) ?? base;
    if (!activeDef.open || !def.open || ctx.city.source.getSnapshot().closed !== undefined) throw new Error("This form is closed.");
    if (!same(activeDef.fields, def.fields)) throw new Error("This form has changed. Open it again.");
    const written = await submitFormEntry(ctx.store, {
      def: activeDef,
      city: to(),
      answers: options.answers,
      at: now(),
      by: me(),
      ...(options.key !== undefined ? { key: options.key } : {}),
      ...(options.ref !== undefined ? { ref: options.ref } : {}),
    });
    await load();
    return written;
  };

  const registerVenues = () => ctx.projections.register(eventVenuesUnit(cityDid));
  let venueSlice: ReturnType<typeof registerVenues> | undefined;

  const commands = eventsCommands({
    async preview(slug) {
      const city = ctx.city.source.getSnapshot();
      if (!cityDid || city.did !== cityDid || city.closed !== undefined) return;
      return ctx["svc.eventinbox"]?.call("resolve", { slug, details: true });
    },
    async readVenues() {
      venueSlice ??= registerVenues();
      await Promise.all([unitReady(venueSlice), unitReady(slice), unitReady(formSlice)]);
      const view = ctx.city.source.getSnapshot();
      const at = now();
      if (!view.did || view.did !== cityDid || !view.loaded) return { spaces: [], holds: [], now: at, me: "" };
      const { spaces, holds, policies, cohorts } = venueSlice.getSnapshot().fold(view, at, calendar.getSnapshot());
      return {
        spaces,
        holds,
        policies,
        cohorts,
        now: at,
        me: view.me ?? "",
        closed: view.closed !== undefined,
        accessBySpace: new Map(spaces.map((sp) => [sp.id, evaluateSpaceForPerson(view, sp, policies?.get(sp.id), cohorts, view.me)])),
        screenDefs: formsSnap.getSnapshot().defs,
      };
    },
    async readState() {
      await load();
      return {
        snap: snap.getSnapshot(),
        forms: formsSnap.getSnapshot().defs,
        closed: ctx.city.source.getSnapshot().closed !== undefined,
        now: now(),
        codes: codesNow(),
      };
    },
    async queryRange(from, until, limit) {
      await load();
      const indexed = await EventsTable.query(ctx.pod, {
        where: { index: "start", gte: from, lt: until },
        order: "asc",
      });
      const seenIds = new Set<string>();
      const out: Ev[] = [];
      for (const row of indexed) {
        const id = ref(row.by, row.key);
        const ev = world.get(id);
        if (ev && ev.start >= from && ev.start < until) {
          seenIds.add(id);
          out.push(ev);
        }
      }
      for (const ev of extrasNow()) {
        if (!seenIds.has(ev.id) && ev.start >= from && ev.start < until) {
          seenIds.add(ev.id);
          out.push(ev);
        }
      }
      out.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
      return limit !== undefined ? out.slice(0, Math.max(0, Math.trunc(limit))) : out;
    },
    async handles() {
      const view = ctx.city.source.getSnapshot();
      const city = view.did;
      if (city === "") return new Map();
      const hasSettledSeats = view.seatDids !== undefined && Object.keys(view.seatDids).length > 0;
      const [held, invites, releases] = await Promise.all([
        ctx.store.query({ to: city, type: "garden/name" }).catch(() => []),
        hasSettledSeats ? ctx.store.query({ to: city, type: INVITE_TYPE }).catch(() => []) : Promise.resolve([]),
        hasSettledSeats ? ctx.store.query({ to: city, type: SEAT_RELEASE_TYPE }).catch(() => []) : Promise.resolve([]),
      ]);
      const map = new Map<string, string>();
      const atBy = new Map<string, number>();
      for (const r of held) {
        if (r.header.body === null) continue;
        const by = resolveCityDid(view, r.header.by);
        const at = Number(r.header.at);
        const prev = atBy.get(by);
        if (prev !== undefined && prev >= at) continue;
        atBy.set(by, at);
        map.set(by, r.header.key);
      }
      for (const [did, name] of Object.entries(view.openSeats ?? {})) {
        if (![...map.values()].includes(name)) map.set(did, name);
      }
      if (hasSettledSeats && view.seatDids) {
        const released = new Set(releases.map((r) => `${r.header.key}\u0000${r.header.by}`));
        const sortedInvites = [...invites].sort(
          (a, b) => Number(a.header.at) - Number(b.header.at) || a.cid.toString().localeCompare(b.cid.toString()),
        );
        for (const inv of sortedInvites) {
          const name = reservedNameOf(inv.header.key);
          if (!name) continue;
          const cid = inv.cid.toString();
          const person = view.seatDids[seatDid(cid)];
          if (!person || released.has(`${cid}\u0000${person}`)) continue;
          if (!map.has(person) && ![...map.values()].includes(name)) map.set(person, name);
        }
      }
      return map;
    },
    async setPref(key, value) {
      pref = { ...pref, [key]: value };
      publish();
      await PrefTable.put(ctx.pod, { key: "pref", body: pref }).catch(() => undefined);
    },
    async look(eventId) {
      await load();
      const e = read?.world.get(eventId);
      if (eventId === "" || !e || !marks) return;
      const who = me();
      let moved = false;
      if (e.reviewRec !== "" && isHost(e) && e.reviewAt >= marks.review.since && marks.review.ids[eventId] !== e.reviewRec) {
        marks.review = { ...marks.review, ids: { ...marks.review.ids, [eventId]: e.reviewRec } };
        keepMarks("review");
        moved = true;
      }
      const mark = decisionMark(e, who)?.mark ?? null;
      if (mark !== null && marks.join.ids[eventId] !== mark) {
        marks.join = { ...marks.join, ids: { ...marks.join.ids, [eventId]: mark } };
        keepMarks("join");
        moved = true;
      }
      if (moved) publish();
    },
    create: createEvent,
    async copy(eventId, fields, capabilities = []) {
      await load();
      const like = freshById(eventId);
      const on = withLive(capabilityIds(capabilities), fields.live ?? (like.live ? true : undefined));
      const start = fields.start ?? like.start;
      const shift = start - like.start;
      const desired = desiredHosts(fields.hosts ?? [me(), ...like.hosts.filter((x) => x !== me())]);
      const { id } = await make(
        {
          ...(like.agenda.length ? { agenda: like.agenda.map((a) => ({ ...a, at: a.at + shift })) } : {}),
          ...(like.tint ? { tint: like.tint } : {}),
          ...(like.motif ? { motif: like.motif } : {}),
          ...(like.plan !== null ? { plan: like.plan } : {}),
          ...(like.cap !== null ? { cap: like.cap } : {}),
          ...(like.approve ? { approve: true } : {}),
          ...(like.checkin !== "off" ? { checkin: like.checkin } : {}),
          ...(like.tags.length ? { tags: like.tags } : {}),
          ...(like.link ? { link: like.link } : {}),
          ...(like.allDay ? { allDay: true } : {}),
          scope: like.scope,
          ...fields,
        },
        desired,
      );
      return finish(id, desired.length !== 1 || desired[0] !== me() ? desired : null, on);
    },
    async edit(eventId, patch) {
      await load();
      await change(eventId, patch);
      if (patch.hosts !== undefined) {
        const x = freshById(eventId);
        const desired = desiredHosts(patch.hosts);
        if (!same(desired, x.hosts)) await HostLists.put(ctx.store, { key: x.id, to: x.polis, body: { hosts: desired } });
      }
      await load();
    },
    async setState(eventId, target) {
      await load();
      const x = mustHostById(eventId);
      const base = read?.bodies.get(x.id);
      if (!base) throw new Error("Event not found");
      const rest: { -readonly [K in keyof EventBody]: EventBody[K] } = { ...base };
      delete rest.state;
      delete rest.cancelled;
      if (target === "cancelled") Object.assign(rest, { state: "cancelled", cancelled: true });
      else if (target === "live" || target === "ended" || target === "removed") rest.state = target;
      else if (target !== "upcoming") throw new Error(`no such state: ${target}`);
      if (target === "upcoming" || target === "live") {
        const { spaces, holds } = await spaceState();
        const body = resolveSpace(rest, {}, base, spaces);
        await writeInSpace(body, spaces, holds, () => write(x, body), x.id);
      } else await write(x, rest);
      await load();
    },
    async setHosts(eventId, hosts) {
      await load();
      const x = openById(eventId);
      const byReviewer = reviewer();
      if (!isHost(x) && !byReviewer) throw new Error("Only hosts and this city’s curators and coordinators can change the hosts.");
      const clean = cleanHostEntries(hosts, ctx.city.source.getSnapshot());
      const desired = byReviewer ? clean : clean.some(isAccountHost) ? clean : [me(), ...clean];
      await HostLists.put(ctx.store, { key: x.id, to: x.polis, body: { hosts: desired } });
      await load();
    },
    async pickSeason(eventId, seasonId) {
      await load();
      const x = openById(eventId);
      if (x.kind === "season") throw new Error("A Season can’t be put into another Season.");
      if (seasonId !== "" && read?.world.get(seasonId)?.kind !== "season") throw new Error("This Season can’t be found.");
      const from = x.season ?? "";
      if (from === seasonId) return;
      const by = read?.world.get(seasonId === "" ? from : seasonId);
      if (!reviewer() && !runs(x) && !(by !== undefined && runs(by)))
        throw new Error("Only this city’s curators and coordinators, and whoever runs the event or the Season, can do this.");
      await SeasonPicks.put(ctx.store, {
        key: x.id,
        to: x.polis,
        body: seasonId === "" ? { season: from, on: false } : { season: seasonId, on: true },
      });
      await load();
    },
    async refreshHost(eventId) {
      await ctx.city.refresh({ force: true });
      await load();
      const x = read?.world.get(eventId);
      return { isHost: x !== undefined && isHost(x) };
    },
    async join(eventId) {
      await load();
      const x = freshById(eventId);
      const { state } = signupFor(x, me(), eventPhase(x, now()));
      if (state === "cancelled") throw new Error("This event was canceled.");
      if (state === "ended") throw new Error("Event ended");
      if (state === "going" || state === "pending") return;
      if (state === "full") throw new Error("List full");
      await Joins.put(ctx.store, { key: x.id, to: x.polis, body: {} });
      await load();
    },
    async leave(eventId) {
      await load();
      const x = freshById(eventId);
      await Joins.remove(ctx.store, { key: x.id, to: x.polis });
      await load();
    },
    async decide({ eventId, whos, decision, reason, uncheck }) {
      await load();
      const ev = read?.world.get(eventId);
      const key = { city: ev?.polis ?? to(), event: eventId };
      if (decision === "approve" && reason !== undefined)
        return everyone(whos, {
          code: "invalid",
          field: "reason",
          retryable: false,
          messageKey: "An approval doesn’t take a reason.",
        });
      if (uncheck !== undefined && decision === "approve")
        return everyone(whos, {
          code: "invalid",
          field: "uncheck",
          retryable: false,
          messageKey: "Only a decline can take back a check-in",
        });
      const doUncheck = uncheck === true;
      const why = decision === "decline" && typeof reason === "string" ? clip(cleanLine(reason), WHY_MAX) : "";
      const approved = new Set<string>();
      return batch(key, whos, async (x, rawWho) => {
        const who = resolveCityDid(ctx.city.source.getSnapshot(), rawWho);
        const p = x.people.get(who);
        if (!p) return notOnList(rawWho);
        if (decision === "approve") {
          if (p.status === "going" || p.status === "checked" || approved.has(who)) return done(rawWho);
          if (x.cap !== null && x.going.size + approved.size >= x.cap) return conflict(rawWho, "List full");
        }
        if (decision === "decline" && p.status === "checked") {
          if (!doUncheck) return conflict(rawWho, "Undo this person’s check-in first.");
          await check(x, who, true);
        }
        const ok = decision === "approve";
        await Decisions.put(ctx.store, {
          key: `${x.id}~${who}`,
          to: x.polis,
          body: { event: x.id, who, ok, ...(why === "" ? {} : { why }) },
        });
        if (ok) approved.add(who);
        return done(rawWho);
      });
    },
    async checkin(eventId, rawWho, how = {}) {
      await load();
      let x = mustHostById(eventId);
      const who = resolveCityDid(ctx.city.source.getSnapshot(), rawWho);
      if (how.ticketCode !== undefined) await admitTicket(x, who, how.ticketCode);
      if ((how.addWalkin || how.approve) && !x.going.has(who) && x.cap !== null && x.going.size >= x.cap) throw new Error("List full");
      if (how.addWalkin && !x.going.has(who)) {
        if (x.guests.length >= GUESTS_MAX)
          throw refusal("Not signed up. All {n} spots for directly added people are taken, so you can’t add and check in anyone else.", {
            n: GUESTS_MAX,
          });
        await change(x.id, { guests: [...x.guests, who] });
        await load();
        x = freshById(x.id);
      }
      if (how.approve) {
        await Decisions.put(ctx.store, { key: `${x.id}~${who}`, to: x.polis, body: { event: x.id, who, ok: true } });
      }
      await check(x, who, false, how.ticketCode === undefined ? "manual" : "scan");
      await load();
    },
    async selfCheckin(eventId, code) {
      await load();
      const x = freshById(eventId);
      const at = now();
      if (x.state === "cancelled") throw new Error("This event was canceled.");
      if (over(x, at)) throw new Error("Event ended");
      if (x.checkin !== "self" || x.checkinCode === "") throw new Error("Self check-in isn’t enabled for this event.");
      if (code.trim() !== x.checkinCode) throw new Error("Invalid check-in QR code.");
      const who = me();
      const p = who ? x.people.get(who) : undefined;
      if (p?.status === "checked") return;
      if (p?.status === "rejected") throw new Error("Not approved, so they can’t check in.");
      if (x.approve && p?.status !== "going") throw new Error("Host approval is required before checking in.");
      if (!p && !x.approve) {
        if (x.cap !== null && x.going.size >= x.cap) throw new Error("List full");
        await Joins.put(ctx.store, { key: x.id, to: x.polis, body: {} });
      }
      await SelfCheckins.put(ctx.store, { key: x.id, to: x.polis, body: { code: x.checkinCode } });
      await load();
    },
    async checkinMany(eventId, whos) {
      await load();
      const ev = read?.world.get(eventId);
      const key = { city: ev?.polis ?? to(), event: eventId };
      return batch(key, whos, async (x, rawWho) => {
        const who = resolveCityDid(ctx.city.source.getSnapshot(), rawWho);
        const p = x.people.get(who);
        if (!p) return notOnList(rawWho);
        if (p.status === "checked") return done(rawWho);
        if (p.status !== "going") return conflict(rawWho, "Host approval is required before checking in.");
        await check(x, who, false);
        return done(rawWho);
      });
    },
    async uncheck(eventId, who) {
      await load();
      await check(mustHostById(eventId), resolveCityDid(ctx.city.source.getSnapshot(), who), true);
      await load();
    },
    async uncheckMany(eventId, whos) {
      await load();
      const ev = read?.world.get(eventId);
      const key = { city: ev?.polis ?? to(), event: eventId };
      return batch(key, whos, async (x, rawWho) => {
        const who = resolveCityDid(ctx.city.source.getSnapshot(), rawWho);
        const p = x.people.get(who);
        if (!p) return notOnList(rawWho);
        if (p.status !== "checked") return conflict(rawWho, "This person hasn’t checked in.");
        await check(x, who, true);
        return done(rawWho);
      });
    },
    async ticket(eventId) {
      await load();
      const x = freshById(eventId);
      return mintTicket((input, body) => ctx.keys.sign(input, body), me(), x.polis, x.id, now());
    },
    async readTicket(eventId, code) {
      await load();
      const x = freshById(eventId);
      const out = await verifyTicket(code, { city: x.polis, event: x.id, now: now() }, (header) => ctx.store.verify(header));
      return { valid: out.why === "" && out.who !== "", who: out.who, why: out.why, code };
    },
    async uploadCover(eventId, picture) {
      await load();
      if (!/^image\/[a-zA-Z0-9.+_-]+$/.test(picture.type) || !picture.bytes.byteLength) throw new Error("Images only");
      if (eventId !== null) mustHostById(eventId);
      const kept = await ctx.files.put(picture.bytes, picture.type);
      files.set(kept.cid, kept.ref);
      if (eventId !== null) {
        await change(eventId, { cover: kept.cid });
        await load();
      }
      return kept.cid;
    },
    async covers(eventId) {
      await load();
      const e = freshById(eventId);
      const city = ctx.city.now();
      const q = { to: e.polis };
      const [pictures, articles, decks, items, hidden, put] = await Promise.all([
        FileMaterials.list(ctx.store, q),
        DeckArticles.list(ctx.store, q),
        DeckMaterials.list(ctx.store, q),
        Materials.list(ctx.store, q),
        Hidden.list(ctx.store, q),
        ArchiveMarks.list(ctx.store, q),
      ]);
      const office = reviewersOf(city);
      const coordinators = new Set(city.holders.coordinator);
      const gone = new Set(hidden.filter((h) => office.has(h.by)).map((h) => h.key));
      const authors = new Map<string, string>();
      for (const p of pictures) authors.set(ref(p.by, p.key), p.by);
      for (const d of decks) authors.set(ref(d.by, d.key), d.by);
      for (const it of items) authors.set(ref(it.by, it.key), it.by);
      for (const a of articles) {
        authors.set(ref(a.by, a.key), a.by);
        const gk = articleWorkGroupKey(a);
        if (!authors.has(gk)) authors.set(gk, a.by);
      }
      const newest = new Map<string, string>();
      for (const m of put) {
        const k = `${m.key}\u0000${m.by}`;
        if (newest.has(k)) continue;
        newest.set(k, m.body.to);
        if (m.body.to !== "open" && (authors.get(m.key) === m.by || (coordinators.has(m.by) && m.body.to !== "mine"))) gone.add(m.key);
      }
      const seen = new Set<string>();
      const out: { id: string; type: string; title: string }[] = [];
      const addCover = (raw: unknown, title: string): void => {
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return;
        const file = raw as Record<string, unknown>;
        const cid = typeof file.cid === "string" ? file.cid : file.ref !== undefined ? String(file.ref) : "";
        const type = typeof file.type === "string" ? file.type : typeof file.mime === "string" ? file.mime : "";
        if (cid === "" || !type.startsWith("image/") || seen.has(cid)) return;
        seen.add(cid);
        offered.set(cid, type);
        out.push({ id: cid, type, title });
      };
      for (const p of pictures) {
        if (p.body.event !== e.id || p.body.kind !== "image" || p.body.private === true || gone.has(ref(p.by, p.key))) continue;
        addCover(p.body.file, p.body.title);
      }
      const deckEventByRef = new Map<string, string>();
      const deckTitleByRef = new Map<string, string>();
      for (const d of decks) {
        const dRef = ref(d.by, d.key);
        if (d.body.event) deckEventByRef.set(dRef, d.body.event);
        deckTitleByRef.set(dRef, d.body.title);
        if (d.body.event !== e.id || d.body.private === true || gone.has(dRef)) continue;
        if (d.body.cover) addCover(d.body.cover, d.body.title);
      }
      for (const a of articles) {
        const aRef = ref(a.by, a.key);
        const gk = articleWorkGroupKey(a);
        const evRef = a.body.event ?? (a.body.deck ? deckEventByRef.get(a.body.deck) : undefined);
        if (evRef !== e.id || a.body.private === true || gone.has(aRef) || gone.has(gk) || (a.body.deck && gone.has(a.body.deck))) continue;
        const title = a.body.title?.trim() || (a.body.deck ? deckTitleByRef.get(a.body.deck) : undefined) || e.title;
        if (a.body.cover) addCover(a.body.cover, title);
      }
      for (const it of items) {
        if (it.body.event !== e.id || it.body.private === true || gone.has(ref(it.by, it.key))) continue;
        for (const fig of it.body.publication?.figures ?? []) addCover(fig, it.body.title);
      }
      return out;
    },
    async linkCard(url) {
      const link = linkClient.bridge();
      if (!link) throw new Error(NOT_RUN.link);
      const card = await link.call("card", { url });
      return { title: text(card.title, 300), image: https(card.image), site: text(card.site, 120) };
    },
    async places(q, lang) {
      const geo = geoClient.bridge();
      if (!geo) throw new Error(NOT_RUN.geo);
      const query = q.trim().replace(/\s+/g, " ");
      if ([...query].length < 2) return [];
      const got = await geo.call("find", { q: clip(query, 100), ...(GEO_LANGS.has(lang) ? { lang } : {}) });
      const items = Array.isArray(got.items) ? got.items : [];
      return items
        .map((x) => x as Record<string, unknown>)
        .filter((x) => typeof x.label === "string" && typeof x.place === "string")
        .map((x) => ({ label: x.label as string, place: x.place as string }));
    },
    async importFrom(source, url) {
      await load();
      if (source !== "sola") notYet("calendars");
      const sola = solaClient.bridge();
      if (!sola) throw new Error(NOT_RUN.sola);
      const group = groupOfUrl(url);
      if (group === undefined) throw new Error("Enter the Social Layer group link first.");
      const got = await sola.call("pull", { group });
      const at = now();
      const city = to();
      const have = new Set([...(read?.world.values() ?? [])].filter((x) => x.src?.from === SOLA).map((x) => x.src?.id ?? ""));
      const taken: string[] = [];
      for (const x of Array.isArray(got.events) ? got.events : []) {
        const body = takenBody(x as Record<string, unknown>, group, at);
        if (!body?.src || have.has(body.src.id)) continue;
        const key = `sola-${body.src.id}`;
        await EventsTable.put(ctx.pod, { key, to: city, body });
        have.add(body.src.id);
        taken.push(ref(me(), key));
      }
      await load();
      return taken;
    },
    async setCapability(eventId, capability, enabled) {
      await load();
      const ev = read?.world.get(eventId);
      return setCapabilityDirect({ key: { city: ev?.polis ?? to(), event: eventId }, capability, enabled });
    },
    async saveRules(eventId, patch) {
      await load();
      const ev = read?.world.get(eventId);
      const key = { city: ev?.polis ?? to(), event: eventId };
      const rules = readRules(patch);
      if ("code" in rules) return { ok: false, error: rules };
      const x = await hostOf(key);
      if ("ok" in x) return x;
      try {
        await writeRules(x, changedRules(x, rules));
        if (rules.live !== undefined && liveRecordFor(x, rules.live)) await writeCapability(x, "live", rules.live);
      } catch (err) {
        return unavailable(err);
      }
      await load();
      return { ok: true, data: undefined };
    },
    async keepDraft(key, text) {
      if (typeof key !== "string" || !DRAFT_KEY.test(key)) throw new Error("The draft couldn’t be saved.");
      if (typeof text !== "string" || text.length > DRAFT_MAX) throw new Error("The draft is too long to save.");
      if (text === "") await DraftTable.remove(ctx.pod, { key });
      else await DraftTable.put(ctx.pod, { key, body: { text } });
    },
    async draft(key) {
      if (typeof key !== "string" || !DRAFT_KEY.test(key)) return "";
      const row = await DraftTable.get(ctx.pod, key);
      return row?.body.text ?? "";
    },
    submitForm: submitFormDirect,
  });

  const model: EventsModel = {
    sources: { events: snap, forms: formsSnap },
    tile,
    commands,
  };
  return { model, calendar };
}
