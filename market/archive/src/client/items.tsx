import { fmt } from "@pol/ui/helpers";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Unsent } from "@pol/ui-kit/unsent";
import { ArrowDownUp, CalendarDays, LayoutGrid, List } from "lucide-react";
import { type ReactNode, useDeferredValue, useMemo } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import { sharerName } from "./block.tsx";
import type { ArchiveFace, ArchiveProps, Names, T } from "./face.ts";
import { blockHref, KindIcon, kindName, kindsName, nameOf, PlayIcon, Wave } from "./home.tsx";
import { bytesOf, eventOf, findIn, type Layout, type Sort, sizeText, sortCells } from "./lib/items.ts";
import { linkParts } from "./lib/link.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import { countsOf, shownOf, viewOf, type WallCell, type WallCount, type WallView } from "./lib/wall.ts";
import { when } from "./lib/when.ts";
import { Pic } from "./parts.tsx";
import { docLabel } from "./sections.tsx";

type UseFile = ArchiveProps["useFile"];
type Pick = ((id: string, range: boolean) => void) | undefined;

interface Shelf {
  readonly key: string;
  readonly total: number;
  readonly counts: readonly WallCount[];
  readonly view: WallView;
  readonly find: string;
  readonly q: string;
  readonly sort: Sort;
  readonly layout: Layout;
  readonly shown: readonly WallCell[];
}

const kindText = (cell: WallCell, t: T): string => (cell.kind === "minutes" ? t("纪要") : kindName(cell.b.kind, t));

function specOf(b: Block, t: T): string {
  switch (b.kind) {
    case "image":
      return b.w && b.h ? `${fmt.number(b.w)} × ${fmt.number(b.h)}` : "";
    case "video":
    case "audio":
      return b.dur ? lengthOf(b.dur) : "";
    case "file":
      return [docLabel(b), b.pages ? t("{n} 页", { n: b.pages }) : ""].filter(Boolean).join(" · ");
    case "link":
      return b.site || linkParts(b).host;
    case "text":
      return t("{n} 字", { n: [...(b.body || "").replace(/\s+/g, "")].length });
    default:
      return "";
  }
}

/** Narrows, searches and orders a shelf's cells as its toolbar says; `shelf` keys what is typed into its search. */
export function useShelf({
  w,
  cells,
  shelf,
  chosen,
  wide,
  c,
  names,
  useStore,
  t,
}: {
  readonly w: Archive;
  readonly cells: readonly WallCell[];
  readonly shelf: string;
  readonly chosen: WallView;
  readonly wide: boolean;
  readonly c: Chan | undefined;
  readonly names: Names;
  readonly useStore: ArchiveProps["useStore"];
  readonly t: T;
}): Shelf {
  const find = useStore((s) => s.finds[shelf] ?? "");
  const sort = useStore((s) => s.sort);
  const picked = useStore((s) => s.layout);
  const q = useDeferredValue(find.trim());
  const counts = useMemo(() => countsOf(cells), [cells]);
  const view = viewOf(chosen, counts);
  const shown = useMemo(() => {
    const more = (b: Block): string =>
      [
        sharerName(b.sharer, names),
        eventOf(w, b)?.title ?? "",
        ...(b.take ? (w.tapes.get(b.take)?.segs ?? []).map((x) => x.text) : []),
      ].join("\n");
    return sortCells(findIn(shownOf(cells, view), q, more), sort, (b) => nameOf(b, c, t));
  }, [cells, view, q, sort, w, names, c, t]);
  return { key: shelf, total: cells.length, counts, view, find, q, sort, layout: picked || (wide ? "grid" : "list"), shown };
}

function Tile({
  b,
  c,
  cell,
  w,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly c: Chan | undefined;
  readonly cell: WallCell;
  readonly w: Archive;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const icon = (
    <span className={`ar-tile-ic k-${cell.kind}`}>
      <KindIcon k={cell.kind === "minutes" ? "report" : b.kind} />
    </span>
  );
  switch (cell.kind) {
    case "image":
      return <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} fallback={icon} />;
    case "video":
      return (
        <>
          <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} fallback={icon} />
          <span className="ar-tile-play" aria-hidden="true">
            <PlayIcon />
          </span>
          {b.dur ? <span className="ar-tile-bd">{lengthOf(b.dur)}</span> : null}
        </>
      );
    case "audio":
      return (
        <span className="ar-tile-au">
          <Wave tapes={w.tapes} b={b} n={28} />
          <span className="ar-tile-bd">{lengthOf(b.dur || 0)}</span>
        </span>
      );
    case "file":
      return (
        <span className="ar-tile-doc">
          <span className="ar-tile-fmt">{docLabel(b) || t("文件")}</span>
          {b.pages ? <span className="ar-tile-sub">{t("{n} 页", { n: b.pages })}</span> : null}
        </span>
      );
    case "link":
      return (
        <span className="ar-tile-doc">
          {icon}
          <span className="ar-tile-sub">{b.site || linkParts(b).host}</span>
        </span>
      );
    default: {
      const words = (b.body || "").replace(/\s+/g, " ").trim();
      return (
        <span className="ar-tile-tx">
          {icon}
          {words ? <span className="ar-tile-words">{words.slice(0, 120)}</span> : null}
          {cell.kind === "minutes" && !words ? <span className="ar-tile-sub">{nameOf(b, c, t)}</span> : null}
        </span>
      );
    }
  }
}

function Marks({ b, pick, on, t }: { readonly b: Block; readonly pick: Pick; readonly on: boolean; readonly t: T }): ReactNode {
  return (
    <>
      {b.private ? <span className="ar-tag-lock">{t("不公开")}</span> : null}
      {b.state === "hide" ? <span className="ar-hid">{t("已隐藏")}</span> : null}
      {pick ? <span className={on ? "ar-check on" : "ar-check"} aria-hidden="true" /> : null}
    </>
  );
}

function Item({
  cell,
  c,
  w,
  grid,
  wide,
  from,
  pick,
  sel,
  names,
  useFile,
  t,
}: {
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly w: Archive;
  readonly grid: boolean;
  readonly wide: boolean;
  readonly from: boolean;
  readonly pick: Pick;
  readonly sel: ReadonlySet<string> | null;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  const on = !!sel?.has(b.id);
  const name = nameOf(b, c, t);
  const spec = specOf(b, t);
  const who = sharerName(b.sharer, names);
  const ev = eventOf(w, b);
  const bytes = bytesOf(b);
  const cls = `${grid ? "ar-tile" : "ar-li"} k-${cell.kind}${pick ? " ar-pick picking" : ""}${on ? " on" : ""}${b.state === "hide" ? " hid" : ""}`;
  const thumb = (
    <span className={grid ? "ar-tile-face" : "ar-li-thumb"}>
      {grid ? (
        <Tile b={b} c={c} cell={cell} w={w} useFile={useFile} t={t} />
      ) : cell.kind === "image" || (cell.kind === "video" && b.pic) ? (
        <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} fallback={<KindIcon k={b.kind} />} />
      ) : cell.kind === "file" ? (
        <b>{docLabel(b) || t("文件")}</b>
      ) : (
        <KindIcon k={cell.kind === "minutes" ? "report" : b.kind} />
      )}
    </span>
  );
  const inner = grid ? (
    <>
      {thumb}
      <span className="ar-tile-cap">
        <b className="ar-tile-t" title={name}>
          {name}
        </b>
        <span className="ar-tile-m">
          <span className="tx">{[kindText(cell, t), spec, when(b.at)].filter(Boolean).join(" · ")}</span>
          <Unsent pending={!!b.pending} />
        </span>
      </span>
      <Marks b={b} pick={pick} on={on} t={t} />
    </>
  ) : wide ? (
    <>
      <span className="ar-li-name">
        {thumb}
        <b title={name}>{name}</b>
        <Unsent pending={!!b.pending} />
        <Marks b={b} pick={pick} on={on} t={t} />
      </span>
      <span className="ar-li-kind">
        <i className={`ar-dot k-${cell.kind}`} aria-hidden="true" />
        {kindText(cell, t)}
      </span>
      <span className="ar-li-spec">{spec || "—"}</span>
      <span className="ar-li-size">{bytes ? sizeText(bytes) : "—"}</span>
      {from ? <span className={ev ? "ar-li-ev" : "ar-li-ev none"}>{ev ? ev.title || t("未命名") : t("未归入活动")}</span> : null}
      <span className="ar-li-who">{who || "—"}</span>
      <span className="ar-li-at">{when(b.at)}</span>
    </>
  ) : (
    <>
      {thumb}
      <span className="ar-li-main">
        <b title={name}>{name}</b>
        <span className="ar-li-sub">
          <span className="tx">
            {[kindText(cell, t), spec, bytes ? sizeText(bytes) : "", from && ev ? ev.title : "", when(b.at)].filter(Boolean).join(" · ")}
          </span>
          <Unsent pending={!!b.pending} />
        </span>
      </span>
      <Marks b={b} pick={pick} on={on} t={t} />
    </>
  );
  if (pick)
    return (
      <button type="button" className={cls} onClick={(e) => pick(b.id, e.shiftKey)} aria-pressed={on} data-block={b.id}>
        {inner}
      </button>
    );
  return (
    <a className={cls} href={blockHref(b.id, c?.id)} data-block={b.id}>
      {inner}
    </a>
  );
}

/** A shelf of items: how many, the kinds to narrow to, the order, a search, tiles or rows; then the items. */
export function Items({
  shelf,
  w,
  c,
  wide,
  from,
  look,
  pick,
  sel,
  tools,
  empty,
  loadTapes,
  actions,
  names,
  useFile,
  t,
}: {
  readonly shelf: Shelf;
  readonly w: Archive;
  readonly c: Chan | undefined;
  readonly wide: boolean;
  readonly from: boolean;
  readonly look: (view: WallView) => void;
  readonly pick: Pick;
  readonly sel: ReadonlySet<string> | null;
  readonly tools?: ReactNode;
  readonly empty: string;
  readonly loadTapes?: ArchiveFace["loadTapes"];
  readonly actions: ArchiveProps["actions"];
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const { counts, view, shown, layout, sort } = shelf;
  const grid = layout === "grid";
  const kinds: readonly (readonly [WallView, string, number])[] = [
    ["all", t("全部"), shelf.total],
    ...counts.map((x): readonly [WallView, string, number] => [x.kind, kindsName(x.kind, t), x.n]),
  ];
  const type = (v: string): void => {
    actions.setFind(shelf.key, v);
    if (v.trim() !== "") void loadTapes?.();
  };
  const sorts: readonly (readonly [Sort, string])[] = [
    ["new", t("最新上传")],
    ["old", t("最早上传")],
    ["name", t("名称")],
  ];
  return (
    <section className={`ar-items${wide ? " wide" : ""}`} aria-label={t("资料")}>
      <div className="ar-tb">
        <span className="ar-tb-n">{shelf.q ? t("找到 {n} 件", { n: shown.length }) : t("{n} 件", { n: shelf.total })}</span>
        {shelf.total ? (
          // biome-ignore lint/a11y/useSemanticElements: a set of choices, as parts.tsx's Seg; a fieldset would bring its own frame
          <div className="ar-tb-kinds" role="group" aria-label={t("类型")}>
            {kinds.map(([k, label, n]) => (
              <button type="button" key={k} className={k === view ? "on" : ""} aria-pressed={k === view} onClick={() => look(k)}>
                {k === "all" ? null : <KindIcon k={k === "minutes" ? "report" : k} />}
                <span>{label}</span>
                <span className="n">{fmt.number(n)}</span>
              </button>
            ))}
          </div>
        ) : null}
        <span className="grow" />
        <label className="ar-tb-find">
          <KindIcon k="search" />
          <input
            type="search"
            value={shelf.find}
            placeholder={t("搜索名称、上传人、活动")}
            aria-label={t("搜索名称、上传人、活动")}
            onChange={(e) => type(e.target.value)}
          />
        </label>
        <Select value={sort} onValueChange={(v) => actions.setSort(v === "old" ? "old" : v === "name" ? "name" : "new")}>
          <SelectTrigger className="ar-tb-sort" aria-label={t("排序")}>
            <ArrowDownUp aria-hidden="true" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sorts.map(([k, label]) => (
              <SelectItem key={k} value={k}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as parts.tsx's Seg */}
        <div className="ar-tb-lay" role="group" aria-label={t("视图")}>
          <button
            type="button"
            className={grid ? "on" : ""}
            aria-pressed={grid}
            aria-label={t("网格")}
            title={t("网格")}
            onClick={() => actions.setLayout("grid")}
          >
            <LayoutGrid aria-hidden="true" />
          </button>
          <button
            type="button"
            className={grid ? "" : "on"}
            aria-pressed={!grid}
            aria-label={t("列表", { $ctx: "切换：资料一件一行，带名称、类型、大小等列" })}
            title={t("列表", { $ctx: "切换：资料一件一行，带名称、类型、大小等列" })}
            onClick={() => actions.setLayout("list")}
          >
            <List aria-hidden="true" />
          </button>
        </div>
        {tools}
      </div>
      {shown.length ? (
        grid ? (
          <div className="ar-grid">
            {shown.map((cell) => (
              <Item
                key={cell.b.id}
                cell={cell}
                c={c}
                w={w}
                grid
                wide={wide}
                from={from}
                pick={pick}
                sel={sel}
                names={names}
                useFile={useFile}
                t={t}
              />
            ))}
          </div>
        ) : (
          <div className={`ar-list${from ? " from" : ""}`}>
            {wide ? (
              <div className="ar-lh" aria-hidden="true">
                <span>{t("名称")}</span>
                <span>{t("类型")}</span>
                <span>{t("规格")}</span>
                <span>{t("大小")}</span>
                {from ? (
                  <span>
                    <CalendarDays aria-hidden="true" />
                    {t("来自活动")}
                  </span>
                ) : null}
                <span>{t("上传人")}</span>
                <span>{t("上传时间")}</span>
              </div>
            ) : null}
            {shown.map((cell) => (
              <Item
                key={cell.b.id}
                cell={cell}
                c={c}
                w={w}
                grid={false}
                wide={wide}
                from={from}
                pick={pick}
                sel={sel}
                names={names}
                useFile={useFile}
                t={t}
              />
            ))}
          </div>
        )
      ) : (
        <p className="ar-none">{shelf.q ? t("没有找到「{q}」", { q: shelf.q }) : empty}</p>
      )}
    </section>
  );
}
