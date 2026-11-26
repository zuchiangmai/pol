/* The wall of an event's or a topic's page (decided 2026-11-26, after Are.na): one grid of square cells, recordings and
   minutes two cells wide; which cells and in what order is lib/wall.ts. Under each cell its name (not for a plain text)
   and who shared it, how long ago. A cell is a link to the block's page, inside the page's own channel when the wall is
   one's; while 选择 is on, a button that selects it (a circle at its top left), with Shift held a range (select.tsx). Hidden ones are dimmed with a mark,
   private ones carry a lock, unsent ones say so. The space page's 素材 is a wall of no channel, its rows draw small
   cells with the same face (space.tsx).
   And 查看: everything, or one kind, with counts. */
import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import type { ReactNode } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import { sharerName } from "./block.tsx";
import type { ArchiveProps, Names, T } from "./face.ts";
import { blockHref, KindIcon, kindName, nameOf, PlayIcon, Wave } from "./home.tsx";
import { linkParts } from "./lib/link.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import type { WallCell, WallCount, WallView } from "./lib/wall.ts";
import { ago, Pic } from "./parts.tsx";
import { docLabel } from "./sections.tsx";

type UseFile = ArchiveProps["useFile"];
/** A click on a cell while 选择 is on, `range` when Shift was held; undefined while not selecting. */
type Pick = ((id: string, range: boolean) => void) | undefined;

const LOCK = (
  <svg className="ar-ic" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 11h16v10H4zM8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

/* A text's words after its title: a body that begins with the title does not say it twice */
const restOf = (b: Block): string => {
  const body = (b.body || "").trim();
  const title = (b.title || "").trim();
  return title && body.startsWith(title) ? body.slice(title.length).trim() : body;
};

/** What a cell shows, by kind. */
export function Face({
  cell,
  c,
  tapes,
  useFile,
  t,
}: {
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly tapes: Archive["tapes"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  switch (cell.kind) {
    case "audio":
      return (
        <span className="ar-wc-box au">
          <span className="ar-wc-play">
            <PlayIcon />
          </span>
          <span className="ar-wc-wave">
            {/* As many bars as fit: a recording one cell wide (the space page's) has room for fewer */}
            <Wave tapes={tapes} b={b} n={cell.wide ? 72 : 18} />
          </span>
          <span className="ar-wc-bd">{lengthOf(b.dur || 0)}</span>
        </span>
      );
    case "minutes": {
      const rest = restOf(b);
      return (
        <span className="ar-wc-box tx min">
          <span className="ar-wc-kd">{t("纪要")}</span>
          <b>{nameOf(b, c, t)}</b>
          {rest ? <span className="ar-wc-words">{rest}</span> : null}
        </span>
      );
    }
    case "image":
      /* With no picture to draw (none named, or its file not to be had here: Pic), the kind's icon and the name */
      return (
        <span className="ar-wc-box im">
          <Pic
            useFile={useFile}
            b={b}
            alt=""
            loading="lazy"
            draggable={false}
            fallback={
              <span className="ar-wc-none">
                <KindIcon k="image" />
                <b>{nameOf(b, c, t)}</b>
              </span>
            }
          />
        </span>
      );
    case "link": {
      const lp = linkParts(b);
      return (
        <span className={`ar-wc-box lk${b.pic ? " pic" : ""}`}>
          {b.pic ? (
            <span className="ar-wc-lkpic">
              <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} />
            </span>
          ) : null}
          <span className="ar-wc-lkw">
            <small>
              <KindIcon k="link" />
              {b.site || lp.host}
            </small>
            <b>{lp.main}</b>
          </span>
        </span>
      );
    }
    case "file": {
      const badge = [docLabel(b) || t("文件"), b.pages ? t("{n} 页", { n: b.pages }) : ""].filter(Boolean).join(" · ");
      return (
        <span className={`ar-wc-box dk${b.pic ? " pic" : ""}`}>
          <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} fallback={<b>{nameOf(b, c, t)}</b>} />
          <span className="ar-wc-bd">{badge}</span>
        </span>
      );
    }
    default:
      return <span className="ar-wc-box tx">{b.body || b.title}</span>;
  }
}

/* One cell: a link to the block's page; while 选择 is on, a button pressed and let go */
function Cell({
  cell,
  c,
  tapes,
  pick,
  sel,
  names,
  useFile,
  t,
}: {
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly tapes: Archive["tapes"];
  readonly pick: Pick;
  readonly sel: ReadonlySet<string> | null;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  const on = !!sel?.has(b.id);
  const cls = `ar-pick ar-wc k-${cell.kind}${cell.wide ? " wide" : ""}${pick ? " picking" : ""}${on ? " on" : ""}${b.state === "hide" ? " hid" : ""}${b.private ? " mine" : ""}`;
  const by = [sharerName(b.sharer, names), ago(b.at)].filter(Boolean).join(" · ");
  const inner = (
    <>
      <Face cell={cell} c={c} tapes={tapes} useFile={useFile} t={t} />
      <span className="ar-wc-cap">
        {cell.kind === "text" ? null : <b className="ar-wc-t">{nameOf(b, c, t)}</b>}
        <span className="ar-wc-h">
          <span className="ar-wc-by">{by}</span>
          <Unsent pending={!!b.pending} />
        </span>
      </span>
      {b.private ? (
        <span className="ar-lock" title={t("不公开")}>
          {LOCK}
          <span className="sr">{t("不公开")}</span>
        </span>
      ) : null}
      {b.state === "hide" ? <span className="ar-hid">{t("已隐藏")}</span> : null}
      {pick ? <span className="ar-check" aria-hidden="true" /> : null}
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

export function Wall({
  cells,
  c,
  tapes,
  pick,
  sel,
  names,
  useFile,
  t,
}: {
  readonly cells: readonly WallCell[];
  /** The channel whose wall it is; none for the space page's. */
  readonly c?: Chan;
  readonly tapes: Archive["tapes"];
  readonly pick: Pick;
  readonly sel: ReadonlySet<string> | null;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  if (!cells.length) return null;
  return (
    <div className="ar-wall">
      {cells.map((cell) => (
        <Cell key={cell.b.id} cell={cell} c={c} tapes={tapes} pick={pick} sel={sel} names={names} useFile={useFile} t={t} />
      ))}
    </div>
  );
}

/** 查看: everything, then each kind there is, with how many; the one shown is pressed. */
export function Looks({
  total,
  counts,
  on,
  look,
  t,
}: {
  readonly total: number;
  readonly counts: readonly WallCount[];
  readonly on: WallView;
  readonly look: (view: WallView) => void;
  readonly t: T;
}): ReactNode {
  const items: readonly (readonly [WallView, string, number])[] = [
    ["all", t("全部"), total],
    ...counts.map((x): readonly [WallView, string, number] => [x.kind, x.kind === "minutes" ? t("纪要") : kindName(x.kind, t), x.n]),
  ];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a set of choices, as parts.tsx's Seg; a fieldset would bring its own frame
    <div className="ar-look" role="group" aria-label={t("查看")}>
      {items.map(([k, name, n]) => (
        <button type="button" key={k} className={k === on ? "on" : ""} aria-pressed={k === on} onClick={() => look(k)}>
          <span>{name}</span>
          <span className="n">{fmt.number(n)}</span>
        </button>
      ))}
    </div>
  );
}
