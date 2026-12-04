import type { MainProps, Source } from "@pol/ui";
import { Avatar } from "@pol/ui-kit/avatar";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_RULES,
  type Plaza,
  type PlazaConfig,
  type PlazaModel,
  type PlazaRule,
  type ShowcaseEvent,
  type ShowcaseMaterial,
  type ShowcaseMaterialKind,
  type ShowcasePhoto,
  type ShowcaseResident,
} from "../model.ts";
import { CLOSE_ICON, NEXT_ICON, PREV_ICON } from "./icons.tsx";
import { Pick } from "./pick.tsx";
import "./plaza.css";
import { clientRuleRankOf, matchesClientRule, rulesOf } from "./rules.ts";
import type { PlazaStoreProps } from "./store.ts";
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

export type PlazaProps = MainProps<PlazaFace, "plaza"> & PlazaStoreProps;
type T = PlazaProps["t"];
type UseFile = PlazaProps["useFile"];

const FALLBACK_CONFIG: PlazaConfig = {
  mode: "smart",
  media: "photos",
  dedup: true,
  showResidents: true,
  showSoon: true,
  showStats: true,
  rules: DEFAULT_RULES,
};

const mdOf = (e: { readonly start: number; readonly tz: string }): string =>
  wallFmt(wall(e.start, e.tz), { month: "short", day: "numeric" });

const startedAt = (e: ShowcaseEvent, now: number): boolean =>
  e.pinned || e.explicit === "shown" || e.state === "live" || e.state === "ended" || e.start <= now;

const isStageReady = (e: ShowcaseEvent): boolean =>
  e.photos.length > 0 || (e.materials ?? []).some((m) => m.kind === "audio" || m.kind === "deck");

const SCENES_PAGE = 24;
const CHRONICLES_PAGE = 50;

/** Splits presented events into top Bento (up to 3), rule-sorted Events grid, and text-only chronicles. */
export function splitShowcase(
  events: readonly ShowcaseEvent[],
  rules: readonly PlazaRule[],
  now: number,
): {
  readonly heroes: readonly ShowcaseEvent[];
  readonly scenes: readonly ShowcaseEvent[];
  readonly chronicles: readonly ShowcaseEvent[];
  readonly shownCount: number;
} {
  const shown = events.filter((e) => e.shown && startedAt(e, now));
  const stagePool = shown.filter(isStageReady);
  const chronicles = shown.filter((e) => !isStageReady(e));
  const firstActiveRuleId = rules.find((r) => r.on)?.id ?? "";

  const rankedForHero = [...stagePool].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aOrder = a.pinOrder ?? 0;
    const bOrder = b.pinOrder ?? 0;
    if (a.pinned && aOrder !== bOrder) return aOrder - bOrder;

    const aLive = under(a, now) ? 1 : 0;
    const bLive = under(b, now) ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;

    const aRealCount = a.realPhotos ?? 0;
    const bRealCount = b.realPhotos ?? 0;
    const aMajor = a.count >= 12 || aRealCount >= 4 || (firstActiveRuleId !== "" && a.ruleId === firstActiveRuleId && a.count >= 3) ? 1 : 0;
    const bMajor = b.count >= 12 || bRealCount >= 4 || (firstActiveRuleId !== "" && b.ruleId === firstActiveRuleId && b.count >= 3) ? 1 : 0;
    if (aMajor !== bMajor) return bMajor - aMajor;
    if (aMajor === 1) {
      const aVisual = a.photos.length > 0 ? 1 : 0;
      const bVisual = b.photos.length > 0 ? 1 : 0;
      if (aVisual !== bVisual) return bVisual - aVisual;
      const aSceneGallery = aRealCount >= 4 ? 1 : 0;
      const bSceneGallery = bRealCount >= 4 ? 1 : 0;
      if (aSceneGallery !== bSceneGallery) return bSceneGallery - aSceneGallery;
    }

    const aDeep = a.count >= 6 ? 1 : 0;
    const bDeep = b.count >= 6 ? 1 : 0;
    if (aDeep !== bDeep) return bDeep - aDeep;

    const aReal = aRealCount > 0 ? 1 : 0;
    const bReal = bRealCount > 0 ? 1 : 0;
    if (aReal !== bReal) return bReal - aReal;

    const aRank = clientRuleRankOf(a, rules);
    const bRank = clientRuleRankOf(b, rules);
    if (aRank !== bRank) return aRank - bRank;

    if (a.count !== b.count) return b.count - a.count;
    return b.start - a.start || (a.id < b.id ? -1 : 1);
  });

  const heroes = rankedForHero.slice(0, 3);
  const heroIds = new Set(heroes.map((h) => h.id));
  const scenes = stagePool
    .filter((e) => !heroIds.has(e.id))
    .sort((a, b) => {
      const aRank = clientRuleRankOf(a, rules);
      const bRank = clientRuleRankOf(b, rules);
      if (aRank !== bRank) return aRank - bRank;
      return b.start - a.start || (a.id < b.id ? -1 : 1);
    });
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
  useStore,
  actions,
  renderFactorySlot,
  go,
  up,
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
  const plazaLoaded = usePlaza((p) => p.loaded !== false);
  const config = usePlaza((p) => p.config ?? FALLBACK_CONFIG);
  const coming = usePlaza((p) => p.coming);
  const events = usePlaza((p) => p.events);
  const residents = usePlaza((p) => p.residents);
  const closed = useCity((c) => c.closed !== undefined);
  const curator = usePlaza((p) => p.mine);
  const mine = curator && !closed;
  const now = useNow((n) => n);
  const ready = useCity((c) => c.loaded);
  const shellCityName = useCity((c) => c.name);
  const coordinator = useCity((c) => c.roles.includes("coordinator"));
  const loading = !city && !(ready && plazaLoaded);
  const title = useApps((apps) => apps.find((a) => a.name === "plaza")?.title ?? "plaza");

  const picking = mine && sub === "pick";
  const closePick = (): void => (up ? up("/plaza") : go("/plaza"));
  useEffect(() => {
    if (sub === "pick" && ready && plazaLoaded && !mine) go("/plaza", { replace: true });
  }, [sub, ready, plazaLoaded, mine, go]);

  const plain = (
    <PageBar
      title={picking ? t("Set Up Plaza") : title}
      picture={null}
      back={picking ? { label: t("Back"), go: closePick } : { label: t("Home"), go: () => go("/") }}
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(picking ? { subTitle: t("Set Up Plaza"), goBack: "/plaza" } : {}),
      picture: { app: { icon: "p-orchestra", color: "blue" } },
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});

  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [coverPickerId, setCoverPickerId] = useState<string | null>(null);
  const topicFilter = useStore((s) => s.topicFilter);
  const [scenesShown, setScenesShown] = useState({ for: "all", n: SCENES_PAGE });
  const [chroniclesShown, setChroniclesShown] = useState(CHRONICLES_PAGE);

  const rules = useMemo(() => rulesOf(config), [config]);
  const { heroes, scenes, chronicles, shownCount } = useMemo(() => splitShowcase(events, rules, now), [events, rules, now]);

  const activeTopicRules = useMemo(() => rules.filter((r) => r.on && scenes.some((e) => matchesClientRule(e, r))), [rules, scenes]);

  const visibleScenes = useMemo(() => {
    if (topicFilter === "all") return scenes;
    const rule = activeTopicRules.find((r) => r.id === topicFilter);
    return rule ? scenes.filter((e) => matchesClientRule(e, rule)) : scenes;
  }, [scenes, activeTopicRules, topicFilter]);
  const scenesLimit = scenesShown.for === topicFilter ? scenesShown.n : SCENES_PAGE;

  const soon = useMemo(() => {
    if (!config.showSoon) return [];
    const base = soonOf(coming, now, config.dedup);
    const hasTitledQtm = base.some((e) => e.organizer === "Questions That Matter" && !/^qtm event$/i.test(e.title.trim()));
    return hasTitledQtm ? base.filter((e) => !/^qtm event$/i.test(e.title.trim())) : base;
  }, [coming, now, config.showSoon, config.dedup]);

  const visibleResidents = config.showResidents ? residents : [];
  const hasContent = heroes.length > 0 || scenes.length > 0 || chronicles.length > 0 || visibleResidents.length > 0 || soon.length > 0;

  const viewedEvent = useMemo(
    () => (viewer ? events.find((e) => e.id === viewer.eventId && isStageReady(e)) : undefined),
    [events, viewer],
  );

  return (
    <div className="frame pz-frame">
      {bar}
      {line}
      <div className="pz">
        <div className="pz-shell">
          {city || (loading && shellCityName) ? (
            <header className="pz-masthead">
              <div className="pz-brand-wrap">
                <h2 className="pz-brand" dir="auto">
                  {city ? city.name : shellCityName}
                </h2>
              </div>
              <div className="pz-head-right">
                {config.showStats ? (
                  <dl className="pz-metrics">
                    <div className="pz-metric">
                      <dt>{t("Residents")}</dt>
                      <dd>{city ? city.count : "—"}</dd>
                    </div>
                    <div className="pz-metric">
                      <dt>{t("Public events")}</dt>
                      <dd>{city ? city.eventsTotal : "—"}</dd>
                    </div>
                    <div className="pz-metric">
                      <dt>{t("Public archive")}</dt>
                      <dd>{city ? city.worksTotal : "—"}</dd>
                    </div>
                  </dl>
                ) : null}
                {mine ? (
                  <div className="pz-curate">
                    <Button variant="secondary" onClick={() => go("/plaza/pick")}>
                      {t("Set Up Plaza")}
                    </Button>
                    <span className="pz-curate-count">
                      {t("{n, plural, one {# event showing} other {# events showing}}", { n: shownCount })}
                    </span>
                  </div>
                ) : null}
              </div>
            </header>
          ) : null}

          {heroes.length > 0 ? (
            <section className="pz-bento" data-count={heroes.length} aria-label={t("Events")}>
              {heroes.map((ev, idx) => (
                <HeroCard
                  key={ev.id}
                  ev={ev}
                  lead={idx === 0}
                  now={now}
                  mine={mine}
                  pickingCover={coverPickerId === ev.id}
                  useFile={useFile}
                  onOpen={() => setViewer({ eventId: ev.id, index: 0 })}
                  onToggleCover={() => setCoverPickerId((cur) => (cur === ev.id ? null : ev.id))}
                  onPickCover={(coverKey) => {
                    void setCover?.(ev.id, coverKey);
                    setCoverPickerId(null);
                  }}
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
                <div className="pz-sec-title-row">
                  <h2>{t("Events")}</h2>
                  {activeTopicRules.length > 0 ? (
                    <div className="pz-topic-pills">
                      <button
                        type="button"
                        className={topicFilter === "all" ? "pz-ftab on" : "pz-ftab"}
                        onClick={() => actions.setTopicFilter("all")}
                      >
                        {t("All")}
                      </button>
                      {activeTopicRules.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          className={topicFilter === r.id ? "pz-ftab on" : "pz-ftab"}
                          onClick={() => actions.setTopicFilter(r.id)}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                <a className="pz-sec-link" href="/events">
                  <span>{t("All events")}</span>
                  {NEXT_ICON}
                </a>
              </div>
              <div className="pz-scene-grid">
                {visibleScenes.slice(0, scenesLimit).map((ev) => (
                  <SceneCard
                    key={ev.id}
                    ev={ev}
                    now={now}
                    mine={mine}
                    pickingCover={coverPickerId === ev.id}
                    useFile={useFile}
                    onOpen={() => setViewer({ eventId: ev.id, index: 0 })}
                    onToggleCover={() => setCoverPickerId((cur) => (cur === ev.id ? null : ev.id))}
                    onPickCover={(coverKey) => {
                      void setCover?.(ev.id, coverKey);
                      setCoverPickerId(null);
                    }}
                    onPin={() => void pin(ev.id, !ev.pinned)}
                    onHide={() => void show(ev.id, false, true)}
                    t={t}
                  />
                ))}
              </div>
              {visibleScenes.length > scenesLimit ? (
                <div className="pz-shown">
                  <button
                    type="button"
                    className="pz-btn"
                    onClick={() => setScenesShown({ for: topicFilter, n: scenesLimit + SCENES_PAGE })}
                  >
                    {t("Show {n} More", { n: Math.min(SCENES_PAGE, visibleScenes.length - scenesLimit) })}
                  </button>
                </div>
              ) : null}
            </section>
          ) : null}

          {heroes.length === 0 && chronicles.length > 0 ? (
            <section className="pz-section">
              <div className="pz-sec-head">
                <h2>{t("Events")}</h2>
              </div>
              <div className="pz-chronicles">
                {chronicles.slice(0, chroniclesShown).map((ev) => {
                  const live = under(ev, now);
                  const meta = [mdOf(ev), ev.place, ev.count > 0 ? t("{n, plural, one {# item} other {# items}}", { n: ev.count }) : ""]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <a key={ev.id} className="pz-chronicle-row" href={ev.href}>
                      <div className="pz-chronicle-main">
                        <h3 dir="auto">
                          {ev.title || t("Untitled event")}
                          {live ? <span className="pz-chip">{t("Happening now")}</span> : null}
                        </h3>
                        {meta ? <p dir="auto">{meta}</p> : null}
                      </div>
                      <span className="pz-row-arrow">{NEXT_ICON}</span>
                    </a>
                  );
                })}
              </div>
              {chronicles.length > chroniclesShown ? (
                <div className="pz-shown">
                  <button type="button" className="pz-btn" onClick={() => setChroniclesShown(chroniclesShown + CHRONICLES_PAGE)}>
                    {t("Show {n} More", { n: Math.min(CHRONICLES_PAGE, chronicles.length - chroniclesShown) })}
                  </button>
                </div>
              ) : null}
            </section>
          ) : null}

          {visibleResidents.length > 0 ? (
            <section className="pz-section">
              <div className="pz-sec-head">
                <h2>{t("Resident Scholars and Creators")}</h2>
                <a className="pz-sec-link" href="/garden">
                  <span>{t("Personal gardens")}</span>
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
                <h2>{t("Up Next")}</h2>
                <a className="pz-sec-link" href="/events">
                  <span>{t("All events")}</span>
                  {NEXT_ICON}
                </a>
              </div>
              <div className="pz-soon-grid">
                {soon.slice(0, 8).map((s) => (
                  <a key={s.id} className="pz-soon-card" href={s.href}>
                    <time>
                      {whenOf(s, now, t("Today"), t("Tomorrow"))}
                      {under(s, now) ? <span className="pz-chip">{t("Happening now")}</span> : null}
                    </time>
                    <b dir="auto">{s.title || t("Untitled event")}</b>
                    {s.place ? <small dir="auto">{s.place}</small> : null}
                  </a>
                ))}
              </div>
            </section>
          ) : null}

          {loading ? (
            <SectionSkeleton variant="gallery" rows={3} label={title} />
          ) : (
            <>
              {!hasContent ? <p className="pz-empty">{city ? t("No events showing") : t("No cities yet")}</p> : null}

              <nav className="pz-also">
                <a className="pz-btn" href="/events">
                  <span>{t("All events")}</span>
                  {NEXT_ICON}
                </a>
                <a className="pz-btn" href="/archive">
                  <span>{t("Archive")}</span>
                  {NEXT_ICON}
                </a>
                {city && coordinator ? (
                  <a className="pz-btn" href="/embassy/people">
                    <span>{t("Residents")}</span>
                    {NEXT_ICON}
                  </a>
                ) : null}
              </nav>
            </>
          )}
        </div>
      </div>

      {viewedEvent && viewer ? (
        <Lightbox
          ev={viewedEvent}
          index={viewer.index}
          mine={mine}
          closed={curator && closed}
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
          coming={coming}
          config={config}
          now={now}
          show={show}
          pin={pin}
          movePin={movePin}
          setCover={setCover}
          configure={configure}
          close={closePick}
          onEscape={onEscape}
          useFile={useFile}
          useStore={useStore}
          actions={actions}
          t={t}
        />
      ) : null}
    </div>
  );
}

/** The address a showcase photo is drawn from: its file on this device, else its link; "" with neither yet. */
export function usePhotoSrc(photo: ShowcasePhoto | undefined, useFile: UseFile): string {
  const blobUrl = useFile(photo?.cid || "none", photo?.mime || "image/jpeg");
  if (!photo) return "";
  return photo.cid ? (blobUrl ?? "") : photo.url || "";
}

function PhotoImg({ photo, useFile }: { readonly photo: ShowcasePhoto; readonly useFile: UseFile }): ReactNode {
  const src = usePhotoSrc(photo, useFile);
  return src ? <img alt="" loading="lazy" draggable={false} src={src} /> : null;
}

function InlineCoverStrip({
  photos,
  activeKey,
  useFile,
  onPick,
  t,
}: {
  readonly photos: readonly ShowcasePhoto[];
  readonly activeKey: string;
  readonly useFile: UseFile;
  readonly onPick: (coverKey: string) => void;
  readonly t: T;
}): ReactNode {
  return (
    <div className="pz-cover-strip">
      {photos.slice(0, 10).map((p, i) => {
        const key = p.cid || p.url || p.id;
        const active = i === 0 || (activeKey !== "" && key === activeKey);
        return (
          <button
            key={p.id}
            type="button"
            className={active ? "pz-cover-opt on" : "pz-cover-opt"}
            onClick={() => onPick(key)}
            aria-label={`${t("Set as Cover")} ${i + 1}`}
          >
            <PhotoImg photo={p} useFile={useFile} />
          </button>
        );
      })}
    </div>
  );
}

function matKindLabel(kind: ShowcaseMaterialKind, t: T): string {
  if (kind === "audio") return t("Recording");
  if (kind === "deck") return t("Files");
  if (kind === "link") return t("Link");
  return t("Text");
}

function StageFallback({ mats, t }: { readonly mats: readonly ShowcaseMaterial[]; readonly t: T }): ReactNode {
  return (
    <span className="pz-stage-fallback" aria-hidden="true">
      {mats.slice(0, 3).map((m) => (
        <span key={m.id} className="pz-stage-item">
          <span className="pz-stage-kind">{matKindLabel(m.kind, t)}</span>
          <span className="pz-stage-name" dir="auto">
            {m.title}
          </span>
          {m.meta ? <span className="pz-stage-meta">{m.meta}</span> : null}
        </span>
      ))}
    </span>
  );
}

function HeroCard({
  ev,
  lead,
  now,
  mine,
  pickingCover,
  useFile,
  onOpen,
  onToggleCover,
  onPickCover,
  onPin,
  onHide,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly lead: boolean;
  readonly now: number;
  readonly mine: boolean;
  readonly pickingCover: boolean;
  readonly useFile: UseFile;
  readonly onOpen: () => void;
  readonly onToggleCover: () => void;
  readonly onPickCover: (coverKey: string) => void;
  readonly onPin: () => void;
  readonly onHide: () => void;
  readonly t: T;
}): ReactNode {
  const cover = ev.photos[0];
  const coverSrc = usePhotoSrc(cover, useFile);
  const mats = ev.materials ?? [];
  const live = under(ev, now);
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");
  const badgeCount = ev.photos.length > 1 ? ev.photos.length : ev.photos.length === 0 && mats.length > 0 ? mats.length : 0;
  return (
    <div className={lead ? "pz-hero-wrap pz-hero-lead" : "pz-hero-wrap"}>
      <button type="button" className="pz-hero-card" onClick={onOpen} aria-label={ev.title || t("Untitled event")}>
        {coverSrc ? (
          <img alt="" loading="lazy" draggable={false} src={coverSrc} />
        ) : mats.length > 0 ? (
          <StageFallback mats={mats} t={t} />
        ) : null}
        <span className="pz-hero-top">
          {live ? <span className="pz-live-pill">{t("Happening now")}</span> : <span />}
          {badgeCount > 0 ? <span className="pz-count-pill">{badgeCount}</span> : null}
        </span>
        <span className="pz-hero-scrim">
          <span className="pz-hero-title" dir="auto">
            {ev.title || t("Untitled event")}
          </span>
          {sub ? (
            <span className="pz-hero-sub" dir="auto">
              {sub}
            </span>
          ) : null}
        </span>
      </button>
      {mine ? (
        <div className={pickingCover ? "pz-card-ops open" : "pz-card-ops"}>
          {ev.photos.length > 1 ? (
            <button type="button" className={pickingCover ? "pz-op on" : "pz-op"} onClick={onToggleCover}>
              {t("Change Cover")}
            </button>
          ) : null}
          <button type="button" className={ev.pinned ? "pz-op on" : "pz-op"} onClick={onPin}>
            {ev.pinned ? t("Pinned") : t("Pin")}
          </button>
          <button type="button" className="pz-op" onClick={onHide}>
            {t("Hide")}
          </button>
        </div>
      ) : null}
      {mine && pickingCover && ev.photos.length > 1 ? (
        <InlineCoverStrip
          photos={ev.photos}
          activeKey={cover ? cover.cid || cover.url || cover.id : ""}
          useFile={useFile}
          onPick={onPickCover}
          t={t}
        />
      ) : null}
    </div>
  );
}

function SceneCard({
  ev,
  now,
  mine,
  pickingCover,
  useFile,
  onOpen,
  onToggleCover,
  onPickCover,
  onPin,
  onHide,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly now: number;
  readonly mine: boolean;
  readonly pickingCover: boolean;
  readonly useFile: UseFile;
  readonly onOpen: () => void;
  readonly onToggleCover: () => void;
  readonly onPickCover: (coverKey: string) => void;
  readonly onPin: () => void;
  readonly onHide: () => void;
  readonly t: T;
}): ReactNode {
  const cover = ev.photos[0];
  const coverSrc = usePhotoSrc(cover, useFile);
  const mats = ev.materials ?? [];
  const live = under(ev, now);
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");
  const badgeCount = ev.photos.length > 1 ? ev.photos.length : ev.photos.length === 0 && mats.length > 0 ? mats.length : 0;
  return (
    <article className="pz-scene-card">
      <div className="pz-scene-media">
        <button type="button" className="pz-scene-pic" onClick={onOpen} aria-label={ev.title || t("Untitled event")}>
          {coverSrc ? (
            <img alt="" loading="lazy" draggable={false} src={coverSrc} />
          ) : mats.length > 0 ? (
            <StageFallback mats={mats} t={t} />
          ) : null}
          {live ? <span className="pz-scene-badge">{t("Happening now")}</span> : null}
          {badgeCount > 0 ? <span className="pz-scene-count">{badgeCount}</span> : null}
        </button>
        {mine ? (
          <div className={pickingCover ? "pz-card-ops open" : "pz-card-ops"}>
            {ev.photos.length > 1 ? (
              <button type="button" className={pickingCover ? "pz-op on" : "pz-op"} onClick={onToggleCover}>
                {t("Change Cover")}
              </button>
            ) : null}
            <button type="button" className={ev.pinned ? "pz-op on" : "pz-op"} onClick={onPin}>
              {ev.pinned ? t("Pinned") : t("Pin")}
            </button>
            <button type="button" className="pz-op" onClick={onHide}>
              {t("Hide")}
            </button>
          </div>
        ) : null}
        {mine && pickingCover && ev.photos.length > 1 ? (
          <InlineCoverStrip
            photos={ev.photos}
            activeKey={cover ? cover.cid || cover.url || cover.id : ""}
            useFile={useFile}
            onPick={onPickCover}
            t={t}
          />
        ) : null}
      </div>
      <a className="pz-scene-caption" href={ev.href}>
        <h3 dir="auto">{ev.title || t("Untitled event")}</h3>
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
  closed,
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
  readonly closed: boolean;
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
  const safeIdx = total > 0 ? ((index % total) + total) % total : 0;
  const current = total > 0 ? ev.photos[safeIdx] : undefined;
  const mats = ev.materials ?? [];
  const sub = [mdOf(ev), ev.place].filter(Boolean).join(" · ");

  return (
    <div className="pz-lightbox" role="dialog" aria-modal="true" aria-label={ev.title || t("Untitled event")}>
      <header className="pz-lb-top">
        <span className="pz-lb-idx">{total > 0 ? `${safeIdx + 1} / ${total}` : t("Linked items")}</span>
        <button type="button" className="pz-lb-close" onClick={onClose} aria-label={t("Close")}>
          {CLOSE_ICON}
        </button>
      </header>
      <div className="pz-lb-stage">
        {total > 1 ? (
          <button type="button" className="pz-lb-nav" onClick={() => onStep((safeIdx - 1 + total) % total)} aria-label={t("Previous")}>
            {PREV_ICON}
          </button>
        ) : null}
        <div className="pz-lb-frame">
          {current ? <PhotoImg photo={current} useFile={useFile} /> : mats.length > 0 ? <StageFallback mats={mats} t={t} /> : null}
        </div>
        {total > 1 ? (
          <button type="button" className="pz-lb-nav" onClick={() => onStep((safeIdx + 1) % total)} aria-label={t("Next")}>
            {NEXT_ICON}
          </button>
        ) : null}
      </div>
      <footer className="pz-lb-foot-wrap">
        <div className="pz-lb-foot">
          <div className="pz-lb-meta">
            <b dir="auto">{ev.title || t("Untitled event")}</b>
            {sub ? <span dir="auto">{sub}</span> : null}
          </div>
          <div className="pz-lb-acts">
            {mine && total > 1 && current ? (
              safeIdx === 0 ? (
                <span className="pz-lb-cover on">{t("Current cover")}</span>
              ) : (
                <button
                  type="button"
                  className="pz-lb-cover"
                  onClick={() => {
                    void setCover?.(ev.id, current.cid || current.url || current.id);
                    onStep(0);
                  }}
                >
                  {t("Set as Cover")}
                </button>
              )
            ) : closed && total > 1 && current ? (
              <span className="pz-lb-say">{t("This city has closed. You can no longer change the cover.")}</span>
            ) : null}
            <a className="pz-lb-link" href={ev.href}>
              <span>{t("Open Event")}</span>
              {NEXT_ICON}
            </a>
          </div>
        </div>
        {mats.length > 0 ? (
          <div className="pz-lb-mats">
            {mats.slice(0, 6).map((m) => (
              <a key={m.id} className="pz-lb-mat" href={m.href}>
                <span className="pz-lb-mat-kind">{matKindLabel(m.kind, t)}</span>
                <span className="pz-lb-mat-title" dir="auto">
                  {m.title}
                </span>
                {m.meta ? <span className="pz-lb-mat-meta">{m.meta}</span> : null}
              </a>
            ))}
          </div>
        ) : null}
      </footer>
    </div>
  );
}
