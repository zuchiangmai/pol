import { type CityView, resolveCityDid } from "@pol/contract/city";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, retractPath, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { type InternalRoute, readSafeFrom, recordSlug, resolveRecordSlug } from "@pol/contract/routes";
import { isSource, type Source } from "@pol/contract/source";
import { heldAt } from "@pol/zu";
import type { AppServices } from "../context.ts";
import { type Item, type RecordType, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { defineTable } from "../table.ts";
import {
  type CityCreditScope,
  type Creator,
  classifyCreatorRole,
  contributionFields,
  isCitySelfCredit,
  isCreatorDid,
  pruneAgentCollaborators,
} from "./creator.ts";
import type { SpacePlacesBody } from "./spaces.ts";
import { NO_LINKS, parseHeld, readV02, type V02Archive, type V02Links, v02FromHeld } from "./v02.ts";

const AgendaPart = s.object({
  at: s.int(),
  title: s.string(120),
  who: s.string(80),
  by: s.optional(s.string(512)),
  use: s.optional(s.string(20)),
});
export type AgendaPart = Infer<typeof AgendaPart>;

/**
 * A file a record points at, as Zu writes it (a blob reference): `ref` is the file's CID, `mime` its media type. The
 * city's host keeps a file only while a record it holds refers to it this way, so an app writes the `ref` that
 * ctx.files.put gave, as it is. It is checked by its shape: the CID is the kernel's object, which an app's
 * compartment can neither make nor test with instanceof.
 */
export interface FileRef {
  readonly $type: "blob";
  readonly ref: { toString(): string };
  readonly mime: string;
  readonly size: number | bigint;
}
const FILE_FIELDS = new Set(["$type", "ref", "mime", "size"]);
export const FileRefSchema: Schema<FileRef> = {
  is: (x): x is FileRef => {
    if (x === null || typeof x !== "object" || Array.isArray(x)) return false;
    const m = x as Record<string, unknown>;
    const size = m.size;
    return (
      m.$type === "blob" &&
      m.ref !== null &&
      typeof m.ref === "object" &&
      typeof m.mime === "string" &&
      m.mime !== "" &&
      ((typeof size === "number" && Number.isSafeInteger(size) && size >= 0) || (typeof size === "bigint" && size >= 0n)) &&
      Object.keys(m).every((k) => FILE_FIELDS.has(k) || k.startsWith("$"))
    );
  },
};
/** The CID of the file a reference names, as text (what os.file and ctx.files take). */
export const fileCid = (file: FileRef): string => String(file.ref);

const EventSource = s.object({
  from: s.string(40),
  id: s.string(80),
  url: s.optional(s.string(2000)),
  group: s.optional(s.string(200)),
  host: s.optional(s.string(200)),
  seen: s.optional(s.int()),
  gid: s.optional(s.string(80)),
  series: s.optional(s.string(80)),
  venueId: s.optional(s.string(80)),
});
export type EventSource = Infer<typeof EventSource>;

const SourceHost = s.object({
  id: s.string(80),
  name: s.string(200),
  image: s.string(2000),
  url: s.string(2000),
  own: s.optional(s.boolean()),
});
export type SourceHost = Infer<typeof SourceHost>;

const Guest = s.object({ who: s.string(512), at: s.int() });
export type Guest = Infer<typeof Guest>;

const EventBody = s.object({
  ...contributionFields,
  title: s.text(80),
  start: s.int(),
  end: s.int(),
  place: s.string(120),
  link: s.optional(s.string(500)),
  allDay: s.optional(s.boolean()),
  live: s.optional(s.boolean()),
  checkin: s.optional(s.oneOf("off", "self", "host")),
  checkinCode: s.optional(s.string(64)),
  series: s.optional(s.string(120)),
  space: s.optional(s.string(200)),
  about: s.string(4000),
  cap: s.optional(s.int()),
  cancelled: s.optional(s.boolean()),
  tz: s.optional(s.string(64)),
  scope: s.optional(s.oneOf("public", "polis", "link")),
  state: s.optional(s.oneOf("live", "ended", "cancelled", "removed")),
  agenda: s.optional(s.array(AgendaPart, 50)),
  cover: s.optional(s.string(200)),
  coverFile: s.optional(FileRefSchema),
  tint: s.optional(s.string(20)),
  motif: s.optional(s.string(20)),
  crew: s.optional(s.array(s.string(512), 8)),
  mods: s.optional(s.array(s.string(512), 8)),
  guests: s.optional(s.array(Guest, 200)),
  plan: s.optional(s.int()),
  approve: s.optional(s.boolean()),
  approveSince: s.optional(s.int()),
  tags: s.optional(s.array(s.string(20), 3)),
  medal: s.optional(s.string(120_000)),
  frame: s.optional(s.oneOf("stamp", "badge")),
  src: s.optional(EventSource),
  srcHosts: s.optional(s.array(SourceHost, 8)),
  image: s.optional(s.string(2000)),
  stateFrom: s.optional(s.string(40)),
  kind: s.optional(s.oneOf("season")),
  season: s.optional(s.string(600)),
});
export type EventBody = Infer<typeof EventBody>;

const SeenBody = s.object({
  who: s.string(512),
  event: s.optional(s.string(600)),
  how: s.optional(s.oneOf("scan", "manual")),
  undo: s.optional(s.boolean()),
});
export type SeenBody = Infer<typeof SeenBody>;

/** Check-in mode for an event: disabled, attendee self-scan, or host-verified scan. */
export type CheckinMode = "off" | "self" | "host";

const SelfCheckinBody = s.object({
  code: s.string(64),
  undo: s.optional(s.boolean()),
});
export type SelfCheckinBody = Infer<typeof SelfCheckinBody>;

const HostsBody = s.object({ hosts: s.array(s.string(512), 100) });
export type HostsBody = Infer<typeof HostsBody>;

const DecisionBody = s.object({ event: s.string(600), who: s.string(512), ok: s.boolean(), why: s.optional(s.string(400)) });
export type DecisionBody = Infer<typeof DecisionBody>;

export const Events = record("ev/event", EventBody);
export const EventsTable = defineTable({
  type: "ev/event",
  reach: "public",
  schema: EventBody,
  indexes: {
    start: { field: "start", kind: "number" },
    end: { field: "end", kind: "number" },
  },
});
export const Joins = record("ev/join", s.object({}));
export const Seen = record("ev/seen", SeenBody);
export const SelfCheckins = record("ev/checkin", SelfCheckinBody);
export const Reviews = record("ev/review", s.object({ ok: s.boolean(), why: s.optional(s.string(400)) }));
export const Edits = record("ev/edit", EventBody);
export const HostLists = record("ev/hosts", HostsBody);
export const Decisions = record("ev/ok", DecisionBody);

const TrashBody = s.object({ on: s.boolean(), series: s.optional(s.boolean()) });
export type TrashBody = Infer<typeof TrashBody>;
export const Trash = record("ev/trash", TrashBody);
export const VisitorPolicy = record("ev/places", s.object({ allowVisitors: s.boolean() }));

const SeasonPickBody = s.object({ season: s.string(600), on: s.boolean() });
/** An event put into a Season (`on`) or taken out of it, keyed by the event's ref. */
export type SeasonPickBody = Infer<typeof SeasonPickBody>;
export const SeasonPicks = record("ev/season", SeasonPickBody);

/** How far a write has got: kept on this device only, waiting to reach the city, kept by the city, or refused. */
export type SyncState = "local" | "pending" | "synced" | "failed";

/** The optional capabilities a host turns on or off for one event, in the order the settings list them. */
export const CAPABILITY_IDS = ["live"] as const;
export type CapabilityId = (typeof CAPABILITY_IDS)[number];

const CAPABILITY_SET: ReadonlySet<string> = new Set(CAPABILITY_IDS);

/** Whether `id` is a capability this build knows; a record naming any other is kept but ignored. */
export const isCapabilityId = (id: string): id is CapabilityId => CAPABILITY_SET.has(id);

/** One capability of one event switched on or off (`ev/capability`); `capability` is free text so later ids can be read. */
export const EventCapabilityBody = s.object({
  event: s.string(600),
  capability: s.string(40),
  enabled: s.boolean(),
});
export type EventCapabilityBody = Infer<typeof EventCapabilityBody>;

/** The key of an `ev/capability` record: the event's ref, then the capability, so each capability has a path of its own. */
export const capabilityKey = (event: string, capability: CapabilityId): string => `${event}~${capability}`;

export const EventCapabilities = record("ev/capability", EventCapabilityBody);
export const EventCapabilityTable = defineTable({
  type: "ev/capability",
  reach: "public",
  schema: EventCapabilityBody,
});

/** Where a capability's state came from: a host's record, the event's own history (D4), or the default (off). */
export type CapabilitySource = "record" | "proven" | "default";

/** One capability of one event after folding. `by`, `at` and `pending` describe the record that decided it. */
export interface EventCapabilityState {
  readonly enabled: boolean;
  readonly source: CapabilitySource;
  readonly by?: string;
  readonly at?: number;
  readonly pending?: boolean;
}

/** Every capability of one event, folded. */
export type EventCapabilityMap = Readonly<Record<CapabilityId, EventCapabilityState>>;

const OFF: EventCapabilityState = Object.freeze({ enabled: false, source: "default" });
const PROVEN: EventCapabilityState = Object.freeze({ enabled: true, source: "proven" });

/** Every capability off by default: an event with no records and no history. */
export const CAPABILITIES_OFF: EventCapabilityMap = Object.freeze({ live: OFF });

/**
 * A record that shows the live room was used for an event before `ev/capability` existed (D4). `anyone`: whoever
 * signed it, it counts (a thought in the room); otherwise only a host of the event when they signed it counts.
 */
export interface CapabilityProof {
  readonly event: string;
  readonly capability: CapabilityId;
  readonly by: string;
  readonly at: number;
  readonly anyone: boolean;
}

/** The record types that can prove a capability was used (proofOf). */
export const PROOF_TYPES = ["live/say", "live/report"] as const;

type Proves = { readonly capability: CapabilityId; readonly anyone: boolean };

const PROVES: Readonly<Record<(typeof PROOF_TYPES)[number], Proves>> = {
  "live/say": { capability: "live", anyone: true },
  "live/report": { capability: "live", anyone: false },
};

const isProofType = (type: string): type is (typeof PROOF_TYPES)[number] => Object.hasOwn(PROVES, type);
const eventRefOk = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= 600;

/**
 * What one record of type `type` proves: the event it names in `body.event` and the capability it shows was used.
 * Undefined for any other record.
 */
export function proofOf(type: string, body: unknown): ({ readonly event: string } & Proves) | undefined {
  if (!isProofType(type) || body === null || typeof body !== "object") return undefined;
  const event = (body as { readonly event?: unknown }).event;
  return eventRefOk(event) ? { event, ...PROVES[type] } : undefined;
}

/**
 * The capabilities of the event at ref `event`, created by `creator`. A record counts when its signer is the event's
 * creator, or ran the event (runsAt: a co-host or a coordinator) both when they signed it and now, and its key is
 * capabilityKey of its own body; of those, the newest (time, then CID) of each
 * capability decides. A capability with no such record is on when the event's history proves it was used (`proofs`,
 * `live` for the event's own live switch), off otherwise; so an explicit off always wins. Unknown ids are ignored.
 */
export function capabilitiesOf(input: {
  readonly event: string;
  readonly creator: string;
  readonly turns: readonly HostTurn[];
  readonly city: Offices;
  readonly records: readonly Item<EventCapabilityBody>[];
  readonly proofs: readonly CapabilityProof[];
  readonly live?: boolean;
}): EventCapabilityMap {
  const { creator, turns, city } = input;
  const newest = new Map<CapabilityId, Item<EventCapabilityBody>>();
  for (const r of input.records) {
    const id = r.body.capability;
    if (!isCapabilityId(id) || r.body.event !== input.event || r.key !== capabilityKey(input.event, id)) continue;
    if (r.by !== creator && !(runsAt(turns, city, r.by, r.at) && runsAt(turns, city, r.by))) continue;
    const had = newest.get(id);
    if (!had || r.at > had.at || (r.at === had.at && compareCid(r.cid, had.cid) > 0)) newest.set(id, r);
  }
  const proven = new Set<CapabilityId>(input.live === true ? ["live"] : []);
  for (const p of input.proofs) {
    if (p.event !== input.event || proven.has(p.capability)) continue;
    if (p.anyone || p.by === creator || runsAt(turns, city, p.by, p.at)) proven.add(p.capability);
  }
  if (newest.size === 0 && proven.size === 0) return CAPABILITIES_OFF;
  const out: Partial<Record<CapabilityId, EventCapabilityState>> = {};
  for (const id of CAPABILITY_IDS) {
    const r = newest.get(id);
    out[id] = r ? { enabled: r.body.enabled, source: "record", by: r.by, at: r.at, pending: r.pending } : proven.has(id) ? PROVEN : OFF;
  }
  return { ...CAPABILITIES_OFF, ...out };
}

/** The records about one event that decide whether its live room is open (liveRoomOpen). */
export interface LiveRoomRecords {
  readonly event: Item<EventBody>;
  readonly hosts: readonly Item<HostsBody>[];
  readonly edits: readonly Item<EventBody>[];
  readonly trash: readonly Item<TrashBody>[];
  readonly capabilities: readonly Item<EventCapabilityBody>[];
}

/**
 * Whether the live room of one event is open, folded from that event's own records as the calendar and
 * capabilitiesFromHeld fold them: the newest `ev/capability` of those who run it, else its own live switch; shut once
 * a reviewer binned it or those who run it removed or cancelled it. `city` gives the offices now and over time. It reads only the event's own paths, so the host relaying anonymous
 * thoughts can answer it; the room's history (CapabilityProof) is left out, as it only opens rooms of events from
 * before `ev/capability`, which held their thoughts while they ran.
 */
export function liveRoomOpen(
  r: LiveRoomRecords,
  city: Offices & { readonly did?: string | undefined },
  linked?: ReadonlyMap<string, string>,
): boolean {
  const id = ref(r.event.by, r.event.key);
  const reviewers = reviewersOf(city);
  const turns = hostsOf(r.event, r.hosts, reviewers, linked, city.did, city.seatDids);
  const { body } = bodyOf(r.event, r.edits, turns, city);
  if (body.state === "removed" || body.state === "cancelled" || body.cancelled === true) return false;
  if (binnedOf(r.trash, reviewers).has(id)) return false;
  const caps = capabilitiesOf({
    event: id,
    creator: r.event.by,
    turns,
    city,
    records: r.capabilities,
    proofs: [],
    live: body.live === true,
  });
  return caps.live.enabled;
}

/** How long an event with no end runs. */
export const EVENT_SPAN_MS = 3 * 3_600_000;

/** How long a live event still counts as live after its end. */
export const LIVE_GRACE_MS = 12 * 3_600_000;

const RUNNERS: ReadonlySet<string> = new Set(["host", "steward"]);

/** Whether a person's role on an event's pages runs it: its host or a co-host. */
export const hostsEvent = (role: string): boolean => RUNNERS.has(role);

/** Where a page opened from an event's pages goes back to: the safe route in its `?from=`, or `fallback`. */
export const backTo = (fallback: InternalRoute): InternalRoute => readSafeFrom(location.search, fallback);

/** A stable tag for an event's path, which an app's draft for that event is keyed by. */
export function eventDraftTag(event: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < event.length; i++) {
    const c = event.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/** Whether an entry in `ev/hosts` names a Zu/web/stand-in DID rather than a plain display name. */
export const isAccountHost = (entry: string): boolean => entry.startsWith("did:");

/** Whether visitors may publish directly onto the city's calendar (default true until a reviewer turns it off). */
export function visitorsAllowed(city: CityView, policies: readonly Item<{ readonly allowVisitors: boolean }>[]): boolean {
  const policy = newestByReviewers(
    city,
    policies.filter((p) => p.key === "policy"),
  ).get("policy");
  return policy?.body.allowVisitors ?? true;
}

/** Who took an event off every app, and when. */
export interface Binned {
  readonly by: string;
  readonly at: number;
}

/** The events taken off every app, by ref: the newest ev/trash of each event by someone who may review now, when it says on. */
export function binnedOf(trash: readonly Item<TrashBody>[], reviewers: ReadonlySet<string>): Map<string, Binned> {
  const newest = new Map<string, Item<TrashBody>>();
  for (const t of trash) {
    if (!reviewers.has(t.by)) continue;
    const had = newest.get(t.key);
    if (!had || t.at > had.at || (t.at === had.at && compareCid(t.cid, had.cid) > 0)) newest.set(t.key, t);
  }
  const out = new Map<string, Binned>();
  for (const [key, t] of newest) if (t.body.on) out.set(key, { by: t.by, at: t.at });
  return out;
}

/** Names one record by who signed it and its key: `<did>~<key>`. It fits in a key and in a page's path. */
export const ref = (by: string, key: string): string => `${by}~${key}`;

export function parseRef(text: string): { by: string; key: string } | undefined {
  const at = text.indexOf("~");
  return at > 0 && at < text.length - 1 ? { by: text.slice(0, at), key: text.slice(at + 1) } : undefined;
}

/** Canonical human-readable URL segment (`[title-slug-]shortCode`) for an event. */
export const eventSlug = (
  ev: { readonly ref: string; readonly body: { readonly title: string } },
  peers?: ReadonlyMap<string, string> | Iterable<string>,
): string => recordSlug(ev.ref, ev.body.title, peers);

/** Resolves a URL segment (`[title-slug-]shortCode` or legacy `<did>~<key>`) against `events`. */
export const resolveEventSlug = <E extends { readonly ref: string; readonly body: { readonly title: string } }>(
  param: string,
  events: Iterable<E>,
  codes?: ReadonlyMap<string, string>,
): E | undefined =>
  resolveRecordSlug(
    param,
    events,
    (e) => e.ref,
    (e) => e.body.title,
    codes,
  );

/** Where an event stands on the city's calendar. */
export type Standing = "on" | "pending" | "declined" | "cancelled";

/** An event with what the city's records say about it. */
export interface Happening {
  readonly ref: string;
  readonly host: string;
  readonly key: string;
  readonly at: number;
  /** The event as its hosts last left it. */
  readonly body: EventBody;
  readonly standing: Standing;
  /** Why it was declined, when the reviewer said. */
  readonly why: string | undefined;
  /** Who said they are coming, in the order they said so. */
  readonly joined: readonly string[];
  /** Approved attendees (`going`): excludes pending or declined sign-ups when approval is required. */
  readonly approved?: readonly string[];
  /** Who signed up and still waits for a host's answer, when approval is required. */
  readonly pending?: readonly string[];
  /** Who a host saw there. */
  readonly seen: readonly string[];
  /** Who hosts it now, the first host first. */
  readonly hosts?: readonly string[];
  /** External source host ids mapped to resident DIDs via `sola/account` when no `ev/hosts` override exists. */
  readonly linkedHosts?: Readonly<Record<string, string>>;
  /** Who took it off every app, when someone did (only with `keepBinned`: otherwise it is not on the calendar). */
  readonly binned?: Binned;
  /** Kept by the city from V0.2 for an author who has not signed it again (kinds/v02.ts): nobody acts on it. */
  readonly archived?: true;
}

export type EventInitiator =
  | { readonly kind: "account"; readonly did: string }
  | {
      readonly kind: "external";
      readonly name: string;
      readonly id?: string;
      readonly url?: string;
      readonly image?: string;
    }
  | { readonly kind: "city_official"; readonly name: string };

export interface EventInitiatorCity extends Pick<CityView, "seatDids"> {
  readonly did?: string | undefined;
  readonly label?: string | undefined;
}

export interface EventInitiatorSourceHost {
  readonly id?: string | undefined;
  readonly name: string;
  readonly image?: string | undefined;
  readonly url?: string | undefined;
  readonly who?: string | undefined;
}

export interface EventInitiatorInput {
  readonly host: string;
  readonly hosts?: readonly string[] | undefined;
  readonly explicitHosts?: boolean | undefined;
  readonly linkedHosts?: Readonly<Record<string, string>> | undefined;
  readonly body?:
    | {
        readonly src?: { readonly host?: string; readonly group?: string; readonly url?: string; readonly from?: string } | undefined;
        readonly srcHosts?: readonly EventInitiatorSourceHost[] | undefined;
      }
    | undefined;
  readonly src?: { readonly host?: string; readonly group?: string; readonly url?: string; readonly from?: string } | null | undefined;
  readonly srcHosts?: readonly EventInitiatorSourceHost[] | undefined;
}

function compactHostToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_.-]+/g, "");
}

export function isCityOfficialHostName(name: string, cityLabel?: string): boolean {
  const token = compactHostToken(name);
  if (!token) return false;
  if (token === "zuchiangmai" || token === "zuzaluchiangmai" || token === "4seascommunity") return true;
  if (!cityLabel) return false;
  const label = compactHostToken(cityLabel);
  if (!label) return false;
  if (token === label) return true;
  if (label.startsWith("zuzalu") && label.length > 6 && token === `zu${label.slice(6)}`) return true;
  if (label.startsWith("zu") && !label.startsWith("zuzalu") && label.length > 2 && token === `zuzalu${label.slice(2)}`) return true;
  return false;
}

export function resolveEventInitiators(ev: EventInitiatorInput, city?: EventInitiatorCity): readonly EventInitiator[] {
  const cityDid = city?.did?.trim() || undefined;
  const cityLabel = city?.label?.trim() || undefined;
  const src = ev.body?.src ?? ev.src ?? undefined;
  const srcHosts = ev.body?.srcHosts ?? ev.srcHosts ?? [];
  const rawHosts = ev.hosts;
  const out: EventInitiator[] = [];
  const seenDids = new Set<string>();
  const seenExternal = new Set<string>();
  const seenOfficial = new Set<string>();

  const pushOfficial = (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    const key = compactHostToken(clean);
    if (seenOfficial.has(key)) return;
    seenOfficial.add(key);
    out.push({ kind: "city_official", name: clean });
  };

  const pushAccount = (rawDid: string) => {
    const resolved = city ? resolveCityDid(city, rawDid) : rawDid;
    if (cityDid && resolved === cityDid) {
      pushOfficial(cityLabel || resolved);
      return;
    }
    if (seenDids.has(resolved)) return;
    seenDids.add(resolved);
    out.push({ kind: "account", did: resolved });
  };

  const pushExternal = (entry: { readonly name: string; readonly id?: string; readonly url?: string; readonly image?: string }) => {
    const clean = entry.name.trim();
    if (!clean) return;
    if (isCityOfficialHostName(clean, cityLabel)) {
      pushOfficial(clean);
      return;
    }
    const key = compactHostToken(clean);
    if (seenExternal.has(key)) return;
    seenExternal.add(key);
    out.push({
      kind: "external",
      name: clean,
      ...(entry.id ? { id: entry.id } : {}),
      ...(entry.url ? { url: entry.url } : {}),
      ...(entry.image ? { image: entry.image } : {}),
    });
  };

  if (rawHosts && rawHosts.length > 0) {
    for (const raw of rawHosts) {
      const entry = raw.trim();
      if (!entry) continue;
      if (isAccountHost(entry)) {
        pushAccount(entry);
      } else if (isCityOfficialHostName(entry, cityLabel)) {
        pushOfficial(entry);
      } else {
        pushExternal({ name: entry });
      }
    }
    const preserveUnlinkedCoHosts =
      Boolean(src && srcHosts.length > 0) &&
      (ev.explicitHosts === false || (ev.explicitHosts !== true && Boolean(ev.linkedHosts && Object.keys(ev.linkedHosts).length > 0)));
    if (preserveUnlinkedCoHosts) {
      for (const h of srcHosts) {
        const linkedDid = h.who?.trim() || (h.id ? ev.linkedHosts?.[h.id] : undefined);
        if (linkedDid && seenDids.has(city ? resolveCityDid(city, linkedDid) : linkedDid)) continue;
        const cleanName = h.name.trim();
        if (!cleanName) continue;
        pushExternal({
          name: cleanName,
          ...(h.id ? { id: h.id } : {}),
          ...(h.url ? { url: h.url } : {}),
          ...(h.image ? { image: h.image } : {}),
        });
      }
    }
    return out;
  }

  if (src) {
    if (srcHosts.length > 0) {
      for (const h of srcHosts) {
        const linkedWho = h.who?.trim();
        if (linkedWho && isAccountHost(linkedWho)) {
          pushAccount(linkedWho);
          continue;
        }
        const cleanName = h.name.trim();
        if (!cleanName) continue;
        pushExternal({
          name: cleanName,
          ...(h.id ? { id: h.id } : {}),
          ...(h.url ? { url: h.url } : {}),
          ...(h.image ? { image: h.image } : {}),
        });
      }
      return out;
    }
    const srcHost = src.host?.trim() ?? "";
    if (srcHost !== "") {
      pushExternal({ name: srcHost, ...(src.url ? { url: src.url } : {}) });
      return out;
    }
    const srcGroup = src.group?.trim() ?? "";
    if (srcGroup !== "") {
      const isCitySelf = city ? isCitySelfCredit({ name: srcGroup }, city) : false;
      const isZcm = compactHostToken(srcGroup) === "zuchiangmai" || compactHostToken(srcGroup) === "zuzaluchiangmai";
      if (!isCitySelf && !isZcm) {
        pushExternal({ name: srcGroup, ...(src.url ? { url: src.url } : {}) });
        return out;
      }
    }
    return [];
  }

  const rawHost = ev.host.trim();
  if (!rawHost) return [];
  if (isAccountHost(rawHost)) {
    const resolved = city ? resolveCityDid(city, rawHost) : rawHost;
    if (cityDid && resolved === cityDid) return [];
    return [{ kind: "account", did: resolved }];
  }
  if (isCityOfficialHostName(rawHost, cityLabel)) {
    return [{ kind: "city_official", name: rawHost }];
  }
  return [{ kind: "external", name: rawHost }];
}

export function eventInitiatorDids(ev: EventInitiatorInput, city?: EventInitiatorCity): readonly string[] {
  return resolveEventInitiators(ev, city)
    .filter((entry): entry is Extract<EventInitiator, { readonly kind: "account" }> => entry.kind === "account")
    .map((entry) => entry.did);
}

export function resolveEventPerformers(
  ev: { readonly body: { readonly agenda?: readonly Pick<AgendaPart, "at" | "who" | "by">[] | undefined } },
  linkedWorks?: readonly { readonly creator?: readonly Creator[] | undefined }[],
  city?: CityCreditScope,
): readonly Creator[] {
  const out: Creator[] = [];
  const indexByDid = new Map<string, number>();
  const indexByName = new Map<string, number>();

  const push = (person: Creator) => {
    if (person.type === "Organization") return;
    const rawDid = person.did?.trim();
    const did = rawDid && isCreatorDid(rawDid) ? (city ? resolveCityDid(city, rawDid) : rawDid) : undefined;
    const name = person.name?.trim().replace(/\s+/gu, " ") || undefined;
    const candidate: Creator = {
      ...(did ? { did } : {}),
      ...(name ? { name } : {}),
      ...(person.url ? { url: person.url } : {}),
    };
    if (!candidate.did && !candidate.name) return;
    if (city && isCitySelfCredit(candidate, city)) return;
    const normName = name ? name.toLowerCase() : undefined;
    if (did) {
      const existingIdx = indexByDid.get(did);
      if (existingIdx !== undefined) {
        const existing = out[existingIdx];
        if (existing && !existing.name && name) {
          out[existingIdx] = { ...existing, name };
          if (normName && !indexByName.has(normName)) indexByName.set(normName, existingIdx);
        }
        return;
      }
      if (normName) {
        const byNameIdx = indexByName.get(normName);
        if (byNameIdx !== undefined) {
          const existing = out[byNameIdx];
          if (existing && !existing.did) {
            out[byNameIdx] = { ...existing, did };
            indexByDid.set(did, byNameIdx);
            return;
          }
        }
      }
      const idx = out.length;
      out.push(candidate);
      indexByDid.set(did, idx);
      if (normName && !indexByName.has(normName)) indexByName.set(normName, idx);
      return;
    }
    if (normName && indexByName.has(normName)) return;
    const idx = out.length;
    out.push(candidate);
    if (normName) indexByName.set(normName, idx);
  };

  for (const part of [...(ev.body.agenda ?? [])].sort((a, b) => a.at - b.at)) {
    push({ ...(part.by ? { did: part.by } : {}), ...(part.who ? { name: part.who } : {}) });
  }
  for (const work of linkedWorks ?? []) {
    for (const person of work.creator ?? []) {
      if (classifyCreatorRole(person.roleName, "speaker") !== "speaker") continue;
      push(person);
    }
  }
  return out;
}

/** The offices a record about an event is judged by: who holds them now, and who held them when. A CityView gives both. */
export type Offices = Pick<CityView, "holders" | "terms" | "seatDids">;

/** Who may review a city's events now: its curators and coordinators. */
export const reviewersOf = (city: Offices): Set<string> => new Set([...city.holders.curator, ...city.holders.coordinator]);

/**
 * Whether `did` could review the city's events at `at`: a curator or coordinator once the governance records signed
 * by then were applied (CityView.terms). A view made without the chain knows only the offices now, and answers by them.
 */
export function reviewerAt(city: CityView, did: string, at: number): boolean {
  const terms = city.terms;
  if (terms === undefined) return city.holders.curator.includes(did) || city.holders.coordinator.includes(did);
  return heldAt(terms, did, "curator", at) || heldAt(terms, did, "coordinator", at);
}

/**
 * Whether `did` was a coordinator of the city at `at` (now, when no time is given): once the governance records signed
 * by then were applied (CityView.terms). A view made without the chain knows only the offices now, and answers by them.
 */
export function coordinatorAt(city: Offices, did: string, at = Number.POSITIVE_INFINITY): boolean {
  const terms = city.terms;
  if (terms === undefined) return city.holders.coordinator.includes(did);
  return heldAt(terms, did, "coordinator", at);
}

/**
 * The newest record of each key among those whose signer could review the city's events when they signed it
 * (reviewerAt). Such a record keeps counting after its signer leaves office, until a newer one that counts takes its
 * place; one signed by someone who could not review then never counts, even once they are appointed. What each path
 * refers to is the store's: its signer's newer record, or a removal, replaces it there.
 */
export function newestByReviewers<T>(city: CityView, items: readonly Item<T>[]): Map<string, Item<T>> {
  const out = new Map<string, Item<T>>();
  for (const item of items) {
    if (!reviewerAt(city, item.by, item.at)) continue;
    const had = out.get(item.key);
    if (!had || item.at > had.at || (item.at === had.at && compareCid(item.cid, had.cid) > 0)) out.set(item.key, item);
  }
  return out;
}

/**
 * A group's automatic intake from Social Layer (market/sola's sola/auto, key: the group's id). `key` names the taker:
 * the city's own DID, whose host signs the events it takes in (packages/host sola-intake.ts). The grant that holds for
 * a group is the newest whose signer could review when they signed it (newestByReviewers).
 */
export const IntakeGrants = record("sola/auto", s.object({ on: s.boolean(), key: s.optional(s.string(512)) }));

const SourceAccountBody = s.object({ from: s.string(40), who: s.string(512), on: s.boolean() });
export type SourceAccountBody = Infer<typeof SourceAccountBody>;

/** Links an external platform account id (such as a Social Layer user id) to a resident DID. */
export const SourceAccounts = record("sola/account", SourceAccountBody);

const who = (city: Pick<CityView, "seatDids"> | undefined, links: V02Links, did: string): string => resolveCityDid(city, links.did(did));

/** Active external-account-to-resident DID mappings signed by reviewers (newest per account id). */
export function linkedSourceAccounts(
  city: CityView,
  accounts: readonly Item<SourceAccountBody>[],
  links: V02Links = NO_LINKS,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const [id, rec] of newestByReviewers(city, accounts)) {
    const person = who(city, links, rec.body.who);
    if (rec.body.on === true && isAccountHost(person)) out.set(id, person);
  }
  return out;
}

/** Resident DIDs matched from an imported event's `srcHosts` through `sola/account` mappings. */
export function sourceLinkedHosts(body: EventBody, linked?: ReadonlyMap<string, string>): string[] {
  if (!body.src || !linked || linked.size === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const h of body.srcHosts ?? []) {
    if (!h.id) continue;
    const did = linked.get(h.id);
    if (did && !seen.has(did)) {
      seen.add(did);
      out.push(did);
    }
  }
  return out;
}

/**
 * Whether an event the city itself signed is on the calendar without a review: it was taken in from a Social Layer
 * group, and the intake grant for that group holds, that is, the newest sola/auto for the group by someone who could
 * review the city's events when they signed it (newestByReviewers) is on and hands the intake to this city. Its signer
 * may have left office since (zumind 0152). As V0.2 listed what its intake key signed (lib/ev.js: review "ok" for
 * autoBy). Without such a grant it waits for a review like any other.
 */
export function takenInNow(city: CityView, event: Item<EventBody>, grants: readonly Item<{ on: boolean; key?: string }>[]): boolean {
  const gid = event.body.src?.gid;
  if (event.by !== city.did || gid === undefined || gid === "") return false;
  const forGroup = grants.filter((g) => g.key === gid);
  const grant = newestByReviewers(city, forGroup).get(gid);
  return grant?.body.on === true && grant.body.key === city.did;
}

/** One change to an event's host list: from `at` on, these host it. */
export interface HostTurn {
  readonly at: number;
  readonly by: string;
  readonly hosts: readonly string[];
}

/**
 * The event's host list over time. Native events start with their creator alone;
 * imported events (`body.src`) start with resident DIDs linked via `sola/account`
 * (or empty when none are linked, never the importer); an event the city (`city`, its DID) signs without a source,
 * one it took over from V0.2, starts with no one. An ev/hosts record counts
 * when any current account host on the list signs it (keeping at least one
 * account host), or when someone who may review the city's events signs it
 * (taken as written). Plain non-DID entries are display-only names.
 */
export function hostsOf(
  event: Item<EventBody>,
  lists: readonly Item<HostsBody>[],
  reviewers: ReadonlySet<string>,
  linked?: ReadonlyMap<string, string>,
  city?: string,
  seatDids?: Readonly<Record<string, string>>,
): HostTurn[] {
  const id = ref(event.by, event.key);
  let cur: readonly string[] = event.body.src ? sourceLinkedHosts(event.body, linked) : event.by === city ? [] : [event.by];
  const turns: HostTurn[] = [{ at: Number.NEGATIVE_INFINITY, by: event.by, hosts: cur }];
  const mine = lists.filter((l) => l.key === id).sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
  const seatCity = seatDids ? { seatDids } : undefined;
  for (const list of mine) {
    const named = [...new Set(list.body.hosts.map((x) => resolveCityDid(seatCity, x.trim())).filter((x) => x !== ""))];
    if (reviewers.has(list.by)) cur = named;
    else if (isAccountHost(list.by) && cur.includes(list.by)) cur = named.some(isAccountHost) ? named : [list.by, ...named];
    else continue;
    turns.push({ at: list.at, by: list.by, hosts: cur });
  }
  return turns;
}

/** Whether `who` was on the host list at `at` (now, when no time is given). */
export function hostAt(turns: readonly HostTurn[], who: string, at = Number.POSITIVE_INFINITY): boolean {
  if (!isAccountHost(who)) return false;
  let cur: readonly string[] = [];
  for (const turn of turns) {
    if (turn.at > at) break;
    cur = turn.hosts;
  }
  return cur.includes(who);
}

/**
 * Whether `who` ran the event at `at` (now, when no time is given): on its host list then, or a coordinator of the
 * city then (coordinatorAt). Every record that changes an event, its guests, its check-ins or its capabilities counts
 * by this at the time it was signed, so what a co-host or a coordinator did stays done after they leave. A coordinator
 * runs every event of the city without being on its list; a curator reviews events and does not run them.
 */
export function runsAt(turns: readonly HostTurn[], city: Offices, who: string, at = Number.POSITIVE_INFINITY): boolean {
  return hostAt(turns, who, at) || coordinatorAt(city, who, at);
}

function resolveDidList(city: Offices, list: readonly string[] | undefined): readonly string[] | undefined {
  if (!list || !city.seatDids) return undefined;
  let changed = false;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const next = isAccountHost(entry) ? resolveCityDid(city, entry) : entry;
    if (next !== entry) changed = true;
    if (seen.has(next)) {
      changed = true;
      continue;
    }
    seen.add(next);
    out.push(next);
  }
  return changed ? out : undefined;
}

/** The event as those who run it last left it: the newest of its own record and the edits signed by someone who ran it then (runsAt). */
export function bodyOf(
  event: Item<EventBody>,
  edits: readonly Item<EventBody>[],
  turns: readonly HostTurn[],
  city: Offices,
): { body: EventBody; at: number } {
  const id = ref(event.by, event.key);
  let best = { body: event.body, at: event.at };
  for (const edit of edits) {
    if (edit.key !== id || !runsAt(turns, city, edit.by, edit.at)) continue;
    if (edit.at > best.at) best = { body: edit.body, at: edit.at };
  }
  if (!city.seatDids) return best;
  let agendaChanged = false;
  const resolvedAgenda = best.body.agenda?.map((part) => {
    if (!part.by || !isAccountHost(part.by)) return part;
    const nextBy = resolveCityDid(city, part.by);
    if (nextBy === part.by) return part;
    agendaChanged = true;
    return { ...part, by: nextBy };
  });
  let guestsChanged = false;
  const seenGuests = new Set<string>();
  const resolvedGuests: Guest[] = [];
  for (const g of best.body.guests ?? []) {
    const nextWho = resolveCityDid(city, g.who);
    if (nextWho !== g.who) guestsChanged = true;
    if (seenGuests.has(nextWho)) {
      guestsChanged = true;
      continue;
    }
    seenGuests.add(nextWho);
    resolvedGuests.push(nextWho === g.who ? g : { ...g, who: nextWho });
  }
  const resolvedCrew = resolveDidList(city, best.body.crew);
  const resolvedMods = resolveDidList(city, best.body.mods);
  const { agent, contributor } = best.body;
  const projectedAgent =
    agent &&
    pruneAgentCollaborators(
      { agent, ...(contributor ? { contributor } : {}) },
      [
        ...(resolvedAgenda ?? []).flatMap((part) => (part.by ? [{ did: part.by }] : [])),
        ...(turns.at(-1)?.hosts ?? []).map((did) => ({ did })),
      ],
      city.seatDids,
    ).agent;
  if (!agendaChanged && !guestsChanged && !resolvedCrew && !resolvedMods && !projectedAgent) return best;
  return {
    body: {
      ...best.body,
      ...(agendaChanged && resolvedAgenda ? { agenda: resolvedAgenda } : {}),
      ...(guestsChanged ? { guests: resolvedGuests } : {}),
      ...(resolvedCrew ? { crew: resolvedCrew } : {}),
      ...(resolvedMods ? { mods: resolvedMods } : {}),
      ...(projectedAgent ? { agent: projectedAgent } : {}),
    },
    at: best.at,
  };
}

/** `items` grouped by `keyOf`, each group in the order the items were given. */
export function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = out.get(key);
    if (list) list.push(item);
    else out.set(key, [item]);
  }
  return out;
}

/** Records grouped by their key (an event's ref, for the records written about one event), in the order given. */
export const byKey = <T>(items: readonly Item<T>[]): Map<string, Item<T>[]> => groupBy(items, (item) => item.key);

/**
 * The check-ins that may be of each event, by the event's ref, each list in the order given: one naming its event
 * (`body.event`) under that event; one written before co-hosts (`<event key>~<who>`, no `body.event`) under every
 * event of its signer whose key its own key starts with, followed by `~`. `checkedIn` and the events fold read one
 * event's list instead of every check-in in the city.
 */
export function seenByEvent(seen: readonly Item<SeenBody>[]): Map<string, Item<SeenBody>[]> {
  const out = new Map<string, Item<SeenBody>[]>();
  const put = (id: string, x: Item<SeenBody>): void => {
    const list = out.get(id);
    if (list) list.push(x);
    else out.set(id, [x]);
  };
  for (const x of seen) {
    if (x.body.event !== undefined) put(x.body.event, x);
    else for (let i = x.key.indexOf("~"); i >= 0; i = x.key.indexOf("~", i + 1)) put(ref(x.by, x.key.slice(0, i)), x);
  }
  return out;
}

const NONE: readonly never[] = [];

/** Who is checked in: the word of those who ran the event then (runsAt) on each person, in time order; an undo takes the person off. */
export function checkedIn(
  event: Item<EventBody>,
  seen: readonly Item<SeenBody>[],
  turns: readonly HostTurn[],
  city: Offices,
): Map<string, Item<SeenBody>> {
  const id = ref(event.by, event.key);
  const mine = seen
    .filter((x) => (x.body.event === undefined ? x.by === event.by && x.key.startsWith(`${event.key}~`) : x.body.event === id))
    .filter((x) => runsAt(turns, city, x.by, x.at))
    .sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
  const out = new Map<string, Item<SeenBody>>();
  for (const x of mine) {
    const person = resolveCityDid(city, x.body.who);
    if (x.body.undo === true) out.delete(person);
    else if (!out.has(person)) out.set(person, x);
  }
  return out;
}

/** Collects each host DID's earliest active reviewer approval timestamp (`ev/review { ok: true }`). */
export function approvedHostSinceFromReviews(
  reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[],
  reviewers: ReadonlySet<string>,
): ReadonlyMap<string, number> {
  const latestByEvent = new Map<string, Item<{ readonly ok: boolean; readonly why?: string }>>();
  for (const rev of reviews) {
    if (!reviewers.has(rev.by)) continue;
    const prev = latestByEvent.get(rev.key);
    if (!prev || rev.at > prev.at || (rev.at === prev.at && compareCid(rev.cid, prev.cid) > 0)) {
      latestByEvent.set(rev.key, rev);
    }
  }
  const hosts = new Map<string, number>();
  for (const [eventId, rev] of latestByEvent) {
    if (!rev.body.ok) continue;
    const sep = eventId.indexOf("~");
    if (sep <= 0) continue;
    const host = eventId.slice(0, sep);
    const prev = hosts.get(host);
    if (prev === undefined || rev.at < prev) hosts.set(host, rev.at);
  }
  return hosts;
}

/** Collects host DIDs whose event has an active reviewer approval (`ev/review { ok: true }`). */
export function approvedHostsFromReviews(
  reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[],
  reviewers: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(approvedHostSinceFromReviews(reviews, reviewers).keys());
}

/**
 * Folds the record types into the calendar. Pure: the same records and offices give the same calendar. The records
 * about events are grouped by the event they are about first, so each event reads only its own: the work grows with
 * the records, not with events times records.
 */
export function calendar(
  city: CityView,
  events: readonly Item<EventBody>[],
  joins: readonly Item<object>[],
  seen: readonly Item<SeenBody>[],
  reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[],
  more: {
    readonly edits?: readonly Item<EventBody>[];
    readonly hosts?: readonly Item<HostsBody>[];
    readonly trash?: readonly Item<TrashBody>[];
    readonly decisions?: readonly Item<DecisionBody>[];
    readonly selfCheckins?: readonly Item<SelfCheckinBody>[];
    readonly keepBinned?: boolean;
    readonly links?: V02Links;
    readonly listedBefore?: (event: Item<EventBody>) => boolean;
    readonly grants?: readonly Item<{ on: boolean; key?: string }>[];
    readonly accounts?: readonly Item<SourceAccountBody>[];
    readonly allowVisitors?: boolean;
    readonly verifiedHosts?: ReadonlySet<string>;
    readonly verifiedHostSince?: ReadonlyMap<string, number>;
  } = {},
): Happening[] {
  const mayReview = reviewersOf(city);
  const approvedHostSince = approvedHostSinceFromReviews(reviews, mayReview);
  const residents = new Set(city.residents);
  const bin = binnedOf(more.trash ?? [], mayReview);
  const links = more.links ?? NO_LINKS;
  const linked = linkedSourceAccounts(city, more.accounts ?? NONE, links);
  const hostsBy = byKey(more.hosts ?? []);
  const editsBy = byKey(more.edits ?? []);
  const reviewsBy = byKey(reviews);
  const joinsBy = byKey(joins);
  const seenBy = seenByEvent(seen);
  const selfBy = byKey(more.selfCheckins ?? []);
  const decisionsBy = more.decisions ? groupBy(more.decisions, (d) => d.body.event) : undefined;
  const grantsBy = byKey(more.grants ?? []);
  return events
    .map((event): Happening | undefined => {
      const id = ref(event.by, event.key);
      const archived = event.archived === true;
      if (archived && event.listed !== true) return undefined;
      const turns = hostsOf(event, hostsBy.get(id) ?? NONE, mayReview, linked, city.did, city.seatDids);
      const { body } = archived ? { body: event.body } : bodyOf(event, editsBy.get(id) ?? NONE, turns, city);
      if (body.state === "removed" || body.kind === "season") return undefined;
      const binned = bin.get(id);
      if (binned && !more.keepBinned) return undefined;
      const review = archived
        ? undefined
        : (reviewsBy.get(id) ?? NONE).filter((r) => mayReview.has(r.by)).sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid))[0];
      const since = more.verifiedHostSince !== undefined ? more.verifiedHostSince.get(event.by) : approvedHostSince.get(event.by);
      const hostVerified = more.verifiedHosts?.has(event.by) === true || (since !== undefined && event.at >= since);
      const needsNone =
        archived ||
        mayReview.has(event.by) ||
        more.listedBefore?.(event) === true ||
        (event.by === city.did
          ? takenInNow(city, event, grantsBy.get(event.body.src?.gid ?? "") ?? NONE)
          : residents.has(event.by) || (more.allowVisitors !== false && hostVerified));
      const reviewed: Standing = review ? (review.body.ok ? "on" : "declined") : needsNone ? "on" : "pending";
      const cancelled = body.cancelled === true || body.state === "cancelled";
      const standing: Standing = reviewed === "on" && cancelled ? "cancelled" : reviewed;
      const rawJoined = [...(joinsBy.get(id) ?? NONE)].sort((a, b) => a.at - b.at);
      const joinedList = [...new Set(rawJoined.map((j) => who(city, links, j.by)))];
      let approvedList: string[] | undefined;
      let pendingList: string[] | undefined;
      if (decisionsBy) {
        const approveSince = body.approve === true ? (body.approveSince ?? 0) : Number.POSITIVE_INFINITY;
        const hostDecisions = (decisionsBy.get(id) ?? NONE)
          .filter((d) => runsAt(turns, city, d.by, d.at))
          .sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
        const verdict = new Map<string, boolean>();
        for (const d of hostDecisions) verdict.set(who(city, links, d.body.who), d.body.ok);
        const approved = new Set<string>();
        for (const g of body.guests ?? []) approved.add(who(city, links, g.who));
        for (const j of rawJoined) {
          const person = who(city, links, j.by);
          const v = verdict.get(person);
          if (v === true || (v === undefined && j.at < approveSince)) approved.add(person);
        }
        approvedList = [...approved];
        if (body.approve === true) pendingList = joinedList.filter((person) => !approved.has(person) && !verdict.has(person));
      }
      const seenSet = new Set<string>(checkedIn(event, seenBy.get(id) ?? NONE, turns, city).keys());
      if (body.checkin === "self" && body.checkinCode) {
        const allowedSet = new Set(approvedList ?? joinedList);
        for (const sc of selfBy.get(id) ?? NONE) {
          if (sc.body.undo === true || sc.body.code !== body.checkinCode) continue;
          const person = who(city, links, sc.by);
          if (body.approve === true && !allowedSet.has(person)) continue;
          seenSet.add(person);
        }
      }
      const linkedHosts: Record<string, string> = {};
      if (body.src && turns.length === 1 && linked.size > 0) {
        for (const h of body.srcHosts ?? []) {
          if (!h.id) continue;
          const did = linked.get(h.id);
          if (did) linkedHosts[h.id] = did;
        }
      }
      return {
        ref: id,
        host: event.by,
        key: event.key,
        at: event.at,
        body,
        standing,
        why: review?.body.why,
        joined: joinedList,
        ...(approvedList ? { approved: approvedList } : {}),
        ...(pendingList ? { pending: pendingList } : {}),
        seen: [...seenSet],
        hosts: turns.at(-1)?.hosts ?? [],
        ...(Object.keys(linkedHosts).length > 0 ? { linkedHosts } : {}),
        ...(binned ? { binned } : {}),
        ...(archived ? { archived: true as const } : {}),
      };
    })
    .filter((e): e is Happening => e !== undefined)
    .sort((a, b) => a.body.start - b.body.start);
}

/**
 * A city's event records as every app that shows its calendar reads them from its own slice of held records: each
 * kind parsed once, with what the city keeps from V0.2 (kinds/v02.ts) where the calendar counts it.
 */
export interface EventRecords {
  readonly v02: V02Archive;
  /** ev/event, with the events the city keeps from V0.2. */
  readonly events: readonly Item<EventBody>[];
  /** ev/join, with V0.2's sign-ups. */
  readonly joins: readonly Item<object>[];
  readonly seen: readonly Item<SeenBody>[];
  readonly selfCheckins: readonly Item<SelfCheckinBody>[];
  readonly decisions: readonly Item<DecisionBody>[];
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
  readonly edits: readonly Item<EventBody>[];
  /** ev/hosts, with V0.2's. */
  readonly hosts: readonly Item<HostsBody>[];
  /** ev/trash, with V0.2's takings-off. */
  readonly trash: readonly Item<TrashBody>[];
  readonly grants: readonly Item<{ on: boolean; key?: string }>[];
  readonly accounts?: readonly Item<SourceAccountBody>[];
  readonly policies: readonly Item<{ allowVisitors: boolean }>[];
}

/** Held records by their type, each list in the order given. */
export const heldByType = (held: readonly HeldRecord[]): Map<string, HeldRecord[]> => groupBy(held, (h) => h.header.type);

/** Parses a city's event records from a held slice in one pass over it (EventRecords). */
export function eventRecordsOf(
  held: readonly HeldRecord[],
  city: string,
  v02: V02Archive = v02FromHeld(held, city),
  byType: ReadonlyMap<string, readonly HeldRecord[]> = heldByType(held),
): EventRecords {
  const of = <T>(kind: RecordType<T>): Item<T>[] => parseHeld(byType.get(kind.type) ?? NONE, kind, city);
  return {
    v02,
    events: v02.with(Events, of(Events)),
    joins: v02.with(Joins, of(Joins)),
    seen: of(Seen),
    selfCheckins: of(SelfCheckins),
    decisions: v02.with(Decisions, of(Decisions)),
    reviews: of(Reviews),
    edits: of(Edits),
    hosts: v02.with(HostLists, of(HostLists)),
    trash: v02.with(Trash, of(Trash)),
    grants: of(IntakeGrants),
    accounts: of(SourceAccounts),
    policies: of(VisitorPolicy).filter((p) => p.key === "policy"),
  };
}

/** The city's calendar from its event records (calendar), as every app that shows it folds it. */
export function calendarOf(
  city: CityView,
  r: EventRecords,
  options?: {
    readonly keepBinned?: boolean;
    readonly verifiedHosts?: ReadonlySet<string>;
    readonly verifiedHostSince?: ReadonlyMap<string, number>;
  },
): Happening[] {
  return calendar(city, r.events, r.joins, r.seen, r.reviews, {
    edits: r.edits,
    hosts: r.hosts,
    trash: r.trash,
    decisions: r.decisions,
    selfCheckins: r.selfCheckins,
    links: r.v02.links,
    listedBefore: (event) => r.v02.listedBefore(event),
    grants: r.grants,
    ...(r.accounts ? { accounts: r.accounts } : {}),
    allowVisitors: visitorsAllowed(city, r.policies),
    ...(options?.keepBinned ? { keepBinned: true } : {}),
    ...(options?.verifiedHosts ? { verifiedHosts: options.verifiedHosts } : {}),
    ...(options?.verifiedHostSince ? { verifiedHostSince: options.verifiedHostSince } : {}),
  });
}

/** Per-event DIDs whose host check-in carry an undo record (`ev/seen { undo: true }`). */
export function uncheckedOf(city: CityView, r: EventRecords): ReadonlyMap<string, ReadonlySet<string>> {
  const reviewers = reviewersOf(city);
  const linked = linkedSourceAccounts(city, r.accounts ?? NONE, r.v02.links);
  const hostsBy = byKey(r.hosts);
  const seenBy = seenByEvent(r.seen.filter((x) => x.body.undo === true));
  const out = new Map<string, Set<string>>();
  for (const event of r.events) {
    const id = ref(event.by, event.key);
    const undos = seenBy.get(id);
    if (!undos) continue;
    const turns = hostsOf(event, hostsBy.get(id) ?? NONE, reviewers, linked, city.did, city.seatDids);
    for (const x of undos) {
      const own = x.body.event === undefined ? x.by === event.by && x.key.startsWith(`${event.key}~`) : x.body.event === id;
      if (!own || !runsAt(turns, city, x.by, x.at)) continue;
      const set = out.get(id) ?? new Set<string>();
      set.add(resolveCityDid(city, x.body.who));
      out.set(id, set);
    }
  }
  return out;
}

/** Shared read-only calendar snapshot published on `domain.events` (`calendar`). */
export interface DomainCalendarSnap {
  readonly ready: boolean;
  readonly happenings: readonly Happening[];
  readonly seasonRefs?: ReadonlySet<string>;
  readonly unchecked?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly places?: readonly Item<SpacePlacesBody>[];
  readonly hereEvent?: (ref: string) => string;
}

/** Extracts the shared `calendar` `Source` from an optional `domain.events` service when present. */
export function domainCalendarOf(domainEvents: unknown): Source<DomainCalendarSnap> | undefined {
  if (domainEvents === null || typeof domainEvents !== "object") return undefined;
  const candidate = (domainEvents as { readonly calendar?: unknown }).calendar;
  return isSource(candidate) ? (candidate as Source<DomainCalendarSnap>) : undefined;
}

/** Resolves once the shared `domain.events` calendar source has completed its initial projection pass. */
export async function domainCalendarReady(calendar: Source<DomainCalendarSnap>): Promise<DomainCalendarSnap> {
  const now = calendar.getSnapshot();
  if (now.ready) return now;
  return new Promise<DomainCalendarSnap>((resolve) => {
    const stop = calendar.subscribe(() => {
      const next = calendar.getSnapshot();
      if (next.ready) {
        stop();
        resolve(next);
      }
    });
  });
}

/** Fold the city's calendar synchronously from a held record slice (pure, no store queries). */
export function calendarFromHeld(
  held: readonly HeldRecord[],
  city: CityView,
  v02?: V02Archive,
  options?: { readonly keepBinned?: boolean },
): Happening[] {
  return calendarOf(city, eventRecordsOf(held, city.did, v02), options);
}

export function seasonRefsOf(
  city: CityView,
  r: Pick<EventRecords, "v02" | "events" | "edits" | "hosts" | "trash" | "accounts">,
): Set<string> {
  const mayReview = reviewersOf(city);
  const bin = binnedOf(r.trash, mayReview);
  const linked = linkedSourceAccounts(city, r.accounts ?? NONE, r.v02.links);
  const hostsBy = byKey(r.hosts);
  const editsBy = byKey(r.edits);
  const out = new Set<string>();
  for (const event of r.events) {
    const id = ref(event.by, event.key);
    const archived = event.archived === true;
    if (archived && event.listed !== true) continue;
    const turns = hostsOf(event, hostsBy.get(id) ?? NONE, mayReview, linked, city.did, city.seatDids);
    const { body } = archived ? { body: event.body } : bodyOf(event, editsBy.get(id) ?? NONE, turns, city);
    if (body.state === "removed" || bin.get(id) || body.kind !== "season") continue;
    out.add(id);
    out.add(r.v02.here(id));
  }
  return out;
}

export function seasonRefsFromHeld(
  held: readonly HeldRecord[],
  city: CityView,
  v02: V02Archive = v02FromHeld(held, city.did),
): Set<string> {
  const byType = heldByType(held);
  const of = <T>(kind: RecordType<T>): Item<T>[] => parseHeld(byType.get(kind.type) ?? NONE, kind, city.did);
  return seasonRefsOf(city, {
    v02,
    events: v02.with(Events, of(Events)),
    edits: of(Edits),
    hosts: v02.with(HostLists, of(HostLists)),
    trash: v02.with(Trash, of(Trash)),
    accounts: of(SourceAccounts),
  });
}

/**
 * The capabilities of every event in a held record slice, by the event's ref, folded as 活动 folds them
 * (capabilitiesOf): the `ev/capability` records of its creator and of those who run it now, then the history the slice holds
 * (PROOF_TYPES records and the event's own live switch). An app that shows an event's capability reads it here and
 * never recomputes it; one whose slice lacks a proof type only misses that proof.
 */
export function capabilitiesFromHeld(
  held: readonly HeldRecord[],
  city: CityView,
  v02?: V02Archive,
): ReadonlyMap<string, EventCapabilityMap> {
  const byType = heldByType(held);
  const r = eventRecordsOf(held, city.did, v02, byType);
  const reviewers = reviewersOf(city);
  const linked = linkedSourceAccounts(city, r.accounts ?? NONE, r.v02.links);
  const hostsBy = byKey(r.hosts);
  const editsBy = byKey(r.edits);
  const recordsBy = groupBy(parseHeld(byType.get(EventCapabilities.type) ?? NONE, EventCapabilities, city.did), (c) => c.body.event);
  const proofsBy = new Map<string, CapabilityProof[]>();
  for (const type of PROOF_TYPES) {
    for (const h of byType.get(type) ?? NONE) {
      const proof = proofOf(type, h.body);
      if (!proof) continue;
      const item = { ...proof, by: h.header.by, at: Number(h.header.at) };
      const list = proofsBy.get(proof.event);
      if (list) list.push(item);
      else proofsBy.set(proof.event, [item]);
    }
  }
  const out = new Map<string, EventCapabilityMap>();
  for (const event of r.events) {
    const id = ref(event.by, event.key);
    const archived = event.archived === true;
    if (archived && event.listed !== true) continue;
    const turns = hostsOf(event, hostsBy.get(id) ?? NONE, reviewers, linked, city.did, city.seatDids);
    const { body } = archived ? { body: event.body } : bodyOf(event, editsBy.get(id) ?? NONE, turns, city);
    out.set(
      id,
      capabilitiesOf({
        event: id,
        creator: event.by,
        turns,
        city,
        records: recordsBy.get(id) ?? NONE,
        proofs: proofsBy.get(id) ?? NONE,
        live: body.live === true,
      }),
    );
  }
  return out;
}

/**
 * Reads the city's calendar from its host. An event a curator or coordinator took off every app is not on it. The
 * events the city keeps from V0.2 (kinds/v02.ts) are on it as V0.2 listed them, with V0.2's sign-ups; `v02` is that
 * archive when the caller has read it already, with the readings of ev/* (readV02's `read`).
 */
export async function readCalendar(store: AppServices["store"], city: CityView, v02?: V02Archive): Promise<Happening[]> {
  const to = city.did;
  const [events, joins, seen, selfCheckins, decisions, reviews, edits, hosts, trash, old, grants, accounts, policies] = await Promise.all([
    Events.list(store, { to }),
    Joins.list(store, { to }),
    Seen.list(store, { to }),
    SelfCheckins.list(store, { to }),
    Decisions.list(store, { to }),
    Reviews.list(store, { to }),
    Edits.list(store, { to }),
    HostLists.list(store, { to }),
    Trash.list(store, { to }),
    v02 ?? readV02(store, to, ["ev/*"]),
    IntakeGrants.list(store, { to }),
    SourceAccounts.list(store, { to }),
    VisitorPolicy.list(store, { to, key: "policy" }),
  ]);
  return calendar(city, old.with(Events, events), old.with(Joins, joins), seen, reviews, {
    edits,
    hosts: old.with(HostLists, hosts),
    trash: old.with(Trash, trash),
    decisions: old.with(Decisions, decisions),
    selfCheckins,
    links: old.links,
    listedBefore: (event) => old.listedBefore(event),
    grants,
    accounts,
    allowVisitors: visitorsAllowed(city, policies),
  });
}

const isEventHeldType = (type: string): boolean => type.startsWith("ev/") || type === "v02/link" || type === SourceAccounts.type;

/** The held records of a `latest()` table, in the text order of their CIDs, each CID encoded once already at fold time. */
export function heldInCidOrder(state: Paths<HeldRecord>): HeldRecord[] {
  return entriesOf(state)
    .slice()
    .sort((a, b) => (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0))
    .map((e) => e.value);
}

/**
 * Pure order-invariant fold of the city's event records (`ev/*`), Social Layer account links (`sola/account`),
 * and its V0.2 links, as held records sorted by CID:
 * an app that only needs the city's events registers this under its own `key` and reads them with calendarFromHeld.
 */
export function eventHeldUnit(city: string, key: string): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  return {
    key,
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: SourceAccounts.type },
      { to: city, by: city, type: "v02/link" },
    ],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isEventHeldType(rec.header.type)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view: heldInCidOrder,
  };
}
