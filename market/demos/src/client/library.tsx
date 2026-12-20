import { Fragment, type ReactNode, useMemo, useRef, useState } from "react";
import { type LibraryItem, libraryItems } from "../library.ts";
import { type DemosTaskDetail, deliverableToMarkdown } from "../model.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import { downloadMessageFile } from "./message-export.ts";
import { type DemosFace, type DemosProps, type DemosTranslator, deliverableKindLabel, formatBytes, isRecapDeliverable } from "./shared.ts";
import type { DemosUiActions, DemosUiState, LibraryFilter } from "./store.ts";
import "./library.css";

const PAGE_SIZE = 40;
const INITIAL = { date: true, descending: true, stars: false, source: "all" };

interface LibraryProps {
  readonly bot: string;
  readonly tasks: readonly DemosTaskDetail[];
  readonly activeJob: string | undefined;
  readonly starredItems: readonly string[];
  readonly ui: DemosUiState;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly toast: DemosProps["toast"];
  readonly useFile: DemosProps["useFile"];
  readonly t: DemosTranslator;
}

function libraryCategory(item: LibraryItem): Exclude<LibraryFilter, "all"> {
  if (item.kind === "page") return "pages";
  if (item.kind === "file" && /^(?:image|audio|video)\//i.test(item.blob.mime)) return "media";
  return /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp|aac|flac|m4a|mp3|ogg|opus|wav|avi|m4v|mkv|mov|mp4|webm)$/i.test(item.title)
    ? "media"
    : "files";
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

export function BotLibrary({ bot, tasks, activeJob, starredItems, ui, uiActions, configure, toast, useFile, t }: LibraryProps): ReactNode {
  const [sort, setSort] = useState(INITIAL);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [saving, setSaving] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const entries = useMemo(() => libraryItems(tasks, bot), [tasks, bot]);
  const taskByJob = useMemo(() => new Map(tasks.map((task) => [task.job, task])), [tasks]);
  const pageLabel = (item: Extract<LibraryItem, { kind: "page" }>): string => {
    if (item.page.kind === "post_article") {
      const task = taskByJob.get(item.job);
      return isRecapDeliverable(item.page, task) ? t("Recap") : t("Article");
    }
    return deliverableKindLabel(item.page.kind, t);
  };
  const stars = new Set(starredItems);
  const query = ui.libraryQuery.trim().toLocaleLowerCase();
  const categories = new Set(entries.map(libraryCategory));
  const filter = categories.size > 1 && ui.libraryFilter !== "all" && categories.has(ui.libraryFilter) ? ui.libraryFilter : "all";
  const options = [
    { id: "all", label: t("All") },
    { id: "pages", label: t("Pages") },
    { id: "media", label: t("Media") },
    { id: "files", label: t("Files") },
  ] satisfies readonly { id: LibraryFilter; label: string }[];
  const activeFilter = filter !== "all" || sort.stars;
  const matches = entries.filter((item) => {
    if (sort.stars && !stars.has(item.id)) return false;
    if (filter !== "all" && libraryCategory(item) !== filter) return false;
    if ((filter === "files" || filter === "media") && sort.source !== "all" && item.kind !== sort.source) return false;
    if (!query || item.title.toLocaleLowerCase().includes(query)) return true;
    if (item.kind === "page") return pageLabel(item).toLocaleLowerCase().includes(query);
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
            {filter === "files" || filter === "media" ? (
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
      {categories.size > 1 ? (
        <fieldset className="dm-lib-filters" aria-label={t("Filter")}>
          {options
            .filter((opt) => opt.id === "all" || categories.has(opt.id))
            .map((opt) => (
              <button
                type="button"
                key={opt.id}
                className="dm-lib-pill"
                aria-pressed={filter === opt.id}
                onClick={() => {
                  setLimit(PAGE_SIZE);
                  uiActions.setLibraryFilter(opt.id);
                  setSort({ ...sort, source: "all" });
                }}
              >
                {opt.label}
              </button>
            ))}
        </fieldset>
      ) : null}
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
            <div className="dm-library-entry">
              {item.kind === "attachment" ? (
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
                    <span className="dm-work-sub">{pageLabel(item)}</span>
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
