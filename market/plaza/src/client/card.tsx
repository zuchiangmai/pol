import type { EntryProps, Source } from "@pol/ui";
import { DeskCard, DeskCardLead, type DeskCardRow, DeskCardRows, DeskHead, type DeskMark } from "@pol/ui-kit/desk-card";
import type {} from "@pol/ui-widgets/model";
import { type ReactNode, type UIEvent, useMemo, useRef, useState } from "react";
import type { Plaza, PlazaConfig, PlazaEvent, ShowcaseEvent, ShowcasePhoto } from "../model.ts";
import { splitShowcase, usePhotoSrc } from "./page.tsx";
import { rulesOf } from "./rules.ts";
import { under, wall, wallFmt, whenOf } from "./when.ts";
import "./card.css";

/** What the plaza's widgets on the home read: the showcase and the minute. */
export interface PlazaCardFace {
  readonly hooks: { readonly plaza: Source<Plaza>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", PlazaCardFace, never, "plaza">;
type T = Props["t"];
type UseFile = Props["useFile"];

/** One event the card says, with the picture it leads with when the showcase has one. */
export interface CardItem {
  readonly event: PlazaEvent;
  readonly photo?: ShowcasePhoto;
}

const CARD_ITEMS = 3;
const MOMENT_SLIDES = 6;
const FLASH_ITEMS = 12;
const FLASH_PHOTOS = 2;
const FLASH_NOTES = 1;

/**
 * What the card says when the showcase has no picture, first to last: the events the showcase leads with (those a
 * curator pinned first), then the events coming, soonest first; each event once, three at most.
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

/**
 * The slides of 时刻, first to last: the showcase's events that have a picture, those it leads with (pinned first)
 * before the rest in the plaza's order; six at most.
 */
export function momentSlides(events: readonly ShowcaseEvent[], config: PlazaConfig, now: number): readonly ShowcaseEvent[] {
  const { heroes, scenes } = splitShowcase(events, rulesOf(config), now);
  return [...heroes, ...scenes].filter((event) => event.photos.length > 0).slice(0, MOMENT_SLIDES);
}

/** One thing 活动的瞬间 shows from an event: a photo someone took there, or a note someone left. */
export type FlashItem = {
  readonly key: string;
  readonly event: ShowcaseEvent;
  /** Who shared it, "" when the plaza does not know. */
  readonly who: string;
} & ({ readonly kind: "photo"; readonly photo: ShowcasePhoto } | { readonly kind: "note"; readonly text: string });

const begun = (event: ShowcaseEvent, now: number): boolean => event.start <= now || event.state === "live" || event.state === "ended";

/**
 * What 活动的瞬间 shows, newest event first: from each event the plaza shows that has begun, its first two photos
 * taken there and the first note left on it, a note between the photos; twelve at most. Event and deck covers are
 * not photos taken there.
 */
export function flashItems(events: readonly ShowcaseEvent[], now: number): readonly FlashItem[] {
  const recent = events.filter((event) => event.shown && begun(event, now)).sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1));
  const out: FlashItem[] = [];
  for (const event of recent) {
    const photos: FlashItem[] = event.photos
      .filter((photo) => photo.real === true)
      .slice(0, FLASH_PHOTOS)
      .map((photo) => ({ key: photo.id, event, who: photo.who ?? "", kind: "photo", photo }));
    const notes: FlashItem[] = (event.materials ?? [])
      .filter((m) => m.kind === "note" && m.title.trim() !== "")
      .slice(0, FLASH_NOTES)
      .map((m) => ({ key: m.id, event, who: m.who ?? "", kind: "note", text: m.title.trim() }));
    const [first, ...rest] = photos;
    out.push(...(first ? [first] : []), ...notes, ...rest);
    if (out.length >= FLASH_ITEMS) break;
  }
  return out.slice(0, FLASH_ITEMS);
}

const NEXT = (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M7 4l5 5-5 5" />
  </svg>
);

function MomentSlide({ event, useFile, t }: { readonly event: ShowcaseEvent; readonly useFile: UseFile; readonly t: T }): ReactNode {
  const src = usePhotoSrc(event.photos[0], useFile);
  const date = wallFmt(wall(event.start, event.tz), { year: "numeric", month: "long", day: "numeric", weekday: "short" });
  const line = event.place || event.organizer || "";
  const photos = event.realPhotos;
  const recordings = event.recordings ?? 0;
  const count = [
    photos > 0 ? t("{n, plural, one {# photo} other {# photos}}", { n: photos }) : "",
    recordings > 0 ? t("{n, plural, one {# recording} other {# recordings}}", { n: recordings }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <a className="pz-w-mo-slide" href={event.href}>
      {src ? <img className="pz-w-mo-pic" src={src} alt="" loading="lazy" draggable={false} /> : null}
      <span className="pz-w-mo-said">
        <span className="pz-w-mo-date">{date}</span>
        <span className="pz-w-mo-title" dir="auto">
          {event.title || t("Untitled event")}
        </span>
        {line ? (
          <span className="pz-w-mo-line" dir="auto">
            {line}
          </span>
        ) : null}
        {count ? <span className="pz-w-mo-count">{count}</span> : null}
      </span>
    </a>
  );
}

function Moments({
  slides,
  mark,
  name,
  useFile,
  t,
}: {
  readonly slides: readonly ShowcaseEvent[];
  readonly mark: DeskMark;
  readonly name: string;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const current = Math.min(at, slides.length - 1);
  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    const box = e.currentTarget;
    const seen = box.clientWidth > 0 ? Math.round(Math.abs(box.scrollLeft) / box.clientWidth) : 0;
    if (seen !== at) setAt(seen);
  };
  const next = (): void => {
    const box = track.current;
    if (!box) return;
    box.scrollTo({ left: ((current + 1) % slides.length) * box.clientWidth });
  };
  return (
    <div className="dc pz-w-mo">
      <div className="pz-w-mo-track" ref={track} onScroll={onScroll}>
        {slides.map((event) => (
          <MomentSlide key={event.id} event={event} useFile={useFile} t={t} />
        ))}
      </div>
      <div className="pz-w-mo-head">
        <DeskHead mark={mark} name={name} href="/plaza" light />
      </div>
      {slides.length > 1 ? (
        <>
          <span className="pz-w-mo-dots" aria-hidden="true">
            {slides.map((event, i) => (
              <span key={event.id} className="pz-w-mo-dot" data-on={i === current ? "" : undefined} />
            ))}
          </span>
          <button type="button" className="pz-w-mo-next" aria-label={t("Next moment")} onClick={next}>
            {NEXT}
          </button>
        </>
      ) : null}
    </div>
  );
}

/** 时刻: the plaza's events with their pictures, one slide at a time; with none, the events coming. */
export function PlazaCard({ size, mark, name, usePlaza, useNow, useFile, t }: Props): ReactNode {
  const events = usePlaza((plaza) => plaza.events);
  const config = usePlaza((plaza) => plaza.config);
  const coming = usePlaza((plaza) => plaza.coming);
  const loaded = usePlaza((plaza) => plaza.loaded !== false);
  const now = useNow((n) => n);
  const slides = useMemo(() => momentSlides(events, config, now), [events, config, now]);
  const items = useMemo(() => cardItems(events, config, coming, now), [events, config, coming, now]);
  const lead = items[0];
  const cover = usePhotoSrc(slides.length === 0 ? lead?.photo : undefined, useFile);
  if (slides.length > 0) return <Moments slides={slides} mark={mark} name={name} useFile={useFile} t={t} />;
  const head = <DeskHead mark={mark} name={name} href="/plaza" />;
  if (lead === undefined) {
    return (
      <DeskCard>
        {head}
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
    <DeskCard>
      {head}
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

function FlashPhoto({ photo, useFile }: { readonly photo: ShowcasePhoto; readonly useFile: UseFile }): ReactNode {
  const src = usePhotoSrc(photo, useFile);
  return <span className="pz-w-fl-pic">{src ? <img src={src} alt="" loading="lazy" draggable={false} /> : null}</span>;
}

/** 活动的瞬间: photos people took at recent events and notes they left there, side by side. */
export function PlazaFlash({ mark, name, usePlaza, useNow, useFile, t }: Props): ReactNode {
  const events = usePlaza((plaza) => plaza.events);
  const loaded = usePlaza((plaza) => plaza.loaded !== false);
  const now = useNow((n) => n);
  const items = useMemo(() => flashItems(events, now), [events, now]);
  const head = <DeskHead mark={mark} name={name} href="/plaza" />;
  if (items.length === 0) {
    return (
      <DeskCard>
        {head}
        <DeskCardLead href="/plaza" title={loaded ? t("No photos from events yet") : undefined} />
      </DeskCard>
    );
  }
  return (
    <div className="dc pz-w-fl">
      {head}
      <div className="pz-w-fl-strip">
        {items.map((item) => (
          <a key={item.key} className="pz-w-fl-item" href={item.event.href}>
            {item.kind === "photo" ? (
              <FlashPhoto photo={item.photo} useFile={useFile} />
            ) : (
              <span className="pz-w-fl-note" dir="auto">
                {t("“{text}”", { text: item.text })}
              </span>
            )}
            <span className="pz-w-fl-who" dir="auto">
              {[item.who, item.event.title || t("Untitled event")].filter(Boolean).join(" · ")}
            </span>
          </a>
        ))}
      </div>
    </div>
  );
}
