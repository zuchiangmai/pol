import { recordCodeMap, recordSlug, shortCodeOfId } from "@pol/contract/routes";
import { defineCommands } from "../commands.ts";
import { refused } from "../outcome.ts";
import { type Infer, s } from "../schema.ts";
import { EVENT_SPAN_MS, type Happening, LIVE_GRACE_MS } from "./events.ts";

const HOUR = 3_600_000;

interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly wd: number;
  readonly key: string;
}

const fmts = new Map<string, Intl.DateTimeFormat>();
function fmtOf(tz: string): Intl.DateTimeFormat | undefined {
  const cached = fmts.get(tz);
  if (cached) return cached;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    if (fmts.size >= 64) fmts.clear();
    fmts.set(tz, fmt);
    return fmt;
  } catch {
    return undefined;
  }
}

export function eventWall(ts: number, tz: string): Wall {
  const fmt = fmtOf(tz) ?? fmtOf("UTC");
  if (!fmt) throw new Error("UTC calendar unavailable");
  const p = Object.fromEntries(fmt.formatToParts(ts).map((x) => [x.type, x.value]));
  const y = Number(p.year);
  const mo = Number(p.month);
  const d = Number(p.day);
  const h = Number(p.hour) % 24;
  const mi = Number(p.minute);
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}

export const eventZoneOffset = (ts: number, tz: string): number => {
  const w = eventWall(ts, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ts / 60_000) * 60_000;
};

export function formatEventTime(ts: number, tz: string): string {
  const safeTz = fmtOf(tz) ? tz : "UTC";
  const w = eventWall(ts, safeTz);
  const offMin = Math.round(eventZoneOffset(ts, safeTz) / 60_000);
  const sign = offMin >= 0 ? "+" : "-";
  const abs = Math.abs(offMin);
  const oh = String(Math.trunc(abs / 60)).padStart(2, "0");
  const om = String(abs % 60).padStart(2, "0");
  const hh = String(w.h).padStart(2, "0");
  const mi = String(w.mi).padStart(2, "0");
  return `${w.key}T${hh}:${mi}${sign}${oh}:${om}`;
}

export function zonedEventTime(value: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || "");
  if (!m) return Number.NaN;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const before = eventZoneOffset(guess - 36 * HOUR, tz);
  const after = eventZoneOffset(guess + 36 * HOUR, tz);
  const fits = [...new Set([guess - before, guess - after])].filter((ts) => {
    const w = eventWall(ts, tz);
    return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) === guess;
  });
  return fits.length ? Math.min(...fits) : guess - before;
}

export function shiftEventDay(day: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10);
}

export function eventCalendarZone(list: readonly { readonly tz?: string }[], fallback: string): string {
  const n = new Map<string, number>();
  for (const e of list) if (e.tz) n.set(e.tz, (n.get(e.tz) || 0) + 1);
  let best = fallback;
  let most = 0;
  for (const [tz, k] of n) {
    if (k > most) {
      best = tz;
      most = k;
    }
  }
  return best;
}

export function eventIdentity(id: string, title: string, codes: ReadonlyMap<string, string>) {
  const slug = recordSlug(id, title, codes);
  return { id, code: codes.get(id) ?? shortCodeOfId(id, codes), slug, href: `/events/${slug}` };
}

export function paginateEventItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf?: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let start = 0;
  if (trimmed !== "") {
    const matched = keyOf ? all.findIndex((item) => keyOf(item) === trimmed) : -1;
    if (matched >= 0) {
      start = matched + 1;
    } else {
      const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = match ? Math.min(all.length, Number.parseInt(match[1] ?? "0", 10)) : all.length;
    }
  }
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  const last = page.at(-1);
  const lastKey = last !== undefined && keyOf ? keyOf(last) : "";
  return { items: page, nextCursor: lastKey !== "" ? lastKey : String(start + page.length) };
}

const summary = {
  id: s.string(),
  code: s.string(),
  slug: s.string(),
  href: s.string(),
  title: s.string(),
  place: s.string(),
  start: s.int(),
  end: s.int(),
  startText: s.string(),
  endText: s.string(),
  tz: s.optional(s.string()),
  state: s.string(),
  eventReviewStatus: s.oneOf("approved"),
  rsvpApprovalRequired: s.boolean(),
  tags: s.array(s.string()),
};
const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const weekStartSchema = s.oneOf(...weekdays);
const listArgs = s.object({
  week: s.optional(s.doc(s.oneOf("current"), "This calendar week, instead of from and until.")),
  tz: s.optional(s.doc(s.text(64), "IANA time zone for week. Defaults to the public calendar zone or UTC.")),
  weekStart: s.optional(s.doc(weekStartSchema, "First day for week. Defaults to monday.")),
  from: s.optional(s.doc(s.int(), "Inclusive start time in Unix milliseconds.")),
  until: s.optional(s.doc(s.int(), "Exclusive end time in Unix milliseconds.")),
  tab: s.optional(s.oneOf("city")),
  when: s.optional(s.oneOf("upcoming", "past", "all")),
  query: s.optional(s.string(200)),
  tag: s.optional(s.string(40)),
  limit: s.optional(s.int()),
  cursor: s.optional(s.string(256)),
});
const showArgs = s.object({ event: s.doc(s.text(512), "Event ID, key, code, slug or /events/ link.") });
const listResult = s.object({
  at: s.int(),
  tz: s.optional(s.string()),
  weekStart: s.optional(weekStartSchema),
  from: s.optional(s.int()),
  until: s.optional(s.int()),
  total: s.int(),
  items: s.array(s.object(summary)),
  nextCursor: s.optional(s.string()),
});
const showResult = s.object({ ...summary, at: s.int(), about: s.string() });
export function scheduledEventPhase(start: number, end: number, now: number) {
  return now > end ? "past" : now >= start ? "due" : "upcoming";
}

export function isPublicCalendarEvent(e: Happening) {
  return (
    (e.standing === "on" || e.standing === "cancelled") &&
    !e.binned &&
    e.body.state !== "removed" &&
    e.body.kind !== "season" &&
    (e.body.scope === undefined || e.body.scope === "public")
  );
}

export function publicEventIndex(happenings: readonly Happening[]) {
  const visible = happenings.filter(isPublicCalendarEvent);
  const codes = recordCodeMap(visible.map((e) => e.ref));
  const worldCodes = visible.length === happenings.length ? codes : recordCodeMap(happenings.map((e) => e.ref));
  return visible
    .map((e) => {
      const { title, place, start, tz, state, tags, about } = e.body;
      const identity = eventIdentity(e.ref, title, codes);
      if (worldCodes.get(e.ref) !== identity.code) {
        identity.slug = encodeURIComponent(e.ref);
        identity.href = `/events/${identity.slug}`;
      }
      const end = e.body.end > start ? e.body.end : start + EVENT_SPAN_MS;
      const cancelled = e.standing === "cancelled" || state === "cancelled" || e.body.cancelled === true;
      const rsvpApprovalRequired = e.body.approve === true;
      return {
        key: e.key,
        at: e.at,
        about,
        cancelled,
        state,
        summary: {
          ...identity,
          title,
          place,
          start,
          end,
          ...(tz ? { tz } : {}),
          eventReviewStatus: "approved" as const,
          rsvpApprovalRequired,
          tags: [...(tags ?? [])],
        },
      };
    })
    .sort((a, b) => a.summary.start - b.summary.start || a.summary.id.localeCompare(b.summary.id));
}
type PublicEvent = ReturnType<typeof publicEventIndex>[number];
function weekZone(tz: string) {
  return !/^[+-]/.test(tz) && fmtOf(tz) !== undefined;
}

function calendarWeek(events: readonly PublicEvent[], at: number, options: Infer<typeof listArgs>) {
  const zone =
    options.tz ??
    eventCalendarZone(
      events.filter((e) => !e.cancelled).map((e) => e.summary),
      "UTC",
    );
  const tz = weekZone(zone) ? zone : "UTC";
  const weekStart = options.weekStart ?? "monday";
  const today = eventWall(at, tz);
  const first = shiftEventDay(today.key, -((today.wd - weekdays.indexOf(weekStart) + 7) % 7));
  return {
    tz,
    weekStart,
    from: zonedEventTime(`${first}T00:00`, tz),
    until: zonedEventTime(`${shiftEventDay(first, 7)}T00:00`, tz),
  };
}

function phase(e: PublicEvent, now: number) {
  if (e.cancelled) return "cancelled";
  if (e.state === "ended") return "ended";
  if (e.state === "live") return now > Math.max(e.summary.end, e.at) + LIVE_GRACE_MS ? "past" : "live";
  return scheduledEventPhase(e.summary.start, e.summary.end, now);
}
export const publicEventReads = {
  commands: ["events.list", "events.show"],
  ownsRecord: (type: string) => type.startsWith("ev/"),
  needsDeviceAccess: (name: string, args: Record<string, unknown>) => name === "events.list" && (args.tab === "mine" || args.tab === "all"),
};

export function publicEventCommands(load: () => Promise<{ at: number; events: readonly PublicEvent[] } | undefined>) {
  const unavailable = () => refused("unavailable", "Public calendar data is incomplete. Try again later.");
  return defineCommands<
    { list: Infer<typeof listArgs>; show: Infer<typeof showArgs> },
    { list: Infer<typeof listResult>; show: Infer<typeof showResult> }
  >({
    list: {
      doc: "List approved public city events by start time, excluding cancellations. All returned events are already approved for the public calendar; rsvpApprovalRequired only indicates whether attendee sign-ups require host approval. Use week=current for this week, or from (inclusive) and until (exclusive). Follow nextCursor.",
      effect: "read",
      args: listArgs,
      ret: listResult,
      async run(args) {
        if (Object.keys(args).some((key) => !Object.hasOwn(listArgs.shape ?? {}, key)))
          return refused("invalid", "Unknown events.list argument.");
        const { week, tz, weekStart, when, query, tag, limit = 20, cursor } = args;
        if (week && (args.from !== undefined || args.until !== undefined))
          return refused("invalid", "Use week or from and until separately.");
        if (!week && (tz !== undefined || weekStart !== undefined)) return refused("invalid", "Use tz and weekStart with week=current.");
        if (tz !== undefined && !weekZone(tz)) return refused("invalid", "Use an IANA time zone.");
        if (limit < 1 || limit > 100 || (args.from !== undefined && args.until !== undefined && args.until <= args.from))
          return refused("invalid", "Use a valid date range and limit from 1 to 100.");
        const snap = await load();
        if (!snap) return unavailable();
        const { events, at } = snap;
        const range = week
          ? calendarWeek(events, at, args)
          : {
              ...(args.from !== undefined ? { from: args.from } : {}),
              ...(args.until !== undefined ? { until: args.until } : {}),
            };
        const { from, until } = range;
        const needle = query?.trim().toLowerCase();
        const rows = events.filter((e) => {
          const b = e.summary;
          if (e.cancelled || (from !== undefined && b.start < from) || (until !== undefined && b.start >= until)) return false;
          const state = phase(e, at);
          const over = state === "ended" || state === "past";
          if ((when === "upcoming" && over) || (when === "past" && !over)) return false;
          if (tag?.trim() && !b.tags?.some((t) => t.toLowerCase() === tag.trim().toLowerCase())) return false;
          return !needle || [b.title, b.place].some((t) => t.toLowerCase().includes(needle));
        });
        if (cursor && !rows.some((e) => e.summary.id === cursor)) return refused("invalid", "Refresh the event list before paging.");
        const page = paginateEventItems(rows, limit, cursor, (e) => e.summary.id);
        const defaultTz = eventCalendarZone(
          events.filter((e) => !e.cancelled).map((e) => e.summary),
          "UTC",
        );
        const fallbackTz = "tz" in range && range.tz ? range.tz : fmtOf(defaultTz) ? defaultTz : "UTC";
        return {
          ok: true,
          data: {
            at,
            ...range,
            total: rows.length,
            items: page.items.map((e) => {
              const itemTz = e.summary.tz && fmtOf(e.summary.tz) ? e.summary.tz : fallbackTz;
              return {
                ...e.summary,
                startText: formatEventTime(e.summary.start, itemTz),
                endText: formatEventTime(e.summary.end, itemTz),
                state: phase(e, at),
              };
            }),
            ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    },
    show: {
      doc: "Check one approved public city event, including a cancelled event. rsvpApprovalRequired only indicates whether attendee sign-ups require host approval, not event review status.",
      effect: "read",
      args: showArgs,
      ret: showResult,
      async run(args) {
        if (Object.keys(args).some((key) => !Object.hasOwn(showArgs.shape ?? {}, key)))
          return refused("invalid", "Unknown events.show argument.");
        const { event } = args;
        const snap = await load();
        if (!snap) return unavailable();
        const key = event.trim().replace(/^\/events\//, "");
        const matches = snap.events.filter((e) => {
          const info = e.summary;
          return key === info.id || key === e.key || key === info.slug || key === info.code;
        });
        const found = matches.length === 1 ? matches[0] : undefined;
        if (!found) return refused("not_found", "No matching public event. Use events.list.");
        const defaultTz = eventCalendarZone(
          snap.events.filter((e) => !e.cancelled).map((e) => e.summary),
          "UTC",
        );
        const itemTz = found.summary.tz && fmtOf(found.summary.tz) ? found.summary.tz : fmtOf(defaultTz) ? defaultTz : "UTC";
        return {
          ok: true,
          data: {
            ...found.summary,
            startText: formatEventTime(found.summary.start, itemTz),
            endText: formatEventTime(found.summary.end, itemTz),
            state: phase(found, snap.at),
            about: found.about,
            at: snap.at,
          },
        };
      },
    },
  });
}
