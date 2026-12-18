import { fmt, lang } from "@pol/locale/words";
import { Calendar } from "@pol/ui-kit/calendar";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Sheet } from "@pol/ui-kit/sheet";
import { CalendarDays, Search, Settings, SlidersHorizontal } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ShowcaseEvent, ShowcasePhoto } from "../model.ts";
import { wall } from "../when.ts";
import { CHECK_ICON, CLOSE_ICON, DOWN_ICON } from "./icons.tsx";
import type { PlazaProps } from "./page.tsx";
import "./controls.css";

export interface WorkFilter {
  readonly event: string;
  readonly kind: "all" | "photo" | "article" | "recap" | "video";
  readonly sort: "recommended" | "latest" | "oldest";
  readonly query: string;
}

interface Controls {
  readonly discover?: boolean;
  readonly page: Pick<PlazaProps, "useFile" | "useCity" | "usePlaza" | "t" | "go">;
  readonly events: readonly ShowcaseEvent[];
  readonly counts: ReadonlyMap<string, number>;
  readonly filter: WorkFilter;
  readonly change: (filter: WorkFilter) => void;
  readonly fresh: number;
  readonly reveal: () => void;
}

type Scope = Omit<Controls, "fresh" | "reveal">;
type Thumb = Pick<ShowcasePhoto, "cid" | "mime"> & { readonly url?: string };
type UseFile = PlazaProps["useFile"];
const EVENTS_PAGE = 24;

function FileThumb({ photo, useFile }: { photo: Thumb; useFile: UseFile }): ReactNode {
  const src = useFile(photo.cid, photo.mime || "image/jpeg");
  const [failed, setFailed] = useState<string>();
  return src && failed !== src ? (
    <img alt="" src={src} decoding="async" onError={() => setFailed(src)} />
  ) : (
    <CalendarDays aria-hidden="true" />
  );
}

export function Thumbnail({
  photo,
  useFile,
  eager,
  rootMargin = "96px",
}: {
  photo: Thumb | undefined;
  useFile: UseFile;
  eager?: boolean;
  rootMargin?: string;
}): ReactNode {
  const frame = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(() => Boolean(eager));
  useEffect(() => {
    setNear(Boolean(eager));
    const node = frame.current;
    if (!node || !photo) return;
    if (typeof IntersectionObserver !== "function") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setNear(!!entry?.isIntersecting), { rootMargin });
    observer.observe(node);
    return () => observer.disconnect();
  }, [photo, eager, rootMargin]);
  return (
    <span className="pz-event-thumb" ref={frame}>
      {near && photo ? (
        photo.cid ? (
          <FileThumb photo={photo} useFile={useFile} />
        ) : photo.url ? (
          <img alt="" loading="lazy" src={photo.url} />
        ) : null
      ) : (
        <CalendarDays aria-hidden="true" />
      )}
    </span>
  );
}

export function dateOf(event: ShowcaseEvent): string {
  const { y, mo, d } = wall(event.start, event.tz);
  return new Date(Date.UTC(y, mo - 1, d)).toISOString().slice(0, 10);
}

function EventOptions({ page: { t, useFile }, events, counts, filter, change, close, discover }: Scope & { close: () => void }): ReactNode {
  const rows = useMemo(
    () =>
      events
        .filter((e) => (counts.get(e.id) ?? 0) > 0)
        .sort((a, b) => b.start - a.start || a.id.localeCompare(b.id))
        .map((event) => ({ event, date: dateOf(event) })),
    [events, counts],
  );
  const days = useMemo(() => new Set(rows.map((r) => r.date).sort()), [rows]);
  const [month, setMonth] = useState(() => (discover ? (rows[0]?.date.slice(0, 7) ?? "") : ""));
  const [day, setDay] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(EVENTS_PAGE);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const initial = rows.find((r) => r.event.id === filter.event)?.date ?? rows[0]?.date ?? "";
  const kw = query.trim().toLowerCase();
  const matches = rows.filter(
    ({ event, date }) => date.startsWith(day || month) && (event.title.toLowerCase().includes(kw) || date.includes(kw)),
  );
  const reset = (): void => {
    setLimit(EVENTS_PAGE);
    if (list.current) list.current.scrollTop = 0;
  };
  const choose = (id: string): void => {
    close();
    if (id !== filter.event) change({ ...filter, event: id });
  };
  const keyboard = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && e.target === search.current && matches[0]) {
      e.preventDefault();
      choose(matches[0].event.id);
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const options = Array.from(list.current?.querySelectorAll("button") ?? []);
    const at = e.target instanceof HTMLButtonElement ? options.indexOf(e.target) : -1;
    if (at < 0 && e.target !== search.current) return;
    e.preventDefault();
    if (e.key === "ArrowUp" && at === 0) search.current?.focus();
    else options[e.key === "ArrowDown" ? at + 1 : at < 0 ? options.length - 1 : at - 1]?.focus();
  };
  const dates = Array.from(days);
  return (
    <div className="pz-picker">
      <div className="pz-event-tools">
        <label className="pz-find">
          <Search aria-hidden="true" />
          <input
            onKeyDown={keyboard}
            ref={search}
            type="search"
            autoComplete="off"
            aria-label={t("Find Event")}
            placeholder={t("Find Event")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              reset();
            }}
          />
        </label>
        <button
          type="button"
          className="pz-tool"
          aria-expanded={!!month}
          disabled={!initial}
          onClick={() => {
            setMonth(month ? "" : initial.slice(0, 7));
            setDay("");
            reset();
          }}
        >
          <CalendarDays aria-hidden="true" />
          {t("Date")}
        </button>
      </div>
      {month && dates.length ? (
        <Calendar
          mode="single"
          lang={lang()}
          timeZone="UTC"
          showOutsideDays={false}
          startMonth={new Date(dates[0] ?? initial)}
          endMonth={new Date(dates.at(-1) ?? initial)}
          month={new Date(`${month}-01`)}
          selected={day ? new Date(day) : undefined}
          disabled={(d) => !days.has(d.toISOString().slice(0, 10))}
          labels={{ labelPrevious: () => t("Previous Month"), labelNext: () => t("Next Month") }}
          onMonthChange={(d) => {
            setMonth(d.toISOString().slice(0, 7));
            setDay("");
            reset();
          }}
          onSelect={(d) => {
            setDay(d?.toISOString().slice(0, 10) ?? "");
            reset();
          }}
        />
      ) : null}
      <div ref={list} className="pz-event-options">
        {!kw && !month ? (
          <button type="button" className="pz-row" onKeyDown={keyboard} onClick={() => choose("")} aria-pressed={!filter.event}>
            {t("All Works")}
            {!filter.event && CHECK_ICON}
          </button>
        ) : null}
        {matches.slice(0, limit).map(({ event, date }) => {
          const selected = event.id === filter.event;
          return (
            <button
              type="button"
              className="pz-row"
              onKeyDown={keyboard}
              key={event.id}
              aria-pressed={selected}
              onClick={() => choose(event.id)}
            >
              <Thumbnail photo={event.photos[0]} useFile={useFile} />
              <span className="pz-event-detail">
                <span dir="auto">{event.title || t("Untitled event")}</span>
                <time dateTime={date}>
                  {fmt.dateTime(new Date(date), { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })}
                </time>
              </span>
              <small>{t("{n, plural, one {# work} other {# works}}", { n: counts.get(event.id) })}</small>
              {selected && CHECK_ICON}
            </button>
          );
        })}
        {matches.length > limit && (
          <button type="button" className="pz-row" onKeyDown={keyboard} onClick={() => setLimit(limit + EVENTS_PAGE)}>
            {t("Show More")}
          </button>
        )}
        {!matches.length && <p role="status">{t("No events found.")}</p>}
      </div>
    </div>
  );
}

export function EventScope(props: Scope): ReactNode {
  const {
    page: { t },
    events,
    filter,
    change,
  } = props;
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState(false);
  const start = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = filter.event && events.find((e) => e.id === filter.event);
  const text = selected ? selected.title || t("Untitled event") : props.discover ? t("By Date") : t("Recent Events");
  const close = (): void => setOpen(false);
  const show = (value: boolean): void => {
    if (value) setMobile(typeof matchMedia === "function" && matchMedia("(max-width: 719px)").matches);
    setOpen(value);
  };
  const button = (
    <button type="button" ref={trigger} className="pz-tool pz-event-button" title={text} aria-haspopup="dialog" aria-expanded={open}>
      <CalendarDays aria-hidden="true" />
      <span dir="auto">{text}</span>
      {DOWN_ICON}
    </button>
  );
  return (
    <div className="pz-scope" data-active={!!filter.event}>
      <Popover open={open && !mobile} onOpenChange={show}>
        <PopoverTrigger asChild>{button}</PopoverTrigger>
        <PopoverContent aria-label={t("Recent Events")} className="pz-recent">
          <EventOptions {...props} close={close} />
        </PopoverContent>
      </Popover>
      {filter.event && (
        <button
          type="button"
          className="pz-tool"
          aria-label={t("Clear Event")}
          onClick={() => {
            change({ ...filter, event: "" });
            trigger.current?.focus();
          }}
        >
          {CLOSE_ICON}
        </button>
      )}
      <Sheet
        className="pz-event-sheet"
        open={open && mobile}
        title={t("Recent Events")}
        closeLabel={t("Close")}
        onOpenChange={setOpen}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          if (e.target instanceof HTMLElement)
            e.target.querySelector<HTMLButtonElement>(".pz-event-tools button")?.focus({ preventScroll: true });
        }}
      >
        <div
          className="pz-grip"
          aria-hidden="true"
          onPointerDown={(e) => {
            start.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerUp={(e) => {
            if (e.clientY - start.current > 60) close();
          }}
        />
        <EventOptions {...props} close={close} />
      </Sheet>
    </div>
  );
}

function FilterMenu({ page: { usePlaza, useCity, t, go }, filter, change }: Pick<Controls, "page" | "filter" | "change">): ReactNode {
  const curator = usePlaza((p) => p.loaded !== false && p.mine);
  const closed = useCity((c) => !c.loaded || c.closed !== undefined);
  const labels: Record<WorkFilter["kind"], string> = {
    all: t("All"),
    photo: t("Photos"),
    article: t("Recaps"),
    recap: t("Recaps"),
    video: t("Videos"),
  };
  const kinds: WorkFilter["kind"][] = ["all", "photo", "article", "video"];
  const sorts: WorkFilter["sort"][] = ["recommended", "latest", "oldest"];
  const sortLabels = { recommended: t("Recommended"), latest: t("Latest"), oldest: t("Oldest") };
  const name = useId();
  const active = filter.kind !== "all" || filter.sort !== "recommended";
  const option = (label: string, checked: boolean, patch: Partial<WorkFilter>): ReactNode => (
    <PopoverClose asChild key={label}>
      <button type="button" className="pz-row" aria-pressed={checked} onClick={() => change({ ...filter, ...patch })}>
        {label}
        {checked && CHECK_ICON}
      </button>
    </PopoverClose>
  );
  const title = t("Filter and Sort");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={title} title={title} className="pz-tool pz-filters" data-active={active}>
          {active && <span>{filter.kind === "all" ? sortLabels[filter.sort] : labels[filter.kind]}</span>}
          <SlidersHorizontal aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="pz-sort" aria-label={title}>
        {kinds.map((kind) => option(labels[kind], filter.kind === kind || (kind === "article" && filter.kind === "recap"), { kind }))}
        <hr />
        {sorts.map((sort) => (
          <label key={sort} className="pz-row pz-order">
            <PopoverClose asChild>
              <input type="radio" name={name} value={sort} checked={filter.sort === sort} onChange={() => change({ ...filter, sort })} />
            </PopoverClose>
            {sortLabels[sort]}
            {filter.sort === sort && CHECK_ICON}
          </label>
        ))}
        {curator && !closed && (
          <>
            <hr />
            <PopoverClose asChild>
              <button className="pz-row" type="button" onClick={() => go("/plaza/pick")}>
                {t("Set Up Plaza")}
                <Settings aria-hidden="true" />
              </button>
            </PopoverClose>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function PlazaControls({ fresh, reveal, ...props }: Controls): ReactNode {
  const {
    filter,
    change,
    page: { t },
  } = props;
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const label = t("Search works, creators, or events");
  const query = (value: string): void => change({ ...filter, query: value });
  const clear = (): void => {
    if (filter.query) {
      query("");
      input.current?.focus();
    } else {
      setExpanded(false);
      opener.current?.focus();
    }
  };
  useEffect(() => {
    if (expanded) input.current?.focus();
  }, [expanded]);
  return (
    <div className="pz-controls" data-search={expanded}>
      {props.discover ? <h2 className="pz-section">{t("Discover")}</h2> : <EventScope {...props} />}
      <div className="pz-arrivals" aria-live="polite">
        {fresh > 0 && (
          <button type="button" onClick={reveal} className="pz-tool pz-fresh">
            {t("{n, plural, one {# new work} other {# new works}}", { n: fresh })}
          </button>
        )}
      </div>
      <button
        type="button"
        className="pz-tool pz-search-open"
        ref={opener}
        aria-label={filter.query ? `${t("Search")} · ${filter.query}` : t("Search")}
        data-active={!!filter.query}
        onClick={() => setExpanded(true)}
      >
        <Search aria-hidden="true" />
      </button>
      <div className="pz-find pz-main-find">
        <Search aria-hidden="true" />
        <input
          ref={input}
          type="search"
          placeholder={label}
          aria-label={label}
          autoComplete="off"
          value={draft ?? filter.query}
          onCompositionStart={(e) => setDraft(e.currentTarget.value)}
          onCompositionEnd={(e) => {
            setDraft(undefined);
            query(e.currentTarget.value);
          }}
          onChange={(e) => {
            if (draft === undefined) query(e.target.value);
            else setDraft(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              clear();
            }
            if (e.key === "Enter") {
              e.currentTarget.blur();
              setExpanded(false);
            }
          }}
        />
        {(filter.query || expanded) && (
          <button type="button" className="pz-tool" aria-label={filter.query ? t("Clear") : t("Close")} onClick={clear}>
            {CLOSE_ICON}
          </button>
        )}
      </div>
      <FilterMenu {...props} />
    </div>
  );
}
