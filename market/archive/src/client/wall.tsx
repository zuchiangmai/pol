import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import { Layers } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import { sharerName } from "./block.tsx";
import type { ArchiveProps, Names, T } from "./face.ts";
import { KindIcon, kindsName, nameOf, PlayIcon, Wave } from "./home.tsx";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf } from "./lib/routes.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import type { WallCell, WallCount, WallView } from "./lib/wall.ts";
import { ReportWallFace } from "./live-report.tsx";
import { ago, Pic } from "./parts.tsx";
import { docLabel } from "./sections.tsx";

type UseFile = ArchiveProps["useFile"];
type Pick = ((id: string, range: boolean) => void) | undefined;
type Begin = ((id: string) => void) | undefined;

const LOCK = (
  <svg className="ar-ic" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 11h16v10H4zM8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

const RING = (
  <span className="ar-check-o">
    <svg className="ar-ic" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 12.5l4 4L18 8.5" />
    </svg>
  </span>
);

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
  reports,
  useFile,
  t,
}: {
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  switch (cell.kind) {
    case "deck":
      return (
        <span className={`ar-wc-box sl${b.pic ? " pic" : ""}`}>
          <span className="ar-wc-sltop">
            <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} fallback={<b>{nameOf(b, c, t)}</b>} />
          </span>
          <span className="ar-wc-bd quiet">
            <Layers size={11} aria-hidden="true" />
            <span>{b.pages ? fmt.number(b.pages) : t("Slide transcripts")}</span>
          </span>
        </span>
      );
    case "audio": {
      const tp = b.take ? tapes.get(b.take) : undefined;
      const snip = tp?.segs
        .slice(0, 3)
        .map((s) => s.text)
        .join(" ")
        .trim();
      return (
        <span className={`ar-wc-box au${snip ? " has-snip" : ""}`}>
          {snip ? (
            <span className="ar-wc-aus">{snip}</span>
          ) : (
            <span className="ar-wc-wave">
              <Wave tapes={tapes} b={b} n={cell.wide ? 72 : 18} />
            </span>
          )}
          <span className="ar-wc-bd quiet">
            <PlayIcon />
            <span>{lengthOf(b.dur || 0)}</span>
          </span>
        </span>
      );
    }
    case "minutes": {
      if (b.kind === "report") {
        return <ReportWallFace b={b} c={c} wide={cell.wide} rep={b.report ? reports?.get(b.report) : undefined} t={t} />;
      }
      const rest = restOf(b);
      return (
        <span className="ar-wc-box tx min">
          <span className="ar-wc-kd">{t("Summary")}</span>
          <b>{nameOf(b, c, t)}</b>
          {rest ? <span className="ar-wc-words">{rest}</span> : null}
        </span>
      );
    }
    case "video":
      return (
        <span className="ar-wc-box vd">
          <Pic
            useFile={useFile}
            b={b}
            alt=""
            loading="lazy"
            draggable={false}
            fallback={
              <span className="ar-wc-none">
                <KindIcon k="video" />
                <b>{nameOf(b, c, t)}</b>
              </span>
            }
          />
          <span className="ar-wc-vplay" aria-hidden="true">
            <PlayIcon />
          </span>
          {b.dur ? <span className="ar-wc-bd">{lengthOf(b.dur)}</span> : null}
        </span>
      );
    case "image":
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
      const badge = [docLabel(b) || t("Files"), b.pages ? t("{n, plural, one {# page} other {# pages}}", { n: b.pages }) : ""]
        .filter(Boolean)
        .join(" · ");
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

function Cell({
  w,
  chanCodes,
  blockCodes,
  cell,
  c,
  tapes,
  reports,
  pick,
  begin,
  sel,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly chanCodes: ReadonlyMap<string, string>;
  readonly blockCodes: ReadonlyMap<string, string>;
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly pick: Pick;
  readonly begin: Begin;
  readonly sel: ReadonlySet<string> | null;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  const on = !!sel?.has(b.id);
  const picking = pick !== undefined;
  const self = useRef<HTMLElement | null>(null);
  const keyed = useRef(false);
  const was = useRef(picking);
  useEffect(() => {
    const turned = was.current !== picking;
    was.current = picking;
    if (turned && keyed.current) self.current?.focus({ preventScroll: true });
    keyed.current = false;
  });
  const hold = (el: HTMLElement | null): void => {
    self.current = el;
  };
  const marks = b.private || b.state === "hide" || b.waiting;
  const cls = `ar-wc k-${cell.kind}${cell.wide ? " wide" : ""}${picking ? " picking" : ""}${picking || begin ? " can" : ""}${on ? " on" : ""}${b.state === "hide" || b.waiting ? " hid" : ""}${marks ? " marked" : ""}`;
  const by = [sharerName(b.sharer, names), ago(b.at)].filter(Boolean).join(" · ");
  const tags = b.in.flatMap((x) => {
    const e = x.chan === c?.id ? undefined : w.chans.get(x.chan);
    return e?.kind === "event" ? [e] : [];
  });
  const name = nameOf(b, c, t);
  const inner = (
    <>
      <Face cell={cell} c={c} tapes={tapes} reports={reports} useFile={useFile} t={t} />
      <span className="ar-wc-cap">
        {cell.kind === "text" ? null : <b className="ar-wc-t">{name}</b>}
        {tags.length ? (
          <span className="ar-wc-evs">
            {tags.map((x) => (
              <span key={x.id} className="ar-wc-ev" dir="auto">
                {x.title || t("No name")}
              </span>
            ))}
          </span>
        ) : null}
        <span className="ar-wc-h">
          <span className="ar-wc-by">{by}</span>
          <Unsent pending={!!b.pending} />
        </span>
      </span>
      {marks ? (
        <span className="ar-wc-marks">
          {b.private ? (
            <span className="ar-lock" title={t("Private")}>
              {LOCK}
              <span className="sr">{t("Private")}</span>
            </span>
          ) : null}
          {b.state === "hide" ? (
            <span className="ar-hid">{t("Hidden")}</span>
          ) : b.waiting ? (
            <span className="ar-hid wait">{t("Awaiting approval")}</span>
          ) : null}
        </span>
      ) : null}
    </>
  );
  return (
    <div className={cls} data-block={b.id}>
      {pick ? (
        <button
          ref={hold}
          type="button"
          className="ar-pick"
          onClick={(e) => {
            keyed.current = e.detail === 0;
            pick(b.id, e.shiftKey);
          }}
          aria-pressed={on}
        >
          {inner}
        </button>
      ) : (
        <a ref={hold} className="ar-pick" href={blockHrefOf(w, b.id, c?.id, chanCodes, blockCodes)}>
          {inner}
        </a>
      )}
      {pick ? (
        <span className="ar-check" aria-hidden="true">
          {RING}
        </span>
      ) : begin ? (
        <button
          type="button"
          className="ar-check"
          aria-label={t("Select {name}", { $ctx: "Button: the round check on an item; starts selecting with this item", name })}
          aria-pressed={false}
          onClick={(e) => {
            keyed.current = e.detail === 0;
            begin(b.id);
          }}
        >
          {RING}
        </button>
      ) : null}
    </div>
  );
}

/**
 * The wall of cells. While selecting, `pick` toggles a cell; otherwise each cell opens, and when `begin` is given its
 * round check starts the selection with that cell.
 */
export function Wall({
  w,
  cells,
  c,
  tapes,
  reports,
  pick,
  begin,
  sel,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly cells: readonly WallCell[];
  readonly c?: Chan;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly pick: Pick;
  readonly begin?: Begin;
  readonly sel: ReadonlySet<string> | null;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  if (!cells.length) return null;
  return (
    <div className="ar-wall-wrap">
      <div className="ar-wall">
        {cells.map((cell) => (
          <Cell
            key={cell.b.id}
            w={w}
            chanCodes={chanCodes}
            blockCodes={blockCodes}
            cell={cell}
            c={c}
            tapes={tapes}
            reports={reports}
            pick={pick}
            begin={begin}
            sel={sel}
            names={names}
            useFile={useFile}
            t={t}
          />
        ))}
      </div>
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
    ["all", t("All"), total],
    ...counts.map((x): readonly [WallView, string, number] => [x.kind, kindsName(x.kind, t), x.n]),
  ];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a set of choices, as parts.tsx's Seg; a fieldset would bring its own frame
    <div className="ar-look" role="group" aria-label={t("Show")}>
      {items.map(([k, name, n]) => (
        <button type="button" key={k} className={k === on ? "on" : ""} aria-pressed={k === on} onClick={() => look(k)}>
          <span>{name}</span>
          <span className="n">{fmt.number(n)}</span>
        </button>
      ))}
    </div>
  );
}
