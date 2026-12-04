import type { EntryProps, Source } from "@pol/ui";
import type {} from "@pol/ui-desk/model";
import { DeskCard, DeskCardLead, type DeskCardRow, DeskCardRows } from "@pol/ui-kit/desk-card";
import { type ReactNode, useMemo } from "react";
import type { Plaza, PlazaConfig, PlazaEvent, ShowcaseEvent, ShowcasePhoto } from "../model.ts";
import { splitShowcase, usePhotoSrc } from "./page.tsx";
import { rulesOf } from "./rules.ts";
import { under, whenOf } from "./when.ts";

/** What the plaza's card on the desktop reads: the showcase and the minute. */
export interface PlazaCardFace {
  readonly hooks: { readonly plaza: Source<Plaza>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", PlazaCardFace, never, "plaza">;

/** One event the card says, with the picture it leads with when the showcase has one. */
export interface CardItem {
  readonly event: PlazaEvent;
  readonly photo?: ShowcasePhoto;
}

const CARD_ITEMS = 3;

/**
 * What the card says, first to last: the events the showcase leads with (those a curator pinned first), then the
 * events coming, soonest first; each event once, three at most.
 */
export function cardItems(
  events: readonly ShowcaseEvent[],
  config: PlazaConfig,
  coming: readonly PlazaEvent[],
  now: number,
): readonly CardItem[] {
  const { heroes } = splitShowcase(events, rulesOf(config), now);
  const items: CardItem[] = heroes.map((event) => {
    const photo = event.photos[0];
    return photo ? { event, photo } : { event };
  });
  for (const event of coming) if (!items.some((item) => item.event.id === event.id)) items.push({ event });
  return items.slice(0, CARD_ITEMS);
}

export function PlazaCard({ size, usePlaza, useNow, useFile, t }: Props): ReactNode {
  const events = usePlaza((plaza) => plaza.events);
  const config = usePlaza((plaza) => plaza.config);
  const coming = usePlaza((plaza) => plaza.coming);
  const loaded = usePlaza((plaza) => plaza.loaded !== false);
  const now = useNow((n) => n);
  const items = useMemo(() => cardItems(events, config, coming, now), [events, config, coming, now]);
  const lead = items[0];
  const cover = usePhotoSrc(lead?.photo, useFile);
  if (lead === undefined) {
    return (
      <DeskCard>
        <DeskCardLead href="/plaza" title={loaded ? t("No events showing") : undefined} />
      </DeskCard>
    );
  }
  const when = (event: PlazaEvent): string => whenOf(event, now, t("Today"), t("Tomorrow"));
  const rows = items.slice(1).map(
    ({ event }): DeskCardRow => ({
      key: event.id,
      href: event.href,
      title: event.title || t("Untitled event"),
      note: under(event, now) ? t("Happening now") : when(event),
    }),
  );
  return (
    <DeskCard split={size === "medium"}>
      <DeskCardLead
        href={lead.event.href}
        cover={cover}
        kicker={under(lead.event, now) ? t("Happening now") : undefined}
        title={lead.event.title || t("Untitled event")}
        meta={[when(lead.event), lead.event.place].filter(Boolean).join(" · ")}
      />
      {size === "small" ? null : <DeskCardRows rows={rows} />}
    </DeskCard>
  );
}
