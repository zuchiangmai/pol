import {
  calendarFromHeld,
  cell,
  type DomainCalendarSnap,
  derive,
  domainCalendarOf,
  EVENT_SPAN_MS,
  eventSlug,
  fileCid,
  type Happening,
  LIVE_GRACE_MS,
  v02FromHeld,
} from "@pol/app-kit";
import { recordCodeMap, recordSlug } from "@pol/contract/routes";
import { sha256, toHex, utf8 } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import { demosEventsUnit } from "./units.ts";

type EventRelation = "host" | "going" | "pending" | "public";

type EventCover = { readonly cid: string; readonly type: string } | { readonly url: string };

export interface AgentCalendarEvent {
  readonly cover?: EventCover;
  readonly ref: string;
  readonly title: string;
  readonly place: string;
  readonly start: number;
  readonly end: number;
  readonly relation: EventRelation;
  readonly ended: boolean;
  readonly href: string;
  readonly archive?: string;
}

export interface AgentCalendar {
  readonly at: number;
  readonly ready: boolean;
  readonly events: readonly AgentCalendarEvent[];
}

function relationOf(h: Happening, me: string): EventRelation {
  if ((h.hosts ?? [h.host]).includes(me)) return "host";
  if (h.pending?.includes(me)) return "pending";
  return (h.approved ?? h.joined).includes(me) ? "going" : "public";
}
function coverOf({ body: { coverFile, src, image } }: Happening): EventCover | undefined {
  if (coverFile) return { cid: fileCid(coverFile), type: coverFile.mime };
  return src !== undefined && image ? { url: image } : undefined;
}

interface CalendarAccess {
  readonly me: string;
  readonly resident: boolean;
  readonly archive: boolean;
}

export interface CalendarEntry {
  readonly event: Omit<AgentCalendarEvent, "ended">;
  readonly endsAt: number;
}

export function agentEvents(happenings: readonly Happening[], { me, resident, archive }: CalendarAccess): readonly CalendarEntry[] {
  const events: CalendarEntry[] = [];
  const codes = recordCodeMap(happenings.map((h) => h.ref));
  const channels = new Map<string, string>();
  if (archive) {
    for (const { ref } of happenings) channels.set(ref, toHex(sha256(utf8(ref))));
  }
  const channelCodes = recordCodeMap(channels.values());
  for (const h of happenings) {
    const relation = relationOf(h, me);
    const { title, place, start, scope, state } = h.body;
    if (h.standing !== "on" || h.archived || (scope === "link" && relation === "public") || (scope === "polis" && !resident)) continue;
    const end = h.body.end > start ? h.body.end : start + EVENT_SPAN_MS;
    const cover = coverOf(h);
    const channel = scope === undefined || scope === "public" ? channels.get(h.ref) : undefined;
    events.push({
      endsAt: state === "ended" ? -Infinity : state === "live" ? Math.max(h.at, end) + LIVE_GRACE_MS : end,
      event: {
        ref: h.ref,
        title,
        place,
        start,
        end,
        relation,
        href: `/events/${eventSlug(h, codes)}`,
        ...(cover ? { cover } : {}),
        ...(channel ? { archive: `/archive/e/${recordSlug(channel, title, channelCodes)}` } : {}),
      },
    });
  }
  return events;
}

export function calendarAt(at: number, rows: readonly CalendarEntry[] | null, archiveEnabled = true): AgentCalendar {
  return {
    at,
    ready: rows !== null,
    events:
      rows?.map(({ event: { archive, ...event }, endsAt }) => ({
        ...event,
        ...(archiveEnabled && archive ? { archive } : {}),
        ended: endsAt <= at,
      })) ?? [],
  };
}

export function eventSource(ctx: DemosCtx) {
  const city = ctx.city.now().did;
  const shared = domainCalendarOf(ctx["domain.events"]);
  const held = shared ? undefined : ctx.projections.register(demosEventsUnit(city));
  return derive(
    [
      ctx.city.source,
      shared ?? cell<DomainCalendarSnap>({ ready: false, happenings: [] }),
      held ?? cell([]),
      held?.status ?? cell({ ready: false }),
    ],
    (view, calendar, items, status) => {
      const me = view.me;
      if (
        !me ||
        view.did !== city ||
        !view.holders.coordinator.includes(me) ||
        view.closed !== undefined ||
        !(shared ? calendar.ready : status.ready)
      )
        return null;
      const events = shared ? calendar.happenings : calendarFromHeld(items, view, v02FromHeld(items, city));
      return agentEvents(events, { me, resident: view.resident || view.residents.includes(me), archive: true });
    },
  );
}
