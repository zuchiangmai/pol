import { formatMaterialClock } from "@pol/app-kit";
import { type OpenedDeckSlides, openDeckSlides } from "@pol/ui-kit/deck-slides";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Check, ChevronDown, Search, Upload, X } from "lucide-react";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  hasSlidePages,
  isImportableArticleMaterial,
  type MaterialItem,
  type MediaAttachment,
  type MediaOrigin,
  resolvedMaterialWorkKind,
  type TapeQuote,
} from "../model.ts";
import { cleanMaterialDisplayTitle, mediaAttachmentFromItem } from "./article-reference.tsx";
import type { ArticlePreviews } from "./content.ts";
import { resolveSlideAttachment } from "./deck-slides.ts";
import type { PostTranslate } from "./loupe.tsx";
import { useManuscript } from "./manuscript.tsx";
import { formatCreatorSummary, importArticleMaterialLabel } from "./page.tsx";

export type MaterialsDrawerTab = "photos" | "slides" | "videos" | "replays" | "recaps" | "articles" | "audio" | "text";

interface MaterialsDrawerProps {
  readonly open: boolean;
  readonly tab: MaterialsDrawerTab;
  readonly onTabChange: (tab: MaterialsDrawerTab) => void;
  readonly onClose: () => void;
  readonly trayRef?: RefObject<HTMLElement | null>;
  readonly style?: CSSProperties;
  readonly mode?: "default" | "pair" | "replace";
  readonly archiveMaterials: readonly MaterialItem[];
  readonly privateMaterials: readonly MaterialItem[];
  readonly tapeQuotes: Readonly<Record<string, readonly TapeQuote[]>>;
  readonly activeLang?: string;
  readonly articlePreviews?: ArticlePreviews;
  readonly usedRefs?: ReadonlySet<string>;
  readonly importingItemId?: string;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onInsertMedia: (media: MediaAttachment, caption?: string, fromRef?: string) => void;
  readonly onInsertQuote: (text: string, cite?: string, fromRef?: string) => void;
  readonly onInsertText: (text: string, fromRef?: string) => void;
  readonly onImportManuscript: (item: MaterialItem, preferredLang?: string) => void;
  readonly onOpenSource: (item: MaterialItem) => void;
  readonly onTriggerUpload: () => void;
  readonly onSaveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly onLoadQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly onReadMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
}

export function MaterialsDrawer(props: MaterialsDrawerProps): ReactNode {
  const {
    open,
    tab,
    onTabChange,
    onClose,
    trayRef,
    style,
    mode = "default",
    archiveMaterials,
    privateMaterials,
    tapeQuotes,
    activeLang,
    articlePreviews,
    usedRefs,
    importingItemId = "",
    t,
    useFile,
    onRememberUrl,
    onInsertMedia,
    onInsertQuote,
    onInsertText,
    onImportManuscript,
    onOpenSource,
    onTriggerUpload,
    onSaveMedia,
    onLoadQuotes,
    onReadMaterialFile,
  } = props;

  const [inlineSearch, setInlineSearch] = useState("");
  const [inlineLimit, setInlineLimit] = useState(12);
  const [moreOpen, setMoreOpen] = useState(false);
  const [expandedDeckId, setExpandedDeckId] = useState("");
  const [inlineQuotesCache, setInlineQuotesCache] = useState<Readonly<Record<string, readonly TapeQuote[]>>>({});

  useEffect(() => {
    if (!open) setMoreOpen(false);
  }, [open]);

  const allMaterials = useMemo(() => [...archiveMaterials, ...privateMaterials], [archiveMaterials, privateMaterials]);

  const inlineFiltered = useMemo(() => {
    const q = inlineSearch.trim().toLowerCase();
    return allMaterials.filter((m) => {
      const wk = resolvedMaterialWorkKind(m);
      if (tab === "photos" && (isImportableArticleMaterial(m) || hasSlidePages(m) || wk === "replay" || m.kind !== "image")) {
        return false;
      }
      if (tab === "slides" && !hasSlidePages(m)) return false;
      if (tab === "replays" && m.deck === undefined && wk !== "replay") return false;
      if (tab === "videos" && m.kind !== "video") return false;
      if (tab === "recaps" && (m.article === undefined || wk !== "recap")) return false;
      if (tab === "articles" && ((m.article === undefined && m.publication === undefined) || wk !== "article")) return false;
      if (tab === "audio" && m.kind !== "audio") return false;
      if (tab === "text" && wk !== "text" && wk !== "transcript" && wk !== "link" && wk !== "file") return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.excerpt.toLowerCase().includes(q) ||
        Boolean(m.eventTitle?.toLowerCase().includes(q)) ||
        Boolean(m.channelTitle?.toLowerCase().includes(q)) ||
        (m.fullText?.toLowerCase().includes(q) ?? false) ||
        (m.inlineQuotes?.some((qt) => qt.text.toLowerCase().includes(q) || qt.speaker.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [allMaterials, inlineSearch, tab]);

  useEffect(() => {
    if (!open || tab !== "audio") return;
    for (const item of inlineFiltered.slice(0, inlineLimit)) {
      if (tapeQuotes[item.id] || inlineQuotesCache[item.id]) continue;
      void onLoadQuotes(item.id)
        .then((loaded) => {
          setInlineQuotesCache((prev) => ({ ...prev, [item.id]: loaded }));
        })
        .catch(() => {});
    }
  }, [inlineFiltered, inlineLimit, inlineQuotesCache, onLoadQuotes, open, tab, tapeQuotes]);

  if (!open) return null;

  const mainTabs = [
    ["photos", t("Photos")],
    ["replays", t("Replays")],
    ["audio", t("Audio")],
  ] as const;
  const otherTabs = [
    ["recaps", t("Recaps")],
    ["articles", t("Articles")],
    ["slides", t("Slides")],
    ["videos", t("Videos")],
    ["text", t("Text")],
  ] as const;
  const moreTab = otherTabs.find(([id]) => id === tab);

  const selectTab = (next: MaterialsDrawerTab): void => {
    onTabChange(next);
    setMoreOpen(false);
    setInlineLimit(12);
    setExpandedDeckId("");
  };

  return (
    <section
      aria-label={t("Insert")}
      ref={trayRef}
      className="ps-inline-tray"
      style={style}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !moreOpen && !e.defaultPrevented) {
          e.stopPropagation();
          setMoreOpen(false);
          onClose();
        }
      }}
    >
      <div className="ps-inline-tray-nav">
        {mode === "pair" ? (
          <span className="ps-inline-pair-lbl">{t("Choose a second photo to pair side by side")}</span>
        ) : mode === "replace" ? (
          <span className="ps-inline-pair-lbl">{t("Choose a photo to replace this image")}</span>
        ) : (
          <div className="ps-cat-pills">
            {mainTabs.map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                aria-pressed={tab === tabId}
                className={`ps-cat-pill${tab === tabId ? " on" : ""}`}
                onClick={() => selectTab(tabId)}
              >
                {label}
              </button>
            ))}
            <Popover open={moreOpen} onOpenChange={setMoreOpen}>
              <PopoverTrigger asChild>
                <button type="button" className={`ps-tray-more${moreTab ? " on" : ""}`}>
                  {moreTab?.[1] ?? t("More")}
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="ps-insert-options" align="end">
                {otherTabs.map(([id, label]) => (
                  <button type="button" key={id} aria-pressed={tab === id} onClick={() => selectTab(id)}>
                    {label}
                    {tab === id ? <Check size={15} aria-hidden="true" /> : null}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
          </div>
        )}
        <div className="ps-inline-actions">
          <div className="ps-inline-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={inlineSearch}
              onChange={(e) => {
                setInlineSearch(e.target.value);
                setInlineLimit(12);
              }}
              aria-label={t("Search archive…")}
              placeholder={t("Search archive…")}
            />
          </div>
          <button type="button" className="ps-icon-btn" aria-label={t("Upload")} title={t("Upload")} onClick={onTriggerUpload}>
            <Upload size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ps-icon-btn"
            aria-label={t("Close")}
            onClick={() => {
              setMoreOpen(false);
              onClose();
            }}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="ps-inline-tray-body" key={tab}>
        {inlineFiltered.length === 0 ? (
          <div className="ps-empty-note" role="status">
            {t("No matching materials.")}{" "}
            {inlineSearch ? (
              <button type="button" className="ps-mat-btn" onClick={() => setInlineSearch("")}>
                {t("Clear")}
              </button>
            ) : null}
          </div>
        ) : tab === "photos" || tab === "videos" ? (
          <div className="ps-inline-photo-grid">
            {inlineFiltered.slice(0, inlineLimit).map((item) => (
              <InlinePhotoCard
                key={item.id}
                used={usedRefs?.has(item.ref) ?? false}
                item={item}
                t={t}
                useFile={useFile}
                onRememberUrl={onRememberUrl}
                onPick={() => {
                  const media = mediaAttachmentFromItem(item);
                  if (media) onInsertMedia(media, undefined, item.ref);
                }}
              />
            ))}
          </div>
        ) : tab === "slides" || tab === "replays" ? (
          <div className="ps-inline-list">
            {inlineFiltered.slice(0, inlineLimit).map((item) => (
              <InlineDeckPickerRow
                key={item.id}
                item={item}
                expanded={expandedDeckId === item.id}
                t={t}
                useFile={useFile}
                {...(onReadMaterialFile ? { onReadMaterialFile } : {})}
                onSaveMedia={onSaveMedia}
                onToggle={() => setExpandedDeckId((cur) => (cur === item.id ? "" : item.id))}
                onOpenSideBySide={() => onOpenSource(item)}
                onInsertSlide={(media, cap) => onInsertMedia(media, cap, item.ref)}
              />
            ))}
          </div>
        ) : tab === "audio" ? (
          <div className="ps-inline-list">
            {inlineFiltered.slice(0, inlineLimit).map((item) => {
              const qs = tapeQuotes[item.id] ?? inlineQuotesCache[item.id] ?? item.inlineQuotes ?? [];
              const displayTitle = cleanMaterialDisplayTitle(item);
              return (
                <div key={item.id} className="ps-inline-group">
                  <div className="ps-inline-group-head">
                    <strong>{displayTitle}</strong>
                    <button type="button" className="ps-mat-btn" onClick={() => onOpenSource(item)}>
                      {t("Open")}
                    </button>
                  </div>
                  {qs.slice(0, 3).map((q) => {
                    const clock = q.timeLabel || formatMaterialClock(q.timeMs);
                    const cite = [q.speaker, clock].filter(Boolean).join(" · ");
                    return (
                      <div key={`${item.id}-${q.timeMs}-${q.text.slice(0, 12)}`} className="ps-inline-quote-row">
                        <span>“{q.text}”</span>
                        <button
                          type="button"
                          className="ps-mat-btn accent"
                          onClick={() => onInsertQuote(q.text, cite || displayTitle, item.ref)}
                        >
                          {t("Quote")}
                        </button>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ) : tab === "recaps" || tab === "articles" ? (
          <div className="ps-inline-list">
            {inlineFiltered.slice(0, inlineLimit).map((item) => (
              <InlineManuscript
                key={item.id}
                item={item}
                {...(activeLang ? { activeLang } : {})}
                {...(articlePreviews ? { articlePreviews } : {})}
                t={t}
                importingId={importingItemId}
                onOpen={() => onOpenSource(item)}
                onInsert={(lang) => onImportManuscript(item, lang)}
              />
            ))}
          </div>
        ) : (
          <div className="ps-inline-list">
            {inlineFiltered.slice(0, inlineLimit).map((item) => {
              const displayTitle = cleanMaterialDisplayTitle(item);
              const body = (item.excerpt || item.fullText || item.title).trim();
              return (
                <div key={item.id} className="ps-inline-quote-row">
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: 13 }}>{displayTitle}</strong>
                    <span style={{ fontSize: 12.5, color: "var(--ps-ink-2)" }}>{body.slice(0, 120)}</span>
                  </div>
                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                    <button type="button" className="ps-mat-btn" onClick={() => onOpenSource(item)}>
                      {t("Open")}
                    </button>
                    <button
                      type="button"
                      className="ps-mat-btn accent"
                      onClick={() => onInsertText(item.url ? `${displayTitle}\n${item.url}` : body, item.ref)}
                    >
                      {t("Insert")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {inlineFiltered.length > inlineLimit ? (
          <button type="button" className="ps-mat-btn ps-load-more" onClick={() => setInlineLimit((n) => n + 12)}>
            {t("Show More")}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function InlineManuscript({
  item,
  activeLang,
  articlePreviews,
  t,
  importingId,
  onOpen,
  onInsert,
}: {
  readonly item: MaterialItem;
  readonly activeLang?: string;
  readonly articlePreviews?: ArticlePreviews;
  readonly t: PostTranslate;
  readonly importingId: string;
  readonly onOpen: () => void;
  readonly onInsert: (lang?: string) => void;
}): ReactNode {
  const { preferredLang, resolvedEdition, selector } = useManuscript(item, t, activeLang);
  const candidatePreview = resolvedEdition && articlePreviews?.get(resolvedEdition.cid);
  const matchedPreview = candidatePreview && (!preferredLang || candidatePreview.lang === preferredLang) ? candidatePreview : undefined;
  const title = matchedPreview?.title?.trim() || cleanMaterialDisplayTitle(item);
  const credit = formatCreatorSummary(item, t);
  return (
    <div className="ps-inline-work">
      <button className="ps-inline-work-title" type="button" onClick={onOpen}>
        <strong>{title}</strong>
        {credit ? <span>{credit}</span> : null}
      </button>
      {selector}
      <button type="button" className="ps-mat-btn accent" disabled={Boolean(importingId)} onClick={() => onInsert(preferredLang)}>
        {importingId === item.id ? t("Importing…") : importArticleMaterialLabel(item, t)}
      </button>
    </div>
  );
}

function InlinePhotoCard(props: {
  readonly used: boolean;
  readonly item: MaterialItem;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onPick: () => void;
}): ReactNode {
  const { item, used, t, useFile, onRememberUrl, onPick } = props;
  const cid = item.posterCid ?? item.cid ?? item.fileCid ?? "";
  const mime = item.posterMime ?? item.mime ?? item.fileMime ?? "image/jpeg";
  const url = useFile(cid, mime);
  const title = cleanMaterialDisplayTitle(item);

  useEffect(() => {
    if (cid && url) onRememberUrl(cid, mime, url);
  }, [cid, mime, onRememberUrl, url]);

  return (
    <button
      type="button"
      className="ps-inline-photo"
      disabled={!item.cid && !item.fileCid}
      onClick={onPick}
      title={t("Insert")}
      aria-label={`${t("Insert")} · ${title}${used ? ` · ${t("Used")}` : ""}`}
    >
      {used ? <span className="ps-contact-used">{t("Used")}</span> : null}
      <div className="ps-inline-photo-box">{url ? <img src={url} alt={title} /> : <span>{title.slice(0, 16)}</span>}</div>
      <span className="ps-inline-photo-lbl">{title}</span>
    </button>
  );
}

function InlineDeckPickerRow(props: {
  readonly item: MaterialItem;
  readonly expanded: boolean;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onReadMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly onSaveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly onToggle: () => void;
  readonly onOpenSideBySide: () => void;
  readonly onInsertSlide: (media: MediaAttachment, caption: string) => void;
}): ReactNode {
  const { item, expanded, t, useFile, onReadMaterialFile, onSaveMedia, onToggle, onOpenSideBySide, onInsertSlide } = props;
  const [opened, setOpened] = useState<OpenedDeckSlides>();
  const [busyPage, setBusyPage] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [offset, setOffset] = useState(0);
  const live = useRef(false);
  const files = useMemo(
    () => item.deck?.files ?? (item.article?.slides ? [item.article.slides] : []),
    [item.article?.slides, item.deck?.files],
  );
  const images = useMemo(() => files.filter((f) => f.type.toLowerCase().startsWith("image/")), [files]);
  const totalPages = opened?.count || images.length || item.deck?.pages || item.article?.pages || 0;
  const title = cleanMaterialDisplayTitle(item);
  const size = 6;
  const first = Math.max(0, Math.min(offset, Math.floor((totalPages - 1) / size) * size));
  const end = Math.min(totalPages, first + size);
  const read = useRef(onReadMaterialFile);
  read.current = onReadMaterialFile;
  useEffect(() => {
    live.current = expanded;
    setOpened(undefined);
    setFailed(false);
    setLoading(false);
    if (!expanded) return;
    if (attempt > 0) setOffset(0);
    let cancelled = false;
    let active: OpenedDeckSlides | undefined;
    const f = files[0];
    if (f && !f.type.toLowerCase().startsWith("image/") && read.current) {
      setLoading(true);
      void read
        .current(f.cid)
        .then(async (bytes) => {
          if (!bytes || cancelled) return;
          active = await openDeckSlides(bytes, f.type);
          if (cancelled) active?.close();
          else setOpened(active);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      live.current = false;
      cancelled = true;
      active?.close();
    };
  }, [expanded, files, attempt]);
  const pickSlide = async (page: number) => {
    if (busyPage) return;
    setBusyPage(page);
    setFailed(false);
    try {
      const media = await resolveSlideAttachment(item, page, opened, images[page - 1], onSaveMedia);
      if (!live.current) return;
      if (!media) {
        setFailed(true);
        return;
      }
      onInsertSlide(media, `${title} · P${page}`);
    } catch {
      setFailed(true);
    } finally {
      setBusyPage(0);
    }
  };
  return (
    <div className="ps-inline-group">
      <div className="ps-inline-group-head">
        <button
          type="button"
          className="ps-inline-deck-btn"
          disabled={busyPage !== 0}
          aria-expanded={expanded}
          onClick={files.length ? onToggle : onOpenSideBySide}
        >
          {files.length ? <ChevronDown size={16} aria-hidden="true" /> : null}
          <strong>{title}</strong>
          {totalPages ? <span>{t("{n} slides", { n: totalPages })}</span> : null}
        </button>
        <button type="button" className="ps-mat-btn" onClick={onOpenSideBySide}>
          {t("Open")}
        </button>
      </div>
      {expanded ? (
        loading ? (
          <div role="status" className="ps-empty-note">
            {t("Loading image…")}
          </div>
        ) : !opened && !images.length ? (
          <div className="ps-slide-error" role="status">
            {t("Slide unavailable.")}{" "}
            <button type="button" className="ps-mat-btn" onClick={() => setAttempt((v) => v + 1)}>
              {t("Retry")}
            </button>
          </div>
        ) : (
          <>
            <div className="ps-inline-deck-grid" aria-busy={busyPage !== 0}>
              {Array.from({ length: end - first }, (_, i) => first + i + 1).map((page) => (
                <InlineSlide
                  key={page}
                  page={page}
                  slides={opened}
                  image={images[page - 1]}
                  useFile={useFile}
                  busyPage={busyPage}
                  onInsert={() => void pickSlide(page)}
                  t={t}
                />
              ))}
            </div>
            {failed ? (
              <div role="alert" className="ps-slide-error">
                {t("Couldn’t finish. Try again.")}
              </div>
            ) : null}
            {totalPages > size ? (
              <div className="ps-inline-pages">
                <button type="button" className="ps-mat-btn" disabled={first === 0 || !!busyPage} onClick={() => setOffset(first - size)}>
                  {t("Previous")}
                </button>
                <span role="status">
                  {first + 1}–{end} / {totalPages}
                </span>
                <button type="button" className="ps-mat-btn" disabled={end === totalPages || !!busyPage} onClick={() => setOffset(end)}>
                  {t("Next")}
                </button>
              </div>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}

function InlineSlide({
  page,
  slides,
  image,
  useFile,
  busyPage,
  onInsert,
  t,
}: {
  readonly page: number;
  readonly slides: OpenedDeckSlides | undefined;
  readonly image: { readonly cid: string; readonly type: string } | undefined;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly busyPage: number;
  readonly onInsert: () => void;
  readonly t: PostTranslate;
}): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [missing, setMissing] = useState(false);
  const url = useFile(image?.cid ?? "", image?.type ?? "image/jpeg");
  useEffect(() => {
    setMissing(false);
    let ignored = false;
    if (slides && canvas.current)
      void slides.drawToCanvas(page, canvas.current, 360).catch(() => {
        if (!ignored) setMissing(true);
      });
    return () => {
      ignored = true;
    };
  }, [page, slides]);
  const available = Boolean(slides || url) && !missing;
  return (
    <button
      type="button"
      className="ps-inline-slide"
      aria-label={`${t("Insert Slide")} · ${page}`}
      disabled={!available || !!busyPage}
      onClick={onInsert}
    >
      <span className="ps-slide-thumb">{slides ? <canvas ref={canvas} /> : url ? <img src={url} alt="" /> : null}</span>
      <span>{busyPage === page ? t("Loading image…") : available ? t("Slide {n}", { n: page }) : t("Slide unavailable.")}</span>
    </button>
  );
}
