import { type Creator, recordCodeMap, recordSlug, resolveCityDid, resolveRecordSlug } from "@pol/app-kit";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { ArrowRight, BookOpen, Play, Star } from "lucide-react";
import { Fragment, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PlazaArticlePreview, PlazaEdition, PlazaWork, ShowcaseEvent } from "../model.ts";
import { prefix, recommend, recommendAlbums } from "../recommend.ts";
import { editionOf, filterWorks } from "../works.ts";
import { Albums } from "./albums.tsx";
import { EventScope, PlazaControls, type WorkFilter } from "./controls.tsx";
import { arrange, geometry, nearby } from "./grid.ts";
import type { PlazaProps } from "./page.tsx";
import { WorkReader } from "./reader.tsx";
import { initialFilter, type WallPosition } from "./store.ts";
import "./wall.css";

const EMPTY: readonly PlazaWork[] = [];
const NO_EVENTS: readonly ShowcaseEvent[] = [];
const MAX_EAGER_WORKS = 2_000;
const SCROLL_SETTLE_MS = 100;
const MAX_SEEN_COVERS = 256;
const MAX_VIDEO_FALLBACKS = 64;
const MAX_ARTICLE_PREVIEWS = 128;
const MAX_VIDEO_COVER_PROBE_BYTES = 2 * 1024 * 1024;
const POSTER_MAX_SIDE = 640;

const articlePreviews = new Map<string, PlazaArticlePreview>();

function rememberArticlePreview(cid: string, preview: PlazaArticlePreview): void {
  articlePreviews.delete(cid);
  articlePreviews.set(cid, preview);
  while (articlePreviews.size > MAX_ARTICLE_PREVIEWS) {
    const oldest = articlePreviews.keys().next().value;
    if (oldest === undefined) break;
    articlePreviews.delete(oldest);
  }
}

function uniqueCreators(list: readonly Creator[] | undefined, seatDids?: Readonly<Record<string, string>>): readonly Creator[] {
  if (!list?.length) return [];
  const bindings = seatDids ? { seatDids } : undefined;
  const seen = new Set<string>();
  const out: Creator[] = [];
  for (const person of list) {
    if (!person.did) {
      out.push(person);
      continue;
    }
    const did = resolveCityDid(bindings, person.did);
    if (seen.has(did)) continue;
    seen.add(did);
    out.push(did === person.did ? person : { ...person, did });
  }
  return out;
}
function runtime(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

interface VideoFallback {
  readonly poster?: string;
  readonly durationMs?: number;
}

const videoFallbacks = new Map<string, VideoFallback>();

function rememberVideoFallback(cid: string, patch: VideoFallback): VideoFallback {
  const prev = videoFallbacks.get(cid);
  const next: VideoFallback = {
    ...(prev?.poster !== undefined ? { poster: prev.poster } : {}),
    ...(prev?.durationMs !== undefined ? { durationMs: prev.durationMs } : {}),
    ...(patch.poster !== undefined ? { poster: patch.poster } : {}),
    ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
  };
  videoFallbacks.delete(cid);
  videoFallbacks.set(cid, next);
  while (videoFallbacks.size > MAX_VIDEO_FALLBACKS) {
    const oldest = videoFallbacks.keys().next().value;
    if (oldest === undefined) break;
    videoFallbacks.delete(oldest);
  }
  return next;
}

const idOf = (work: PlazaWork) => work.id;

function Cover({ cover, useFile }: { cover: NonNullable<PlazaWork["cover"]>; useFile: PlazaProps["useFile"] }): ReactNode {
  const src = useFile(cover.cid, cover.mime);
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return <img src={src} alt="" draggable={false} decoding="async" onError={() => setFailed(true)} />;
}

function captureVideoPoster(el: HTMLVideoElement): string | undefined {
  const vw = el.videoWidth;
  const vh = el.videoHeight;
  if (!vw || !vh || typeof document === "undefined") return undefined;
  const scale = Math.min(1, POSTER_MAX_SIDE / Math.max(vw, vh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(vw * scale));
  canvas.height = Math.max(1, Math.round(vh * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  try {
    ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
    return dataUrl.startsWith("data:image/") && dataUrl.length > 32 ? dataUrl : undefined;
  } catch {
    return undefined;
  }
}

function VideoCover({
  video,
  useFile,
  onDuration,
}: {
  video: NonNullable<PlazaWork["video"]>;
  useFile: PlazaProps["useFile"];
  onDuration: (cid: string, ms: number) => void;
}): ReactNode {
  const [poster, setPoster] = useState<string | undefined>(() => videoFallbacks.get(video.cid)?.poster);
  const [failed, setFailed] = useState(false);
  const src = useFile(poster ? "" : video.cid, video.mime);

  if (poster) {
    return <img src={poster} alt="" draggable={false} decoding="async" />;
  }
  if (!src || failed) return null;

  const tryCapture = (el: HTMLVideoElement) => {
    if (el.seeking) return;
    const captured = captureVideoPoster(el);
    if (!captured) return;
    rememberVideoFallback(video.cid, { poster: captured });
    setPoster(captured);
  };

  return (
    <video
      src={src}
      muted
      playsInline
      preload="auto"
      tabIndex={-1}
      aria-hidden="true"
      onLoadedMetadata={(e) => {
        const el = e.currentTarget;
        const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        if (dur > 0) {
          const ms = Math.round(dur * 1000);
          rememberVideoFallback(video.cid, { durationMs: ms });
          onDuration(video.cid, ms);
        }
        if (el.currentTime === 0 && dur > 0.2) {
          try {
            el.currentTime = Math.min(0.15, dur / 3);
          } catch {}
        }
      }}
      onLoadedData={(e) => tryCapture(e.currentTarget)}
      onSeeked={(e) => tryCapture(e.currentTarget)}
      onError={() => setFailed(true)}
    />
  );
}

interface Scroll {
  read?: () => void;
  hold?: () => void;
}
function useViewport(scroll: Scroll, frame: RefObject<HTMLDivElement | null>, wall: RefObject<HTMLDivElement | null>) {
  const [view, setView] = useState({ width: 0, top: 0, height: 0, moving: false });
  useLayoutEffect(() => {
    const grid = wall.current;
    const root = frame.current ?? grid?.closest<HTMLDivElement>(".pz-works");
    if (!root || !grid) return;
    let raf = 0;
    let lastTop = 0;
    let lastHeight = 0;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      raf = 0;
      const width = grid.clientWidth || root.clientWidth;
      const top = root.getBoundingClientRect().top - grid.getBoundingClientRect().top;
      const height = root.clientHeight || window.innerHeight;
      const fast = lastHeight > 0 && Math.abs(top - lastTop) > Math.max(180, height * 0.35);
      lastTop = top;
      lastHeight = height;
      if (fast) {
        if (settleTimer !== undefined) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          settleTimer = undefined;
          setView((prev) => (prev.moving ? { ...prev, moving: false } : prev));
        }, SCROLL_SETTLE_MS);
      }
      const moving = settleTimer !== undefined;
      setView((prev) =>
        prev.width === width && prev.height === height && prev.top === top && prev.moving === moving
          ? prev
          : { width, top, height, moving },
      );
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(read);
    };
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(read);
    resize?.observe(root);
    resize?.observe(grid);
    scroll.read = onScroll;
    read();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (settleTimer !== undefined) clearTimeout(settleTimer);
      delete scroll.read;
      resize?.disconnect();
    };
  }, [frame, wall, scroll]);
  return view;
}

function CreatorName({ person, useName }: { readonly person: Creator; readonly useName: PlazaProps["useName"] }): ReactNode {
  const name = useName(person.did ?? "");
  return person.name || name || person.did || "";
}

function Preview({
  work,
  edition,
  page,
  active,
  height,
  onTitle,
}: {
  work: PlazaWork;
  edition: PlazaEdition | undefined;
  page: PlazaProps;
  active: boolean;
  height: number;
  onTitle?: () => void;
}) {
  const seatDids = page.usePlaza((p) => p.seatDids);
  const kindLabel = work.kind === "recap" ? page.t("Recap") : page.t("Article");
  const title = edition?.title || work.title || kindLabel;
  const rawCreators = (edition ?? work).creator;
  const creators = useMemo(() => uniqueCreators(rawCreators, seatDids), [rawCreators, seatDids]);
  const cid = edition?.cid;
  const readPreview = page.readArticlePreview;
  const direct = Boolean(cid && readPreview);
  const [loadedPreview, setLoadedPreview] = useState<{ readonly cid: string; readonly preview: PlazaArticlePreview } | undefined>(() => {
    const cached = cid ? articlePreviews.get(cid) : undefined;
    return cid && cached ? { cid, preview: cached } : undefined;
  });

  useEffect(() => {
    if (!active || !cid || !readPreview || edition?.about) return;
    const cached = articlePreviews.get(cid);
    if (cached) {
      setLoadedPreview((prev) => (prev?.cid === cid ? prev : { cid, preview: cached }));
      return;
    }
    let closed = false;
    void readPreview(cid).then((got) => {
      if (closed || !got) return;
      rememberArticlePreview(cid, got);
      setLoadedPreview({ cid, preview: got });
      if (got.title) onTitle?.();
    });
    return () => {
      closed = true;
    };
  }, [active, cid, readPreview, onTitle, edition?.about]);

  const preview = cid && loadedPreview?.cid === cid ? loadedPreview.preview : cid ? articlePreviews.get(cid) : undefined;
  const excerpt = preview?.excerpt || edition?.about;
  const stats = preview
    ? [preview.sections > 1 ? page.t("{n} sections", { n: preview.sections }) : "", page.t("{n} min read", { n: preview.minutes })]
        .filter(Boolean)
        .join(" · ")
    : "";

  const fallback = (
    <>
      <strong dir="auto" lang={edition?.lang || undefined} className="pz-edition-title">
        {preview?.title || title}
      </strong>
      {excerpt ? (
        <span dir="auto" lang={edition?.lang || undefined} className="pz-edition-excerpt">
          {excerpt}
        </span>
      ) : null}
      {creators.length || stats ? (
        <span className="pz-edition-meta" dir="auto">
          {creators.map((person, i) => (
            <Fragment key={JSON.stringify(person)}>
              {i ? ", " : null}
              <CreatorName person={person} useName={page.useName} />
            </Fragment>
          ))}
          {creators.length && stats ? ` · ${stats}` : stats}
        </span>
      ) : null}
    </>
  );
  return (
    <span className="pz-preview" style={{ height }}>
      <span className="pz-reading-label">
        <BookOpen size={16} aria-hidden="true" />
        {kindLabel}
      </span>
      {edition && active && !direct
        ? (page.renderSlot(
            "plaza.article",
            { blockId: work.blockId, language: edition.key, lang: edition.lang, heading: title, preview: true },
            { entryKey: "archive", fallback },
          ) ?? fallback)
        : fallback}
      <ArrowRight className="pz-read-arrow" size={16} aria-hidden="true" />
    </span>
  );
}

function WorkStar({
  work,
  page,
  x,
  y,
  freeze,
  editable,
}: {
  work: PlazaWork;
  page: PlazaProps;
  x: number;
  y: number;
  freeze: () => void;
  editable: boolean;
}) {
  const { star, t, toast } = page;
  const [busy, setBusy] = useState(false);
  const on = !!work.starred;
  const icon = <Star size={18} aria-hidden="true" fill={on ? "currentColor" : "none"} />;
  const style = { top: y, left: x - 44 };
  if (!editable || !star) {
    return on ? (
      <span className="pz-star" role="img" aria-label={t("Coordinator Pick")} title={t("Coordinator Pick")} style={style}>
        {icon}
      </span>
    ) : null;
  }
  const label = on ? t("Remove Boost") : t("Boost Work");
  const toggle = async () => {
    if (busy) return;
    freeze();
    setBusy(true);
    try {
      const result = await star(work.id, !on);
      if (!result.ok) toast(t("Not saved. Please try again."), true);
    } catch {
      toast(t("Not saved. Please try again."), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      className="pz-star"
      type="button"
      style={style}
      title={label}
      aria-label={label}
      aria-pressed={on}
      aria-disabled={busy}
      onClick={toggle}
    >
      {icon}
    </button>
  );
}

interface GalleryProps {
  freeze: () => void;
  scroll: Scroll;
  page: PlazaProps;
  frame: RefObject<HTMLDivElement | null>;
  works: readonly PlazaWork[];
  ranking: ReturnType<typeof prefix> | null;
  codes: ReadonlyMap<string, string>;
  position: WallPosition | null;
  save: (place: Omit<WallPosition, "newest">) => void;
}

function Gallery({ scroll, page, frame, works, ranking, codes, position, save, freeze }: GalleryProps) {
  const editable = page.useCity((c) => c.loaded && c.closed === undefined && c.roles.includes("coordinator"));
  const { t, useFile } = page;
  const wall = useRef<HTMLDivElement>(null);
  const view = useViewport(scroll, frame, wall);
  const width = view.width || 390;
  const { size, batch } = geometry(width);
  const [shown, setShown] = useState(position?.limit ?? 0);
  const eager = Math.min(works.length, MAX_EAGER_WORKS);
  const limit = Math.max(batch, eager, shown);
  const items = useMemo(() => (ranking ? ranking(limit) : works.slice(0, limit)), [works, ranking, limit]);
  const [focused, focus] = useState("");
  const [probedDurations, setProbedDurations] = useState<ReadonlyMap<string, number>>(() => new Map());
  const noteDuration = useCallback(
    (cid: string, ms: number) => setProbedDurations((prev) => (prev.get(cid) === ms ? prev : new Map(prev).set(cid, ms))),
    [],
  );
  const initial = useRef(position);
  const seenCovers = useRef(new Set<string>());
  const grid = useMemo(() => arrange(items, width, limit), [items, width, limit]);
  const { top, height } = view;
  const more = works.length > limit;
  const load = useCallback(() => setShown(limit + batch), [limit, batch]);

  useLayoutEffect(() => {
    const root = frame.current ?? wall.current?.closest<HTMLDivElement>(".pz-works");
    const saved = initial.current;
    if (!root || !saved || !view.width || !wall.current) return;
    const tile = grid.tiles.find((p) => p.work.id === saved.id);
    if (!tile) return;
    initial.current = null;
    root.scrollTop += wall.current.getBoundingClientRect().top + tile.top - root.getBoundingClientRect().top - saved.offset;
    focus(saved.id);
    const target = wall.current;
    const raf = requestAnimationFrame(() =>
      target.querySelector<HTMLAnchorElement>('[data-restore="true"]')?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(raf);
  }, [grid, frame, view.width]);

  useEffect(() => {
    if (view.width && height > 0 && more && grid.shortest < top + 2 * height) load();
  }, [view.width, top, height, grid.shortest, more, load]);

  const [, setPreviewTick] = useState(0);
  const bumpPreviewTitle = useCallback(() => setPreviewTick((n) => n + 1), []);
  const tiles = useMemo(() => nearby(grid, top, height || 844, focused), [grid, top, height, focused]);

  useEffect(() => {
    if (view.moving) return;
    const seen = seenCovers.current;
    for (const { work, top: y, bottom } of tiles) {
      const near = height ? y < top + height * 1.25 && bottom > top - height * 0.2 : y === 0;
      const cid = work.cover?.cid ?? (work.kind === "video" ? work.video?.cid : undefined);
      if (!near || !cid) continue;
      if (seen.has(cid)) seen.delete(cid);
      seen.add(cid);
      while (seen.size > MAX_SEEN_COVERS) {
        const oldest = seen.values().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
    }
  }, [view.moving, tiles, top, height]);

  return (
    <>
      <div className="pz-grid" ref={wall} style={{ height: grid.height }}>
        {tiles.map(({ work, top: y, bottom, left, media }) => {
          const near = height ? y < top + height * 1.25 && bottom > top - height * 0.2 : y === 0;
          const isReading = work.kind === "recap" || work.kind === "article";
          const kind =
            work.kind === "recap" ? t("Recap") : work.kind === "article" ? t("Article") : work.kind === "photo" ? t("Photo") : t("Video");
          const chosenEdition = editionOf(work);
          const cachedPreview = chosenEdition?.cid ? articlePreviews.get(chosenEdition.cid) : undefined;
          const label = cachedPreview?.title || chosenEdition?.title || work.title;
          const articlePrimaryHref = work.kind === "article" && work.primaryPath ? work.primaryPath : undefined;
          const href = articlePrimaryHref ?? `/plaza/work/${recordSlug(work.id, label, codes)}`;
          const remember = (element: HTMLElement) => {
            const offset = element.getBoundingClientRect().top - (frame.current?.getBoundingClientRect().top ?? 0);
            save({ id: work.id, offset, limit });
          };
          return (
            <Fragment key={work.id}>
              <a
                data-restore={focused === work.id || undefined}
                className={`pz-work pz-${work.kind}`}
                href={href}
                style={{ top: y, left, width: size }}
                aria-label={label ? `${label} · ${kind}` : kind}
                onFocus={() => focus(work.id)}
                onBlur={() => focus("")}
                onPointerUp={(e) => {
                  if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) remember(e.currentTarget);
                }}
                onClick={(e) => {
                  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  remember(e.currentTarget);
                  if (articlePrimaryHref) {
                    e.preventDefault();
                    page.go(articlePrimaryHref);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") remember(e.currentTarget);
                }}
              >
                {isReading && (
                  <Preview
                    work={work}
                    edition={chosenEdition}
                    page={page}
                    active={near}
                    height={bottom - y - media}
                    onTitle={bumpPreviewTitle}
                  />
                )}
                {media > 0 && (
                  <span className="pz-media" style={{ height: media }}>
                    {work.cover && near && (!view.moving || seenCovers.current.has(work.cover.cid)) && (
                      <Cover key={work.cover.cid} cover={work.cover} useFile={useFile} />
                    )}
                    {!work.cover &&
                      work.kind === "video" &&
                      work.video &&
                      near &&
                      ((work.video.size ?? 0) <= MAX_VIDEO_COVER_PROBE_BYTES || videoFallbacks.has(work.video.cid)) &&
                      (!view.moving || seenCovers.current.has(work.video.cid) || videoFallbacks.has(work.video.cid)) && (
                        <VideoCover key={work.video.cid} video={work.video} useFile={useFile} onDuration={noteDuration} />
                      )}
                    {work.kind === "video" && (
                      <span className="pz-play">
                        <Play aria-hidden="true" size={16} fill="currentColor" />
                        {(() => {
                          const durationMs = work.video
                            ? work.video.durationMs > 0
                              ? work.video.durationMs
                              : (probedDurations.get(work.video.cid) ?? videoFallbacks.get(work.video.cid)?.durationMs ?? 0)
                            : 0;
                          return durationMs > 0 ? runtime(durationMs) : null;
                        })()}
                      </span>
                    )}
                  </span>
                )}
                {!isReading && label && (
                  <span className="pz-hover" dir="auto">
                    {label}
                  </span>
                )}
              </a>
              {(editable || work.starred) && <WorkStar work={work} page={page} editable={editable} x={left + size} y={y} freeze={freeze} />}
            </Fragment>
          );
        })}
      </div>
      {more && (
        <button type="button" className="pz-btn pz-more" onClick={load}>
          {t("Show More")}
        </button>
      )}
    </>
  );
}

function Directory({
  scroll,
  page,
  frame,
  works,
  events,
  codes,
  pending,
}: {
  pending: boolean;
  scroll: Scroll;
  page: PlazaProps;
  frame: RefObject<HTMLDivElement | null>;
  works: readonly PlazaWork[];
  events: readonly ShowcaseEvent[];
  codes: ReadonlyMap<string, string>;
}) {
  const { actions, useStore, t } = page;
  const { filter, position } = useStore((s) => s.browse);
  const { query, kind, sort, event } = filter;
  const oldest = sort === "oldest";
  const all = useMemo(
    () => filterWorks(works, events, { q: query, kind: kind === "all" ? undefined : kind, oldest }),
    [works, events, kind, query, oldest],
  );
  const counts = useMemo(() => {
    const next = new Map<string, number>();
    for (const work of all) if (work.eventId) next.set(work.eventId, (next.get(work.eventId) ?? 0) + 1);
    return next;
  }, [all]);
  const hits = useMemo(() => (event ? all.filter((w) => w.eventId === event) : all), [all, event]);
  const newest = hits[0]?.at ?? 0;
  const [cutoff, hold] = useState<number | null>(position?.newest ?? null);
  const fresh = useMemo(() => {
    if (oldest || cutoff === null) return 0;
    const index = hits.findIndex((w) => w.at <= cutoff);
    return index < 0 ? hits.length : index;
  }, [hits, oldest, cutoff]);
  const items = useMemo(() => (fresh ? hits.slice(fresh) : hits), [fresh, hits]);
  const [heldStars, holdStars] = useState<ReadonlySet<string>>();
  const ranking = useMemo(
    () => (sort === "recommended" && !event ? prefix(recommend(items, events, heldStars)) : null),
    [items, sort, event, events, heldStars],
  );
  const albums = useMemo(
    () => (!oldest && !event && !query && kind === "all" ? recommendAlbums(items, events, ranking ? ranking(12) : items.slice(0, 12)) : []),
    [items, events, ranking, oldest, event, query, kind],
  );
  useEffect(() => {
    const root = frame.current;
    if (!root) return;
    scroll.hold = () => hold(root.scrollTop > 48 && newest > 0 ? (cutoff ?? newest) : null);
    return () => {
      delete scroll.hold;
    };
  }, [frame, cutoff, newest, scroll]);
  const change = (next: WorkFilter) => {
    if (frame.current) frame.current.scrollTop = 0;
    hold(null);
    holdStars(undefined);
    actions.browse({ filter: next, position: null });
  };
  const save = (place: Omit<WallPosition, "newest">) => {
    actions.browse({ filter, position: { ...place, newest: cutoff ?? newest } });
  };
  const waiting = pending && !items.length;
  return (
    <div className="pz-directory" aria-busy={waiting || undefined}>
      {albums.length > 0 && (
        <Albums albums={albums} page={page} choose={(id) => change({ ...filter, event: id })}>
          <EventScope page={page} events={events} counts={counts} change={change} filter={filter} discover />
        </Albums>
      )}
      <div className="pz-toolbar">
        <PlazaControls
          discover={albums.length > 0 || (waiting && !works.length)}
          page={page}
          events={events}
          counts={counts}
          filter={filter}
          change={change}
          fresh={fresh}
          reveal={() => change(filter)}
        />
      </div>
      {items.length ? (
        <Gallery
          key={JSON.stringify(filter)}
          page={page}
          frame={frame}
          works={items}
          ranking={ranking}
          freeze={() => {
            if (ranking && !heldStars) holdStars(new Set(items.filter((w) => w.starred).map(idOf)));
          }}
          position={position}
          codes={codes}
          save={save}
          scroll={scroll}
        />
      ) : waiting ? null : (
        <div className="pz-empty">
          {works.length ? (
            <>
              <p>{t("No matching works.")}</p>
              <button type="button" className="pz-btn" onClick={() => change(initialFilter)}>
                {t("Clear Filters")}
              </button>
            </>
          ) : (
            t("No works yet.")
          )}
        </div>
      )}
    </div>
  );
}

export function WorksPage(page: PlazaProps) {
  const { usePlaza, useCity, useApps, sub, go, up, t, renderFactorySlot, onEscape } = page;
  const frame = useRef<HTMLDivElement>(null);
  const [scroll] = useState<Scroll>({});
  const title = useApps((apps) => apps.find((a) => a.name === "plaza")?.title ?? t("Plaza"));
  const ready = useCity((c) => c.loaded);
  const plaza = usePlaza((p) => p);
  const available = ready && plaza.loaded !== false;
  const pending = !available || plaza.syncing === true;
  const works = available ? (plaza.works ?? EMPTY) : EMPTY;
  const events = available ? plaza.events : NO_EVENTS;
  const reading = sub.startsWith("work/");
  const codes = useMemo(() => recordCodeMap(works.map(idOf)), [works]);
  const work = useMemo(() => {
    if (!reading) return undefined;
    const target = sub.slice(5);
    return resolveRecordSlug(target, works, idOf, (w) => w.title, codes) ?? works.find((w) => w.blockId === target);
  }, [works, codes, reading, sub]);
  const event = work?.eventId ? events.find((e) => e.id === work.eventId) : undefined;
  const back = useCallback(() => (up ? up("/plaza") : go("/plaza", { replace: true })), [up, go]);
  useEffect(() => {
    if (reading)
      return onEscape(() => {
        if (!frame.current?.querySelector("dialog[open]")) back();
      });
  }, [reading, back, onEscape]);
  const plain = (
    <PageBar title={title} picture={null} back={reading ? { label: t("Back"), go: back } : { label: t("Home"), go: () => go("/") }} />
  );
  const related = () => {
    if (!event) return;
    page.actions.browse({ filter: { ...initialFilter, event: event.id }, position: null });
    back();
  };
  return (
    <div
      className="frame pz-frame pz-works"
      ref={frame}
      onScroll={() => {
        scroll.read?.();
        scroll.hold?.();
      }}
      key={reading ? sub : "wall"}
    >
      {renderFactorySlot(
        "city.bar",
        { title, picture: { app: { icon: "p-orchestra", color: "blue" } }, ...(reading ? { goBack: "/plaza" } : {}) },
        { fallback: plain },
      )}
      {renderFactorySlot("city.line", {})}
      {!reading ? (
        <Directory scroll={scroll} page={page} frame={frame} works={works} events={events} codes={codes} pending={pending} />
      ) : work ? (
        <WorkReader page={page} work={work} event={event} workPath={`/plaza/${sub}`} onEvent={related} />
      ) : pending ? (
        <SectionSkeleton variant="reader" label={title} />
      ) : (
        <p className="pz-empty">{t("This work is no longer available.")}</p>
      )}
    </div>
  );
}
