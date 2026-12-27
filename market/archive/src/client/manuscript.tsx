import {
  type GardenSiteRouteInfo,
  type Manuscript,
  type ManuscriptPara,
  type ManuscriptSection,
  probeImageMeta,
  publishedImageCid,
} from "@pol/app-kit";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Check, Download, FileText, Layers, Link2, List, Play } from "lucide-react";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Archive, Block, EditionResult } from "../model.ts";
import { EDITION_WAIT_MS } from "../model.ts";
import { ArticleImage, type PhotoAsset } from "./article-image.tsx";
import type { Deck } from "./lib/deck.ts";
import { articleFileName, articleHtml, DIRECT_RASL_CID, linkedRuns, manuscriptGroups } from "./lib/edited.ts";
import { endonym } from "./lib/flip.ts";
import { dataUrl } from "./lib/opening-pages.ts";
import type { PublicArticle } from "./lib/public-article.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf, publicBlockHrefOf } from "./lib/routes.ts";
import { readerCreators } from "./lib/shelf.ts";
import { TranslateBar, type TrPref, useReading } from "./reading.tsx";
import { MaterialByline, MaterialCredits } from "./sharer.tsx";
import type { ArchiveFace, ArchiveProps, Names, T } from "./store.ts";

export type SlideView = (props: {
  readonly d: Deck | null;
  readonly i: number;
  readonly label: string;
  readonly t: T;
  readonly retry?: () => void;
  readonly failed?: boolean;
  readonly active?: boolean;
}) => ReactNode;

interface TextProps {
  readonly article: Manuscript;
  readonly publicCover?: PublicArticle["cover"];
  readonly onReconnect?: ArchiveFace["onReconnect"];
  readonly retrySlide?: () => void;
  readonly slideFailed?: boolean;
  readonly deck?: Block;
  readonly blocks: Archive["blocks"];
  readonly useFile: ArchiveProps["useFile"];
  readonly credits?: ReactNode;
  readonly heading?: ReactNode;
  readonly title?: string;
  readonly lang: string;
  readonly now?: number;
  readonly d: Deck | null;
  readonly Slide: SlideView;
  readonly pageName: (page: number) => string;
  readonly sectionRef?: (index: number) => (el: HTMLElement | null) => void;
  readonly nowRef?: (el: HTMLElement | null) => void;
  readonly t: T;
}

interface SheetProps extends TextProps {
  readonly title: string;
  readonly top: number;
  readonly contents?: ReactNode;
}

function articlePhotos(article: Manuscript, deck: Block, blocks: Archive["blocks"]) {
  const visible = (b: Block) => b.may.see && b.state === "open" && !b.private && !b.pending && !b.waiting && !b.archived && !b.missingEvent;
  const publicImage = (b: Block) => b.kind === "image" && !!b.pic && b.picType.startsWith("image/") && visible(b);
  const internal = (b: Block) => /-(?:fig|img)-\d+$/.test(b.ref);
  const photo = (id: string) => {
    const b = blocks.get(id);
    if (!b || !publicImage(b)) return;
    if (!b.event && b.by === deck.by && internal(b) && deck.from.includes(id)) return b;
    if (!b.inCity) return;
    if (
      deck.event
        ? b.event
          ? b.event !== deck.event
          : !(/-fig-\d+$/.test(b.ref) && deck.from.includes(id)) && !b.in.some((x) => x.chan === deck.event)
        : Boolean(b.event) || !deck.from.includes(id)
    )
      return;
    return b;
  };

  const fromBlocks = deck.from.map(photo).filter((b): b is Block => b !== undefined);
  const inline = new Map<ManuscriptPara, PhotoAsset>();
  const byCid = new Map(fromBlocks.map((b) => [b.pic, b]));
  const slides = new Map<number, string>();
  const pictures = new Map<string, string>();
  for (const b of fromBlocks) {
    pictures.set(b.id, b.pic);
    pictures.set(b.pic, b.pic);
    const n = Number(/-fig-(\d+)$/.exec(b.ref)?.[1]);
    if (Number.isSafeInteger(n) && n >= 1 && !slides.has(n)) slides.set(n, b.pic);
  }
  const seen = new Set<string>();
  for (const section of article.sections) {
    for (const p of section.paragraphs) {
      if (p.kind !== "figure") continue;
      if (p.photo && !pictures.has(p.photo)) {
        const source = photo(p.photo);
        if (source) {
          pictures.set(p.photo, source.pic);
          byCid.set(source.pic, source);
        }
      }
      const cid = publishedImageCid(p, pictures, slides);
      if (!cid || seen.has(cid)) continue;
      seen.add(cid);
      const material = byCid.get(cid);
      inline.set(p, {
        pic: cid,
        picType: material?.picType || p.mime || "image/jpeg",
        title: material?.title || p.alt || p.text,
        w: material?.w || p.w || 0,
        h: material?.h || p.h || 0,
      });
    }
  }
  function resolveCover(): PhotoAsset | undefined {
    if (!deck.pic || seen.has(deck.pic) || !visible(deck)) return;
    const covers = fromBlocks.filter((b) => b.pic === deck.pic);
    const explicit = deck.pic === deck.coverCid && (!deck.picType || deck.picType.startsWith("image/"));
    if (covers.length !== 1 && !explicit) return;
    const otherWork = (b?: Block) => b && b.id !== deck.id && (b.kind === "article" || b.kind === "recap");
    const sources = new Set<string>();
    for (const b of blocks.values()) {
      if (b.kind !== "image" || b.pic !== deck.pic) continue;
      if (b.from.some((id) => otherWork(blocks.get(id)))) return;
      if (b.by !== deck.by && (internal(b) || !deck.from.includes(b.id))) return;
      const detached = explicit && internal(b) && !b.event && !b.inCity && !b.in.length && !b.from.length;
      if (detached ? !publicImage(b) : !photo(b.id)) return;
      sources.add(b.id);
    }
    if (sources.size) {
      for (const b of blocks.values()) {
        if (otherWork(b) && b.from.some((id) => sources.has(id))) return;
      }
    }
    if (covers.length === 1) return covers[0];
    return {
      pic: deck.pic,
      picType: deck.picType || "image/jpeg",
      title: article.title ?? deck.title,
      w: deck.w,
      h: deck.h,
    };
  }
  return { inline, cover: resolveCover() };
}

function manuscriptKeys() {
  const counts = new Map<string, number>();
  return (text: string) => {
    const count = counts.get(text) ?? 0;
    counts.set(text, count + 1);
    return `${count}:${text}`;
  };
}

function chapterLabel(sec: ManuscriptSection, pageName: TextProps["pageName"]) {
  return sec.title ?? (sec.slide > 0 ? pageName(sec.slide) : undefined);
}

export function ManuscriptText(props: TextProps): ReactNode {
  const { article, deck, blocks, useFile, title, lang, now, d, Slide, pageName, sectionRef, nowRef, t } = props;
  const photos = useMemo(() => deck && articlePhotos(article, deck, blocks), [article, deck, blocks]);
  const cover =
    photos?.cover ??
    (props.publicCover && {
      pic: props.publicCover.cid,
      picType: "image/jpeg",
      title: article.title ?? title ?? "",
      w: props.publicCover.w,
      h: props.publicCover.h,
    });
  const heading = (sec: ManuscriptSection) => {
    const label = deck?.publication ? sec.title : chapterLabel(sec, pageName);
    return label ? <h3 tabIndex={sectionRef ? -1 : undefined}>{label}</h3> : null;
  };

  const keyOf = manuscriptKeys();

  const held = (p: ManuscriptPara): { readonly className: string; readonly ref?: (el: HTMLElement | null) => void } =>
    p.t === now && nowRef ? { className: "now", ref: nowRef } : { className: "" };

  const words = (p: ManuscriptPara): ReactNode =>
    linkedRuns(p).map(({ at, href, runs }) => {
      const content = runs.map((r) => (r.bold ? <strong key={r.at}>{r.text}</strong> : <span key={r.at}>{r.text}</span>));
      return href ? (
        <a key={at} href={href}>
          {content}
        </a>
      ) : (
        content
      );
    });
  let firstImage = true;
  function picture(image: PhotoAsset, p?: ManuscriptPara) {
    const caption = p?.text.trim() ?? "";
    const defer = !!p && !firstImage;
    if (p) firstImage = false;
    return (
      <ArticleImage
        key={JSON.stringify([lang, image.pic, image.picType])}
        image={image}
        caption={caption}
        alt={p?.alt?.trim() || caption || image.title}
        photoId={p?.photo ?? p?.cid}
        isCover={!p}
        defer={defer}
        useFile={useFile}
        onReconnect={props.onReconnect}
        t={t}
      />
    );
  }

  const block = (p: ManuscriptPara): ReactNode => {
    switch (p.kind) {
      case "sub":
        return <h4>{words(p)}</h4>;
      case "quote":
        return (
          <blockquote>
            <p {...held(p)}>{words(p)}</p>
            {p.cite ? <cite>{p.cite}</cite> : null}
          </blockquote>
        );
      case "figure": {
        const cleanText = p.text.trim();
        if (!deck) {
          return p.cid && DIRECT_RASL_CID.test(p.cid)
            ? picture({ pic: p.cid, picType: p.mime || "image/jpeg", title: cleanText, w: p.w ?? 0, h: p.h ?? 0 }, p)
            : null;
        }
        if (deck.publication) {
          const image = deck.publication.figures.find((f) => f.slide === p.slide);
          return image ? (
            picture({ pic: image.cid, picType: image.type, title: cleanText, w: image.w, h: image.h }, p)
          ) : cleanText ? (
            <figure>
              <figcaption>{cleanText}</figcaption>
            </figure>
          ) : null;
        }
        const image = photos?.inline.get(p);
        if (image) return picture(image, p);
        return !p.photo && !p.cid && p.slide !== undefined ? (
          <figure>
            <Slide
              d={d}
              i={p.slide - 1}
              label={cleanText || pageName(p.slide)}
              t={t}
              {...(props.retrySlide ? { retry: props.retrySlide } : {})}
              {...(props.slideFailed ? { active: true, failed: true } : {})}
            />
            {cleanText ? <figcaption>{cleanText}</figcaption> : null}
          </figure>
        ) : null;
      }
      case "note":
        return <p className="note">{words(p)}</p>;
      default:
        return <p {...held(p)}>{words(p)}</p>;
    }
  };

  return (
    <article className="ar-ms-text" lang={lang || undefined}>
      {props.heading ?? (title !== undefined ? <h2>{article.title ?? title}</h2> : null)}
      {props.credits}
      {cover ? picture(cover) : null}
      {article.lead ? <p className="lead">{article.lead}</p> : null}
      {article.sections.map((sec, i) => (
        <section
          key={keyOf(`${sec.t}-${sec.slide}-${sec.title}`)}
          ref={sectionRef?.(i)}
          data-chapter={sectionRef ? i : undefined}
          data-t={deck?.publication ? undefined : sec.t}
        >
          {heading(sec)}
          {manuscriptGroups(sec.paragraphs).map((group) => {
            const first = group.items[0];
            if (!first) return null;
            const key = keyOf(`${first.t}-${first.kind ?? "p"}-${first.text.slice(0, 24)}`);
            if (group.kind === "one") return <div key={key}>{block(first)}</div>;
            const rows = group.items.map((p) => (
              <li key={keyOf(`${p.t}-${p.text.slice(0, 24)}`)} {...held(p)}>
                {words(p)}
              </li>
            ));
            return group.kind === "points" ? <ul key={key}>{rows}</ul> : <ol key={key}>{rows}</ol>;
          })}
        </section>
      ))}
    </article>
  );
}

export function OpeningArticle({
  value,
  blocks,
  useFile,
  onReconnect,
  t,
}: Pick<TextProps, "blocks" | "useFile" | "onReconnect" | "t"> & { value: PublicArticle }) {
  return (
    <ManuscriptSheet
      article={value.article}
      publicCover={value.cover}
      onReconnect={onReconnect}
      lang={value.lang}
      title={value.article.title ?? ""}
      blocks={blocks}
      useFile={useFile}
      d={null}
      top={0}
      Slide={() => null}
      pageName={() => ""}
      t={t}
    />
  );
}

function ManuscriptSheet(props: SheetProps): ReactNode {
  return (
    <div className="ar-ms" style={{ "--ms-top": `${props.top + 24}px` } as CSSProperties}>
      <div className="ar-ms-sheet">
        {props.contents}
        <ManuscriptText {...props} />
      </div>
    </div>
  );
}

const sizeOf = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;

export function editionNoticeKey(w: Archive, b: Block, key: string | undefined): string {
  const credit = key === undefined ? undefined : b.articleCredits?.get(key);
  return JSON.stringify([
    w.here?.id,
    w.me,
    b.id,
    key,
    credit?.by,
    credit?.key,
    credit?.file,
    credit?.candidateFiles,
    credit?.pending,
    b.waiting,
  ]);
}

export function EditionNotice({
  children,
  revision = "",
  blockId,
  language,
  load,
  onReconnect,
  alternatives,
  t,
}: {
  readonly children?: ReactNode;
  readonly revision?: string;
  readonly blockId: string;
  readonly language: string | undefined;
  readonly load: ArchiveFace["loadEdition"];
  readonly onReconnect: ArchiveFace["onReconnect"];
  readonly alternatives: boolean;
  readonly t: T;
}): ReactNode {
  const [attempt, setAttempt] = useState(0);
  const [resolved, setResolved] = useState<{ revision: string; result: EditionResult }>();
  useEffect(() => {
    if (!load || language === undefined) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const open = async (retry: boolean): Promise<void> => {
      timer = setTimeout(() => {
        active = false;
        setResolved({ revision, result: "unavailable" });
      }, EDITION_WAIT_MS);
      const state = await load(blockId, language).catch(() => "unavailable" as const);
      if (!active) return;
      clearTimeout(timer);
      if (state === "unavailable" && retry) timer = setTimeout(() => void open(false), 1500);
      else setResolved({ revision, result: state });
    };
    void open(attempt === 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [attempt, blockId, language, load, revision]);

  const result = resolved?.revision === revision ? resolved.result : undefined;
  const state = load && language !== undefined ? result : "missing";
  const retry = useCallback(() => {
    setResolved(undefined);
    setAttempt((n) => n + 1);
  }, []);
  const retriedOnline = useRef(false);
  useEffect(() => {
    if (state !== "unavailable" || retriedOnline.current) return;
    return onReconnect?.(() => {
      retriedOnline.current = true;
      retry();
    });
  }, [state, retry, onReconnect]);
  if (children && (!load || language === undefined || !state || state === "unavailable" || state === "ready")) return children;
  const message = !state
    ? t("Loading…")
    : state === "unavailable"
      ? t("Couldn’t load this edition.")
      : state === "invalid"
        ? t("This edition can’t be read.")
        : state === "forbidden"
          ? t("You don’t have access to this edition.")
          : t("This edition isn’t available.");
  return (
    <div className="ar-ms-wait" role="status">
      <b>{message}</b>
      {state && alternatives ? <p>{t("Choose another language.")}</p> : null}
      {state === "unavailable" || (state === "missing" && load && language !== undefined) ? (
        <button type="button" className="ar-dk-pill" onClick={retry}>
          {t("Try Again")}
        </button>
      ) : null}
    </div>
  );
}

export function ArticleRead({
  linkedLanguage,
  showEdition,
  onEditionChange,
  inChan,
  b,
  w,
  names = { of: (did) => did },
  closed = false,
  title,
  face,
  toast,
  useFile,
  Slide,
  t,
}: {
  readonly b: Block;
  readonly w: Archive;
  readonly inChan?: string;
  readonly title?: string;
  readonly linkedLanguage?: string | null;
  readonly showEdition?: ((edition: { id: string; key: string }) => void) | undefined;
  readonly onEditionChange?: (edition: { readonly draftId: string; readonly articleLang: string } | undefined) => void;
  readonly names?: Names;
  readonly closed?: boolean;
  readonly face: Pick<ArchiveFace, "articleLanguage" | "setCredits" | "openDeck"> &
    Partial<Pick<ArchiveFace, "translateTake" | "saveText" | "missing" | "loadEdition" | "onReconnect" | "readBytes">> & {
      readonly siteOfDid?: ((did: string) => GardenSiteRouteInfo | undefined) | undefined;
    } & TrPref;
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly Slide: SlideView;
  readonly t: T;
}): ReactNode {
  const { articleKey, article: edited } = useReading(undefined, face, b, w.here?.id, linkedLanguage);
  useLayoutEffect(() => {
    showEdition?.({ id: b.id, key: articleKey });
  }, [showEdition, b.id, articleKey]);
  const articleLang = edited.lang;
  const article = edited.manuscripts.get(articleLang);
  const credits = b.articleCredits?.get(articleKey);
  const recap = b.kind === "recap";
  const creator = credits ? credits.creator : b.articleCredits?.size ? undefined : b.creator;
  const speakers = recap ? readerCreators(b.kind, creator) : undefined;
  const selectedEdition = article ? articleKey || "original" : undefined;
  const draftTargetRef = b.ref;

  useEffect(() => {
    onEditionChange?.(selectedEdition ? { draftId: draftTargetRef, articleLang: selectedEdition } : undefined);
  }, [draftTargetRef, selectedEdition, onEditionChange]);

  const f = b.files?.[0];
  const hasSlides = Boolean(
    article?.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && p.slide !== undefined && !p.cid)),
  );
  const fileId = hasSlides ? (f?.file ?? "") : "";
  const fileType = f?.type || "application/octet-stream";
  const [dlOpen, setDlOpen] = useState(false);
  const slideHref = useFile(article && (dlOpen || hasSlides) ? (f?.file ?? "") : "", fileType);
  const [d, setD] = useState<Deck | null>(null);
  const [fail, setFail] = useState<"" | "absent" | "bad">("");
  const [tries, setTries] = useState(0);
  const blockRef = useRef(b);
  blockRef.current = b;
  const failRef = useRef(fail);
  failRef.current = fail;

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry opens the slide file once it arrives on this device
  useEffect(() => {
    let off = false;
    let opened: Deck | null = null;
    setD(null);
    setFail("");
    if (fileId) {
      face.openDeck(blockRef.current).then(
        (dd) => {
          if (off) {
            dd.close();
            return;
          }
          opened = dd;
          setD(dd);
        },
        () => {
          if (off) return;
          (face.missing ? face.missing(fileId, fileType) : Promise.resolve(false)).then(
            (absent) => {
              if (!off) setFail(absent ? "absent" : "bad");
            },
            () => {
              if (!off) setFail("absent");
            },
          );
        },
      );
    }
    return () => {
      off = true;
      opened?.close();
    };
  }, [fileId, fileType, face, tries]);

  useEffect(() => {
    if (slideHref && failRef.current === "absent") setTries((n) => n + 1);
  }, [slideHref]);

  const sectionElRef = useRef<HTMLElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const readRefs = useRef<Map<number, HTMLElement>>(new Map());
  const [barH, setBarH] = useState(0);
  const [readChapter, setReadChapter] = useState(0);
  const [contentsOpen, setContentsOpen] = useState(false);

  useEffect(() => {
    if (!article || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver(
      (xs) => {
        for (const x of xs) {
          const at = x.target instanceof HTMLElement ? Number(x.target.dataset.chapter) : Number.NaN;
          if (x.isIntersecting && Number.isFinite(at)) setReadChapter(at);
        }
      },
      { rootMargin: "-30% 0px -69% 0px" },
    );
    for (const el of readRefs.current.values()) io.observe(el);
    return () => io.disconnect();
  }, [article]);

  const readRef =
    (index: number) =>
    (el: HTMLElement | null): void => {
      if (el) readRefs.current.set(index, el);
      else readRefs.current.delete(index);
    };

  const openChapter = (index: number): void => {
    const section = readRefs.current.get(index);
    if (!section) return;
    setReadChapter(index);
    setContentsOpen(false);
    section.querySelector("h3")?.focus({ preventScroll: true });
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView?.({ behavior: reduce ? "instant" : "smooth", block: "start" });
  };

  const pageName = (n: number) => t("Page {n}", { n });
  const chapters = article?.sections.flatMap((sec, i) => {
    const label = chapterLabel(sec, pageName);
    return label ? [{ sec, i, label }] : [];
  });
  const activeChapter = article?.sections[readChapter] ? readChapter : 0;
  const keyOf = manuscriptKeys();
  const contents =
    chapters && chapters.length > 1 ? (
      <nav className="ar-ms-toc" aria-label={t("Contents")}>
        {chapters.map(({ sec, i, label }) => (
          <button
            key={keyOf(`${sec.t}-${sec.slide}-${sec.title}`)}
            type="button"
            className={i === activeChapter ? "on" : ""}
            aria-current={i === activeChapter ? "true" : undefined}
            onClick={() => openChapter(i)}
          >
            <span dir="auto">{label}</span>
          </button>
        ))}
      </nav>
    ) : null;

  const workTitle = (recap && article?.title) || title || b.title || (b.kind === "article" ? t("Article") : t("Recap"));
  const saveCredits = !closed && !w.closed && b.may.creditArticle?.includes(articleKey) ? face.setCredits : undefined;
  const hasSlideDl = Boolean(article && f);
  const hasHtmlDl = Boolean(article && face.saveText);
  const hasAnyDl = hasHtmlDl || hasSlideDl;
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const [copiedPublicHref, setCopiedPublicHref] = useState<string>("");
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyResetTimer.current !== null) clearTimeout(copyResetTimer.current);
    };
  }, []);

  const basePublicHref = useMemo(
    () =>
      b.kind === "article" && b.state === "open" && !b.private && !b.waiting && !b.pending && !b.publication
        ? publicBlockHrefOf(w, b.id, {
            articleLang: articleKey || "orig",
            blockCodes,
            siteOfDid: face.siteOfDid,
          })
        : "",
    [b, w, articleKey, blockCodes, face.siteOfDid],
  );

  const copyPublicLink = (): void => {
    if (!basePublicHref) return;
    const origin =
      typeof globalThis.location?.origin === "string" && globalThis.location.origin.startsWith("http") ? globalThis.location.origin : "";
    const fullUrl = `${origin}${basePublicHref}`;
    void globalThis.navigator?.clipboard?.writeText?.(fullUrl).then(
      () => {
        setCopiedPublicHref(basePublicHref);
        if (copyResetTimer.current !== null) clearTimeout(copyResetTimer.current);
        copyResetTimer.current = setTimeout(() => setCopiedPublicHref(""), 1800);
      },
      () => undefined,
    );
  };
  const pairedReplay = useMemo(() => {
    const isOpenReplay = (x: Block | undefined): x is Block =>
      Boolean(
        x &&
          !x.supersededBy &&
          x.may.see &&
          x.state === "open" &&
          !x.private &&
          (x.kind === "deck" || (x.kind === "audio" && x.transcribed === true && !x.reel)),
      );
    if (b.pairedReplayId) {
      const direct = w.blocks.get(b.pairedReplayId);
      const resolved = direct?.supersededBy ? w.blocks.get(direct.supersededBy) : direct;
      if (isOpenReplay(resolved)) return resolved;
    }
    if (b.kind !== "recap") return undefined;
    for (const srcId of b.from) {
      const src = w.blocks.get(srcId);
      const resolved = src?.supersededBy ? w.blocks.get(src.supersededBy) : src;
      if (isOpenReplay(resolved)) return resolved;
    }
    for (const candidate of w.blocks.values()) {
      if (!isOpenReplay(candidate)) continue;
      if ((b.deckRef && candidate.ref === b.deckRef) || (b.event && candidate.event === b.event)) {
        return candidate;
      }
    }
    return undefined;
  }, [b.pairedReplayId, b.kind, b.from, b.deckRef, b.event, w.blocks]);
  const replayHref = pairedReplay ? blockHrefOf(w, pairedReplay.id, inChan || undefined, chanCodes, blockCodes) : "";

  const downloadArticle = async (art: Manuscript): Promise<void> => {
    if (!face.saveText) return;
    setDlOpen(false);
    const { inline, cover } = articlePhotos(art, b, w.blocks);
    const pics = new Map<number, string>();
    if (d && !fail) {
      for (const n of new Set(
        art.sections.flatMap((s) => s.paragraphs.map((p) => (!p.cid && !p.photo && !inline.has(p) ? (p.slide ?? 0) : 0))),
      )) {
        if (n <= 0 || n > d.count) continue;
        if (d.kind === "pptx") {
          const rendered = await d.cover(1600, n - 1).catch(() => null);
          if (!rendered) return toast(t("Image unavailable"), true);
          pics.set(n, await dataUrl(rendered));
          continue;
        }
        const canvas = document.createElement("canvas");
        try {
          await d.draw(n - 1, canvas, 1600);
          if (canvas.width > 0) pics.set(n, canvas.toDataURL("image/jpeg", 0.9));
        } catch {
          return toast(t("Image unavailable"), true);
        }
      }
    }
    const photoUrls = new Map<string, string>();
    const encode = async (image: PhotoAsset) => {
      const bytes = await face.readBytes?.(image.pic);
      const type = bytes && probeImageMeta(bytes)?.type;
      return bytes && type ? dataUrl(new Blob([new Uint8Array(bytes)], { type })) : "";
    };
    let coverSrc: string | undefined;
    try {
      if (cover) {
        coverSrc = await encode(cover);
        if (!coverSrc) return toast(t("Image unavailable"), true);
      }
      for (const [p, image] of inline) {
        const src = await encode(image);
        if (!src) return toast(t("Image unavailable"), true);
        const key = p.photo || p.cid;
        if (key) photoUrls.set(key, src);
        else if (p.slide) pics.set(p.slide, src);
      }
    } catch {
      return toast(t("Image unavailable"), true);
    }
    face.saveText(
      articleHtml(workTitle, articleLang, art, pics, photoUrls, coverSrc),
      articleFileName(art.title ?? workTitle),
      "text/html;charset=utf-8",
    );
  };

  const showBar = Boolean(replayHref) || Boolean(basePublicHref) || edited.editions.size > 0 || hasAnyDl;

  useEffect(() => {
    const bar = barRef.current;
    if (!showBar || !bar || typeof ResizeObserver === "undefined") return undefined;
    const fit = (): void => setBarH(Math.ceil(bar.getBoundingClientRect().height));
    const ro = new ResizeObserver(fit);
    ro.observe(bar);
    fit();
    return () => ro.disconnect();
  }, [showBar]);

  return (
    <section ref={sectionElRef} className="ar-dk-read" aria-label={workTitle}>
      {showBar ? (
        <div className="ar-dk-bar ar-ms-bar" ref={barRef}>
          <div className="ar-dk-playrow">
            <div className="ar-dk-acts">
              {contents ? (
                <Popover open={contentsOpen} onOpenChange={setContentsOpen}>
                  <PopoverTrigger asChild>
                    <button type="button" className="ar-dk-ic ar-ms-jump" aria-label={t("Contents")} title={t("Contents")}>
                      <List size={17} aria-hidden="true" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    className="ar-ms-pop"
                    aria-label={t("Contents")}
                    onOpenAutoFocus={(event) => {
                      const current =
                        event.target instanceof HTMLElement ? event.target.querySelector<HTMLButtonElement>('[aria-current="true"]') : null;
                      if (!current) return;
                      event.preventDefault();
                      current.focus();
                    }}
                    onCloseAutoFocus={(event) => {
                      if (sectionElRef.current?.querySelector(".ar-ms-text h3:focus")) event.preventDefault();
                    }}
                  >
                    {contents}
                  </PopoverContent>
                </Popover>
              ) : null}
              {replayHref ? (
                <a className="ar-dk-pill" href={replayHref} aria-label={t("Watch Replay")} title={t("Watch Replay")}>
                  <Play size={13} aria-hidden="true" />
                  <span>{t("Watch Replay")}</span>
                </a>
              ) : null}
              <TranslateBar key={b.id} w={w} block={b} {...edited} translateTake={face.translateTake} toast={toast} t={t} />
              {article && credits && (!recap || saveCredits) ? (
                <MaterialCredits
                  key={`${credits.by}~${credits.key}`}
                  w={w}
                  b={b}
                  value={credits}
                  names={names}
                  t={t}
                  save={saveCredits}
                  articleLanguage={articleKey}
                  editionLabel={articleLang ? endonym(articleLang) : t("Original")}
                />
              ) : null}
              {hasAnyDl ? (
                <Popover open={dlOpen} onOpenChange={setDlOpen}>
                  <PopoverTrigger asChild>
                    <button type="button" className="ar-dk-ic" aria-label={t("Download")} title={t("Download")}>
                      <Download size={15} aria-hidden="true" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="ar-dl-pop" align="end">
                    {article && face.saveText ? (
                      <button type="button" className="ar-dl-item" onClick={() => void downloadArticle(article)}>
                        <FileText size={14} aria-hidden="true" />
                        <span className="ar-dl-lbl">{b.kind === "article" ? t("Download Article") : t("Download Recap")}</span>
                        <span className="ar-dl-sub">{articleLang ? endonym(articleLang) : null}</span>
                      </button>
                    ) : null}
                    {hasSlideDl && f ? (
                      <a
                        className="ar-dl-item"
                        download={f.name || workTitle}
                        href={slideHref}
                        aria-disabled={!slideHref}
                        onClick={() => {
                          if (slideHref) setDlOpen(false);
                        }}
                      >
                        <Layers size={14} aria-hidden="true" />
                        <span className="ar-dl-lbl">{t("Download slides")}</span>
                        {!slideHref ? (
                          <span className="ar-dl-sub">{t("Loading…")}</span>
                        ) : f.size ? (
                          <span className="ar-dl-sub">{sizeOf(f.size)}</span>
                        ) : null}
                      </a>
                    ) : null}
                  </PopoverContent>
                </Popover>
              ) : null}
              {basePublicHref ? (
                <button
                  type="button"
                  className="ar-dk-ic"
                  data-copy-public-link={basePublicHref}
                  aria-label={t("Copy Link")}
                  title={basePublicHref}
                  onClick={copyPublicLink}
                >
                  {copiedPublicHref === basePublicHref ? <Check size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {article ? (
        <ManuscriptSheet
          article={article}
          deck={b}
          blocks={w.blocks}
          useFile={useFile}
          onReconnect={face.onReconnect}
          credits={
            speakers?.length ? (
              <MaterialByline w={w} value={{ creator: speakers }} names={names} t={t} />
            ) : !recap && credits && (credits.creator?.length || credits.creditText) ? (
              <MaterialByline w={w} value={credits} names={names} t={t} />
            ) : null
          }
          title={workTitle}
          lang={articleLang}
          top={barH}
          contents={contents}
          d={fail ? null : d}
          slideFailed={!!fail || !fileId}
          {...(fileId ? { retrySlide: () => setTries((n) => n + 1) } : {})}
          Slide={Slide}
          pageName={pageName}
          sectionRef={readRef}
          t={t}
        />
      ) : (
        <EditionNotice
          key={editionNoticeKey(w, b, articleKey)}
          blockId={b.id}
          language={edited.editions.get(articleLang)}
          load={face.loadEdition}
          onReconnect={face.onReconnect}
          alternatives={edited.editions.size > (edited.editions.has(articleLang) ? 1 : 0)}
          t={t}
        />
      )}
    </section>
  );
}
