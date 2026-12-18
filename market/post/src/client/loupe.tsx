import { buildDeckChapters, type DeckChapter, formatMaterialClock, isDeckMaterial } from "@pol/app-kit";
import { type OpenedDeckSlides, openDeckSlides } from "@pol/ui-kit/deck-slides";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type DeckSlideAttachment,
  type DraftFormat,
  hasStructuredChapters,
  type InsTheme,
  type MaterialItem,
  type MediaAttachment,
  type MediaOrigin,
  type PostDeckChapter,
  type TapeQuote,
} from "../model.ts";
import { formatVideoDuration } from "../video.ts";
import { extractDeckAssetsForDraft } from "./deck-slides.ts";
import { useManuscript } from "./manuscript.tsx";
import { formatCreatorSummary, materialKindBadgeLabel } from "./page.tsx";

export type PostTranslate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

function keyedStrings(list: readonly string[]): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const counts = new Map<string, number>();
  return list.map((text) => {
    const n = (counts.get(text) ?? 0) + 1;
    counts.set(text, n);
    return { key: `${text.slice(0, 32)}::${n}`, text };
  });
}

interface SourceLoupeProps {
  readonly item: MaterialItem;
  readonly allPhotos: readonly MaterialItem[];
  readonly quotes: readonly TapeQuote[];
  readonly insTheme: InsTheme;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onClose: () => void;
  readonly onSelectItem: (next: MaterialItem) => void;
  readonly onLoadQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly onLoadDeckChapters?: (itemId: string, preferredLang?: string) => Promise<readonly PostDeckChapter[]>;
  readonly onReadMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly onSaveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly onInsertText: (text: string, fromRef?: string) => void;
  readonly onInsertQuote?: (text: string, cite?: string, fromRef?: string) => void;
  readonly onInsertMedia: (media: MediaAttachment, caption?: string) => void;
  readonly onPinSideReader?: (item: MaterialItem) => void;
  readonly onConvertPublication: (item: MaterialItem) => void;
  readonly onConvertDeck: (input: {
    readonly item: MaterialItem;
    readonly format: DraftFormat;
    readonly preferredLang?: string;
    readonly chapters: readonly DeckChapter[];
    readonly slides: readonly DeckSlideAttachment[];
    readonly slideTexts: Readonly<Record<number, string>>;
  }) => Promise<void>;
  readonly onOpenCrop: (item: MaterialItem) => void;
  readonly onMakeQuoteCard: (quote: TapeQuote, item: MaterialItem) => Promise<void>;
  readonly onSplitNoteToThread: (item: MaterialItem) => Promise<void>;
}

interface SelectionPopoverState {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

export function SourceLoupe(props: SourceLoupeProps): ReactNode {
  const {
    item,
    allPhotos,
    quotes,
    t,
    useFile,
    onClose,
    onSelectItem,
    onLoadQuotes,
    onLoadDeckChapters,
    onReadMaterialFile,
    onSaveMedia,
    onInsertText,
    onInsertQuote,
    onInsertMedia,
    onPinSideReader,
    onConvertPublication,
    onConvertDeck,
    onOpenCrop,
    onMakeQuoteCard,
    onSplitNoteToThread,
  } = props;

  const maskRef = useRef<HTMLDivElement>(null);
  const deckCanvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const isStructured = hasStructuredChapters(item);
  const hasSlides = isDeckMaterial(item) || Boolean(item.article?.slides) || (item.article?.pages ?? 0) > 0;

  const [slidePage, setSlidePage] = useState(1);
  const { preferredLang, selector } = useManuscript(item, t);
  const [chapters, setChapters] = useState<readonly PostDeckChapter[]>([]);
  const textRef = isStructured ? (chapters[0]?.articleRef ?? item.ref) : item.ref;
  const [loadingDeck, setLoadingDeck] = useState(false);
  const [converting, setConverting] = useState(false);
  const [openedDeck, setOpenedDeck] = useState<OpenedDeckSlides | undefined>(undefined);
  const [clippedCount, setClippedCount] = useState(0);
  const [audioQuery, setAudioQuery] = useState("");
  const [highlightsOnly, setHighlightsOnly] = useState(false);
  const [fetchedQuotes, setFetchedQuotes] = useState<readonly TapeQuote[]>([]);
  const [videoAspect, setVideoAspect] = useState<"16:9" | "9:16">("16:9");
  const [showCaptions, setShowCaptions] = useState(true);
  const [selPop, setSelPop] = useState<SelectionPopoverState | null>(null);

  const deckImageFiles = useMemo(
    () => (item.deck?.files ?? []).filter((f) => f.type.toLowerCase().startsWith("image/")),
    [item.deck?.files],
  );
  const activeSlideImage = deckImageFiles[slidePage - 1];
  const coverCid = activeSlideImage?.cid ?? item.posterCid ?? item.cid ?? item.article?.cover?.cid ?? "";
  const coverMime = activeSlideImage?.type ?? item.posterMime ?? item.mime ?? item.article?.cover?.type ?? "image/jpeg";
  const coverUrl = useFile(coverCid, coverMime);
  const primaryMediaCid = item.fileCid ?? item.cid ?? "";
  const primaryMediaMime = item.fileMime ?? item.mime ?? "application/octet-stream";
  const primaryMediaUrl = useFile(primaryMediaCid, primaryMediaMime);

  const itemRef = useRef(item);
  itemRef.current = item;
  const loadDeckChaptersRef = useRef(onLoadDeckChapters);
  loadDeckChaptersRef.current = onLoadDeckChapters;
  const readMaterialFileRef = useRef(onReadMaterialFile);
  readMaterialFileRef.current = onReadMaterialFile;

  useEffect(() => {
    maskRef.current?.focus();
  }, []);

  const [prevItemId, setPrevItemId] = useState(item.id);
  if (item.id !== prevItemId) {
    setPrevItemId(item.id);
    setSlidePage(1);
    setSelPop(null);
    setClippedCount(0);
    setFetchedQuotes([]);
  }

  useEffect(() => {
    if (item.kind !== "audio" || quotes.length > 0) return;
    let cancelled = false;
    void onLoadQuotes(item.id)
      .then((loaded) => {
        if (!cancelled) setFetchedQuotes(loaded);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item.id, item.kind, onLoadQuotes, quotes.length]);

  useEffect(() => {
    const activeItemId = item.id;
    if (!isStructured || !activeItemId) {
      setOpenedDeck(undefined);
      setChapters([]);
      setLoadingDeck(false);
      return;
    }
    const currentItem = itemRef.current;
    let cancelled = false;
    let activeSlides: OpenedDeckSlides | undefined;
    setOpenedDeck(undefined);
    setLoadingDeck(true);

    const buildFallback = (slides?: OpenedDeckSlides): readonly DeckChapter[] =>
      buildDeckChapters({
        title: currentItem.title,
        ...(currentItem.excerpt ? { about: currentItem.excerpt } : {}),
        pages: slides?.count ?? currentItem.deck?.pages ?? currentItem.article?.pages ?? Math.max(1, currentItem.deck?.files.length ?? 1),
        ...(currentItem.deck?.flips ? { flips: currentItem.deck.flips } : {}),
        ...(currentItem.deck?.flipEnd !== undefined ? { flipEnd: currentItem.deck.flipEnd } : {}),
        ...(slides && slides.slideTexts.size > 0 ? { slideTexts: slides.slideTexts } : {}),
      });

    const loadAll = async (): Promise<void> => {
      let remoteChapters: readonly PostDeckChapter[] = [];
      try {
        if (loadDeckChaptersRef.current) {
          remoteChapters = await loadDeckChaptersRef.current(activeItemId, preferredLang).catch(() => []);
        }
        if (!cancelled) {
          setChapters(remoteChapters.length > 0 ? remoteChapters : buildFallback());
        }
      } finally {
        if (!cancelled) setLoadingDeck(false);
      }

      const firstFile = currentItem.deck?.files?.[0] ?? currentItem.article?.slides;
      if (!firstFile || firstFile.type.toLowerCase().startsWith("image/") || !readMaterialFileRef.current) {
        return;
      }
      const bytes = await readMaterialFileRef.current(firstFile.cid).catch(() => undefined);
      if (!bytes || cancelled) return;
      activeSlides = await openDeckSlides(bytes, firstFile.type, { extractText: true });
      if (cancelled) {
        activeSlides?.close();
        return;
      }
      if (activeSlides) {
        setOpenedDeck(activeSlides);
        if (!remoteChapters[0]?.articleRef && remoteChapters.length <= 1 && activeSlides.slideTexts.size > 1) {
          setChapters(buildFallback(activeSlides));
        }
      }
    };

    void loadAll();
    return () => {
      cancelled = true;
      activeSlides?.close();
    };
  }, [isStructured, item.id, preferredLang]);

  const totalPages = Math.max(1, openedDeck?.count ?? item.deck?.pages ?? item.article?.pages ?? Math.max(1, deckImageFiles.length));

  useEffect(() => {
    if (!hasSlides || !openedDeck || !deckCanvasRef.current) return;
    void openedDeck.drawToCanvas(slidePage, deckCanvasRef.current, 960).catch(() => {});
  }, [hasSlides, openedDeck, slidePage]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (hasSlides) {
      if (e.key === "ArrowLeft") setSlidePage((p) => Math.max(1, p - 1));
      if (e.key === "ArrowRight") setSlidePage((p) => Math.min(totalPages, p + 1));
    }
  };

  const handleReaderMouseUp = (e: MouseEvent<HTMLDivElement>): void => {
    if (typeof window === "undefined" || typeof window.getSelection !== "function") return;
    const sel = window.getSelection();
    const picked = sel?.toString().trim() ?? "";
    if (picked.length < 4) {
      setSelPop(null);
      return;
    }
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : undefined;
    const rect = range?.getBoundingClientRect();
    setSelPop({
      text: picked.slice(0, 1200),
      x: rect && rect.width > 0 ? rect.left + rect.width / 2 : e.clientX,
      y: rect && rect.height > 0 ? Math.max(48, rect.top) : Math.max(48, e.clientY - 12),
    });
  };

  const clipText = (txt: string): void => {
    const clean = txt.trim();
    if (!clean) return;
    onInsertText(clean, textRef);
    setClippedCount((c) => c + 1);
    setSelPop(null);
  };

  const clipQuote = (txt: string, cite?: string): void => {
    const clean = txt.trim();
    if (!clean) return;
    if (onInsertQuote) {
      onInsertQuote(clean, cite ?? item.title, textRef);
    } else {
      onInsertText(cite ? `「${clean}」 — ${cite}` : `「${clean}」`, textRef);
    }
    setClippedCount((c) => c + 1);
    setSelPop(null);
  };

  const handleInsertCurrentSlide = async (): Promise<void> => {
    setConverting(true);
    try {
      if (openedDeck) {
        const rendered = await openedDeck.renderSlideJpeg(slidePage, 1600);
        if (rendered) {
          const media = await onSaveMedia(rendered.bytes, "image/jpeg", `${item.title} — ${t("Slide {n}", { n: slidePage })}`, {
            origin: item.source === "private" ? "pod" : "archive",
            fromRef: item.ref,
            width: rendered.width,
            height: rendered.height,
          });
          onInsertMedia(media, `${item.title} · P${slidePage}`);
          setClippedCount((c) => c + 1);
          return;
        }
      }
      if (coverCid) {
        onInsertMedia(
          {
            cid: coverCid,
            mime: coverMime,
            alt: `${item.title} — P${slidePage}`,
            origin: item.source === "private" ? "pod" : "archive",
            fromRef: item.ref,
          },
          `${item.title} · P${slidePage}`,
        );
        setClippedCount((c) => c + 1);
      }
    } finally {
      setConverting(false);
    }
  };

  const handleDeckConversion = async (format: DraftFormat): Promise<void> => {
    setConverting(true);
    try {
      const extracted = await extractDeckAssetsForDraft({
        item,
        format,
        preloadedChapters: chapters,
        ...(openedDeck ? { openedDeck } : {}),
        ...(onLoadDeckChapters ? { loadDeckChapters: onLoadDeckChapters } : {}),
        ...(onReadMaterialFile ? { readMaterialFile: onReadMaterialFile } : {}),
        saveMedia: onSaveMedia,
      });
      await onConvertDeck({
        item,
        format,
        ...(preferredLang ? { preferredLang } : {}),
        chapters: extracted.chapters,
        slides: extracted.slides,
        slideTexts: extracted.slideTexts,
      });
      onClose();
    } finally {
      setConverting(false);
    }
  };

  const handleCaptureVideoCover = async (): Promise<void> => {
    const vid = videoRef.current;
    if (!primaryMediaCid) return;
    let posterCid = item.posterCid;
    let posterMime = item.posterMime;
    if (vid && vid.videoWidth > 0 && vid.videoHeight > 0 && typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        typeof canvas.toBlob === "function" ? canvas.toBlob((b) => resolve(b), "image/jpeg", 0.9) : resolve(null),
      );
      if (blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const savedPoster = await onSaveMedia(bytes, "image/jpeg", `${item.title} cover`, {
          origin: "local",
          fromRef: item.ref,
        });
        posterCid = savedPoster.cid;
        posterMime = savedPoster.mime;
      }
    }
    onInsertMedia({
      cid: primaryMediaCid,
      mime: primaryMediaMime || "video/mp4",
      alt: item.title,
      origin: item.source === "private" ? "pod" : "archive",
      fromRef: item.ref,
      ...(posterCid ? { posterCid, ...(posterMime ? { posterMime } : {}) } : {}),
      ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
      ...(item.width !== undefined ? { width: item.width } : {}),
      ...(item.height !== undefined ? { height: item.height } : {}),
      ...(item.size !== undefined ? { size: item.size } : {}),
    });
    onClose();
  };

  const filteredQuotes = useMemo(() => {
    const base = quotes.length > 0 ? quotes : fetchedQuotes.length > 0 ? fetchedQuotes : (item.inlineQuotes ?? []);
    const q = audioQuery.trim().toLowerCase();
    return base.filter((entry) => {
      if (highlightsOnly && !entry.marked) return false;
      if (!q) return true;
      return entry.text.toLowerCase().includes(q) || entry.speaker.toLowerCase().includes(q);
    });
  }, [audioQuery, fetchedQuotes, highlightsOnly, item.inlineQuotes, quotes]);

  const photoIndex = allPhotos.findIndex((p) => p.id === item.id);
  const noteParagraphs = useMemo(() => {
    const raw = (item.fullText ?? item.excerpt ?? "").trim();
    if (!raw) return [];
    return raw
      .split(/\n{2,}|\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [item.excerpt, item.fullText]);

  return (
    <div
      ref={maskRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      className="ps-loupe-mask"
      onKeyDown={handleKeyDown}
      onMouseUp={handleReaderMouseUp}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {selPop ? (
        <div
          className="ps-sel-pop"
          style={{ left: `${Math.round(selPop.x)}px`, top: `${Math.round(selPop.y)}px`, display: "inline-flex", gap: 6 }}
        >
          {onInsertQuote ? (
            <button type="button" className="ps-mat-btn" onClick={() => clipQuote(selPop.text, item.title)}>
              {t("Quote")}
            </button>
          ) : null}
          <button type="button" className="ps-mat-btn accent" onClick={() => clipText(selPop.text)}>
            {t("+ Clip to Draft")}
          </button>
        </div>
      ) : null}

      <div
        className={`ps-loupe-box${!hasSlides && (item.kind === "text" || item.kind === "link" || item.kind === "audio") ? " medium" : ""}`}
      >
        <div className="ps-loupe-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span className={`ps-kind-tag${isStructured ? " deck" : ""}`}>{materialKindBadgeLabel(item, t)}</span>
            <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.title}</strong>
            {formatCreatorSummary(item, t) ? (
              <span style={{ fontSize: 12, color: "var(--ps-ink-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {formatCreatorSummary(item, t)}
              </span>
            ) : null}
            {clippedCount > 0 ? <span className="ps-tag-used">{t("Clipped {n}", { n: clippedCount })}</span> : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {onPinSideReader ? (
              <button
                type="button"
                className="ps-ghost-btn"
                onClick={() => {
                  onPinSideReader(item);
                  onClose();
                }}
              >
                {t("Side Reader")}
              </button>
            ) : null}
            <button type="button" className="ps-ghost-btn" onClick={onClose}>
              {t("Done")}
            </button>
          </div>
        </div>

        <div className="ps-loupe-scroll">
          {isStructured && hasSlides ? (
            <div className="ps-loupe-split">
              <div className="ps-loupe-stage">
                <div className="ps-loupe-frame">
                  {openedDeck ? (
                    <canvas ref={deckCanvasRef} />
                  ) : coverUrl ? (
                    <img src={coverUrl} alt={item.title} />
                  ) : (
                    <div style={{ padding: 24, textAlign: "center" }}>
                      <strong>{item.title}</strong>
                      <div style={{ fontSize: 13, marginTop: 6 }}>{t("Slide {n} of {total}", { n: slidePage, total: totalPages })}</div>
                    </div>
                  )}
                  <span className="ps-time-pill">
                    {slidePage} / {totalPages}
                  </span>
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="ps-ghost-btn"
                      disabled={slidePage <= 1}
                      onClick={() => setSlidePage((p) => Math.max(1, p - 1))}
                    >
                      ‹ {t("Previous")}
                    </button>
                    <button
                      type="button"
                      className="ps-ghost-btn"
                      disabled={slidePage >= totalPages}
                      onClick={() => setSlidePage((p) => Math.min(totalPages, p + 1))}
                    >
                      {t("Next")} ›
                    </button>
                  </div>
                  <button
                    type="button"
                    className="ps-ghost-btn accent"
                    disabled={converting}
                    onClick={() => void handleInsertCurrentSlide()}
                  >
                    + {t("Insert Slide")}
                  </button>
                </div>

                <div className="ps-film-strip">
                  {Array.from({ length: Math.min(totalPages, 24) }, (_, idx) => idx + 1).map((p) => (
                    <button key={p} type="button" className={`ps-film-btn${p === slidePage ? " on" : ""}`} onClick={() => setSlidePage(p)}>
                      P{p}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ps-loupe-reader">
                {selector}
                {loadingDeck ? (
                  <p style={{ fontSize: 13 }}>{t("Loading chapters…")}</p>
                ) : (
                  chapters.map((ch) => {
                    const synced = ch.slide === slidePage;
                    const firstP = (ch.paragraphs[0] ?? "").trim().toLowerCase();
                    const cleanH = ch.heading.trim();
                    const showHeading =
                      cleanH.length > 0 &&
                      cleanH.toLowerCase() !== item.title.trim().toLowerCase() &&
                      !/^slide\s+\d+$/i.test(cleanH) &&
                      !firstP.startsWith(cleanH.toLowerCase());
                    return (
                      <div key={`${ch.index}-${ch.slide}`} className={`ps-chapter-blk${synced ? " synced" : ""}`}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                          <button
                            type="button"
                            className="ps-mat-btn"
                            style={{ fontFamily: "var(--ps-mono)" }}
                            onClick={() => setSlidePage(Math.min(totalPages, Math.max(1, ch.slide)))}
                          >
                            P{ch.slide} · {ch.timeLabel}
                          </button>
                          <div style={{ display: "flex", gap: 4 }}>
                            {onInsertQuote ? (
                              <button
                                type="button"
                                className="ps-mat-btn"
                                onClick={() =>
                                  clipQuote(
                                    ch.quote || [...(showHeading ? [cleanH] : []), ...ch.paragraphs].filter(Boolean).join("\n\n"),
                                    `${item.title} · P${ch.slide}`,
                                  )
                                }
                              >
                                {t("Quote")}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="ps-mat-btn"
                              onClick={() => clipText([...(showHeading ? [cleanH] : []), ...ch.paragraphs].filter(Boolean).join("\n\n"))}
                            >
                              + {t("Clip")}
                            </button>
                          </div>
                        </div>
                        {showHeading ? <div style={{ fontWeight: 650, fontSize: 14.5, marginBottom: 6 }}>{cleanH}</div> : null}
                        {keyedStrings(ch.paragraphs).map((entry) => (
                          <p key={entry.key} style={{ margin: "0 0 8px", fontSize: 13.5, lineHeight: 1.62 }}>
                            {entry.text}
                          </p>
                        ))}
                        {ch.quote ? (
                          <blockquote
                            style={{
                              margin: "6px 0 0",
                              paddingLeft: 10,
                              borderLeft: "2px solid var(--ps-accent)",
                              fontSize: 13,
                              color: "var(--ps-ink-2)",
                            }}
                          >
                            {ch.quote}
                          </blockquote>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : isStructured ? (
            <div className="ps-loupe-reader">
              {selector}
              <h2 style={{ fontFamily: "var(--ps-serif)", margin: "0 0 12px", fontSize: 22 }}>{item.title}</h2>
              {loadingDeck ? (
                <p style={{ fontSize: 13 }}>{t("Loading chapters…")}</p>
              ) : (
                chapters.map((ch) => {
                  const firstP = (ch.paragraphs[0] ?? "").trim().toLowerCase();
                  const cleanH = ch.heading.trim();
                  const showHeading =
                    cleanH.length > 0 &&
                    cleanH.toLowerCase() !== item.title.trim().toLowerCase() &&
                    !/^slide\s+\d+$/i.test(cleanH) &&
                    !firstP.startsWith(cleanH.toLowerCase());
                  return (
                    <div key={`${ch.index}-${ch.slide}`} className="ps-chapter-blk">
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                        {showHeading ? <div style={{ fontWeight: 650, fontSize: 14.5 }}>{cleanH}</div> : <span />}
                        <div style={{ display: "flex", gap: 4 }}>
                          {onInsertQuote ? (
                            <button
                              type="button"
                              className="ps-mat-btn"
                              onClick={() =>
                                clipQuote(
                                  ch.quote || [...(showHeading ? [cleanH] : []), ...ch.paragraphs].filter(Boolean).join("\n\n"),
                                  item.title,
                                )
                              }
                            >
                              {t("Quote")}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="ps-mat-btn"
                            onClick={() => clipText([...(showHeading ? [cleanH] : []), ...ch.paragraphs].filter(Boolean).join("\n\n"))}
                          >
                            + {t("Clip")}
                          </button>
                        </div>
                      </div>
                      {keyedStrings(ch.paragraphs).map((entry) => (
                        <p key={entry.key} style={{ margin: "0 0 8px", fontSize: 13.5, lineHeight: 1.62 }}>
                          {entry.text}
                        </p>
                      ))}
                      {ch.quote ? (
                        <blockquote
                          style={{
                            margin: "6px 0 0",
                            paddingLeft: 10,
                            borderLeft: "2px solid var(--ps-accent)",
                            fontSize: 13,
                            color: "var(--ps-ink-2)",
                          }}
                        >
                          {ch.quote}
                        </blockquote>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          ) : item.kind === "video" ? (
            <div className="ps-loupe-split">
              <div className="ps-loupe-stage">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div className="ps-mode-group">
                    <button
                      type="button"
                      className={`ps-mode-pill${videoAspect === "16:9" ? " on" : ""}`}
                      onClick={() => setVideoAspect("16:9")}
                    >
                      16:9
                    </button>
                    <button
                      type="button"
                      className={`ps-mode-pill${videoAspect === "9:16" ? " on" : ""}`}
                      onClick={() => setVideoAspect("9:16")}
                    >
                      9:16 Reels
                    </button>
                  </div>
                  <button type="button" className="ps-ghost-btn" onClick={() => setShowCaptions((v) => !v)}>
                    {showCaptions ? t("Hide Subtitles") : t("Subtitles")}
                  </button>
                </div>

                <div className={`ps-loupe-frame${videoAspect === "9:16" ? " reels" : ""}`}>
                  {primaryMediaUrl ? (
                    <video ref={videoRef} src={primaryMediaUrl} poster={coverUrl} controls playsInline>
                      <track kind="captions" />
                    </video>
                  ) : coverUrl ? (
                    <img src={coverUrl} alt={item.title} />
                  ) : (
                    <span>{item.title}</span>
                  )}
                  {item.durationMs ? <span className="ps-time-pill">{formatVideoDuration(item.durationMs)}</span> : null}
                </div>
                {showCaptions && item.excerpt ? (
                  <div style={{ fontSize: 12.5, color: "var(--ps-ink-2)", textAlign: "center" }}>{item.excerpt.slice(0, 96)}</div>
                ) : null}
              </div>

              <div className="ps-loupe-reader">
                <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>{item.title}</h3>
                {item.eventTitle ? (
                  <div style={{ fontSize: 12.5, color: "var(--ps-ink-2)", marginBottom: 10 }}>{item.eventTitle}</div>
                ) : null}
                <p style={{ fontSize: 14, lineHeight: 1.65 }}>{item.fullText || item.excerpt || item.title}</p>
                {item.excerpt ? (
                  <button type="button" className="ps-mat-btn" onClick={() => clipText(item.excerpt)}>
                    + {t("Clip Caption")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : item.kind === "audio" ? (
            <div>
              <div
                style={{
                  padding: "12px 18px",
                  background: "var(--ps-pane)",
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 10,
                  alignItems: "center",
                }}
              >
                <span style={{ fontFamily: "var(--ps-mono)", fontSize: 12 }}>
                  {item.tapeDurationMs ? formatMaterialClock(item.tapeDurationMs) : "00:00"}
                </span>
                <input
                  type="search"
                  className="ps-filter-select"
                  value={audioQuery}
                  onChange={(e) => setAudioQuery(e.target.value)}
                  placeholder={t("Filter transcript…")}
                />
                <button type="button" className={`ps-cat-pill${highlightsOnly ? " on" : ""}`} onClick={() => setHighlightsOnly((v) => !v)}>
                  {t("Highlights")}
                </button>
              </div>
              <div style={{ padding: "12px 18px 28px" }}>
                {filteredQuotes.length === 0 ? (
                  <p style={{ fontSize: 13.5, color: "var(--ps-ink-2)" }}>{item.excerpt || t("No transcript segments yet.")}</p>
                ) : (
                  filteredQuotes.map((q) => (
                    <div
                      key={`${q.timeMs}-${q.speaker}-${q.text.slice(0, 20)}`}
                      className="ps-chapter-blk"
                      style={{ display: "grid", gridTemplateColumns: "54px minmax(0, 1fr) auto", gap: 12, alignItems: "start" }}
                    >
                      <span style={{ fontFamily: "var(--ps-mono)", fontSize: 11.5, color: "var(--ps-ink-2)" }}>{q.timeLabel}</span>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 620, marginBottom: 2 }}>{q.speaker}</div>
                        <div style={{ fontSize: 14, lineHeight: 1.58 }}>{q.text}</div>
                      </div>
                      <div style={{ display: "flex", gap: 4 }}>
                        {onInsertQuote ? (
                          <button type="button" className="ps-mat-btn" onClick={() => clipQuote(q.text, `${q.speaker} · ${q.timeLabel}`)}>
                            {t("Quote")}
                          </button>
                        ) : null}
                        <button type="button" className="ps-mat-btn" onClick={() => clipText(`「${q.text}」 — ${q.speaker}`)}>
                          + {t("Clip")}
                        </button>
                        <button type="button" className="ps-mat-btn" onClick={() => void onMakeQuoteCard(q, item)}>
                          {t("Quote Card")}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : item.kind === "image" ? (
            <div style={{ padding: 20 }}>
              <div className="ps-loupe-frame">
                {primaryMediaUrl || coverUrl ? <img src={primaryMediaUrl ?? coverUrl} alt={item.title} /> : <span>{item.title}</span>}
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12, gap: 8 }}>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="ps-ghost-btn"
                    disabled={photoIndex <= 0}
                    onClick={() => {
                      const prev = allPhotos[photoIndex - 1];
                      if (prev) onSelectItem(prev);
                    }}
                  >
                    ‹ {t("Previous")}
                  </button>
                  <button
                    type="button"
                    className="ps-ghost-btn"
                    disabled={photoIndex < 0 || photoIndex >= allPhotos.length - 1}
                    onClick={() => {
                      const next = allPhotos[photoIndex + 1];
                      if (next) onSelectItem(next);
                    }}
                  >
                    {t("Next")} ›
                  </button>
                </div>
                <button
                  type="button"
                  className="ps-ghost-btn accent"
                  onClick={() => {
                    onClose();
                    onOpenCrop(item);
                  }}
                >
                  {t("Crop")}
                </button>
              </div>
            </div>
          ) : (
            <div className="ps-loupe-reader">
              <h2 style={{ fontFamily: "var(--ps-serif)", margin: "0 0 12px", fontSize: 22 }}>{item.title}</h2>
              {item.url ? <p style={{ fontSize: 13, color: "var(--ps-accent)", wordBreak: "break-all" }}>{item.url}</p> : null}
              {keyedStrings(noteParagraphs).map((entry) => (
                <div
                  key={entry.key}
                  className="ps-chapter-blk"
                  style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "start" }}
                >
                  <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.7, flex: 1 }}>{entry.text}</p>
                  <button type="button" className="ps-mat-btn" onClick={() => clipText(entry.text)}>
                    + {t("Clip")}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="ps-loupe-foot">
          <span style={{ fontSize: 12, color: "var(--ps-ink-2)" }}>
            {item.eventTitle ?? item.channelTitle ?? t("Click outside or press Esc to return")}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {isStructured ? (
              <>
                <button
                  type="button"
                  className="ps-ghost-btn accent"
                  disabled={converting}
                  onClick={() => void handleDeckConversion("short")}
                >
                  {t("To Thread")}
                </button>
                <button type="button" className="ps-primary-cta" disabled={converting} onClick={() => void handleDeckConversion("article")}>
                  {converting ? t("Converting…") : t("To Article")}
                </button>
              </>
            ) : item.publication ? (
              <button
                type="button"
                className="ps-primary-cta"
                onClick={() => {
                  onConvertPublication(item);
                  onClose();
                }}
              >
                {t("To Article")}
              </button>
            ) : isStructured ? (
              <div className="ps-loupe-reader">
                {selector}
                <h2 style={{ fontFamily: "var(--ps-serif)", margin: "0 0 12px", fontSize: 22 }}>{item.title}</h2>
                {loadingDeck ? (
                  <p style={{ fontSize: 13 }}>{t("Loading chapters…")}</p>
                ) : (
                  chapters.map((ch) => {
                    const firstP = (ch.paragraphs[0] ?? "").trim().toLowerCase();
                    const cleanH = ch.heading.trim();
                    const showHeading =
                      cleanH.length > 0 &&
                      cleanH.toLowerCase() !== item.title.trim().toLowerCase() &&
                      !/^slide\s+\d+$/i.test(cleanH) &&
                      !firstP.startsWith(cleanH.toLowerCase());
                    return (
                      <div key={`${ch.index}-${ch.slide}`} className="ps-chapter-blk">
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                          {showHeading ? <div style={{ fontWeight: 650, fontSize: 14.5 }}>{cleanH}</div> : <span />}
                          <div style={{ display: "flex", gap: 4 }}>
                            {onInsertQuote ? (
                              <button
                                type="button"
                                className="ps-mat-btn"
                                onClick={() =>
                                  clipQuote(
                                    ch.quote || [...(showHeading ? [cleanH] : []), ...ch.paragraphs].filter(Boolean).join("\n\n"),
                                    item.title,
                                  )
                                }
                              >
                                {t("Quote")}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="ps-mat-btn"
                              onClick={() => clipText([...(showHeading ? [cleanH] : []), ...ch.paragraphs].filter(Boolean).join("\n\n"))}
                            >
                              + {t("Clip")}
                            </button>
                          </div>
                        </div>
                        {keyedStrings(ch.paragraphs).map((entry) => (
                          <p key={entry.key} style={{ margin: "0 0 8px", fontSize: 13.5, lineHeight: 1.62 }}>
                            {entry.text}
                          </p>
                        ))}
                        {ch.quote ? (
                          <blockquote
                            style={{
                              margin: "6px 0 0",
                              paddingLeft: 10,
                              borderLeft: "2px solid var(--ps-accent)",
                              fontSize: 13,
                              color: "var(--ps-ink-2)",
                            }}
                          >
                            {ch.quote}
                          </blockquote>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            ) : item.kind === "video" ? (
              <button type="button" className="ps-primary-cta" onClick={() => void handleCaptureVideoCover()}>
                {t("Insert Video")}
              </button>
            ) : item.kind === "image" ? (
              <button
                type="button"
                className="ps-primary-cta"
                onClick={() => {
                  if (primaryMediaCid || coverCid) {
                    onInsertMedia(
                      {
                        cid: primaryMediaCid || coverCid,
                        mime: primaryMediaMime || coverMime || "image/jpeg",
                        alt: item.title,
                        origin: item.source === "private" ? "pod" : "archive",
                        fromRef: item.ref,
                      },
                      item.title,
                    );
                  }
                  onClose();
                }}
              >
                {t("Insert Photo")}
              </button>
            ) : (
              <>
                {(item.fullText?.length ?? 0) > 160 ? (
                  <button
                    type="button"
                    className="ps-ghost-btn accent"
                    onClick={() => {
                      void onSplitNoteToThread(item);
                      onClose();
                    }}
                  >
                    {t("To Thread")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ps-primary-cta"
                  onClick={() => {
                    clipText(item.url ? `${item.title}\n${item.url}` : item.fullText || item.excerpt || item.title);
                    onClose();
                  }}
                >
                  {t("Insert All")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
