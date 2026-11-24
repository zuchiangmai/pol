// 广场's page: the city's live showcase (实景门面).
//
// Designed for instant institutional & visitor clarity:
// 1. Minimalist masthead: canonical city name (e.g. ZuChiangMai) + 3 live
//    credibility numbers (residents, public events, public archive works).
// 2. Adaptive Hero Bento (1 dominant + 2 side visual frames) featuring pinned
//    or flagship visual events, opening a full-bleed gallery viewer in place.
// 3. Clean 4-column Live Scenes grid (`活动现场`) — pure photography and event
//    titles, never raw filenames or broken link-scrape screenshots.
// 4. Resident Scholars & Creators (`驻地学者与创作者`) from signed cards.
// 5. Automatic Upcoming / Live schedule (`接下来`) updated every minute.
//
// Pure props components only; zero direct DOM queries or store subscriptions.

import type { MainProps, Source } from "@pol/ui";
import { Avatar } from "@pol/ui-kit/avatar";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Plaza, PlazaModel, ShowcaseEvent, ShowcasePhoto, ShowcaseResident } from "../model.ts";
import "./plaza.css";
import { soonOf, under, wall, wallFmt, whenOf } from "./when.ts";

export interface PlazaFace {
  readonly hooks: { readonly plaza: Source<Plaza>; readonly now: Source<number> };
  readonly show: PlazaModel["show"];
  readonly pin: PlazaModel["pin"];
  readonly onEscape: (fn: () => void) => () => void;
}

export type PlazaProps = MainProps<PlazaFace, "plaza">;
type T = PlazaProps["t"];
type UseFile = PlazaProps["useFile"];

const NEXT_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
);

const PREV_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m15 6-6 6 6 6" />
  </svg>
);

const CHECK_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);

const CLOSE_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

const mdOf = (e: { readonly start: number; readonly tz: string }): string =>
  wallFmt(wall(e.start, e.tz), { month: "short", day: "numeric" });

/** Ranks visual events so pinned flagships, live events, and multi-photo gatherings lead the Hero Bento. */
function splitShowcase(
  events: readonly ShowcaseEvent[],
  now: number,
): {
  readonly heroes: readonly ShowcaseEvent[];
  readonly scenes: readonly ShowcaseEvent[];
  readonly chronicles: readonly ShowcaseEvent[];
} {
  const shown = events.filter((e) => e.shown);
  const visual = shown.filter((e) => e.photos.length > 0);
  const chronicles = shown.filter((e) => e.photos.length === 0);

  const rankedForHero = [...visual].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aLive = under(a, now) ? 1 : 0;
    const bLive = under(b, now) ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;
    const aRich = a.photos.length >= 3 ? 1 : 0;
    const bRich = b.photos.length >= 3 ? 1 : 0;
    if (aRich !== bRich) return bRich - aRich;
    return b.start - a.start || (a.id < b.id ? -1 : 1);
  });

  const heroes = rankedForHero.slice(0, 3);
  const heroIds = new Set(heroes.map((h) => h.id));
  const scenes = visual.filter((e) => !heroIds.has(e.id)).sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1));
  return { heroes, scenes, chronicles };
}

interface ViewerState {
  readonly eventId: string;
  readonly index: number;
}

export function PlazaPage({
  usePlaza,
  useNow,
  useCity,
  useApps,
  useFile,
  renderFactorySlot,
  go,
  sub,
  show,
  pin,
  onEscape,
  t,
}: PlazaProps): ReactNode {
  const city = usePlaza((p) => p.city);
  const coming = usePlaza((p) => p.coming);
  const events = usePlaza((p) => p.events);
  const residents = usePlaza((p) => p.residents);
  const mine = usePlaza((p) => p.mine);
  const now = useNow((n) => n);
  const ready = useCity((c) => c.loaded);
  const coordinator = useCity((c) => c.roles.includes("coordinator"));
  const title = useApps((apps) => apps.find((a) => a.name === "plaza")?.title ?? "plaza");

  const plain = <PageBar title={title} picture={null} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-orchestra", color: "blue" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});

  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const picking = mine && sub === "pick";

  const { heroes, scenes, chronicles } = useMemo(() => splitShowcase(events, now), [events, now]);
  const soon = useMemo(() => soonOf(coming, now), [coming, now]);
  const shownCount = useMemo(() => events.filter((e) => e.shown).length, [events]);
  const hasContent = heroes.length > 0 || scenes.length > 0 || chronicles.length > 0 || residents.length > 0 || soon.length > 0;

  const viewedEvent = useMemo(
    () => (viewer ? events.find((e) => e.id === viewer.eventId && e.photos.length > 0) : undefined),
    [events, viewer],
  );

  return (
    <div className="frame pz-frame">
      {bar}
      {line}
      <div className="pz">
        <div className="pz-shell">
          {city ? (
            <header className="pz-masthead">
              <div className="pz-brand-wrap">
                <h2 className="pz-brand" dir="auto">
                  {city.name}
                </h2>
              </div>
              <div className="pz-head-right">
                <dl className="pz-metrics">
                  <div className="pz-metric">
                    <dt>{t("居民")}</dt>
                    <dd>{city.count}</dd>
                  </div>
                  <div className="pz-metric">
                    <dt>{t("公开活动")}</dt>
                    <dd>{city.eventsTotal}</dd>
                  </div>
                  <div className="pz-metric">
                    <dt>{t("公共档案")}</dt>
                    <dd>{city.worksTotal}</dd>
                  </div>
                </dl>
                {mine ? (
                  <div className="pz-curate">
                    <Button variant="secondary" onClick={() => go("/plaza/pick")}>
                      {t("选择活动")}
                    </Button>
                    <span className="pz-curate-count">{t("已呈现 {n} 场", { n: shownCount })}</span>
                  </div>
                ) : null}
              </div>
            </header>
          ) : null}

          {heroes.length > 0 ? (
            <section className="pz-bento" data-count={heroes.length} aria-label={t("活动现场")}>
              {heroes.map((ev, idx) => (
                <HeroCard
                  key={ev.id}
                  ev={ev}
                  lead={idx === 0}
                  now={now}
                  useFile={useFile}
                  onOpen={() => setViewer({ eventId: ev.id, index: 0 })}
                  t={t}
                />
              ))}
            </section>
          ) : null}

          {scenes.length > 0 ? (
            <section className="pz-section">
              <div className="pz-sec-head">
                <h2>{t("活动现场")}</h2>
              </div>
              <div className="pz-scene-grid">
                {scenes.map((ev) => (
                  <SceneCard key={ev.id} ev={ev} now={now} useFile={useFile} onOpen={() => setViewer({ eventId: ev.id, index: 0 })} t={t} />
                ))}
              </div>
            </section>
          ) : null}

          {heroes.length === 0 && chronicles.length > 0 ? (
            <section className="pz-section">
              <div className="pz-sec-head">
                <h2>{t("活动现场")}</h2>
              </div>
              <div className="pz-chronicles">
                {chronicles.map((ev) => {
                  const live = under(ev, now);
                  const meta = [mdOf(ev), ev.place, ev.count > 0 ? t("{n} 件素材", { n: ev.count }) : ""].filter(Boolean).join(" · ");
                  return (
                    <a key={ev.id} className="pz-chronicle-row" href={ev.href}>
                      <div className="pz-chronicle-main">
                        <h3 dir="auto">
                          {ev.title || t("未命名活动")}
                          {live ? <span className="pz-chip">{t("进行中")}</span> : null}
                        </h3>
                        {meta ? <p dir="auto">{meta}</p> : null}
                      </div>
                      <span className="pz-row-arrow">{NEXT_ICON}</span>
                    </a>
                  );
                })}
              </div>
            </section>
          ) : null}

          {residents.length > 0 ? (
            <section className="pz-section">
              <div className="pz-sec-head">
                <h2>{t("驻地学者与创作者")}</h2>
                {city && coordinator ? (
                  <a className="pz-sec-link" href={`/embassy/${city.id}/people`}>
                    <span>{t("居民")}</span>
                    {NEXT_ICON}
                  </a>
                ) : null}
              </div>
              <div className="pz-talent-grid">
                {residents.map((r) => (
                  <ResidentCard key={r.did} r={r} useFile={useFile} />
                ))}
              </div>
            </section>
          ) : null}

          {soon.length > 0 ? (
            <section className="pz-section pz-soon">
              <div className="pz-sec-head">
                <h2>{t("接下来")}</h2>
                <a className="pz-sec-link" href="/events">
                  <span>{t("全部活动")}</span>
                  {NEXT_ICON}
                </a>
              </div>
              <div className="pz-soon-grid">
                {soon.slice(0, 4).map((s) => (
                  <a key={s.id} className="pz-soon-card" href={s.href}>
                    <time>
                      {whenOf(s, now, t("今天"), t("明天"))}
                      {under(s, now) ? <span className="pz-chip">{t("进行中")}</span> : null}
                    </time>
                    <b dir="auto">{s.title || t("未命名活动")}</b>
                    {s.place ? <small dir="auto">{s.place}</small> : null}
                  </a>
                ))}
              </div>
            </section>
          ) : null}

          {!hasContent ? <p className="pz-empty">{city ? t("暂无呈现的活动") : ready ? t("暂无所在的城") : ""}</p> : null}

          <nav className="pz-also">
            <a className="pz-btn" href="/events">
              <span>{t("全部活动")}</span>
              {NEXT_ICON}
            </a>
            <a className="pz-btn" href="/archive">
              <span>{t("档案馆")}</span>
              {NEXT_ICON}
            </a>
            {city && coordinator ? (
              <a className="pz-btn" href={`/embassy/${city.id}/people`}>
                <span>{t("居民")}</span>
                {NEXT_ICON}
              </a>
            ) : null}
          </nav>
        </div>
      </div>

      {viewedEvent && viewer ? (
        <Lightbox
          ev={viewedEvent}
          index={viewer.index}
          onStep={(nextIdx) => setViewer({ eventId: viewedEvent.id, index: nextIdx })}
          onClose={() => setViewer(null)}
          onEscape={onEscape}
          useFile={useFile}
          t={t}
        />
      ) : null}

      {picking ? (
        <Pick events={events} show={show} pin={pin} close={() => go("/plaza")} onEscape={onEscape} useFile={useFile} t={t} />
      ) : null}
    </div>
  );
}

/** Resolves either a city blob (`cid`) via `useFile` or a verified external https cover (`url`). */
function PhotoImg({ photo, useFile }: { readonly photo: ShowcasePhoto; readonly useFile: UseFile }): ReactNode {
  const blobUrl = useFile(photo.cid || "none", photo.mime || "image/jpeg");
  const src = photo.cid ? blobUrl : photo.url || undefined;
  return src ? <img alt="" loading="lazy" draggable={false} src={src} /> : null;
}

function HeroCard({
  ev,
  lead,
  now,
  useFile,
  onOpen,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly lead: boolean;
  readonly now: number;
  readonly useFile: UseFile;
  readonly onOpen: () => void;
  readonly t: T;
}): ReactNode {
  const cover = ev.photos[0];
  const live = under(ev, now);
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      className={lead ? "pz-hero-card pz-hero-lead" : "pz-hero-card"}
      onClick={onOpen}
      aria-label={ev.title || t("未命名活动")}
    >
      {cover ? <PhotoImg photo={cover} useFile={useFile} /> : null}
      <span className="pz-hero-top">
        {live ? <span className="pz-live-pill">{t("进行中")}</span> : <span />}
        {ev.photos.length > 1 ? <span className="pz-count-pill">{ev.photos.length}</span> : null}
      </span>
      <span className="pz-hero-scrim">
        <span className="pz-hero-title" dir="auto">
          {ev.title || t("未命名活动")}
        </span>
        {sub ? (
          <span className="pz-hero-sub" dir="auto">
            {sub}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function SceneCard({
  ev,
  now,
  useFile,
  onOpen,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly now: number;
  readonly useFile: UseFile;
  readonly onOpen: () => void;
  readonly t: T;
}): ReactNode {
  const cover = ev.photos[0];
  const live = under(ev, now);
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");
  return (
    <article className="pz-scene-card">
      <button type="button" className="pz-scene-pic" onClick={onOpen} aria-label={ev.title || t("未命名活动")}>
        {cover ? <PhotoImg photo={cover} useFile={useFile} /> : null}
        {live ? <span className="pz-scene-badge">{t("进行中")}</span> : null}
        {ev.photos.length > 1 ? <span className="pz-scene-count">{ev.photos.length}</span> : null}
      </button>
      <a className="pz-scene-caption" href={ev.href}>
        <h3 dir="auto">{ev.title || t("未命名活动")}</h3>
        {sub ? <p dir="auto">{sub}</p> : null}
      </a>
    </article>
  );
}

function ResidentAvatarImg({ r, useFile }: { readonly r: ShowcaseResident; readonly useFile: UseFile }): ReactNode {
  const fileCid = r.avatar?.kind === "file" ? r.avatar.cid : "none";
  const fileMime = r.avatar?.kind === "file" ? r.avatar.mime : "image/jpeg";
  const blobUrl = useFile(fileCid, fileMime);
  if (r.avatar?.kind === "file") {
    return blobUrl ? (
      <img className="ui-avatar pz-talent-av" src={blobUrl} alt="" width={44} height={44} />
    ) : (
      <span className="pz-talent-av" />
    );
  }
  const choice = r.avatar?.kind === "art" ? { style: r.avatar.style, seed: r.avatar.seed } : undefined;
  return <Avatar avatar={choice} owner={r.did} fileUrl={() => ""} size={44} className="pz-talent-av" />;
}

function ResidentCard({ r, useFile }: { readonly r: ShowcaseResident; readonly useFile: UseFile }): ReactNode {
  const inner = (
    <>
      <ResidentAvatarImg r={r} useFile={useFile} />
      <span className="pz-talent-text">
        <b dir="auto">{r.name}</b>
        {r.role ? <small dir="auto">{r.role}</small> : null}
      </span>
    </>
  );
  return r.href ? (
    <a className="pz-talent-card" href={r.href}>
      {inner}
    </a>
  ) : (
    <div className="pz-talent-card">{inner}</div>
  );
}

function Lightbox({
  ev,
  index,
  onStep,
  onClose,
  onEscape,
  useFile,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly index: number;
  readonly onStep: (next: number) => void;
  readonly onClose: () => void;
  readonly onEscape: PlazaFace["onEscape"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const shut = useRef(onClose);
  shut.current = onClose;
  const leave = useCallback(() => shut.current(), []);
  useEffect(() => onEscape(leave), [onEscape, leave]);

  const total = ev.photos.length;
  const safeIdx = ((index % total) + total) % total;
  const current = ev.photos[safeIdx];
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");

  return (
    <div className="pz-lightbox" role="dialog" aria-modal="true" aria-label={ev.title || t("未命名活动")}>
      <header className="pz-lb-top">
        <span className="pz-lb-idx">{`${safeIdx + 1} / ${total}`}</span>
        <button type="button" className="pz-lb-close" onClick={onClose} aria-label={t("关闭")}>
          {CLOSE_ICON}
        </button>
      </header>
      <div className="pz-lb-stage">
        {total > 1 ? (
          <button type="button" className="pz-lb-nav" onClick={() => onStep((safeIdx - 1 + total) % total)} aria-label={t("上一张")}>
            {PREV_ICON}
          </button>
        ) : null}
        <div className="pz-lb-frame">{current ? <PhotoImg photo={current} useFile={useFile} /> : null}</div>
        {total > 1 ? (
          <button type="button" className="pz-lb-nav" onClick={() => onStep((safeIdx + 1) % total)} aria-label={t("下一张")}>
            {NEXT_ICON}
          </button>
        ) : null}
      </div>
      <footer className="pz-lb-foot">
        <div className="pz-lb-meta">
          <b dir="auto">{ev.title || t("未命名活动")}</b>
          {sub ? <span dir="auto">{sub}</span> : null}
        </div>
        <a className="pz-lb-link" href={ev.href}>
          <span>{t("打开活动")}</span>
          {NEXT_ICON}
        </a>
      </footer>
    </div>
  );
}

function Pick({
  events,
  show,
  pin,
  close,
  onEscape,
  useFile,
  t,
}: {
  readonly events: readonly ShowcaseEvent[];
  readonly show: PlazaFace["show"];
  readonly pin: PlazaFace["pin"];
  readonly close: () => void;
  readonly onEscape: PlazaFace["onEscape"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState("");
  const shut = useRef(close);
  shut.current = close;
  const leave = useCallback(() => shut.current(), []);
  useEffect(() => onEscape(leave), [onEscape, leave]);

  const toggleShow = async (e: ShowcaseEvent): Promise<void> => {
    setBusy(`s:${e.id}`);
    try {
      await show(e.id, !e.shown);
    } finally {
      setBusy("");
    }
  };

  const togglePin = async (e: ShowcaseEvent): Promise<void> => {
    setBusy(`p:${e.id}`);
    try {
      await pin(e.id, !e.pinned);
    } finally {
      setBusy("");
    }
  };

  return (
    <aside className="pz-pick" aria-label={t("选择呈现的活动")}>
      <header>
        <h2>{t("选择呈现的活动")}</h2>
        <button type="button" className="pz-x" onClick={close} aria-label={t("关闭")}>
          {CLOSE_ICON}
        </button>
      </header>
      {events.length > 0 ? (
        <ul className="pz-cands">
          {events.map((e) => {
            const cover = e.photos[0];
            return (
              <li key={e.id}>
                <span className="pz-th">{cover ? <PhotoImg photo={cover} useFile={useFile} /> : null}</span>
                <span className="pz-ct">
                  <b dir="auto">{e.title || t("未命名活动")}</b>
                  <small>{`${mdOf(e)} · ${t("{n} 件素材", { n: e.count || e.photos.length })}`}</small>
                </span>
                <span className="pz-cand-acts">
                  {e.photos.length > 0 ? (
                    <Button
                      variant={e.pinned ? "primary" : "secondary"}
                      aria-pressed={e.pinned}
                      disabled={busy !== ""}
                      onClick={() => togglePin(e)}
                    >
                      <span>{e.pinned ? t("已精选") : t("精选")}</span>
                    </Button>
                  ) : null}
                  <Button
                    variant={e.shown ? "primary" : "secondary"}
                    aria-pressed={e.shown}
                    disabled={busy !== ""}
                    onClick={() => toggleShow(e)}
                  >
                    {e.shown ? CHECK_ICON : null}
                    <span>{e.shown ? t("已呈现") : t("呈现")}</span>
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="pz-empty">{t("本城的活动暂无素材")}</p>
      )}
    </aside>
  );
}
