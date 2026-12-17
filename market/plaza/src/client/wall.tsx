import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Play } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PlazaWork, ShowcaseEvent } from "../model.ts";
import { prefix, recommend } from "../recommend.ts";
import { editionOf, filterWorks } from "../works.ts";
import { PlazaControls, type WorkFilter } from "./controls.tsx";
import { arrange, geometry, nearby } from "./grid.ts";
import type { PlazaProps } from "./page.tsx";
import { WorkReader } from "./reader.tsx";
import { initialFilter, type WallPosition } from "./store.ts";
import "./wall.css";

const EMPTY: readonly PlazaWork[] = [];
const idOf = (work: PlazaWork) => work.id;

function Cover({ cover, useFile }: { cover: NonNullable<PlazaWork["cover"]>; useFile: PlazaProps["useFile"] }): ReactNode {
  const src = useFile(cover.cid, cover.mime);
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return <img src={src} alt="" draggable={false} decoding="async" onError={() => setFailed(true)} />;
}

interface Scroll {
  read?: () => void;
  hold?: () => void;
}
function useViewport(scroll: Scroll, frame: RefObject<HTMLDivElement | null>, wall: RefObject<HTMLDivElement | null>) {
  const [view, setView] = useState({ width: 0, top: 0, height: 0 });
  useLayoutEffect(() => {
    const grid = wall.current;
    const root = frame.current ?? grid?.closest<HTMLDivElement>(".pz-works");
    if (!root || !grid) return;
    let raf = 0;
    const read = () => {
      raf = 0;
      const width = grid.clientWidth || root.clientWidth;
      const top = root.getBoundingClientRect().top - grid.getBoundingClientRect().top;
      const height = root.clientHeight || window.innerHeight;
      setView((prev) => (prev.width === width && prev.height === height && prev.top === top ? prev : { width, top, height }));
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
      delete scroll.read;
      resize?.disconnect();
    };
  }, [frame, wall, scroll]);
  return view;
}

function Headline({
  work,
  language,
  page,
  resize,
}: {
  work: PlazaWork;
  language: string;
  page: PlazaProps;
  resize?: (id: string, height: number) => void;
}) {
  const edition = editionOf(work, language);
  const label = edition?.title || work.title || page.t("Article");
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!resize || !ref.current || typeof ResizeObserver === "undefined") return;
    const node = ref.current;
    const observer = new ResizeObserver(() => resize(work.id, node.getBoundingClientRect().height));
    observer.observe(node);
    return () => observer.disconnect();
  }, [resize, work.id]);
  return (
    <strong ref={ref} dir="auto" lang={edition?.lang || undefined} className="pz-headline">
      {edition
        ? (page.renderSlot(
            "plaza.article",
            { blockId: work.blockId, language: edition.key, lang: edition.lang, heading: label },
            { entryKey: "archive", fallback: label },
          ) ?? label)
        : label}
    </strong>
  );
}

interface GalleryProps {
  scroll: Scroll;
  page: PlazaProps;
  frame: RefObject<HTMLDivElement | null>;
  works: readonly PlazaWork[];
  ranking: ReturnType<typeof prefix> | null;
  codes: ReadonlyMap<string, string>;
  position: WallPosition | null;
  save: (place: Omit<WallPosition, "newest">) => void;
}

function Gallery({ scroll, page, frame, works, ranking, codes, position, save }: GalleryProps) {
  const { t, useFile } = page;
  const language = lang();
  const wall = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const view = useViewport(scroll, frame, wall);
  const width = view.width || 390;
  const { size, batch } = geometry(width);
  const [shown, setShown] = useState(position?.limit ?? 0);
  const limit = Math.max(batch, shown);
  const items = useMemo(() => (ranking ? ranking(limit) : works.slice(0, limit)), [works, ranking, limit]);
  const [focused, focus] = useState("");
  const initial = useRef(position);
  const [measured, measure] = useState({ size: 0, language: "", values: new Map<string, number>(), titles: new Map<string, string>() });
  const heights = useMemo(
    () => (measured.size === size && measured.language === language ? measured.values : new Map<string, number>()),
    [measured, size, language],
  );
  const titles = useMemo(() => items.slice(0, limit).filter((item) => item.kind === "article"), [items, limit]);
  const pending = useMemo(
    () => titles.filter((w) => !heights.has(w.id) || measured.titles.get(w.id) !== (editionOf(w, language)?.title || w.title)),
    [titles, heights, measured, language],
  );
  const resize = useCallback(
    (id: string, height: number) => {
      if (!height) return;
      measure((prev) => {
        if (prev.size !== size || prev.language !== language || prev.values.get(id) === height) return prev;
        return { ...prev, values: new Map(prev.values).set(id, height) };
      });
    },
    [size, language],
  );
  const grid = useMemo(() => arrange(items, width, limit, heights), [items, width, limit, heights]);
  const { top, height } = view;
  const more = works.length > limit;
  const load = useCallback(() => setShown(limit + batch), [limit, batch]);

  useLayoutEffect(() => {
    if (!ruler.current || !view.width || !pending.length) return;
    const sizes = new Map(heights);
    const labels = new Map(measured.titles);
    const nodes = ruler.current.children;
    for (const [i, work] of pending.entries()) {
      labels.set(work.id, editionOf(work, language)?.title || work.title);
      const node = nodes.item(i);
      if (node) sizes.set(work.id, node.getBoundingClientRect().height || Math.round(size * 0.55));
    }
    measure({ size, language, values: sizes, titles: labels });
  }, [pending, view.width, language, size, heights, measured]);

  useLayoutEffect(() => {
    const root = frame.current ?? wall.current?.closest<HTMLDivElement>(".pz-works");
    const saved = initial.current;
    if (!root || !saved || !view.width || !wall.current || titles.some((w) => !heights.has(w.id))) return;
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
  }, [grid, frame, view.width, heights, titles]);

  useEffect(() => {
    if (view.width && height > 0 && more && grid.shortest < top + 2 * height) load();
  }, [view.width, top, height, grid.shortest, more, load]);

  const tiles = nearby(grid, top, height || 844, focused);
  return (
    <>
      <div className="pz-grid" ref={wall} style={{ height: grid.height }}>
        {pending.length > 0 && (
          <div aria-hidden="true" className="pz-ruler" ref={ruler} style={{ width: size }}>
            {pending.map((w) => (
              <Headline key={w.id} work={w} language={language} page={page} />
            ))}
          </div>
        )}
        {tiles.map(({ work, top: y, left, media }) => {
          const kind = work.kind === "article" ? t("Article") : work.kind === "photo" ? t("Photo") : t("Video");
          const label = editionOf(work, language)?.title || work.title;
          const href = `/plaza/work/${recordSlug(work.id, label, codes)}`;
          const remember = (element: HTMLElement) => {
            const offset = element.getBoundingClientRect().top - (frame.current?.getBoundingClientRect().top ?? 0);
            save({ id: work.id, offset, limit });
          };
          return (
            <a
              key={work.id}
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
              onKeyDown={(e) => {
                if (e.key === "Enter") remember(e.currentTarget);
              }}
            >
              {media > 0 && (
                <span className="pz-media" style={{ height: media }}>
                  {work.cover && <Cover key={work.cover.cid} cover={work.cover} useFile={useFile} />}
                  {work.kind === "video" && (
                    <span className="pz-play">
                      <Play aria-hidden="true" size={16} fill="currentColor" />
                    </span>
                  )}
                </span>
              )}
              {work.kind === "article" ? (
                <Headline work={work} language={language} page={page} resize={resize} />
              ) : (
                label && (
                  <span className="pz-hover" dir="auto">
                    {label}
                  </span>
                )
              )}
            </a>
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
}: {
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
  const ranking = useMemo(() => (sort === "recommended" && !event ? prefix(recommend(items, events)) : null), [items, sort, event, events]);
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
    actions.browse({ filter: next, position: null });
  };
  const save = (place: Omit<WallPosition, "newest">) => {
    actions.browse({ filter, position: { ...place, newest: cutoff ?? newest } });
  };
  return (
    <div className="pz-directory">
      <div className="pz-toolbar">
        <PlazaControls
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
          position={position}
          codes={codes}
          save={save}
          scroll={scroll}
        />
      ) : (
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
  const loaded = usePlaza((p) => p.loaded !== false);
  const syncing = usePlaza((p) => p.syncing === true);
  const works = usePlaza((p) => p.works ?? EMPTY);
  const events = usePlaza((p) => p.events);
  const reading = sub.startsWith("work/");
  const codes = useMemo(() => recordCodeMap(works.map(idOf)), [works]);
  const work = useMemo(
    () => (reading ? resolveRecordSlug(sub.slice(5), works, idOf, undefined, codes) : undefined),
    [works, codes, reading, sub],
  );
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
  const waiting = !ready || !loaded || (syncing && (reading ? !work : works.length === 0));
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
      {waiting ? (
        <SectionSkeleton variant={reading ? "reader" : "gallery"} rows={3} label={title} />
      ) : reading ? (
        work ? (
          <WorkReader page={page} work={work} event={event} onEvent={related} />
        ) : (
          <p className="pz-empty">{t("This work is no longer available.")}</p>
        )
      ) : (
        <Directory scroll={scroll} page={page} frame={frame} works={works} events={events} codes={codes} />
      )}
    </div>
  );
}
