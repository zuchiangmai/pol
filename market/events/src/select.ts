import { CAPABILITY_IDS, type CapabilityId, EVENT_SPAN_MS, type EventSpaceStatus, eventSpaceStatus, LIVE_GRACE_MS } from "@pol/app-kit";
import { type InternalRoute, isSafeInternalRoute } from "@pol/contract/routes";
import {
  type ActionOutcome,
  ATTENDANCE_PAGE,
  ATTENDANCE_PAGE_MAX,
  ATTENDANCE_QUERY_MAX,
  type AttendanceCounts,
  type AttendanceQuery,
  type AttendanceRow,
  type AttendanceView,
  type Ev,
  type EvCity,
  type EventAccess,
  type EventKey,
  type EventPhase,
  type EventRole,
  type EventSlotOwner,
  type EventSurface,
  type EventsSnap,
  type Person,
  type PublicEventSummary,
  type PublicEventView,
} from "./model.ts";

const dayIn = (at: number, zone: string): string => {
  const format = (timeZone: string): string =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  try {
    return format(zone);
  } catch {
    return format("UTC");
  }
};

export function eventPhase(e: Pick<Ev, "start" | "end" | "state" | "stateAt" | "tz">, now: number): EventPhase {
  if (e.state === "cancelled") return "cancelled";
  if (e.state === "ended") return "after";
  const end = e.end ?? e.start + EVENT_SPAN_MS;
  if (e.state === "live") return now > Math.max(end, e.stateAt) + LIVE_GRACE_MS ? "after" : "day";
  if (now >= end) return "after";
  if (now >= e.start || dayIn(now, e.tz) === dayIn(e.start, e.tz)) return "day";
  return "before";
}

export function signupFor(event: Ev, who: string, phase: EventPhase) {
  const mine = who ? event.people.get(who) : undefined;
  const remaining = event.cap === null ? undefined : Math.max(0, event.cap - event.going.size);
  let state: "open" | "cancelled" | "ended" | "going" | "pending" | "full" = "open";
  if (phase === "cancelled") state = "cancelled";
  else if (phase === "after") state = "ended";
  else if (mine?.status === "checked" || mine?.status === "going") state = "going";
  else if (mine?.status === "pending") state = "pending";
  else if (remaining === 0 && !event.approve) state = "full";
  return {
    state,
    scope: event.scope,
    approval: event.approve || mine?.signup === "rejected",
    ...(remaining !== undefined ? { remaining } : {}),
  };
}

export function eventRole(e: Ev, who: string, city: EvCity | null): EventRole {
  if (who === "") return "visitor";
  if (who === e.host) return "host";
  if (e.hosts.includes(who)) return "steward";
  if (e.crew.includes(who)) return "crew";
  if (city?.curators?.has(who)) return "curator";
  if (city?.coordinators?.has(who)) return "space-admin";
  if (e.people.has(who) || city?.members.has(who)) return "attendee";
  return "visitor";
}

export function slotOwnerOf(
  e: Pick<Ev, "id" | "polis">,
  surface: EventSurface,
  role: EventRole,
  phase: EventPhase,
  from: InternalRoute,
): EventSlotOwner {
  return { event: { city: e.polis, event: e.id }, sub: e.id, phase, surface, role, from: isSafeInternalRoute(from) ? from : "/events" };
}

const enabledCapabilities = (e: Ev): readonly CapabilityId[] =>
  CAPABILITY_IDS.filter((id) => e.capabilities[id].enabled || (id === "live" && e.capabilities.live.source === "default" && !!e.live));

const runsNow = (role: EventRole, who: string, city: EvCity | null): boolean =>
  role === "host" || role === "steward" || (who !== "" && city?.coordinators?.has(who) === true);

function accessOf(e: Ev, role: EventRole, who: string, city: EvCity | null): EventAccess {
  const hosts = runsNow(role, who, city);
  const reviews = who !== "" && (city?.curators?.has(who) === true || city?.coordinators?.has(who) === true);
  return {
    canView: e.scope !== "polis" || role !== "visitor",
    canEdit: hosts,
    canManageGuests: hosts,
    canReview: reviews,
    canCheckIn: hosts || role === "crew",
    canUpload: hosts || role === "crew",
  };
}

const summaryOf = (e: Ev): PublicEventSummary => ({
  key: { city: e.polis, event: e.id },
  title: e.title,
  about: e.about,
  place: e.place,
  ...(e.link === undefined ? {} : { link: e.link }),
  start: e.start,
  end: e.end,
  tz: e.tz,
  ...(e.allDay ? { allDay: true } : {}),
  scope: e.scope,
  state: e.state,
  review: e.review,
  hosts: e.hosts,
  agenda: e.agenda,
  cover: e.cover,
  coverType: e.coverType,
  image: e.image,
  tint: e.tint,
  motif: e.motif,
  tags: e.tags,
  plan: e.plan,
  cap: e.cap,
  approve: e.approve,
  checkin: e.checkin,
  ...(e.space === undefined ? {} : { space: e.space }),
  ...(e.series === undefined ? {} : { series: e.series }),
  going: e.going.size,
});

const ownOf = <V>(all: ReadonlyMap<string, V>, me: string): ReadonlyMap<string, V> => {
  const mine = me === "" ? undefined : all.get(me);
  return mine === undefined ? new Map() : new Map([[me, mine]]);
};
const ownIn = (all: readonly string[], me: string): readonly string[] => (me !== "" && all.includes(me) ? [me] : []);

export function publicEvOf(e: Ev, me: string, shown = ""): Ev {
  return {
    ...e,
    crew: ownIn(e.crew, me),
    mods: ownIn(e.mods, me),
    guests: ownIn(e.guests, me),
    going: ownOf(e.going, me),
    here: ownOf(e.here, me),
    seen: ownOf(e.seen, me),
    badges: ownOf(e.badges, me),
    people: ownOf(e.people, me),
    checked: ownOf(e.checked, me),
    atStart: me !== "" && e.atStart.has(me) ? new Set([me]) : new Set(),
    checkinCode: shown !== "" && shown === e.checkinCode ? e.checkinCode : "",
    why: "",
    reviewBy: "",
    reviewRec: "",
    reviewAt: 0,
    removedBy: "",
    removedRec: "",
    steps: e.steps.map(({ i, at }) => ({ i, at, by: "" })),
    hostLog: [],
  };
}

export function publicEventOf(snap: Pick<EventsSnap, "world" | "me" | "city">, key: EventKey, now: number): PublicEventView | undefined {
  const e = snap.world.get(key.event);
  if (!e || e.polis !== key.city) return undefined;
  const role = eventRole(e, snap.me, snap.city);
  const mine = snap.me === "" ? undefined : e.people.get(snap.me);
  const signup = mine?.signup;
  const checked = mine?.status === "checked";
  const unsent = mine?.pending === true;
  const kept = signup === "going" || signup === "pending" || signup === "rejected";
  return {
    role,
    phase: eventPhase(e, now),
    access: accessOf(e, role, snap.me, snap.city),
    event: summaryOf(e),
    capabilities: enabledCapabilities(e),
    ...(kept ? { mySignup: signup } : {}),
    ...(signup === "rejected" && mine?.why ? { myDecline: mine.why } : {}),
    ...(checked ? { myCheckedIn: true } : {}),
    ...(kept || checked ? { mySync: unsent ? "pending" : "synced" } : {}),
  };
}

export function spaceStatusOf(snap: Pick<EventsSnap, "city">, eventRef: string): EventSpaceStatus | undefined {
  const city = snap.city;
  if (!city?.spaces) return undefined;
  return eventSpaceStatus({ spaces: city.spaces, holds: city.spaceHolds ?? [] }, eventRef);
}

const HOSTS_ONLY: ActionOutcome<never> = {
  ok: false,
  error: { code: "forbidden", retryable: false, messageKey: "Only hosts can do this." },
};
const NO_EVENT: ActionOutcome<never> = { ok: false, error: { code: "not_found", retryable: false, messageKey: "Event not found" } };
const badQuery = (field: string): ActionOutcome<never> => ({
  ok: false,
  error: { code: "invalid", field, retryable: false, messageKey: "This search isn’t valid." },
});

export function manageOf(snap: EventsSnap, key: EventKey): ActionOutcome<Ev> {
  const e = snap.world.get(key.event);
  if (!e || e.polis !== key.city) return NO_EVENT;
  return runsNow(eventRole(e, snap.me, snap.city), snap.me, snap.city) ? { ok: true, data: e } : HOSTS_ONLY;
}

export function venueQrOf(snap: EventsSnap, key: EventKey): ActionOutcome<Readonly<{ payload: InternalRoute }>> {
  const got = manageOf(snap, key);
  if (!got.ok) return got;
  const e = got.data;
  if (e.checkin !== "self" || e.checkinCode === "")
    return { ok: false, error: { code: "unavailable", retryable: false, messageKey: "Self check-in isn’t enabled for this event." } };
  return { ok: true, data: { payload: `/events/${e.id}/self-checkin?k=${encodeURIComponent(e.checkinCode)}` } };
}

const isWalkIn = (p: Person): boolean => p.status === "checked" && !p.start;

export function attendanceCounts(e: Ev): AttendanceCounts {
  let approved = 0;
  let checked = 0;
  let walkIn = 0;
  let pending = 0;
  let rejected = 0;
  for (const p of e.people.values()) {
    if (p.status === "pending") pending++;
    else if (p.status === "rejected") rejected++;
    else if (isWalkIn(p)) walkIn++;
    else if (p.status === "going" || p.status === "checked") {
      approved++;
      if (p.status === "checked") checked++;
    }
  }
  return { approved, checked, walkIn, pending, rejected, rate: approved ? checked / approved : null };
}

const FILTERS: Readonly<Record<NonNullable<AttendanceQuery["filter"]>, (p: Person) => boolean>> = {
  all: () => true,
  checked: (p) => p.status === "checked",
  going: (p) => p.status === "going",
  pending: (p) => p.status === "pending",
  walkin: isWalkIn,
};
const ROW_STATUS = new Set(["checked", "going", "pending", "rejected"]);
const METHOD: Readonly<Record<string, AttendanceRow["method"]>> = { scan: "scan", self: "self", manual: "manual", seen: "manual" };
const WHO_MAX = 512;
const CURSOR = new RegExp(`^([0-9a-z]{1,7})\\.(-1|\\d{1,16})\\.([\\w.!~*'()%-]{0,${WHO_MAX * 9}})$`);
const fnv = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
};

const isControl = (c: string): boolean => {
  const n = c.codePointAt(0) ?? 0;
  return n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
};
export const withoutControls = (text: string): string => [...text].filter((c) => !isControl(c)).join("");
export const hasControls = (text: string): boolean => [...text].some(isControl);

const timeOf = (p: Person): number => (p.status === "checked" && p.checkAt !== null ? p.checkAt : -1);
const before = (a: Person, b: Person): number => timeOf(b) - timeOf(a) || (a.who < b.who ? -1 : a.who > b.who ? 1 : 0);

function keepFirst(top: Person[], p: Person, size: number): void {
  const tail = top[top.length - 1];
  if (top.length === size && tail !== undefined && before(p, tail) >= 0) return;
  let lo = 0;
  let hi = top.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const there = top[mid];
    if (there !== undefined && before(there, p) <= 0) lo = mid + 1;
    else hi = mid;
  }
  top.splice(lo, 0, p);
  if (top.length > size) top.pop();
}

function rowOf(p: Person, nameOf: (who: string) => string): AttendanceRow {
  const method = p.status === "checked" ? METHOD[p.kind] : undefined;
  return {
    who: p.who,
    displayName: nameOf(p.who),
    status: p.status === "checked" || p.status === "going" || p.status === "pending" ? p.status : "rejected",
    ...(method ? { method } : {}),
    ...(p.status === "checked" && p.checkAt !== null ? { checkedAt: p.checkAt } : {}),
    sync: { state: p.pending ? "pending" : "synced" },
  };
}

function decodedWho(text: string): string | undefined {
  let who: string;
  try {
    who = decodeURIComponent(text);
  } catch {
    return undefined;
  }
  return who.length <= WHO_MAX && encodeURIComponent(who) === text ? who : undefined;
}

export function attendanceOf(snap: EventsSnap, q: AttendanceQuery, nameOf: (who: string) => string): ActionOutcome<AttendanceView> {
  const got = manageOf(snap, q.key);
  if (!got.ok) return got;
  const e = got.data;
  const filter = q.filter ?? "all";
  const keep = Object.hasOwn(FILTERS, filter) ? FILTERS[filter] : undefined;
  if (!keep) return badQuery("filter");
  if (q.query !== undefined && (typeof q.query !== "string" || q.query.length > ATTENDANCE_QUERY_MAX)) return badQuery("query");
  const limit = q.page?.limit ?? ATTENDANCE_PAGE;
  if (!Number.isInteger(limit) || limit < 1 || limit > ATTENDANCE_PAGE_MAX) return badQuery("page.limit");
  const want = withoutControls(q.query ?? "")
    .trim()
    .toLowerCase();
  const bound = fnv(JSON.stringify([e.polis, e.id, filter, want]));
  let after: { readonly at: number; readonly who: string } | undefined;
  if (q.page?.cursor !== undefined) {
    const cursor: unknown = q.page.cursor;
    const m = typeof cursor === "string" ? CURSOR.exec(cursor) : null;
    const who = m?.[3] !== undefined ? decodedWho(m[3]) : undefined;
    if (!m?.[2] || who === undefined || m[1] !== bound) return badQuery("page.cursor");
    after = { at: Number(m[2]), who };
  }
  const found: Person[] = [];
  for (const p of e.people.values()) {
    if (!ROW_STATUS.has(p.status) || !keep(p)) continue;
    if (want && !p.who.toLowerCase().startsWith(want) && !nameOf(p.who).toLowerCase().includes(want)) continue;
    if (after && (timeOf(p) > after.at || (timeOf(p) === after.at && p.who <= after.who))) continue;
    keepFirst(found, p, limit + 1);
  }
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  const more = found.length > limit && last !== undefined;
  return {
    ok: true,
    data: {
      counts: attendanceCounts(e),
      recent: {
        items: page.map((p) => rowOf(p, nameOf)),
        ...(more ? { nextCursor: `${bound}.${timeOf(last)}.${encodeURIComponent(last.who)}` } : {}),
      },
    },
  };
}

export const eventKeyOf = (e: Pick<Ev, "polis" | "id">): EventKey => ({ city: e.polis, event: e.id });
