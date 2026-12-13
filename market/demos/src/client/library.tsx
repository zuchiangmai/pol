import { Fragment, type ReactNode, useMemo, useRef, useState } from "react";
import { type LibraryItem, libraryItems } from "../library.ts";
import { type DemosMemoryItem, type DemosTaskDetail, deliverableToMarkdown } from "../model.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import { downloadMessageFile } from "./message-export.ts";
import { type DemosFace, type DemosProps, type DemosTranslator, deliverableKindLabel, formatBytes } from "./shared.ts";
import type { DemosUiActions, DemosUiState, LibraryFilter } from "./store.ts";
import "./library.css";

const PAGE_SIZE = 40;
const INITIAL = { date: true, descending: true, stars: false, source: "all" };

interface LibraryProps {
  readonly bot: string;
  readonly tasks: readonly DemosTaskDetail[];
  readonly activeJob: string | undefined;
  readonly memories: readonly DemosMemoryItem[];
  readonly starredItems: readonly string[];
  readonly busy: boolean;
  readonly ui: DemosUiState;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly forget: (id: string) => Promise<void>;
  readonly toast: DemosProps["toast"];
  readonly useFile: DemosProps["useFile"];
  readonly t: DemosTranslator;
}

function LibraryFile({
  item,
  useFile,
  openPage,
  t,
}: {
  readonly item: Extract<LibraryItem, { kind: "file" }>;
  readonly useFile: DemosProps["useFile"];
  readonly openPage: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const { blob } = item;
  const image = blob.mime.startsWith("image/");
  const url = useFile(blob.cid, image ? blob.mime : "application/octet-stream");
  const [failed, setFailed] = useState<string>();
  const download = item.title.replace(/[\\/:*?"<>|]/g, "-");
  const info = [blob.size > 0 ? formatBytes(blob.size) : "", item.page.title].filter(Boolean).join(" · ");
  return (
    <>
      <button type="button" className="dm-file-open" onClick={openPage}>
        {url && image && url !== failed ? (
          <img className="dm-file-thumb" alt="" src={url} loading="lazy" onError={() => setFailed(url)} />
        ) : (
          <span className="dm-file-thumb">
            <DrawerIcon icon="file" />
          </span>
        )}
        <span className="dm-work-main">
          <span className="dm-work-title" dir="auto">
            {item.title}
          </span>
          <span className="dm-work-sub" dir="auto">
            {info}
          </span>
        </span>
      </button>
      {url ? (
        <a className="dm-file-tool" href={url} download={download} aria-label={t("Download {name}", { name: item.title })}>
          <DrawerIcon icon="download" />
        </a>
      ) : null}
    </>
  );
}

function LibrarySource({
  item,
  activeJob,
  uiActions,
  t,
}: {
  readonly item: Extract<LibraryItem, { kind: "attachment" }>;
  readonly activeJob: string | undefined;
  readonly uiActions: DemosUiActions;
  readonly t: DemosTranslator;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="dm-library-source">
      <button
        type="button"
        className="dm-file-open"
        onClick={(e) => {
          const target =
            item.job === activeJob
              ? e.currentTarget.closest(".dm-shell")?.querySelector<HTMLElement>(`.dm-stage [data-user-seq="${item.seq}"]`)
              : undefined;
          if (!target) {
            setExpanded(!expanded);
            return;
          }
          uiActions.setDrawerOpen(false);
          requestAnimationFrame(() => {
            if (!target.isConnected) return;
            target.scrollIntoView({ block: "center" });
            target.tabIndex = -1;
            target.focus({ preventScroll: true });
          });
        }}
      >
        <span className="dm-file-thumb">
          <DrawerIcon icon="attachment" />
        </span>
        <span className="dm-work-main">
          <span className="dm-work-title" dir="auto">
            {item.title}
          </span>
          <span className="dm-work-sub">{expanded ? t("Hide Message") : t("View Message")}</span>
        </span>
      </button>
      {expanded ? <blockquote dir="auto">{item.message || item.title}</blockquote> : null}
    </div>
  );
}

function period(at: number, monday: number, previous: number, t: DemosTranslator): string {
  if (at >= monday) return t("This Week");
  if (at >= previous) return t("Last Week");
  return t("Earlier");
}

export function BotLibrary({
  bot,
  tasks,
  activeJob,
  memories,
  starredItems,
  busy,
  ui,
  uiActions,
  configure,
  forget,
  toast,
  useFile,
  t,
}: LibraryProps): ReactNode {
  const [sort, setSort] = useState(INITIAL);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [saving, setSaving] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const entries = useMemo(() => libraryItems(tasks, memories, bot), [tasks, memories, bot]);
  const stars = new Set(starredItems);
  const query = ui.libraryQuery.trim().toLocaleLowerCase();
  const options = [
    { id: "all", label: t("All") },
    { id: "pages", label: t("Pages") },
    { id: "files", label: t("Files") },
    { id: "skills", label: t("Skills") },
    { id: "memories", label: t("Memories") },
  ] satisfies readonly { id: LibraryFilter; label: string }[];
  const activeFilter = ui.libraryFilter !== "all" || sort.stars;
  const matches = entries.filter((item) => {
    if (sort.stars && !stars.has(item.id)) return false;
    const file = item.kind === "file" || item.kind === "attachment";
    if (ui.libraryFilter === "files" && (!file || (sort.source !== "all" && item.kind !== sort.source))) return false;
    if (ui.libraryFilter === "pages" && item.kind !== "page") return false;
    if (ui.libraryFilter === "skills" && (item.kind !== "memory" || !item.skill)) return false;
    if (ui.libraryFilter === "memories" && (item.kind !== "memory" || item.skill)) return false;
    if (!query || item.title.toLocaleLowerCase().includes(query)) return true;
    if (item.kind === "memory") return [item.memory.topic, item.memory.text].some((v) => v.toLocaleLowerCase().includes(query));
    if (item.kind === "page") return deliverableKindLabel(item.page.kind, t).toLocaleLowerCase().includes(query);
    return item.kind === "file" && item.blob.alt?.toLocaleLowerCase().includes(query);
  });
  const collator = new Intl.Collator(globalThis.document?.documentElement.lang || undefined, { numeric: true, sensitivity: "base" });
  matches.sort((a, b) => {
    const order = sort.date ? a.at - b.at : collator.compare(a.title, b.title);
    return (sort.descending ? -order : order) || a.id.localeCompare(b.id);
  });
  const week = new Date();
  week.setHours(0, 0, 0, 0);
  const monday = week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
  const previous = week.setDate(week.getDate() - 7);
  const mark = async (item: LibraryItem, starred: boolean): Promise<void> => {
    setSaving(true);
    try {
      const result = await configure({ libraryStar: { bot, id: item.id, starred } });
      if (!result.ok) toast(result.error.code === "invalid" ? t("You’ve reached the star limit.") : t("Couldn’t save the star."), true);
    } catch {
      toast(t("Couldn’t save the star."), true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="dm-lib-pane">
      <div className="dm-file-bar">
        <label className="dm-lib-search">
          <DrawerIcon icon="search" />
          <input
            type="search"
            className="dm-lib-search-input"
            aria-label={t("Search Library")}
            placeholder={t("Search")}
            value={ui.libraryQuery}
            onChange={(e) => {
              setLimit(PAGE_SIZE);
              uiActions.setLibraryQuery(e.target.value);
            }}
          />
        </label>
        <fieldset
          className="dm-file-sort"
          aria-label={t("Sort and Filter")}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setShowOptions(false);
          }}
          onKeyDown={(e) => {
            if (showOptions && e.key === "Escape") {
              e.stopPropagation();
              setShowOptions(false);
              trigger.current?.focus();
            }
          }}
        >
          <button
            ref={trigger}
            type="button"
            className="dm-file-tool"
            aria-label={t("Sort and Filter")}
            aria-expanded={showOptions}
            data-filtered={activeFilter}
            onClick={(e) => {
              e.currentTarget.focus();
              setShowOptions(!showOptions);
            }}
          >
            <DrawerIcon icon="filter" />
          </button>
          <div className="dm-file-options" hidden={!showOptions}>
            <label>
              {t("Sort by")}
              <select value={sort.date ? "date" : "name"} onChange={(e) => setSort({ ...sort, date: e.target.value === "date" })}>
                <option value="date">{t("Date")}</option>
                <option value="name">{t("Name")}</option>
              </select>
            </label>
            <label>
              {t("Order")}
              <select
                value={sort.descending ? "desc" : "asc"}
                onChange={(e) => setSort({ ...sort, descending: e.target.value === "desc" })}
              >
                <option value="desc">{t("Descending")}</option>
                <option value="asc">{t("Ascending")}</option>
              </select>
            </label>
            <fieldset className="dm-lib-filters" aria-label={t("Filter")}>
              {options.map((opt) => (
                <button
                  type="button"
                  key={opt.id}
                  className="dm-lib-pill"
                  aria-pressed={ui.libraryFilter === opt.id}
                  onClick={() => {
                    uiActions.setLibraryFilter(opt.id);
                    setSort({ ...sort, source: "all" });
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </fieldset>
            {ui.libraryFilter === "files" ? (
              <label>
                {t("Type")}
                <select value={sort.source} onChange={(e) => setSort({ ...sort, source: e.target.value })}>
                  <option value="all">{t("All Files")}</option>
                  <option value="file">{t("Generated Files")}</option>
                  <option value="attachment">{t("Attachments")}</option>
                </select>
              </label>
            ) : null}
            <label>
              {t("Starred")}
              <input type="checkbox" checked={sort.stars} onChange={(e) => setSort({ ...sort, stars: e.target.checked })} />
            </label>
          </div>
        </fieldset>
      </div>
      {matches.length === 0 ? (
        <div className="dm-empty">
          <p>{entries.length > 0 ? t("No results.") : t("No items in Library yet.")}</p>
          {query || activeFilter ? (
            <button
              type="button"
              className="dm-mini-link"
              onClick={() => {
                uiActions.setLibraryQuery("");
                uiActions.setLibraryFilter("all");
                setSort(INITIAL);
              }}
            >
              {t("Show All")}
            </button>
          ) : null}
        </div>
      ) : null}
      {matches.slice(0, limit).map((item, i) => {
        const prior = matches[i - 1];
        const heading = period(item.at, monday, previous, t);
        const starred = stars.has(item.id);
        const openPage = () => {
          if (item.kind === "file" || item.kind === "page") uiActions.openCanvas({ job: item.job, deliverableId: item.page.id });
        };
        return (
          <Fragment key={item.id}>
            {sort.date && (!prior || period(prior.at, monday, previous, t) !== heading) ? (
              <h3 className="dm-library-period">{heading}</h3>
            ) : null}
            <div className="dm-library-entry" data-memory-id={item.kind === "memory" ? item.memory.id : undefined}>
              {item.kind === "memory" ? (
                <div className="dm-file-memory">
                  <span className="dm-file-thumb">
                    <DrawerIcon icon={item.skill ? "skill" : "memory"} />
                  </span>
                  <div className="dm-work-main">
                    <span dir="auto" className="dm-work-title">
                      {item.title}
                    </span>
                    <span dir="auto" className="dm-work-sub">
                      {item.skill ? item.memory.text : item.memory.topic}
                    </span>
                    <div className="dm-acts">
                      {item.skill ? (
                        <button
                          type="button"
                          className="dm-mini-link"
                          onClick={() => uiActions.setDraft(bot, t("Use skill “{name}”: ", { name: item.title }))}
                        >
                          {t("Use Skill")}
                        </button>
                      ) : null}
                      <button type="button" className="dm-mini-link" disabled={busy} onClick={() => void forget(item.memory.id)}>
                        {t("Forget")}
                      </button>
                    </div>
                  </div>
                </div>
              ) : item.kind === "attachment" ? (
                <LibrarySource item={item} activeJob={activeJob} uiActions={uiActions} t={t} />
              ) : item.kind === "file" ? (
                <LibraryFile item={item} useFile={useFile} openPage={openPage} t={t} />
              ) : (
                <button type="button" className="dm-file-open" onClick={openPage}>
                  <span className="dm-file-thumb">
                    <DrawerIcon icon="page" />
                  </span>
                  <span className="dm-work-main">
                    <span className="dm-work-title" dir="auto">
                      {item.title}
                    </span>
                    <span className="dm-work-sub">{deliverableKindLabel(item.page.kind, t)}</span>
                  </span>
                </button>
              )}
              {item.kind === "page" ? (
                <button
                  type="button"
                  className="dm-file-tool"
                  aria-label={t("Download {name}", { name: item.title })}
                  onClick={() => {
                    if (!downloadMessageFile(item.title, deliverableToMarkdown(item.page), "md")) toast(t("Couldn’t download file."), true);
                  }}
                >
                  <DrawerIcon icon="download" />
                </button>
              ) : null}
              <button
                type="button"
                className="dm-file-tool dm-file-star"
                aria-pressed={starred}
                disabled={saving}
                aria-label={starred ? t("Unstar {name}", { name: item.title }) : t("Star {name}", { name: item.title })}
                onClick={() => void mark(item, !starred)}
              >
                <DrawerIcon icon="star" filled={starred} />
              </button>
            </div>
          </Fragment>
        );
      })}
      {matches.length > limit ? (
        <button type="button" className="dm-pill-btn" onClick={() => setLimit(limit + PAGE_SIZE)}>
          {t("Show More")}
        </button>
      ) : null}
    </section>
  );
}
