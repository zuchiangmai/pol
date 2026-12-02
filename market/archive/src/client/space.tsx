import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Calendar } from "@pol/ui-kit/calendar";
import { dayText } from "@pol/ui-kit/date-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { CalendarDays, Calendar as CalendarIcon, X } from "lucide-react";
import { type ReactNode, useDeferredValue, useMemo, useState } from "react";
import { TZDate } from "react-day-picker";
import type { Archive, Block, Chan } from "../model.ts";
import type { ArchiveFace, ArchiveProps, Names, T } from "./face.ts";
import { KindIcon, Results } from "./home.tsx";
import { Items, useShelf } from "./items.tsx";
import { monLabel, wall, weekday } from "./lib/ev.ts";
import { eventOf } from "./lib/items.ts";
import { canSelect } from "./lib/pick.ts";
import { chanCodesOf, chanHref } from "./lib/routes.ts";
import { cityBlocks, cityRows, personBlocks, personRows, previewOf, type Row, restCount, rowOf, subsOf } from "./lib/shelf.ts";
import { kindOf, roleOf, type WallCell } from "./lib/wall.ts";
import { when } from "./lib/when.ts";
import { CityMark, Meta, PersonMark, Seg } from "./parts.tsx";
import { SelectBar, SelectButton, useSelecting } from "./select.tsx";
import type { Ask } from "./sheets.tsx";
import type { SpaceLook } from "./store.ts";
import { Face } from "./wall.tsx";

type UseFile = ArchiveProps["useFile"];
type Space = "me" | "city";

const SLOTS_WIDE = 5;
const SLOTS_NARROW = 4;
const slotsOf = (wide: boolean): number => (wide ? SLOTS_WIDE : SLOTS_NARROW);

function noonInZone(key: string, tz: string): Date | undefined {
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = key.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return undefined;
  return new TZDate(y, m - 1, d, 12, tz);
}

const whoAdds = (c: Chan, t: T): string =>
  c.kind === "set" ? t("仅协调者可添加") : c.status === "open" ? t("所有人可添加") : t("仅创建者可添加");

function SpaceRow({
  w,
  chanCodes,
  row,
  owner,
  slots,
  names,
  tapes,
  reports,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly chanCodes?: ReadonlyMap<string, string>;
  readonly row: Row;
  readonly owner: boolean;
  readonly slots: number;
  readonly names: Names;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const c = row.chan;
  const e = row.topic ? undefined : c.ev;
  const at = e ? wall(e.start, e.tz) : null;
  const who = row.topic ? whoAdds(c, t) : "";
  const facts = [t("{n} 件", { n: row.items.length }), t("{when}更新", { when: when(row.at) })];
  const { cells, more } = previewOf(row.items, slots);
  return (
    <a className={`ar-row ${row.topic ? "topic" : "event"}`} href={chanHref(w, c, chanCodes)} data-chan={c.id}>
      <span className="ar-row-t">
        {at ? (
          <span className="ar-row-day">
            <b>{at.d}</b>
            {`${monLabel(at)} ${weekday(at.wd)}`}
          </span>
        ) : owner ? (
          <span className="ar-row-by">
            <PersonMark did={c.by} size={22} />
            {c.byName || names.of(c.by)}
          </span>
        ) : null}
        <b className="ar-row-n">{c.title || t("未命名")}</b>
        <span className="ar-row-m">
          <Meta items={who && !owner ? [who, ...facts] : facts} />
        </span>
        {who && owner ? <span className="ar-row-who">{who}</span> : null}
      </span>
      {cells.length ? (
        <span className="ar-row-cells" aria-hidden="true">
          {cells.map((b) => {
            const cell: WallCell = { b, role: roleOf(b, c), kind: kindOf(b), wide: false };
            return (
              <span key={b.id} className={`ar-row-cell k-${cell.kind}`}>
                <Face cell={cell} c={c} tapes={tapes} reports={reports} useFile={useFile} t={t} />
              </span>
            );
          })}
          {more ? <span className="ar-row-more">+{fmt.number(more)}</span> : null}
        </span>
      ) : null}
    </a>
  );
}

/** A set's 「活动和专题」 (the events and topics placed into a topic only coordinators add to), after its wall, as the
    space page's rows; nothing for any other channel, or a set with none. */
export function SetPart({
  w,
  c,
  wide,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly c: Chan;
  readonly wide: boolean;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const subs = c.kind === "set" ? subsOf(w, c) : [];
  if (!subs.length) return null;
  const chanCodes = chanCodesOf(w);
  return (
    <section id="ar-s-sub" className="ar-sec k-sub">
      <h3>
        {t("活动和专题")}
        <span className="n">{fmt.number(subs.length)}</span>
      </h3>
      <div className="ar-rows">
        {subs.map((x) => (
          <SpaceRow
            key={x.id}
            w={w}
            chanCodes={chanCodes}
            row={rowOf(w, x)}
            owner
            slots={slotsOf(wide)}
            names={names}
            tapes={w.tapes}
            reports={w.reports}
            useFile={useFile}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

/** 「〈城名〉 | 我的」: which is shown, and choosing the other. */
export interface SpaceTabs {
  readonly on: Space;
  /** The city's name, the first choice's words. */
  readonly city: string;
  /** What the choice is called for a screen reader: the app's name. */
  readonly label: string;
  readonly pick: (space: Space) => void;
}

function SpaceSwitch({ tabs, t }: { readonly tabs: SpaceTabs; readonly t: T }): ReactNode {
  return (
    <Seg
      className="ar-tabs"
      label={tabs.label}
      items={[
        ["city", tabs.city],
        ["me", t("我的", { $ctx: "页签：本人的专题和分享的素材" })],
      ]}
      on={tabs.on}
      pick={tabs.pick}
    />
  );
}

export function SpacePage({
  w,
  who,
  tabs,
  canNew,
  onNew,
  loadTapes,
  loadReports,
  useStore,
  actions,
  ask,
  setPicking,
  wide,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly who: string | null;
  readonly tabs: SpaceTabs | null;
  readonly canNew: boolean;
  readonly onNew: () => void;
  readonly loadTapes?: ArchiveFace["loadTapes"];
  readonly loadReports?: ArchiveFace["loadReports"];
  readonly useStore: ArchiveProps["useStore"];
  readonly actions: ArchiveProps["actions"];
  readonly ask: Ask;
  readonly setPicking: (on: boolean) => void;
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
    return cityRows(w, { here: hereId ? { id: hereId, member: hereMember } : null, me: w.me });
  }, [w, who, hereId, hereMember]);
  const blocks = useMemo(
    () => (who !== null ? personBlocks(w, who) : cityBlocks(w, hereId ? { id: hereId, member: hereMember } : null)),
    [w, who, hereId, hereMember],
  );
  const rest = useMemo(
    () => (who !== null ? 0 : restCount(w, { here: hereId ? { id: hereId, member: hereMember } : null, now: Date.now() })),
    [w, who, hereId, hereMember],
  );
  const [tagFilter, setTagFilter] = useState("");
  const [dayFilter, setDayFilter] = useState("");
  const [calOpen, setCalOpen] = useState(false);

  const blockEventMeta = useMemo(() => {
    const tagsByBlock = new Map<string, readonly string[]>();
    const daysByBlock = new Map<string, readonly string[]>();
    const tagCounts = new Map<string, { label: string; count: number }>();
    const allDays = new Set<string>();
    let firstTz = "";

    for (const b of blocks) {
      const bTags: string[] = [];
      const bDays: string[] = [];
      for (const conn of b.in) {
        const ch = w.chans.get(conn.chan);
        const ev = ch?.kind === "event" ? ch.ev : undefined;
        if (!ev) continue;
        if (!firstTz && ev.tz) firstTz = ev.tz;
        const dk = wall(ev.start, ev.tz).key;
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
    }

    const tags = [...tagCounts.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 12)
      .map((x) => x.label);

    return { tagsByBlock, daysByBlock, tags, allDays, tz: firstTz || "UTC" };
  }, [blocks, w.chans]);

  const filteredBlocks = useMemo(() => {
    if (!tagFilter && !dayFilter) return blocks;
    return blocks.filter((b: Block) => {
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
  }, [blocks, tagFilter, dayFilter, blockEventMeta]);

  const loose = who === null && !!look.loose;
  const cells = useMemo(
    () =>
      (loose ? filteredBlocks.filter((b) => !eventOf(w, b)) : filteredBlocks).map(
        (b): WallCell => ({ b, role: "plain", kind: kindOf(b), wide: false }),
      ),
    [filteredBlocks, loose, w],
  );
  const shelf = useShelf({
    w,
    cells,
    shelf: who !== null ? `u/${who}` : loose ? "loose" : "all",
    chosen: look.kind,
    wide,
    c: undefined,
    names,
    useStore,
    t,
  });
  const order = useMemo(() => shelf.shown.map((x) => x.b.id), [shelf.shown]);
  const select = useSelecting(order, wide, setPicking);
  const sel = select.sel;
  const query = useDeferredValue(q.trim());
  const type = (v: string): void => {
    actions.setQuery(v);
    if (v.trim() !== "") {
      select.stop();
      void loadTapes?.();
      void loadReports?.();
    }
  };
  const slots = slotsOf(wide);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const shared = { w, chanCodes, names, tapes: w.tapes, reports: w.reports, useFile, t };

  const topics = rows.filter((r) => r.topic).length;
  const count = (key: string, said: string): ReactNode => <span key={key}>{said}</span>;
  const counted = [count("chans", t("专题 {n} 个", { n: topics })), count("blocks", t("素材 {n} 件", { n: blocks.length }))];
  const search = (
    <label className="ar-search">
      <KindIcon k="search" />
      <input
        type="search"
        value={q}
        placeholder={t("搜索素材和转写稿")}
        aria-label={t("搜索素材和转写稿")}
        onChange={(e) => type(e.target.value)}
      />
    </label>
  );
  const view = wide ? "blocks" : look.view;
  const searching = !wide && look.view === "chans";
  const head =
    wide && who === null ? (
      <header className="ar-sp-head flat">
        <h2>{look.loose ? t("未归入活动") : t("全部资料")}</h2>
      </header>
    ) : who !== null ? (
      <header className="ar-sp-head">
        <PersonMark did={who} size={48} />
        <div className="ar-sp-name">
          <h2>{names.of(who)}</h2>
          <p className="ar-sp-count">
            <Meta items={counted} />
          </p>
        </div>
        <a className="btn" href={`/@${names.handle?.(who) || who}`}>
          {who === w.me ? t("你的花园") : t("花园", { $ctx: "按钮：去这个人的花园（个人主页）" })}
        </a>
        {searching ? search : null}
      </header>
    ) : c ? (
      <header className="ar-sp-head">
        <CityMark c={c} size={48} />
        <div className="ar-sp-name">
          <h2>{c.name}</h2>
          <p className="ar-sp-count">
            <Meta items={[count("events", t("活动 {n} 场", { n: rows.length - topics })), ...counted]} />
          </p>
        </div>
        {searching ? search : null}
      </header>
    ) : (
      <header className="ar-sp-head">{searching ? search : null}</header>
    );
  const chansView = (
    <>
      {rows.length ? (
        <div className="ar-rows">
          {rows.map((r) => (
            <SpaceRow key={r.chan.id} row={r} owner={who === null} slots={slots} {...shared} />
          ))}
        </div>
      ) : who === null ? (
        <p className="ar-none">{t("暂无素材")}</p>
      ) : who !== w.me ? (
        <p className="ar-none">{t("暂无专题")}</p>
      ) : null}
      {rest ? <p className="ar-rest">{t("另有 {n} 场活动暂无素材", { n: rest })}</p> : null}
    </>
  );
  const eventDayDates = useMemo(
    () => [...blockEventMeta.allDays].map((k) => noonInZone(k, blockEventMeta.tz)).filter((d): d is Date => d !== undefined),
    [blockEventMeta.allDays, blockEventMeta.tz],
  );
  const selectedDayDate = dayFilter ? noonInZone(dayFilter, blockEventMeta.tz) : undefined;

  const blocksFilterBar =
    blockEventMeta.tags.length > 0 || blockEventMeta.allDays.size > 0 ? (
      <div className="ar-wall-filters">
        {blockEventMeta.tags.length > 0 ? (
          <fieldset className="ar-tag-chips" aria-label={t("按活动标签筛选")}>
            <button
              type="button"
              className={`ar-tag-chip${tagFilter === "" ? " on" : ""}`}
              aria-pressed={tagFilter === ""}
              onClick={() => setTagFilter("")}
            >
              {t("全部标签")}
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
        {blockEventMeta.allDays.size > 0 ? (
          <div className="ar-date-filter">
            <Popover open={calOpen} onOpenChange={setCalOpen}>
              <PopoverTrigger asChild>
                <button type="button" className={`ar-date-btn${dayFilter ? " on" : ""}`}>
                  <CalendarIcon size={14} aria-hidden="true" />
                  <span>{dayFilter ? dayText(dayFilter, "zh-Hans", blockEventMeta.tz) : t("按活动日期")}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent className="ar-cal-pop" align="start">
                <Calendar
                  mode="single"
                  timeZone={blockEventMeta.tz}
                  {...((selectedDayDate ?? eventDayDates[0]) ? { defaultMonth: selectedDayDate ?? eventDayDates[0] } : {})}
                  selected={selectedDayDate}
                  modifiers={{ hasItems: eventDayDates }}
                  modifiersClassNames={{ hasItems: "ar-cal-has" }}
                  onSelect={(dt) => {
                    const nextKey = dt ? wall(dt.getTime(), blockEventMeta.tz).key : "";
                    setDayFilter((prev) => (prev === nextKey ? "" : nextKey));
                    setCalOpen(false);
                  }}
                />
              </PopoverContent>
            </Popover>
            {dayFilter ? (
              <button type="button" className="ar-date-clear" aria-label={t("清除日期筛选")} onClick={() => setDayFilter("")}>
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    ) : null;

  const blocksView = blocks.length ? (
    <>
      {blocksFilterBar}
      <Items
        shelf={shelf}
        w={w}
        c={undefined}
        wide={wide}
        from
        look={(k) => actions.setLook({ ...look, kind: k })}
        pick={sel ? select.pick : undefined}
        sel={sel}
        tools={canSelect({ cells: cells.length, add: false, dests: w.dests.length }) ? <SelectButton s={select} t={t} /> : null}
        empty={loose ? t("暂无未归入活动的资料") : t("当前筛选下暂无素材")}
        {...(loadTapes ? { loadTapes } : {})}
        actions={actions}
        names={names}
        useFile={useFile}
        t={t}
      />
    </>
  ) : (
    <p className="ar-none">{who === null ? t("暂无素材") : t("暂无内容")}</p>
  );
  const bar = sel ? (
    <SelectBar
      n={sel.size}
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
      {query && searching ? (
        <Results w={w} rows={rows} q={query} tapes={w.tapes} useFile={useFile} t={t} />
      ) : (
        <>
          {wide ? null : (
            <div className="ar-sp-tools">
              <Seg
                label={t("查看")}
                items={[
                  ["chans", who === null ? t("专题", { $ctx: "空间页的看法：本城的活动和专题，一行一个" }) : t("专题")],
                  ["blocks", t("素材")],
                ]}
                on={look.view}
                pick={(v) => {
                  select.stop();
                  actions.setLook({ ...look, view: v });
                }}
              />
              {who === null ? (
                <a className="btn ar-sp-evs" href="/archive/events">
                  <CalendarDays aria-hidden="true" />
                  {t("全部活动")}
                </a>
              ) : null}
              {canNew ? (
                <Button className="ar-new-t" onClick={onNew}>
                  <KindIcon k="plus" />
                  {t("新建专题")}
                </Button>
              ) : null}
            </div>
          )}
          {view === "blocks" ? blocksView : chansView}
          {bar}
        </>
      )}
    </div>
  );
}
