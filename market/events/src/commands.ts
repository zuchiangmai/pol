import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  CAPABILITY_IDS,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  classifyServiceFailure,
  contributionFields,
  creatorMatches,
  defaultEventFeedbackDef,
  defineCommands,
  effectiveSpaceEnd,
  eventCredits,
  eventIdentity,
  type Infer,
  interactionForm,
  interactionFormSchema,
  type NextStepResolver,
  paginateEventItems,
  pruneAgentCollaborators,
  type ResolvedFormDef,
  recordSlug,
  resolveCityDid,
  resolvePersonSlug,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
  type VenueBoard,
  venueOptions,
  venueOptionsArgs,
  venueOptionsResult,
  withInteraction,
} from "@pol/app-kit";
import { exportGuestsData } from "./guests.ts";
import { eventsIn, hostFaces, isHost, isOver, ofCity, phaseOf, seasonsOf } from "./helpers.ts";
import type {
  AttendanceCounts,
  BatchGuestsOutcome,
  BatchPersonResult,
  CheckinMode,
  CoverChoice,
  Created,
  Ev,
  EventsSnap,
  EvFields,
  PublicEventView,
  Scope,
  SubmitEventFormOptions,
} from "./model.ts";
import { CREW_MAX, MODS_MAX, PLAN_MAX, TITLE_MAX } from "./model.ts";
import { attendanceCounts, attendanceOf, eventKeyOf, publicEventOf, signupFor, spaceStatusOf } from "./select.ts";

interface EventsStateRead {
  readonly snap: EventsSnap;
  readonly forms?: ReadonlyMap<string, ResolvedFormDef>;
  readonly closed?: boolean;
  readonly now: number;
  readonly codes: ReadonlyMap<string, string>;
}

const previewSchema = s.object({
  event: s.text(600),
  title: s.string(),
  details: s.object({
    start: s.int(),
    end: s.optional(s.int()),
    tz: s.string(),
    place: s.string(),
    state: s.oneOf("", "live", "ended"),
    allDay: s.optional(s.boolean()),
    tint: s.optional(s.string(20)),
    motif: s.optional(s.string(20)),
    cover: s.optional(s.string()),
    coverType: s.optional(s.string()),
    image: s.optional(s.string()),
  }),
});

export type PublicPreview = Infer<typeof previewSchema>;

interface EventsCommandOps {
  preview?(slug: string): Promise<unknown>;
  readState(): Promise<EventsStateRead>;
  readVenues?(): Promise<VenueBoard>;
  queryRange(from: number, until: number, limit?: number): Promise<readonly Ev[]>;
  handles(): Promise<ReadonlyMap<string, string>>;
  setPref(key: string, value: string): Promise<void>;
  look(eventId: string): Promise<void>;
  create(fields: EvFields, capabilities?: readonly (typeof CAPABILITY_IDS)[number][]): Promise<Created>;
  copy(eventId: string, fields: EvFields, capabilities?: readonly (typeof CAPABILITY_IDS)[number][]): Promise<Created>;
  edit(eventId: string, patch: EvFields): Promise<void>;
  setState(eventId: string, target: "upcoming" | "live" | "ended" | "cancelled" | "removed"): Promise<void>;
  setHosts(eventId: string, hosts: readonly string[]): Promise<void>;
  pickSeason(eventId: string, seasonId: string): Promise<void>;
  refreshHost(eventId: string): Promise<{ readonly isHost: boolean }>;
  join(eventId: string): Promise<void>;
  leave(eventId: string): Promise<void>;
  decide(input: {
    readonly eventId: string;
    readonly whos: readonly string[];
    readonly decision: "approve" | "decline";
    readonly reason?: string;
    readonly uncheck?: boolean;
  }): Promise<BatchGuestsOutcome>;
  checkin(
    eventId: string,
    who: string,
    how?: { readonly ticketCode?: string; readonly approve?: boolean; readonly addWalkin?: boolean },
  ): Promise<void>;
  selfCheckin(eventId: string, code: string): Promise<void>;
  checkinMany(eventId: string, whos: readonly string[]): Promise<BatchGuestsOutcome>;
  uncheck(eventId: string, who: string): Promise<void>;
  uncheckMany(eventId: string, whos: readonly string[]): Promise<BatchGuestsOutcome>;
  ticket(eventId: string): Promise<string>;
  readTicket(
    eventId: string,
    code: string,
  ): Promise<{ readonly valid: boolean; readonly who: string; readonly why: string; readonly code: string }>;
  uploadCover(
    eventId: string | null,
    picture: { readonly name: string; readonly type: string; readonly bytes: Uint8Array },
  ): Promise<string>;
  covers(eventId: string): Promise<readonly CoverChoice[]>;
  linkCard(url: string): Promise<{ readonly title: string; readonly image: string; readonly site: string }>;
  places(q: string, lang: string): Promise<readonly { readonly label: string; readonly place: string }[]>;
  importFrom(source: "sola" | "luma", url: string): Promise<readonly string[]>;
  setCapability(eventId: string, capability: (typeof CAPABILITY_IDS)[number], enabled: boolean): Promise<ActionOutcome>;
  saveRules(
    eventId: string,
    patch: { readonly approve?: boolean; readonly plan?: number | null; readonly checkin?: CheckinMode; readonly live?: boolean },
  ): Promise<ActionOutcome>;
  keepDraft(key: string, text: string): Promise<void>;
  draft(key: string): Promise<string>;
  submitForm(options: SubmitEventFormOptions): Promise<{ readonly id: string; readonly key: string }>;
}

const scopeSchema = s.oneOf("public", "polis", "link");
const checkinModeSchema = s.oneOf("off", "self", "host");
const capabilitySchema = s.oneOf(...CAPABILITY_IDS);
const eventStateSchema = s.oneOf("upcoming", "live", "ended", "cancelled", "removed");
const anyValueSchema: Schema<unknown> = { is: (_value): _value is unknown => true, field: { type: "any" } };
const agendaPartSchema = s.object({
  at: s.doc(s.int(), "Agenda item timestamp in milliseconds"),
  title: s.doc(s.string(120), "Agenda item title"),
  who: s.doc(s.string(80), "Speaker name or DID"),
  by: s.optional(s.string(256)),
  use: s.optional(s.string(64)),
});

const rulePreview = { approve: s.boolean(), checkin: checkinModeSchema, plan: s.optional(s.int()) };
const actionPreview = s.object({
  join: s.object({
    state: s.oneOf("open", "pending", "going", "cancelled", "ended", "full"),
    scope: scopeSchema,
    approval: s.boolean(),
    remaining: s.optional(s.int()),
  }),
  update: s.optional(s.object({ ...rulePreview, scope: scopeSchema, cap: s.optional(s.int()) })),
  saveRules: s.optional(s.object({ ...rulePreview, live: s.boolean() })),
});
const creationReceipt = s.object({
  city: s.string(),
  id: s.string(),
  title: s.string(),
  status: s.oneOf("created", "ended", "cancelled"),
});

function previews(event: Ev, view: PublicEventView, me: string): Infer<typeof actionPreview> {
  const join = signupFor(event, me, view.phase);
  if (!view.access.canEdit) return { join };
  const { approve, checkin, plan, cap, scope } = event;
  const base = { approve, checkin, ...(plan ? { plan } : {}) };
  return {
    join,
    update: { ...base, scope, ...(cap ? { cap } : {}) },
    saveRules: { ...base, live: view.capabilities.includes("live") },
  };
}

function receiptFor({ role, phase, event }: PublicEventView): Infer<typeof creationReceipt> | undefined {
  if (role !== "host" || (event.review !== "" && event.review !== "ok")) return;
  return {
    city: event.key.city,
    id: event.key.event,
    title: event.title,
    status: phase === "cancelled" ? "cancelled" : phase === "after" ? "ended" : "created",
  };
}

const eventLookup = {
  field: "event",
  command: "show",
  argument: "event",
  name: "view.event.title",
  detail: "view.event.place",
  start: "view.event.start",
  end: "view.event.end",
} as const;
const signupTarget = s.object({ event: s.doc(s.text(256), "Event short code, slug, key, or ID") });
const personalSignup = {
  ...signupTarget,
  is: (value: unknown): value is { event: string } => signupTarget.is(value) && Object.keys(value).every((k) => k === "event"),
};

const scopeChoices = {
  public: "Public",
  polis: "Residents only",
  link: "Anyone with the link",
} as const;
const checkinChoices = {
  off: "No check-in",
  self: "Self check-in",
  host: "Host check-in",
} as const;
const eventSections = [
  { id: "details", title: "Event Details", emptySummary: "Description, agenda, hosts" },
  { id: "registration", title: "Sign-up rules", summaryFields: ["plan", "cap", "approve"] },
  { id: "features", title: "Check-in and interaction", emptySummary: "Off" },
] as const;
const liveControl = {
  control: "boolean",
  section: "features",
  label: "Live interaction",
  summaryTrue: "Live interaction",
} as const;
const registration = {
  approve: {
    control: "boolean",
    section: "registration",
    label: "Require approval",
    summaryTrue: "Approval required",
    summaryFalse: "Instant signup",
  },
  plan: {
    control: "stepper",
    purpose: "estimate",
    min: 1,
    max: PLAN_MAX,
    section: "registration",
    label: "Expected Attendance",
    summaryCount: "{n} planned",
  },
  checkin: {
    control: "slots",
    section: "features",
    label: "Check-in",
    choiceLabels: checkinChoices,
    summaryOmitChoice: "off",
  },
} as const;
const eventOptions = {
  about: { control: "textarea", maxLength: 4000, section: "details", label: "Description" },
  link: { control: "text", maxLength: 500, section: "details", label: "Meeting link" },
  tags: { control: "tags", maxItems: 10, maxLength: 40, section: "details", label: "Tags", summaryCount: "{n} tags" },
  agenda: { control: "agenda", maxItems: 50, section: "details", summaryCount: "{n} sessions" },
  hosts: { control: "people", maxItems: 100, maxLength: 512, section: "details", summaryCount: "{n} hosts" },
  guests: { control: "people", maxItems: 200, maxLength: 256 },
  crew: { control: "people", maxItems: CREW_MAX, maxLength: 256 },
  mods: { control: "people", maxItems: MODS_MAX, maxLength: 256 },
  ...registration,
  cap: {
    control: "stepper",
    purpose: "limit",
    min: 1,
    max: PLAN_MAX,
    section: "registration",
    label: "Signup limit",
    summaryCount: "Limit {n}",
    summaryEmpty: "No signup limit",
  },
} as const;

const liveField = s.optional(s.doc(s.boolean(), "Enable audience interaction in the event’s Live room"));
const eventFieldSchemas = {
  cap: s.optional(
    s.doc(
      s.int(),
      "Signup limit, 1 to 999,999. Omit for unlimited signups on creation. Never infer from expected attendance or venue size.",
    ),
  ),
  ...contributionFields,
  clearContributions: s.optional(s.doc(s.boolean(), "Remove previous contributor and agent credits before applying new ones")),
  end: s.optional(s.doc(s.int(), "End timestamp in milliseconds")),
  tz: s.optional(s.doc(s.string(64), "IANA timezone name")),
  place: s.optional(s.doc(s.string(120), "Venue or place text")),
  about: s.optional(s.doc(s.string(4000), "Event description")),
  link: s.optional(s.doc(s.string(500), "Meeting or website URL")),
  allDay: s.optional(s.doc(s.boolean(), "Show this as an all-day event")),
  series: s.optional(s.doc(s.string(120), "Series identifier shared by related events, up to 120 characters")),
  space: s.optional(s.doc(s.string(200), "Space ID from the venue list. Pass an empty string to unlink the space.")),
  hosts: s.optional(s.doc(s.array(s.string(512), 100), "Up to 100 host handles, DIDs or organization names")),
  scope: s.optional(s.doc(scopeSchema, "Public by default on creation. Use polis for residents or link for anyone with the link.")),
  agenda: s.optional(s.doc(s.array(agendaPartSchema, 50), "Up to 50 agenda items with start times in milliseconds, titles and speakers")),
  cover: s.optional(s.doc(s.string(256), "Event cover image reference. Pass an empty string to remove it.")),
  tint: s.optional(s.doc(s.string(32), "Cover color. Pass an empty string to reset it.")),
  motif: s.optional(s.doc(s.string(32), "Cover pattern. Pass an empty string to reset it.")),
  crew: s.optional(s.doc(s.array(s.string(256), CREW_MAX), "Up to 8 crew member DIDs or handles")),
  mods: s.optional(s.doc(s.array(s.string(256), MODS_MAX), "Up to 8 moderator DIDs or handles")),
  guests: s.optional(s.doc(s.array(s.string(256), 200), "Up to 200 guest DIDs or handles to invite")),
  plan: s.optional(s.doc(s.int(), "Estimated turnout, 1 to 999,999. Does not limit signups.")),
  approve: s.optional(s.doc(s.boolean(), "Require host approval for sign-ups")),
  checkin: s.optional(s.doc(checkinModeSchema, "Turn check-in off, allow self check-in or have hosts check people in")),
  checkinCode: s.optional(s.doc(s.string(64), "Self check-in code, up to 64 characters")),
  tags: s.optional(s.doc(s.array(s.string(40), 10), "Up to 10 event tags of at most 40 characters each")),
  kind: s.optional(s.doc(s.oneOf("season", ""), "Set to season to group events, or an empty string for a regular event")),
  season: s.optional(s.doc(s.string(256), "Parent season ID. Pass an empty string to detach the event.")),
};

const credit = s.object({ did: s.optional(s.string(512)), name: s.optional(s.string(512)) });
const eventCreditFields = {
  ...contributionFields,
  performer: s.optional(s.array(credit, 50)),
  organizer: s.optional(s.array(credit, 100)),
};

function eventByline(e: Ev) {
  const roles = eventCredits(
    e.agenda,
    hostFaces(e).map((f) => ("who" in f ? f.who : f.name)),
  );
  const extra = [...(roles.performer ?? []), ...(roles.organizer ?? [])];
  const credits = { ...(e.contributor ? { contributor: e.contributor } : {}), ...(e.agent ? { agent: e.agent } : {}) };
  return { ...roles, ...pruneAgentCollaborators(credits, extra) };
}

const summarySchema = s.object({
  ...eventCreditFields,
  id: s.string(),
  code: s.string(),
  slug: s.string(),
  href: s.string(),
  title: s.string(),
  start: s.int(),
  end: s.optional(s.int()),
  tz: s.string(),
  place: s.string(),
  scope: scopeSchema,
  state: s.string(),
  phase: s.string(),
  review: s.string(),
  hosts: s.array(s.string()),
  tags: s.array(s.string()),
  going: s.int(),
  cap: s.optional(s.int()),
  approve: s.boolean(),
  checkin: checkinModeSchema,
  kind: s.optional(s.oneOf("season")),
  season: s.optional(s.string()),
  space: s.optional(s.string()),
  pending: s.boolean(),
});

const batchResultSchema = s.object({
  items: s.array(
    s.object({
      who: s.string(),
      status: s.oneOf("ok", "failed"),
      error: s.optional(
        s.object({
          code: s.string(),
          messageKey: s.string(),
        }),
      ),
    }),
  ),
});

const NOT_TURNED_ON_MESSAGES: ReadonlySet<string> = new Set([
  "Link cards aren’t turned on in this city.",
  "Place suggestions aren’t turned on in this city.",
  "Social Layer isn’t turned on in this city.",
]);

const CONFIRMED_WRITE_OFFLINE = "Can’t connect to the city. This step needs an internet connection.";

function classifyEventsError(
  err: unknown,
  base: ReturnType<typeof actionErrorOf>,
  rawMessage: string | undefined,
  serviceFailure: ReturnType<typeof classifyServiceFailure>,
): { readonly code: ActionErrorCode; readonly retryable: boolean } {
  if (serviceFailure.word !== undefined || serviceFailure.status !== undefined) {
    if (base.code === "unavailable" && serviceFailure.kind === "preflight_offline") {
      return { code: "offline", retryable: true };
    }
    return { code: base.code, retryable: base.retryable };
  }
  if (typeof err === "object" && err !== null && "words" in err) {
    return { code: base.code, retryable: base.retryable };
  }
  if (base.code === "unavailable" && rawMessage !== undefined) {
    if (rawMessage === "Event not found" || rawMessage === "This Season can’t be found.") {
      return { code: "not_found", retryable: false };
    }
    if (rawMessage.startsWith("Only ")) {
      return { code: "forbidden", retryable: false };
    }
    if (NOT_TURNED_ON_MESSAGES.has(rawMessage)) {
      return { code: "unavailable", retryable: false };
    }
    if (rawMessage === CONFIRMED_WRITE_OFFLINE) {
      return { code: "offline", retryable: true };
    }
    if (rawMessage === "Can’t read this image right now. Try again later.") {
      return { code: "unavailable", retryable: true };
    }
    if (
      rawMessage === "List full" ||
      rawMessage === "This event was canceled." ||
      rawMessage === "Event ended" ||
      rawMessage.startsWith("This event is from the old version") ||
      rawMessage === "Not approved, so they can’t check in." ||
      rawMessage === "Host approval is required before checking in." ||
      rawMessage === "Self check-in isn’t enabled for this event."
    ) {
      return { code: "conflict", retryable: false };
    }
    return { code: "invalid", retryable: false };
  }
  return { code: base.code, retryable: base.retryable };
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string; readonly retryable?: boolean },
): ErrOutcome {
  const base = actionErrorOf(err);
  const serviceFailure = classifyServiceFailure(err);
  const rawMessage = err instanceof Error && err.message.trim() !== "" ? err.message : undefined;
  const classified = classifyEventsError(err, base, rawMessage, serviceFailure);
  const code = overrides?.code ?? classified.code;
  const retryable =
    code === "invalid" || code === "forbidden" || code === "not_found" ? false : (overrides?.retryable ?? classified.retryable);
  const messageKey =
    rawMessage !== undefined &&
    (base.messageKey === "Something went wrong here." ||
      base.messageKey.includes("{") ||
      base.messageKey === "This action isn’t supported yet." ||
      (serviceFailure.word === "full" && rawMessage === "You’ve used up your storage in this city."))
      ? rawMessage
      : base.messageKey;
  const extra: Record<string, unknown> = {};
  if (typeof err === "object" && err !== null) {
    if ("conflict" in err) extra.conflict = (err as { readonly conflict?: unknown }).conflict;
    if ("stale" in err) extra.stale = (err as { readonly stale?: unknown }).stale;
  }
  if (serviceFailure.word !== undefined && serviceFailure.word !== "") {
    extra.word = serviceFailure.word;
  }
  const error: ActionError = Object.assign(
    {
      ...base,
      code,
      retryable,
      messageKey,
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
    extra,
  );
  return { ok: false, error };
}

function resolveEventTarget(snap: EventsSnap, codes: ReadonlyMap<string, string>, target: string): Ev | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const direct = snap.world.get(trimmed);
  if (direct) return direct;
  const bySlug = resolveRecordSlug(
    trimmed,
    snap.world.values(),
    (e) => e.id,
    (e) => e.title,
    codes,
  );
  if (bySlug) return bySlug;
  const byKey = [...snap.world.values()].filter((e) => e.key === trimmed);
  return byKey.length === 1 ? byKey[0] : undefined;
}

function notFoundEvent(field = "event"): ErrOutcome {
  return {
    ok: false,
    error: {
      code: "not_found",
      field,
      retryable: false,
      messageKey: "Event not found",
      nextStep: "Run events.list to inspect event short codes, slugs, and IDs.",
    },
  };
}

function personNotFound(): ErrOutcome {
  return {
    ok: false,
    error: {
      code: "not_found",
      field: "who",
      retryable: false,
      messageKey: "This person isn’t on the list.",
      nextStep: "Pass a DID (did:...) or claimed @handle listed by events.guests.",
    },
  };
}

function failWithNextStep(out: ErrOutcome, nextStep: string): ErrOutcome {
  return { ok: false, error: { ...out.error, nextStep: out.error.nextStep ?? nextStep } };
}

function serializeCounts(counts: AttendanceCounts) {
  return {
    approved: counts.approved,
    checked: counts.checked,
    walkIn: counts.walkIn,
    pending: counts.pending,
    rejected: counts.rejected,
    ...(counts.rate !== null ? { rate: counts.rate } : {}),
  };
}

function serializeSummary(e: Ev, codes: ReadonlyMap<string, string>, now: number, snap: EventsSnap) {
  return {
    ...(snap.city && ofCity(e, snap.city) ? eventByline(e) : {}),
    ...eventIdentity(e.id, e.title, codes),
    title: e.title,
    start: e.start,
    ...(e.end !== null ? { end: e.end } : {}),
    tz: e.tz,
    place: e.place,
    scope: e.scope,
    state: e.state,
    phase: phaseOf(e, now),
    review: e.review,
    hosts: e.hosts,
    tags: e.tags,
    going: e.going.size,
    ...(e.cap !== null ? { cap: e.cap } : {}),
    approve: e.approve,
    checkin: e.checkin,
    ...(e.kind === "season" ? { kind: "season" as const } : {}),
    ...(e.season ? { season: e.season } : {}),
    ...(e.space ? { space: e.space } : {}),
    pending: e.pending,
  };
}

function resolvePersonRef(raw: string, snap: EventsSnap, handles: ReadonlyMap<string, string>, e?: Ev): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (trimmed.startsWith("did:")) return resolveCityDid(snap.city, trimmed);
  const byHandle = new Map<string, string>();
  for (const [did, h] of handles) {
    const clean = h.trim().replace(/^@+/, "").toLowerCase();
    if (clean !== "") byHandle.set(clean, did);
  }
  const candidates = new Set<string>(handles.keys());
  if (snap.city) for (const m of snap.city.members) candidates.add(m);
  if (e) {
    candidates.add(e.host);
    for (const h of e.hosts) if (h.startsWith("did:")) candidates.add(h);
    for (const who of e.people.keys()) candidates.add(who);
  }
  const slugged = resolvePersonSlug(trimmed, candidates, {
    handleOf: (did) => handles.get(did),
    didOfHandle: (h) => byHandle.get(h),
  });
  if (slugged) return slugged;
  return byHandle.get(trimmed.replace(/^@+/, "").toLowerCase());
}

async function resolveMaybePeople(
  list: readonly string[] | undefined,
  snap: EventsSnap,
  ops: EventsCommandOps,
  e?: Ev,
): Promise<string[] | undefined> {
  if (list === undefined) return undefined;
  const needsLookup = list.some((x) => !x.trim().startsWith("did:"));
  const handles = needsLookup ? await ops.handles() : new Map<string, string>();
  return list.map((raw) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith("did:")) return resolveCityDid(snap.city, trimmed);
    return resolvePersonRef(trimmed, snap, handles, e) ?? trimmed;
  });
}

async function runGuestBatch(
  whos: readonly string[],
  snap: EventsSnap,
  now: number,
  ops: EventsCommandOps,
  e: Ev,
  runResolved: (resolved: readonly string[]) => Promise<BatchGuestsOutcome>,
): Promise<BatchGuestsOutcome> {
  const needsLookup = whos.some((raw) => !raw.trim().startsWith("did:"));
  const handles = needsLookup ? await ops.handles() : new Map<string, string>();
  const view = publicEventOf(snap, eventKeyOf(e), now);
  if (!view?.access.canManageGuests || e.archived === true) {
    return runResolved(whos);
  }
  const seen = new Set<string>();
  const entries: { readonly raw: string; readonly did?: string; readonly invalid?: boolean }[] = [];
  const resolved: string[] = [];
  for (const raw of whos) {
    const trimmed = raw.trim();
    if (trimmed === "") {
      if (seen.has(raw)) continue;
      seen.add(raw);
      entries.push({ raw, invalid: true });
      continue;
    }
    const did = resolvePersonRef(trimmed, snap, handles, e);
    const key = did ?? raw;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(did !== undefined ? { raw, did } : { raw });
    if (did !== undefined) resolved.push(did);
  }
  const batchOut = resolved.length > 0 ? await runResolved(resolved) : { items: [] };
  const byWho = new Map(batchOut.items.map((item) => [item.who, item]));
  const items: BatchPersonResult[] = [];
  for (const entry of entries) {
    if (entry.invalid) {
      items.push({
        who: entry.raw,
        status: "failed",
        error: {
          code: "invalid",
          field: "whos",
          retryable: false,
          messageKey: "This ID isn’t valid.",
          nextStep: "Pass a DID (did:...) or claimed @handle listed by events.guests.",
        },
      });
    } else if (entry.did !== undefined) {
      const hit = byWho.get(entry.did);
      if (hit) items.push(hit);
    } else {
      items.push({
        who: entry.raw,
        status: "failed",
        error: {
          code: "not_found",
          field: "whos",
          retryable: false,
          messageKey: "This person isn’t on the list.",
          nextStep: "Pass a DID (did:...) or claimed @handle listed by events.guests.",
        },
      });
    }
  }
  return { items };
}

type FieldInput = Pick<EvFields, "contributor" | "agent" | "clearContributions"> & {
  readonly title?: string;
  readonly start?: number;
  readonly end?: number;
  readonly tz?: string;
  readonly place?: string;
  readonly about?: string;
  readonly link?: string;
  readonly allDay?: boolean;
  readonly live?: boolean;
  readonly series?: string;
  readonly space?: string;
  readonly hosts?: readonly string[];
  readonly scope?: Scope;
  readonly agenda?: EvFields["agenda"];
  readonly cover?: string;
  readonly tint?: string;
  readonly motif?: string;
  readonly crew?: readonly string[];
  readonly mods?: readonly string[];
  readonly guests?: readonly string[];
  readonly plan?: number;
  readonly clearPlan?: boolean;
  readonly cap?: number;
  readonly approve?: boolean;
  readonly checkin?: CheckinMode;
  readonly checkinCode?: string;
  readonly tags?: readonly string[];
  readonly kind?: "season" | "";
  readonly season?: string;
};

async function resolveEvFields(
  input: FieldInput,
  snap: EventsSnap,
  codes: ReadonlyMap<string, string>,
  ops: EventsCommandOps,
  e?: Ev,
): Promise<EvFields> {
  const hosts = await resolveMaybePeople(input.hosts, snap, ops, e);
  const crew = await resolveMaybePeople(input.crew, snap, ops, e);
  const mods = await resolveMaybePeople(input.mods, snap, ops, e);
  const guests = await resolveMaybePeople(input.guests, snap, ops, e);
  let agenda = input.agenda;
  if (input.agenda?.some((a) => a.by !== undefined && a.by.trim() !== "")) {
    const needsLookup = input.agenda.some((a) => {
      const by = a.by?.trim() ?? "";
      return by !== "" && !by.startsWith("did:");
    });
    const handles = needsLookup ? await ops.handles() : new Map<string, string>();
    agenda = input.agenda.map((a) => {
      if (a.by === undefined) return a;
      const by = a.by.trim();
      if (by === "") return a;
      const resolved = resolvePersonRef(by, snap, handles, e) ?? by;
      return resolved === a.by ? a : { ...a, by: resolved };
    });
  }
  const season =
    input.season !== undefined && input.season !== "" ? (resolveEventTarget(snap, codes, input.season)?.id ?? input.season) : input.season;
  return {
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.cap !== undefined ? { cap: input.cap } : {}),
    ...(input.start !== undefined ? { start: input.start } : {}),
    ...(input.end !== undefined ? { end: input.end } : {}),
    ...(input.tz !== undefined ? { tz: input.tz } : {}),
    ...(input.place !== undefined ? { place: input.place } : {}),
    ...(input.about !== undefined ? { about: input.about } : {}),
    ...(input.link !== undefined ? { link: input.link } : {}),
    ...(input.allDay !== undefined ? { allDay: input.allDay } : {}),
    ...(input.live !== undefined ? { live: input.live } : {}),
    ...(input.series !== undefined ? { series: input.series } : {}),
    ...(input.space !== undefined ? { space: input.space } : {}),
    ...(hosts !== undefined ? { hosts } : {}),
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    ...(agenda !== undefined ? { agenda } : {}),
    ...(input.contributor ? { contributor: input.contributor } : {}),
    ...(input.agent ? { agent: input.agent } : {}),
    ...(input.clearContributions ? { clearContributions: true } : {}),
    ...(input.cover !== undefined ? { cover: input.cover } : {}),
    ...(input.tint !== undefined ? { tint: input.tint } : {}),
    ...(input.motif !== undefined ? { motif: input.motif } : {}),
    ...(crew !== undefined ? { crew } : {}),
    ...(mods !== undefined ? { mods } : {}),
    ...(guests !== undefined ? { guests } : {}),
    ...(input.clearPlan === true ? { plan: null } : input.plan !== undefined ? { plan: input.plan } : {}),
    ...(input.approve !== undefined ? { approve: input.approve } : {}),
    ...(input.checkin !== undefined ? { checkin: input.checkin } : {}),
    ...(input.checkinCode !== undefined ? { checkinCode: input.checkinCode } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(season !== undefined ? { season } : {}),
  };
}

type ErrOutcome = Readonly<{ readonly ok: false; readonly error: ActionError }>;

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown>;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: CommandConfirm<NoInfer<A>>;
  readonly nextStep?: NextStepResolver;
  readonly run: (args: NoInfer<A>, env?: CommandEnv) => Promise<ActionOutcome<R>>;
}) {
  return spec;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> }
    ? [A] extends [never]
      ? Record<never, never>
      : A
    : Record<never, never>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export function eventsCommands(ops: EventsCommandOps) {
  const guard = async <T>(nextStep: string, fn: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return fail(err, nextStep);
    }
  };

  const withEvent = <T>(
    event: string,
    nextStep: string,
    fn: (e: Ev, state: EventsStateRead) => Promise<ActionOutcome<T>>,
  ): Promise<ActionOutcome<T>> =>
    guard(nextStep, async () => {
      const state = await ops.readState();
      const e = resolveEventTarget(state.snap, state.codes, event);
      if (!e) return notFoundEvent();
      return fn(e, state);
    });

  const defs = {
    list: cmd({
      doc: "List city or personal events from local state; uses the indexed range query when from and until are given.",
      effect: "read",
      args: s.object({
        from: s.optional(s.doc(s.int(), "Range start timestamp in milliseconds (inclusive)")),
        until: s.optional(s.doc(s.int(), "Range end timestamp in milliseconds (exclusive)")),
        tab: s.optional(s.doc(s.oneOf("city", "mine", "all"), "Filter to city calendar, personal events, or all (default all)")),
        when: s.optional(s.doc(s.oneOf("upcoming", "past", "all"), "Filter by upcoming or past (default all)")),
        query: s.optional(s.doc(s.string(200), "Filter events by title, place or credited speaker name")),
        performer: s.optional(s.doc(s.text(512), "Find events by the speaker’s handle or DID, including a reserved seat")),
        tag: s.optional(s.doc(s.string(40), "Filter events by tag")),
        season: s.optional(s.doc(s.string(256), "Filter events belonging to this Season short code, slug, or ID")),
        includeSeasons: s.optional(s.doc(s.boolean(), "Include Season container records (default false)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(summarySchema),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry events.list.", async () => {
          const { snap, now, codes } = await ops.readState();
          const hasRange = args.from !== undefined && args.until !== undefined;
          const simpleRange =
            hasRange &&
            args.tab === undefined &&
            args.when === undefined &&
            args.query === undefined &&
            args.performer === undefined &&
            args.tag === undefined &&
            args.season === undefined &&
            args.includeSeasons === true;
          const trimmedCursor = args.cursor?.trim() ?? "";
          if (simpleRange && args.limit === undefined && trimmedCursor === "") {
            const ranged = await ops.queryRange(args.from as number, args.until as number);
            return { ok: true, data: { total: ranged.length, items: ranged.map((e) => serializeSummary(e, codes, now, snap)) } };
          }
          let list: readonly Ev[] = hasRange
            ? await ops.queryRange(args.from as number, args.until as number)
            : [...snap.world.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
          if (args.includeSeasons !== true) list = list.filter((e) => e.kind !== "season");
          if (args.from !== undefined && args.until === undefined) list = list.filter((e) => e.start >= (args.from as number));
          else if (args.until !== undefined && args.from === undefined) list = list.filter((e) => e.start < (args.until as number));
          if (args.tab === "city" && snap.city) {
            const c = snap.city;
            list = list.filter((e) => ofCity(e, c));
          } else if (args.tab === "mine") {
            const me = snap.me;
            list = list.filter((e) => me !== "" && (isHost(e, me) || e.people.has(me) || e.crew.includes(me) || e.mods.includes(me)));
          }
          if (args.when === "upcoming") list = list.filter((e) => !isOver(e, now));
          else if (args.when === "past") list = list.filter((e) => isOver(e, now));
          if (args.tag && args.tag.trim() !== "") {
            const wantTag = args.tag.trim().toLowerCase();
            list = list.filter((e) => e.tags.some((t) => t.toLowerCase() === wantTag));
          }
          if (args.season && args.season.trim() !== "") {
            const seasonId = resolveEventTarget(snap, codes, args.season)?.id ?? args.season.trim();
            list = list.filter((e) => e.season === seasonId);
          }
          if (args.performer) {
            const handles = args.performer.startsWith("did:") ? new Map<string, string>() : await ops.handles();
            const did = resolvePersonRef(args.performer, snap, handles);
            const city = snap.city;
            list = did && city ? list.filter((e) => ofCity(e, city) && creatorMatches(eventByline(e).performer, did, city)) : [];
          }
          if (args.query && args.query.trim() !== "") {
            const needle = args.query.trim().toLowerCase();
            list = list.filter(
              (e) =>
                e.title.toLowerCase().includes(needle) ||
                e.place.toLowerCase().includes(needle) ||
                (snap.city && ofCity(e, snap.city) && e.agenda.some((x) => x.who.toLowerCase().includes(needle))),
            );
          }
          const total = list.length;
          const page = paginateEventItems(list, args.limit, args.cursor, (e) => e.id);
          return {
            ok: true,
            data: {
              total,
              items: page.items.map((e) => serializeSummary(e, codes, now, snap)),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    show: cmd({
      doc: "Inspect one event by short code, slug, key, or full record ID, including action previews and the host’s receipt.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, record key, or full did~key ID"),
        limit: s.optional(s.doc(s.int(), "Maximum number of host faces to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        slug: s.string(),
        href: s.string(),
        view: s.object({
          role: s.string(),
          phase: s.string(),
          capabilities: s.array(s.string()),
        }),
        ...eventCreditFields,
        hostFaces: s.array(s.object({})),
        feedback: s.optional(interactionFormSchema),
        preview: s.optional(actionPreview),
        receipt: s.optional(creationReceipt),
        space: s.optional(s.object({ id: s.string(), name: s.string(), state: s.string() })),
        counts: s.optional(
          s.object({
            approved: s.int(),
            checked: s.int(),
            walkIn: s.int(),
            pending: s.int(),
            rejected: s.int(),
            rate: s.optional(s.number()),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      errs: { not_found: "Event not found." },
      run: ({ event, limit, cursor }) =>
        withEvent(event, "Run events.list to inspect valid event short codes and IDs.", async (e, { snap, now, codes, forms, closed }) => {
          const view = publicEventOf(snap, eventKeyOf(e), now);
          if (!view) return notFoundEvent();
          const receipt = view.access.canView && receiptFor(view);
          const sp = spaceStatusOf(snap, e.id);
          const facePage = paginateEventItems(hostFaces(e), limit, cursor);
          const base = defaultEventFeedbackDef(e.id);
          const feedback = interactionForm(forms?.get(base.id) ?? base);
          return {
            ok: true,
            data: {
              ...eventIdentity(e.id, e.title, codes),
              view,
              ...(view.access.canView
                ? {
                    ...eventByline(e),
                    feedback: { ...feedback, open: feedback.open && !closed && !e.archived },
                    preview: previews(e, view, snap.me),
                    ...(receipt ? { receipt } : {}),
                  }
                : {}),
              hostFaces: facePage.items,
              ...(sp ? { space: { id: sp.spaceId, name: sp.spaceName, state: sp.standing } } : {}),
              ...(view.access.canManageGuests ? { counts: serializeCounts(attendanceCounts(e)) } : {}),
              ...(facePage.nextCursor !== undefined ? { nextCursor: facePage.nextCursor } : {}),
            },
          };
        }),
    }),
    seasons: cmd({
      doc: "List active Seasons in this city from local state, optionally including each Season's events.",
      effect: "read",
      args: s.object({
        includeEvents: s.optional(s.doc(s.boolean(), "Include the events belonging to each Season")),
        limit: s.optional(s.doc(s.int(), "Maximum number of Seasons to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        seasons: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            slug: s.string(),
            title: s.string(),
            start: s.int(),
            end: s.optional(s.int()),
            tz: s.string(),
            eventCount: s.int(),
            events: s.optional(s.array(summarySchema)),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry events.seasons.", async () => {
          const { snap, now, codes } = await ops.readState();
          const list = seasonsOf(snap);
          const page = paginateEventItems(list, args.limit, args.cursor, (season) => season.id);
          return {
            ok: true,
            data: {
              total: list.length,
              seasons: page.items.map((season) => {
                const members = eventsIn(snap, season.id);
                return {
                  id: season.id,
                  code: codes.get(season.id) ?? shortCodeOfId(season.id, codes),
                  slug: recordSlug(season.id, season.title, codes),
                  title: season.title,
                  start: season.start,
                  ...(season.end !== null ? { end: season.end } : {}),
                  tz: season.tz,
                  eventCount: members.length,
                  ...(args.includeEvents === true ? { events: members.map((m) => serializeSummary(m, codes, now, snap)) } : {}),
                };
              }),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    venueOptions: cmd({
      doc: "Find up to 20 local venues by name, address, time and group size.",
      effect: "read",
      args: venueOptionsArgs,
      ret: venueOptionsResult,
      run: (args) =>
        guard("Check local device storage and retry events.venueOptions.", async () => {
          const board = await ops.readVenues?.();
          const query = args.start !== undefined && args.end === undefined ? { ...args, end: effectiveSpaceEnd(args.start) } : args;
          return { ok: true, data: board ? venueOptions(board, query) : { items: [] } };
        }),
    }),
    spaces: cmd({
      doc: "List city spaces and active space hold counts known locally.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of spaces to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        spaces: s.array(
          s.object({
            id: s.string(),
            name: s.string(),
            rule: s.string(),
            holds: s.int(),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry events.spaces.", async () => {
          const { snap } = await ops.readState();
          const holds = snap.city?.spaceHolds ?? [];
          const allSpaces = (snap.city?.spaces ?? []).map((sp) => ({
            id: sp.id,
            name: sp.name,
            rule: sp.rule,
            holds: holds.filter((h) => h.space === sp.id && h.standing !== "no").length,
          }));
          const page = paginateEventItems(allSpaces, args.limit, args.cursor, (sp) => sp.id);
          return {
            ok: true,
            data: {
              spaces: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    guests: cmd({
      doc: "List guest attendance counts and guest rows for an event (hosts only).",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        filter: s.optional(s.doc(s.oneOf("all", "checked", "going", "pending", "walkin"), "Attendance filter")),
        query: s.optional(s.doc(s.string(200), "Search guests by DID or handle")),
        limit: s.optional(s.doc(s.int(), "Page size (1..200)")),
        cursor: s.optional(s.doc(s.string(1600), "Pagination cursor")),
      }),
      ret: s.object({
        counts: s.object({
          approved: s.int(),
          checked: s.int(),
          walkIn: s.int(),
          pending: s.int(),
          rejected: s.int(),
          rate: s.optional(s.number()),
        }),
        recent: s.object({
          items: s.array(
            s.object({
              who: s.string(),
              displayName: s.string(),
              status: s.oneOf("checked", "going", "pending", "rejected"),
              method: s.optional(s.oneOf("scan", "self", "manual")),
              checkedAt: s.optional(s.int()),
            }),
          ),
          nextCursor: s.optional(s.string()),
        }),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        withEvent(args.event, "Verify host permissions and event ID via events.list, then retry.", async (e, { snap }) => {
          const handles = await ops.handles();
          const out = attendanceOf(
            snap,
            {
              key: eventKeyOf(e),
              ...(args.filter !== undefined ? { filter: args.filter } : {}),
              ...(args.query !== undefined ? { query: args.query } : {}),
              ...(args.limit !== undefined || args.cursor !== undefined
                ? {
                    page: {
                      ...(args.limit !== undefined ? { limit: args.limit } : {}),
                      ...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
                    },
                  }
                : {}),
            },
            (who) => handles.get(who) ?? who,
          );
          if (!out.ok) return failWithNextStep(out, "Verify host permissions and filter parameters, then retry events.guests.");
          return {
            ok: true,
            data: {
              counts: serializeCounts(out.data.counts),
              recent: out.data.recent,
              ...(out.data.recent.nextCursor !== undefined ? { nextCursor: out.data.recent.nextCursor } : {}),
            },
          };
        }),
    }),
    exportGuests: cmd({
      doc: "Export structured guest rows and a pure CSV string for an event (hosts only, headless without UI locale).",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        limit: s.optional(s.doc(s.int(), "Maximum number of guest rows to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        eventId: s.string(),
        code: s.string(),
        filename: s.string(),
        csv: s.string(),
        guests: s.array(
          s.object({
            who: s.string(),
            name: s.string(),
            shortId: s.string(),
            status: s.string(),
            joinAt: s.optional(s.int()),
            okAt: s.optional(s.int()),
            checkAt: s.optional(s.int()),
            method: s.optional(s.string()),
            source: s.optional(s.oneOf("self", "host", "door")),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "Event not found.",
        forbidden: "Only hosts can export the guest list.",
      },
      run: ({ event, limit, cursor }) =>
        withEvent(event, "Verify host permissions and retry events.exportGuests.", async (e, { snap, codes }) => {
          const handles = await ops.handles();
          const out = exportGuestsData(snap, eventKeyOf(e), (who) => handles.get(who) ?? who);
          if (!out.ok) return failWithNextStep(out, "Sign in as a host or coordinator of this event before exporting guests.");
          const page = paginateEventItems(out.data.guests, limit, cursor, (g) => g.who);
          return {
            ok: true,
            data: {
              eventId: e.id,
              code: codes.get(e.id) ?? shortCodeOfId(e.id, codes),
              filename: out.data.name,
              csv: out.data.text,
              guests: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    create: cmd({
      doc: "Create a new event or Season in this city.",
      effect: "write",
      args: withInteraction(
        s.object({
          title: s.doc(s.text(TITLE_MAX), "Event title"),
          start: s.doc(s.int(), "Start timestamp in milliseconds"),
          ...eventFieldSchemas,
          live: liveField,
          capabilities: s.optional(s.doc(s.array(capabilitySchema, 16), "Up to 16 capabilities to enable for the event")),
        }),
        {
          action: "publish",
          submitLabel: "Publish Event",
          partialWarning: "Event created. Some settings still need attention.",
          receiptRoute: "/events/{slug}",
          receiptLinkLabel: "View Event",
          persistDraft: true,
          sections: eventSections,
          fields: {
            title: { control: "text", maxLength: TITLE_MAX },
            start: { control: "datetime" },
            end: { control: "datetime", after: "start" },
            tz: { control: "timezone" },
            allDay: { control: "boolean" },
            place: {
              control: "place",
              maxLength: 120,
              source: "venueOptions",
              binding: "space",
              search: "places",
              countField: "cap",
              expectedField: "plan",
            },
            ...eventOptions,
            live: liveControl,
            scope: {
              control: "slots",
              defaultChoice: "public",
              label: "Visibility",
              placement: "footer",
              choiceLabels: scopeChoices,
            },
          },
        },
      ),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        slug: s.string(),
        unfinished: s.array(s.string()),
      }),
      run: (args) =>
        guard("Check title, start/end timestamps, and space availability, then retry events.create.", async () => {
          const { snap, codes } = await ops.readState();
          const fields = await resolveEvFields(args, snap, codes, ops);
          const made = await ops.create(fields, args.capabilities);
          const after = await ops.readState();
          const title = after.snap.world.get(made.id)?.title ?? args.title;
          return {
            ok: true,
            data: {
              id: made.id,
              code: after.codes.get(made.id) ?? shortCodeOfId(made.id, after.codes),
              slug: recordSlug(made.id, title, after.codes),
              unfinished: made.unfinished,
            },
          };
        }),
    }),
    copy: cmd({
      doc: "Duplicate an existing event by short code, slug, or ID with optional field overrides.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Source event short code, slug, key, or ID"),
        title: s.optional(s.doc(s.string(120), "Event title, up to 120 characters")),
        start: s.optional(s.doc(s.int(), "Event start as a Unix timestamp in milliseconds")),
        ...eventFieldSchemas,
        live: liveField,
        capabilities: s.optional(s.doc(s.array(capabilitySchema, 16), "Up to 16 capabilities to enable for the event")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        slug: s.string(),
        unfinished: s.array(s.string()),
      }),
      run: (args) =>
        withEvent(args.event, "Check source event via events.list and retry events.copy.", async (e, { snap, codes }) => {
          const fields = await resolveEvFields(args, snap, codes, ops, e);
          const made = await ops.copy(e.id, fields, args.capabilities);
          const after = await ops.readState();
          const title = after.snap.world.get(made.id)?.title ?? args.title ?? e.title;
          return {
            ok: true,
            data: {
              id: made.id,
              code: after.codes.get(made.id) ?? shortCodeOfId(made.id, after.codes),
              slug: recordSlug(made.id, title, after.codes),
              unfinished: made.unfinished,
            },
          };
        }),
    }),
    update: cmd({
      doc: "Edit an existing event's fields by short code, slug, or ID (hosts only).",
      effect: "write",
      args: withInteraction(
        s.object({
          event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
          title: s.optional(s.doc(s.string(120), "Event title, up to 120 characters")),
          start: s.optional(s.doc(s.int(), "Event start as a Unix timestamp in milliseconds")),
          ...eventFieldSchemas,
          clearPlan: s.optional(s.doc(s.boolean(), "Remove the attendance estimate even if plan is set")),
        }),
        {
          action: "save",
          submitLabel: "Submit",
          persistDraft: true,
          waitForLookup: true,
          editFields: ["scope", "approve", "plan", "cap", "checkin"],
          lookup: eventLookup,
          sections: eventSections,
          fields: {
            ...eventOptions,
            plan: { ...eventOptions.plan, clearFlag: "clearPlan" },
            cap: { ...eventOptions.cap, requireWhenSet: true },
            title: { control: "text", maxLength: TITLE_MAX },
            start: { control: "datetime" },
            end: { control: "datetime", after: "start" },
            scope: { control: "slots", label: "Visibility", choiceLabels: scopeChoices },
            tz: { control: "timezone" },
          },
        },
      ),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        updated: s.boolean(),
      }),
      run: (args) =>
        withEvent(
          args.event,
          "Verify host permissions, valid time range, and space conflicts, then retry events.update.",
          async (e, { snap, codes }) => {
            if (Object.hasOwn(args, "live"))
              return fail(new Error("This action isn’t supported yet."), "Use events.saveRules to change live interaction.", {
                code: "invalid",
                field: "live",
              });
            const patch = await resolveEvFields(args, snap, codes, ops, e);
            await ops.edit(e.id, patch);
            return { ok: true, data: { id: e.id, code: codes.get(e.id) ?? shortCodeOfId(e.id, codes), updated: true } };
          },
        ),
    }),
    cancel: cmd({
      doc: "Cancel an event by short code, slug, or ID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        state: s.oneOf("cancelled"),
      }),
      run: ({ event }) =>
        withEvent(event, "Verify host permissions for this event and retry events.cancel.", async (e, { codes }) => {
          await ops.setState(e.id, "cancelled");
          return { ok: true, data: { id: e.id, code: codes.get(e.id) ?? shortCodeOfId(e.id, codes), state: "cancelled" as const } };
        }),
    }),
    setState: cmd({
      doc: "Transition an event's lifecycle state (upcoming, live, ended, cancelled, removed).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        state: s.doc(eventStateSchema, "Target lifecycle state"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        state: s.string(),
      }),
      run: ({ event, state }) =>
        withEvent(event, "Verify host permissions and space conflicts, then retry events.setState.", async (e, { codes }) => {
          await ops.setState(e.id, state);
          return { ok: true, data: { id: e.id, code: codes.get(e.id) ?? shortCodeOfId(e.id, codes), state } };
        }),
    }),
    setHosts: cmd({
      doc: "Set the host list for an event by @handle, DID, or display name.",
      effect: "write",
      args: withInteraction(
        s.object({
          event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
          hosts: s.doc(s.array(s.string(512), 100), "Host @handles, DIDs, or organization display names"),
        }),
        {
          action: "save",
          submitLabel: "Submit",
          lookup: eventLookup,
          fields: { hosts: { control: "people", maxItems: 100, maxLength: 512 } },
        },
      ),
      ret: s.object({
        id: s.string(),
        hosts: s.array(s.string()),
      }),
      run: ({ event, hosts }) =>
        withEvent(event, "Verify host or curator permissions and retry events.setHosts.", async (e, { snap }) => {
          const resolved = (await resolveMaybePeople(hosts, snap, ops, e)) ?? [];
          await ops.setHosts(e.id, resolved);
          const after = await ops.readState();
          return { ok: true, data: { id: e.id, hosts: after.snap.world.get(e.id)?.hosts ?? resolved } };
        }),
    }),
    pickSeason: cmd({
      doc: "Assign an event to a Season (by Season short code, slug, or ID) or clear it with an empty string.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        season: s.doc(s.string(256), "Season short code, slug, or ID, or empty string to remove from Season"),
      }),
      ret: s.object({
        id: s.string(),
        season: s.string(),
      }),
      run: ({ event, season }) =>
        withEvent(event, "List valid Seasons with events.seasons and retry events.pickSeason.", async (e, { snap, codes }) => {
          const trimmed = season.trim();
          const seasonId = trimmed === "" ? "" : (resolveEventTarget(snap, codes, trimmed)?.id ?? trimmed);
          await ops.pickSeason(e.id, seasonId);
          return { ok: true, data: { id: e.id, season: seasonId } };
        }),
    }),
    refreshHost: cmd({
      doc: "Refresh city governance state and check whether the signed-in user currently hosts the event.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        isHost: s.boolean(),
      }),
      run: ({ event }) =>
        withEvent(event, "Check connectivity and event ID via events.list, then retry.", async (e) => {
          const { isHost: isHostNow } = await ops.refreshHost(e.id);
          return { ok: true, data: { id: e.id, isHost: isHostNow } };
        }),
    }),
    join: cmd({
      doc: "Sign up the signed-in user for an event by short code, slug, or ID.",
      effect: "write",
      args: withInteraction(personalSignup, {
        action: "signup",
        selfOnly: true,
        submitLabel: "Confirm Signup",
        approvalSubmitLabel: "Request to Join",
        receiptRoute: "/events/{slug}",
        receiptLinkLabel: "View Event",
        lookup: eventLookup,
        fields: { event: { control: "text", maxLength: 256 } },
      }),
      ret: s.object({
        id: s.string(),
        joined: s.boolean(),
        status: s.optional(s.string()),
      }),
      run: ({ event }) =>
        withEvent(event, "Sign in and verify the event is still open via events.show, then retry events.join.", async (e) => {
          await ops.join(e.id);
          const { snap } = await ops.readState();
          const status = snap.world.get(e.id)?.people.get(snap.me)?.status;
          return { ok: true, data: { id: e.id, joined: true, ...(status ? { status } : {}) } };
        }),
    }),
    leave: cmd({
      doc: "Cancel the signed-in user's sign-up for an event by short code, slug, or ID.",
      effect: "write",
      args: withInteraction(personalSignup, {
        action: "cancel",
        selfOnly: true,
        submitLabel: "Confirm",
        lookup: eventLookup,
        fields: { event: { control: "text", maxLength: 256 } },
      }),
      ret: s.object({
        id: s.string(),
        left: s.boolean(),
      }),
      run: ({ event }) =>
        withEvent(event, "Check event ID via events.list and retry events.leave.", async (e) => {
          await ops.leave(e.id);
          return { ok: true, data: { id: e.id, left: true } };
        }),
    }),
    decide: cmd({
      doc: "Approve or decline one or more guests by @handle or DID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        whos: s.doc(s.array(s.string(), 200), "Guest @handles, u-codes, or DIDs"),
        decision: s.doc(s.oneOf("approve", "decline"), "Decision to apply"),
        reason: s.optional(s.doc(s.string(), "Optional decline reason shown to guest")),
        uncheck: s.optional(s.doc(s.boolean(), "When declining, undo check-in first if already checked in")),
      }),
      ret: batchResultSchema,
      run: (args) =>
        withEvent(args.event, "Verify host permissions and guest list via events.guests, then retry.", async (e, { snap, now }) => {
          const callDecide = (whos: readonly string[]) =>
            ops.decide({
              eventId: e.id,
              whos,
              decision: args.decision,
              ...(args.reason !== undefined ? { reason: args.reason } : {}),
              ...(args.uncheck !== undefined ? { uncheck: args.uncheck } : {}),
            });
          if (args.decision === "approve" && (args.reason !== undefined || args.uncheck !== undefined)) {
            return { ok: true, data: await callDecide(args.whos) };
          }
          return { ok: true, data: await runGuestBatch(args.whos, snap, now, ops, e, callDecide) };
        }),
    }),
    checkin: cmd({
      doc: "Check in a guest by @handle or DID, optionally verifying a scanned ticket code or adding a walk-in (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        who: s.doc(s.text(512), "Guest @handle, u-code, or DID"),
        ticketCode: s.optional(s.doc(s.string(4096), "Optional scanned os:ticket:... string to verify")),
        approve: s.optional(s.doc(s.boolean(), "Also approve a pending signup while checking in")),
        addWalkin: s.optional(s.doc(s.boolean(), "Add a walk-in guest before checking in")),
      }),
      ret: s.object({
        id: s.string(),
        who: s.string(),
        checkedIn: s.boolean(),
      }),
      run: (args) =>
        withEvent(args.event, "Verify host permissions, guest status, and ticket code, then retry events.checkin.", async (e, { snap }) => {
          const handles = args.who.trim().startsWith("did:") ? new Map<string, string>() : await ops.handles();
          const did = resolvePersonRef(args.who, snap, handles, e);
          if (!did) return personNotFound();
          await ops.checkin(e.id, did, {
            ...(args.ticketCode !== undefined ? { ticketCode: args.ticketCode } : {}),
            ...(args.approve !== undefined ? { approve: args.approve } : {}),
            ...(args.addWalkin !== undefined ? { addWalkin: args.addWalkin } : {}),
          });
          return { ok: true, data: { id: e.id, who: did, checkedIn: true } };
        }),
    }),
    selfCheckin: cmd({
      doc: "Check yourself in to an event using its venue self check-in code.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        code: s.doc(s.text(128), "Venue self check-in QR code"),
      }),
      ret: s.object({
        id: s.string(),
        checkedIn: s.boolean(),
      }),
      run: ({ event, code }) =>
        withEvent(event, "Verify the venue check-in code and your signup status via events.show, then retry.", async (e) => {
          await ops.selfCheckin(e.id, code);
          return { ok: true, data: { id: e.id, checkedIn: true } };
        }),
    }),
    checkinMany: cmd({
      doc: "Batch check in multiple approved guests by @handle or DID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        whos: s.doc(s.array(s.string(), 200), "Guest @handles, u-codes, or DIDs"),
      }),
      ret: batchResultSchema,
      run: ({ event, whos }) =>
        withEvent(event, "Verify host permissions and guest list via events.guests, then retry.", async (e, { snap, now }) => ({
          ok: true,
          data: await runGuestBatch(whos, snap, now, ops, e, (resolved) => ops.checkinMany(e.id, resolved)),
        })),
    }),
    uncheck: cmd({
      doc: "Undo check-in for one guest by @handle or DID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        who: s.doc(s.text(512), "Guest @handle, u-code, or DID"),
      }),
      ret: s.object({
        id: s.string(),
        who: s.string(),
        unchecked: s.boolean(),
      }),
      run: ({ event, who }) =>
        withEvent(event, "Verify host permissions and guest status via events.guests, then retry.", async (e, { snap, now }) => {
          const handles = who.trim().startsWith("did:") ? new Map<string, string>() : await ops.handles();
          const did = resolvePersonRef(who, snap, handles, e);
          const view = publicEventOf(snap, eventKeyOf(e), now);
          if (!did || (view?.access.canManageGuests && !e.people.has(did))) return personNotFound();
          await ops.uncheck(e.id, did);
          return { ok: true, data: { id: e.id, who: did, unchecked: true } };
        }),
    }),
    uncheckMany: cmd({
      doc: "Batch undo check-in for multiple checked-in guests by @handle or DID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        whos: s.doc(s.array(s.string(), 200), "Guest @handles, u-codes, or DIDs"),
      }),
      ret: batchResultSchema,
      run: ({ event, whos }) =>
        withEvent(event, "Verify host permissions and guest list via events.guests, then retry.", async (e, { snap, now }) => ({
          ok: true,
          data: await runGuestBatch(whos, snap, now, ops, e, (resolved) => ops.uncheckMany(e.id, resolved)),
        })),
    }),
    ticket: cmd({
      doc: "Mint a short-lived signed check-in ticket QR payload for the signed-in user.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
      }),
      run: ({ event }) =>
        withEvent(event, "Sign in before minting an event check-in ticket.", async (e) => ({
          ok: true,
          data: { id: e.id, code: await ops.ticket(e.id) },
        })),
    }),
    readTicket: cmd({
      doc: "Verify a scanned event check-in ticket string for an event.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        code: s.doc(s.string(4096), "Scanned os:ticket:... string"),
      }),
      ret: s.object({
        valid: s.boolean(),
        who: s.string(),
        why: s.string(),
        code: s.string(),
      }),
      run: ({ event, code }) =>
        withEvent(event, "Scan a live check-in ticket QR code and retry events.readTicket.", async (e) => ({
          ok: true,
          data: await ops.readTicket(e.id, code),
        })),
    }),
    uploadCover: cmd({
      doc: "Store cover image bytes (Uint8Array) and optionally attach the cover CID to an event.",
      effect: "write",
      args: withInteraction(
        s.object({
          event: s.optional(s.doc(s.text(256), "Optional event short code, slug, key, or ID to update immediately")),
          name: s.doc(s.text(256), "Image filename"),
          type: s.doc(s.text(128), "Image MIME type (image/*)"),
          bytes: s.doc(s.bytes(10_000_000), "Raw image bytes"),
        }),
        {
          action: "upload",
          submitLabel: "Upload Image",
          lookup: eventLookup,
          fields: { bytes: { control: "file", typeField: "type", nameField: "name", accept: "image/*", maxBytes: 10_000_000 } },
        },
      ),
      ret: s.object({
        cid: s.string(),
        eventId: s.optional(s.string()),
      }),
      run: ({ event, name, type, bytes }) =>
        guard("Pass an image/* MIME type and verify host permissions, then retry events.uploadCover.", async () => {
          let eventId: string | null = null;
          if (event !== undefined && event.trim() !== "") {
            const { snap, codes } = await ops.readState();
            const e = resolveEventTarget(snap, codes, event);
            if (!e) return notFoundEvent();
            eventId = e.id;
          }
          const cid = await ops.uploadCover(eventId, { name, type, bytes });
          return { ok: true, data: { cid, ...(eventId !== null ? { eventId } : {}) } };
        }),
    }),
    covers: cmd({
      doc: "List public image materials attached to an event that can be picked as its cover.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        limit: s.optional(s.doc(s.int(), "Maximum number of cover items to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        items: s.array(s.object({ id: s.string(), type: s.string(), title: s.string() })),
        nextCursor: s.optional(s.string()),
      }),
      run: ({ event, limit, cursor }) =>
        withEvent(event, "Verify event ID via events.list and retry events.covers.", async (e) => {
          const page = paginateEventItems(await ops.covers(e.id), limit, cursor, (item) => item.id);
          return {
            ok: true,
            data: {
              items: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    linkCard: cmd({
      doc: "Fetch OpenGraph link preview metadata for a URL via the city link service.",
      effect: "read",
      args: s.object({
        url: s.doc(s.text(2000), "HTTP(S) URL to preview"),
      }),
      ret: s.object({
        title: s.string(),
        image: s.string(),
        site: s.string(),
      }),
      run: ({ url }) =>
        guard("Ensure the city link service is enabled and the URL is reachable, then retry.", async () => ({
          ok: true,
          data: await ops.linkCard(url),
        })),
    }),
    places: cmd({
      doc: "Search place suggestions via the city geo service.",
      effect: "read",
      args: s.object({
        query: s.doc(s.string(120), "Place search query"),
        lang: s.optional(s.doc(s.string(16), "Preferred language code (en, de, fr)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of place suggestions to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        items: s.array(s.object({ label: s.string(), place: s.string() })),
        nextCursor: s.optional(s.string()),
      }),
      run: ({ query, lang, limit, cursor }) =>
        guard("Ensure the city geo service is enabled and retry events.places.", async () => {
          const page = paginateEventItems(await ops.places(query, lang ?? "en"), limit, cursor);
          return {
            ok: true,
            data: {
              items: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    importFrom: cmd({
      doc: "Import events from an external Social Layer group URL into this city.",
      effect: "write",
      args: s.object({
        source: s.doc(s.oneOf("sola", "luma"), "External calendar source"),
        url: s.doc(s.text(500), "External group URL or slug"),
      }),
      ret: s.object({
        imported: s.array(s.string()),
      }),
      run: ({ source, url }) =>
        guard("Check that the Social Layer service is enabled and pass a valid group link.", async () => ({
          ok: true,
          data: { imported: await ops.importFrom(source, url) },
        })),
    }),
    setCapability: cmd({
      doc: "Enable or disable a modular capability (such as live, archive, poap) on an event (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        capability: s.doc(capabilitySchema, "Capability identifier"),
        enabled: s.doc(s.boolean(), "True to enable, false to disable"),
      }),
      ret: s.object({
        id: s.string(),
        capability: capabilitySchema,
        enabled: s.boolean(),
      }),
      run: ({ event, capability, enabled }) =>
        withEvent(event, "Verify host permissions and retry events.setCapability.", async (e) => {
          const res = await ops.setCapability(e.id, capability, enabled);
          if (!res.ok) return failWithNextStep(res, "Verify host permissions and capability ID, then retry events.setCapability.");
          return { ok: true, data: { id: e.id, capability, enabled } };
        }),
    }),
    saveRules: cmd({
      doc: "Update host rules for an event (approval required, planned capacity, check-in mode, live toggle).",
      effect: "write",
      args: withInteraction(
        s.object({
          event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
          approve: s.optional(s.doc(s.boolean(), "Require host approval for sign-ups")),
          plan: s.optional(s.doc(s.int(), "Expected attendance (1..999999)")),
          clearPlan: s.optional(s.doc(s.boolean(), "Clear expected attendance")),
          checkin: s.optional(s.doc(checkinModeSchema, "Check-in mode (off, self, host)")),
          live: s.optional(s.doc(s.boolean(), "Toggle live stream capability")),
        }),
        {
          action: "save",
          submitLabel: "Submit",
          persistDraft: true,
          waitForLookup: true,
          editFields: ["approve", "plan", "checkin", "live"],
          lookup: eventLookup,
          sections: eventSections,
          fields: { ...registration, plan: { ...registration.plan, clearFlag: "clearPlan" }, live: liveControl },
        },
      ),
      ret: s.object({
        id: s.string(),
        saved: s.boolean(),
      }),
      run: (args) =>
        withEvent(args.event, "Verify host permissions and retry events.saveRules.", async (e) => {
          const patch = {
            ...(args.approve !== undefined ? { approve: args.approve } : {}),
            ...(args.clearPlan === true ? { plan: null } : args.plan !== undefined ? { plan: args.plan } : {}),
            ...(args.checkin !== undefined ? { checkin: args.checkin } : {}),
            ...(args.live !== undefined ? { live: args.live } : {}),
          };
          const res = await ops.saveRules(e.id, patch);
          if (!res.ok)
            return failWithNextStep(res, "Verify host permissions and rule bounds (plan 1..999999), then retry events.saveRules.");
          return { ok: true, data: { id: e.id, saved: true } };
        }),
    }),
    setPref: cmd({
      doc: "Save a local events view preference on this device.",
      effect: "write",
      args: s.object({
        key: s.doc(s.text(64), "Preference key"),
        value: s.doc(s.string(256), "Preference value"),
      }),
      ret: s.object({ key: s.string(), value: s.string() }),
      run: ({ key, value }) =>
        guard("Check local device storage and retry events.setPref.", async () => {
          await ops.setPref(key, value);
          return { ok: true, data: { key, value } };
        }),
    }),
    preview: cmd({
      doc: "Read the published details of one public event by slug before local calendar sync.",
      effect: "read",
      args: s.object({ slug: s.doc(s.text(600), "Public event slug") }),
      ret: previewSchema,
      run: ({ slug }) =>
        guard("Read the event from the local calendar when available.", async () => {
          const result = await ops.preview?.(slug);
          if (!previewSchema.is(result)) return notFoundEvent("slug");
          return { ok: true, data: result };
        }),
    }),
    look: cmd({
      doc: "Mark review or sign-up decision notifications for an event as seen on this device.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({ id: s.string(), seen: s.boolean() }),
      run: ({ event }) =>
        guard("Check local device storage and retry events.look.", async () => {
          const { snap, codes } = await ops.readState();
          const id = resolveEventTarget(snap, codes, event)?.id ?? event;
          await ops.look(id);
          return { ok: true, data: { id, seen: true } };
        }),
    }),
    keepDraft: cmd({
      doc: "Persist or clear a local event draft string on this device.",
      effect: "write",
      args: s.object({
        key: s.doc(s.text(200), "Draft storage key"),
        text: s.doc(s.string(64_000), "Draft JSON/text payload, or empty string to clear"),
      }),
      ret: s.object({ key: s.string(), saved: s.boolean() }),
      run: ({ key, text }) =>
        guard("Check draft key format and size limit, then retry events.keepDraft.", async () => {
          await ops.keepDraft(key, text);
          return { ok: true, data: { key, saved: text !== "" } };
        }),
    }),
    draft: cmd({
      doc: "Read a saved local event draft string from this device.",
      effect: "read",
      args: s.object({
        key: s.doc(s.text(200), "Draft storage key"),
      }),
      ret: s.object({ key: s.string(), text: s.string(64_000) }),
      run: ({ key }) =>
        guard("Check local device storage and retry events.draft.", async () => ({
          ok: true,
          data: { key, text: await ops.draft(key) },
        })),
    }),
    submitForm: cmd({
      doc: "Submit a host application or event feedback form entry.",
      effect: "write",
      args: withInteraction(
        s.object({
          def: s.doc(interactionFormSchema, "Form definition with its ID, scope, target, open status and up to 64 fields"),
          answers: s.doc(s.record(anyValueSchema), "Answers keyed by form field ID"),
          key: s.optional(s.doc(s.string(256), "Record key for this submission")),
          ref: s.optional(s.doc(s.string(256), "Related record reference to include with the submission")),
        }),
        {
          action: "save",
          submitLabel: "Submit",
          lookup: { ...eventLookup, field: "def", form: "feedback" },
          fields: { answers: { control: "form", definitionField: "def" } },
        },
      ),
      ret: s.object({ id: s.string(), key: s.string() }),
      run: (args) =>
        guard("Sign in and verify all required form answers before retrying events.submitForm.", async () => ({
          ok: true,
          data: await ops.submitForm({
            def: args.def,
            answers: args.answers,
            ...(args.key !== undefined ? { key: args.key } : {}),
            ...(args.ref !== undefined ? { ref: args.ref } : {}),
          }),
        })),
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type EventsCommands = ReturnType<typeof eventsCommands>;
