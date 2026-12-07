import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  CAPABILITY_IDS,
  type CapabilityId,
  defineCommands,
  FORM_FIELD_KINDS,
  FORM_SCOPES,
  recordSlug,
  resolvePersonSlug,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import { exportGuestsData, type GuestExportRow } from "./guests.ts";
import { eventsIn, hostFaces, isHost, isOver, ofCity, phaseOf, seasonsOf } from "./helpers.ts";
import type {
  AttendanceView,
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
import { attendanceCounts, attendanceOf, eventKeyOf, publicEventOf, spaceStatusOf } from "./select.ts";

interface EventSummaryItem {
  readonly id: string;
  readonly code: string;
  readonly slug: string;
  readonly title: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly place: string;
  readonly scope: Scope;
  readonly state: string;
  readonly phase: string;
  readonly review: string;
  readonly hosts: readonly string[];
  readonly tags: readonly string[];
  readonly going: number;
  readonly cap: number | null;
  readonly approve: boolean;
  readonly checkin: CheckinMode;
  readonly kind?: "season";
  readonly season?: string;
  readonly space?: string;
  readonly pending: boolean;
}

interface EventsListOutput {
  readonly total: number;
  readonly items: readonly EventSummaryItem[];
}

interface EventShowOutput {
  readonly id: string;
  readonly code: string;
  readonly slug: string;
  readonly view: PublicEventView;
  readonly hostFaces: readonly ({ readonly who: string } | { readonly name: string; readonly image: string; readonly url: string })[];
  readonly space?: { readonly id: string; readonly name: string; readonly state: string };
  readonly counts?: {
    readonly approved: number;
    readonly checked: number;
    readonly walkIn: number;
    readonly pending: number;
    readonly rejected: number;
    readonly rate: number | null;
  };
}

interface EventSeasonsOutput {
  readonly total: number;
  readonly seasons: readonly {
    readonly id: string;
    readonly code: string;
    readonly slug: string;
    readonly title: string;
    readonly start: number;
    readonly end: number | null;
    readonly tz: string;
    readonly eventCount: number;
    readonly events?: readonly EventSummaryItem[];
  }[];
}

interface EventSpacesOutput {
  readonly spaces: readonly {
    readonly id: string;
    readonly name: string;
    readonly rule: string;
    readonly holds: number;
  }[];
}

interface ExportGuestsCommandOutput {
  readonly eventId: string;
  readonly code: string;
  readonly filename: string;
  readonly csv: string;
  readonly guests: readonly GuestExportRow[];
}

interface EventsStateRead {
  readonly snap: EventsSnap;
  readonly now: number;
  readonly codes: ReadonlyMap<string, string>;
}

interface EventsCommandOps {
  readState(): Promise<EventsStateRead>;
  queryRange(from: number, until: number, limit?: number): Promise<readonly Ev[]>;
  handles(): Promise<ReadonlyMap<string, string>>;
  setPref(key: string, value: string): Promise<void>;
  look(eventId: string): Promise<void>;
  create(fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
  copy(eventId: string, fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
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
  setCapability(eventId: string, capability: CapabilityId, enabled: boolean): Promise<ActionOutcome>;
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
const formFieldSchema = s.object({
  id: s.text(64),
  kind: s.oneOf(...FORM_FIELD_KINDS),
  label: s.text(200),
  required: s.optional(s.boolean()),
  placeholder: s.optional(s.string(200)),
  options: s.optional(s.array(s.string(100), 32)),
  maxLength: s.optional(s.int()),
});

const agendaPartSchema = s.object({
  at: s.doc(s.int(), "Agenda item timestamp in milliseconds"),
  title: s.doc(s.string(120), "Agenda item title"),
  who: s.doc(s.string(80), "Speaker name or DID"),
  by: s.optional(s.string(256)),
  use: s.optional(s.string(64)),
});

const summarySchema = s.object({
  id: s.string(),
  code: s.string(),
  slug: s.string(),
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

interface EventsCommandArgs {
  readonly list: {
    readonly from?: number;
    readonly until?: number;
    readonly tab?: "city" | "mine" | "all";
    readonly when?: "upcoming" | "past" | "all";
    readonly query?: string;
    readonly tag?: string;
    readonly season?: string;
    readonly includeSeasons?: boolean;
    readonly limit?: number;
  };
  readonly show: { readonly event: string };
  readonly seasons: { readonly includeEvents?: boolean };
  readonly spaces: Readonly<Record<string, never>>;
  readonly guests: {
    readonly event: string;
    readonly filter?: "all" | "checked" | "going" | "pending" | "walkin";
    readonly query?: string;
    readonly limit?: number;
    readonly cursor?: string;
  };
  readonly exportGuests: { readonly event: string };
  readonly create: {
    readonly title: string;
    readonly start: number;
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
    readonly agenda?: readonly {
      readonly at: number;
      readonly title: string;
      readonly who: string;
      readonly by?: string;
      readonly use?: string;
    }[];
    readonly cover?: string;
    readonly tint?: string;
    readonly motif?: string;
    readonly crew?: readonly string[];
    readonly mods?: readonly string[];
    readonly guests?: readonly string[];
    readonly plan?: number;
    readonly approve?: boolean;
    readonly checkin?: CheckinMode;
    readonly checkinCode?: string;
    readonly tags?: readonly string[];
    readonly kind?: "season" | "";
    readonly season?: string;
    readonly capabilities?: readonly CapabilityId[];
  };
  readonly copy: {
    readonly event: string;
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
    readonly agenda?: readonly {
      readonly at: number;
      readonly title: string;
      readonly who: string;
      readonly by?: string;
      readonly use?: string;
    }[];
    readonly cover?: string;
    readonly tint?: string;
    readonly motif?: string;
    readonly crew?: readonly string[];
    readonly mods?: readonly string[];
    readonly guests?: readonly string[];
    readonly plan?: number;
    readonly approve?: boolean;
    readonly checkin?: CheckinMode;
    readonly checkinCode?: string;
    readonly tags?: readonly string[];
    readonly kind?: "season" | "";
    readonly season?: string;
    readonly capabilities?: readonly CapabilityId[];
  };
  readonly update: {
    readonly event: string;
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
    readonly agenda?: readonly {
      readonly at: number;
      readonly title: string;
      readonly who: string;
      readonly by?: string;
      readonly use?: string;
    }[];
    readonly cover?: string;
    readonly tint?: string;
    readonly motif?: string;
    readonly crew?: readonly string[];
    readonly mods?: readonly string[];
    readonly guests?: readonly string[];
    readonly plan?: number;
    readonly clearPlan?: boolean;
    readonly approve?: boolean;
    readonly checkin?: CheckinMode;
    readonly checkinCode?: string;
    readonly tags?: readonly string[];
    readonly kind?: "season" | "";
    readonly season?: string;
  };
  readonly cancel: { readonly event: string };
  readonly setState: { readonly event: string; readonly state: "upcoming" | "live" | "ended" | "cancelled" | "removed" };
  readonly setHosts: { readonly event: string; readonly hosts: readonly string[] };
  readonly pickSeason: { readonly event: string; readonly season: string };
  readonly refreshHost: { readonly event: string };
  readonly join: { readonly event: string };
  readonly leave: { readonly event: string };
  readonly decide: {
    readonly event: string;
    readonly whos: readonly string[];
    readonly decision: "approve" | "decline";
    readonly reason?: string;
    readonly uncheck?: boolean;
  };
  readonly checkin: {
    readonly event: string;
    readonly who: string;
    readonly ticketCode?: string;
    readonly approve?: boolean;
    readonly addWalkin?: boolean;
  };
  readonly selfCheckin: { readonly event: string; readonly code: string };
  readonly checkinMany: { readonly event: string; readonly whos: readonly string[] };
  readonly uncheck: { readonly event: string; readonly who: string };
  readonly uncheckMany: { readonly event: string; readonly whos: readonly string[] };
  readonly ticket: { readonly event: string };
  readonly readTicket: { readonly event: string; readonly code: string };
  readonly uploadCover: {
    readonly event?: string;
    readonly name: string;
    readonly type: string;
    readonly bytes: Uint8Array;
  };
  readonly covers: { readonly event: string };
  readonly linkCard: { readonly url: string };
  readonly places: { readonly query: string; readonly lang?: string };
  readonly importFrom: { readonly source: "sola" | "luma"; readonly url: string };
  readonly setCapability: { readonly event: string; readonly capability: CapabilityId; readonly enabled: boolean };
  readonly saveRules: {
    readonly event: string;
    readonly approve?: boolean;
    readonly plan?: number;
    readonly clearPlan?: boolean;
    readonly checkin?: CheckinMode;
    readonly live?: boolean;
  };
  readonly setPref: { readonly key: string; readonly value: string };
  readonly look: { readonly event: string };
  readonly keepDraft: { readonly key: string; readonly text: string };
  readonly draft: { readonly key: string };
  readonly submitForm: {
    readonly def: SubmitEventFormOptions["def"];
    readonly answers: Readonly<Record<string, unknown>>;
    readonly key?: string;
    readonly ref?: string;
  };
}

interface EventsCommandRet {
  readonly list: EventsListOutput;
  readonly show: EventShowOutput;
  readonly seasons: EventSeasonsOutput;
  readonly spaces: EventSpacesOutput;
  readonly guests: AttendanceView;
  readonly exportGuests: ExportGuestsCommandOutput;
  readonly create: {
    readonly id: string;
    readonly code: string;
    readonly slug: string;
    readonly unfinished: readonly ("hosts" | CapabilityId)[];
  };
  readonly copy: {
    readonly id: string;
    readonly code: string;
    readonly slug: string;
    readonly unfinished: readonly ("hosts" | CapabilityId)[];
  };
  readonly update: { readonly id: string; readonly code: string; readonly updated: boolean };
  readonly cancel: { readonly id: string; readonly code: string; readonly state: "cancelled" };
  readonly setState: { readonly id: string; readonly code: string; readonly state: string };
  readonly setHosts: { readonly id: string; readonly hosts: readonly string[] };
  readonly pickSeason: { readonly id: string; readonly season: string };
  readonly refreshHost: { readonly id: string; readonly isHost: boolean };
  readonly join: { readonly id: string; readonly joined: boolean };
  readonly leave: { readonly id: string; readonly left: boolean };
  readonly decide: BatchGuestsOutcome;
  readonly checkin: { readonly id: string; readonly who: string; readonly checkedIn: boolean };
  readonly selfCheckin: { readonly id: string; readonly checkedIn: boolean };
  readonly checkinMany: BatchGuestsOutcome;
  readonly uncheck: { readonly id: string; readonly who: string; readonly unchecked: boolean };
  readonly uncheckMany: BatchGuestsOutcome;
  readonly ticket: { readonly id: string; readonly code: string };
  readonly readTicket: { readonly valid: boolean; readonly who: string; readonly why: string; readonly code: string };
  readonly uploadCover: { readonly cid: string; readonly eventId?: string };
  readonly covers: { readonly items: readonly CoverChoice[] };
  readonly linkCard: { readonly title: string; readonly image: string; readonly site: string };
  readonly places: { readonly items: readonly { readonly label: string; readonly place: string }[] };
  readonly importFrom: { readonly imported: readonly string[] };
  readonly setCapability: { readonly id: string; readonly capability: CapabilityId; readonly enabled: boolean };
  readonly saveRules: { readonly id: string; readonly saved: boolean };
  readonly setPref: { readonly key: string; readonly value: string };
  readonly look: { readonly id: string; readonly seen: boolean };
  readonly keepDraft: { readonly key: string; readonly saved: boolean };
  readonly draft: { readonly key: string; readonly text: string };
  readonly submitForm: { readonly id: string; readonly key: string };
}

function classifyEventsError(
  err: unknown,
  base: ReturnType<typeof actionErrorOf>,
  rawMessage: string | undefined,
): { readonly code: ActionErrorCode; readonly retryable: boolean } {
  const word = typeof err === "object" && err !== null && "word" in err ? (err as { readonly word?: unknown }).word : undefined;
  if (typeof word === "string" && word !== "") {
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
    if (/(?:aren’t|isn’t) turned on in this city\./.test(rawMessage)) {
      return { code: "unavailable", retryable: false };
    }
    if (/\boffline\b|can’t connect|cannot connect|needs an internet connection/i.test(rawMessage)) {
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
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  const rawMessage = err instanceof Error && err.message.trim() !== "" ? err.message : undefined;
  const classified = classifyEventsError(err, base, rawMessage);
  const code = overrides?.code ?? classified.code;
  const retryable =
    code === "invalid" || code === "forbidden" || code === "not_found" ? false : (overrides?.retryable ?? classified.retryable);
  const word = typeof err === "object" && err !== null && "word" in err ? (err as { readonly word?: unknown }).word : undefined;
  const messageKey =
    rawMessage !== undefined &&
    (base.messageKey === "Something went wrong here." ||
      base.messageKey.includes("{") ||
      base.messageKey === "This action isn’t supported yet." ||
      (word === "full" && rawMessage === "You’ve used up your storage in this city."))
      ? rawMessage
      : base.messageKey;
  const extra: Record<string, unknown> = {};
  if (typeof err === "object" && err !== null) {
    if ("conflict" in err) extra.conflict = (err as { readonly conflict?: unknown }).conflict;
    if ("stale" in err) extra.stale = (err as { readonly stale?: unknown }).stale;
    if ("word" in err) extra.word = (err as { readonly word?: unknown }).word;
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

function notFoundEvent(field = "event"): ActionOutcome<never> {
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

function serializeSummary(e: Ev, codes: ReadonlyMap<string, string>, now: number): EventSummaryItem {
  const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
  return {
    id: e.id,
    code,
    slug: recordSlug(e.id, e.title, codes),
    title: e.title,
    start: e.start,
    end: e.end,
    tz: e.tz,
    place: e.place,
    scope: e.scope,
    state: e.state,
    phase: phaseOf(e, now),
    review: e.review,
    hosts: e.hosts,
    tags: e.tags,
    going: e.going.size,
    cap: e.cap,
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
  if (trimmed.startsWith("did:")) return trimmed;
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
    if (trimmed.startsWith("did:")) return trimmed;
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

function toEvFields(
  input: {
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
    readonly approve?: boolean;
    readonly checkin?: CheckinMode;
    readonly checkinCode?: string;
    readonly tags?: readonly string[];
    readonly kind?: "season" | "";
    readonly season?: string;
  },
  resolved: {
    readonly hosts?: readonly string[];
    readonly crew?: readonly string[];
    readonly mods?: readonly string[];
    readonly guests?: readonly string[];
    readonly season?: string;
  },
): EvFields {
  return {
    ...(input.title !== undefined ? { title: input.title } : {}),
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
    ...(resolved.hosts !== undefined ? { hosts: resolved.hosts } : {}),
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    ...(input.agenda !== undefined ? { agenda: input.agenda } : {}),
    ...(input.cover !== undefined ? { cover: input.cover } : {}),
    ...(input.tint !== undefined ? { tint: input.tint } : {}),
    ...(input.motif !== undefined ? { motif: input.motif } : {}),
    ...(resolved.crew !== undefined ? { crew: resolved.crew } : {}),
    ...(resolved.mods !== undefined ? { mods: resolved.mods } : {}),
    ...(resolved.guests !== undefined ? { guests: resolved.guests } : {}),
    ...(input.clearPlan === true ? { plan: null } : input.plan !== undefined ? { plan: input.plan } : {}),
    ...(input.approve !== undefined ? { approve: input.approve } : {}),
    ...(input.checkin !== undefined ? { checkin: input.checkin } : {}),
    ...(input.checkinCode !== undefined ? { checkinCode: input.checkinCode } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(resolved.season !== undefined ? { season: resolved.season } : {}),
  };
}

export function eventsCommands(ops: EventsCommandOps) {
  return defineCommands<EventsCommandArgs, EventsCommandRet>({
    list: {
      doc: "List city or personal events from local state; uses the indexed range query when from and until are given.",
      effect: "read",
      args: s.object({
        from: s.optional(s.doc(s.int(), "Range start timestamp in milliseconds (inclusive)")),
        until: s.optional(s.doc(s.int(), "Range end timestamp in milliseconds (exclusive)")),
        tab: s.optional(s.doc(s.oneOf("city", "mine", "all"), "Filter to city calendar, personal events, or all (default all)")),
        when: s.optional(s.doc(s.oneOf("upcoming", "past", "all"), "Filter by upcoming or past (default all)")),
        query: s.optional(s.doc(s.string(200), "Filter events by title or place")),
        tag: s.optional(s.doc(s.string(40), "Filter events by tag")),
        season: s.optional(s.doc(s.string(256), "Filter events belonging to this Season short code, slug, or ID")),
        includeSeasons: s.optional(s.doc(s.boolean(), "Include Season container records (default false)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(summarySchema),
      }),
      async run(args): Promise<ActionOutcome<EventsListOutput>> {
        try {
          const { snap, now, codes } = await ops.readState();
          const hasRange = args.from !== undefined && args.until !== undefined;
          const simpleRange =
            hasRange &&
            args.tab === undefined &&
            args.when === undefined &&
            args.query === undefined &&
            args.tag === undefined &&
            args.season === undefined &&
            args.includeSeasons === true;
          if (simpleRange) {
            const ranged = await ops.queryRange(args.from as number, args.until as number, args.limit);
            return {
              ok: true,
              data: {
                total: ranged.length,
                items: ranged.map((e) => serializeSummary(e, codes, now)),
              },
            };
          }
          let list: readonly Ev[] = hasRange
            ? await ops.queryRange(args.from as number, args.until as number)
            : [...snap.world.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
          if (args.includeSeasons !== true) {
            list = list.filter((e) => e.kind !== "season");
          }
          if (args.from !== undefined && args.until === undefined) {
            list = list.filter((e) => e.start >= (args.from as number));
          } else if (args.until !== undefined && args.from === undefined) {
            list = list.filter((e) => e.start < (args.until as number));
          }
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
            const sEv = resolveEventTarget(snap, codes, args.season);
            const seasonId = sEv?.id ?? args.season.trim();
            list = list.filter((e) => e.season === seasonId);
          }
          if (args.query && args.query.trim() !== "") {
            const needle = args.query.trim().toLowerCase();
            list = list.filter((e) => e.title.toLowerCase().includes(needle) || e.place.toLowerCase().includes(needle));
          }
          const total = list.length;
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              total,
              items: list.map((e) => serializeSummary(e, codes, now)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry events.list.");
        }
      },
    },
    show: {
      doc: "Inspect one event by short code, slug, key, or full record ID.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, record key, or full did~key ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        slug: s.string(),
        view: s.object({
          role: s.string(),
          phase: s.string(),
          capabilities: s.array(s.string()),
        }),
        hostFaces: s.array(s.object({})),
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
      }),
      errs: { not_found: "Event not found." },
      async run({ event }): Promise<ActionOutcome<EventShowOutput>> {
        try {
          const { snap, now, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const view = publicEventOf(snap, eventKeyOf(e), now);
          if (!view) return notFoundEvent();
          const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
          const sp = spaceStatusOf(snap, e.id);
          return {
            ok: true,
            data: {
              id: e.id,
              code,
              slug: recordSlug(e.id, e.title, codes),
              view,
              hostFaces: hostFaces(e),
              ...(sp ? { space: { id: sp.spaceId, name: sp.spaceName, state: sp.standing } } : {}),
              ...(view.access.canManageGuests ? { counts: attendanceCounts(e) } : {}),
            },
          };
        } catch (err) {
          return fail(err, "Run events.list to inspect valid event short codes and IDs.");
        }
      },
    },
    seasons: {
      doc: "List active Seasons in this city from local state, optionally including each Season's events.",
      effect: "read",
      args: s.object({
        includeEvents: s.optional(s.doc(s.boolean(), "Include the events belonging to each Season")),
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
      }),
      async run(args): Promise<ActionOutcome<EventSeasonsOutput>> {
        try {
          const { snap, now, codes } = await ops.readState();
          const list = seasonsOf(snap);
          return {
            ok: true,
            data: {
              total: list.length,
              seasons: list.map((season) => {
                const members = eventsIn(snap, season.id);
                const code = codes.get(season.id) ?? shortCodeOfId(season.id, codes);
                return {
                  id: season.id,
                  code,
                  slug: recordSlug(season.id, season.title, codes),
                  title: season.title,
                  start: season.start,
                  end: season.end,
                  tz: season.tz,
                  eventCount: members.length,
                  ...(args.includeEvents === true ? { events: members.map((m) => serializeSummary(m, codes, now)) } : {}),
                };
              }),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry events.seasons.");
        }
      },
    },
    spaces: {
      doc: "List city spaces and active space hold counts known locally.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        spaces: s.array(
          s.object({
            id: s.string(),
            name: s.string(),
            rule: s.string(),
            holds: s.int(),
          }),
        ),
      }),
      async run(): Promise<ActionOutcome<EventSpacesOutput>> {
        try {
          const { snap } = await ops.readState();
          const holds = snap.city?.spaceHolds ?? [];
          const spaces = (snap.city?.spaces ?? []).map((sp) => ({
            id: sp.id,
            name: sp.name,
            rule: sp.rule,
            holds: holds.filter((h) => h.space === sp.id && h.standing !== "no").length,
          }));
          return { ok: true, data: { spaces } };
        } catch (err) {
          return fail(err, "Check local device storage and retry events.spaces.");
        }
      },
    },
    guests: {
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
      }),
      async run(args): Promise<ActionOutcome<AttendanceView>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, args.event);
          if (!e) return notFoundEvent();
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
          if (!out.ok) {
            return {
              ok: false,
              error: {
                ...out.error,
                nextStep: out.error.nextStep ?? "Verify host permissions and filter parameters, then retry events.guests.",
              },
            };
          }
          return out;
        } catch (err) {
          return fail(err, "Verify host permissions and event ID via events.list, then retry.");
        }
      },
    },
    exportGuests: {
      doc: "Export structured guest rows and a pure CSV string for an event (hosts only, headless without UI locale).",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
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
      }),
      errs: {
        not_found: "Event not found.",
        forbidden: "Only hosts can export the guest list.",
      },
      async run({ event }): Promise<ActionOutcome<ExportGuestsCommandOutput>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const handles = await ops.handles();
          const out = exportGuestsData(snap, eventKeyOf(e), (who) => handles.get(who) ?? who);
          if (!out.ok) {
            return {
              ok: false,
              error: {
                ...out.error,
                nextStep: out.error.nextStep ?? "Sign in as a host or coordinator of this event before exporting guests.",
              },
            };
          }
          const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
          return {
            ok: true,
            data: {
              eventId: e.id,
              code,
              filename: out.data.name,
              csv: out.data.text,
              guests: out.data.guests,
            },
          };
        } catch (err) {
          return fail(err, "Verify host permissions and retry events.exportGuests.");
        }
      },
    },
    create: {
      doc: "Create a new event or Season in this city.",
      effect: "write",
      args: s.object({
        title: s.doc(s.text(120), "Event title"),
        start: s.doc(s.int(), "Start timestamp in milliseconds"),
        end: s.optional(s.doc(s.int(), "End timestamp in milliseconds")),
        tz: s.optional(s.doc(s.string(64), "IANA timezone name")),
        place: s.optional(s.doc(s.string(160), "Venue or place text")),
        about: s.optional(s.doc(s.string(4000), "Event description")),
        link: s.optional(s.doc(s.string(500), "Meeting or website URL")),
        allDay: s.optional(s.boolean()),
        live: s.optional(s.boolean()),
        series: s.optional(s.string(120)),
        space: s.optional(s.string(200)),
        hosts: s.optional(s.array(s.string(512), 100)),
        scope: s.optional(scopeSchema),
        agenda: s.optional(s.array(agendaPartSchema, 50)),
        cover: s.optional(s.string(256)),
        tint: s.optional(s.string(32)),
        motif: s.optional(s.string(32)),
        crew: s.optional(s.array(s.string(256), 16)),
        mods: s.optional(s.array(s.string(256), 16)),
        guests: s.optional(s.array(s.string(256), 200)),
        plan: s.optional(s.int()),
        approve: s.optional(s.boolean()),
        checkin: s.optional(checkinModeSchema),
        checkinCode: s.optional(s.string(64)),
        tags: s.optional(s.array(s.string(40), 10)),
        kind: s.optional(s.oneOf("season", "")),
        season: s.optional(s.string(256)),
        capabilities: s.optional(s.array(capabilitySchema, 16)),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        slug: s.string(),
        unfinished: s.array(s.string()),
      }),
      async run(args): Promise<
        ActionOutcome<{
          readonly id: string;
          readonly code: string;
          readonly slug: string;
          readonly unfinished: readonly ("hosts" | CapabilityId)[];
        }>
      > {
        try {
          const { snap, codes } = await ops.readState();
          const hosts = await resolveMaybePeople(args.hosts, snap, ops);
          const crew = await resolveMaybePeople(args.crew, snap, ops);
          const mods = await resolveMaybePeople(args.mods, snap, ops);
          const guests = await resolveMaybePeople(args.guests, snap, ops);
          const season =
            args.season !== undefined && args.season !== ""
              ? (resolveEventTarget(snap, codes, args.season)?.id ?? args.season)
              : args.season;
          const fields = toEvFields(args, {
            ...(hosts !== undefined ? { hosts } : {}),
            ...(crew !== undefined ? { crew } : {}),
            ...(mods !== undefined ? { mods } : {}),
            ...(guests !== undefined ? { guests } : {}),
            ...(season !== undefined ? { season } : {}),
          });
          const made = await ops.create(fields, args.capabilities);
          const after = await ops.readState();
          const code = after.codes.get(made.id) ?? shortCodeOfId(made.id, after.codes);
          const title = after.snap.world.get(made.id)?.title ?? args.title;
          return {
            ok: true,
            data: {
              id: made.id,
              code,
              slug: recordSlug(made.id, title, after.codes),
              unfinished: made.unfinished,
            },
          };
        } catch (err) {
          return fail(err, "Check title, start/end timestamps, and space availability, then retry events.create.");
        }
      },
    },
    copy: {
      doc: "Duplicate an existing event by short code, slug, or ID with optional field overrides.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Source event short code, slug, key, or ID"),
        title: s.optional(s.string(120)),
        start: s.optional(s.int()),
        end: s.optional(s.int()),
        tz: s.optional(s.string(64)),
        place: s.optional(s.string(160)),
        about: s.optional(s.string(4000)),
        link: s.optional(s.string(500)),
        allDay: s.optional(s.boolean()),
        live: s.optional(s.boolean()),
        series: s.optional(s.string(120)),
        space: s.optional(s.string(200)),
        hosts: s.optional(s.array(s.string(512), 100)),
        scope: s.optional(scopeSchema),
        agenda: s.optional(s.array(agendaPartSchema, 50)),
        cover: s.optional(s.string(256)),
        tint: s.optional(s.string(32)),
        motif: s.optional(s.string(32)),
        crew: s.optional(s.array(s.string(256), 16)),
        mods: s.optional(s.array(s.string(256), 16)),
        guests: s.optional(s.array(s.string(256), 200)),
        plan: s.optional(s.int()),
        approve: s.optional(s.boolean()),
        checkin: s.optional(checkinModeSchema),
        checkinCode: s.optional(s.string(64)),
        tags: s.optional(s.array(s.string(40), 10)),
        kind: s.optional(s.oneOf("season", "")),
        season: s.optional(s.string(256)),
        capabilities: s.optional(s.array(capabilitySchema, 16)),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        slug: s.string(),
        unfinished: s.array(s.string()),
      }),
      async run(args): Promise<
        ActionOutcome<{
          readonly id: string;
          readonly code: string;
          readonly slug: string;
          readonly unfinished: readonly ("hosts" | CapabilityId)[];
        }>
      > {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, args.event);
          if (!e) return notFoundEvent();
          const hosts = await resolveMaybePeople(args.hosts, snap, ops, e);
          const crew = await resolveMaybePeople(args.crew, snap, ops, e);
          const mods = await resolveMaybePeople(args.mods, snap, ops, e);
          const guests = await resolveMaybePeople(args.guests, snap, ops, e);
          const season =
            args.season !== undefined && args.season !== ""
              ? (resolveEventTarget(snap, codes, args.season)?.id ?? args.season)
              : args.season;
          const fields = toEvFields(args, {
            ...(hosts !== undefined ? { hosts } : {}),
            ...(crew !== undefined ? { crew } : {}),
            ...(mods !== undefined ? { mods } : {}),
            ...(guests !== undefined ? { guests } : {}),
            ...(season !== undefined ? { season } : {}),
          });
          const made = await ops.copy(e.id, fields, args.capabilities);
          const after = await ops.readState();
          const code = after.codes.get(made.id) ?? shortCodeOfId(made.id, after.codes);
          const title = after.snap.world.get(made.id)?.title ?? args.title ?? e.title;
          return {
            ok: true,
            data: {
              id: made.id,
              code,
              slug: recordSlug(made.id, title, after.codes),
              unfinished: made.unfinished,
            },
          };
        } catch (err) {
          return fail(err, "Check source event via events.list and retry events.copy.");
        }
      },
    },
    update: {
      doc: "Edit an existing event's fields by short code, slug, or ID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        title: s.optional(s.string(120)),
        start: s.optional(s.int()),
        end: s.optional(s.int()),
        tz: s.optional(s.string(64)),
        place: s.optional(s.string(160)),
        about: s.optional(s.string(4000)),
        link: s.optional(s.string(500)),
        allDay: s.optional(s.boolean()),
        live: s.optional(s.boolean()),
        series: s.optional(s.string(120)),
        space: s.optional(s.string(200)),
        hosts: s.optional(s.array(s.string(512), 100)),
        scope: s.optional(scopeSchema),
        agenda: s.optional(s.array(agendaPartSchema, 50)),
        cover: s.optional(s.string(256)),
        tint: s.optional(s.string(32)),
        motif: s.optional(s.string(32)),
        crew: s.optional(s.array(s.string(256), 16)),
        mods: s.optional(s.array(s.string(256), 16)),
        guests: s.optional(s.array(s.string(256), 200)),
        plan: s.optional(s.int()),
        clearPlan: s.optional(s.boolean()),
        approve: s.optional(s.boolean()),
        checkin: s.optional(checkinModeSchema),
        checkinCode: s.optional(s.string(64)),
        tags: s.optional(s.array(s.string(40), 10)),
        kind: s.optional(s.oneOf("season", "")),
        season: s.optional(s.string(256)),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        updated: s.boolean(),
      }),
      async run(args): Promise<ActionOutcome<{ readonly id: string; readonly code: string; readonly updated: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, args.event);
          if (!e) return notFoundEvent();
          const hosts = await resolveMaybePeople(args.hosts, snap, ops, e);
          const crew = await resolveMaybePeople(args.crew, snap, ops, e);
          const mods = await resolveMaybePeople(args.mods, snap, ops, e);
          const guests = await resolveMaybePeople(args.guests, snap, ops, e);
          const season =
            args.season !== undefined && args.season !== ""
              ? (resolveEventTarget(snap, codes, args.season)?.id ?? args.season)
              : args.season;
          const patch = toEvFields(args, {
            ...(hosts !== undefined ? { hosts } : {}),
            ...(crew !== undefined ? { crew } : {}),
            ...(mods !== undefined ? { mods } : {}),
            ...(guests !== undefined ? { guests } : {}),
            ...(season !== undefined ? { season } : {}),
          });
          await ops.edit(e.id, patch);
          const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
          return { ok: true, data: { id: e.id, code, updated: true } };
        } catch (err) {
          return fail(err, "Verify host permissions, valid time range, and space conflicts, then retry events.update.");
        }
      },
    },
    cancel: {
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
      async run({ event }): Promise<ActionOutcome<{ readonly id: string; readonly code: string; readonly state: "cancelled" }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          await ops.setState(e.id, "cancelled");
          const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
          return { ok: true, data: { id: e.id, code, state: "cancelled" } };
        } catch (err) {
          return fail(err, "Verify host permissions for this event and retry events.cancel.");
        }
      },
    },
    setState: {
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
      async run({ event, state }): Promise<ActionOutcome<{ readonly id: string; readonly code: string; readonly state: string }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          await ops.setState(e.id, state);
          const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
          return { ok: true, data: { id: e.id, code, state } };
        } catch (err) {
          return fail(err, "Verify host permissions and space conflicts, then retry events.setState.");
        }
      },
    },
    setHosts: {
      doc: "Set the host list for an event by @handle, DID, or display name.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        hosts: s.doc(s.array(s.string(512), 100), "Host @handles, DIDs, or organization display names"),
      }),
      ret: s.object({
        id: s.string(),
        hosts: s.array(s.string()),
      }),
      async run({ event, hosts }): Promise<ActionOutcome<{ readonly id: string; readonly hosts: readonly string[] }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const resolved = (await resolveMaybePeople(hosts, snap, ops, e)) ?? [];
          await ops.setHosts(e.id, resolved);
          const after = await ops.readState();
          return { ok: true, data: { id: e.id, hosts: after.snap.world.get(e.id)?.hosts ?? resolved } };
        } catch (err) {
          return fail(err, "Verify host or curator permissions and retry events.setHosts.");
        }
      },
    },
    pickSeason: {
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
      async run({ event, season }): Promise<ActionOutcome<{ readonly id: string; readonly season: string }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const trimmed = season.trim();
          const seasonId = trimmed === "" ? "" : (resolveEventTarget(snap, codes, trimmed)?.id ?? trimmed);
          await ops.pickSeason(e.id, seasonId);
          return { ok: true, data: { id: e.id, season: seasonId } };
        } catch (err) {
          return fail(err, "List valid Seasons with events.seasons and retry events.pickSeason.");
        }
      },
    },
    refreshHost: {
      doc: "Refresh city governance state and check whether the signed-in user currently hosts the event.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        isHost: s.boolean(),
      }),
      async run({ event }): Promise<ActionOutcome<{ readonly id: string; readonly isHost: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const { isHost: isHostNow } = await ops.refreshHost(e.id);
          return { ok: true, data: { id: e.id, isHost: isHostNow } };
        } catch (err) {
          return fail(err, "Check connectivity and event ID via events.list, then retry.");
        }
      },
    },
    join: {
      doc: "Sign up the signed-in user for an event by short code, slug, or ID.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        joined: s.boolean(),
      }),
      async run({ event }): Promise<ActionOutcome<{ readonly id: string; readonly joined: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          await ops.join(e.id);
          return { ok: true, data: { id: e.id, joined: true } };
        } catch (err) {
          return fail(err, "Sign in and verify the event is still open via events.show, then retry events.join.");
        }
      },
    },
    leave: {
      doc: "Cancel the signed-in user's sign-up for an event by short code, slug, or ID.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        left: s.boolean(),
      }),
      async run({ event }): Promise<ActionOutcome<{ readonly id: string; readonly left: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          await ops.leave(e.id);
          return { ok: true, data: { id: e.id, left: true } };
        } catch (err) {
          return fail(err, "Check event ID via events.list and retry events.leave.");
        }
      },
    },
    decide: {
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
      async run(args): Promise<ActionOutcome<BatchGuestsOutcome>> {
        try {
          const { snap, now, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, args.event);
          if (!e) return notFoundEvent();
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
          const out = await runGuestBatch(args.whos, snap, now, ops, e, callDecide);
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Verify host permissions and guest list via events.guests, then retry.");
        }
      },
    },
    checkin: {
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
      async run(args): Promise<ActionOutcome<{ readonly id: string; readonly who: string; readonly checkedIn: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, args.event);
          if (!e) return notFoundEvent();
          const handles = args.who.trim().startsWith("did:") ? new Map<string, string>() : await ops.handles();
          const did = resolvePersonRef(args.who, snap, handles, e);
          if (!did) {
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
          await ops.checkin(e.id, did, {
            ...(args.ticketCode !== undefined ? { ticketCode: args.ticketCode } : {}),
            ...(args.approve !== undefined ? { approve: args.approve } : {}),
            ...(args.addWalkin !== undefined ? { addWalkin: args.addWalkin } : {}),
          });
          return { ok: true, data: { id: e.id, who: did, checkedIn: true } };
        } catch (err) {
          return fail(err, "Verify host permissions, guest status, and ticket code, then retry events.checkin.");
        }
      },
    },
    selfCheckin: {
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
      async run({ event, code }): Promise<ActionOutcome<{ readonly id: string; readonly checkedIn: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          await ops.selfCheckin(e.id, code);
          return { ok: true, data: { id: e.id, checkedIn: true } };
        } catch (err) {
          return fail(err, "Verify the venue check-in code and your signup status via events.show, then retry.");
        }
      },
    },
    checkinMany: {
      doc: "Batch check in multiple approved guests by @handle or DID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        whos: s.doc(s.array(s.string(), 200), "Guest @handles, u-codes, or DIDs"),
      }),
      ret: batchResultSchema,
      async run({ event, whos }): Promise<ActionOutcome<BatchGuestsOutcome>> {
        try {
          const { snap, now, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const out = await runGuestBatch(whos, snap, now, ops, e, (resolved) => ops.checkinMany(e.id, resolved));
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Verify host permissions and guest list via events.guests, then retry.");
        }
      },
    },
    uncheck: {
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
      async run({ event, who }): Promise<ActionOutcome<{ readonly id: string; readonly who: string; readonly unchecked: boolean }>> {
        try {
          const { snap, now, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const handles = who.trim().startsWith("did:") ? new Map<string, string>() : await ops.handles();
          const did = resolvePersonRef(who, snap, handles, e);
          const view = publicEventOf(snap, eventKeyOf(e), now);
          if (!did || (view?.access.canManageGuests && !e.people.has(did))) {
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
          await ops.uncheck(e.id, did);
          return { ok: true, data: { id: e.id, who: did, unchecked: true } };
        } catch (err) {
          return fail(err, "Verify host permissions and guest status via events.guests, then retry.");
        }
      },
    },
    uncheckMany: {
      doc: "Batch undo check-in for multiple checked-in guests by @handle or DID (hosts only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        whos: s.doc(s.array(s.string(), 200), "Guest @handles, u-codes, or DIDs"),
      }),
      ret: batchResultSchema,
      async run({ event, whos }): Promise<ActionOutcome<BatchGuestsOutcome>> {
        try {
          const { snap, now, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const out = await runGuestBatch(whos, snap, now, ops, e, (resolved) => ops.uncheckMany(e.id, resolved));
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Verify host permissions and guest list via events.guests, then retry.");
        }
      },
    },
    ticket: {
      doc: "Mint a short-lived signed check-in ticket QR payload for the signed-in user.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
      }),
      async run({ event }): Promise<ActionOutcome<{ readonly id: string; readonly code: string }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const code = await ops.ticket(e.id);
          return { ok: true, data: { id: e.id, code } };
        } catch (err) {
          return fail(err, "Sign in before minting an event check-in ticket.");
        }
      },
    },
    readTicket: {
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
      async run({
        event,
        code,
      }): Promise<ActionOutcome<{ readonly valid: boolean; readonly who: string; readonly why: string; readonly code: string }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const out = await ops.readTicket(e.id, code);
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Scan a live check-in ticket QR code and retry events.readTicket.");
        }
      },
    },
    uploadCover: {
      doc: "Store cover image bytes (Uint8Array) and optionally attach the cover CID to an event.",
      effect: "write",
      args: s.object({
        event: s.optional(s.doc(s.text(256), "Optional event short code, slug, key, or ID to update immediately")),
        name: s.doc(s.text(256), "Image filename"),
        type: s.doc(s.text(128), "Image MIME type (image/*)"),
        bytes: s.doc(s.bytes(10_000_000), "Raw image bytes"),
      }),
      ret: s.object({
        cid: s.string(),
        eventId: s.optional(s.string()),
      }),
      async run({ event, name, type, bytes }): Promise<ActionOutcome<{ readonly cid: string; readonly eventId?: string }>> {
        try {
          let eventId: string | null = null;
          if (event !== undefined && event.trim() !== "") {
            const { snap, codes } = await ops.readState();
            const e = resolveEventTarget(snap, codes, event);
            if (!e) return notFoundEvent();
            eventId = e.id;
          }
          const cid = await ops.uploadCover(eventId, { name, type, bytes });
          return { ok: true, data: { cid, ...(eventId !== null ? { eventId } : {}) } };
        } catch (err) {
          return fail(err, "Pass an image/* MIME type and verify host permissions, then retry events.uploadCover.");
        }
      },
    },
    covers: {
      doc: "List public image materials attached to an event that can be picked as its cover.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({
        items: s.array(s.object({ id: s.string(), type: s.string(), title: s.string() })),
      }),
      async run({ event }): Promise<ActionOutcome<{ readonly items: readonly CoverChoice[] }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const items = await ops.covers(e.id);
          return { ok: true, data: { items } };
        } catch (err) {
          return fail(err, "Verify event ID via events.list and retry events.covers.");
        }
      },
    },
    linkCard: {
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
      async run({ url }): Promise<ActionOutcome<{ readonly title: string; readonly image: string; readonly site: string }>> {
        try {
          const out = await ops.linkCard(url);
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Ensure the city link service is enabled and the URL is reachable, then retry.");
        }
      },
    },
    places: {
      doc: "Search place suggestions via the city geo service.",
      effect: "read",
      args: s.object({
        query: s.doc(s.string(120), "Place search query"),
        lang: s.optional(s.doc(s.string(16), "Preferred language code (en, de, fr)")),
      }),
      ret: s.object({
        items: s.array(s.object({ label: s.string(), place: s.string() })),
      }),
      async run({
        query,
        lang,
      }): Promise<ActionOutcome<{ readonly items: readonly { readonly label: string; readonly place: string }[] }>> {
        try {
          const items = await ops.places(query, lang ?? "en");
          return { ok: true, data: { items } };
        } catch (err) {
          return fail(err, "Ensure the city geo service is enabled and retry events.places.");
        }
      },
    },
    importFrom: {
      doc: "Import events from an external Social Layer group URL into this city.",
      effect: "write",
      args: s.object({
        source: s.doc(s.oneOf("sola", "luma"), "External calendar source"),
        url: s.doc(s.text(500), "External group URL or slug"),
      }),
      ret: s.object({
        imported: s.array(s.string()),
      }),
      async run({ source, url }): Promise<ActionOutcome<{ readonly imported: readonly string[] }>> {
        try {
          const imported = await ops.importFrom(source, url);
          return { ok: true, data: { imported } };
        } catch (err) {
          return fail(err, "Check that the Social Layer service is enabled and pass a valid group link.");
        }
      },
    },
    setCapability: {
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
      async run({
        event,
        capability,
        enabled,
      }): Promise<ActionOutcome<{ readonly id: string; readonly capability: CapabilityId; readonly enabled: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          if (!e) return notFoundEvent();
          const res = await ops.setCapability(e.id, capability, enabled);
          if (!res.ok) {
            return {
              ok: false,
              error: {
                ...res.error,
                nextStep: res.error.nextStep ?? "Verify host permissions and capability ID, then retry events.setCapability.",
              },
            };
          }
          return { ok: true, data: { id: e.id, capability, enabled } };
        } catch (err) {
          return fail(err, "Verify host permissions and retry events.setCapability.");
        }
      },
    },
    saveRules: {
      doc: "Update host rules for an event (approval required, planned capacity, check-in mode, live toggle).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
        approve: s.optional(s.doc(s.boolean(), "Require host approval for sign-ups")),
        plan: s.optional(s.doc(s.int(), "Planned attendance cap (1..999999)")),
        clearPlan: s.optional(s.doc(s.boolean(), "Clear planned attendance cap")),
        checkin: s.optional(s.doc(checkinModeSchema, "Check-in mode (off, self, host)")),
        live: s.optional(s.doc(s.boolean(), "Toggle live stream capability")),
      }),
      ret: s.object({
        id: s.string(),
        saved: s.boolean(),
      }),
      async run(args): Promise<ActionOutcome<{ readonly id: string; readonly saved: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, args.event);
          if (!e) return notFoundEvent();
          const patch = {
            ...(args.approve !== undefined ? { approve: args.approve } : {}),
            ...(args.clearPlan === true ? { plan: null } : args.plan !== undefined ? { plan: args.plan } : {}),
            ...(args.checkin !== undefined ? { checkin: args.checkin } : {}),
            ...(args.live !== undefined ? { live: args.live } : {}),
          };
          const res = await ops.saveRules(e.id, patch);
          if (!res.ok) {
            return {
              ok: false,
              error: {
                ...res.error,
                nextStep: res.error.nextStep ?? "Verify host permissions and rule bounds (plan 1..999999), then retry events.saveRules.",
              },
            };
          }
          return { ok: true, data: { id: e.id, saved: true } };
        } catch (err) {
          return fail(err, "Verify host permissions and retry events.saveRules.");
        }
      },
    },
    setPref: {
      doc: "Save a local events view preference on this device.",
      effect: "write",
      args: s.object({
        key: s.doc(s.text(64), "Preference key"),
        value: s.doc(s.string(256), "Preference value"),
      }),
      ret: s.object({ key: s.string(), value: s.string() }),
      async run({ key, value }): Promise<ActionOutcome<{ readonly key: string; readonly value: string }>> {
        try {
          await ops.setPref(key, value);
          return { ok: true, data: { key, value } };
        } catch (err) {
          return fail(err, "Check local device storage and retry events.setPref.");
        }
      },
    },
    look: {
      doc: "Mark review or sign-up decision notifications for an event as seen on this device.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event short code, slug, key, or ID"),
      }),
      ret: s.object({ id: s.string(), seen: s.boolean() }),
      async run({ event }): Promise<ActionOutcome<{ readonly id: string; readonly seen: boolean }>> {
        try {
          const { snap, codes } = await ops.readState();
          const e = resolveEventTarget(snap, codes, event);
          const id = e?.id ?? event;
          await ops.look(id);
          return { ok: true, data: { id, seen: true } };
        } catch (err) {
          return fail(err, "Check local device storage and retry events.look.");
        }
      },
    },
    keepDraft: {
      doc: "Persist or clear a local event draft string on this device.",
      effect: "write",
      args: s.object({
        key: s.doc(s.text(200), "Draft storage key"),
        text: s.doc(s.string(64_000), "Draft JSON/text payload, or empty string to clear"),
      }),
      ret: s.object({ key: s.string(), saved: s.boolean() }),
      async run({ key, text }): Promise<ActionOutcome<{ readonly key: string; readonly saved: boolean }>> {
        try {
          await ops.keepDraft(key, text);
          return { ok: true, data: { key, saved: text !== "" } };
        } catch (err) {
          return fail(err, "Check draft key format and size limit, then retry events.keepDraft.");
        }
      },
    },
    draft: {
      doc: "Read a saved local event draft string from this device.",
      effect: "read",
      args: s.object({
        key: s.doc(s.text(200), "Draft storage key"),
      }),
      ret: s.object({ key: s.string(), text: s.string() }),
      async run({ key }): Promise<ActionOutcome<{ readonly key: string; readonly text: string }>> {
        try {
          const text = await ops.draft(key);
          return { ok: true, data: { key, text } };
        } catch (err) {
          return fail(err, "Check local device storage and retry events.draft.");
        }
      },
    },
    submitForm: {
      doc: "Submit a host application or event feedback form entry.",
      effect: "write",
      args: s.object({
        def: s.object({
          id: s.text(256),
          scope: s.oneOf(...FORM_SCOPES),
          target: s.text(256),
          open: s.boolean(),
          fields: s.array(formFieldSchema, 64),
        }),
        answers: s.record(anyValueSchema),
        key: s.optional(s.string(256)),
        ref: s.optional(s.string(256)),
      }),
      ret: s.object({ id: s.string(), key: s.string() }),
      async run(args): Promise<ActionOutcome<{ readonly id: string; readonly key: string }>> {
        try {
          const out = await ops.submitForm({
            def: args.def,
            answers: args.answers,
            ...(args.key !== undefined ? { key: args.key } : {}),
            ...(args.ref !== undefined ? { ref: args.ref } : {}),
          });
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Sign in and verify all required form answers before retrying events.submitForm.");
        }
      },
    },
  });
}

export type EventsCommands = ReturnType<typeof eventsCommands>;
