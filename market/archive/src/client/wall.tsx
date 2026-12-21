import { resolvedCreators } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import { Layers, LayoutGrid } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { preferredManuscript } from "../article-languages.ts";
import type { Archive, Block, Chan } from "../model.ts";
import { KindIcon, kindName, kindsName, nameOf, PlayIcon, Wave } from "./home.tsx";
import { linkParts } from "./lib/link.ts";
import { type Near, nearWatch } from "./lib/near.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf } from "./lib/routes.ts";
import { readerCreators } from "./lib/shelf.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import type { WallCell, WallCount, WallView } from "./lib/wall.ts";
import { ReportWallFace } from "./live-report.tsx";
import { ago, Pic } from "./parts.tsx";
import { docLabel } from "./sections.tsx";
import type { SortSay } from "./sort.ts";
import { useSort } from "./sort.ts";
import type { ArchiveFace, ArchiveProps, Names, T } from "./store.ts";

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

const restOf = (b: Block, shownTitle?: string): string => {
  const msLead = (b.kind === "recap" || b.kind === "article") && !b.bodyEdited ? preferredManuscript(b, lang())?.lead?.trim() : undefined;
  const body = (msLead ?? b.body ?? "").trim();
  const title = (shownTitle ?? b.title ?? "").trim();
  return title && body.startsWith(title) ? body.slice(title.length).trim() : body;
};

export function Face({
  cell,
  c,
  tapes,
  reports,
  loadArticles,
  useFile,
  near = true,
  t,
}: {
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly loadArticles?: ArchiveFace["loadArticles"];
  readonly useFile: UseFile;
  readonly near?: boolean;
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  const needsArticles =
    near &&
    Boolean(loadArticles) &&
    (b.kind === "recap" || b.kind === "article") &&
    (b.articleCredits?.size ?? 0) > (b.articles?.size ?? 0);
  useEffect(() => {
    if (needsArticles) void loadArticles?.([b.id]);
  }, [needsArticles, loadArticles, b.id]);
  if (b.kind === "report") {
    return <ReportWallFace b={b} c={c} wide={cell.wide} rep={b.report ? reports?.get(b.report) : undefined} t={t} />;
  }
  switch (cell.kind) {
    case "deck": {
      if (!b.files?.length && b.take) {
        const tp = tapes.get(b.take);
        const snip = tp?.segs
          .slice(0, 3)
          .map((s) => s.text)
          .join(" ")
          .trim();
        return (
          <span className={`ar-wc-box au${snip ? " has-snip" : ""}`}>
            <span className="ar-wc-kd">{t("Replay")}</span>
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
      return (
        <span className={`ar-wc-box sl${b.pic ? " pic" : ""}`}>
          <span className="ar-wc-sltop">
            <Pic useFile={useFile} b={b} near={near} alt="" loading="lazy" draggable={false} fallback={<b>{nameOf(b, c, t)}</b>} />
          </span>
          <span className="ar-wc-bd quiet">
            <Layers size={11} aria-hidden="true" />
            <span>{b.pages ? fmt.number(b.pages) : t("Replay")}</span>
          </span>
        </span>
      );
    }
    case "audio": {
      const tp = b.take ? tapes.get(b.take) : undefined;
      const snip = tp?.segs
        .slice(0, 3)
        .map((s) => s.text)
        .join(" ")
        .trim();
      return (
        <span className={`ar-wc-box au${snip ? " has-snip" : ""}${b.reel ? " is-reel" : ""}`}>
          {b.reel ? (
            <span className={`ar-wc-kd reel${b.reel.state === "recording" ? " live" : ""}`}>
              {b.reel.state === "recording" ? t("Recording live") : t("Venue", { $ctx: "Tag: raw venue recording badge" })}
            </span>
          ) : null}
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
    case "recap":
    case "article": {
      const badge = cell.kind === "article" ? t("Article") : t("Recap");
      const name = nameOf(b, c, t);
      const rest = restOf(b, name);
      if (b.pic) {
        return (
          <span className="ar-wc-box lk pic">
            <span className="ar-wc-lkpic">
              <Pic useFile={useFile} b={b} near={near} alt="" loading="lazy" draggable={false} />
            </span>
            <span className="ar-wc-lkw">
              <small>
                <KindIcon k={cell.kind} />
                {badge}
              </small>
              <b>{name}</b>
              {rest ? <span className="ar-wc-words">{rest}</span> : null}
            </span>
          </span>
        );
      }
      return (
        <span className="ar-wc-box tx min">
          <span className="ar-wc-kd">{badge}</span>
          <b>{name}</b>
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
            near={near}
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
            near={near}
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
    case "post": {
      const channelsLabel = b.site || linkParts(b).host;
      const excerpt = (b.body || b.title).trim();
      return (
        <span className={`ar-wc-box lk ps${b.pic ? " pic" : ""}`}>
          {b.pic ? (
            <span className="ar-wc-lkpic">
              <Pic useFile={useFile} b={b} near={near} alt="" loading="lazy" draggable={false} />
            </span>
          ) : null}
          <span className="ar-wc-lkw">
            <small>
              <KindIcon k="post" />
              {channelsLabel}
            </small>
            {b.pic ? <b>{b.title}</b> : <span className="ar-wc-pstx">{excerpt}</span>}
          </span>
        </span>
      );
    }
    case "link": {
      const lp = linkParts(b);
      return (
        <span className={`ar-wc-box lk${b.pic ? " pic" : ""}`}>
          {b.pic ? (
            <span className="ar-wc-lkpic">
              <Pic useFile={useFile} b={b} near={near} alt="" loading="lazy" draggable={false} />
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
          <Pic useFile={useFile} b={b} near={near} alt="" loading="lazy" draggable={false} fallback={<b>{nameOf(b, c, t)}</b>} />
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
  names,
  openCreator,
  chanCodes,
  blockCodes,
  cell,
  c,
  tapes,
  reports,
  loadArticles,
  pick,
  begin,
  sel,
  useFile,
  lifted,
  track,
  t,
}: {
  readonly w: Archive;
  readonly names: Names;
  readonly openCreator: (did: string | undefined, label: string) => void;
  readonly chanCodes: ReadonlyMap<string, string>;
  readonly blockCodes: ReadonlyMap<string, string>;
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly loadArticles?: ArchiveFace["loadArticles"];
  readonly pick: Pick;
  readonly begin: Begin;
  readonly sel: ReadonlySet<string> | null;
  readonly useFile: UseFile;
  readonly lifted: boolean;
  readonly track: Near["track"];
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  const box = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = box.current;
    if (near || !el) return undefined;
    return track(el, () => setNear(true));
  }, [near, track]);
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
  const cls = `ar-wc${lifted ? " lifted" : ""} k-${cell.kind}${cell.wide ? " wide" : ""}${picking ? " picking" : ""}${picking || begin ? " can" : ""}${on ? " on" : ""}${b.state === "hide" || b.waiting ? " hid" : ""}${marks ? " marked" : ""}`;
  const creators = resolvedCreators(readerCreators(b.kind, b.creator), w);
  const linked = !picking && creators.length > 0;
  const byline = (
    <span className="ar-wc-h">
      <span className="ar-wc-by">
        {creators.length
          ? creators.map((p, i) => {
              const did = p.did;
              const label = p.name ?? (did ? names.of(did) || did : "");
              return (
                <Fragment key={JSON.stringify(p)}>
                  {i ? t(", ", { $ctx: "Separator between several names in a list" }) : ""}
                  {linked ? (
                    <button type="button" onClick={() => openCreator(did, label)}>
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                </Fragment>
              );
            })
          : ago(b.addedAt ?? b.at)}
      </span>
      <Unsent pending={!!b.pending} />
    </span>
  );
  const name = nameOf(b, c, t);
  const tags = b.in.flatMap((x) => {
    const e = x.chan === c?.id ? undefined : w.chans.get(x.chan);
    return e?.kind === "event" && !(cell.kind === "audio" && e.title === name) ? [e] : [];
  });
  const inner = (
    <>
      <Face cell={cell} c={c} tapes={tapes} reports={reports} loadArticles={loadArticles} useFile={useFile} near={near} t={t} />
      <span className="ar-wc-cap">
        {cell.kind === "text" ||
        cell.kind === "recap" ||
        cell.kind === "article" ||
        (cell.kind === "link" && linkParts(b).main === name) ? null : (
          <b className="ar-wc-t">{name}</b>
        )}
        {cell.kind === "transcript" || cell.kind === "questions" ? <span className="ar-wc-summary">{kindName(cell.kind, t)}</span> : null}
        {tags.length ? (
          <span className="ar-wc-evs">
            {tags.map((x) => (
              <span key={x.id} className="ar-wc-ev" dir="auto">
                {x.title || t("No name")}
              </span>
            ))}
          </span>
        ) : null}
        {linked ? null : byline}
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
    <div ref={box} className={cls} data-block={b.id}>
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
      {linked ? byline : null}
    </div>
  );
}

const said = (say: SortSay | null, name: (id: string) => string, t: T): string => {
  if (!say) return "";
  if (say.kind === "cancel") return t("Move cancelled");
  if (say.kind === "lift")
    return t("Moving {name}. Use the arrow keys to move it, Space to put it down, Escape to cancel.", { name: name(say.id) });
  const at = { n: fmt.number(say.n), total: fmt.number(say.total) };
  return say.kind === "move"
    ? t("Position {n} of {total}", at)
    : t("{name} is now at position {n} of {total}", { name: name(say.id), ...at });
};

export function Wall({
  w,
  names,
  openCreator,
  cells,
  c,
  tapes,
  reports,
  loadArticles,
  pick,
  begin,
  sel,
  useFile,
  sort,
  t,
}: {
  readonly w: Archive;
  readonly names: Names;
  readonly openCreator: (did: string | undefined, label: string) => void;
  readonly cells: readonly WallCell[];
  readonly c?: Chan;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly loadArticles?: ArchiveFace["loadArticles"];
  readonly pick: Pick;
  readonly begin?: Begin;
  readonly sel: ReadonlySet<string> | null;
  readonly useFile: UseFile;
  readonly sort?: ((id: string, before: string | null) => Promise<void>) | undefined;
  readonly t: T;
}): ReactNode {
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const byId = useMemo(() => new Map(cells.map((x) => [x.b.id, x])), [cells]);
  const ids = useMemo(() => cells.map((x) => x.b.id), [cells]);
  const s = useSort(ids, sort);
  const [near] = useState(nearWatch);
  useEffect(() => () => near.stop(), [near]);
  if (!cells.length) return null;
  const drawn = s.ids.flatMap((id) => {
    const x = byId.get(id);
    return x ? [x] : [];
  });
  const name = (id: string): string => {
    const x = byId.get(id);
    return x ? nameOf(x.b, c, t) : "";
  };
  return (
    <div className="ar-wall-wrap">
      <div className={`ar-wall${sort ? " sortable" : ""}${s.lifted ? " sorting" : ""}`} {...s.bind}>
        {drawn.map((cell) => (
          <Cell
            key={cell.b.id}
            w={w}
            names={names}
            openCreator={openCreator}
            chanCodes={chanCodes}
            blockCodes={blockCodes}
            cell={cell}
            c={c}
            tapes={tapes}
            reports={reports}
            loadArticles={loadArticles}
            pick={pick}
            begin={begin}
            sel={sel}
            useFile={useFile}
            lifted={s.lifted === cell.b.id}
            track={near.track}
            t={t}
          />
        ))}
      </div>
      {sort ? (
        <p className="ar-sort-say" aria-live="assertive">
          {said(s.say, name, t)}
        </p>
      ) : null}
    </div>
  );
}

export function Looks({
  icons = false,
  total,
  counts,
  on,
  look,
  t,
}: {
  readonly total: number;
  readonly icons?: boolean;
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
          {icons ? k === "all" ? <LayoutGrid className="ar-ic" aria-hidden="true" /> : <KindIcon k={k} /> : null}
          <span>{name}</span>
          <span className="n">{fmt.number(n)}</span>
        </button>
      ))}
    </div>
  );
}
