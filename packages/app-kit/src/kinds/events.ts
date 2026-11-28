// The record types of a city's events, shared by every app that reads the
// calendar (活动, 策展, 广场, 现场, 录制, 回声…). One definition, so
// apps agree on what an event is without importing one another's code.
//
//   ev/event   by its host, to the city; key: the event's own key
//   ev/join    by who is coming, to the city; key: the event's ref
//   ev/seen    by a host, to the city; key: <event key>~<who>: this person came
//              (body.event names the event's ref; body.undo takes a check-in back)
//   ev/review  by a curator or coordinator, to the city; key: the event's ref
//   ev/edit    by a co-host, to the city; key: the event's ref: the whole event
//              as that co-host last left it (the first host rewrites ev/event)
//   ev/hosts   by the first host or a reviewer, to the city; key: the event's
//              ref: who hosts it now
//   ev/ok      by a host, to the city; key: <event ref>~<who>: this person's
//              sign-up is let in, or not (with a reason the person sees)
//   ev/trash   by a curator or coordinator, to the city; key: the event's ref:
//              on takes the event off every app, off puts it back (V0.2's
//              polis/trash; series is V0.2's, for events taken in from elsewhere)
//
// Anyone can sign any of these, so offices are judged where records are
// read: a review counts only from someone who holds the office now; an edit,
// a check-in or a decision only from someone on the event's host list when
// they signed it (hostsOf); a taking-off only from someone who may review now;
// an intake grant (sola/auto) from someone who could review when they signed
// it (reviewerAt).

import type { CityView } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { heldAt } from "@pol/zu";
import type { AppServices } from "../context.ts";
import { type Item, type RecordType, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { defineTable } from "../table.ts";
import { NO_LINKS, parseHeld, readV02, type V02Archive, type V02Links, v02FromHeld } from "./v02.ts";

/** One part of the run sheet: when, what, and who speaks (a name, and the person's DID when it is someone in the city). */
const AgendaPart = s.object({
  at: s.int(),
  title: s.string(120),
  who: s.string(80),
  by: s.optional(s.string(512)),
  /** How the part was run before V0.2's #460; kept as written. */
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

/** Where an event taken in from another platform came from (V0.2's src): Social Layer's event, group and host. */
const EventSource = s.object({
  from: s.string(40),
  /** Its id there. */
  id: s.string(80),
  url: s.optional(s.string(2000)),
  group: s.optional(s.string(200)),
  host: s.optional(s.string(200)),
  /** When it was last read there. */
  seen: s.optional(s.int()),
  /** The group's id there, and the series it belongs to. */
  gid: s.optional(s.string(80)),
  series: s.optional(s.string(80)),
});
export type EventSource = Infer<typeof EventSource>;

/** One host of an event on the platform it was taken in from (V0.2's srcHosts); `own` marks the account that made it. */
const SourceHost = s.object({
  id: s.string(80),
  name: s.string(200),
  image: s.string(2000),
  url: s.string(2000),
  own: s.optional(s.boolean()),
});
export type SourceHost = Infer<typeof SourceHost>;

/** Someone the hosts put on the list themselves, and when. */
const Guest = s.object({ who: s.string(512), at: s.int() });
export type Guest = Infer<typeof Guest>;

const EventBody = s.object({
  title: s.text(80),
  /** Milliseconds since 1970. */
  start: s.int(),
  end: s.int(),
  place: s.string(120),
  /** Optional online meeting link (https), independent from the physical place. */
  link: s.optional(s.string(500)),
  /** Whether the event runs all day (times are hidden in display; start/end still cover the day in tz). */
  allDay: s.optional(s.boolean()),
  /** Whether the Live room (现场) is enabled for this event; off by default unless a host enables it. */
  live: s.optional(s.boolean()),
  /** Check-in mode: off (default), self (attendee scans venue QR), or host (host scans dynamic ticket QR). */
  checkin: s.optional(s.oneOf("off", "self", "host")),
  /** Venue code embedded in the self check-in QR when `checkin` is `"self"`. */
  checkinCode: s.optional(s.string(64)),
  /** Optional series identifier shared by recurring sessions created together. */
  series: s.optional(s.string(120)),
  /** Optional city space key (`space/item`), when the event takes place in one of the city's managed spaces. */
  space: s.optional(s.string(200)),
  about: s.string(4000),
  /** How many may come; none when anyone may. */
  cap: s.optional(s.int()),
  cancelled: s.optional(s.boolean()),
  // What V0.2's events carried besides; all optional, so an event written without them reads as before.
  /** The IANA zone the event's times are written in. */
  tz: s.optional(s.string(64)),
  /** Who sees it: the city's calendar and the board (public), residents only (polis), or only those with the link. */
  scope: s.optional(s.oneOf("public", "polis", "link")),
  /** Started, ended or cancelled by a host, or taken away (removed: shown nowhere). Cancelled also sets `cancelled`. */
  state: s.optional(s.oneOf("live", "ended", "cancelled", "removed")),
  agenda: s.optional(s.array(AgendaPart, 50)),
  /** V0.2's cover: an archive item's id. pol writes coverFile instead; an event may carry either. */
  cover: s.optional(s.string(200)),
  /** The cover picture itself, kept by the city's file service. */
  coverFile: s.optional(FileRefSchema),
  /** The poster's colour and pattern (V0.2's TINTS and MOTIFS keys). */
  tint: s.optional(s.string(20)),
  motif: s.optional(s.string(20)),
  /** Who records it, and who moderates it: DIDs, at most eight each. */
  crew: s.optional(s.array(s.string(512), 8)),
  mods: s.optional(s.array(s.string(512), 8)),
  guests: s.optional(s.array(Guest, 200)),
  /** How many the hosts plan for: a hint, it turns no one away (cap does). */
  plan: s.optional(s.int()),
  /** Sign-ups wait for a host to let them in; since `approveSince`, so those who came before stay in. */
  approve: s.optional(s.boolean()),
  approveSince: s.optional(s.int()),
  tags: s.optional(s.array(s.string(20), 3)),
  /** The keepsake: a small picture as a data: URL, and its frame. */
  medal: s.optional(s.string(120_000)),
  frame: s.optional(s.oneOf("stamp", "badge")),
  // What an event taken in from another platform carries (Social Layer: market/sola).
  src: s.optional(EventSource),
  srcHosts: s.optional(s.array(SourceHost, 8)),
  /** The cover picture's address there (an https URL). */
  image: s.optional(s.string(2000)),
  /** Who the state was last set after: FROM when it followed the platform it came from. */
  stateFrom: s.optional(s.string(40)),
});
export type EventBody = Infer<typeof EventBody>;

const SeenBody = s.object({
  who: s.string(512),
  /** The event's ref; a check-in written before co-hosts is known by its key alone. */
  event: s.optional(s.string(600)),
  how: s.optional(s.oneOf("scan", "manual")),
  /** This host takes back the person's check-in. */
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
  /** Who a host saw there. */
  readonly seen: readonly string[];
  /** Who hosts it now, the first host first. */
  readonly hosts?: readonly string[];
  /** Who took it off every app, when someone did (only with `keepBinned`: otherwise it is not on the calendar). */
  readonly binned?: Binned;
  /** Kept by the city from V0.2 for an author who has not signed it again (kinds/v02.ts): nobody acts on it. */
  readonly archived?: true;
}

/** Who may review a city's events now: its curators and coordinators. */
export const reviewersOf = (city: CityView): Set<string> => new Set([...city.holders.curator, ...city.holders.coordinator]);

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
 * The event's host list over time. It starts as its creator alone; an ev/hosts
 * record counts when any current account host on the list signs it (keeping at
 * least one account host), or when someone who may review the city's events
 * signs it (taken as written). Plain non-DID entries are display-only names.
 */
export function hostsOf(event: Item<EventBody>, lists: readonly Item<HostsBody>[], reviewers: ReadonlySet<string>): HostTurn[] {
  const id = ref(event.by, event.key);
  let cur: readonly string[] = [event.by];
  const turns: HostTurn[] = [{ at: Number.NEGATIVE_INFINITY, by: event.by, hosts: cur }];
  const mine = lists.filter((l) => l.key === id).sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
  for (const list of mine) {
    const named = [...new Set(list.body.hosts.map((x) => x.trim()).filter((x) => x !== ""))];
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

/** The event as its hosts last left it: the newest of its own record and the hosts' edits signed while they hosted it. */
export function bodyOf(
  event: Item<EventBody>,
  edits: readonly Item<EventBody>[],
  turns: readonly HostTurn[],
): { body: EventBody; at: number } {
  const id = ref(event.by, event.key);
  let best = { body: event.body, at: event.at };
  for (const edit of edits) {
    if (edit.key !== id || !hostAt(turns, edit.by, edit.at)) continue;
    if (edit.at > best.at) best = { body: edit.body, at: edit.at };
  }
  return best;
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

/** Who is checked in: each host's newest word on each person, in time order; an undo takes the person off. */
export function checkedIn(
  event: Item<EventBody>,
  seen: readonly Item<SeenBody>[],
  turns: readonly HostTurn[],
): Map<string, Item<SeenBody>> {
  const id = ref(event.by, event.key);
  const mine = seen
    .filter((x) => (x.body.event === undefined ? x.by === event.by && x.key.startsWith(`${event.key}~`) : x.body.event === id))
    .filter((x) => hostAt(turns, x.by, x.at))
    .sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
  const out = new Map<string, Item<SeenBody>>();
  for (const x of mine) {
    if (x.body.undo === true) out.delete(x.body.who);
    else if (!out.has(x.body.who)) out.set(x.body.who, x);
  }
  return out;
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
    /** Keeps the events taken off every app, marked `binned` (策展 shows them, to put them back). */
    readonly keepBinned?: boolean;
    /** Who continues which V0.2 identity: a sign-up by a stand-in is counted as the person's. */
    readonly links?: V02Links;
    /** Whether a real event took the place of one V0.2 listed (V02Archive.listedBefore): it needs no review again. */
    readonly listedBefore?: (event: Item<EventBody>) => boolean;
    /** The intake grants (IntakeGrants): what the city took in under one that holds is on without a review. */
    readonly grants?: readonly Item<{ on: boolean; key?: string }>[];
    /** Whether visitors' events go on the calendar without waiting for a review (default true). */
    readonly allowVisitors?: boolean;
  } = {},
): Happening[] {
  const mayReview = reviewersOf(city);
  const residents = new Set(city.residents);
  const bin = binnedOf(more.trash ?? [], mayReview);
  const links = more.links ?? NO_LINKS;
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
      const turns = hostsOf(event, hostsBy.get(id) ?? NONE, mayReview);
      const { body } = archived ? { body: event.body } : bodyOf(event, editsBy.get(id) ?? NONE, turns);
      if (body.state === "removed") return undefined;
      const binned = bin.get(id);
      if (binned && !more.keepBinned) return undefined;
      const review = archived ? undefined : (reviewsBy.get(id) ?? NONE).filter((r) => mayReview.has(r.by)).sort((a, b) => b.at - a.at)[0];
      const needsNone =
        archived ||
        mayReview.has(event.by) ||
        more.listedBefore?.(event) === true ||
        (event.by === city.did
          ? takenInNow(city, event, grantsBy.get(event.body.src?.gid ?? "") ?? NONE)
          : residents.has(event.by) || more.allowVisitors !== false);
      const reviewed: Standing = review ? (review.body.ok ? "on" : "declined") : needsNone ? "on" : "pending";
      const cancelled = body.cancelled === true || body.state === "cancelled";
      const standing: Standing = reviewed === "on" && cancelled ? "cancelled" : reviewed;
      const rawJoined = [...(joinsBy.get(id) ?? NONE)].sort((a, b) => a.at - b.at);
      const joinedList = [...new Set(rawJoined.map((j) => links.did(j.by)))];
      let approvedList: string[] | undefined;
      if (decisionsBy) {
        const approveSince = body.approve === true ? (body.approveSince ?? 0) : Number.POSITIVE_INFINITY;
        const hostDecisions = (decisionsBy.get(id) ?? NONE)
          .filter((d) => hostAt(turns, d.by, d.at))
          .sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
        const verdict = new Map<string, boolean>();
        for (const d of hostDecisions) verdict.set(links.did(d.body.who), d.body.ok);
        const approved = new Set<string>();
        for (const g of body.guests ?? []) approved.add(links.did(g.who));
        for (const j of rawJoined) {
          const person = links.did(j.by);
          const v = verdict.get(person);
          if (v === true || (v === undefined && j.at < approveSince)) approved.add(person);
        }
        approvedList = [...approved];
      }
      const seenSet = new Set<string>(checkedIn(event, seenBy.get(id) ?? NONE, turns).keys());
      if (body.checkin === "self" && body.checkinCode) {
        const allowedSet = new Set(approvedList ?? joinedList);
        for (const sc of selfBy.get(id) ?? NONE) {
          if (sc.body.undo === true || sc.body.code !== body.checkinCode) continue;
          const person = links.did(sc.by);
          if (body.approve === true && !allowedSet.has(person)) continue;
          seenSet.add(person);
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
        seen: [...seenSet],
        hosts: turns.at(-1)?.hosts ?? [event.by],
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
    policies: of(VisitorPolicy).filter((p) => p.key === "policy"),
  };
}

/** The city's calendar from its event records (calendar), as every app that shows it folds it. */
export function calendarOf(city: CityView, r: EventRecords, options?: { readonly keepBinned?: boolean }): Happening[] {
  return calendar(city, r.events, r.joins, r.seen, r.reviews, {
    edits: r.edits,
    hosts: r.hosts,
    trash: r.trash,
    decisions: r.decisions,
    selfCheckins: r.selfCheckins,
    links: r.v02.links,
    listedBefore: (event) => r.v02.listedBefore(event),
    grants: r.grants,
    allowVisitors: visitorsAllowed(city, r.policies),
    ...(options?.keepBinned ? { keepBinned: true } : {}),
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

/**
 * Reads the city's calendar from its host. An event a curator or coordinator took off every app is not on it. The
 * events the city keeps from V0.2 (kinds/v02.ts) are on it as V0.2 listed them, with V0.2's sign-ups; `v02` is that
 * archive when the caller has read it already, with the readings of ev/* (readV02's `read`).
 */
export async function readCalendar(store: AppServices["store"], city: CityView, v02?: V02Archive): Promise<Happening[]> {
  const to = city.did;
  const [events, joins, seen, selfCheckins, decisions, reviews, edits, hosts, trash, old, grants, policies] = await Promise.all([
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
    allowVisitors: visitorsAllowed(city, policies),
  });
}
