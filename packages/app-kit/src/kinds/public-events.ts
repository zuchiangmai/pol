import { recordCodeMap, recordSlug, shortCodeOfId } from "@pol/contract/routes";
import { defineCommands } from "../commands.ts";
import { refused } from "../outcome.ts";
import { type Infer, s } from "../schema.ts";
import { EVENT_SPAN_MS, type Happening, LIVE_GRACE_MS } from "./events.ts";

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
  tz: s.optional(s.string()),
  state: s.string(),
  tags: s.array(s.string()),
};
const listArgs = s.object({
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

export function publicEventIndex(happenings: readonly Happening[]) {
  const visible = happenings.filter(
    (e) =>
      (e.standing === "on" || e.standing === "cancelled") &&
      !e.binned &&
      e.body.state !== "removed" &&
      e.body.kind !== "season" &&
      (e.body.scope === undefined || e.body.scope === "public"),
  );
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
      return {
        key: e.key,
        at: e.at,
        about,
        cancelled,
        state,
        summary: { ...identity, title, place, start, end, ...(tz ? { tz } : {}), tags: [...(tags ?? [])] },
      };
    })
    .sort((a, b) => a.summary.start - b.summary.start || a.summary.id.localeCompare(b.summary.id));
}
type PublicEvent = ReturnType<typeof publicEventIndex>[number];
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
      doc: "List public city events by start time, excluding cancellations. Use from and until for a week. Follow nextCursor.",
      effect: "read",
      args: listArgs,
      ret: listResult,
      async run({ from, until, when, query, tag, limit = 20, cursor }) {
        if (limit < 1 || limit > 100 || (from !== undefined && until !== undefined && until <= from))
          return refused("invalid", "Use a valid date range and limit from 1 to 100.");
        const snap = await load();
        if (!snap) return unavailable();
        const { events, at } = snap;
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
        return {
          ok: true,
          data: {
            at,
            ...(from !== undefined ? { from } : {}),
            ...(until !== undefined ? { until } : {}),
            total: rows.length,
            items: page.items.map((e) => ({ ...e.summary, state: phase(e, at) })),
            ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    },
    show: {
      doc: "Check one public city event, including a cancelled event.",
      effect: "read",
      args: showArgs,
      ret: showResult,
      async run({ event }) {
        const snap = await load();
        if (!snap) return unavailable();
        const key = event.trim().replace(/^\/events\//, "");
        const matches = snap.events.filter((e) => {
          const info = e.summary;
          return key === info.id || key === e.key || key === info.slug || key === info.code;
        });
        const found = matches.length === 1 ? matches[0] : undefined;
        if (!found) return refused("not_found", "No matching public event. Use events.list.");
        return { ok: true, data: { ...found.summary, state: phase(found, snap.at), about: found.about, at: snap.at } };
      },
    },
  });
}
