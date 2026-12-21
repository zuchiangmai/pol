import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Calendar } from "@pol/ui-kit/calendar";
import { dayText } from "@pol/ui-kit/date-picker";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Calendar as CalendarIcon, ChevronDown, FolderPlus, Lock, Search, Shield, X } from "lucide-react";
import { type ReactNode, useDeferredValue, useMemo, useRef, useState } from "react";
import { type Archive, type Block, type Chan, isCommunityCollection } from "../model.ts";
import { KindIcon, kindsName, Results } from "./home.tsx";
import { autoLine } from "./lib/auto.ts";
import { monLabel, noonInZone, openDay, wall, weekday } from "./lib/ev.ts";
import { canSelect } from "./lib/pick.ts";
import { chanCodesOf, chanHref } from "./lib/routes.ts";
import { cityBlocks, cityRows, itemsOf, personBlocks, personRows, previewOf, type Row, rowOf, subsOf } from "./lib/shelf.ts";
import { cityWall, countsOf, kindOf, roleOf, shownOf, viewOf, type WallCell, wallOf } from "./lib/wall.ts";
import { ago, CityMark, Meta, PersonMark, Seg } from "./parts.tsx";
import { SelectBar, SelectButton, useSelecting } from "./select.tsx";
import type { Ask } from "./sheets.tsx";
import type { ArchiveFace, ArchiveProps, Names, SpaceLook, T } from "./store.ts";
import { Face, Looks, Wall } from "./wall.tsx";

type UseFile = ArchiveProps["useFile"];
type Space = "me" | "city";

const SLOTS_WIDE = 5;
const SLOTS_NARROW = 4;
const slotsOf = (wide: boolean): number => (wide ? SLOTS_WIDE : SLOTS_NARROW);
const personWorkTier = (k: ReturnType<typeof kindOf>): number => (k === "recap" || k === "article" ? 0 : k === "deck" ? 1 : 2);

function EventOn({ c, clear, t }: { readonly c: Chan; readonly clear: () => void; readonly t: T }): ReactNode {
  return (
    <div className="ar-ev-on">
      <span className="ar-ev-on-k">{t("Events", { $ctx: "Channel type tag" })}</span>
      <b dir="auto">{c.title || t("No name")}</b>
      <button type="button" className="ar-ev-on-x" aria-label={t("Clear event filter")} onClick={clear}>
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

const coordinatorsOnly = (c: Chan): boolean => c.kind === "set" || (isCommunityCollection(c) && c.status === "closed");

export const whoAdds = (c: Chan, t: T): string =>
  coordinatorsOnly(c) ? t("Coordinators only") : c.status === "open" ? t("Anyone can add") : t("Only the creator can add");

function RowVis({ c, label }: { readonly c: Chan; readonly label: string }): ReactNode {
  const vis = coordinatorsOnly(c) ? "set" : c.status === "open" ? "open" : "closed";
  return (
    <span className={`ar-row-who vis-${vis}`} data-vis={vis} title={label}>
      {vis === "set" ? (
        <Shield size={12} aria-hidden="true" />
      ) : vis === "closed" ? (
        <Lock size={12} aria-hidden="true" />
      ) : (
        <i className="ar-row-dot" aria-hidden="true" />
      )}
      <span className="sr">{label}</span>
    </span>
  );
}

function SpaceRow({
  w,
  chanCodes,
  row,
  slots,
  tapes,
  reports,
  loadArticles,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly chanCodes?: ReadonlyMap<string, string>;
  readonly row: Row;
  readonly slots: number;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly loadArticles?: ArchiveFace["loadArticles"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const c = row.chan;
  const e = row.topic ? undefined : c.ev;
  const at = e ? wall(e.start, e.tz) : null;
  const who = row.topic ? whoAdds(c, t) : "";
  const facts = [t("{n, plural, one {# item} other {# items}}", { n: row.items.length }), t("Updated {when}", { when: ago(row.at) })];
  const { cells, more } = previewOf(row.items, slots);
  return (
    <a className={`ar-row ${row.topic ? "topic" : "event"}`} href={chanHref(w, c, chanCodes)} data-chan={c.id}>
      <span className="ar-row-t">
        {at ? (
          <span className="ar-row-day">
            <b>{at.d}</b>
            {`${monLabel(at)} ${weekday(at.wd)}`}
          </span>
        ) : null}
        <span className="ar-row-head">
          <b className="ar-row-n">{c.title || t("No name")}</b>
          {who ? <RowVis c={c} label={who} /> : null}
        </span>
        <span className="ar-row-m">
          <Meta items={facts} />
        </span>
        {c.auto ? (
          <span className="ar-row-m ar-row-auto">
            <Meta items={autoLine(c.auto, t)} />
          </span>
        ) : null}
      </span>
      {cells.length ? (
        <span className="ar-row-cells" aria-hidden="true">
          {cells.map((b) => {
            const cell: WallCell = { b, role: roleOf(b, c), kind: kindOf(b), wide: false };
            return (
              <span key={b.id} className={`ar-row-cell k-${cell.kind}`}>
                <Face cell={cell} c={c} tapes={tapes} reports={reports} loadArticles={loadArticles} useFile={useFile} t={t} />
              </span>
            );
          })}
          {more ? <span className="ar-row-more">+{fmt.number(more)}</span> : null}
        </span>
      ) : null}
    </a>
  );
}

export function SetPart({
  w,
  c,
  wide,
  loadArticles,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly c: Chan;
  readonly wide: boolean;
  readonly loadArticles?: ArchiveFace["loadArticles"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const subs = c.kind === "set" ? subsOf(w, c) : [];
  if (!subs.length) return null;
  const chanCodes = chanCodesOf(w);
  return (
    <section id="ar-s-sub" className="ar-sec k-sub">
      <h3>
        {t("Events and collections")}
        <span className="n">{fmt.number(subs.length)}</span>
      </h3>
      <div className="ar-rows">
        {subs.map((x) => (
          <SpaceRow
            key={x.id}
            w={w}
            chanCodes={chanCodes}
            row={rowOf(w, x)}
            slots={slotsOf(wide)}
            tapes={w.tapes}
            reports={w.reports}
            loadArticles={loadArticles}
            useFile={useFile}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

export interface SpaceTabs {
  readonly on: Space;
  readonly city: string;
  readonly label: string;
  readonly pick: (space: Space) => void;
}

export function SpaceSwitch({ tabs, t }: { readonly tabs: SpaceTabs; readonly t: T }): ReactNode {
  return (
    <Seg
      className="ar-tabs"
      label={tabs.label}
      items={[
        ["city", tabs.city],
        ["me", t("Mine", { $ctx: "Tab: the person's own collections and shared items" })],
      ]}
      on={tabs.on}
      pick={tabs.pick}
    />
  );
}

export function SpacePage({
  w,
  loading = false,
  openCreator,
  who,
  tabs,
  event = "",
  pickEvent,
  canNew,
  onNew,
  loadTapes,
  loadArticles,
  loadReports,
  useStore,
  actions,
  ask,
  setPicking,
  keys,
  wide,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly loading?: boolean;
  readonly openCreator: (did: string | undefined, label: string) => void;
  readonly who: string | null;
  readonly tabs: SpaceTabs | null;
  readonly event?: string;
  readonly pickEvent?: (id: string) => void;
  readonly canNew: boolean;
  readonly onNew: () => void;
  readonly loadTapes?: ArchiveFace["loadTapes"];
  readonly loadArticles?: ArchiveFace["loadArticles"];
  readonly loadReports?: ArchiveFace["loadReports"];
  readonly useStore: ArchiveProps["useStore"];
  readonly actions: ArchiveProps["actions"];
  readonly ask: Ask;
  readonly setPicking: (on: boolean) => void;
  readonly keys: ArchiveFace["keys"];
  readonly wide: boolean;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const look: SpaceLook = useStore((s) => s.look);
  const q = useStore((s) => s.query);
  const c = w.here;
  const hereId = c?.id ?? "";
  const hereMember = !!c?.member;
  const rows = useMemo(() => {
    if (who !== null) return personRows(w, who);
    return cityRows(w, { here: w.here, me: w.me });
  }, [w, who]);
  const blocks = useMemo(
    () =>
      who !== null
        ? personBlocks(w, who, Boolean(w.me) && who === w.me)
        : cityBlocks(w, hereId ? { id: hereId, member: hereMember } : null),
    [w, who, hereId, hereMember],
  );
  const eventChan = event ? w.chans.get(event) : undefined;
  const onEvent = eventChan?.kind === "event" ? eventChan : undefined;
  const eventItems = useMemo(() => (onEvent ? itemsOf(w, onEvent) : []), [w, onEvent]);
  const autoBlocks = who === null && !look.viewPicked && !rows.some((r) => r.topic) && blocks.length > 0;
  const view = onEvent || autoBlocks ? "blocks" : look.view;
  const leaveEvent = (): void => {
    select.stop();
    pickEvent?.("");
  };
  const [tagFilter, setTagFilter] = useState("");
  const [dayFilter, setDayFilter] = useState("");
  const [localEvent, setLocalEvent] = useState("");
  const [evSearch, setEvSearch] = useState("");
  const [calOpen, setCalOpen] = useState(false);
  const activeEventId = event || localEvent;
  const activeEventChan = activeEventId ? w.chans.get(activeEventId) : undefined;
  const effectiveOnEvent = activeEventChan?.kind === "event" ? activeEventChan : onEvent;
  const chooseEvent = (id: string): void => {
    select.stop();
    if (pickEvent) pickEvent(id);
    else setLocalEvent(id);
    setEvSearch("");
    setCalOpen(false);
  };

  const blockEventMeta = useMemo(() => {
    const tagsByBlock = new Map<string, readonly string[]>();
    const daysByBlock = new Map<string, readonly string[]>();
    const eventsByBlock = new Map<string, readonly string[]>();
    const tagCounts = new Map<string, { label: string; count: number }>();
    const eventCounts = new Map<string, { id: string; title: string; dateKey: string; shortDate: string; start: number; count: number }>();
    const allDays = new Set<string>();
    let firstTz = "";

    for (const b of blocks) {
      const bTags: string[] = [];
      const bDays: string[] = [];
      const bEvs: string[] = [];
      if (b.reel) {
        bTags.push("Venue", "Recording");
      }
      for (const conn of b.in) {
        const ch = w.chans.get(conn.chan);
        const ev = ch?.kind === "event" ? ch.ev : undefined;
        if (!ch || !ev) continue;
        if (!firstTz && ev.tz) firstTz = ev.tz;
        const wDate = wall(ev.start, ev.tz);
        const dk = wDate.key;
        if (!bEvs.includes(ch.id)) {
          bEvs.push(ch.id);
          const prevEv = eventCounts.get(ch.id);
          if (prevEv) prevEv.count += 1;
          else {
            eventCounts.set(ch.id, {
              id: ch.id,
              title: ch.title || ev.title,
              dateKey: dk,
              shortDate: dk ? dk.slice(5) : "",
              start: ev.start,
              count: 1,
            });
          }
        }
        if (dk && !bDays.includes(dk)) {
          bDays.push(dk);
          allDays.add(dk);
        }
        for (const raw of ev.tags ?? []) {
          const clean = raw.trim();
          if (!clean) continue;
          if (!bTags.some((x) => x.toLowerCase() === clean.toLowerCase())) bTags.push(clean);
        }
      }
      if (bTags.length > 0) {
        tagsByBlock.set(b.id, bTags);
        for (const tg of bTags) {
          const k = tg.toLowerCase();
          const prev = tagCounts.get(k);
          tagCounts.set(k, { label: prev?.label ?? tg, count: (prev?.count ?? 0) + 1 });
        }
      }
      if (bDays.length > 0) daysByBlock.set(b.id, bDays);
      if (bEvs.length > 0) eventsByBlock.set(b.id, bEvs);
    }

    const tags = [...tagCounts.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 12)
      .map((x) => x.label);
    const events = [...eventCounts.values()].sort((a, b) => b.start - a.start || b.count - a.count);

    return { tagsByBlock, daysByBlock, eventsByBlock, tags, events, allDays, tz: firstTz || "UTC" };
  }, [blocks, w.chans]);

  const filteredBlocks = useMemo(() => {
    const from = onEvent ? eventItems : blocks;
    if (onEvent) return from;
    if (!tagFilter && !dayFilter && !localEvent) return from;
    return from.filter((b: Block) => {
      if (localEvent) {
        const bEvs = blockEventMeta.eventsByBlock.get(b.id) ?? [];
        if (!bEvs.includes(localEvent)) return false;
      }
      if (tagFilter) {
        const bTags = blockEventMeta.tagsByBlock.get(b.id) ?? [];
        if (!bTags.some((x) => x.toLowerCase() === tagFilter.toLowerCase())) return false;
      }
      if (dayFilter) {
        const bDays = blockEventMeta.daysByBlock.get(b.id) ?? [];
        if (!bDays.includes(dayFilter)) return false;
      }
      return true;
    });
  }, [blocks, eventItems, onEvent, localEvent, tagFilter, dayFilter, blockEventMeta]);

  const cells = useMemo(() => {
    if (who === null && !effectiveOnEvent?.ordered) return cityWall(w, filteredBlocks, effectiveOnEvent);
    if (effectiveOnEvent) {
      if (onEvent) return wallOf(w, onEvent);
      const allowed = new Set(filteredBlocks.map((b) => b.id));
      return wallOf(w, effectiveOnEvent).filter((cell) => allowed.has(cell.b.id));
    }
    const items = filteredBlocks.map((b): WallCell => ({ b, role: "plain", kind: kindOf(b), wide: false }));
    return items.sort((x, y) => personWorkTier(x.kind) - personWorkTier(y.kind));
  }, [w, who, onEvent, effectiveOnEvent, filteredBlocks]);
  const counts = countsOf(cells);
  const kind = viewOf(look.kind, counts);
  const shown = useMemo(() => shownOf(cells, kind), [cells, kind]);
  const order = useMemo(() => shown.map((x) => x.b.id), [shown]);
  const select = useSelecting(order, wide, setPicking, keys);
  const sel = select.sel;
  const can = view === "blocks" && canSelect({ cells: cells.length, add: false, dests: w.dests.length });
  const query = useDeferredValue(q.trim());
  const input = useRef<HTMLInputElement>(null);
  const scope =
    view === "blocks"
      ? [
          effectiveOnEvent ? effectiveOnEvent.title || t("No name") : "",
          !onEvent && tagFilter ? `#${tagFilter}` : "",
          !onEvent && dayFilter ? dayText(dayFilter, lang(), blockEventMeta.tz) : "",
          kind === "all" ? "" : kindsName(kind, t),
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  const visible = useMemo(() => new Set(order), [order]);
  const outside = sel ? [...sel].filter((id) => !visible.has(id)).length : 0;
  const resetFilters = (): void => {
    setDayFilter("");
    setLocalEvent("");
    setTagFilter("");
    actions.setLook({ ...look, kind: "all" });
    if (onEvent) leaveEvent();
  };
  const type = (v: string): void => {
    actions.setQuery(v);
    if (v.trim()) select.stop();
  };
  const clearSearch = (): void => {
    type("");
    input.current?.focus();
  };
  const slots = slotsOf(wide);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const shared = { w, chanCodes, names, tapes: w.tapes, reports: w.reports, loadArticles, useFile, t };

  const topicRows = rows.filter((r) => r.topic);
  const topics = topicRows.length;
  const count = (key: string, said: string): ReactNode => <span key={key}>{said}</span>;
  const counted = [
    count("chans", t("{n, plural, one {# collection} other {# collections}}", { n: topics })),
    count("blocks", t("{n, plural, one {# item} other {# items}}", { $ctx: "space stats item count", n: blocks.length })),
  ];
  const search = (
    <div className="ar-search">
      <KindIcon k="search" />
      <input
        ref={input}
        type="search"
        value={q}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.nativeEvent.isComposing || !q) return;
          e.preventDefault();
          clearSearch();
        }}
        placeholder={t("Search", { $ctx: "Search field" })}
        aria-label={t("Search items and transcripts")}
        onChange={(e) => type(e.target.value)}
      />
      {q ? (
        <button type="button" className="ar-search-clear" aria-label={t("Clear Search")} onClick={clearSearch}>
          <X size={17} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
  const head =
    who !== null ? (
      <header className="ar-sp-head">
        <PersonMark did={who} size={48} />
        <div className="ar-sp-name">
          <h2>{names.of(who)}</h2>
          <p className="ar-sp-count">
            <Meta items={counted} />
          </p>
        </div>
        {search}
      </header>
    ) : c ? (
      <header className="ar-sp-head">
        <CityMark c={c} size={48} />
        <div className="ar-sp-name">
          <h2>{c.name}</h2>
          <p className="ar-sp-count">
            <Meta items={[count("events", t("{n, plural, one {# event} other {# events}}", { n: rows.length - topics })), ...counted]} />
          </p>
        </div>
        {search}
      </header>
    ) : (
      <header className="ar-sp-head">{search}</header>
    );
  const chansView = (
    <>
      {topicRows.length ? (
        <div className="ar-rows">
          {topicRows.map((r) => (
            <SpaceRow key={r.chan.id} row={r} slots={slots} {...shared} />
          ))}
        </div>
      ) : who !== w.me ? (
        <p className="ar-none">{t("No collections yet")}</p>
      ) : null}
    </>
  );
  const eventDayDates = useMemo(
    () => [...blockEventMeta.allDays].map((k) => noonInZone(k, blockEventMeta.tz)).filter((d): d is Date => d !== undefined),
    [blockEventMeta.allDays, blockEventMeta.tz],
  );
  const selectedDayDate = dayFilter ? noonInZone(dayFilter, blockEventMeta.tz) : undefined;
  const openKey = calOpen ? openDay(blockEventMeta.allDays, wall(Date.now(), blockEventMeta.tz).key) : undefined;
  const openDate = selectedDayDate ?? (openKey ? noonInZone(openKey, blockEventMeta.tz) : undefined);

  const matchingEvents = useMemo(() => {
    const kw = evSearch.trim().toLowerCase();
    return blockEventMeta.events.filter((ev) => {
      if (dayFilter && ev.dateKey !== dayFilter) return false;
      if (kw && !ev.title.toLowerCase().includes(kw) && !ev.dateKey.includes(kw)) return false;
      return true;
    });
  }, [blockEventMeta.events, dayFilter, evSearch]);

  const blocksFilterBar =
    blockEventMeta.tags.length > 0 || blockEventMeta.allDays.size > 0 || blockEventMeta.events.length > 0 ? (
      <div className="ar-wall-filters">
        {blockEventMeta.tags.length > 0 ? (
          <fieldset className="ar-tag-chips" aria-label={t("Filter by event tag")}>
            <button
              type="button"
              className={`ar-tag-chip${tagFilter === "" ? " on" : ""}`}
              aria-pressed={tagFilter === ""}
              onClick={() => setTagFilter("")}
            >
              {t("All tags")}
            </button>
            {blockEventMeta.tags.map((tg) => {
              const active = tagFilter.toLowerCase() === tg.toLowerCase();
              return (
                <button
                  key={tg}
                  type="button"
                  className={`ar-tag-chip${active ? " on" : ""}`}
                  aria-pressed={active}
                  onClick={() => setTagFilter(active ? "" : tg)}
                >
                  #{tg}
                </button>
              );
            })}
          </fieldset>
        ) : null}
        {blockEventMeta.allDays.size > 0 || blockEventMeta.events.length > 0 ? (
          <div className="ar-date-filter">
            <Popover
              open={calOpen}
              onOpenChange={(open) => {
                setCalOpen(open);
                if (!open) setEvSearch("");
              }}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={`ar-date-btn${dayFilter || effectiveOnEvent ? " on" : ""}`}
                  aria-label={t("Filter by calendar or event")}
                >
                  <CalendarIcon size={14} aria-hidden="true" />
                  <span>
                    {effectiveOnEvent
                      ? effectiveOnEvent.title || t("No name")
                      : dayFilter
                        ? dayText(dayFilter, lang(), blockEventMeta.tz)
                        : t("Events", { $ctx: "Channel type tag" })}
                  </span>
                  <ChevronDown size={12} className="ar-chev" aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="ar-cal-pop ar-cal-dual" aria-label={t("Filter by calendar or event")} align="start">
                <div className="ar-cal-pane">
                  <Calendar
                    mode="single"
                    timeZone={blockEventMeta.tz}
                    {...(openDate ? { defaultMonth: openDate } : {})}
                    selected={selectedDayDate}
                    modifiers={{ hasItems: eventDayDates }}
                    modifiersClassNames={{ hasItems: "ar-cal-has" }}
                    onSelect={(dt) => {
                      const nextKey = dt ? wall(dt.getTime(), blockEventMeta.tz).key : "";
                      setDayFilter((prev) => (prev === nextKey ? "" : nextKey));
                      if (localEvent) setLocalEvent("");
                    }}
                  />
                  {dayFilter ? (
                    <button type="button" className="ar-cal-reset" onClick={() => setDayFilter("")}>
                      {t("Clear date filter")}
                    </button>
                  ) : null}
                </div>
                <div className="ar-cal-evs">
                  <label className="ar-cal-ev-find">
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      value={evSearch}
                      placeholder={t("Filter events")}
                      aria-label={t("Search event name or date")}
                      onChange={(e) => setEvSearch(e.target.value)}
                    />
                  </label>
                  <div className="ar-cal-ev-list">
                    <button
                      type="button"
                      aria-pressed={!effectiveOnEvent && !dayFilter}
                      className={`ar-cal-ev-row${!effectiveOnEvent && !dayFilter ? " on" : ""}`}
                      onClick={() => {
                        setDayFilter("");
                        chooseEvent("");
                      }}
                    >
                      <span className="ar-cal-ev-dt">{t("All")}</span>
                      <span className="ar-cal-ev-nm">{t("All events")}</span>
                      <span className="ar-cal-ev-n">{fmt.number(blocks.length)}</span>
                    </button>
                    {matchingEvents.length > 0 ? (
                      matchingEvents.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          aria-pressed={effectiveOnEvent?.id === ev.id}
                          className={`ar-cal-ev-row${effectiveOnEvent?.id === ev.id ? " on" : ""}`}
                          onClick={() => chooseEvent(ev.id)}
                        >
                          <span className="ar-cal-ev-dt">{ev.shortDate}</span>
                          <span className="ar-cal-ev-nm" dir="auto">
                            {ev.title || t("No name")}
                          </span>
                          <span className="ar-cal-ev-n">{fmt.number(ev.count)}</span>
                        </button>
                      ))
                    ) : (
                      <p className="ar-cal-ev-empty">{t("No events with items match this date or query.")}</p>
                    )}
                  </div>
                </div>
              </PopoverContent>
            </Popover>
            {dayFilter || localEvent ? (
              <button
                type="button"
                className="ar-date-clear"
                aria-label={t("Clear date filter")}
                onClick={() => {
                  setDayFilter("");
                  setLocalEvent("");
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    ) : null;

  const pool = onEvent ? eventItems : blocks;
  const blocksView = (
    <>
      {onEvent ? <EventOn c={onEvent} clear={leaveEvent} t={t} /> : null}
      {pool.length ? (
        <div className="ar-sp-blocks">
          <div className="ar-sp-look">
            {onEvent ? null : blocksFilterBar}
            {cells.length ? (
              <Looks icons total={cells.length} counts={counts} on={kind} look={(k) => actions.setLook({ ...look, kind: k })} t={t} />
            ) : null}
          </div>
          {cells.length ? (
            <Wall
              w={w}
              names={names}
              cells={shown}
              openCreator={openCreator}
              tapes={w.tapes}
              reports={w.reports}
              loadArticles={loadArticles}
              pick={sel ? select.pick : undefined}
              begin={!sel && can ? select.begin : undefined}
              sel={sel}
              useFile={useFile}
              t={t}
            />
          ) : (
            <div className="ar-none">
              <p>{t("No items match this filter")}</p>
              <Button onClick={resetFilters}>{t("Clear Filters")}</Button>
            </div>
          )}
        </div>
      ) : (
        <p className="ar-none">
          {onEvent ? t("No materials from this event yet") : who === null ? t("No items yet") : t("Nothing here yet")}
        </p>
      )}
    </>
  );
  const bar = sel ? (
    <SelectBar
      n={sel.size}
      outside={outside}
      reveal={() => {
        if (onEvent) actions.setLook({ ...look, kind: "all" });
        else resetFilters();
      }}
      addTo={() => {
        ask({ kind: "addTo", ids: [...sel] });
        select.stop();
      }}
      stop={select.stop}
      t={t}
    />
  ) : null;
  return (
    <div className="ar-space">
      {tabs ? <SpaceSwitch tabs={tabs} t={t} /> : null}
      {head}
      {query ? (
        <>
          {scope ? (
            <div className="ar-scope">
              <span dir="auto">{scope}</span>
              <Button
                variant="ghost"
                onClick={() => {
                  resetFilters();
                  input.current?.focus();
                }}
              >
                {t("Clear Filters")}
              </Button>
            </div>
          ) : null}
          <Results
            key={hereId}
            w={w}
            rows={rows}
            blocks={blocks}
            q={query}
            scope={scope ? visible : undefined}
            event={onEvent?.id}
            loading={loading || query !== q.trim()}
            loadTapes={loadTapes}
            loadReports={loadReports}
            tapes={w.tapes}
            useFile={useFile}
            t={t}
          />
        </>
      ) : (
        <>
          <div className="ar-sp-tools">
            <Seg
              label={t("Show")}
              items={[
                ["chans", t("Collections")],
                ["blocks", t("Items")],
              ]}
              on={view}
              pick={(v) => {
                select.stop();
                actions.setLook({ ...look, view: v });
                if (onEvent && v === "chans") pickEvent?.("");
              }}
            />
            {can ? <SelectButton s={select} t={t} /> : null}
            {canNew ? (
              <Button className="ar-new-t" aria-label={t("New Collection")} title={t("New Collection")} onClick={onNew}>
                <FolderPlus className="ar-ic" aria-hidden="true" />
                <span>{t("New Collection")}</span>
              </Button>
            ) : null}
          </div>
          {loading ? (
            <SectionSkeleton variant={view === "blocks" ? "cards" : "rows"} rows={4} label={t("Show")} />
          ) : view === "blocks" ? (
            blocksView
          ) : (
            chansView
          )}
          {bar}
        </>
      )}
    </div>
  );
}
