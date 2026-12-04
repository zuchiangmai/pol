import type { EntryProps, Source } from "@pol/ui";
import type {} from "@pol/ui-desk/model";
import { DeskCard, DeskCardLead, type DeskCardRow, DeskCardRows } from "@pol/ui-kit/desk-card";
import { type ReactNode, useMemo } from "react";
import type { Ev, EvCity, EventsSnap } from "../model.ts";
import { evSlug } from "./kit.ts";
import { clock, dayLabel, inCity, over, phase, wall } from "./lib/ev.ts";

/** What the events' card on the desktop reads: the events this device knows of and the minute. */
export interface EventsCardFace {
  readonly hooks: { readonly events: Source<EventsSnap>; readonly clock: Source<number> };
}

type Props = EntryProps<"desk.widget", EventsCardFace, never, "events">;

const CARD_EVENTS = 3;

/**
 * The events the card says: those on the city's calendar that are not over and not cancelled, the one starting
 * first before the others, three at most. An event reached by its link alone is not on the calendar.
 */
export function nextEvents(world: ReadonlyMap<string, Ev>, city: EvCity | null, now: number): readonly Ev[] {
  return [...world.values()]
    .filter((e) => e.scope !== "link" && e.state !== "cancelled" && inCity(e, city) && !over(e, now))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
    .slice(0, CARD_EVENTS);
}

export function EventsCard({ size, useEvents, useClock, t }: Props): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const loaded = useEvents((snap) => snap.loaded);
  const now = useClock((n) => n);
  const next = useMemo(() => nextEvents(world, city, now), [world, city, now]);
  const lead = next[0];
  if (lead === undefined) {
    return (
      <DeskCard tinted>
        <DeskCardLead href="/events" title={loaded ? t("No upcoming events") : undefined} />
      </DeskCard>
    );
  }
  const href = (e: Ev): string => `/events/${evSlug({ world }, e)}`;
  const day = (e: Ev): string => {
    const at = wall(e.start, e.tz);
    const here = wall(now, e.tz);
    if (at.key === here.key) return t("Today");
    if (at.key === wall(now + 86_400_000, e.tz).key) return t("Tomorrow");
    return dayLabel(at);
  };
  const going = (e: Ev): boolean => {
    const p = phase(e, now);
    return p === "live" || p === "due";
  };
  const rows = next.slice(1).map(
    (e): DeskCardRow => ({
      key: e.id,
      href: href(e),
      title: e.title,
      note: going(e) ? t("Happening now") : `${day(e)} ${clock(wall(e.start, e.tz))}`,
    }),
  );
  return (
    <DeskCard tinted split={size === "medium"}>
      <DeskCardLead
        href={href(lead)}
        kicker={going(lead) ? t("Happening now") : day(lead)}
        figure={clock(wall(lead.start, lead.tz))}
        title={lead.title}
        meta={lead.place}
      />
      {size === "small" ? null : <DeskCardRows rows={rows} />}
    </DeskCard>
  );
}
