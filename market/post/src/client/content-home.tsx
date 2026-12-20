import { lang } from "@pol/locale/words";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import {
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileText,
  History,
  LayoutGrid,
  Link2,
  List,
  MessageCircle,
  Moon,
  Play,
  Plus,
  Podcast,
  Search,
  SlidersHorizontal,
  Sun,
  Video,
  X,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MaterialItem, PostDraft, PublishedNote } from "../model.ts";
import {
  type ArticlePreviews,
  type ContentEntry,
  type ContentKind,
  contentAgenda,
  dayKey,
  monthCells,
  moveMonth,
  shelfEntries,
} from "./content.ts";
import { languageName } from "./edition-sheet.tsx";
import type { PostTranslate } from "./loupe.tsx";
import "./content-home.css";

export type Shelf = "content" | "calendar" | "history";
interface HomeProps {
  appSwitcher: ReactNode;
  section: Shelf;
  visible: boolean;
  addingFile: boolean;
  change: (section: Shelf) => void;
  closed: boolean;
  linked: boolean;
  installed: boolean;
  scope: string;
  scopes: readonly { key: string; title: string }[];
  chooseScope: (key: string) => void;
  settings: () => void;
  studio: () => void;
  inbox: () => void;
  plans: () => void;
  items: readonly MaterialItem[];
  previews: ArticlePreviews;
  drafts: readonly PostDraft[];
  notes: readonly PublishedNote[];
  now: number;
  zone: number;
  useFile: (cid: string, type: string) => string | undefined;
  onOpen: (entry: ContentEntry) => Promise<void>;
  onNew: (kind: Exclude<ContentKind, "recap">) => Promise<void>;
  onSent: (note: PublishedNote) => void;
  t: PostTranslate;
  toast: (text: string) => void;
}

const formats = ["short", "video", "article", "podcast"] as const;
const glyphs = { recap: FileText, short: MessageCircle, video: Video, article: FileText, podcast: Podcast };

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
      {row.kind === "video" || row.kind === "podcast" ? (
        <span className="ps-runtime">
          {row.kind === "video" ? <Play size={12} fill="currentColor" /> : <Podcast size={13} />}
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
  const [recent, setRecent] = useState(false);
  const [onlyPosts, setOnlyPosts] = useState(false);
  const [kind, setKind] = useState<"all" | ContentKind>("all");
  const [list, setList] = useState(false);
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("");
  const [limit, setLimit] = useState(12);
  const [busy, setBusy] = useState("");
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
  const rows = useMemo(() => shelfEntries(p.drafts, p.items, p.previews), [p.drafts, p.items, p.previews]);
  const languages = useMemo(() => [...new Set(rows.map((row) => row.lang).filter((l) => l !== "und"))], [rows]);
  const locale = lang();
  const picked = languages.includes(language)
    ? language
    : (languages.find((l) => l === locale) ?? languages.find((l) => l.split("-")[0] === locale.split("-")[0]) ?? languages[0] ?? "und");
  const versionRows = useMemo(() => rows.filter((row) => row.lang === picked || row.lang === "und"), [rows, picked]);
  const agenda = useMemo(() => contentAgenda(versionRows, p.notes, zone), [versionRows, p.notes, zone]);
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
    article: t("Article"),
    podcast: t("Podcast"),
  };
  const pages = { content: t("Content"), calendar: t("Calendar"), history: t("Publishing History") };
  const navIcons = { content: LayoutGrid, calendar: CalendarDays, history: History };
  const listQuery = query.toLocaleLowerCase().trim();
  const filtered = versionRows.filter(
    (row) =>
      (!recent || row.draft) &&
      (kind === "all" || row.kind === kind) &&
      (!day || dayKey(row.at, zone) === day) &&
      (!listQuery ||
        [row.title, row.excerpt, row.subtitle, row.source?.eventTitle, row.source?.title, ...(row.draft?.creator ?? []).map((c) => c.name)]
          .join(" ")
          .toLocaleLowerCase()
          .includes(listQuery)),
  );
  const history = p.notes.filter(
    (n) => !listQuery || [n.text, ...n.segments, ...n.receipts.map((r) => r.handle)].join(" ").toLocaleLowerCase().includes(listQuery),
  );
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
    { key: "studio", label: t("Studio") },
    { key: "plans", label: t("Schedule") },
    { key: "inbox", label: t("Inbox") },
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
        else if (key === "plans") p.plans();
        else if (key === "inbox") p.inbox();
        else if (key === "theme") changeTheme();
        else p.studio();
      }}
    />
  );
  const versions = languages.length ? (
    <div className="ps-language">
      <span>{t("Draft Language")}</span>
      <Choice
        title={t("Draft Language") + " · " + languageTitle(picked)}
        style="ps-white"
        label={
          <>
            {languageTitle(picked)}
            <ChevronDown size={15} />
          </>
        }
        value={picked}
        choices={languages.map((code) => ({ key: code, label: languageTitle(code) }))}
        onChoice={(value) => {
          setLanguage(value);
          setLimit(12);
        }}
      />
    </div>
  ) : null;
  const currentScope = p.scopes.find((s) => s.key === p.scope) ?? p.scopes[0] ?? { key: "me", title: t("Personal") };
  const bar = (mini: boolean) => (
    <div className="ps-home-month">
      <button type="button" onClick={() => p.change("calendar")}>
        {clock(month + "-01", true)}
      </button>
      <button
        type="button"
        aria-label={t("Previous Month")}
        onClick={() => {
          setMonth(moveMonth(month, -1));
          setDay("");
        }}
      >
        <ChevronLeft size={17} />
      </button>
      <button
        type="button"
        aria-label={t("Next Month")}
        onClick={() => {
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
  const entries = (date: string) => (agenda.get(date) ?? []).filter((e) => section !== "calendar" || !onlyPosts || e.kind !== "event");
  const grid = (mini: boolean) => (
    <div className={mini ? "ps-mini-grid" : "ps-month-grid"}>
      {[1, 2, 3, 4, 5, 6, 7].map((date) => (
        <small key={date}>
          {new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, date)))}
        </small>
      ))}
      {monthCells(month).map((d) => {
        const items = entries(d);
        return (
          <button
            key={d}
            type="button"
            data-day={d}
            aria-label={d + " · " + items.length}
            aria-pressed={(mini ? day : selected) === d}
            aria-current={today === d ? "date" : undefined}
            className={d.startsWith(month) ? "" : "ps-other-month"}
            onClick={() => {
              setMonth(d.slice(0, 7));
              setDay(day === d && mini ? "" : d);
              if (mini) p.change("content");
              setLimit(12);
            }}
          >
            <span>
              {Number(d.slice(-2))}
              {!mini && items.length > 2 ? <small>+{items.length - 2}</small> : null}
            </span>
            {items.slice(0, mini ? 1 : 2).map((item) => (
              <span
                key={JSON.stringify([item.kind, item.row?.id, item.note?.by, item.note?.key])}
                className={"ps-calendar-line " + item.kind}
              >
                <i />
                {mini ? null : <span>{item.label}</span>}
              </span>
            ))}
          </button>
        );
      })}
    </div>
  );
  const tile = (row: ContentEntry) => (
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
          {busy === row.id ? <em>{t("Opening…")}</em> : row.draft?.scheduledAt ? <em>{t("Scheduled")}</em> : null}
        </span>
        <strong lang={row.lang}>{row.title || t("No name")}</strong>
        <small>{row.subtitle || languageTitle(row.lang)}</small>
      </span>
    </button>
  );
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
            {(["content", "calendar", "history"] as const).map((key) => {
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
                  {pages[key]}
                  {key === "history" && p.notes.length > 0 ? <small>{p.notes.length}</small> : null}
                </button>
              );
            })}
          </div>
          <div className="ps-home-mini">
            {section === "calendar" ? (
              <div className="ps-legend">
                <span className="ps-calendar-line event">
                  <i />
                  {t("Event")}
                </span>
                <span className="ps-calendar-line plan">
                  <i />
                  {t("Scheduled")}
                </span>
                <span className="ps-calendar-line sent">
                  <i />
                  {t("Published")}
                </span>
              </div>
            ) : (
              <>
                {bar(true)}
                {grid(true)}
              </>
            )}
          </div>
          <div className="ps-home-foot">
            <button type="button" onClick={p.settings}>
              <Link2 size={16} />
              {t("Channel Accounts")}
            </button>
            <button type="button" aria-label={t("Theme")} onClick={changeTheme}>
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            {menu}
          </div>
        </nav>
        <main className="ps-home-body">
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
              <button type="button" className="ps-bind" onClick={p.settings}>
                <Link2 size={16} />
                {p.installed && p.linked ? "ZuPost" : t("Link Account")}
              </button>
              {p.addingFile ? (
                <span role="status">{t("Saving…")}</span>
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
                  choices={formats.map((key) => {
                    const Icon = glyphs[key];
                    return { key, label: kinds[key], icon: <Icon size={18} /> };
                  })}
                  onChoice={(key) => {
                    const format = formats.find((f) => f === key);
                    if (format) void run("new", () => p.onNew(format));
                  }}
                />
              ) : null}
            </div>
          </header>
          {section === "calendar" ? (
            <>
              <div className="ps-calendar-bar">
                {bar(false)}
                <div className="ps-switch-layout">
                  <button type="button" aria-pressed={!onlyPosts} onClick={() => setOnlyPosts(false)}>
                    {t("Events & Posts")}
                  </button>
                  <button type="button" aria-pressed={onlyPosts} onClick={() => setOnlyPosts(true)}>
                    {t("Posts Only")}
                  </button>
                </div>
              </div>
              {grid(false)}
              <div className="ps-calendar-bar">
                <h2>{clock(selected)}</h2>
                {versions}
              </div>
              <div className="ps-row-list">
                {agendaRows.length ? (
                  agendaRows.map((item) => (item.row ? tile(item.row) : item.note ? note(item.note) : null))
                ) : (
                  <p>{t("Nothing on this day.")}</p>
                )}
              </div>
            </>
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
                {versions}
                <div className="ps-switch-layout">
                  {[false, true].map((mode) => (
                    <button
                      key={String(mode)}
                      type="button"
                      aria-pressed={list === mode}
                      aria-label={mode ? t("List") : t("Covers")}
                      onClick={() => setList(mode)}
                    >
                      {mode ? <List size={17} /> : <LayoutGrid size={17} />}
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
              {filtered.length ? (
                <div className={list ? "ps-row-list" : "ps-covers"}>{filtered.slice(0, limit).map(tile)}</div>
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
            </>
          )}
          {section !== "calendar" && limit < (section === "content" ? filtered : history).length ? (
            <button className="ps-more ps-white" type="button" onClick={() => setLimit(limit + 12)}>
              {t("Show More")}
            </button>
          ) : null}
        </main>
      </div>
    </div>
  );
}
