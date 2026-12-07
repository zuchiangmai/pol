import type { EntryProps } from "@pol/ui";
import { type ReactNode, useMemo, useState } from "react";
import type { ShowcaseEvent, ShowcasePhoto } from "../model.ts";
import { rulesOf } from "../rules.ts";
import { splitShowcase, under, wall } from "../when.ts";
import { CourtyardDuskArt, cardItems, momentSlides, type PlazaCardFace, windowSummary } from "./card.tsx";
import { wallFmt, whenOf } from "./format.ts";
import { usePhotoSrc } from "./page.tsx";

type QuickProps = EntryProps<"desk.quick", PlazaCardFace, never, "plaza">;
type T = QuickProps["t"];
type UseFile = QuickProps["useFile"];

const two = (n: number): string => String(n).padStart(2, "0");

function ThumbImg({ photo, useFile }: { readonly photo: ShowcasePhoto | undefined; readonly useFile: UseFile }): ReactNode {
  const src = usePhotoSrc(photo, useFile);
  return src ? <img src={src} alt="" loading="lazy" draggable={false} /> : <CourtyardDuskArt className="pz-q-thumb-art" />;
}

function eventCounts(event: ShowcaseEvent, t: T): string {
  const photos = event.realPhotos;
  const recordings = event.recordings ?? 0;
  return [
    photos > 0 ? t("{n, plural, one {# photo} other {# photos}}", { n: photos }) : "",
    recordings > 0 ? t("{n, plural, one {# recording} other {# recordings}}", { n: recordings }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function PlazaMomentsQuick({ go, usePlaza, useNow, useFile, t }: QuickProps): ReactNode {
  const events = usePlaza((plaza) => plaza.events);
  const config = usePlaza((plaza) => plaza.config);
  const coming = usePlaza((plaza) => plaza.coming);
  const now = useNow((n) => n);
  const slides = useMemo(() => momentSlides(events, config, now), [events, config, now]);
  const fallback = useMemo(() => cardItems(events, config, coming, now), [events, config, coming, now]);
  const [slideIdx, setSlideIdx] = useState(0);
  const [photoIdx, setPhotoIdx] = useState(0);

  const cur = slides[Math.min(slideIdx, Math.max(0, slides.length - 1))];
  const singleEventPhotos = slides.length === 1 && cur ? cur.photos.slice(0, 6) : [];
  const activePhoto = singleEventPhotos.length > 1 ? singleEventPhotos[Math.min(photoIdx, singleEventPhotos.length - 1)] : cur?.photos[0];
  const heroSrc = usePhotoSrc(activePhoto, useFile);

  if (!cur) {
    return (
      <div className="pz-quick">
        <div className="pz-q-stage pz-q-stage-empty">
          <CourtyardDuskArt className="pz-q-art" />
          <div className="pz-q-scrim" />
          <div className="pz-q-overlay">
            <span className="pz-q-title">{t("No photos from events yet")}</span>
          </div>
        </div>
        {fallback.length > 0 ? (
          <div className="pz-q-list">
            {fallback.map(({ event }) => (
              <button key={event.id} type="button" className="pz-q-row" onClick={() => go(event.href)}>
                <span className="pz-q-row-main">
                  <b className="pz-q-row-title" dir="auto">
                    {event.title || t("Untitled event")}
                  </b>
                  <span className="pz-q-row-meta" dir="auto">
                    {[under(event, now) ? t("Happening now") : whenOf(event, now, t("Today"), t("Tomorrow")), event.place]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="pz-q-chip">{t("Open Event")}</span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="pz-q-actions">
          <button type="button" className="pz-q-btn" data-variant="primary" onClick={() => go("/plaza")}>
            {t("Open Plaza")}
          </button>
        </div>
      </div>
    );
  }

  const date = wallFmt(wall(cur.start, cur.tz), { year: "numeric", month: "short", day: "numeric", weekday: "short" });
  const counts = eventCounts(cur, t);
  const totalFrames = singleEventPhotos.length > 1 ? singleEventPhotos.length : slides.length;
  const activeFrame =
    singleEventPhotos.length > 1 ? Math.min(photoIdx, singleEventPhotos.length - 1) : Math.min(slideIdx, slides.length - 1);

  return (
    <div className="pz-quick">
      <div className="pz-q-stage">
        {heroSrc ? <img className="pz-q-hero" src={heroSrc} alt="" draggable={false} /> : <CourtyardDuskArt className="pz-q-art" />}
        <div className="pz-q-scrim" />
        <span className="pz-q-counter">{`${two(activeFrame + 1)} / ${two(totalFrames)}`}</span>
        <div className="pz-q-overlay">
          <span className="pz-q-date">{date}</span>
          <b className="pz-q-title" dir="auto">
            {cur.title || t("Untitled event")}
          </b>
        </div>
      </div>

      {singleEventPhotos.length > 1 ? (
        <div className="pz-q-strip">
          {singleEventPhotos.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className="pz-q-thumb"
              aria-label={t("Frame {n}", { n: i + 1 })}
              aria-pressed={i === activeFrame}
              onClick={() => setPhotoIdx(i)}
            >
              <ThumbImg photo={p} useFile={useFile} />
            </button>
          ))}
        </div>
      ) : slides.length > 1 ? (
        <div className="pz-q-strip">
          {slides.map((ev, i) => (
            <button
              key={ev.id}
              type="button"
              className="pz-q-thumb"
              aria-label={ev.title || t("Untitled event")}
              aria-pressed={i === activeFrame}
              onClick={() => {
                setSlideIdx(i);
                setPhotoIdx(0);
              }}
            >
              <ThumbImg photo={ev.photos[0]} useFile={useFile} />
            </button>
          ))}
        </div>
      ) : null}

      <div className="pz-q-meta">
        <div className="pz-q-meta-lines">
          <span className="pz-q-meta-venue" dir="auto">
            {[cur.place, cur.organizer].filter(Boolean).join(" · ") || date}
          </span>
          {counts ? <span className="pz-q-meta-counts">{counts}</span> : null}
        </div>
        <div className="pz-q-actions">
          <button type="button" className="pz-q-btn" data-variant="soft" onClick={() => go("/plaza")}>
            {t("Open Plaza")}
          </button>
          <button type="button" className="pz-q-btn" data-variant="primary" onClick={() => go(cur.href)}>
            {t("Open Event")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function PlazaWindowQuick({ go, usePlaza, useNow, useFile, t }: QuickProps): ReactNode {
  const events = usePlaza((plaza) => plaza.events);
  const config = usePlaza((plaza) => plaza.config);
  const mine = usePlaza((plaza) => plaza.mine);
  const now = useNow((n) => n);
  const summary = useMemo(() => windowSummary(events, config, now), [events, config, now]);
  const { scenes } = useMemo(() => splitShowcase(events, rulesOf(config), now), [events, config, now]);
  const listed = useMemo(() => [...summary.heroes, ...scenes].slice(0, 6), [summary.heroes, scenes]);

  return (
    <div className="pz-quick">
      <div className="pz-q-win-bar">
        <span className="pz-q-win-stat">
          {summary.shownCount > 0
            ? t("{n, plural, one {# featured} other {# featured}}", { n: summary.shownCount })
            : t("No featured events")}
        </span>
        {summary.daysSince !== null ? (
          <span className="pz-q-win-age" data-stale={summary.stale ? "" : undefined}>
            {summary.daysSince === 0
              ? t("Updated today")
              : t("{n, plural, one {# day since last} other {# days since last}}", { n: summary.daysSince })}
          </span>
        ) : null}
      </div>

      {listed.length > 0 ? (
        <div className="pz-q-list">
          {listed.map((ev) => {
            const counts = eventCounts(ev, t);
            const date = wallFmt(wall(ev.start, ev.tz), { month: "short", day: "numeric" });
            return (
              <button key={ev.id} type="button" className="pz-q-row" onClick={() => go(ev.href)}>
                <span className="pz-q-row-pic">
                  <ThumbImg photo={ev.photos[0]} useFile={useFile} />
                </span>
                <span className="pz-q-row-main">
                  <b className="pz-q-row-title" dir="auto">
                    {ev.title || t("Untitled event")}
                  </b>
                  <span className="pz-q-row-meta" dir="auto">
                    {[date, ev.place, counts].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {ev.pinned ? <span className="pz-q-chip pz-q-chip-clay">{t("Pinned")}</span> : null}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="pz-q-empty">{t("No events showing")}</p>
      )}

      <div className="pz-q-actions">
        {mine ? (
          <button type="button" className="pz-q-btn" data-variant="soft" onClick={() => go("/plaza/pick")}>
            {t("Curate")}
          </button>
        ) : null}
        <button type="button" className="pz-q-btn" data-variant="primary" onClick={() => go("/plaza")}>
          {t("Open Plaza")}
        </button>
      </div>
    </div>
  );
}
