// The record types of a city's events, shared by every app that reads the
// calendar (活动, 策展, 广场, 现场, 黑客松, 录制, 回声…). One definition, so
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
//
// Anyone can sign any of these, so offices are judged where records are
// read: a review counts only from someone who holds the office now; an edit,
// a check-in or a decision only from someone on the event's host list when
// they signed it (hostsOf).

import type { CityView } from "@pol/device";
import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";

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

/** Someone the hosts put on the list themselves, and when. */
const Guest = s.object({ who: s.string(512), at: s.int() });
export type Guest = Infer<typeof Guest>;

const EventBody = s.object({
  title: s.text(80),
  /** Milliseconds since 1970. */
  start: s.int(),
  end: s.int(),
  place: s.string(120),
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
  /** A picture in the archive (not carried yet). */
  cover: s.optional(s.string(200)),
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

const HostsBody = s.object({ hosts: s.array(s.string(512), 100) });
export type HostsBody = Infer<typeof HostsBody>;

const DecisionBody = s.object({ event: s.string(600), who: s.string(512), ok: s.boolean(), why: s.optional(s.string(400)) });
export type DecisionBody = Infer<typeof DecisionBody>;

export const Events = record("ev/event", EventBody);
export const Joins = record("ev/join", s.object({}));
export const Seen = record("ev/seen", SeenBody);
export const Reviews = record("ev/review", s.object({ ok: s.boolean(), why: s.optional(s.string(400)) }));
export const Edits = record("ev/edit", EventBody);
export const HostLists = record("ev/hosts", HostsBody);
export const Decisions = record("ev/ok", DecisionBody);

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
  /** Who a host saw there. */
  readonly seen: readonly string[];
  /** Who hosts it now, the first host first. */
  readonly hosts?: readonly string[];
}

/** Who may review a city's events now: its curators and coordinators. */
export const reviewersOf = (city: CityView): Set<string> => new Set([...city.holders.curator, ...city.holders.coordinator]);

/** One change to an event's host list: from `at` on, these host it. */
export interface HostTurn {
  readonly at: number;
  readonly by: string;
  readonly hosts: readonly string[];
}

/**
 * The event's host list over time. It starts as its first host alone; an
 * ev/hosts record counts when the first host signed it while still on the
 * list (who is then kept on it), or when someone who may review the city's
 * events signed it (taken as written). The last turn is the list now.
 */
export function hostsOf(event: Item<EventBody>, lists: readonly Item<HostsBody>[], reviewers: ReadonlySet<string>): HostTurn[] {
  const id = ref(event.by, event.key);
  let cur: readonly string[] = [event.by];
  const turns: HostTurn[] = [{ at: Number.NEGATIVE_INFINITY, by: event.by, hosts: cur }];
  const mine = lists.filter((l) => l.key === id).sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : 1));
  for (const list of mine) {
    const named = [...new Set(list.body.hosts.filter((x) => x !== ""))];
    if (list.by === event.by && cur.includes(event.by)) cur = [...new Set([event.by, ...named])];
    else if (reviewers.has(list.by)) cur = named;
    else continue;
    turns.push({ at: list.at, by: list.by, hosts: cur });
  }
  return turns;
}

/** Whether `who` was on the host list at `at` (now, when no time is given). */
export function hostAt(turns: readonly HostTurn[], who: string, at = Number.POSITIVE_INFINITY): boolean {
  let cur: readonly string[] = [];
  for (const turn of turns) {
    if (turn.at > at) break;
    cur = turn.hosts;
  }
  return cur.includes(who);
}

/** The event as its hosts last left it: the newest of its own record and the co-hosts' edits signed while they hosted it. */
export function bodyOf(
  event: Item<EventBody>,
  edits: readonly Item<EventBody>[],
  turns: readonly HostTurn[],
): { body: EventBody; at: number } {
  const id = ref(event.by, event.key);
  let best = { body: event.body, at: event.at };
  for (const edit of edits) {
    if (edit.key !== id || edit.by === event.by || !hostAt(turns, edit.by, edit.at)) continue;
    if (edit.at > best.at) best = { body: edit.body, at: edit.at };
  }
  return best;
}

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
    .sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : 1));
  const out = new Map<string, Item<SeenBody>>();
  for (const x of mine) {
    if (x.body.undo === true) out.delete(x.body.who);
    else if (!out.has(x.body.who)) out.set(x.body.who, x);
  }
  return out;
}

/** Folds the record types into the calendar. Pure: the same records and offices give the same calendar. */
export function calendar(
  city: CityView,
  events: readonly Item<EventBody>[],
  joins: readonly Item<object>[],
  seen: readonly Item<SeenBody>[],
  reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[],
  more: { readonly edits?: readonly Item<EventBody>[]; readonly hosts?: readonly Item<HostsBody>[] } = {},
): Happening[] {
  const mayReview = reviewersOf(city);
  return events
    .map((event): Happening | undefined => {
      const id = ref(event.by, event.key);
      const turns = hostsOf(event, more.hosts ?? [], mayReview);
      const { body } = bodyOf(event, more.edits ?? [], turns);
      if (body.state === "removed") return undefined;
      // The newest review by someone in office decides; a host in office needs none.
      const review = reviews.filter((r) => r.key === id && mayReview.has(r.by)).sort((a, b) => b.at - a.at)[0];
      const reviewed: Standing = review ? (review.body.ok ? "on" : "declined") : mayReview.has(event.by) ? "on" : "pending";
      // Cancelling takes an event off the calendar; it does not put one there that was never on it.
      const cancelled = body.cancelled === true || body.state === "cancelled";
      const standing: Standing = reviewed === "on" && cancelled ? "cancelled" : reviewed;
      return {
        ref: id,
        host: event.by,
        key: event.key,
        at: event.at,
        body,
        standing,
        why: review?.body.why,
        joined: joins
          .filter((j) => j.key === id)
          .sort((a, b) => a.at - b.at)
          .map((j) => j.by),
        seen: [...checkedIn(event, seen, turns).keys()],
        hosts: turns.at(-1)?.hosts ?? [event.by],
      };
    })
    .filter((e): e is Happening => e !== undefined)
    .sort((a, b) => a.body.start - b.body.start);
}

/** Reads the city's calendar from its host. */
export async function readCalendar(store: AppServices["store"], city: CityView): Promise<Happening[]> {
  const to = city.did;
  const [events, joins, seen, reviews, edits, hosts] = await Promise.all([
    Events.list(store, { to }),
    Joins.list(store, { to }),
    Seen.list(store, { to }),
    Reviews.list(store, { to }),
    Edits.list(store, { to }),
    HostLists.list(store, { to }),
  ]);
  return calendar(city, events, joins, seen, reviews, { edits, hosts });
}
