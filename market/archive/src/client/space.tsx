/* The space page (the design draft's 「① 空间页」, decided 2026-11-26): the archive's home has two tabs, the city and
   「我的」, one kind of page with other data; a person's page (/archive/u/<did>) is this page too. 「我的」 is the person's
   own public page: the topics they made and the materials they shared, which the city's residents see as well.
   「〈城名〉 | 我的」 (the city first; on the home and the person's own page only) is in the top bar on a wide screen
   (page.tsx), and under it on a phone, as wide as the page. Then the head: the city's or the person's mark, the name,
   how many events, topics, materials (on a person's, the way to their garden: 「你的花园」 on one's own, 「花园」 on
   someone else's), and the search box at its right; on a phone the search box under it, as wide as the page (the
   owner's polish round, 2026-11-26). Then 「专题 | 素材」 and 「新建专题」; then the view chosen:
   - 专题: one row an event or a topic (SpaceRow), the most recently updated first; on the left its name, the event's
     day or the topic's owner, who may add, how many, how long ago it was updated; on the right its latest materials
     (five cells on a wide screen, four on a phone, 「+N」 for the rest). The whole row leads to its page. After the
     city's rows, 「另有 N 场活动暂无素材」 as before.
   - 素材: one wall of every material of the space (wall.tsx's Wall, the latest first), with 查看 as an event's or a
     topic's page has it: a column on the left on a wide screen, a row of chips on a phone. 「选择」 by 「新建专题」 for
     someone who has a place to add to, and while selecting 「全选」 and the bar at the bottom (select.tsx: 添加到…).
   Once something is typed in the search box, what is under the head gives way to the results (home.tsx). Which
   rows and materials, and in what order, is lib/shelf.ts; this draws. A set's 「活动和专题」 after its wall are rows of
   this kind too (SetPart). */
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useDeferredValue, useMemo, useState } from "react";
import type { Archive, Chan } from "../model.ts";
import type { ArchiveFace, ArchiveProps, Names, T } from "./face.ts";
import { KindIcon, Results } from "./home.tsx";
import { monLabel, wall, weekday } from "./lib/ev.ts";
import { canSelect } from "./lib/pick.ts";
import { cityBlocks, cityRows, personBlocks, personRows, previewOf, type Row, restCount, rowOf, subsOf } from "./lib/shelf.ts";
import { countsOf, kindOf, roleOf, shownOf, viewOf, type WallCell, type WallView } from "./lib/wall.ts";
import { ago, CityMark, Meta, PersonMark, Seg } from "./parts.tsx";
import { SelectBar, SelectButton, useSelecting } from "./select.tsx";
import type { Ask } from "./sheets.tsx";
import { Face, Looks, Wall } from "./wall.tsx";

type UseFile = ArchiveProps["useFile"];
type Space = "me" | "city";

/** What a space page shows: its 专题 or its 素材, and on the 素材 wall everything or one kind (查看). */
export interface SpaceLook {
  readonly view: "chans" | "blocks";
  readonly kind: WallView;
}

/** How many cells a row shows on a wide screen, and on a phone. */
const SLOTS_WIDE = 5;
const SLOTS_NARROW = 4;
const slotsOf = (wide: boolean): number => (wide ? SLOTS_WIDE : SLOTS_NARROW);

/** Who may add to a topic, in words (a set is a topic only coordinators add to). */
const whoAdds = (c: Chan, t: T): string =>
  c.kind === "set" ? t("仅协调者可添加") : c.status === "open" ? t("所有人可添加") : t("仅创建者可添加");

/** One row: an event or a topic, its latest materials on the right; the whole row leads to its page. `owner` writes the
    topic's owner above its name and who may add on a line of its own (the city's page); without it who may add leads
    the line of facts (a person's page, all of whose topics are theirs). */
function SpaceRow({
  row,
  owner,
  slots,
  names,
  tapes,
  useFile,
  t,
}: {
  readonly row: Row;
  readonly owner: boolean;
  readonly slots: number;
  readonly names: Names;
  readonly tapes: Archive["tapes"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const c = row.chan;
  const e = row.topic ? undefined : c.ev;
  const at = e ? wall(e.start, e.tz) : null;
  const who = row.topic ? whoAdds(c, t) : "";
  const facts = [t("{n} 件", { n: row.items.length }), t("{when}更新", { when: ago(row.at) })];
  const { cells, more } = previewOf(row.items, slots);
  return (
    <a className={`ar-row ${row.topic ? "topic" : "event"}`} href={`/archive/c/${c.id}`} data-chan={c.id}>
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
                <Face cell={cell} c={c} tapes={tapes} useFile={useFile} t={t} />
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
  return (
    <section id="ar-s-sub" className="ar-sec k-sub">
      <h3>
        {t("活动和专题")}
        <span className="n">{fmt.number(subs.length)}</span>
      </h3>
      <div className="ar-rows">
        {subs.map((x) => (
          <SpaceRow key={x.id} row={rowOf(w, x)} owner slots={slotsOf(wide)} names={names} tapes={w.tapes} useFile={useFile} t={t} />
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

/** 「〈城名〉 | 我的」, the city first: in the top bar on a wide screen (page.tsx), under it on a phone (SpacePage). */
export function SpaceSwitch({ tabs, t }: { readonly tabs: SpaceTabs; readonly t: T }): ReactNode {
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
  typed,
  loadTapes,
  look,
  setLook,
  ask,
  setPicking,
  wide,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  /** Whose space: a person's DID; null for the city's (everyone's, when the person is in no city). */
  readonly who: string | null;
  /** 「〈城名〉 | 我的」 drawn at the top of the page (on a phone); null where there is no such choice, or it is in the bar. */
  readonly tabs: SpaceTabs | null;
  readonly canNew: boolean;
  readonly onNew: () => void;
  readonly typed: ArchiveFace["typed"];
  readonly loadTapes?: ArchiveFace["loadTapes"];
  readonly look: SpaceLook;
  readonly setLook: (look: SpaceLook) => void;
  readonly ask: Ask;
  readonly setPicking: (on: boolean) => void;
  readonly wide: boolean;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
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
  /* The 素材 wall: every material of the space, newest first, each one cell */
  const cells = useMemo(() => blocks.map((b): WallCell => ({ b, role: "plain", kind: kindOf(b), wide: false })), [blocks]);
  const counts = countsOf(cells);
  const kind = viewOf(look.kind, counts);
  const shown = useMemo(() => shownOf(cells, kind), [cells, kind]);
  /* 选择: the materials chosen to add elsewhere, in the wall's order; it stops on 专题 and when something is typed */
  const order = useMemo(() => shown.map((x) => x.b.id), [shown]);
  const select = useSelecting(order, wide, setPicking);
  const sel = select.sel;
  /* What is typed in the search box is kept while the page is open: back from a result, the results are still there */
  const [q, setQ] = useState(() => typed.get());
  const query = useDeferredValue(q.trim());
  const type = (v: string): void => {
    setQ(v);
    typed.set(v);
    if (v.trim() !== "") {
      select.stop();
      void loadTapes?.();
    }
  };
  const slots = slotsOf(wide);
  const shared = { names, tapes: w.tapes, useFile, t };

  const topics = rows.filter((r) => r.topic).length;
  /* Each count is one sentence, what is counted with how many: in English the number comes first */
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
  /* The head: the city's mark and name, or the person's, and the search box; in no city the city's space has only the
     search box. A person's garden is at /@<their DID>, which 花园 leads to the garden under their name, or for one's own
     with none yet to its home of many gardens (market/garden read.tsx) */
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
        <a className="btn" href={`/@${who}`}>
          {who === w.me ? t("你的花园") : t("花园", { $ctx: "按钮：去这个人的花园（个人主页）" })}
        </a>
        {search}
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
        {search}
      </header>
    ) : (
      <header className="ar-sp-head">{search}</header>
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
  const blocksView = cells.length ? (
    <div className="ar-sp-blocks">
      <div className="ar-sp-look">
        <h3 className="ar-wh-l">{t("查看")}</h3>
        <Looks total={cells.length} counts={counts} on={kind} look={(k) => setLook({ ...look, kind: k })} t={t} />
      </div>
      <Wall cells={shown} tapes={w.tapes} pick={sel ? select.pick : undefined} sel={sel} names={names} useFile={useFile} t={t} />
    </div>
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
      {query ? (
        <Results rows={rows} q={query} tapes={w.tapes} useFile={useFile} t={t} />
      ) : (
        <>
          <div className="ar-sp-tools">
            <Seg
              label={t("查看")}
              items={[
                // The city's rows are its events and its collections; a person's are their collections only.
                ["chans", who === null ? t("专题", { $ctx: "空间页的看法：本城的活动和专题，一行一个" }) : t("专题")],
                ["blocks", t("素材")],
              ]}
              on={look.view}
              pick={(v) => {
                select.stop();
                setLook({ ...look, view: v });
              }}
            />
            {look.view === "blocks" && canSelect({ cells: cells.length, add: false, dests: w.dests.length }) ? (
              <SelectButton s={select} t={t} />
            ) : null}
            {canNew ? (
              <Button className="ar-new-t" onClick={onNew}>
                <KindIcon k="plus" />
                {t("新建专题")}
              </Button>
            ) : null}
          </div>
          {look.view === "blocks" ? blocksView : chansView}
          {bar}
        </>
      )}
    </div>
  );
}
