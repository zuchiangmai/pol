// 纪念章: one for each event a host checked the person in at. V0.2 made a
// keepsake of two records, the person's check-in and the host's receipt; in
// pol the host's ev/seen is the one record (the person shows a ticket, the
// host signs ev/seen), so a keepsake is worked out from the city's ev/*
// records each time the passport is drawn and is not kept as a record of its
// own. A record the person signed would say no more than the host's, and
// could be signed without the host; the host's word is the fact.
//
// It counts when the event is on the city's calendar (reviewed, or hosted by a
// curator or coordinator; cancelled afterwards still counts), and the check-in
// is from someone on the event's host list when they signed it, not taken
// back since (the same judgement as 活动: @pol/app-kit hostsOf, checkedIn).

import {
  bodyOf,
  checkedIn,
  Edits,
  type EventBody,
  Events,
  HostLists,
  type HostsBody,
  hostsOf,
  type Item,
  Reviews,
  ref,
  Seen,
  type SeenBody,
} from "@pol/app-kit";
import type { RecordClient } from "@pol/device";
import { domain } from "@pol/ui/words";

/** One keepsake on the person's passport. */
export interface Badge {
  /** The event's ref, `<host>~<key>`. */
  readonly event: string;
  /** The city the event is in. */
  readonly city: string;
  readonly title: string;
  /** When the event starts, in milliseconds. */
  readonly start: number;
  readonly tz: string | undefined;
  readonly place: string;
  /** The host who checked the person in, and when. */
  readonly by: string;
  readonly at: number;
  /** The keepsake the hosts picked (a data: URL) and its frame; none for a date stamp. */
  readonly medal: string | undefined;
  readonly frame: "stamp" | "badge";
}

/** The city's ev/* records a keepsake is worked out from. */
export interface EventRecords {
  readonly events: readonly Item<EventBody>[];
  readonly edits: readonly Item<EventBody>[];
  readonly hosts: readonly Item<HostsBody>[];
  readonly seen: readonly Item<SeenBody>[];
  readonly reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[];
}

/** The person's keepsakes in one city, earliest event first. Pure. `reviewers` are the city's curators and coordinators now. */
export function badgesOf(me: string, city: string, reviewers: ReadonlySet<string>, recs: EventRecords): Badge[] {
  const out: Badge[] = [];
  for (const event of recs.events) {
    if (event.to !== undefined && event.to !== city) continue;
    const id = ref(event.by, event.key);
    const turns = hostsOf(event, recs.hosts, reviewers);
    const { body } = bodyOf(event, recs.edits, turns);
    if (body.state === "removed") continue;
    const review = recs.reviews.filter((r) => r.key === id && reviewers.has(r.by)).sort((a, b) => b.at - a.at)[0];
    const on = review ? review.body.ok : reviewers.has(event.by);
    if (!on) continue;
    const mine = checkedIn(event, recs.seen, turns).get(me);
    if (!mine) continue;
    out.push({
      event: id,
      city,
      title: body.title,
      start: body.start,
      tz: body.tz,
      place: body.place,
      by: mine.by,
      at: mine.at,
      medal: body.medal,
      frame: body.frame === "badge" ? "badge" : "stamp",
    });
  }
  return out.sort((a, b) => a.start - b.start || (a.event < b.event ? -1 : 1));
}

/** Reads the city's ev/* records from the store and works out the person's keepsakes there. */
export async function readBadges(store: RecordClient, me: string, city: string, reviewers: ReadonlySet<string>): Promise<Badge[]> {
  const to = city;
  const [events, edits, hosts, seen, reviews] = await Promise.all([
    Events.list(store, { to }),
    Edits.list(store, { to }),
    HostLists.list(store, { to }),
    Seen.list(store, { to }),
    Reviews.list(store, { to }),
  ]);
  return badgesOf(me, city, reviewers, { events, edits, hosts, seen, reviews });
}

/** The date a keepsake carries, as V0.2 wrote it on the stamp: 2026.09.15, in the event's zone. */
export function stampDate(b: Pick<Badge, "start" | "tz">): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: b.tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(b.start);
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(b.start);
  }
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}.${part("month")}.${part("day")}`;
}

const tPol = domain("pol-passport");

/**
 * A keepsake as an Open Badges credential, which V0.2 offered (lib/ob.js).
 * Not yet: the credential's issuer is the city, so its key must sign it, and
 * the city's key is on its host, which signs no credentials for residents.
 */
export function openBadge(_b: Badge): never {
  throw new Error(tPol("导出凭证要由本城签发：pol 的城还不为纪念章签发 Open Badges 凭证"));
}
