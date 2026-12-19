import { formatMaterialClock } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { Calendar as CalendarIcon, X } from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useState } from "react";
import { TZDate } from "react-day-picker";
import { Calendar } from "./calendar.tsx";
import { dayText } from "./date-picker.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import "@pol/ui-theme/tokens.css";
import "./material-picker.css";

/** Supported material kinds in `MaterialPicker`. */
export type PickerMaterialKind = "image" | "video" | "audio" | "text" | "link" | "file";

export type PickerMaterialWorkKind = "replay" | "recap" | "article" | "transcript" | "photo" | "video" | "audio" | "link" | "file" | "text";

/** Active source tab in `MaterialPicker`. */
export type PickerSourceTab = "archive" | "private" | "local";

/** Timestamped quote entry inside an audio material item. */
export interface PickerTapeQuote {
  readonly timeMs: number;
  readonly timeLabel: string;
  readonly speaker: string;
  readonly text: string;
  readonly marked: boolean;
}

/** Event or topic channel option passed to `MaterialPicker`. */
export interface PickerChannel {
  readonly id: string;
  readonly kind: "event" | "topic";
  readonly title: string;
  readonly at: number;
  readonly tz?: string;
  readonly tags?: readonly string[];
}

/** Material item rendered by `MaterialPicker`. */
export interface PickerMaterialItem {
  readonly id: string;
  readonly ref: string;
  readonly kind: PickerMaterialKind;
  readonly workKind?: PickerMaterialWorkKind;
  readonly title: string;
  readonly excerpt: string;
  readonly fullText?: string;
  readonly url?: string;
  readonly cid?: string;
  readonly mime?: string;
  readonly size?: number;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly authorDid?: string;
  readonly authorNameOverride?: string;
  readonly channelRef?: string;
  readonly channelTitle?: string;
  readonly eventRef?: string;
  readonly eventStart?: number;
  readonly eventTz?: string;
  readonly tags?: readonly string[];
  readonly at: number;
  readonly tapeDurationMs?: number;
  readonly tapeWave?: string;
  readonly inlineQuotes?: readonly PickerTapeQuote[];
}

/** Localized strings supplied by the host app. */
export interface MaterialPickerLabels {
  readonly sourcesAria: string;
  readonly archiveTab: string;
  readonly privateTab: string;
  readonly localTab?: string;
  readonly privateHint: string;
  readonly channelFilterAria: string;
  readonly allChannels: string;
  readonly dateButton: string;
  readonly clearDate: string;
  readonly dateHint: string;
  readonly searchAria: string;
  readonly searchPlaceholder: string;
  readonly allTags: string;
  readonly allKinds: string;
  readonly kindAudio: string;
  readonly kindImage: string;
  readonly kindVideo?: string;
  readonly kindFile: string;
  readonly kindText: string;
  readonly kindLink: string;
  readonly kindReplay?: string;
  readonly kindRecap?: string;
  readonly kindArticle?: string;
  readonly kindTranscript?: string;
  readonly privateBadge: string;
  readonly loadingQuotes: string;
  readonly emptyArchive: string;
  readonly emptyPrivate: string;
  readonly audioFallbackTitle?: string;
  readonly audioDurationSubtitle?: (duration: string) => string;
  readonly audioExpandSubtitle?: string;
  readonly selectItemAria?: (title: string) => string;
}

/** Props for the shared Archive & Private-Archive `MaterialPicker`. */
export interface MaterialPickerProps<M extends PickerMaterialItem> {
  readonly archiveItems: readonly M[];
  readonly privateItems: readonly M[];
  readonly channels?: readonly PickerChannel[];
  readonly initialSource?: PickerSourceTab;
  readonly allowedKinds?: readonly PickerMaterialKind[];
  readonly headerSlot?: ReactNode;
  readonly localSlot?: ReactNode;
  readonly emptyAction?: ReactNode;
  readonly selectable?: boolean;
  readonly renderBatchBar?: (selected: readonly M[], clear: () => void) => ReactNode;
  readonly tapeQuotes?: Readonly<Record<string, readonly PickerTapeQuote[]>>;
  readonly onLoadTapeQuotes?: (itemId: string) => Promise<readonly PickerTapeQuote[]>;
  readonly renderItemActions: (item: M, state: { readonly expanded: boolean; readonly toggleAudio: () => void }) => ReactNode;
  readonly renderQuoteActions?: (item: M, quote: PickerTapeQuote) => ReactNode;
  readonly authorOf?: (item: M) => string;
  readonly useFile: (cid: string, mime: string) => string | undefined;
  readonly onRememberMediaUrl?: (cid: string, url: string) => void;
  readonly lang?: string;
  readonly timeZone?: string;
  readonly labels: MaterialPickerLabels;
}

function dayKeyInZone(ms: number, tz?: string): string {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  }
}

function noonForKey(key: string, tz?: string): Date | undefined {
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = key.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return undefined;
  return tz ? new TZDate(y, m - 1, d, 12, tz) : new Date(y, m - 1, d, 12);
}

function dateToKey(dt: Date, tz?: string): string {
  return dayKeyInZone(dt.getTime(), tz);
}

function itemDayInZone(item: PickerMaterialItem, timeZone?: string): string {
  return dayKeyInZone(item.eventStart ?? item.at, item.eventTz ?? timeZone);
}

const tOs = domain("os");
const tShell = domain("pol-shell");
const MATERIAL_FALLBACK_STRINGS: ReadonlySet<string> = new Set([
  "Speaker",
  "Highlight",
  "Event Image",
  "Video",
  "Document",
  "Live Discussion",
  "External Link",
  "Text",
  "Private Image",
  "Private Video",
  "Private Document",
  "Private archive item visible only to you",
  "Private Link",
  "Private Text",
]);
const localizeMaterialText = (text: string): string => (MATERIAL_FALLBACK_STRINGS.has(text) ? tOs(text) : text);

/** Shared low-cognitive-load Archive material picker with event tag chips and event calendar date filter. */
export function MaterialPicker<M extends PickerMaterialItem>(props: MaterialPickerProps<M>): ReactNode {
  const {
    archiveItems,
    privateItems,
    channels = [],
    initialSource = "archive",
    allowedKinds,
    headerSlot,
    localSlot,
    emptyAction,
    selectable = false,
    renderBatchBar,
    tapeQuotes,
    onLoadTapeQuotes,
    renderItemActions,
    renderQuoteActions,
    authorOf,
    useFile,
    onRememberMediaUrl,
    lang = "zh-Hans",
    timeZone,
    labels,
  } = props;

  const [source, setSource] = useState<PickerSourceTab>(initialSource);
  const [channelFilter, setChannelFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [dayFilter, setDayFilter] = useState("");
  const [calOpen, setCalOpen] = useState(false);
  const [kindFilter, setKindFilter] = useState<"all" | PickerMaterialKind>("all");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expandedAudioId, setExpandedAudioId] = useState("");
  const [loadingAudioId, setLoadingAudioId] = useState("");
  const [localQuotes, setLocalQuotes] = useState<Readonly<Record<string, readonly PickerTapeQuote[]>>>({});

  const allowedSet = useMemo(() => (allowedKinds && allowedKinds.length > 0 ? new Set(allowedKinds) : null), [allowedKinds]);

  const activePool = useMemo(() => {
    const raw = source === "private" ? privateItems : archiveItems;
    return allowedSet ? raw.filter((item) => allowedSet.has(item.kind)) : raw;
  }, [source, archiveItems, privateItems, allowedSet]);

  const archiveCount = useMemo(
    () => (allowedSet ? archiveItems.filter((i) => allowedSet.has(i.kind)).length : archiveItems.length),
    [archiveItems, allowedSet],
  );
  const privateCount = useMemo(
    () => (allowedSet ? privateItems.filter((i) => allowedSet.has(i.kind)).length : privateItems.length),
    [privateItems, allowedSet],
  );

  const availableTags = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const item of activePool) {
      for (const raw of item.tags ?? []) {
        const clean = raw.trim();
        if (!clean) continue;
        const k = clean.toLowerCase();
        const prev = counts.get(k);
        counts.set(k, { label: prev?.label ?? clean, count: (prev?.count ?? 0) + 1 });
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 12)
      .map((x) => x.label);
  }, [activePool]);

  const activeDays = useMemo(() => {
    const set = new Set<string>();
    for (const item of activePool) {
      if (tagFilter && !(item.tags ?? []).some((x) => x.toLowerCase() === tagFilter.toLowerCase())) continue;
      const dk = itemDayInZone(item, timeZone);
      if (dk) set.add(dk);
    }
    return set;
  }, [activePool, tagFilter, timeZone]);

  const hasDayDates = useMemo(
    () => [...activeDays].map((k) => noonForKey(k, timeZone)).filter((d): d is Date => d !== undefined),
    [activeDays, timeZone],
  );

  const selectedDate = dayFilter ? noonForKey(dayFilter, timeZone) : undefined;
  const defaultMonth = selectedDate ?? hasDayDates[0];

  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    return activePool.filter((m) => {
      if (channelFilter && m.channelRef !== channelFilter && m.eventRef !== channelFilter) return false;
      if (tagFilter && !(m.tags ?? []).some((x) => x.toLowerCase() === tagFilter.toLowerCase())) return false;
      if (dayFilter && itemDayInZone(m, timeZone) !== dayFilter) return false;
      if (kindFilter !== "all" && m.kind !== kindFilter) return false;
      if (!needle) return true;
      const author = authorOf ? authorOf(m) : (m.authorNameOverride ?? "");
      return (
        m.title.toLowerCase().includes(needle) ||
        m.excerpt.toLowerCase().includes(needle) ||
        (m.channelTitle ?? "").toLowerCase().includes(needle) ||
        (m.tags ?? []).some((tg) => tg.toLowerCase().includes(needle)) ||
        author.toLowerCase().includes(needle)
      );
    });
  }, [activePool, channelFilter, tagFilter, dayFilter, kindFilter, needle, authorOf, timeZone]);

  const kindTabs = useMemo(() => {
    const all: Array<readonly [PickerMaterialKind, string]> = [
      ["audio", labels.kindAudio],
      ["image", labels.kindImage],
    ];
    if (labels.kindVideo) all.push(["video", labels.kindVideo]);
    all.push(["file", labels.kindFile], ["text", labels.kindText], ["link", labels.kindLink]);
    const permitted = allowedSet ? all.filter(([k]) => allowedSet.has(k)) : all;
    return permitted.length > 1 ? permitted : [];
  }, [allowedSet, labels]);

  const selectedItems = useMemo(() => activePool.filter((m) => selectedIds.includes(m.id)), [activePool, selectedIds]);

  const toggleSelect = (id: string): void => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAudio = async (item: M): Promise<void> => {
    if (expandedAudioId === item.id) {
      setExpandedAudioId("");
      return;
    }
    setExpandedAudioId(item.id);
    if (onLoadTapeQuotes && !tapeQuotes?.[item.id] && !localQuotes[item.id]) {
      setLoadingAudioId(item.id);
      try {
        const fetched = await onLoadTapeQuotes(item.id);
        setLocalQuotes((prev) => ({ ...prev, [item.id]: fetched }));
      } finally {
        setLoadingAudioId("");
      }
    }
  };

  const kindLabel = (kind: PickerMaterialKind): string => {
    if (kind === "audio") return labels.kindAudio;
    if (kind === "image") return labels.kindImage;
    if (kind === "video") return labels.kindVideo ?? "Video";
    if (kind === "file") return labels.kindFile;
    if (kind === "link") return labels.kindLink;
    return labels.kindText;
  };

  const itemKindLabel = (item: PickerMaterialItem): string => {
    if (item.workKind === "replay") return labels.kindReplay ?? tShell("Replay");
    if (item.workKind === "recap") return labels.kindRecap ?? tShell("Recap");
    if (item.workKind === "article") return labels.kindArticle ?? tShell("Article");
    if (item.workKind === "transcript") return labels.kindTranscript ?? tShell("Transcript");
    if (item.workKind === "text") return labels.kindText;
    return kindLabel(item.kind);
  };

  const switchSource = (next: PickerSourceTab): void => {
    setSource(next);
    setSelectedIds([]);
  };

  return (
    <div className="ui-mp">
      {headerSlot}

      <div className="ui-mp-sources" role="tablist" aria-label={labels.sourcesAria}>
        <button
          type="button"
          role="tab"
          aria-selected={source === "archive"}
          className={`ui-mp-src${source === "archive" ? " on" : ""}`}
          onClick={() => switchSource("archive")}
        >
          <span>{labels.archiveTab}</span>
          <span className="ui-mp-count">{archiveCount}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={source === "private"}
          className={`ui-mp-src${source === "private" ? " on" : ""}`}
          onClick={() => switchSource("private")}
        >
          <span>{labels.privateTab}</span>
          <span className="ui-mp-count">{privateCount}</span>
        </button>
        {localSlot && labels.localTab ? (
          <button
            type="button"
            role="tab"
            aria-selected={source === "local"}
            className={`ui-mp-src${source === "local" ? " on" : ""}`}
            onClick={() => switchSource("local")}
          >
            <span>{labels.localTab}</span>
          </button>
        ) : null}
      </div>

      {source === "local" && localSlot ? (
        localSlot
      ) : (
        <>
          {source === "private" ? <p className="ui-mp-note">{labels.privateHint}</p> : null}

          <div className="ui-mp-filters">
            <div className="ui-mp-row">
              {channels.length > 0 ? (
                <select
                  className="ui-mp-select"
                  aria-label={labels.channelFilterAria}
                  value={channelFilter}
                  onChange={(e) => setChannelFilter(e.target.value)}
                >
                  <option value="">{labels.allChannels}</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.kind === "event" ? "◈ " : "# "}
                      {ch.title}
                    </option>
                  ))}
                </select>
              ) : null}

              <Popover open={calOpen} onOpenChange={setCalOpen}>
                <PopoverTrigger asChild>
                  <button type="button" className={`ui-mp-date-btn${dayFilter ? " on" : ""}`}>
                    <CalendarIcon size={14} aria-hidden="true" />
                    <span>{dayFilter ? dayText(dayFilter, lang, timeZone) : labels.dateButton}</span>
                  </button>
                </PopoverTrigger>
                <PopoverContent className="ui-mp-cal-pop" align="end">
                  <Calendar
                    mode="single"
                    lang={lang}
                    {...(timeZone ? { timeZone } : {})}
                    {...(defaultMonth ? { defaultMonth } : {})}
                    selected={selectedDate}
                    modifiers={{ hasItems: hasDayDates }}
                    modifiersClassNames={{ hasItems: "ui-mp-has-day" }}
                    onSelect={(dt) => {
                      const nextKey = dt ? dateToKey(dt, timeZone) : "";
                      setDayFilter((prev) => (prev === nextKey ? "" : nextKey));
                      setCalOpen(false);
                    }}
                  />
                  <div className="ui-mp-cal-foot">
                    <span>{labels.dateHint}</span>
                    {dayFilter ? (
                      <button
                        type="button"
                        className="ui-mp-cal-reset"
                        onClick={() => {
                          setDayFilter("");
                          setCalOpen(false);
                        }}
                      >
                        {labels.clearDate}
                      </button>
                    ) : null}
                  </div>
                </PopoverContent>
              </Popover>

              {dayFilter ? (
                <button
                  type="button"
                  className="ui-mp-date-clear"
                  aria-label={labels.clearDate}
                  title={labels.clearDate}
                  onClick={() => setDayFilter("")}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              ) : null}

              <input
                type="search"
                className="ui-mp-search"
                aria-label={labels.searchAria}
                placeholder={labels.searchPlaceholder}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            {availableTags.length > 0 ? (
              <div className="ui-mp-chips">
                <button
                  type="button"
                  className={`ui-mp-chip tag${tagFilter === "" ? " on" : ""}`}
                  aria-pressed={tagFilter === ""}
                  onClick={() => setTagFilter("")}
                >
                  {labels.allTags}
                </button>
                {availableTags.map((tg) => {
                  const active = tagFilter.toLowerCase() === tg.toLowerCase();
                  return (
                    <button
                      key={tg}
                      type="button"
                      className={`ui-mp-chip tag${active ? " on" : ""}`}
                      aria-pressed={active}
                      onClick={() => setTagFilter(active ? "" : tg)}
                    >
                      #{tg}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {kindTabs.length > 0 ? (
              <div className="ui-mp-chips">
                <button
                  type="button"
                  className={`ui-mp-chip${kindFilter === "all" ? " on" : ""}`}
                  aria-pressed={kindFilter === "all"}
                  onClick={() => setKindFilter("all")}
                >
                  {labels.allKinds}
                </button>
                {kindTabs.map(([k, text]) => (
                  <button
                    key={k}
                    type="button"
                    className={`ui-mp-chip${kindFilter === k ? " on" : ""}`}
                    aria-pressed={kindFilter === k}
                    onClick={() => setKindFilter(k)}
                  >
                    {text}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {selectable && selectedItems.length > 0 && renderBatchBar ? renderBatchBar(selectedItems, () => setSelectedIds([])) : null}

          {filtered.length === 0 ? (
            <div className="ui-mp-empty">
              <span>{source === "private" ? labels.emptyPrivate : labels.emptyArchive}</span>
              {source === "archive" ? emptyAction : null}
            </div>
          ) : (
            <div className="ui-mp-list">
              {filtered.map((item) => {
                const checked = selectable && selectedIds.includes(item.id);
                const author = authorOf ? authorOf(item) : (item.authorNameOverride ?? "");
                const quotes = tapeQuotes?.[item.id] ?? localQuotes[item.id] ?? item.inlineQuotes ?? [];
                const isExpanded = expandedAudioId === item.id;
                const badgeLabel = itemKindLabel(item);
                const rawTitle = localizeMaterialText(item.title);
                const rawExcerpt = localizeMaterialText(item.excerpt);
                const displayTitle = rawTitle || (item.kind === "audio" ? (labels.audioFallbackTitle ?? "") : "");
                const canExpandQuotes =
                  item.kind === "audio" || (item.workKind === "replay" && (Boolean(item.tapeDurationMs) || quotes.length > 0));
                const fallbackAudioExcerpt = canExpandQuotes
                  ? item.tapeDurationMs !== undefined && item.tapeDurationMs > 0
                    ? (labels.audioDurationSubtitle?.(formatMaterialClock(item.tapeDurationMs)) ?? formatMaterialClock(item.tapeDurationMs))
                    : labels.audioExpandSubtitle
                  : undefined;
                const displayExcerpt = rawExcerpt && rawExcerpt !== displayTitle ? rawExcerpt : (fallbackAudioExcerpt ?? "");
                return (
                  <article key={item.id} className={`ui-mp-card${checked ? " selected" : ""}`}>
                    <div className="ui-mp-head">
                      {selectable ? (
                        <input
                          type="checkbox"
                          className="ui-mp-check"
                          checked={checked}
                          aria-label={labels.selectItemAria ? labels.selectItemAria(displayTitle) : displayTitle}
                          onChange={() => toggleSelect(item.id)}
                        />
                      ) : null}
                      <span className={`ui-mp-kind${source === "private" ? " priv" : ""}`}>
                        {source === "private" ? `${labels.privateBadge} · ${badgeLabel}` : badgeLabel}
                      </span>
                      {item.channelTitle ? <span className="ui-mp-chan">◈ {item.channelTitle}</span> : null}
                      {(item.tags ?? []).slice(0, 3).map((tg) => (
                        <span key={tg} className="ui-mp-tag">
                          #{tg}
                        </span>
                      ))}
                      {author && source === "archive" ? <span className="ui-mp-author">@{author}</span> : null}
                    </div>

                    <div className="ui-mp-body">
                      {item.kind === "video" && (item.posterCid || item.cid) ? (
                        <PickerThumb
                          cid={item.posterCid ?? item.cid ?? ""}
                          mime={item.posterCid ? (item.posterMime ?? "image/jpeg") : (item.mime ?? "video/mp4")}
                          isVideo={!item.posterCid}
                          {...(item.durationMs && item.durationMs > 0 ? { badge: formatMaterialClock(item.durationMs) } : {})}
                          alt={displayTitle}
                          fallback={badgeLabel}
                          useFile={useFile}
                          {...(onRememberMediaUrl ? { onRememberMediaUrl } : {})}
                        />
                      ) : item.cid && (item.kind === "image" || item.kind === "file" || item.kind === "link") ? (
                        <PickerThumb
                          cid={item.cid}
                          mime={item.mime ?? "image/jpeg"}
                          alt={displayTitle}
                          fallback={badgeLabel}
                          useFile={useFile}
                          {...(onRememberMediaUrl ? { onRememberMediaUrl } : {})}
                        />
                      ) : null}
                      <div className="ui-mp-copy">
                        <h4 className="ui-mp-title">{displayTitle}</h4>
                        {displayExcerpt && displayExcerpt !== displayTitle ? <p className="ui-mp-excerpt">{displayExcerpt}</p> : null}
                      </div>
                    </div>

                    {(item.kind === "audio" || item.workKind === "replay") && isExpanded ? (
                      <div className="ui-mp-quotes">
                        <WaveformStrip wave={item.tapeWave} />
                        {loadingAudioId === item.id ? <span>{labels.loadingQuotes}</span> : null}
                        {quotes.map((q) => (
                          <div key={`${item.id}-${q.timeMs}-${q.text.slice(0, 8)}`} className="ui-mp-quote">
                            <div className="ui-mp-quote-meta">
                              <span className="ui-mp-quote-ts">[{q.timeLabel}]</span>
                              {q.speaker ? <b>{localizeMaterialText(q.speaker)}</b> : null}
                              {q.marked ? <span>★</span> : null}
                            </div>
                            <p className="ui-mp-quote-text">「{q.text}」</p>
                            {renderQuoteActions ? <div className="ui-mp-actions">{renderQuoteActions(item, q)}</div> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    <div className="ui-mp-actions">
                      {renderItemActions(item, { expanded: isExpanded, toggleAudio: () => void toggleAudio(item) })}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function PickerThumb({
  cid,
  mime,
  isVideo = false,
  badge,
  alt,
  fallback,
  useFile,
  onRememberMediaUrl,
}: {
  readonly cid: string;
  readonly mime: string;
  readonly isVideo?: boolean;
  readonly badge?: string;
  readonly alt: string;
  readonly fallback: string;
  readonly useFile: (cid: string, mime: string) => string | undefined;
  readonly onRememberMediaUrl?: (cid: string, url: string) => void;
}): ReactNode {
  const src = useFile(cid, mime);
  useLayoutEffect(() => {
    if (src && onRememberMediaUrl) onRememberMediaUrl(cid, src);
  }, [cid, src, onRememberMediaUrl]);
  return (
    <div className="ui-mp-thumb">
      {src ? isVideo ? <video src={src} preload="metadata" muted playsInline /> : <img src={src} alt={alt} /> : <span>{fallback}</span>}
      {badge ? <span className="ui-mp-thumb-badge">{badge}</span> : null}
    </div>
  );
}

function WaveformStrip({ wave }: { readonly wave: string | undefined }): ReactNode {
  const digits = wave && wave.length > 0 ? wave.slice(0, 28) : "2574896358742695378462589436";
  const bars = Array.from({ length: digits.length }, (_, idx) => {
    const lv = Number.parseInt(digits[idx] ?? "5", 10);
    const pct = Number.isFinite(lv) ? Math.max(18, Math.min(100, lv * 11)) : 45;
    return { key: `w-${idx + 1}`, pct };
  });
  return (
    <div className="ui-mp-wave" aria-hidden="true">
      {bars.map((b) => (
        <span key={b.key} style={{ height: `${b.pct}%` }} />
      ))}
    </div>
  );
}
