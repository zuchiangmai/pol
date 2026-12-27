import { type Creator, classifyCreatorRole, type Manuscript, type ManuscriptPara } from "@pol/app-kit";
import { fmt } from "@pol/locale/words";
import type { OpenedDeckSlides } from "@pol/ui-kit/deck-slides";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { CalendarDays, ChevronRight, Maximize2, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { PlazaWork, PlazaWorkPhoto, ShowcaseEvent } from "../model.ts";
import { wall } from "../when.ts";
import { editionOf, editionPath } from "../works.ts";
import { wallFmt } from "./format.ts";
import type { PlazaProps } from "./page.tsx";
import "./reader.css";

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "plaza.article": {
      kind: "keyed";
      scope: "root";
      owner: {
        readonly blockId: string;
        readonly language: string;
        readonly lang: string;
        readonly heading?: string;
        readonly preview?: boolean;
      };
    };
  }
}

type Page = Pick<PlazaProps, "t" | "useFile" | "useName" | "renderSlot" | "readArticle" | "readSlideBytes" | "onArticleAvailable"> &
  Partial<Pick<PlazaProps, "go" | "usePanelInfo">>;
interface ReaderProps {
  readonly work: PlazaWork;
  readonly event: ShowcaseEvent | undefined;
  readonly page: Page;
  readonly workPath?: string;
  readonly onEvent: () => void;
}

interface TextRun {
  readonly at: number;
  readonly text: string;
  readonly bold: boolean;
}

interface ManuscriptGroup {
  readonly kind: "points" | "steps" | "one";
  readonly items: readonly ManuscriptPara[];
}

function textRuns(p: ManuscriptPara): readonly TextRun[] {
  const out: TextRun[] = [];
  let at = 0;
  const push = (end: number, bold: boolean): void => {
    if (end > at) out.push({ at, text: p.text.slice(at, end), bold });
    at = end;
  };
  for (const [start, end] of p.marks ?? []) {
    push(start, false);
    push(end, true);
  }
  push(p.text.length, false);
  return out;
}

function manuscriptGroups(paragraphs: readonly ManuscriptPara[]): readonly ManuscriptGroup[] {
  const out: { kind: ManuscriptGroup["kind"]; items: ManuscriptPara[] }[] = [];
  for (const p of paragraphs) {
    const kind = p.kind === "point" ? "points" : p.kind === "step" ? "steps" : "one";
    const last = out.at(-1);
    if (kind !== "one" && last?.kind === kind) last.items.push(p);
    else out.push({ kind, items: [p] });
  }
  return out;
}

function creditRole(role: string | undefined, t: Page["t"]): string {
  const raw = role?.trim();
  if (!raw) return t("Creator");
  switch (raw.toLowerCase()) {
    case "photographer":
    case "摄影记录":
      return t("Photographer");
    case "photo editor":
    case "选片":
      return t("Photo editor");
    default: {
      const kind = classifyCreatorRole(raw, "other");
      if (kind === "speaker") return t("Speaker");
      if (kind === "editor") return t("Editor");
      if (kind === "author") return t("Author");
      return raw;
    }
  }
}

function Credit({ person, handle, page: { useName, go, t } }: { person: Creator; handle?: string | undefined; page: Page }): ReactNode {
  const name = useName(person.did ?? "");
  const label = person.name || name;
  const href = handle ? `/@${handle}` : undefined;
  return (
    <div className="pz-credit">
      {href ? (
        <a
          href={href}
          onClick={(e) => {
            if (go && !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
              e.preventDefault();
              go(href);
            }
          }}
        >
          <b dir="auto">{label}</b>
        </a>
      ) : (
        <b dir="auto">{label}</b>
      )}
      <small dir="auto">{creditRole(person.roleName, t)}</small>
    </div>
  );
}

const DIRECT_PLAZA_CID = /^(?:baf[ky][a-z0-9_-]{6,200}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i;

function RecapPhotoFigure({
  photo,
  caption,
  alt,
  isCover,
  useFile,
}: {
  readonly photo: PlazaWorkPhoto;
  readonly caption: string;
  readonly alt?: string | undefined;
  readonly isCover?: boolean | undefined;
  readonly useFile: Page["useFile"];
}): ReactNode {
  const fileUrl = useFile(photo.cid, photo.mime || "image/jpeg");
  const url = fileUrl || (DIRECT_PLAZA_CID.test(photo.cid) ? `/.well-known/rasl/${photo.cid}` : undefined);
  const [failed, setFailed] = useState<string>();
  if (!url || failed === url) return null;
  const trimmed = caption.trim();
  const altText = (alt ?? "").trim() || trimmed;
  return (
    <figure data-cover={isCover ? "true" : undefined}>
      <img
        className="pz-recap-img"
        src={url}
        alt={altText}
        width={photo.w || undefined}
        height={photo.h || undefined}
        loading={isCover ? "eager" : "lazy"}
        onError={() => setFailed(url)}
      />
      {trimmed ? <figcaption>{trimmed}</figcaption> : null}
    </figure>
  );
}

function RecapSlideFigure({
  deck,
  pageNumber,
  caption,
}: {
  readonly deck: OpenedDeckSlides | null;
  readonly pageNumber: number;
  readonly caption: string;
}): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!deck || !canvas || pageNumber < 1 || pageNumber > deck.count) return;
    const rectWidth = Math.round(canvas.getBoundingClientRect().width) || 704;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    void deck.drawToCanvas(pageNumber, canvas, Math.max(320, Math.round(rectWidth * dpr)));
  }, [deck, pageNumber]);
  const ratio = deck?.ratio && Number.isFinite(deck.ratio) && deck.ratio > 0 ? deck.ratio : 9 / 16;
  const trimmed = caption.trim();
  return (
    <figure>
      <div className="ar-dslide pz-recap-slide" style={{ aspectRatio: `${1 / ratio}` }}>
        <canvas ref={canvasRef} aria-label={trimmed || undefined} />
      </div>
      {trimmed ? <figcaption>{trimmed}</figcaption> : null}
    </figure>
  );
}

function RecapManuscript({
  manuscript,
  work,
  lang: editionLang,
  page,
}: {
  readonly manuscript: Manuscript;
  readonly work: PlazaWork;
  readonly lang: string;
  readonly page: Page;
}): ReactNode {
  const { t, useFile, readSlideBytes } = page;
  const hasSlideFigures = useMemo(
    () =>
      Boolean(work.slides && readSlideBytes) &&
      manuscript.sections.some((sec) =>
        sec.paragraphs.some((p) => p.kind === "figure" && !p.photo && p.slide !== undefined && p.slide > 0),
      ),
    [manuscript.sections, readSlideBytes, work.slides],
  );
  const [deck, setDeck] = useState<OpenedDeckSlides | null>(null);

  useEffect(() => {
    const slideSource = work.slides;
    if (!hasSlideFigures || !slideSource || !readSlideBytes) {
      setDeck(null);
      return;
    }
    let closed = false;
    let held: OpenedDeckSlides | undefined;
    void (async () => {
      const bytes = await readSlideBytes(slideSource.cid);
      if (closed || !bytes) return;
      const { openDeckSlides } = await import("@pol/ui-kit/deck-slides");
      const opened = await openDeckSlides(bytes, slideSource.mime);
      if (!opened) return;
      if (closed) {
        opened.close();
        return;
      }
      held = opened;
      setDeck(opened);
    })();
    return () => {
      closed = true;
      held?.close();
    };
  }, [hasSlideFigures, readSlideBytes, work.slides]);

  const resolvePhoto = (p: ManuscriptPara): PlazaWorkPhoto | undefined => {
    const token = p.photo ?? p.cid;
    if (!token) return undefined;
    const match = work.photos?.find((item) => item.id === token || item.cid === token || (p.cid !== undefined && item.cid === p.cid));
    if (match) return match;
    if (work.cover && (work.cover.cid === token || (p.cid !== undefined && work.cover.cid === p.cid))) {
      return { id: work.cover.cid, ...work.cover };
    }
    const directCid = p.cid ?? (DIRECT_PLAZA_CID.test(token) ? token : undefined);
    if (directCid) {
      return {
        id: token,
        cid: directCid,
        mime: p.mime || "image/jpeg",
        ...(p.w ? { w: p.w } : {}),
        ...(p.h ? { h: p.h } : {}),
      };
    }
    return undefined;
  };

  const inlinePhotoCids = new Set<string>();
  for (const sec of manuscript.sections) {
    for (const p of sec.paragraphs) {
      if (p.kind !== "figure") continue;
      const resolved = resolvePhoto(p);
      if (resolved?.cid) inlinePhotoCids.add(resolved.cid);
    }
  }
  const heroCover: PlazaWorkPhoto | undefined =
    work.cover?.cid && !inlinePhotoCids.has(work.cover.cid)
      ? {
          id: work.cover.cid,
          cid: work.cover.cid,
          mime: work.cover.mime || "image/jpeg",
          ...(work.cover.w > 0 ? { w: work.cover.w } : {}),
          ...(work.cover.h > 0 ? { h: work.cover.h } : {}),
        }
      : undefined;

  const counts = new Map<string, number>();
  const keyOf = (text: string): string => {
    const count = counts.get(text) ?? 0;
    counts.set(text, count + 1);
    return `${count}:${text}`;
  };

  const words = (p: ManuscriptPara): ReactNode =>
    textRuns(p).map((r) => (r.bold ? <strong key={r.at}>{r.text}</strong> : <span key={r.at}>{r.text}</span>));

  const renderBlock = (p: ManuscriptPara): ReactNode => {
    switch (p.kind) {
      case "sub":
        return <h4>{words(p)}</h4>;
      case "quote":
        return (
          <blockquote>
            <p>{words(p)}</p>
            {p.cite ? <cite>{p.cite}</cite> : null}
          </blockquote>
        );
      case "figure": {
        if (p.photo !== undefined || (p.cid !== undefined && (p.slide === undefined || p.slide <= 0))) {
          const photo = resolvePhoto(p);
          return photo ? <RecapPhotoFigure photo={photo} caption={p.text} alt={p.alt} useFile={useFile} /> : null;
        }
        if (p.slide !== undefined && p.slide > 0 && work.slides) {
          return <RecapSlideFigure deck={deck} pageNumber={p.slide} caption={p.text} />;
        }
        return null;
      }
      case "note":
        return <p className="note">{words(p)}</p>;
      default:
        return <p>{words(p)}</p>;
    }
  };

  return (
    <article className="ar-ms-text" lang={editionLang || undefined}>
      {heroCover ? <RecapPhotoFigure photo={heroCover} caption="" alt={manuscript.title || work.title} isCover useFile={useFile} /> : null}
      {manuscript.lead ? <p className="lead">{manuscript.lead}</p> : null}
      {manuscript.sections.map((sec) => {
        const heading = sec.title?.trim() || (sec.slide > 0 && work.slides ? t("Page {n}", { n: sec.slide }) : "");
        return (
          <section key={keyOf(`${sec.t}-${sec.slide}-${sec.title ?? ""}`)}>
            {heading ? <h3>{heading}</h3> : null}
            {manuscriptGroups(sec.paragraphs).map((group) => {
              const first = group.items[0];
              if (!first) return null;
              const key = keyOf(`${first.t}-${first.kind ?? "p"}-${first.text.slice(0, 24)}`);
              if (group.kind === "one") {
                const node = renderBlock(first);
                return node ? <div key={key}>{node}</div> : null;
              }
              const rows = group.items.map((p) => <li key={keyOf(`${p.t}-${p.text.slice(0, 24)}`)}>{words(p)}</li>);
              return group.kind === "points" ? <ul key={key}>{rows}</ul> : <ol key={key}>{rows}</ol>;
            })}
          </section>
        );
      })}
    </article>
  );
}

function Photo({ url, title, onError, t }: { url: string; title: string; onError: () => void; t: Page["t"] }): ReactNode {
  const box = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        className="pz-enlarge"
        type="button"
        aria-label={t("Expand")}
        onClick={() => {
          setExpanded(true);
          box.current?.showModal();
        }}
      >
        <img src={url} alt={title} onError={onError} />
        <Maximize2 aria-hidden="true" size={18} />
      </button>
      <dialog
        className="pz-zoom"
        aria-label={title}
        ref={box}
        onClose={() => setExpanded(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") e.stopPropagation();
        }}
      >
        {expanded ? <img src={url} alt={title} /> : null}
        <button type="button" onClick={() => box.current?.close()} aria-label={t("Close")}>
          <X aria-hidden="true" size={20} />
        </button>
      </dialog>
    </>
  );
}

const WAIT_MS = 10000;

function Media({ work, page: { useFile, t }, retry }: Pick<ReaderProps, "work" | "page"> & { retry: () => void }): ReactNode {
  const cover = useFile(work.cover?.cid ?? "", work.cover?.mime ?? "image/jpeg");
  const movie = useFile(work.video?.cid ?? "", work.video?.mime ?? "video/mp4");
  const url = work.kind === "video" ? movie : cover;
  const [failed, setFailed] = useState(false);
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (url) return;
    const timer = setTimeout(() => setDelayed(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, [url]);
  if (failed || (!url && delayed)) {
    return (
      <div className="pz-missing" role="status">
        {t("Couldn’t open this file.")}
        <button type="button" onClick={retry}>
          {t("Retry")}
        </button>
      </div>
    );
  }
  if (!url)
    return cover ? (
      <img src={cover} className="pz-poster" alt={work.title} />
    ) : (
      <SectionSkeleton variant="cards" rows={1} label={t("Loading…")} />
    );
  if (work.kind === "video") {
    return (
      <video
        muted
        autoPlay
        controls
        playsInline
        poster={cover}
        src={url}
        aria-label={work.title || t("Video")}
        onError={() => setFailed(true)}
      />
    );
  }
  return <Photo url={url} title={work.title || t("Photo")} t={t} onError={() => setFailed(true)} />;
}

type UsePanelSearch = (sel: (info: { readonly search: string }) => string) => string;
const useFallbackPanelSearch: UsePanelSearch = (sel) => sel({ search: "" });

export function WorkReader({ work, event, page, workPath, onEvent }: ReaderProps): ReactNode {
  const { t, renderSlot, readArticle, onArticleAvailable, go, usePanelInfo } = page;
  const usePanelSearch: UsePanelSearch = usePanelInfo ?? useFallbackPanelSearch;
  const panelSearch = usePanelSearch(({ search }) => search);
  const requestedLang = useMemo(() => new URLSearchParams(panelSearch).get("article")?.trim(), [panelSearch]);
  const [picked, setPicked] = useState<{ id: string; key: string; search: string }>();
  const [attempt, setAttempt] = useState(0);
  const edition = editionOf(work, picked?.id === work.id && picked.search === panelSearch ? picked.key : requestedLang);
  const first = editionOf(work);
  const versions = first ? [first, ...(work.editions ?? []).filter((item) => item !== first)] : [];
  const credits = edition ?? work;
  const kind =
    work.kind === "recap" ? t("Recap") : work.kind === "article" ? t("Article") : work.kind === "video" ? t("Video") : t("Photo");
  const title = edition?.title || work.title || kind;
  const source = { blockId: work.blockId, language: edition?.key ?? "", lang: edition?.lang ?? "" };
  const article = work.kind === "recap" || work.kind === "article";
  const cid = article ? edition?.cid : undefined;
  const direct = Boolean(cid && readArticle);
  const requestKey = cid ? `${cid}:${work.slides?.pages ?? 0}:${attempt}` : "";
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly manuscript: Manuscript | null }>();

  useEffect(() => {
    if (!cid || !readArticle) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const fail = () => setLoaded({ key: requestKey, manuscript: null });
    const open = async (retry: boolean) => {
      timer = setTimeout(fail, 15_000);
      const manuscript = await readArticle(cid, work.slides?.pages || undefined).catch(() => null);
      if (closed) return;
      clearTimeout(timer);
      if (manuscript) setLoaded({ key: requestKey, manuscript });
      else if (retry) timer = setTimeout(() => void open(false), 1500);
      else fail();
    };
    void open(attempt === 0);
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [cid, readArticle, requestKey, work.slides?.pages, attempt]);

  const currentManuscript = direct && loaded?.key === requestKey ? loaded.manuscript : undefined;
  const recovered = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (recovered.current !== cid) recovered.current = undefined;
    if (!cid || currentManuscript !== null || recovered.current === cid) return;
    return onArticleAvailable?.(cid, () => {
      if (recovered.current === cid) return;
      recovered.current = cid;
      setAttempt((n) => n + 1);
    });
  }, [cid, currentManuscript, onArticleAvailable]);
  const directHeading = currentManuscript?.title || title;

  const personalPrimaryHref =
    work.kind === "article" && work.primaryPath?.startsWith("/@") ? editionPath(work.primaryPath, work, edition) : undefined;

  const byline = (
    <>
      {credits.creator?.map((person) => (
        <Credit
          key={JSON.stringify(person)}
          person={person}
          handle={person.did ? work.creatorHandles?.[person.did] : undefined}
          page={page}
        />
      ))}
      {credits.creditText ? <small dir="auto">{credits.creditText}</small> : null}
      {!article && !credits.creator?.length && !credits.creditText ? <small>{t("Not credited")}</small> : null}
    </>
  );
  const related = event ? (
    <button type="button" className="pz-related" onClick={onEvent}>
      <CalendarDays aria-hidden="true" size={20} />
      <span>
        <small>{t("Related event")}</small>
        <b dir="auto">{event.title}</b>
      </span>
      <time>{wallFmt(wall(event.start, event.tz), { month: "short", day: "numeric" })}</time>
      <ChevronRight aria-hidden="true" size={16} />
    </button>
  ) : null;
  return (
    <div className="pz-reader" data-kind={work.kind}>
      <div className="pz-reader-meta">
        {article ? null : byline}
        <h1 dir="auto" lang={edition?.lang || undefined}>
          {article
            ? direct
              ? directHeading
              : renderSlot("plaza.article", { ...source, heading: title }, { entryKey: "archive", fallback: title })
            : title}
        </h1>
        <div className="pz-dateline">
          {article ? byline : null}
          <time>{fmt.dateTime(work.at, { year: "numeric", month: "short", day: "numeric" })}</time>
          {personalPrimaryHref ? (
            <a
              className="pz-primary-link"
              data-primary-article-link
              href={personalPrimaryHref}
              onClick={(e) => {
                if (go && !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                  e.preventDefault();
                  go(personalPrimaryHref);
                }
              }}
            >
              {`@${work.primaryHandle ?? personalPrimaryHref.split("/")[1]?.replace(/^@/, "") ?? ""}`}
            </a>
          ) : null}
          {article || title === kind ? null : <span>{kind}</span>}
        </div>
        {article ? null : related}
      </div>
      {article ? (
        <div className="pz-paper">
          {versions.length > 1 ? (
            <div className="pz-versions">
              {versions.map((v) => (
                <button
                  type="button"
                  key={v.key}
                  lang={v.lang || undefined}
                  aria-pressed={edition?.key === v.key}
                  onClick={() => {
                    setPicked({ id: work.id, key: v.key, search: panelSearch });
                    if (go && workPath) go(editionPath(workPath, work, v), { replace: true });
                  }}
                >
                  {v.lang ? fmt.language(v.lang) : t("Original")}
                </button>
              ))}
            </div>
          ) : null}
          {direct ? (
            loaded?.key !== requestKey ? (
              <SectionSkeleton variant="reader" label={title} />
            ) : loaded.manuscript ? (
              <RecapManuscript manuscript={loaded.manuscript} work={work} lang={edition?.lang ?? ""} page={page} />
            ) : (
              <div className="pz-missing" role="status">
                {t("Couldn’t open this file.")}
                <button type="button" onClick={() => setAttempt((n) => n + 1)}>
                  {t("Retry")}
                </button>
              </div>
            )
          ) : (
            renderSlot("plaza.article", source, {
              entryKey: "archive",
              fallback: <p role="status">{t("Couldn’t open this file.")}</p>,
            })
          )}
        </div>
      ) : (
        <div className="pz-reader-media">
          <Media
            key={JSON.stringify([work.id, work.cover?.cid, work.video?.cid, attempt])}
            work={work}
            page={page}
            retry={() => setAttempt((n) => n + 1)}
          />
        </div>
      )}
      {article ? related : null}
    </div>
  );
}
