// The record types of a city's events, shared by every app that reads the
// calendar (活动, 策展, 广场, 现场, 黑客松, 录制, 回声…). One definition, so
// apps agree on what an event is without importing one another's code.
//
//   ev/event   by its host, to the city; key: the event's own key
//   ev/join    by who is coming, to the city; key: the event's ref
//   ev/seen    by the host, to the city; key: <event key>~<who>: this person came
//   ev/review  by a curator or coordinator, to the city; key: the event's ref
//
// Anyone can sign any of these, so offices are judged where records are
// read: a review counts only from someone who holds the office now, a
// check-in only from the event's host.

import type { CityView } from "@pol/device";
import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";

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
});
export type EventBody = Infer<typeof EventBody>;

export const Events = record("ev/event", EventBody);
export const Joins = record("ev/join", s.object({}));
export const Seen = record("ev/seen", s.object({ who: s.string(512) }));
export const Reviews = record("ev/review", s.object({ ok: s.boolean(), why: s.optional(s.string(400)) }));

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
  readonly body: EventBody;
  readonly standing: Standing;
  /** Why it was declined, when the reviewer said. */
  readonly why: string | undefined;
  /** Who said they are coming, in the order they said so. */
  readonly joined: readonly string[];
  /** Who the host saw there. */
  readonly seen: readonly string[];
}

const reviewers = (city: CityView): Set<string> => new Set([...city.holders.curator, ...city.holders.coordinator]);

/** Folds the four record types into the calendar. Pure: the same records and offices give the same calendar. */
export function calendar(
  city: CityView,
  events: readonly Item<EventBody>[],
  joins: readonly Item<object>[],
  seen: readonly Item<{ readonly who: string }>[],
  reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[],
): Happening[] {
  const mayReview = reviewers(city);
  return events
    .map((event): Happening => {
      const id = ref(event.by, event.key);
      // The newest review by someone in office decides; a host in office needs none.
      const review = reviews.filter((r) => r.key === id && mayReview.has(r.by)).sort((a, b) => b.at - a.at)[0];
      const reviewed: Standing = review ? (review.body.ok ? "on" : "declined") : mayReview.has(event.by) ? "on" : "pending";
      // Cancelling takes an event off the calendar; it does not put one there that was never on it.
      const standing: Standing = reviewed === "on" && event.body.cancelled ? "cancelled" : reviewed;
      return {
        ref: id,
        host: event.by,
        key: event.key,
        at: event.at,
        body: event.body,
        standing,
        why: review?.body.why,
        joined: joins
          .filter((j) => j.key === id)
          .sort((a, b) => a.at - b.at)
          .map((j) => j.by),
        seen: seen.filter((x) => x.by === event.by && x.key.startsWith(`${event.key}~`)).map((x) => x.body.who),
      };
    })
    .sort((a, b) => a.body.start - b.body.start);
}

/** Reads the city's calendar from its host. */
export async function readCalendar(store: AppServices["store"], city: CityView): Promise<Happening[]> {
  const to = city.did;
  const [events, joins, seen, reviews] = await Promise.all([
    Events.list(store, { to }),
    Joins.list(store, { to }),
    Seen.list(store, { to }),
    Reviews.list(store, { to }),
  ]);
  return calendar(city, events, joins, seen, reviews);
}
