import { type InternalRoute, isSafeInternalRoute } from "@pol/contract/routes";
import type { CalendarQuery, DutyItem, Ev, EvCity, EventRole, Page } from "../../model.ts";
import { ofCity, shownAlone } from "../kit.ts";
import { findEvents, namedHost, over, tally } from "./ev.ts";

type NameLike = ((who: string) => string) & { readonly handle?: (who: string) => string | undefined };

/** What the home page's selectors read: the person ("" for nobody), their city, the events on this device, the time. */
export interface HomeScope {
  readonly me: string;
  readonly city: EvCity | null;
  readonly world: ReadonlyMap<string, Ev>;
  readonly now: number;
  readonly nameOf: NameLike;
}

/** Every start time a date can hold: the range of a calendar that is bounded only by its phase. */
export const ALL_TIME: CalendarQuery["range"] = { from: -8.64e15, until: 8.64e15 };
/** A page's size when none, or no usable one, is asked for. */
export const CALENDAR_LIMIT = 50;
/** The largest page a calendar gives. */
export const CALENDAR_LIMIT_MAX = 200;
/** The longest search kept, in characters; the rest is cut. */
export const QUERY_MAX = 200;

type When = "upcoming" | "past";
interface Plain {
  readonly tab: CalendarQuery["tab"];
  readonly city: string;
  readonly from: number;
  readonly until: number;
  readonly query: string;
  readonly tags: readonly string[];
  readonly when: When | "";
}

const CONTROL = /\p{Cc}/gu;
const clean = (s: string): string => [...s.replace(CONTROL, " ").trim()].slice(0, QUERY_MAX).join("");

function plainOf(q: CalendarQuery): Plain | null {
  if (q.tab !== "city" && q.tab !== "mine") return null;
  const { from, until } = q.range;
  if (Number.isNaN(from) || Number.isNaN(until) || from >= until) return null;
  const f = q.filters ?? {};
  const when = f.when ?? "";
  if (when !== "" && when !== "upcoming" && when !== "past") return null;
  const tags = f.tags ?? [];
  if (!Array.isArray(tags)) return null;
  const wanted = [...new Set(tags.map((x) => clean(String(x)).toLowerCase()).filter((x) => x !== ""))].sort();
  return { tab: q.tab, city: String(q.city ?? ""), from, until, query: clean(String(f.query ?? "")), tags: wanted, when };
}

const byRef = (a: Pick<Ev, "id">, b: Pick<Ev, "id">): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const orderOf = (when: Plain["when"]) =>
  when === "past"
    ? (a: Pick<Ev, "start" | "id">, b: Pick<Ev, "start" | "id">): number => b.start - a.start || byRef(a, b)
    : (a: Pick<Ev, "start" | "id">, b: Pick<Ev, "start" | "id">): number => a.start - b.start || byRef(a, b);

function cityEvents(scope: HomeScope, city: string): Ev[] {
  const c = scope.city;
  if (c && city !== c.id) return [];
  const out: Ev[] = [];
  for (const e of scope.world.values()) {
    if (e.state === "cancelled") continue;
    if (c ? ofCity(e, c) : shownAlone(e) && (city === "" || e.polis === city)) out.push(e);
  }
  return out;
}

function mineEvents(scope: HomeScope): Ev[] {
  const { me } = scope;
  if (!me) return [];
  return [...scope.world.values()].filter((e) => namedHost(e, me) || e.people.has(me));
}

function matchesOf(scope: HomeScope, p: Plain): Ev[] {
  const base = p.tab === "city" ? cityEvents(scope, p.city) : mineEvents(scope);
  const kept = base.filter(
    (e) =>
      e.start >= p.from &&
      e.start < p.until &&
      (p.when === "" || (p.when === "past") === over(e, scope.now)) &&
      p.tags.every((t) => e.tags.some((x) => x.toLowerCase() === t)),
  );
  return findEvents(kept, p.query, scope.nameOf).sort(orderOf(p.when));
}

/** Every event the calendar query finds, searched and filtered, in the calendar's fixed order; nothing for a bad query. */
export function calendarMatches(scope: HomeScope, query: CalendarQuery): readonly Ev[] {
  const p = plainOf(query);
  return p ? matchesOf(scope, p) : [];
}

const limitOf = (n: number | undefined): number => {
  const whole = n === undefined || !Number.isFinite(n) ? 0 : Math.floor(n);
  return whole < 1 ? CALENDAR_LIMIT : Math.min(whole, CALENDAR_LIMIT_MAX);
};

const hash = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
};
const boundOf = (p: Plain, me: string): string => hash(JSON.stringify([me, p.tab, p.city, p.from, p.until, p.query, p.tags, p.when]));

function afterCursor(cursor: string | undefined, bound: string): Pick<Ev, "start" | "id"> | null {
  if (!cursor) return null;
  try {
    const read: unknown = JSON.parse(cursor);
    if (!Array.isArray(read) || read.length !== 3) return null;
    const [b, start, id] = read;
    return b === bound && typeof start === "number" && Number.isFinite(start) && typeof id === "string" ? { start, id } : null;
  } catch {
    return null;
  }
}

/**
 * One page of the calendar: searched and filtered first, ordered by date then the event's reference, then cut. The
 * cursor holds where the page ended and is bound to the query: a cursor from another query starts at the beginning.
 */
export function calendarOf(scope: HomeScope, query: CalendarQuery): Page<Ev> {
  const p = plainOf(query);
  if (!p) return { items: [] };
  const list = matchesOf(scope, p);
  const limit = limitOf(query.page?.limit);
  const bound = boundOf(p, scope.me);
  const last = afterCursor(query.page?.cursor, bound);
  const order = orderOf(p.when);
  let at = 0;
  if (last) {
    let hi = list.length;
    while (at < hi) {
      const mid = (at + hi) >>> 1;
      const item = list[mid];
      if (item && order(item, last) <= 0) at = mid + 1;
      else hi = mid;
    }
  }
  const items = list.slice(at, at + limit);
  const end = items[items.length - 1];
  return at + limit < list.length && end ? { items, nextCursor: JSON.stringify([bound, end.start, end.id]) } : { items };
}

/** One event the person runs, and how many sign-ups in it wait for them. */
export interface SignupDuty {
  readonly e: Ev;
  readonly n: number;
}

const runs = (scope: HomeScope, e: Ev, city: string): boolean =>
  namedHost(e, scope.me) && !e.archived && e.state !== "cancelled" && !over(e, scope.now) && (city === "" || e.polis === city);

/** The events in `city` the person runs whose sign-ups wait for them, soonest first; "" is every city on a device with none. */
export function signupDuties(scope: HomeScope, city: string): readonly SignupDuty[] {
  if (!scope.me || (scope.city && city !== scope.city.id)) return [];
  const out: SignupDuty[] = [];
  for (const e of scope.world.values()) {
    if (!runs(scope, e, city)) continue;
    const n = tally(e).pending;
    if (n > 0) out.push({ e, n });
  }
  return out.sort((a, b) => a.e.start - b.e.start || byRef(a.e, b.e));
}

const pendingAt = (id: string): InternalRoute => {
  const to = `/events/${id}/manage/guests/pending`;
  return isSafeInternalRoute(to) ? to : "/events";
};

/** The work 活动 itself has for the person on the home page: the sign-ups waiting in the events they run. */
export function dutiesOf(scope: HomeScope, query: Readonly<{ city: string }>): readonly DutyItem[] {
  const list = signupDuties(scope, query.city);
  const first = list[0];
  if (!first) return [];
  return [{ kind: "signup", count: list.reduce((sum, x) => sum + x.n, 0), target: pendingAt(first.e.id) }];
}

/** What the person is to the city on the home page, the strongest first: what `events.duties` contributors are told. */
export function homeRole(scope: HomeScope): EventRole {
  const { me, city } = scope;
  if (!me) return "visitor";
  if (city?.curators?.has(me)) return "curator";
  if (city?.coordinators?.has(me)) return "space-admin";
  if (city?.reviewer) return "curator";
  const here = city?.id ?? "";
  let attends = city?.members.has(me) ?? false;
  for (const e of scope.world.values()) {
    if (runs(scope, e, here)) return "host";
    if (e.people.has(me)) attends = true;
  }
  return attends ? "attendee" : "visitor";
}

const DUTY_ROLES: ReadonlySet<EventRole> = new Set(["host", "steward", "curator", "space-admin"]);

/** Whether the home page draws duties at all for this role: participants and visitors see none. */
export const showsDuties = (role: EventRole): boolean => DUTY_ROLES.has(role);
