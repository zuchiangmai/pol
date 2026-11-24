/* 档案馆的首页（#490）：顶上一个搜索框；下面一张列表，按月分组，有素材的活动和这座城的专题是同一种行；
   列表末尾「另有 N 场活动暂无素材」和「新建专题」。输入以后列表换成搜索结果：「转写稿」「素材」两组。
   哪几行、一行摆哪几件、搜什么都在 lib/shelf.ts；这里只画。一行（ShelfRow）、小格（Tile）、种类的图标（KindIcon）、
   一件素材在一页上叫什么（nameOf）活动页、专题页也用。
   转写稿是录音记录里写着的一个文件（app-kit 的 kinds/tape.ts），读档案馆时一起取来；搜的是已经取到这台设备上的 */
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { type CSSProperties, type ReactNode, useDeferredValue, useMemo, useState } from "react";
import type { Archive, ArcTape, Block, Chan } from "../model.ts";
import type { ArchiveFace, ArchiveProps, T } from "./face.ts";
import { mdLabel, monthLabel, wall, weekday } from "./lib/ev.ts";
import { linkParts } from "./lib/link.ts";
import {
  byMonth,
  type Doc,
  type Hit,
  homeRows,
  type Kind,
  type LineHit,
  niceTitle,
  poolOf,
  type Row,
  restCount,
  searchItems,
  searchLines,
} from "./lib/shelf.ts";
import { bars, clock as lengthOf } from "./lib/tape.ts";
import { Pic } from "./parts.tsx";

type UseFile = ArchiveProps["useFile"];
type Tapes = Archive["tapes"];

/* ---------- 种类：名字和图标 ---------- */
export const kindName = (k: string, t: T): string =>
  ({
    audio: t("录音"),
    image: t("图片"),
    file: t("文件"),
    link: t("链接"),
    text: t("文字"),
  })[k] || t("文字");
const PATHS: Readonly<Record<string, string>> = {
  audio: "M9 2h6v12H9zM5 11a7 7 0 0 0 14 0M12 18v4",
  image: "M3 3h18v18H3zM21 15l-4.5-4.5L6 21",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  text: "M4 6h16M4 12h16M4 18h10",
  shelf: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3",
  plus: "M12 5v14M5 12h14",
};
export function KindIcon({ k, className = "ar-ic" }: { readonly k: string; readonly className?: string }): ReactNode {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[k] ?? PATHS.text} />
    </svg>
  );
}
export const PlayIcon = (): ReactNode => (
  <svg className="ar-ic fill" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
);

/* 一件素材在一页上叫什么：录音去掉前缀（lib/shelf.ts 的 niceTitle），在这一场里是全程录音；没有名字的按种类写 */
export function nameOf(b: Block, c: Chan | null | undefined, t: T): string {
  const n = niceTitle(b.title, b.kind, c?.title || "");
  if (n.whole) return t("全程录音");
  if (n.text) return b.kind === "link" ? linkParts({ ...b, title: n.text }).main : n.text;
  if (b.kind === "link") return linkParts(b).main;
  if (b.kind === "text") return (b.body || "").replace(/\s+/g, " ").trim().slice(0, 64) || t("未命名");
  return b.kind === "image" ? t("图片") : kindName(b.kind, t);
}
/* 一件素材的地址：在哪一页里点开的就带着哪一页，返回、上一件下一件都按它 */
export const blockHref = (id: string, chan?: string): string => (chan ? `/archive/c/${chan}/b/${id}` : `/archive/b/${id}`);
/* 图按原比例摆，太扁、太长的收一点 */
export const ratioOf = (b: Block, lo = 0.75, hi = 1.8, dflt = 1.4): number => (b.w && b.h ? Math.min(hi, Math.max(lo, b.w / b.h)) : dflt);
const pagesOf = (n: number | undefined, t: T): string => t("{n} 页", { n: n || 0 });

/* 一条录音的波形：这台设备上有这段录音的记录就照它画，没有是一条平线 */
export function Wave({ tapes, b, n }: { readonly tapes: Tapes; readonly b: Block; readonly n: number }): ReactNode {
  const tp = b.take ? tapes.get(b.take) : undefined;
  const v = tp ? bars(tp, n).map((x, pos) => ({ pos, x })) : [];
  return (
    <span className="ar-wv">
      {v.length ? v.map((bar) => <i key={bar.pos} style={{ height: `${Math.round(14 + bar.x * 86)}%` }} />) : <em />}
    </span>
  );
}

interface Shared {
  readonly tapes: Tapes;
  readonly useFile: UseFile;
  readonly t: T;
}

/* 一行右边的一格 */
export function Tile({ b, c, tapes, useFile, t }: Shared & { readonly b: Block; readonly c: Chan }): ReactNode {
  if (b.pic) {
    return (
      <span className="ar-tl pic" style={{ "--ar": ratioOf(b) } as CSSProperties}>
        <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} />
        {b.kind === "file" ? <span className="bd">{pagesOf(b.pages, t)}</span> : null}
      </span>
    );
  }
  if (b.kind === "audio")
    return (
      <span className="ar-tl au">
        <Wave tapes={tapes} b={b} n={18} />
        <b>{lengthOf(b.dur || 0)}</b>
      </span>
    );
  if (b.kind === "file")
    return (
      <span className="ar-tl dk">
        <span>{nameOf(b, c, t).slice(0, 40)}</span>
        <i>{pagesOf(b.pages, t)}</i>
      </span>
    );
  return <span className="ar-tl tx">{(b.kind === "link" ? linkParts(b).main : b.body || b.title).slice(0, 60)}</span>;
}

/* 清点：每种几件，只列有的 */
export function Inventory({
  inv,
  subs = 0,
  t,
}: {
  readonly inv: readonly [Kind, number][];
  readonly subs?: number;
  readonly t: T;
}): ReactNode {
  if (!inv.length && !subs) return null;
  return (
    <span className="ar-inv">
      {inv.map(([k, n]) => (
        <span key={k} className={`ar-inv-i k-${k}`}>
          <KindIcon k={k} />
          {kindName(k, t)} <span className="n">{fmt.number(n)}</span>
        </span>
      ))}
      {subs ? (
        <span className="ar-inv-i">
          <KindIcon k="shelf" />
          {t("活动和专题")} <span className="n">{fmt.number(subs)}</span>
        </span>
      ) : null}
    </span>
  );
}

/* 首页的一行：左边日子（专题是一个记号），中间名称、地点（专题写「专题」）、清点，右边小格。只有一件的收成一行高 */
export function ShelfRow({ row, ...shared }: Shared & { readonly row: Row }): ReactNode {
  const { t } = shared;
  const c = row.chan;
  const e = c.ev;
  return (
    <a className={`ar-shelf-row${row.thin ? " thin" : ""}`} href={`/archive/c/${c.id}`} data-chan={c.id}>
      {row.topic ? (
        <span className="ar-day topic">
          <KindIcon k="shelf" />
        </span>
      ) : (
        <span className="ar-day">
          <b>{row.date.d}</b>
          <span>{weekday(row.date.wd)}</span>
        </span>
      )}
      <span className="ar-shelf-main">
        <b className="ar-shelf-t">{c.title || t("未命名")}</b>
        {row.thin ? null : row.topic ? (
          <span className="ar-place">{t("专题")}</span>
        ) : e?.place ? (
          <span className="ar-place">{String(e.place)}</span>
        ) : null}
        <Inventory inv={row.inv} subs={row.subs.length} t={t} />
      </span>
      {row.strip.length ? (
        <span className="ar-strip" aria-hidden="true">
          {row.strip.map((b) => (
            <Tile key={b.id} b={b} c={c} {...shared} />
          ))}
          {row.more > 0 ? <span className="ar-tl more">+{fmt.number(row.more)}</span> : null}
        </span>
      ) : null}
    </a>
  );
}

/* 描出命中的几处 */
export function Marked({ text, hits }: { readonly text: string; readonly hits: readonly Hit[] }): ReactNode {
  if (!hits.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [a, z] of hits) {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={a}>{text.slice(a, z)}</mark>);
    at = z;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/* 搜索结果左边一格：有图画图，没有画种类的图标 */
function Square({ b, useFile }: { readonly b: Block; readonly useFile: UseFile }): ReactNode {
  return b.pic ? (
    <span className="ar-tl ar-sq">
      <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} />
    </span>
  ) : (
    <span className={`ar-tl ar-sq kd k-${b.kind}`}>
      <KindIcon k={b.kind} />
    </span>
  );
}
/* 一个活动、一个专题写在结果里的日期：活动是那一天，专题写「专题」 */
const whenOf = (c: Chan, t: T): string => (c.ev ? mdLabel(wall(c.ev.start, c.ev.tz)) : t("专题"));
/* 一组最多先摆这么多条，余下的点「显示全部」 */
const LIMIT = 100;

function Results({ rows, q, tapes, useFile, t }: Shared & { readonly rows: readonly Row[]; readonly q: string }): ReactNode {
  const pool: Doc[] = useMemo(() => poolOf(rows, (b, c) => nameOf(b, c, t)), [rows, t]);
  /* 一条录音的句子（这台设备上有的） */
  const segs = useMemo(
    () =>
      (b: Block): ArcTape["segs"] | null =>
        b.take ? (tapes.get(b.take)?.segs ?? null) : null,
    [tapes],
  );
  const lines: LineHit[] = useMemo(() => searchLines(pool, segs, q), [pool, segs, q]);
  const items = useMemo(() => searchItems(pool, q), [pool, q]);
  const [all, setAll] = useState({ q: "", lines: false, items: false });
  const more = all.q === q ? all : { q, lines: false, items: false };
  if (!lines.length && !items.length) return <p className="ar-none">{t("未找到相关素材")}</p>;
  const meta = (b: Block): string =>
    b.kind === "audio"
      ? lengthOf(b.dur || 0)
      : b.kind === "file"
        ? pagesOf(b.pages, t)
        : b.kind === "link"
          ? b.site || linkParts(b).host
          : "";
  return (
    <div className="ar-results">
      {lines.length ? (
        <section aria-label={t("转写稿")}>
          <h3 className="ar-g">
            {t("转写稿")}
            <span className="n">{fmt.number(lines.length)}</span>
          </h3>
          {(more.lines ? lines : lines.slice(0, LIMIT)).map((l) => (
            <a key={`${l.block.id}:${l.t}`} className="ar-hit tr" href={`${blockHref(l.block.id, l.chan.id)}?t=${l.t / 1000}`}>
              <span className="ar-tm">{lengthOf(l.t)}</span>
              <span className="ar-hit-m">
                <b>
                  <Marked text={l.text} hits={l.hits} />
                </b>
                <span className="ar-src">
                  {nameOf(l.block, l.chan, t)} · <span className="ar-src-c">{l.chan.title || t("未命名")}</span>
                </span>
              </span>
            </a>
          ))}
          {!more.lines && lines.length > LIMIT ? (
            <Button className="ar-more" onClick={() => setAll({ ...more, lines: true })}>
              {t("显示全部")}
            </Button>
          ) : null}
        </section>
      ) : null}
      {items.length ? (
        <section aria-label={t("素材")}>
          <h3 className="ar-g">
            {t("素材")}
            <span className="n">{fmt.number(items.length)}</span>
          </h3>
          {(more.items ? items : items.slice(0, LIMIT)).map((x) => (
            <a key={x.block.id} className="ar-hit" href={blockHref(x.block.id, x.chan.id)}>
              <Square b={x.block} useFile={useFile} />
              <span className="ar-hit-m">
                <b>
                  <Marked text={x.name} hits={x.hits} />
                </b>
                {x.snip ? (
                  <span className="ar-sn">
                    <Marked text={x.snip.text} hits={x.snip.hits} />
                  </span>
                ) : null}
                <span className="ar-src">
                  {kindName(x.block.kind, t)} · <span className="ar-src-c">{x.chan.title || t("未命名")}</span>
                </span>
              </span>
              <span className="ar-mt">
                {meta(x.block) ? <span>{meta(x.block)}</span> : null}
                <span>{whenOf(x.chan, t)}</span>
              </span>
            </a>
          ))}
          {!more.items && items.length > LIMIT ? (
            <Button className="ar-more" onClick={() => setAll({ ...more, items: true })}>
              {t("显示全部")}
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function Home({
  w,
  canNew,
  typed,
  onNew,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly canNew: boolean;
  readonly typed: ArchiveFace["typed"];
  readonly onNew: () => void;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const c = w.here;
  const hereId = c?.id ?? "";
  const hereMember = !!c?.member;
  const rows = useMemo(() => homeRows(w, { here: hereId ? { id: hereId, member: hereMember } : null, me: w.me }), [w, hereId, hereMember]);
  const groups = useMemo(() => byMonth(rows), [rows]);
  const rest = useMemo(
    () => restCount(w, { here: hereId ? { id: hereId, member: hereMember } : null, now: Date.now() }),
    [w, hereId, hereMember],
  );
  /* 搜索框里写了什么，页面开着就记着：点开一条结果再返回，结果还在 */
  const [q, setQ] = useState(() => typed.get());
  const query = useDeferredValue(q.trim());
  const type = (v: string): void => {
    setQ(v);
    typed.set(v);
  };
  const shared: Shared = { tapes: w.tapes, useFile, t };
  return (
    <div className="ar-home">
      <div className="ar-top">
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
      </div>
      {query ? (
        <Results rows={rows} q={query} {...shared} />
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.key} className="ar-month" aria-label={monthLabel({ y: g.y, mo: g.mo, d: 1 })}>
              <h2>{monthLabel({ y: g.y, mo: g.mo, d: 1 })}</h2>
              {g.rows.map((r) => (
                <ShelfRow key={r.chan.id} row={r} {...shared} />
              ))}
            </section>
          ))}
          {groups.length ? null : <p className="ar-none">{t("暂无素材")}</p>}
          {rest || canNew ? (
            <div className="ar-rest">
              {rest ? <span>{t("另有 {n} 场活动暂无素材", { n: rest })}</span> : <span />}
              {canNew ? (
                <Button className="ar-new-t" onClick={onNew}>
                  <KindIcon k="plus" />
                  {t("新建专题")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
