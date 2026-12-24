import { lang } from "@pol/locale/words";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import {
  AlertCircle,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Clock3,
  FileText,
  History,
  Images,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  MessageCircle,
  Mic,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  Table2,
  Trash2,
  Video,
  X,
  XCircle,
} from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  hasSlidePages,
  type MaterialItem,
  materialEvent,
  type PlatformStatus,
  type PostDraft,
  type PublishedNote,
  type ReplyEntry,
  replyWaiting,
} from "../model.ts";
import {
  type ArticlePreviews,
  type CalendarTask,
  type ContentEntry,
  type ContentKind,
  contentAgenda,
  dayKey,
  entryChannelStates,
  groupEntriesByEvent,
  mediaContactGroups,
  mergeTriageChannels,
  monthCells,
  moveDay,
  moveMonth,
  type PublishTaskStatus,
  shelfEntries,
  weekCells,
} from "./content.ts";
import { languageName } from "./edition-sheet.tsx";
import type { PostTranslate } from "./loupe.tsx";
import { RepliesShelf, ScheduleQueue } from "./shelves.tsx";
import type { ZuPostExtensionLiveState } from "./zupost-bridge.ts";
import "./content-home.css";

export type Shelf = "content" | "calendar" | "history" | "replies";
type ContentLayout = "covers" | "list" | "matrix" | "media";
interface HomeProps {
  appSwitcher: ReactNode;
  cityStatus?: ReactNode;
  section: Shelf;
  visible: boolean;
  addingFile: boolean;
  change: (section: Shelf) => void;
  closed: boolean;
  installed: boolean;
  platforms?: readonly PlatformStatus[];
  extensionState?: ZuPostExtensionLiveState;
  accountCount?: number;
  scope: string;
  scopes: readonly { key: string; title: string }[];
  chooseScope: (key: string) => void;
  settings: () => void;
  items: readonly MaterialItem[];
  previews: ArticlePreviews;
  drafts: readonly PostDraft[];
  notes: readonly PublishedNote[];
  replies?: readonly ReplyEntry[];
  loadingReplies?: boolean;
  activeReplyUid?: string;
  replyErrors?: Readonly<Record<string, string>>;
  aiAvailable?: boolean;
  slotTimes?: readonly string[];
  now: number;
  zone: number;
  useFile: (cid: string, type: string) => string | undefined;
  onOpen: (entry: ContentEntry) => Promise<void>;
  onDeleteDraft?: (draftId: string) => Promise<void>;
  onNew: (kind: Exclude<ContentKind, "recap"> | "audio") => Promise<void>;
  onQueueBatch?: (entries: readonly ContentEntry[], opts?: { readonly eventId?: string }) => Promise<void>;
  onComposeFromMedia?: (items: readonly MaterialItem[], format: "short" | "article") => Promise<void>;
  onSelectReply?: (uid: string) => void;
  onRefreshReplies?: () => void;
  onSendReply?: (entry: ReplyEntry, text: string) => Promise<void>;
  onDraftReply?: (commentText: string) => Promise<string>;
  onReschedule?: (draft: PostDraft, runAt: number) => Promise<void>;
  onWithdrawSchedule?: (draftId: string) => Promise<void>;
  onResumePartial?: (draft: PostDraft) => void;
  onSaveSlotTimes?: (times: readonly string[]) => Promise<void>;
  onSent: (note: PublishedNote) => void;
  t: PostTranslate;
  toast: (text: string) => void;
}

const formats = ["short", "video", "article"] as const;
const newFormats = ["short", "video", "audio", "article"] as const;
const glyphs = { recap: FileText, short: MessageCircle, video: Video, audio: Mic, article: FileText };

function MediaTile({
  item,
  selected,
  disabled,
  useFile,
  deckLabel,
  videoLabel,
  onToggle,
}: {
  item: MaterialItem;
  selected: boolean;
  disabled: boolean;
  useFile: HomeProps["useFile"];
  deckLabel: string;
  videoLabel: string;
  onToggle: () => void;
}) {
  const slide = item.deck?.files.find((f) => f.type?.startsWith("image/")) ?? item.deck?.files[0];
  const cid = (item.mime?.startsWith("image/") ? item.cid : undefined) ?? item.posterCid ?? slide?.cid ?? "";
  const mime = (item.mime?.startsWith("image/") ? item.mime : undefined) ?? item.posterMime ?? slide?.type ?? "image/jpeg";
  const url = useFile(cid, mime);
  const badge = hasSlidePages(item) ? deckLabel : item.kind === "video" ? videoLabel : "";
  return (
    <button type="button" className="ps-media-tile" aria-pressed={selected} disabled={disabled} onClick={onToggle}>
      <span className="ps-media-thumb">
        {url ? <img loading="lazy" alt="" src={url} /> : <FileText size={22} />}
        <span className="ps-media-check" aria-hidden="true">
          <Check size={13} />
        </span>
        {badge ? <span className="ps-media-badge">{badge}</span> : null}
      </span>
      <strong>{item.title}</strong>
    </button>
  );
}

function Choice({
  title,
  label,
  choices,
  value,
  onChoice,
  style,
}: {
  title: string;
  label: ReactNode;
  choices: readonly { key: string; label: string; icon?: ReactNode }[];
  value?: string;
  onChoice: (key: string) => void;
  style: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={style} aria-label={title} title={title}>
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="ps-home-menu" aria-label={title}>
        {choices.map((c) => (
          <button
            type="button"
            key={c.key}
            aria-pressed={value === undefined ? undefined : value === c.key}
            onClick={() => {
              setOpen(false);
              onChoice(c.key);
            }}
          >
            {c.icon}
            <span>{c.label}</span>
            {value === c.key ? <Check size={16} /> : null}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function Artwork({ row, useFile }: { row: ContentEntry; useFile: HomeProps["useFile"] }) {
  const url = useFile(row.cover?.cid ?? "", row.cover?.type ?? "image/jpeg");
  const Icon = glyphs[row.kind];
  const seconds = Math.round((row.duration ?? 0) / 1000);
  return (
    <span className="ps-art">
      {url ? (
        <img loading="lazy" alt="" src={url} />
      ) : (
        <span className="ps-excerpt">
          <Icon size={22} />
          <span>{row.excerpt || row.title}</span>
        </span>
      )}
      {row.kind === "video" ? (
        <span className="ps-runtime">
          <Play size={12} fill="currentColor" />
          {seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : null}
        </span>
      ) : null}
    </span>
  );
}

export function ContentHome(p: HomeProps) {
  const { section, t, zone } = p;
  const today = dayKey(p.now, zone);
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [day, setDay] = useState("");
  const [calView, setCalView] = useState<"month" | "week">("month");
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [recent, setRecent] = useState(false);
  const [kind, setKind] = useState<"all" | ContentKind>("all");
  const [layout, setLayout] = useState<ContentLayout>("covers");
  const [query, setQuery] = useState("");
  const [eventScope, setEventScope] = useState("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedMediaRefs, setSelectedMediaRefs] = useState<ReadonlySet<string>>(() => new Set());
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [limit, setLimit] = useState(12);
  const [busy, setBusy] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState("");
  const [dark, setDark] = useState(
    () =>
      typeof document !== "undefined" &&
      (document.documentElement.dataset.theme === "dark" ||
        (!document.documentElement.dataset.theme && Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches))),
  );
  const home = useRef<HTMLDivElement>(null);
  const lastPosition = useRef<{ top: number; id: string } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!p.visible || !home.current || !lastPosition.current) return;
    const { top, id } = lastPosition.current;
    const owner = home.current;
    const card = Array.from(owner.querySelectorAll<HTMLButtonElement>("[data-entry]")).find((el) => el.dataset.entry === id);
    if (typeof window.scrollTo === "function" && top) window.scrollTo(0, top);
    card?.focus({ preventScroll: true });
    lastPosition.current = undefined;
  }, [p.visible]);
  const locale = lang();
  const rows = useMemo(() => shelfEntries(p.drafts, p.items, p.previews, locale), [p.drafts, p.items, p.previews, locale]);
  const agenda = useMemo(
    () => contentAgenda(rows, p.notes, zone, p.extensionState, p.now, p.drafts),
    [p.drafts, p.extensionState, p.notes, p.now, rows, zone],
  );
  const triageChannels = useMemo(() => mergeTriageChannels(p.platforms, p.extensionState), [p.platforms, p.extensionState]);
  const listQuery = query.toLocaleLowerCase().trim();
  const filtered = useMemo(
    () =>
      rows.filter(
        (row) =>
          (!recent || row.draft) &&
          (kind === "all" || row.kind === kind) &&
          (!day || dayKey(row.at, zone) === day) &&
          (!listQuery ||
            [
              row.title,
              row.excerpt,
              row.subtitle,
              row.source?.eventTitle,
              row.source?.title,
              ...(row.draft?.creator ?? []).map((c) => c.name),
            ]
              .join(" ")
              .toLocaleLowerCase()
              .includes(listQuery)),
      ),
    [day, kind, listQuery, recent, rows, zone],
  );
  const matrixGroups = useMemo(() => groupEntriesByEvent(filtered), [filtered]);
  const visibleMatrixGroups = useMemo(
    () => (eventScope === "all" ? matrixGroups : matrixGroups.filter((g) => g.eventId === eventScope)),
    [eventScope, matrixGroups],
  );
  const keyboardRows = useMemo(
    () => (layout === "matrix" ? visibleMatrixGroups.flatMap((g) => g.entries) : filtered.slice(0, limit)),
    [filtered, layout, limit, visibleMatrixGroups],
  );
  const mediaGroups = useMemo(() => {
    const matching = p.items.filter((item) => {
      if (day && dayKey(item.eventStart ?? item.at, zone) !== day) return false;
      if (!listQuery) return true;
      return [item.title, item.eventTitle, item.excerpt].join(" ").toLocaleLowerCase().includes(listQuery);
    });
    return mediaContactGroups(matching);
  }, [day, listQuery, p.items, zone]);
  const onShelfKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!p.visible || section !== "content" || (layout !== "list" && layout !== "matrix")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase() ?? "";
    if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
    if (keyboardRows.length === 0) return;
    const key = e.key.toLowerCase();
    if (key === "j" || e.key === "ArrowDown") {
      e.preventDefault();
      setFocusedIndex((prev) => (prev < 0 ? 0 : Math.min(keyboardRows.length - 1, prev + 1)));
    } else if (key === "k" || e.key === "ArrowUp") {
      e.preventDefault();
      setFocusedIndex((prev) => (prev <= 0 ? 0 : prev - 1));
    } else if (e.key === "Enter" && focusedIndex >= 0 && tag !== "button" && tag !== "a") {
      const entry = keyboardRows[focusedIndex];
      if (!entry || (p.closed && !entry.draft)) return;
      e.preventDefault();
      void p.onOpen(entry);
    }
  };
  if (!p.visible) return null;
  const selected = day || (month === today.slice(0, 7) ? today : month + "-01");
  const clock = (d: string, year = false) =>
    new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "short", ...(year ? { year: "numeric" } : { day: "numeric" }) }).format(
      new Date(d + "T00:00:00Z"),
    );
  const languageTitle = (key: string) => (key === "zh-Hans" || key === "zh" ? "中文" : languageName(key, t("Original")));
  const kinds = {
    all: t("All"),
    recap: t("Recap"),
    short: t("Photo & Text"),
    video: t("Video"),
    audio: t("Audio"),
    article: t("Article"),
  };
  const pages = { content: t("Content"), calendar: t("Calendar"), replies: t("Replies"), history: t("History") };
  const navIcons = { content: LayoutGrid, calendar: CalendarDays, replies: MessageCircle, history: History };
  const unreadRepliesCount = (p.replies ?? []).filter(replyWaiting).length;
  const history = p.notes.filter(
    (n) => !listQuery || [n.text, ...n.segments, ...n.receipts.map((r) => r.handle)].join(" ").toLocaleLowerCase().includes(listQuery),
  );
  const activeRunCount = (p.extensionState?.runs ?? []).filter((r) =>
    r.targets.some((tg) => {
      const s = tg.state.toLowerCase();
      return !tg.publishedUrl && s !== "published" && s !== "sent" && s !== "done" && s !== "succeeded";
    }),
  ).length;
  const connectedAccountCount =
    p.accountCount ??
    (p.platforms ?? []).reduce((sum, pl) => sum + pl.accounts.length, 0) +
      (p.extensionState?.channels ?? []).filter((ch) => ch.source !== "city").length;
  const selectedEntries = filtered.filter((row) => selectedIds.has(row.id));
  const selectedMediaItems = p.items.filter((item) => selectedMediaRefs.has(item.ref));
  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleMediaSelected = (refKey: string) => {
    setSelectedMediaRefs((prev) => {
      const next = new Set(prev);
      if (next.has(refKey)) next.delete(refKey);
      else next.add(refKey);
      return next;
    });
  };
  const queueBatch = async (entries: readonly ContentEntry[], eventId?: string) => {
    if (!entries.length) return;
    if (!p.onQueueBatch) {
      await p.onOpen(entries[0]!);
      return;
    }
    await run("batch", async () => {
      await p.onQueueBatch!(entries, eventId ? { eventId } : undefined);
      setSelectedIds(new Set());
    });
  };
  const composeMedia = async (format: "short" | "article") => {
    if (!selectedMediaItems.length || !p.onComposeFromMedia) return;
    await run("media-" + format, async () => {
      await p.onComposeFromMedia!(selectedMediaItems, format);
      setSelectedMediaRefs(new Set());
    });
  };
  const pillText = (state: "sent" | "queued" | "ready" | "pending" | "unsupported") =>
    state === "sent" ? t("Sent") : state === "queued" ? t("Queued") : state === "ready" ? t("Ready") : t("Pending");
  const pillMark = (state: "sent" | "queued" | "ready" | "pending" | "unsupported") =>
    state === "sent" ? "✓" : state === "queued" || state === "ready" ? "◐" : "○";
  const run = async (id: string, action: () => Promise<void>) => {
    if (busy || p.addingFile) return;
    lastPosition.current = { top: window.scrollY, id };
    setBusy(id);
    try {
      await action();
    } catch (err) {
      p.toast(err instanceof Error ? err.message : t("Couldn’t open this item."));
    } finally {
      setBusy("");
    }
  };
  const settings = [
    { key: "accounts", label: t("Channel Accounts") },
    { key: "theme", label: t("Theme") },
  ];
  const changeTheme = () => {
    document.documentElement.dataset.theme = dark ? "light" : "dark";
    setDark(!dark);
  };
  const menu = (
    <Choice
      title={t("Settings")}
      style="ps-home-icon"
      label={<SlidersHorizontal size={18} />}
      choices={settings}
      onChoice={(key) => {
        if (key === "accounts") p.settings();
        else if (key === "theme") changeTheme();
      }}
    />
  );
  const compactLangTag = (code: string) =>
    code === "zh-Hans" || code === "zh" ? "中文" : code === "zh-Hant" ? "繁體" : code.split("-")[0]!.toUpperCase();
  const currentScope = p.scopes.find((s) => s.key === p.scope) ?? p.scopes[0] ?? { key: "me", title: t("Personal") };
  const statusMeta = {
    scheduled: { label: t("Scheduled"), Icon: Clock },
    running: { label: t("Running"), Icon: Loader2 },
    published: { label: t("Published"), Icon: CheckCircle2 },
    failed: { label: t("Failed"), Icon: XCircle },
    cancelled: { label: t("Cancelled"), Icon: Circle },
    unverified: { label: t("Unverified"), Icon: AlertCircle },
  } as const satisfies Record<PublishTaskStatus, { readonly label: string; readonly Icon: typeof Clock }>;
  const statusOrder: readonly PublishTaskStatus[] = ["scheduled", "running", "published", "failed", "cancelled", "unverified"];
  const visibleWeek = weekCells(selected);
  const rangeTitle =
    !section || section !== "calendar" || calView === "month"
      ? clock(`${month}-01`, true)
      : `${clock(visibleWeek[0] ?? selected)} – ${clock(visibleWeek[6] ?? selected)}`;
  const bar = (mini: boolean) => (
    <div className="ps-home-month">
      <button type="button" onClick={() => p.change("calendar")}>
        {mini ? clock(`${month}-01`, true) : rangeTitle}
      </button>
      <button
        type="button"
        aria-label={!mini && calView === "week" ? t("Previous Week") : t("Previous Month")}
        onClick={() => {
          if (!mini && calView === "week") {
            const next = moveDay(selected, -7);
            setDay(next);
            setMonth(next.slice(0, 7));
            return;
          }
          setMonth(moveMonth(month, -1));
          setDay("");
        }}
      >
        <ChevronLeft size={17} />
      </button>
      <button
        type="button"
        aria-label={!mini && calView === "week" ? t("Next Week") : t("Next Month")}
        onClick={() => {
          if (!mini && calView === "week") {
            const next = moveDay(selected, 7);
            setDay(next);
            setMonth(next.slice(0, 7));
            return;
          }
          setMonth(moveMonth(month, 1));
          setDay("");
        }}
      >
        <ChevronRight size={17} />
      </button>
      {!mini ? (
        <button
          type="button"
          className="ps-white"
          onClick={() => {
            setMonth(today.slice(0, 7));
            setDay(today);
          }}
        >
          {t("Today")}
        </button>
      ) : null}
    </div>
  );
  const entries = (date: string): readonly CalendarTask[] => agenda.get(date) ?? [];
  const grid = (mini: boolean) => {
    const cells = !mini && calView === "week" ? visibleWeek : monthCells(month);
    const maxChips = calView === "week" ? 8 : 3;
    return (
      <div className={mini ? "ps-mini-grid" : calView === "week" ? "ps-month-grid is-week" : "ps-month-grid"}>
        {[1, 2, 3, 4, 5, 6, 7].map((date) => (
          <small key={date}>
            {new Intl.DateTimeFormat(locale, { weekday: mini ? "narrow" : "short", timeZone: "UTC" }).format(
              new Date(Date.UTC(2024, 0, date)),
            )}
          </small>
        ))}
        {cells.map((d) => {
          const items = entries(d);
          if (mini) {
            return (
              <button
                key={d}
                type="button"
                data-day={d}
                aria-label={`${d} · ${items.length}`}
                aria-pressed={day === d}
                aria-current={today === d ? "date" : undefined}
                className={d.startsWith(month) ? "" : "ps-other-month"}
                onClick={() => {
                  setMonth(d.slice(0, 7));
                  setDay(day === d ? "" : d);
                  p.change("content");
                  setLimit(12);
                }}
              >
                <span>{Number(d.slice(-2))}</span>
                {items.slice(0, 1).map((item) => (
                  <span key={item.id} className={`ps-calendar-line is-${item.status}`}>
                    <i />
                  </span>
                ))}
              </button>
            );
          }
          const extra = items.length - maxChips;
          return (
            <div
              key={d}
              data-day={d}
              aria-current={today === d ? "date" : undefined}
              data-selected={selected === d ? "true" : undefined}
              className={d.startsWith(month) || calView === "week" ? "ps-cal-cell" : "ps-cal-cell ps-other-month"}
            >
              <button
                type="button"
                className="ps-cal-day-btn"
                aria-label={`${d} · ${items.length}`}
                aria-pressed={selected === d}
                onClick={() => {
                  setMonth(d.slice(0, 7));
                  setDay(d);
                  setSelectedTaskId("");
                  setLimit(12);
                }}
              >
                <span>{Number(d.slice(-2))}</span>
                {extra > 0 ? <small>+{extra}</small> : null}
              </button>
              <div className="ps-cal-chips">
                {items.slice(0, maxChips).map((task) => {
                  const { Icon, label: statusLabel } = statusMeta[task.status];
                  return (
                    <button
                      key={task.id}
                      type="button"
                      className={`ps-task-chip is-${task.status}`}
                      data-status={task.status}
                      aria-pressed={selectedTaskId === task.id}
                      title={`${statusLabel} · ${task.label || t("Untitled Draft")}`}
                      onClick={() => {
                        setMonth(d.slice(0, 7));
                        setDay(d);
                        setSelectedTaskId(task.id);
                      }}
                    >
                      <Icon size={12} aria-hidden="true" />
                      <span>{task.label || t("Untitled Draft")}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  };
  const deleteDraftAction = (row: ContentEntry, className: string) => {
    const draftId = !p.closed && p.onDeleteDraft ? row.draft?.id : undefined;
    if (!draftId) return null;
    const confirming = confirmDeleteId === draftId;
    return (
      <div className={confirming ? `${className} is-confirming` : className}>
        {confirming ? (
          <>
            <button
              type="button"
              className="ps-row-del-cancel"
              disabled={busy === `del:${draftId}`}
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDeleteId("");
              }}
            >
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="ps-row-del-confirm"
              disabled={busy === `del:${draftId}`}
              onClick={(e) => {
                e.stopPropagation();
                void run(`del:${draftId}`, async () => {
                  await p.onDeleteDraft!(draftId);
                  setConfirmDeleteId("");
                  setSelectedIds((prev) => {
                    if (!prev.has(row.id)) return prev;
                    const next = new Set(prev);
                    next.delete(row.id);
                    return next;
                  });
                });
              }}
            >
              {t("Confirm Delete")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="ps-row-del-btn"
            aria-label={t("Delete")}
            title={t("Delete")}
            disabled={Boolean(busy) || p.addingFile}
            onClick={(e) => {
              e.stopPropagation();
              setConfirmDeleteId(draftId);
            }}
          >
            <Trash2 size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };
  const tile = (row: ContentEntry, idx?: number, withTriage = false) => {
    const label = row.title || t("No name");
    const draftDelete = !p.closed && p.onDeleteDraft && row.draft ? row.draft.id : undefined;
    const card = (
      <button
        type="button"
        className="ps-home-card"
        key={row.id}
        data-entry={row.id}
        data-kind={row.kind}
        aria-busy={busy === row.id}
        disabled={!!busy || p.addingFile || (p.closed && !row.draft)}
        onClick={() => void run(row.id, () => p.onOpen(row))}
      >
        <Artwork row={row} useFile={p.useFile} />
        <span className="ps-caption">
          <span className="ps-card-meta">
            <b>{kinds[row.kind]}</b>
            <time>{clock(dayKey(row.at, zone))}</time>
            {(row.languages?.length ?? 0) > 1 ? (
              <span className="ps-lang-pills" data-langs={row.languages?.join(",")}>
                {row.languages?.map((code) => compactLangTag(code)).join(" · ")}
              </span>
            ) : null}
            {busy === row.id ? <em>{t("Opening…")}</em> : row.draft?.scheduledAt ? <em>{t("Scheduled")}</em> : null}
          </span>
          <strong lang={row.lang}>{label}</strong>
          <small>
            {row.subtitle && row.subtitle !== label ? row.subtitle : (row.languages?.length ?? 0) > 1 ? "" : languageTitle(row.lang)}
          </small>
          {withTriage ? (
            <span className="ps-channel-pills">
              {entryChannelStates(row, triageChannels, p.notes, p.extensionState)
                .filter((pill) => pill.state !== "unsupported")
                .map((pill) => (
                  <span
                    key={pill.channel}
                    className={"ps-pill is-" + pill.state}
                    data-channel={pill.channel}
                    data-state={pill.state}
                    title={pill.error || pillText(pill.state)}
                  >
                    {pillMark(pill.state)} {pill.label}
                  </span>
                ))}
            </span>
          ) : null}
        </span>
      </button>
    );
    if (!withTriage) {
      if (!draftDelete) return card;
      return (
        <div className="ps-cover-tile" key={row.id} data-draft-tile={draftDelete}>
          {card}
          {deleteDraftAction(row, "ps-tile-delete")}
        </div>
      );
    }
    return (
      <div className="ps-list-row" key={row.id} data-focused={idx === focusedIndex ? "true" : undefined}>
        <input
          type="checkbox"
          className="ps-row-check"
          aria-label={t("Select {title}", { title: label })}
          checked={selectedIds.has(row.id)}
          onClick={(e) => e.stopPropagation()}
          onChange={() => toggleSelected(row.id)}
        />
        {card}
        {deleteDraftAction(row, "ps-row-delete")}
      </div>
    );
  };
  const note = (n: PublishedNote) => (
    <button type="button" className="ps-home-note" key={JSON.stringify([n.by, n.key])} onClick={() => p.onSent(n)}>
      <time>{clock(dayKey(n.at, zone))}</time>
      <span>
        <strong>{n.text || n.segments[0] || t("No name")}</strong>
        <small>{n.receipts.map((r) => [r.platform, r.handle].filter(Boolean).join(" · ")).join(" / ")}</small>
      </span>
      <ArrowRight size={17} />
    </button>
  );
  const search = (
    <label className="ps-home-search">
      <Search size={17} />
      <input
        type="search"
        aria-label={t("Search")}
        placeholder={t("Search content, speakers or events…")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setLimit(12);
        }}
      />
    </label>
  );
  const switchSection = (key: Shelf) => {
    if (key !== section) {
      setQuery("");
      setDay("");
      setLimit(12);
      p.change(key);
    }
  };
  const scopeTitle = currentScope.title;
  const agendaRows = entries(selected);
  const schedulableChoices = [
    ...rows
      .filter((r) => !r.draft?.scheduledAt && !r.draft?.withdrawn)
      .slice(0, 5)
      .map((r) => ({ key: `entry:${r.id}`, label: r.title || t("Untitled Draft"), icon: <Clock size={16} /> })),
    { key: "new:short", label: t("Photo & Text"), icon: <Plus size={16} /> },
    { key: "new:article", label: t("Article"), icon: <FileText size={16} /> },
  ];
  const openTaskRow = (task: CalendarTask): void => {
    if (task.row) {
      void run(task.row.id, () => p.onOpen(task.row!));
      return;
    }
    if (task.note) p.onSent(task.note);
  };
  return (
    <div ref={home} className="ps-home">
      <div className="ps-home-shell">
        <nav aria-label={t("Workspace")} className="ps-home-rail">
          {p.appSwitcher ? <div className="ps-app-switch">{p.appSwitcher}</div> : null}
          {p.scopes.length > 1 ? (
            <Select value={currentScope.key} onValueChange={p.chooseScope}>
              <SelectTrigger className="ps-workspace" title={scopeTitle} aria-label={t("Workspace") + " · " + scopeTitle}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end" className="ps-workspaces">
                {p.scopes.map((s) => (
                  <SelectItem key={s.key} value={s.key}>
                    <bdi>{s.title}</bdi>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <bdi className="ps-workspace-name" title={scopeTitle}>
              {scopeTitle}
            </bdi>
          )}
          <div className="ps-small-settings">{menu}</div>
          <div className="ps-home-nav">
            {(["content", "calendar", "replies", "history"] as const).map((key) => {
              const Icon = navIcons[key];
              return (
                <button
                  type="button"
                  key={key}
                  data-section={key}
                  onClick={() => switchSection(key)}
                  aria-current={key === section ? "page" : undefined}
                >
                  <Icon size={18} />
                  <span>{pages[key]}</span>
                  {key === "replies" && unreadRepliesCount > 0 ? <small>{unreadRepliesCount}</small> : null}
                  {key === "history" && p.notes.length > 0 ? <small>{p.notes.length}</small> : null}
                </button>
              );
            })}
          </div>
          <div className="ps-home-mini">
            {section === "calendar" ? (
              <div className="ps-legend">
                {statusOrder.map((st) => {
                  const { Icon, label } = statusMeta[st];
                  return (
                    <span key={st} className={`ps-legend-item is-${st}`}>
                      <Icon size={13} aria-hidden="true" />
                      <span>{label}</span>
                    </span>
                  );
                })}
              </div>
            ) : (
              <>
                {bar(true)}
                {grid(true)}
              </>
            )}
          </div>
          <div className="ps-home-foot">
            <button type="button" className="ps-rail-accounts" title={t("Channel Accounts")} onClick={p.settings}>
              <Link2 size={16} />
              <span>{t("Accounts")}</span>
              {connectedAccountCount > 0 ? <span className="ps-rail-count">{connectedAccountCount}</span> : null}
              {p.installed ? (
                <span
                  className={activeRunCount > 0 ? "ps-rail-live is-active" : "ps-rail-live"}
                  title={activeRunCount > 0 ? t("{n} active", { n: activeRunCount }) : t("Connected")}
                >
                  {activeRunCount > 0 ? activeRunCount : null}
                </span>
              ) : null}
            </button>
            <button type="button" className="ps-rail-theme" aria-label={t("Theme")} onClick={changeTheme}>
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
          </div>
        </nav>
        <main className="ps-home-body" tabIndex={-1} onKeyDown={onShelfKeyDown}>
          <header>
            <div>
              <h1>{pages[section]}</h1>
              {section === "content" ? (
                <button
                  type="button"
                  className="ps-recent"
                  aria-pressed={recent}
                  onClick={() => {
                    setRecent(!recent);
                    setLimit(12);
                  }}
                >
                  <Clock3 size={15} />
                  {t("Recent Edits")}
                  {recent ? <X size={14} /> : null}
                </button>
              ) : null}
            </div>
            {section === "content" ? search : null}
            <div className="ps-home-actions">
              {p.addingFile ? (
                <span role="status">{t("Saving…")}</span>
              ) : section === "replies" ? (
                <button type="button" className="ps-white" disabled={Boolean(p.loadingReplies)} onClick={() => p.onRefreshReplies?.()}>
                  <RefreshCw size={15} className={p.loadingReplies ? "is-spinning" : undefined} aria-hidden="true" />
                  <span>{p.loadingReplies ? t("Refreshing…") : t("Refresh")}</span>
                </button>
              ) : !p.closed && section === "calendar" ? (
                <Choice
                  title={t("Schedule")}
                  style="ps-home-new"
                  label={
                    <>
                      <Plus size={17} />
                      {t("Schedule")}
                    </>
                  }
                  choices={schedulableChoices}
                  onChoice={(key) => {
                    if (key === "new:short") void run("new", () => p.onNew("short"));
                    else if (key === "new:article") void run("new", () => p.onNew("article"));
                    else if (key.startsWith("entry:")) {
                      const entry = rows.find((r) => `entry:${r.id}` === key);
                      if (entry) void run(entry.id, () => p.onOpen(entry));
                    }
                  }}
                />
              ) : !p.closed ? (
                <Choice
                  title={t("New")}
                  style="ps-home-new"
                  label={
                    <>
                      <Plus size={17} />
                      {t("New")}
                    </>
                  }
                  choices={newFormats.map((key) => {
                    const Icon = glyphs[key];
                    return { key, label: kinds[key], icon: <Icon size={18} /> };
                  })}
                  onChoice={(key) => {
                    const format = newFormats.find((f) => f === key);
                    if (format) void run("new", () => p.onNew(format));
                  }}
                />
              ) : null}
              {p.cityStatus}
            </div>
          </header>
          {section === "calendar" ? (
            <>
              <div className="ps-calendar-bar">
                {bar(false)}
                <fieldset className="ps-switch-layout" aria-label={t("Calendar")}>
                  <button type="button" aria-pressed={calView === "month"} onClick={() => setCalView("month")}>
                    {t("Month")}
                  </button>
                  <button type="button" aria-pressed={calView === "week"} onClick={() => setCalView("week")}>
                    {t("Week")}
                  </button>
                </fieldset>
              </div>
              {grid(false)}
              <section className="ps-cal-legend" aria-label={t("Status")}>
                {statusOrder.map((st) => {
                  const { Icon, label } = statusMeta[st];
                  return (
                    <span key={st} className={`ps-legend-item is-${st}`} data-legend={st}>
                      <Icon size={13} aria-hidden="true" />
                      <span>{label}</span>
                    </span>
                  );
                })}
              </section>
              <div className="ps-calendar-bar">
                <h2>{clock(selected)}</h2>
              </div>
              <div className="ps-cal-day-list">
                {agendaRows.length ? (
                  agendaRows.map((task) => {
                    const { Icon, label: statusLabel } = statusMeta[task.status];
                    const draft = task.row?.draft;
                    const viewUrl = task.run?.targets.find((tg) => tg.publishedUrl)?.publishedUrl;
                    return (
                      <div
                        key={task.id}
                        className={`ps-cal-task-card is-${task.status}`}
                        data-task-id={task.id}
                        data-status={task.status}
                        data-focused={selectedTaskId === task.id ? "true" : undefined}
                      >
                        <div className="ps-cal-task-main">
                          <span className={`ps-task-badge is-${task.status}`}>
                            <Icon size={12} aria-hidden="true" />
                            {statusLabel}
                          </span>
                          <strong>{task.label || t("Untitled Draft")}</strong>
                          {task.platforms.length > 0 ? <small>{task.platforms.join(" · ")}</small> : null}
                        </div>
                        <div className="ps-cal-task-actions">
                          {task.status === "failed" && draft && !p.closed && p.onResumePartial ? (
                            <button type="button" className="ps-white" onClick={() => p.onResumePartial?.(draft)}>
                              {t("Retry")}
                            </button>
                          ) : null}
                          {task.status === "scheduled" && draft && !p.closed && p.onWithdrawSchedule ? (
                            <button type="button" className="ps-white" onClick={() => void p.onWithdrawSchedule?.(draft.id)}>
                              {t("Cancel")}
                            </button>
                          ) : null}
                          {viewUrl ? (
                            <a className="ps-white ps-cal-link" href={viewUrl} target="_blank" rel="noopener noreferrer">
                              {t("View")}
                            </a>
                          ) : null}
                          {task.row || task.note ? (
                            <button type="button" className="ps-white" onClick={() => openTaskRow(task)}>
                              {task.note ? t("View") : t("Open")}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <p>{t("Nothing on this day.")}</p>
                )}
              </div>
              {p.onReschedule && p.onWithdrawSchedule && p.onResumePartial && p.onSaveSlotTimes ? (
                <ScheduleQueue
                  now={p.now}
                  slotTimes={p.slotTimes ?? []}
                  drafts={p.drafts}
                  closed={p.closed}
                  t={t}
                  onOpenDraft={(draftId) => {
                    const target = p.drafts.find((d) => d.id === draftId);
                    if (target) {
                      const row = rows.find((r) => r.draft?.id === draftId) ?? {
                        id: `draft:${target.id}`,
                        kind: target.format === "article" ? "article" : "short",
                        at: target.updatedAt,
                        title: target.title || target.segments[0]?.text || "",
                        subtitle: "",
                        excerpt: "",
                        lang: "und",
                        draft: target,
                      };
                      void run(row.id, () => p.onOpen(row));
                    }
                  }}
                  onReschedule={p.onReschedule}
                  onWithdraw={p.onWithdrawSchedule}
                  onResumePartial={p.onResumePartial}
                  onSaveSlotTimes={p.onSaveSlotTimes}
                />
              ) : null}
            </>
          ) : section === "replies" ? (
            <RepliesShelf
              replies={p.replies ?? []}
              posted={p.notes}
              activeReplyUid={p.activeReplyUid ?? ""}
              {...(p.replyErrors ? { replyErrors: p.replyErrors } : {})}
              {...(p.aiAvailable !== undefined ? { aiAvailable: p.aiAvailable } : {})}
              t={t}
              onSelectReply={(uid) => p.onSelectReply?.(uid)}
              onSendReply={async (entry, text) => {
                if (p.onSendReply) await p.onSendReply(entry, text);
              }}
              {...(p.onDraftReply ? { onDraftReply: p.onDraftReply } : {})}
            />
          ) : section === "history" ? (
            <>
              {search}
              <div className="ps-row-list">
                {history.length ? history.slice(0, limit).map(note) : <p>{query ? t("No matches.") : t("No published posts yet.")}</p>}
              </div>
            </>
          ) : (
            <>
              <div className="ps-home-filters">
                <div className="ps-kind">
                  {(["all", "recap", ...formats] as const).map((key) => (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={kind === key}
                      onClick={() => {
                        setKind(key);
                        setLimit(12);
                      }}
                    >
                      {kinds[key]}
                    </button>
                  ))}
                </div>
                <div className="ps-switch-layout">
                  {(
                    [
                      { key: "covers", label: t("Covers"), Icon: LayoutGrid },
                      { key: "list", label: t("List"), Icon: List },
                      { key: "matrix", label: t("Matrix"), Icon: Table2 },
                      { key: "media", label: t("Media"), Icon: Images },
                    ] as const
                  ).map(({ key, label, Icon }) => (
                    <button
                      type="button"
                      key={key}
                      aria-pressed={layout === key}
                      aria-label={label}
                      title={label}
                      onClick={() => {
                        setLayout(key);
                        setFocusedIndex(-1);
                      }}
                    >
                      <Icon size={17} />
                    </button>
                  ))}
                </div>
              </div>
              {day ? (
                <button type="button" className="ps-day-filter ps-white" onClick={() => setDay("")}>
                  {clock(day)}
                  <X size={15} />
                </button>
              ) : null}
              {layout === "media" ? (
                mediaGroups.length ? (
                  <div className="ps-media-groups">
                    {mediaGroups.map((group) => (
                      <section className="ps-matrix-group" key={group.eventId}>
                        <div className="ps-matrix-head">
                          <h2>
                            {group.title || t("Other Works")}
                            <small>{group.items.length}</small>
                          </h2>
                        </div>
                        <div className="ps-media-grid">
                          {group.items.map((item) => (
                            <MediaTile
                              key={item.ref}
                              item={item}
                              selected={selectedMediaRefs.has(item.ref)}
                              disabled={Boolean(busy) || p.addingFile || p.closed}
                              useFile={p.useFile}
                              deckLabel={t("Deck")}
                              videoLabel={t("Video")}
                              onToggle={() => toggleMediaSelected(item.ref)}
                            />
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                ) : (
                  <div className="ps-home-empty">
                    <p>{query || day ? t("No matches.") : t("No media yet.")}</p>
                  </div>
                )
              ) : layout === "matrix" ? (
                filtered.length ? (
                  <div className="ps-matrix-wrap">
                    {matrixGroups.length > 1 ? (
                      <div className="ps-matrix-filters">
                        <button type="button" aria-pressed={eventScope === "all"} onClick={() => setEventScope("all")}>
                          {t("All Events")}
                        </button>
                        {matrixGroups.map((g) => (
                          <button
                            type="button"
                            key={g.eventId}
                            aria-pressed={eventScope === g.eventId}
                            onClick={() => setEventScope(g.eventId)}
                          >
                            {g.title || t("Other Works")}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {(() => {
                      let rowCursor = 0;
                      return visibleMatrixGroups.map((group) => (
                        <section className="ps-matrix-group" key={group.eventId}>
                          <div className="ps-matrix-head">
                            <h2>
                              {group.title || t("Other Works")}
                              <small>{group.entries.length}</small>
                            </h2>
                            {!p.closed ? (
                              <button
                                type="button"
                                className="ps-white"
                                disabled={Boolean(busy) || p.addingFile}
                                onClick={() => void queueBatch(group.entries, group.eventId === "__other__" ? undefined : group.eventId)}
                              >
                                {t("Queue Event")}
                              </button>
                            ) : null}
                          </div>
                          <div className="ps-matrix-scroll">
                            <table className="ps-matrix-table">
                              <thead>
                                <tr>
                                  <th className="ps-matrix-check" />
                                  <th>{t("Work")}</th>
                                  {triageChannels.map((ch) => (
                                    <th className="ps-matrix-cell" key={ch.key}>
                                      {ch.label}
                                      {ch.handle ? <small>@{ch.handle}</small> : null}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {group.entries.map((row) => {
                                  const rowIndex = rowCursor++;
                                  const label = row.title || t("No name");
                                  const pills = entryChannelStates(row, triageChannels, p.notes, p.extensionState);
                                  return (
                                    <tr key={row.id} data-focused={rowIndex === focusedIndex ? "true" : undefined}>
                                      <td className="ps-matrix-check">
                                        <input
                                          type="checkbox"
                                          className="ps-row-check"
                                          aria-label={t("Select {title}", { title: label })}
                                          checked={selectedIds.has(row.id)}
                                          onChange={() => toggleSelected(row.id)}
                                        />
                                      </td>
                                      <td>
                                        <button
                                          type="button"
                                          className="ps-matrix-work"
                                          data-entry={row.id}
                                          disabled={Boolean(busy) || p.addingFile || (p.closed && !row.draft)}
                                          onClick={() => void run(row.id, () => p.onOpen(row))}
                                        >
                                          <strong lang={row.lang}>{label}</strong>
                                          <small>
                                            {kinds[row.kind]} · {clock(dayKey(row.at, zone))}
                                          </small>
                                        </button>
                                      </td>
                                      {pills.map((pill) => (
                                        <td
                                          className="ps-matrix-cell"
                                          key={pill.channel}
                                          data-channel={pill.channel}
                                          data-state={pill.state}
                                        >
                                          {pill.state === "unsupported" ? (
                                            <span className="ps-matrix-na">—</span>
                                          ) : pill.state === "sent" ? (
                                            pill.url ? (
                                              <a className="ps-pill is-sent" href={pill.url} target="_blank" rel="noopener noreferrer">
                                                {t("Sent")} ↗
                                              </a>
                                            ) : (
                                              <span className="ps-pill is-sent">✓ {t("Sent")}</span>
                                            )
                                          ) : pill.state === "queued" || pill.state === "ready" ? (
                                            <button
                                              type="button"
                                              className={"ps-pill is-" + pill.state}
                                              onClick={() => void run(row.id, () => p.onOpen(row))}
                                            >
                                              {pillText(pill.state)}
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              className="ps-pill is-pending"
                                              aria-label={t("Queue {title} on {channel}", { title: label, channel: pill.label })}
                                              disabled={Boolean(busy) || p.addingFile || (p.closed && !row.draft)}
                                              onClick={() => void queueBatch([row], materialEvent(row.source) ?? row.draft?.event)}
                                            >
                                              +
                                            </button>
                                          )}
                                        </td>
                                      ))}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </section>
                      ));
                    })()}
                  </div>
                ) : (
                  <div className="ps-home-empty">
                    <p>{!rows.length ? t("No content yet.") : t("No matches.")}</p>
                    {rows.length ? (
                      <button
                        type="button"
                        className="ps-white"
                        onClick={() => {
                          setKind("all");
                          setDay("");
                          setRecent(false);
                          setQuery("");
                        }}
                      >
                        {t("Clear Filters")}
                      </button>
                    ) : null}
                  </div>
                )
              ) : filtered.length ? (
                <div className={layout === "list" ? "ps-row-list" : "ps-covers"}>
                  {filtered.slice(0, limit).map((row, idx) => tile(row, idx, layout === "list"))}
                </div>
              ) : (
                <div className="ps-home-empty">
                  <p>{!rows.length ? t("No content yet.") : t("No matches.")}</p>
                  {rows.length ? (
                    <button
                      type="button"
                      className="ps-white"
                      onClick={() => {
                        setKind("all");
                        setDay("");
                        setRecent(false);
                        setQuery("");
                      }}
                    >
                      {t("Clear Filters")}
                    </button>
                  ) : null}
                </div>
              )}
              {(layout === "list" || layout === "matrix") && selectedEntries.length > 0 ? (
                <section className="ps-batch-dock" aria-label={t("{n} selected", { n: selectedEntries.length })}>
                  <strong>{t("{n} selected", { n: selectedEntries.length })}</strong>
                  <button type="button" className="ps-white" onClick={() => setSelectedIds(new Set())}>
                    {t("Clear")}
                  </button>
                  <button
                    type="button"
                    className="ps-home-new"
                    disabled={Boolean(busy) || p.addingFile}
                    onClick={() => void queueBatch(selectedEntries)}
                  >
                    {t("Queue in ZuPost")}
                  </button>
                </section>
              ) : null}
              {layout === "media" && selectedMediaItems.length > 0 ? (
                <section className="ps-batch-dock" aria-label={t("{n} selected", { n: selectedMediaItems.length })}>
                  <strong>{t("{n} selected", { n: selectedMediaItems.length })}</strong>
                  <button type="button" className="ps-white" onClick={() => setSelectedMediaRefs(new Set())}>
                    {t("Clear")}
                  </button>
                  <button
                    type="button"
                    className="ps-white"
                    disabled={Boolean(busy) || p.addingFile || p.closed}
                    onClick={() => void composeMedia("short")}
                  >
                    {t("To Thread")}
                  </button>
                  <button
                    type="button"
                    className="ps-home-new"
                    disabled={Boolean(busy) || p.addingFile || p.closed}
                    onClick={() => void composeMedia("article")}
                  >
                    {t("New Article")}
                  </button>
                </section>
              ) : null}
            </>
          )}
          {section === "history" || (section === "content" && (layout === "covers" || layout === "list"))
            ? limit < (section === "content" ? filtered : history).length && (
                <button className="ps-more ps-white" type="button" onClick={() => setLimit(limit + 12)}>
                  {t("Show More")}
                </button>
              )
            : null}
        </main>
      </div>
    </div>
  );
}
