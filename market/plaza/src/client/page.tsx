// 广场's page: the city's configurable live showcase (实景门面).
//
// - Visitors & officials see an uncluttered institutional showcase: canonical
//   city brand (`ZuChiangMai`), optional credibility metrics, adaptive 3-frame
//   Hero Bento, 4-column Live Scenes, Resident Scholars & Creators, and
//   deduplicated Upcoming sessions.
// - Coordinators & curators (`mine === true`) get direct hover quick-controls
//   on every visual card (`主推` / `撤下`) plus the `/plaza/pick` studio drawer
//   to configure smart vs manual mode, photo vs cover filtering, Hero Bento
//   ordering, section visibility, and instant search across 500+ events.

import type { MainProps, Source } from "@pol/ui";
import { Avatar } from "@pol/ui-kit/avatar";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Plaza, PlazaConfig, PlazaModel, ShowcaseEvent, ShowcasePhoto, ShowcaseResident } from "../model.ts";
import "./plaza.css";
import { soonOf, under, wall, wallFmt, whenOf } from "./when.ts";

export interface PlazaFace {
  readonly hooks: { readonly plaza: Source<Plaza>; readonly now: Source<number> };
  readonly show: PlazaModel["show"];
  readonly pin: PlazaModel["pin"];
  readonly movePin: PlazaModel["movePin"];
  readonly setCover?: PlazaModel["setCover"];
  readonly configure: PlazaModel["configure"];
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

const UP_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m18 15-6-6-6 6" />
  </svg>
);

const DOWN_ICON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m6 9 6 6 6-6" />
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

const FALLBACK_CONFIG: PlazaConfig = {
  mode: "smart",
  media: "photos",
  dedup: true,
  showResidents: true,
  showSoon: true,
  showStats: true,
};

const mdOf = (e: { readonly start: number; readonly tz: string }): string =>
  wallFmt(wall(e.start, e.tz), { month: "short", day: "numeric" });

const startedAt = (e: ShowcaseEvent, now: number): boolean =>
  e.pinned || e.explicit === "shown" || e.state === "live" || e.state === "ended" || e.start <= now;

/** Splits presented events into Hero Bento (up to 3), Live Scenes grid, and text-only chronicles. */
function splitShowcase(
  events: readonly ShowcaseEvent[],
  now: number,
): {
  readonly heroes: readonly ShowcaseEvent[];
  readonly scenes: readonly ShowcaseEvent[];
  readonly chronicles: readonly ShowcaseEvent[];
  readonly shownCount: number;
} {
  const shown = events.filter((e) => e.shown && startedAt(e, now));
  const visual = shown.filter((e) => e.photos.length > 0);
  const chronicles = shown.filter((e) => e.photos.length === 0);

  const rankedForHero = [...visual].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aOrder = a.pinOrder ?? 0;
    const bOrder = b.pinOrder ?? 0;
    if (a.pinned && aOrder !== bOrder) return aOrder - bOrder;
    const aRealCount = a.realPhotos ?? 0;
    const bRealCount = b.realPhotos ?? 0;
    const aReal = aRealCount > 0 ? 1 : 0;
    const bReal = bRealCount > 0 ? 1 : 0;
    if (aReal !== bReal) return bReal - aReal;
    const aLive = under(a, now) ? 1 : 0;
    const bLive = under(b, now) ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;
    const aGallery = aRealCount >= 3 ? 1 : 0;
    const bGallery = bRealCount >= 3 ? 1 : 0;
    if (aGallery !== bGallery) return bGallery - aGallery;
    const aDeep = a.count >= 6 ? 1 : 0;
    const bDeep = b.count >= 6 ? 1 : 0;
    if (aDeep !== bDeep) return bDeep - aDeep;
    if (aRealCount !== bRealCount) return bRealCount - aRealCount;
    if (a.count !== b.count) return b.count - a.count;
    return b.start - a.start || (a.id < b.id ? -1 : 1);
  });

  const heroes = rankedForHero.slice(0, 3);
  const heroIds = new Set(heroes.map((h) => h.id));
  const scenes = visual.filter((e) => !heroIds.has(e.id)).sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1));
  return { heroes, scenes, chronicles, shownCount: shown.length };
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
  movePin,
  setCover,
  configure,
  onEscape,
  t,
}: PlazaProps): ReactNode {
  const city = usePlaza((p) => p.city);
  const config = usePlaza((p) => p.config ?? FALLBACK_CONFIG);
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

  const { heroes, scenes, chronicles, shownCount } = useMemo(() => splitShowcase(events, now), [events, now]);
  const soon = useMemo(() => (config.showSoon ? soonOf(coming, now, config.dedup) : []), [coming, now, config.showSoon, config.dedup]);
  const visibleResidents = config.showResidents ? residents : [];
  const hasContent = heroes.length > 0 || scenes.length > 0 || chronicles.length > 0 || visibleResidents.length > 0 || soon.length > 0;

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
                {config.showStats ? (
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
                ) : null}
                {mine ? (
                  <div className="pz-curate">
                    <Button variant="secondary" onClick={() => go("/plaza/pick")}>
                      {t("配置广场")}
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
                  mine={mine}
                  useFile={useFile}
                  onOpen={() => setViewer({ eventId: ev.id, index: 0 })}
                  onPin={() => void pin(ev.id, !ev.pinned)}
                  onHide={() => void show(ev.id, false, true)}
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
                  <SceneCard
                    key={ev.id}
                    ev={ev}
                    now={now}
                    mine={mine}
                    useFile={useFile}
                    onOpen={() => setViewer({ eventId: ev.id, index: 0 })}
                    onPin={() => void pin(ev.id, !ev.pinned)}
                    onHide={() => void show(ev.id, false, true)}
                    t={t}
                  />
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

          {visibleResidents.length > 0 ? (
            <section className="pz-section">
              <div className="pz-sec-head">
                <h2>{t("驻地学者与创作者")}</h2>
                <a className="pz-sec-link" href="/garden">
                  <span>{t("个人花园")}</span>
                  {NEXT_ICON}
                </a>
              </div>
              <div className="pz-talent-grid">
                {visibleResidents.map((r) => (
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
          mine={mine}
          setCover={setCover}
          onStep={(nextIdx) => setViewer({ eventId: viewedEvent.id, index: nextIdx })}
          onClose={() => setViewer(null)}
          onEscape={onEscape}
          useFile={useFile}
          t={t}
        />
      ) : null}

      {picking ? (
        <Pick
          events={events}
          config={config}
          now={now}
          show={show}
          pin={pin}
          movePin={movePin}
          configure={configure}
          close={() => go("/plaza")}
          onEscape={onEscape}
          useFile={useFile}
          t={t}
        />
      ) : null}
    </div>
  );
}

function PhotoImg({ photo, useFile }: { readonly photo: ShowcasePhoto; readonly useFile: UseFile }): ReactNode {
  const blobUrl = useFile(photo.cid || "none", photo.mime || "image/jpeg");
  const src = photo.cid ? blobUrl : photo.url || undefined;
  return src ? <img alt="" loading="lazy" draggable={false} src={src} /> : null;
}

function HeroCard({
  ev,
  lead,
  now,
  mine,
  useFile,
  onOpen,
  onPin,
  onHide,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly lead: boolean;
  readonly now: number;
  readonly mine: boolean;
  readonly useFile: UseFile;
  readonly onOpen: () => void;
  readonly onPin: () => void;
  readonly onHide: () => void;
  readonly t: T;
}): ReactNode {
  const cover = ev.photos[0];
  const live = under(ev, now);
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");
  return (
    <div className={lead ? "pz-hero-wrap pz-hero-lead" : "pz-hero-wrap"}>
      <button type="button" className="pz-hero-card" onClick={onOpen} aria-label={ev.title || t("未命名活动")}>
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
      {mine ? (
        <div className="pz-card-ops">
          <button type="button" className={ev.pinned ? "pz-op on" : "pz-op"} onClick={onPin}>
            {ev.pinned ? t("已精选") : t("精选")}
          </button>
          <button type="button" className="pz-op" onClick={onHide}>
            {t("撤下")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SceneCard({
  ev,
  now,
  mine,
  useFile,
  onOpen,
  onPin,
  onHide,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly now: number;
  readonly mine: boolean;
  readonly useFile: UseFile;
  readonly onOpen: () => void;
  readonly onPin: () => void;
  readonly onHide: () => void;
  readonly t: T;
}): ReactNode {
  const cover = ev.photos[0];
  const live = under(ev, now);
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");
  return (
    <article className="pz-scene-card">
      <div className="pz-scene-media">
        <button type="button" className="pz-scene-pic" onClick={onOpen} aria-label={ev.title || t("未命名活动")}>
          {cover ? <PhotoImg photo={cover} useFile={useFile} /> : null}
          {live ? <span className="pz-scene-badge">{t("进行中")}</span> : null}
          {ev.photos.length > 1 ? <span className="pz-scene-count">{ev.photos.length}</span> : null}
        </button>
        {mine ? (
          <div className="pz-card-ops">
            <button type="button" className={ev.pinned ? "pz-op on" : "pz-op"} onClick={onPin}>
              {ev.pinned ? t("已精选") : t("精选")}
            </button>
            <button type="button" className="pz-op" onClick={onHide}>
              {t("撤下")}
            </button>
          </div>
        ) : null}
      </div>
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
  mine,
  setCover,
  onStep,
  onClose,
  onEscape,
  useFile,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly index: number;
  readonly mine: boolean;
  readonly setCover?: PlazaFace["setCover"];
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
        <div className="pz-lb-acts">
          {mine && total > 1 && current ? (
            safeIdx === 0 ? (
              <span className="pz-lb-cover on">{t("当前封面")}</span>
            ) : (
              <button
                type="button"
                className="pz-lb-cover"
                onClick={() => {
                  void setCover?.(ev.id, current.cid || current.url || current.id);
                  onStep(0);
                }}
              >
                {t("设为封面")}
              </button>
            )
          ) : null}
          <a className="pz-lb-link" href={ev.href}>
            <span>{t("打开活动")}</span>
            {NEXT_ICON}
          </a>
        </div>
      </footer>
    </div>
  );
}

type CandFilter = "all" | "real" | "shown" | "hidden";

function Pick({
  events,
  config,
  now,
  show,
  pin,
  movePin,
  configure,
  close,
  onEscape,
  useFile,
  t,
}: {
  readonly events: readonly ShowcaseEvent[];
  readonly config: PlazaConfig;
  readonly now: number;
  readonly show: PlazaFace["show"];
  readonly pin: PlazaFace["pin"];
  readonly movePin: PlazaFace["movePin"];
  readonly configure: PlazaFace["configure"];
  readonly close: () => void;
  readonly onEscape: PlazaFace["onEscape"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<CandFilter>("all");

  const shut = useRef(close);
  shut.current = close;
  const leave = useCallback(() => shut.current(), []);
  useEffect(() => onEscape(leave), [onEscape, leave]);

  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const pinnedList = useMemo(
    () =>
      events.filter((e) => e.pinned).sort((a, b) => (a.pinOrder ?? 0) - (b.pinOrder ?? 0) || b.start - a.start || (a.id < b.id ? -1 : 1)),
    [events],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((e) => {
      if (tab === "real" && (e.realPhotos ?? 0) === 0) return false;
      if (tab === "shown" && !(e.shown && startedAt(e, now))) return false;
      if (tab === "hidden" && e.explicit !== "hidden" && e.explicit !== "series-hidden") return false;
      if (q && !e.title.toLowerCase().includes(q) && !e.place.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [events, query, tab, now]);

  return (
    <aside className="pz-pick" aria-label={t("配置广场")}>
      <header className="pz-pick-head">
        <h2>{t("配置广场")}</h2>
        <button type="button" className="pz-x" onClick={close} aria-label={t("关闭")}>
          {CLOSE_ICON}
        </button>
      </header>

      <div className="pz-pick-scroll">
        {/* 1. Automation & Section Rules */}
        <section className="pz-cfg-box">
          <div className="pz-cfg-row">
            <span className="pz-cfg-label">{t("呈现方式")}</span>
            <div className="pz-seg">
              <button
                type="button"
                className={config.mode === "smart" ? "on" : ""}
                disabled={busy}
                onClick={() => void run(() => configure({ mode: "smart" }))}
              >
                {t("智能自动")}
              </button>
              <button
                type="button"
                className={config.mode === "manual" ? "on" : ""}
                disabled={busy}
                onClick={() => void run(() => configure({ mode: "manual" }))}
              >
                {t("纯手动")}
              </button>
            </div>
          </div>

          {config.mode === "smart" ? (
            <div className="pz-cfg-row">
              <span className="pz-cfg-label">{t("自动收录")}</span>
              <div className="pz-seg">
                <button
                  type="button"
                  className={config.media === "photos" ? "on" : ""}
                  disabled={busy}
                  onClick={() => void run(() => configure({ media: "photos" }))}
                >
                  {t("仅现场实拍")}
                </button>
                <button
                  type="button"
                  className={config.media === "covers" ? "on" : ""}
                  disabled={busy}
                  onClick={() => void run(() => configure({ media: "covers" }))}
                >
                  {t("含活动封面")}
                </button>
              </div>
            </div>
          ) : null}

          <div className="pz-cfg-toggles">
            <button
              type="button"
              className={config.dedup ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.dedup}
              disabled={busy}
              onClick={() => void run(() => configure({ dedup: !config.dedup }))}
            >
              {config.dedup ? CHECK_ICON : null}
              <span>{t("折叠重复例会")}</span>
            </button>
            <button
              type="button"
              className={config.showStats ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.showStats}
              disabled={busy}
              onClick={() => void run(() => configure({ showStats: !config.showStats }))}
            >
              {config.showStats ? CHECK_ICON : null}
              <span>{t("规模数字")}</span>
            </button>
            <button
              type="button"
              className={config.showResidents ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.showResidents}
              disabled={busy}
              onClick={() => void run(() => configure({ showResidents: !config.showResidents }))}
            >
              {config.showResidents ? CHECK_ICON : null}
              <span>{t("驻地学者")}</span>
            </button>
            <button
              type="button"
              className={config.showSoon ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.showSoon}
              disabled={busy}
              onClick={() => void run(() => configure({ showSoon: !config.showSoon }))}
            >
              {config.showSoon ? CHECK_ICON : null}
              <span>{t("近期日程")}</span>
            </button>
          </div>
        </section>

        {/* 2. Pinned Hero Bento Order */}
        {pinnedList.length > 0 ? (
          <section className="pz-pins-box">
            <h3>{t("首屏精选顺位")}</h3>
            <ul className="pz-pins-list">
              {pinnedList.map((e, i) => (
                <li key={e.id}>
                  <span className="pz-pin-rank">{i + 1}</span>
                  <span className="pz-pin-name" dir="auto">
                    {e.title || t("未命名活动")}
                  </span>
                  <span className="pz-pin-acts">
                    <button
                      type="button"
                      className="pz-icon-btn"
                      disabled={busy || i === 0}
                      onClick={() => void run(() => movePin(e.id, -1))}
                      aria-label={t("上移")}
                    >
                      {UP_ICON}
                    </button>
                    <button
                      type="button"
                      className="pz-icon-btn"
                      disabled={busy || i === pinnedList.length - 1}
                      onClick={() => void run(() => movePin(e.id, 1))}
                      aria-label={t("下移")}
                    >
                      {DOWN_ICON}
                    </button>
                    <button type="button" className="pz-mini-btn" disabled={busy} onClick={() => void run(() => pin(e.id, false))}>
                      {t("移出")}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* 3. Searchable Event Library */}
        <section className="pz-lib-box">
          <div className="pz-lib-controls">
            <input
              type="search"
              className="pz-search"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
              placeholder={t("搜索活动…")}
              aria-label={t("搜索活动")}
            />
            <div className="pz-filter-row">
              {(
                [
                  ["all", t("全部")],
                  ["real", t("有实拍")],
                  ["shown", t("已呈现")],
                  ["hidden", t("已隐藏")],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" className={tab === id ? "pz-ftab on" : "pz-ftab"} onClick={() => setTab(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filtered.length > 0 ? (
            <ul className="pz-cands">
              {filtered.map((e) => {
                const cover = e.photos[0];
                const isShown = e.shown && startedAt(e, now);
                const metaParts = [
                  mdOf(e),
                  (e.realPhotos ?? 0) > 0 ? t("{n} 张实拍", { n: e.realPhotos ?? 0 }) : t("{n} 件素材", { n: e.count || e.photos.length }),
                ];
                return (
                  <li key={e.id}>
                    <span className="pz-th">{cover ? <PhotoImg photo={cover} useFile={useFile} /> : null}</span>
                    <span className="pz-ct">
                      <b dir="auto">{e.title || t("未命名活动")}</b>
                      <small>{metaParts.join(" · ")}</small>
                    </span>
                    <span className="pz-cand-acts">
                      {e.photos.length > 0 ? (
                        <Button
                          variant={e.pinned ? "primary" : "secondary"}
                          aria-pressed={e.pinned}
                          disabled={busy}
                          onClick={() => void run(() => pin(e.id, !e.pinned))}
                        >
                          <span>{e.pinned ? t("已精选") : t("精选")}</span>
                        </Button>
                      ) : null}
                      <Button
                        variant={isShown ? "primary" : "secondary"}
                        aria-pressed={isShown}
                        disabled={busy}
                        onClick={() => void run(() => show(e.id, !isShown, isShown))}
                      >
                        {isShown ? CHECK_ICON : null}
                        <span>{isShown ? t("已呈现") : t("呈现")}</span>
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="pz-empty">{events.length > 0 ? t("没有匹配的活动") : t("本城的活动暂无素材")}</p>
          )}
        </section>
      </div>
    </aside>
  );
}
