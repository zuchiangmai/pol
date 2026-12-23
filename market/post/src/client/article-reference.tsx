import { buildDeckChapters, type DeckChapter, formatMaterialClock } from "@pol/app-kit";
import { type OpenedDeckSlides, openDeckSlides } from "@pol/ui-kit/deck-slides";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { ArrowLeft, Check, Copy, Link2, Maximize2, PanelLeftClose, Plus, Search, SlidersHorizontal, Star, Upload, X } from "lucide-react";
import { type DragEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type DeckSlideAttachment,
  type DraftFormat,
  hasSlidePages,
  isImportableArticleMaterial,
  type MaterialItem,
  type MediaAttachment,
  type MediaOrigin,
  type PostDeckChapter,
  type PostDraft,
  resolvedMaterialWorkKind,
  type TapeQuote,
} from "../model.ts";
import type { ArticlePreviews } from "./content.ts";
import { extractDeckAssetsForDraft, resolveSlideAttachment } from "./deck-slides.ts";
import type { PostTranslate } from "./loupe.tsx";
import { useManuscript } from "./manuscript.tsx";
import {
  draftBadgeLabel,
  formatCreatorSummary,
  importArticleMaterialLabel,
  materialKindBadgeLabel,
  type ShelfPane,
  type SourceCategory,
} from "./page.tsx";

export const DRAG_MATERIAL_MIME = "application/x-pol-article-item";

type DraggedArchivePayload =
  | { readonly kind: "media"; readonly media: MediaAttachment; readonly caption?: string }
  | { readonly kind: "quote"; readonly text: string; readonly cite?: string; readonly fromRef?: string }
  | { readonly kind: "text"; readonly text: string; readonly fromRef?: string };

function encodeDragPayload(e: DragEvent<HTMLElement>, payload: DraggedArchivePayload): void {
  e.dataTransfer.effectAllowed = "copy";
  e.dataTransfer.setData(DRAG_MATERIAL_MIME, JSON.stringify(payload));
  if (payload.kind === "quote" || payload.kind === "text") {
    e.dataTransfer.setData("text/plain", payload.text);
  }
}

export function decodeDragPayload(dt: DataTransfer | null): DraggedArchivePayload | undefined {
  if (!dt) return undefined;
  const raw = dt.getData(DRAG_MATERIAL_MIME);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as DraggedArchivePayload;
    if (parsed && typeof parsed === "object" && "kind" in parsed) return parsed;
  } catch {}
  return undefined;
}

function keyedLines(list: readonly string[]): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const counts = new Map<string, number>();
  return list.map((text) => {
    const n = (counts.get(text) ?? 0) + 1;
    counts.set(text, n);
    return { key: `${text.slice(0, 28)}::${n}`, text };
  });
}

function formatDurationShort(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function isCameraFilename(raw: string): boolean {
  return /^(IMG|DSC|PXL|MOV|VID|MVI|Screenshot|CleanShot)[-_ ]?\d+/i.test(raw.trim());
}

export function cleanMaterialDisplayTitle(item: MaterialItem): string {
  const raw = item.title.trim();
  const contextTitle = (item.eventTitle || item.channelTitle || "").trim();
  if (isCameraFilename(raw) && contextTitle) return contextTitle;
  return raw;
}

export function mediaAttachmentFromItem(item: MaterialItem): MediaAttachment | undefined {
  const cid = item.cid ?? item.fileCid;
  if (!cid) return undefined;
  return {
    cid,
    mime: item.mime ?? item.fileMime ?? (item.kind === "video" ? "video/mp4" : "image/jpeg"),
    alt: cleanMaterialDisplayTitle(item),
    origin: item.source === "private" ? "pod" : "archive",
    fromRef: item.ref,
    ...(item.posterCid ? { posterCid: item.posterCid, ...(item.posterMime ? { posterMime: item.posterMime } : {}) } : {}),
    ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
    ...(item.width !== undefined ? { width: item.width } : {}),
    ...(item.height !== undefined ? { height: item.height } : {}),
    ...(item.size !== undefined ? { size: item.size } : {}),
  };
}

interface ChannelSummary {
  readonly id: string;
  readonly title: string;
}

interface ArticleSideArchiveProps {
  readonly shelfPane: ShelfPane;
  readonly sourceCat: SourceCategory;
  readonly sourcePool: "archive" | "private";
  readonly query: string;
  readonly eventFilter: string;
  readonly topicFilter: string;
  readonly eventChannels: readonly ChannelSummary[];
  readonly topicChannels: readonly ChannelSummary[];
  readonly totalMaterialsCount: number;
  readonly allMaterials?: readonly MaterialItem[];
  readonly filteredMaterials: readonly MaterialItem[];
  readonly unscheduledDrafts: readonly PostDraft[];
  readonly activeDraftId: string;
  readonly activeLang?: string;
  readonly articlePreviews?: ArticlePreviews;
  readonly usedRefs: ReadonlySet<string>;
  readonly tapeQuotes: Readonly<Record<string, readonly TapeQuote[]>>;
  readonly focusedItem: MaterialItem | null;
  readonly autoCredit?: boolean;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCloseSidebar: () => void;
  readonly onSetShelfPane: (pane: ShelfPane) => void;
  readonly onSetQuery: (q: string) => void;
  readonly onSetSourceCat: (cat: SourceCategory) => void;
  readonly onSetSourcePool: (pool: "archive" | "private") => void;
  readonly onSetEventFilter: (ev: string) => void;
  readonly onSetTopicFilter: (tp: string) => void;
  readonly onToggleAutoCredit?: (next: boolean) => void;
  readonly onSelectDraft: (id: string) => void;
  readonly onNewDraft: () => void;
  readonly onDeleteDraft: (id: string) => void;
  readonly onTogglePinDraft?: (id: string) => void;
  readonly onDuplicateDraft?: (id: string) => void;
  readonly onCopyDraftLink?: (id: string) => void;
  readonly onTriggerUpload: () => void;
  readonly onFocusItem: (item: MaterialItem | null) => void;
  readonly onOpenLoupe: (item: MaterialItem) => void;
  readonly onQuickInsertItem?: (item: MaterialItem, preferredLang?: string) => void;
  readonly onBatchMergeItems?: (items: readonly MaterialItem[]) => void;
  readonly onBatchSplitItems?: (items: readonly MaterialItem[]) => void;
  readonly onInsertText: (text: string, fromRef?: string) => void;
  readonly onInsertQuote: (text: string, cite?: string, fromRef?: string) => void;
  readonly onInsertMedia: (media: MediaAttachment, caption?: string) => void;
  readonly onOpenCropMaterial: (item: MaterialItem) => void;
  readonly onMakeQuoteCard: (quote: TapeQuote, item: MaterialItem) => Promise<void>;
  readonly onLoadQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly onLoadDeckChapters?: (itemId: string, preferredLang?: string) => Promise<readonly PostDeckChapter[]>;
  readonly onReadMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly onSaveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly onConvertDeck: (input: {
    readonly item: MaterialItem;
    readonly format: DraftFormat;
    readonly preferredLang?: string;
    readonly chapters: readonly DeckChapter[];
    readonly slides: readonly DeckSlideAttachment[];
    readonly slideTexts: Readonly<Record<number, string>>;
  }) => Promise<void>;
}

interface ReaderSelectionState {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

export function ArticleSideArchive(props: ArticleSideArchiveProps): ReactNode {
  const {
    shelfPane,
    sourceCat,
    sourcePool,
    query,
    eventFilter,
    topicFilter,
    eventChannels,
    topicChannels,
    totalMaterialsCount,
    allMaterials,
    filteredMaterials,
    unscheduledDrafts,
    activeDraftId,
    activeLang,
    articlePreviews,
    usedRefs,
    tapeQuotes,
    focusedItem,
    autoCredit = false,
    t,
    useFile,
    onRememberUrl,
    onCloseSidebar,
    onSetShelfPane,
    onSetQuery,
    onSetSourceCat,
    onSetSourcePool,
    onSetEventFilter,
    onSetTopicFilter,
    onToggleAutoCredit,
    onSelectDraft,
    onNewDraft,
    onDeleteDraft,
    onTogglePinDraft,
    onDuplicateDraft,
    onCopyDraftLink,
    onTriggerUpload,
    onFocusItem,
    onOpenLoupe,
    onQuickInsertItem,
    onBatchMergeItems,
    onBatchSplitItems,
    onInsertText,
    onInsertQuote,
    onInsertMedia,
    onOpenCropMaterial,
    onMakeQuoteCard,
    onLoadQuotes,
    onLoadDeckChapters,
    onReadMaterialFile,
    onSaveMedia,
    onConvertDeck,
  } = props;

  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const toggleSelectId = (id: string): void => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectedBatchItems = useMemo(() => filteredMaterials.filter((m) => selectedIds.includes(m.id)), [filteredMaterials, selectedIds]);

  const visibleDrafts = useMemo(
    () => (pinnedOnly ? unscheduledDrafts.filter((d) => d.pinned) : unscheduledDrafts),
    [pinnedOnly, unscheduledDrafts],
  );

  if (focusedItem && shelfPane === "sources") {
    return (
      <aside className="ps-ed-side">
        <SideReferenceReader
          item={focusedItem}
          {...(allMaterials ? { allMaterials } : {})}
          {...(activeLang ? { activeLang } : {})}
          quotes={tapeQuotes[focusedItem.id] ?? []}
          t={t}
          useFile={useFile}
          onRememberUrl={onRememberUrl}
          onBack={() => onFocusItem(null)}
          onExpandModal={() => onOpenLoupe(focusedItem)}
          onCloseSidebar={onCloseSidebar}
          onInsertText={onInsertText}
          onInsertQuote={onInsertQuote}
          onInsertMedia={onInsertMedia}
          onOpenCropMaterial={onOpenCropMaterial}
          onMakeQuoteCard={onMakeQuoteCard}
          onLoadQuotes={onLoadQuotes}
          {...(onLoadDeckChapters ? { onLoadDeckChapters } : {})}
          {...(onReadMaterialFile ? { onReadMaterialFile } : {})}
          onSaveMedia={onSaveMedia}
          onConvertDeck={onConvertDeck}
        />
      </aside>
    );
  }

  const filterCount = (sourcePool === "private" ? 1 : 0) + (eventFilter ? 1 : 0) + (topicFilter ? 1 : 0);

  return (
    <aside className="ps-ed-side">
      <div className="ps-shelf-top">
        <div className="ps-shelf-head">
          <div className="ps-shelf-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={shelfPane === "sources"}
              className={`ps-seg-btn${shelfPane === "sources" ? " on" : ""}`}
              onClick={() => onSetShelfPane("sources")}
            >
              {t("Sources")} ({totalMaterialsCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={shelfPane === "drafts"}
              className={`ps-seg-btn${shelfPane === "drafts" ? " on" : ""}`}
              onClick={() => onSetShelfPane("drafts")}
            >
              {t("Drafts")} ({unscheduledDrafts.length})
            </button>
          </div>

          <button type="button" className="ps-icon-btn" title={t("Upload")} aria-label={t("Upload")} onClick={onTriggerUpload}>
            <Upload size={14} aria-hidden="true" />
          </button>
          <button type="button" className="ps-icon-btn" title={t("New Draft")} aria-label={t("New Draft")} onClick={onNewDraft}>
            <Plus size={15} aria-hidden="true" />
          </button>
          <button type="button" className="ps-icon-btn" title={t("Hide Archive")} aria-label={t("Hide Archive")} onClick={onCloseSidebar}>
            <PanelLeftClose size={14} aria-hidden="true" />
          </button>
        </div>

        {shelfPane === "sources" ? (
          <>
            <div className="ps-search-bar">
              <div className="ps-search-row">
                <Search size={13.5} className="ps-search-ic" aria-hidden="true" />
                <input
                  type="search"
                  className="ps-search-input"
                  value={query}
                  onChange={(e) => onSetQuery(e.target.value)}
                  aria-label={t("Search archive…")}
                  placeholder={t("Search archive…")}
                />
                {query ? (
                  <button type="button" className="ps-search-clear" aria-label={t("Clear")} onClick={() => onSetQuery("")}>
                    <X size={12.5} aria-hidden="true" />
                  </button>
                ) : null}
              </div>

              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className={`ps-filter-btn${filterCount > 0 ? " on" : ""}`}
                    aria-label={t("Filter")}
                    title={t("Filter")}
                  >
                    <SlidersHorizontal size={13.5} aria-hidden="true" />
                    {filterCount > 0 ? <span className="ps-filter-badge">{filterCount}</span> : null}
                  </button>
                </PopoverTrigger>
                <PopoverContent className="ps-filter-pop" align="end">
                  <div className="ps-filter-sec">
                    <div className="ps-filter-lbl">{t("Source space")}</div>
                    <button
                      type="button"
                      className={`ps-filter-opt${sourcePool === "archive" ? " on" : ""}`}
                      onClick={() => onSetSourcePool("archive")}
                    >
                      <span>{t("City Archive")}</span>
                      {sourcePool === "archive" ? <Check size={13} aria-hidden="true" /> : null}
                    </button>
                    <button
                      type="button"
                      className={`ps-filter-opt${sourcePool === "private" ? " on" : ""}`}
                      onClick={() => onSetSourcePool("private")}
                    >
                      <span>{t("My Private")}</span>
                      {sourcePool === "private" ? <Check size={13} aria-hidden="true" /> : null}
                    </button>
                  </div>

                  {eventChannels.length > 0 ? (
                    <div className="ps-filter-sec">
                      <div className="ps-filter-lbl">{t("Events")}</div>
                      <button
                        type="button"
                        className={`ps-filter-opt${eventFilter === "" ? " on" : ""}`}
                        onClick={() => onSetEventFilter("")}
                      >
                        <span>{t("All Events")}</span>
                        {eventFilter === "" ? <Check size={13} aria-hidden="true" /> : null}
                      </button>
                      {eventChannels.slice(0, 12).map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          className={`ps-filter-opt${eventFilter === ev.id ? " on" : ""}`}
                          onClick={() => onSetEventFilter(ev.id)}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ev.title}</span>
                          {eventFilter === ev.id ? <Check size={13} aria-hidden="true" /> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {topicChannels.length > 0 ? (
                    <div className="ps-filter-sec">
                      <div className="ps-filter-lbl">{t("Collections")}</div>
                      <button
                        type="button"
                        className={`ps-filter-opt${topicFilter === "" ? " on" : ""}`}
                        onClick={() => onSetTopicFilter("")}
                      >
                        <span>{t("All Collections")}</span>
                        {topicFilter === "" ? <Check size={13} aria-hidden="true" /> : null}
                      </button>
                      {topicChannels.slice(0, 12).map((tp) => (
                        <button
                          key={tp.id}
                          type="button"
                          className={`ps-filter-opt${topicFilter === tp.id ? " on" : ""}`}
                          onClick={() => onSetTopicFilter(tp.id)}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tp.title}</span>
                          {topicFilter === tp.id ? <Check size={13} aria-hidden="true" /> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {onToggleAutoCredit ? (
                    <div className="ps-filter-sec">
                      <div className="ps-filter-lbl">{t("Attribution")}</div>
                      <button
                        type="button"
                        className={`ps-filter-opt${autoCredit ? " on" : ""}`}
                        onClick={() => onToggleAutoCredit(!autoCredit)}
                      >
                        <span>{t("Credit author on Archive quotes")}</span>
                        {autoCredit ? <Check size={13} aria-hidden="true" /> : null}
                      </button>
                    </div>
                  ) : null}

                  {filterCount > 0 ? (
                    <button
                      type="button"
                      className="ps-ghost-btn"
                      onClick={() => {
                        onSetSourcePool("archive");
                        onSetEventFilter("");
                        onSetTopicFilter("");
                      }}
                    >
                      {t("Reset")}
                    </button>
                  ) : null}
                </PopoverContent>
              </Popover>
            </div>

            <div className="ps-cat-pills">
              {(
                [
                  ["all", t("All")],
                  ["image", t("Photos")],
                  ["deck", t("Slides")],
                  ["replay", t("Replays")],
                  ["recap", t("Recaps")],
                  ["article", t("Articles")],
                  ["audio", t("Audio")],
                  ["video", t("Videos")],
                  ["text", t("Text")],
                ] as const
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  className={`ps-cat-pill ui-mp-chip${sourceCat === cat ? " on" : ""}`}
                  aria-pressed={sourceCat === cat}
                  onClick={() => onSetSourceCat(cat)}
                >
                  {label}
                </button>
              ))}
              {onBatchMergeItems || onBatchSplitItems ? (
                <button
                  type="button"
                  className={`ps-cat-pill ui-mp-chip${batchMode ? " on" : ""}`}
                  style={{ marginLeft: "auto" }}
                  onClick={() => {
                    setBatchMode((v) => !v);
                    setSelectedIds([]);
                  }}
                >
                  {batchMode ? t("Cancel") : t("Select")}
                </button>
              ) : null}
            </div>
          </>
        ) : unscheduledDrafts.some((d) => d.pinned) ? (
          <div className="ps-cat-pills" style={{ marginTop: 8 }}>
            <button type="button" className={`ps-cat-pill ui-mp-chip${!pinnedOnly ? " on" : ""}`} onClick={() => setPinnedOnly(false)}>
              {t("All")} ({unscheduledDrafts.length})
            </button>
            <button type="button" className={`ps-cat-pill ui-mp-chip${pinnedOnly ? " on" : ""}`} onClick={() => setPinnedOnly(true)}>
              ★ {t("Pinned")} ({unscheduledDrafts.filter((d) => d.pinned).length})
            </button>
          </div>
        ) : null}
      </div>

      {batchMode && selectedBatchItems.length > 0 ? (
        <div className="ps-batch-bar">
          <span>{t("{n} selected", { n: selectedBatchItems.length })}</span>
          <div style={{ display: "flex", gap: 6 }}>
            {onBatchMergeItems ? (
              <button
                type="button"
                className="ps-mat-btn accent"
                onClick={() => {
                  onBatchMergeItems(selectedBatchItems);
                  setSelectedIds([]);
                  setBatchMode(false);
                }}
              >
                {t("Merge")}
              </button>
            ) : null}
            {onBatchSplitItems && !selectedBatchItems.some((m) => m.workKind === "recap" || resolvedMaterialWorkKind(m) === "recap") ? (
              <button
                type="button"
                className="ps-mat-btn"
                onClick={() => {
                  onBatchSplitItems(selectedBatchItems);
                  setSelectedIds([]);
                  setBatchMode(false);
                }}
              >
                {t("To Thread")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="ps-shelf-scroll">
        {shelfPane === "sources" ? (
          filteredMaterials.length === 0 ? (
            <div className="ps-empty-note">{t("No matching materials.")}</div>
          ) : sourceCat === "image" && !batchMode ? (
            <div className="ps-contact-grid">
              {filteredMaterials.map((item) => (
                <ContactPhotoTile
                  key={item.id}
                  item={item}
                  used={usedRefs.has(item.ref)}
                  t={t}
                  useFile={useFile}
                  onRememberUrl={onRememberUrl}
                  onInsert={() => {
                    const media = mediaAttachmentFromItem(item);
                    if (media) onInsertMedia(media);
                  }}
                  onInspect={() => onOpenLoupe(item)}
                />
              ))}
            </div>
          ) : (
            filteredMaterials.map((item) => (
              <ArticleSourceCard
                key={item.id}
                item={item}
                {...(activeLang ? { activeLang } : {})}
                {...(articlePreviews ? { articlePreviews } : {})}
                used={usedRefs.has(item.ref)}
                batchMode={batchMode}
                selected={selectedIds.includes(item.id)}
                t={t}
                useFile={useFile}
                onRememberUrl={onRememberUrl}
                onOpenReader={() => (batchMode ? toggleSelectId(item.id) : sourceCat === "deck" ? onFocusItem(item) : onOpenLoupe(item))}
                onQuickInsert={(preferredLang) => {
                  if (batchMode) {
                    toggleSelectId(item.id);
                    return;
                  }
                  if (sourceCat === "deck") {
                    onFocusItem(item);
                    return;
                  }
                  if (onQuickInsertItem) {
                    onQuickInsertItem(item, preferredLang);
                    return;
                  }
                  if (
                    isImportableArticleMaterial(item) ||
                    hasSlidePages(item) ||
                    resolvedMaterialWorkKind(item) === "replay" ||
                    item.kind === "audio"
                  ) {
                    onOpenLoupe(item);
                    return;
                  }
                  if (item.kind === "image" || item.kind === "video") {
                    const media = mediaAttachmentFromItem(item);
                    if (media) onInsertMedia(media);
                    return;
                  }
                  const snippet = (item.excerpt || item.fullText || item.title).trim();
                  if (snippet) onInsertText(item.url ? `${item.title}\n${item.url}` : snippet, item.ref);
                }}
              />
            ))
          )
        ) : (
          visibleDrafts.map((d) => {
            const summary =
              d.format === "article" ? d.title || d.lead || t("Untitled Article") : d.segments[0]?.text.trim() || t("Untitled Draft");
            return (
              <div key={d.id} className="ps-draft-wrap" style={{ position: "relative" }}>
                <button type="button" className={`ps-draft-item${activeDraftId === d.id ? " on" : ""}`} onClick={() => onSelectDraft(d.id)}>
                  <div className="ps-row-meta">
                    <span className="ps-kind-tag">{draftBadgeLabel(d, t)}</span>
                    {d.pinned ? <span>★</span> : null}
                    {d.tag ? <span className="ps-tag-used">#{d.tag}</span> : null}
                  </div>
                  <div className="ps-row-title">{summary.slice(0, 80)}</div>
                </button>
                <div className="ps-draft-actions">
                  {onTogglePinDraft ? (
                    <button
                      type="button"
                      className={`ps-icon-mini${d.pinned ? " on" : ""}`}
                      title={d.pinned ? t("Unpin") : t("Pin")}
                      aria-label={d.pinned ? t("Unpin") : t("Pin")}
                      onClick={() => onTogglePinDraft(d.id)}
                    >
                      <Star size={12} aria-hidden="true" />
                    </button>
                  ) : null}
                  {onDuplicateDraft ? (
                    <button
                      type="button"
                      className="ps-icon-mini"
                      title={t("Duplicate")}
                      aria-label={t("Duplicate")}
                      onClick={() => onDuplicateDraft(d.id)}
                    >
                      <Copy size={12} aria-hidden="true" />
                    </button>
                  ) : null}
                  {onCopyDraftLink ? (
                    <button
                      type="button"
                      className="ps-icon-mini"
                      title={t("Copy Link")}
                      aria-label={t("Copy Link")}
                      onClick={() => onCopyDraftLink(d.id)}
                    >
                      <Link2 size={12} aria-hidden="true" />
                    </button>
                  ) : null}
                  {unscheduledDrafts.length > 1 ? (
                    <button
                      type="button"
                      className="ps-icon-mini danger"
                      title={t("Delete")}
                      aria-label={t("Delete")}
                      onClick={() => onDeleteDraft(d.id)}
                    >
                      <X size={12.5} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

function ContactPhotoTile(props: {
  readonly item: MaterialItem;
  readonly used: boolean;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onInsert: () => void;
  readonly onInspect: () => void;
}): ReactNode {
  const { item, used, t, useFile, onRememberUrl, onInsert, onInspect } = props;
  const cid = item.posterCid ?? item.cid ?? item.fileCid ?? "";
  const mime = item.posterMime ?? item.mime ?? item.fileMime ?? "image/jpeg";
  const url = useFile(cid, mime);
  const title = cleanMaterialDisplayTitle(item);
  const media = useMemo(() => mediaAttachmentFromItem(item), [item]);

  useEffect(() => {
    if (cid && url) onRememberUrl(cid, mime, url);
  }, [cid, mime, onRememberUrl, url]);

  return (
    <div className="ps-contact-tile">
      <button
        type="button"
        className="ps-contact-thumb"
        draggable={Boolean(media)}
        onDragStart={(e) => {
          if (media) encodeDragPayload(e, { kind: "media", media });
        }}
        onClick={onInspect}
        title={title}
      >
        {url ? <img src={url} alt={title} /> : <span className="ps-contact-fallback">{title.slice(0, 24)}</span>}
        {used ? <span className="ps-contact-used">{t("Used")}</span> : null}
      </button>
      <div className="ps-contact-foot">
        <button type="button" className="ps-contact-name" onClick={onInspect}>
          {title}
        </button>
        <button type="button" className="ps-contact-ins" aria-label={`${t("Insert")} · ${title}`} disabled={!media} onClick={onInsert}>
          {t("Insert")}
        </button>
      </div>
    </div>
  );
}

function ArticleSourceCard(props: {
  readonly item: MaterialItem;
  readonly activeLang?: string;
  readonly articlePreviews?: ArticlePreviews;
  readonly used: boolean;
  readonly batchMode?: boolean;
  readonly selected?: boolean;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onOpenReader: () => void;
  readonly onQuickInsert: (preferredLang?: string) => void;
}): ReactNode {
  const {
    item,
    activeLang,
    articlePreviews,
    used,
    batchMode = false,
    selected = false,
    t,
    useFile,
    onRememberUrl,
    onOpenReader,
    onQuickInsert,
  } = props;
  const canImportArticle = isImportableArticleMaterial(item);
  const { preferredLang, resolvedEdition } = useManuscript(item, t, activeLang);
  const editionPreview = resolvedEdition && articlePreviews?.get(resolvedEdition.cid);
  const matchedPreview = editionPreview && (!preferredLang || editionPreview.lang === preferredLang) ? editionPreview : undefined;
  const hasSlides = hasSlidePages(item);
  const isStructured = canImportArticle || hasSlides || resolvedMaterialWorkKind(item) === "replay";
  const pages = item.deck?.pages ?? item.article?.pages ?? 0;
  const previewCid = item.posterCid ?? item.cid ?? item.article?.cover?.cid ?? "";
  const previewMime = item.posterMime ?? item.mime ?? item.article?.cover?.type ?? "image/jpeg";
  const previewUrl = useFile(previewCid, previewMime);
  const media = useMemo(
    () => (!isStructured && (item.kind === "image" || item.kind === "video") ? mediaAttachmentFromItem(item) : undefined),
    [isStructured, item],
  );

  useEffect(() => {
    if (previewCid && previewUrl) onRememberUrl(previewCid, previewMime, previewUrl);
  }, [onRememberUrl, previewCid, previewMime, previewUrl]);

  const rawDurMs = item.kind === "video" ? item.durationMs : item.tapeDurationMs;
  const durationText = rawDurMs && rawDurMs > 0 ? formatDurationShort(rawDurMs) : "";
  const displayTitle = matchedPreview?.title?.trim() || cleanMaterialDisplayTitle(item);
  const creditLine = formatCreatorSummary(item, t);
  const quoteSnippet = item.inlineQuotes?.[0]?.text?.trim() ?? "";
  const previewLead = matchedPreview?.lead?.trim() ?? "";
  const snippet = quoteSnippet || previewLead || (item.excerpt && item.excerpt.trim() !== item.title.trim() ? item.excerpt.trim() : "");
  const isMediaThumb = !isStructured && (item.kind === "image" || item.kind === "video") && Boolean(previewUrl);
  const quickLabel = batchMode
    ? t("Select")
    : canImportArticle
      ? importArticleMaterialLabel(item, t)
      : isStructured || item.kind === "audio"
        ? t("Open")
        : t("Insert");

  return (
    <div className={`ps-source-row ui-mp-card${selected ? " on" : ""}`}>
      <button
        type="button"
        className="ps-source-hit"
        draggable={!batchMode && Boolean(media || quoteSnippet)}
        onDragStart={(e) => {
          if (media) {
            encodeDragPayload(e, { kind: "media", media });
          } else if (quoteSnippet) {
            const speaker = item.inlineQuotes?.[0]?.speaker;
            encodeDragPayload(e, {
              kind: "quote",
              text: quoteSnippet,
              ...(speaker ? { cite: speaker } : {}),
              fromRef: item.ref,
            });
          }
        }}
        onClick={onOpenReader}
      >
        {isMediaThumb ? (
          <div className="ps-source-compact">
            <div className="ps-thumb-64">
              <img src={previewUrl} alt={displayTitle} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="ps-row-meta">
                <span className="ps-kind-tag">{item.kind === "video" ? t("Video") : t("Photo")}</span>
                {durationText ? <span style={{ fontFamily: "var(--ps-mono)" }}>{durationText}</span> : null}
                {used ? <span className="ps-tag-used">{t("Used")}</span> : null}
              </div>
              {displayTitle ? <div className="ps-row-title">{displayTitle}</div> : null}
              {creditLine ? <div className="ps-row-snippet">{creditLine}</div> : null}
              {snippet && snippet !== displayTitle ? <div className="ps-row-snippet">{snippet.slice(0, 96)}</div> : null}
            </div>
          </div>
        ) : (
          <>
            <div className="ps-row-meta">
              <span className={`ps-kind-tag${isStructured ? " deck" : ""}`}>{materialKindBadgeLabel(item, t)}</span>
              {isStructured && pages > 0 ? <span>{t("{n} slides", { n: pages })}</span> : null}
              {durationText ? <span style={{ fontFamily: "var(--ps-mono)" }}>{durationText}</span> : null}
              {used ? <span className="ps-tag-used">{t("Used")}</span> : null}
            </div>
            {displayTitle ? <div className="ps-row-title">{displayTitle}</div> : null}
            {creditLine ? <div className="ps-row-snippet">{creditLine}</div> : null}
            {snippet && snippet !== displayTitle ? <div className="ps-row-snippet">{snippet.slice(0, 110)}</div> : null}
            {previewUrl && isStructured ? (
              <div className="ps-media-169">
                <img src={previewUrl} alt={displayTitle} />
              </div>
            ) : null}
          </>
        )}
      </button>

      <button
        type="button"
        className="ps-hover-add"
        title={quickLabel}
        aria-label={quickLabel}
        onClick={() => onQuickInsert(preferredLang)}
      >
        {batchMode ? (
          selected ? (
            <Check size={13.5} aria-hidden="true" />
          ) : (
            <Plus size={14} aria-hidden="true" />
          )
        ) : (
          <Plus size={14} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

function SideReferenceReader(props: {
  readonly item: MaterialItem;
  readonly allMaterials?: readonly MaterialItem[];
  readonly activeLang?: string;
  readonly quotes: readonly TapeQuote[];
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onBack: () => void;
  readonly onExpandModal?: () => void;
  readonly onCloseSidebar: () => void;
  readonly onInsertText: (text: string, fromRef?: string) => void;
  readonly onInsertQuote: (text: string, cite?: string, fromRef?: string) => void;
  readonly onInsertMedia: (media: MediaAttachment, caption?: string) => void;
  readonly onOpenCropMaterial: (item: MaterialItem) => void;
  readonly onMakeQuoteCard: (quote: TapeQuote, item: MaterialItem) => Promise<void>;
  readonly onLoadQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly onLoadDeckChapters?: (itemId: string, preferredLang?: string) => Promise<readonly PostDeckChapter[]>;
  readonly onReadMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly onSaveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly onConvertDeck: (input: {
    readonly item: MaterialItem;
    readonly format: DraftFormat;
    readonly preferredLang?: string;
    readonly chapters: readonly DeckChapter[];
    readonly slides: readonly DeckSlideAttachment[];
    readonly slideTexts: Readonly<Record<number, string>>;
  }) => Promise<void>;
}): ReactNode {
  const {
    item,
    allMaterials,
    activeLang,
    quotes,
    t,
    useFile,
    onRememberUrl,
    onBack,
    onExpandModal,
    onCloseSidebar,
    onInsertText,
    onInsertQuote,
    onInsertMedia,
    onOpenCropMaterial,
    onMakeQuoteCard,
    onLoadQuotes,
    onLoadDeckChapters,
    onReadMaterialFile,
    onSaveMedia,
    onConvertDeck,
  } = props;

  const canImportArticle = isImportableArticleMaterial(item);
  const parentDeck = useMemo(
    () =>
      item.article?.deckRef && allMaterials ? allMaterials.find((m) => m.ref === item.article?.deckRef && m.deck !== undefined) : undefined,
    [allMaterials, item.article?.deckRef],
  );
  const hasSlides = hasSlidePages(item) || parentDeck !== undefined || (item.article?.pages ?? 0) > 0;
  const isStructured = hasSlides || item.article !== undefined;
  const deckCanvasRef = useRef<HTMLCanvasElement>(null);
  const readerWrapRef = useRef<HTMLDivElement>(null);

  const [slidePage, setSlidePage] = useState(1);
  const { preferredLang, selector } = useManuscript(item, t, activeLang);
  const [chapters, setChapters] = useState<readonly PostDeckChapter[]>([]);
  const textRef = isStructured ? (chapters[0]?.articleRef ?? item.ref) : item.ref;
  const [loadingDeck, setLoadingDeck] = useState(false);
  const [settledFile, setSettledFile] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [openedDeck, setOpenedDeck] = useState<OpenedDeckSlides | undefined>(undefined);
  const [clippedCount, setClippedCount] = useState(0);
  const [audioQuery, setAudioQuery] = useState("");
  const [highlightsOnly, setHighlightsOnly] = useState(false);
  const [fetchedQuotes, setFetchedQuotes] = useState<readonly TapeQuote[]>([]);
  const [selPop, setSelPop] = useState<ReaderSelectionState | null>(null);

  const deckSourceFiles = useMemo(
    () => item.deck?.files ?? parentDeck?.deck?.files ?? (item.article?.slides ? [item.article.slides] : []),
    [item.article?.slides, item.deck?.files, parentDeck?.deck?.files],
  );
  const deckImageFiles = useMemo(() => deckSourceFiles.filter((f) => f.type.toLowerCase().startsWith("image/")), [deckSourceFiles]);
  const activeSlideImage = deckImageFiles[slidePage - 1];
  const coverCid = activeSlideImage?.cid ?? item.posterCid ?? item.cid ?? item.article?.cover?.cid ?? "";
  const coverMime = activeSlideImage?.type ?? item.posterMime ?? item.mime ?? item.article?.cover?.type ?? "image/jpeg";
  const coverUrl = useFile(coverCid, coverMime);

  const itemRef = useRef(item);
  itemRef.current = item;
  const loadDeckChaptersRef = useRef(onLoadDeckChapters);
  loadDeckChaptersRef.current = onLoadDeckChapters;
  const readMaterialFileRef = useRef(onReadMaterialFile);
  readMaterialFileRef.current = onReadMaterialFile;

  useEffect(() => {
    if (coverCid && coverUrl) onRememberUrl(coverCid, coverMime, coverUrl);
  }, [coverCid, coverMime, coverUrl, onRememberUrl]);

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
    setSettledFile(undefined);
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

      const firstFile = deckSourceFiles[0];
      if (!firstFile || firstFile.type.toLowerCase().startsWith("image/") || !readMaterialFileRef.current) {
        return;
      }
      const bytes = await readMaterialFileRef.current(firstFile.cid).catch(() => undefined);
      if (!bytes || cancelled) return;
      activeSlides = await openDeckSlides(bytes, firstFile.type, { extractText: true }).catch(() => undefined);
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

    void loadAll().finally(() => {
      if (!cancelled) setSettledFile(deckSourceFiles[0]?.cid);
    });
    return () => {
      cancelled = true;
      activeSlides?.close();
    };
  }, [deckSourceFiles, isStructured, item.id, preferredLang]);

  const totalPages = Math.max(
    1,
    openedDeck?.count ?? item.deck?.pages ?? item.article?.pages ?? parentDeck?.deck?.pages ?? Math.max(1, deckImageFiles.length),
  );

  useEffect(() => {
    if (!hasSlides || !openedDeck || !deckCanvasRef.current) return;
    void openedDeck.drawToCanvas(slidePage, deckCanvasRef.current, 800).catch(() => {});
  }, [hasSlides, openedDeck, slidePage]);

  const handleMouseUp = (e: MouseEvent<HTMLDivElement>): void => {
    if (typeof window === "undefined" || typeof window.getSelection !== "function") return;
    const sel = window.getSelection();
    const picked = sel?.toString().trim() ?? "";
    if (picked.length < 4) {
      setSelPop(null);
      return;
    }
    const hostRect = readerWrapRef.current?.getBoundingClientRect();
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : undefined;
    const rect = range?.getBoundingClientRect();
    const relX = rect && hostRect ? rect.left - hostRect.left + rect.width / 2 : e.nativeEvent.offsetX;
    const relY = rect && hostRect ? Math.max(8, rect.top - hostRect.top - 36) : 12;
    setSelPop({
      text: picked.slice(0, 1400),
      x: Math.max(24, Math.min(280, relX)),
      y: relY,
    });
  };

  const [failedPage, setFailedPage] = useState(0);
  const file = deckSourceFiles[0];
  const loadingSlide = Boolean(file && !file.type.toLowerCase().startsWith("image/") && onReadMaterialFile && settledFile !== file.cid);
  const canInsertPage = !loadingSlide && Boolean(openedDeck || (activeSlideImage && coverUrl));
  const handleInsertSlide = async (): Promise<void> => {
    if (!canInsertPage || busy) return;
    setBusy(true);
    setFailedPage(0);
    try {
      const media = await resolveSlideAttachment(item, slidePage, openedDeck, activeSlideImage, onSaveMedia);
      if (!media) {
        setFailedPage(slidePage);
        return;
      }
      onInsertMedia(media, `${item.title} · P${slidePage}`);
      setClippedCount((c) => c + 1);
    } catch {
      setFailedPage(slidePage);
    } finally {
      setBusy(false);
    }
  };

  const handleConvertWholeDeck = async (): Promise<void> => {
    if (!canImportArticle) return;
    setBusy(true);
    try {
      const extracted = await extractDeckAssetsForDraft({
        item,
        format: "article",
        ...(preferredLang !== undefined ? { preferredLang } : {}),
        ...(allMaterials ? { allMaterials } : {}),
        preloadedChapters: chapters,
        ...(openedDeck ? { openedDeck } : {}),
        ...(onLoadDeckChapters ? { loadDeckChapters: onLoadDeckChapters } : {}),
        ...(onReadMaterialFile ? { readMaterialFile: onReadMaterialFile } : {}),
        saveMedia: onSaveMedia,
      });
      await onConvertDeck({
        item,
        format: "article",
        ...(preferredLang !== undefined ? { preferredLang } : {}),
        chapters: extracted.chapters,
        slides: extracted.slides,
        slideTexts: extracted.slideTexts,
      });
    } finally {
      setBusy(false);
    }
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

  const noteParagraphs = useMemo(() => {
    const raw = (item.fullText ?? item.excerpt ?? "").trim();
    if (!raw) return [];
    return raw
      .split(/\n{2,}|\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [item.excerpt, item.fullText]);

  const displayTitle = cleanMaterialDisplayTitle(item);

  return (
    <section ref={readerWrapRef} aria-label={displayTitle} className="ps-ref-reader" onMouseUp={handleMouseUp}>
      <div className="ps-ref-head">
        <button type="button" className="ps-ref-back" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{t("Sources")}</span>
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {clippedCount > 0 ? <span className="ps-tag-used">{t("Clipped {n}", { n: clippedCount })}</span> : null}
          {onExpandModal ? (
            <button type="button" className="ps-icon-btn" title={t("Inspect")} aria-label={t("Inspect")} onClick={onExpandModal}>
              <Maximize2 size={13.5} aria-hidden="true" />
            </button>
          ) : null}
          <button type="button" className="ps-icon-btn" title={t("Hide Archive")} aria-label={t("Hide Archive")} onClick={onCloseSidebar}>
            <PanelLeftClose size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {selPop ? (
        <div className="ps-ref-sel-pop" style={{ left: `${Math.round(selPop.x)}px`, top: `${Math.round(selPop.y)}px` }}>
          <button
            type="button"
            onClick={() => {
              onInsertQuote(selPop.text, displayTitle, textRef);
              setClippedCount((c) => c + 1);
              setSelPop(null);
            }}
          >
            {t("Quote")}
          </button>
          <button
            type="button"
            onClick={() => {
              onInsertText(selPop.text, textRef);
              setClippedCount((c) => c + 1);
              setSelPop(null);
            }}
          >
            {t("Insert")}
          </button>
        </div>
      ) : null}

      <div className="ps-ref-scroll">
        <div className="ps-ref-title">{displayTitle}</div>

        {isStructured ? (
          <>
            {hasSlides ? (
              <>
                <div className="ps-ref-stage">
                  <div className="ps-ref-canvas-wrap">
                    {openedDeck ? (
                      <canvas ref={deckCanvasRef} />
                    ) : activeSlideImage && coverUrl ? (
                      <img src={coverUrl} alt={displayTitle} />
                    ) : (
                      <div className="ps-contact-fallback">{t("Slide {n} of {total}", { n: slidePage, total: totalPages })}</div>
                    )}
                    <span className="ps-time-pill">
                      {slidePage} / {totalPages}
                    </span>
                  </div>
                  <div className="ps-ref-stage-bar">
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="ps-mat-btn"
                        disabled={slidePage <= 1}
                        onClick={() => setSlidePage((p) => Math.max(1, p - 1))}
                      >
                        ‹ {t("Previous")}
                      </button>
                      <button
                        type="button"
                        className="ps-mat-btn"
                        disabled={slidePage >= totalPages}
                        onClick={() => setSlidePage((p) => Math.min(totalPages, p + 1))}
                      >
                        {t("Next")} ›
                      </button>
                    </div>
                    <button
                      type="button"
                      className="ps-mat-btn accent"
                      disabled={busy || !canInsertPage}
                      aria-busy={busy || loadingSlide}
                      onClick={() => void handleInsertSlide()}
                    >
                      {busy || loadingSlide ? t("Loading image…") : canInsertPage ? t("Insert Slide") : t("Slide unavailable.")}
                    </button>
                  </div>
                </div>

                {failedPage === slidePage ? (
                  <div className="ps-slide-error" role="alert">
                    {t("Couldn’t finish. Try again.")}
                  </div>
                ) : null}
                <div className="ps-film-strip">
                  {Array.from(
                    { length: Math.min(totalPages, 24) },
                    (_, idx) => Math.min(Math.max(1, slidePage - 11), Math.max(1, totalPages - 23)) + idx,
                  ).map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-label={t("Slide {n}", { n: p })}
                      aria-pressed={p === slidePage}
                      className={`ps-film-btn${p === slidePage ? " on" : ""}`}
                      onClick={() => setSlidePage(p)}
                    >
                      P{p}
                    </button>
                  ))}
                </div>
              </>
            ) : null}

            <div className="ps-ref-passages">
              {selector}
              {loadingDeck ? (
                <p className="ps-empty-note">{t("Loading chapters…")}</p>
              ) : (
                chapters.map((ch) => (
                  <div key={`${ch.index}-${ch.slide}`} className={`ps-ref-chapter${hasSlides && ch.slide === slidePage ? " on" : ""}`}>
                    <div className="ps-ref-chapter-head">
                      {hasSlides ? (
                        <button type="button" className="ps-mat-btn" onClick={() => setSlidePage(ch.slide)}>
                          P{ch.slide}
                        </button>
                      ) : null}
                      <strong>{ch.heading}</strong>
                    </div>
                    {keyedLines(ch.paragraphs).map((entry) => (
                      <div key={`${ch.slide}-${entry.key}`} className="ps-ref-para">
                        <p>{entry.text}</p>
                        <div className="ps-ref-para-tools">
                          <button
                            type="button"
                            className="ps-mat-btn"
                            onClick={() => {
                              onInsertQuote(entry.text, hasSlides ? `${displayTitle} · P${ch.slide}` : displayTitle, textRef);
                              setClippedCount((c) => c + 1);
                            }}
                          >
                            {t("Quote")}
                          </button>
                          <button
                            type="button"
                            className="ps-mat-btn"
                            onClick={() => {
                              onInsertText(entry.text, textRef);
                              setClippedCount((c) => c + 1);
                            }}
                          >
                            {t("Insert")}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>

            {canImportArticle ? (
              <div className="ps-ref-foot">
                <button type="button" className="ps-outline-btn" disabled={busy} onClick={() => void handleConvertWholeDeck()}>
                  {busy ? t("Importing…") : importArticleMaterialLabel(item, t)}
                </button>
              </div>
            ) : null}
          </>
        ) : item.kind === "audio" ? (
          <>
            <div className="ps-search-bar">
              <div className="ps-search-row">
                <Search size={13} className="ps-search-ic" aria-hidden="true" />
                <input
                  type="search"
                  className="ps-search-input"
                  value={audioQuery}
                  onChange={(e) => setAudioQuery(e.target.value)}
                  placeholder={t("Filter transcript…")}
                />
              </div>
              <button type="button" className={`ps-filter-btn${highlightsOnly ? " on" : ""}`} onClick={() => setHighlightsOnly((v) => !v)}>
                {t("Highlights")}
              </button>
            </div>

            {filteredQuotes.length === 0 ? (
              <div className="ps-empty-note">{t("No matching quotes.")}</div>
            ) : (
              filteredQuotes.map((q) => {
                const clock = q.timeLabel || formatMaterialClock(q.timeMs);
                const cite = [q.speaker, clock].filter(Boolean).join(" · ");
                return (
                  <div key={`${q.timeMs}-${q.speaker}-${q.text.slice(0, 16)}`} className="ps-ref-quote">
                    <p>“{q.text}”</p>
                    <div className="ps-ref-quote-foot">
                      <span>{cite}</span>
                      <div style={{ display: "flex", gap: 5 }}>
                        <button
                          type="button"
                          className="ps-mat-btn accent"
                          draggable={true}
                          onDragStart={(e) =>
                            encodeDragPayload(e, {
                              kind: "quote",
                              text: q.text,
                              ...(cite ? { cite } : {}),
                              fromRef: item.ref,
                            })
                          }
                          onClick={() => {
                            onInsertQuote(q.text, cite || displayTitle, item.ref);
                            setClippedCount((c) => c + 1);
                          }}
                        >
                          {t("Quote")}
                        </button>
                        <button type="button" className="ps-mat-btn" onClick={() => void onMakeQuoteCard(q, item)}>
                          {t("Quote Card")}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </>
        ) : item.kind === "image" || item.kind === "video" ? (
          <>
            {coverUrl ? (
              <div className="ps-ref-stage">
                <div className="ps-ref-canvas-wrap">
                  <img src={coverUrl} alt={displayTitle} />
                </div>
              </div>
            ) : null}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="ps-primary-cta"
                onClick={() => {
                  const media = mediaAttachmentFromItem(item);
                  if (media) {
                    onInsertMedia(media);
                    setClippedCount((c) => c + 1);
                  }
                }}
              >
                {t("Insert")}
              </button>
              {item.kind === "image" ? (
                <button type="button" className="ps-outline-btn" onClick={() => onOpenCropMaterial(item)}>
                  {t("Crop")}
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <div className="ps-ref-passages">
            {keyedLines(noteParagraphs).map((entry) => (
              <div key={entry.key} className="ps-ref-para">
                <p>{entry.text}</p>
                <div className="ps-ref-para-tools">
                  <button
                    type="button"
                    className="ps-mat-btn"
                    onClick={() => {
                      onInsertQuote(entry.text, displayTitle, item.ref);
                      setClippedCount((c) => c + 1);
                    }}
                  >
                    {t("Quote")}
                  </button>
                  <button
                    type="button"
                    className="ps-mat-btn accent"
                    draggable={true}
                    onDragStart={(e) => encodeDragPayload(e, { kind: "text", text: entry.text, fromRef: item.ref })}
                    onClick={() => {
                      onInsertText(entry.text, item.ref);
                      setClippedCount((c) => c + 1);
                    }}
                  >
                    {t("Insert")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
