import { isArchiveText } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import { DeskCard, DeskCardLead, type DeskCardRow, DeskCardRows, DeskHead, type DeskMark } from "@pol/ui-kit/desk-card";
import type {} from "@pol/ui-widgets/model";
import { type ReactNode, type UIEvent, useId, useMemo, useRef, useState } from "react";
import type { Plaza, PlazaConfig, PlazaEvent, ShowcaseEvent, ShowcasePhoto } from "../model.ts";
import { rulesOf } from "../rules.ts";
import { splitShowcase, under, wall } from "../when.ts";
import { wallFmt, whenOf } from "./format.ts";
import { usePhotoSrc } from "./page.tsx";
import "./card.css";

export interface PlazaCardFace {
  readonly hooks: { readonly plaza: Source<Plaza>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", PlazaCardFace, never, "plaza">;
type T = Props["t"];
type UseFile = Props["useFile"];

export interface CardItem {
  readonly event: PlazaEvent;
  readonly photo?: ShowcasePhoto;
}

export interface WindowSummary {
  readonly heroes: readonly ShowcaseEvent[];
  readonly shownCount: number;
  readonly daysSince: number | null;
  readonly stale: boolean;
}

const CARD_ITEMS = 3;
const MOMENT_SLIDES = 6;
const FLASH_ITEMS = 12;
const FLASH_PHOTOS = 2;
const FLASH_NOTES = 1;
const DAY_MS = 86_400_000;

const two = (n: number): string => String(n).padStart(2, "0");

export function CourtyardDuskArt({ className = "pz-w-dusk" }: { readonly className?: string }): ReactNode {
  const uid = useId();
  const skyId = `${uid}-sky`;
  const glowId = `${uid}-glow`;
  return (
    <svg className={className} viewBox="0 0 360 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={skyId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1b3552" />
          <stop offset="56%" stopColor="#5a4558" />
          <stop offset="100%" stopColor="#c8643c" />
        </linearGradient>
        <radialGradient id={glowId} cx="0.62" cy="0.58" r="0.48">
          <stop offset="0%" stopColor="#f6c7a8" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#c8643c" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="360" height="180" fill={`url(#${skyId})`} />
      <circle cx="226" cy="96" r="76" fill={`url(#${glowId})`} />
      <path d="M0 124 Q88 96 174 118 T360 112 L360 180 L0 180 Z" fill="#182736" opacity="0.52" />
      <polygon points="58,108 180,62 302,108 282,114 180,76 78,114" fill="#14202b" />
      <polygon points="84,114 180,80 276,114" fill="#233342" />
      <rect x="96" y="114" width="7" height="44" fill="#14202b" />
      <rect x="148" y="114" width="7" height="44" fill="#14202b" />
      <rect x="205" y="114" width="7" height="44" fill="#14202b" />
      <rect x="257" y="114" width="7" height="44" fill="#14202b" />
      <circle cx="125" cy="126" r="5" fill="#f6c7a8" />
      <circle cx="180" cy="124" r="6" fill="#ffd9ba" />
      <circle cx="235" cy="126" r="5" fill="#f6c7a8" />
      <rect x="44" y="156" width="272" height="8" rx="2" fill="#14202b" />
      <rect x="24" y="164" width="312" height="16" fill="#0f1822" />
    </svg>
  );
}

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

export function momentSlides(events: readonly ShowcaseEvent[], config: PlazaConfig, now: number): readonly ShowcaseEvent[] {
  const { heroes, scenes } = splitShowcase(events, rulesOf(config), now);
  return [...heroes, ...scenes].filter((event) => event.photos.length > 0).slice(0, MOMENT_SLIDES);
}

export function windowSummary(events: readonly ShowcaseEvent[], config: PlazaConfig, now: number): WindowSummary {
  const { heroes, scenes, chronicles, shownCount } = splitShowcase(events, rulesOf(config), now);
  const all = [...heroes, ...scenes, ...chronicles];
  if (all.length === 0) {
    return { heroes, shownCount: 0, daysSince: null, stale: false };
  }
  const latest = all.reduce((max, ev) => Math.max(max, Math.min(ev.start, now)), Number.NEGATIVE_INFINITY);
  const daysSince = Math.max(0, Math.floor((now - (Number.isFinite(latest) ? latest : now)) / DAY_MS));
  return { heroes, shownCount, daysSince, stale: daysSince > 7 };
}

export type FlashItem = {
  readonly key: string;
  readonly event: ShowcaseEvent;
  readonly who: string;
} & ({ readonly kind: "photo"; readonly photo: ShowcasePhoto } | { readonly kind: "note"; readonly text: string });

const begun = (event: ShowcaseEvent, now: number): boolean => event.start <= now || event.state === "live" || event.state === "ended";

export function flashItems(events: readonly ShowcaseEvent[], now: number): readonly FlashItem[] {
  const recent = events.filter((event) => event.shown && begun(event, now)).sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1));
  const out: FlashItem[] = [];
  for (const event of recent) {
    const photos: FlashItem[] = event.photos
      .filter((photo) => photo.real === true)
      .slice(0, FLASH_PHOTOS)
      .map((photo) => ({ key: photo.id, event, who: photo.who ?? "", kind: "photo", photo }));
    const notes: FlashItem[] = (event.materials ?? [])
      .filter((m) => isArchiveText(m.kind) && m.title.trim() !== "")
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
    <a className="pz-w-mo-slide" href={event.href} data-quick-item={event.id}>
      {src ? (
        <img className="pz-w-mo-pic" src={src} alt="" loading="lazy" draggable={false} />
      ) : (
        <CourtyardDuskArt className="pz-w-mo-art" />
      )}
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
  const counter = <span className="pz-w-mo-counter">{`${two(current + 1)} / ${two(slides.length)}`}</span>;
  return (
    <div className="dc pz-w-mo">
      <div className="pz-w-mo-track" ref={track} onScroll={onScroll}>
        {slides.map((event) => (
          <MomentSlide key={event.id} event={event} useFile={useFile} t={t} />
        ))}
      </div>
      <div className="pz-w-mo-head">
        <DeskHead mark={mark} name={name} href="/plaza" light aside={counter} />
      </div>
      {slides.length > 1 ? (
        <>
          <span className="pz-w-mo-dots" aria-hidden="true">
            {slides.map((event, i) => (
              <span key={event.id} className="pz-w-mo-dot" data-on={i === current ? "" : undefined} />
            ))}
          </span>
          <button
            type="button"
            className="pz-w-mo-next"
            aria-label={t("Next moment")}
            onClick={(e) => {
              e.stopPropagation();
              next();
            }}
          >
            {NEXT}
          </button>
        </>
      ) : null}
    </div>
  );
}

export function PlazaCard({ size, mark, name, usePlaza, useNow, useFile, t }: Props): ReactNode {
  const events = usePlaza((plaza) => plaza.events);
  const config = usePlaza((plaza) => plaza.config);
  const coming = usePlaza((plaza) => plaza.coming);
  const loaded = usePlaza((plaza) => plaza.loaded !== false);
  const syncing = usePlaza((plaza) => plaza.syncing === true);
  const ready = loaded && !syncing;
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
        {loaded ? (
          <div className="pz-w-dusk-frame" aria-hidden="true">
            <CourtyardDuskArt />
          </div>
        ) : null}
        <DeskCardLead href="/plaza" title={ready ? t("No events showing") : undefined} />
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
      {!cover ? (
        <div className="pz-w-dusk-frame" aria-hidden="true">
          <CourtyardDuskArt />
        </div>
      ) : null}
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

function WindowTile({
  event,
  slot,
  useFile,
}: {
  readonly event: ShowcaseEvent | undefined;
  readonly slot: number;
  readonly useFile: UseFile;
}): ReactNode {
  const src = usePhotoSrc(event?.photos[0], useFile);
  if (!event) {
    return <span className="pz-w-win-tile pz-w-win-empty" data-slot={slot} aria-hidden="true" />;
  }
  return (
    <a className="pz-w-win-tile" href={event.href} data-slot={slot} title={event.title}>
      {src ? (
        <img src={src} alt="" loading="lazy" draggable={false} />
      ) : (
        <span className="pz-w-win-monogram">{(event.title.trim()[0] ?? "·").toUpperCase()}</span>
      )}
    </a>
  );
}

export function PlazaWindow({ mark, name, usePlaza, useNow, useFile, t }: Props): ReactNode {
  const events = usePlaza((plaza) => plaza.events);
  const config = usePlaza((plaza) => plaza.config);
  const loaded = usePlaza((plaza) => plaza.loaded !== false);
  const now = useNow((n) => n);
  const summary = useMemo(() => windowSummary(events, config, now), [events, config, now]);
  const slots = [0, 1, 2] as const;

  return (
    <div className="dc pz-w-win">
      <DeskHead mark={mark} name={name} href="/plaza" />
      <div className="pz-w-win-grid">
        {slots.map((slot) => (
          <WindowTile key={slot} slot={slot} event={summary.heroes[slot]} useFile={useFile} />
        ))}
      </div>
      <div className="pz-w-win-foot">
        <b className="pz-w-win-count">
          {summary.shownCount > 0
            ? t("{n, plural, one {# featured} other {# featured}}", { n: summary.shownCount })
            : loaded
              ? t("No featured events")
              : ""}
        </b>
        {summary.daysSince !== null ? (
          <span className="pz-w-win-age" data-stale={summary.stale ? "" : undefined}>
            {summary.daysSince === 0
              ? t("Updated today")
              : t("{n, plural, one {# day since last} other {# days since last}}", { n: summary.daysSince })}
          </span>
        ) : null}
      </div>
    </div>
  );
}
