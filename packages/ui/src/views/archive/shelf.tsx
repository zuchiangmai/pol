/* 档案馆的首页（#490）：顶上一个搜索框；下面一张列表，按月分组，有素材的活动和这座城的专题是同一种行；
   列表末尾「另有 N 场活动暂无素材」和「新建专题」。输入以后列表换成搜索结果：「转写稿」「素材」两组。
   哪几行、一行摆哪几件、搜什么都在 lib/arc-shelf.ts；这里只画。一行（ShelfRow）、小格（Tile）、种类的图标（KindIcon）、
   一件素材在一页上叫什么（nameOf）活动页、专题页也用。
   转写稿只搜这台设备上有的：录制应用把转写稿（tape/text）只贴在那一场的标签上，城的标签上没有（apps/tape 的 flushText、
   本应用的 fill），所以不订；打开过的那几场，句子已经在这台设备上 */
import { type CSSProperties, useDeferredValue, useMemo, useState } from "react";
import type { ViewOs } from "../../os.ts";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { linkParts } from "./lib/arc.js";
import {
  type BlockLike,
  byMonth,
  type ChanLike,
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
  type WorldLike,
} from "./lib/arc-shelf.ts";
import { mdLabel, monthLabel, wall, weekday } from "./lib/ev.js";
import type { OsHandle } from "./lib/os.ts";
import { bars, clock as lengthOf } from "./lib/tape.js";
import { Pic } from "./pic.tsx";

const t = domain("archive");

/* index.js 给界面的那一份（api）里，这几个文件用到的几样 */
export type City = { id: string; name: string; member?: boolean; steward?: boolean };
export type Tape = { segs: { t: number; text: string }[]; dur: number };
export type ArcApi = {
  me: string;
  here(): City | null;
  canAdd(c: ChanLike, w: WorldLike): boolean;
  seen(w: WorldLike, b: BlockLike): boolean;
  tapeOf(take: string, w?: WorldLike): Tape | null;
  decksOf(take: string, w: WorldLike): BlockLike[];
  flipFor(d: BlockLike, w: WorldLike): { flips: [number, number][]; end: number } | null;
  docLabel(b: BlockLike): string;
  askChannel(): void;
  /* pol: the shell's os, to show a picture by its CID (pic.tsx) */
  os?: Pick<ViewOs, "file">;
};

/* ---------- 种类：名字和图标 ---------- */
export const kindName = (k: string): string =>
  ({
    audio: t("录音"),
    deck: t("图文稿"),
    image: t("图片"),
    file: t("文件"),
    link: t("链接"),
    qa: t("问答"),
    text: t("文字"),
  })[k] || t("文字");
const PATHS: Record<string, string> = {
  audio: "M9 2h6v12H9zM5 11a7 7 0 0 0 14 0M12 18v4",
  deck: "M2 4h20M4 4v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4M12 16v4M8 21h8",
  image: "M3 3h18v18H3zM21 15l-4.5-4.5L6 21",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  qa: "M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z",
  text: "M4 6h16M4 12h16M4 18h10",
  shelf: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3",
  plus: "M12 5v14M5 12h14",
};
export function KindIcon({ k, className = "ar-ic" }: { k: string; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[k] || PATHS.text} />
    </svg>
  );
}
export const PlayIcon = () => (
  <svg className="ar-ic fill" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
);

/* 一件素材在一页上叫什么：录音、演示文稿去掉前缀（lib/arc-shelf.ts 的 niceTitle），在这一场里是全程录音、全场演示文稿；没有名字的按种类写 */
export function nameOf(b: BlockLike, c: ChanLike | null | undefined): string {
  const n = niceTitle(b.title, b.kind, c?.title || "");
  if (n.whole) return b.kind === "audio" ? t("全程录音") : t("全场演示文稿");
  if (n.text) return b.kind === "link" ? linkParts({ ...b, title: n.text }).main : n.text;
  if (b.kind === "link") return linkParts(b).main;
  if (b.kind === "qa" || b.kind === "text") return (b.body || "").replace(/\s+/g, " ").trim().slice(0, 64) || t("未命名");
  return b.kind === "image" ? t("图片") : kindName(b.kind);
}
/* 一件素材的地址：在哪一页里点开的就带着哪一页，返回、上一件下一件都按它 */
export const blockHref = (id: string, chan?: string) => (chan ? `/archive/c/${chan}/b/${id}` : `/archive/b/${id}`);
/* 图按原比例摆，太扁、太长的收一点 */
export const ratioOf = (b: BlockLike, lo = 0.75, hi = 1.8, dflt = 1.4) => (b.w && b.h ? Math.min(hi, Math.max(lo, b.w / b.h)) : dflt);
const pagesOf = (n: number | undefined) => t("{n} 页", { n: n || 0 });

/* 一条录音的波形：这台设备上有这段录音的记录就照它画，没有是一条平线 */
export function Wave({ api, b, n, w }: { api: ArcApi; b: BlockLike; n: number; w?: WorldLike }) {
  const tp = b.take ? api.tapeOf(b.take, w) : null;
  const v: number[] = tp ? bars(tp, n) : [];
  // biome-ignore lint/suspicious/noArrayIndexKey: as in V0.2, a wave's bars are only ever drawn in order
  return <span className="ar-wv">{v.length ? v.map((x, i) => <i key={i} style={{ height: `${Math.round(14 + x * 86)}%` }} />) : <em />}</span>;
}

/* 一行右边的一格 */
export function Tile({ api, b, c }: { api: ArcApi; b: BlockLike; c: ChanLike }) {
  if (b.pic) {
    const paged = b.kind === "deck" || b.kind === "file";
    return (
      <span className="ar-tl pic" style={{ "--ar": ratioOf(b) } as CSSProperties}>
        <Pic api={api} b={b} alt="" loading="lazy" draggable={false} />
        {paged ? <span className="bd">{pagesOf(b.pages)}</span> : null}
      </span>
    );
  }
  if (b.kind === "audio")
    return (
      <span className="ar-tl au">
        <Wave api={api} b={b} n={18} />
        <b>{lengthOf(b.dur || 0)}</b>
      </span>
    );
  if (b.kind === "deck" || b.kind === "file")
    return (
      <span className="ar-tl dk">
        <span>{nameOf(b, c).slice(0, 40)}</span>
        <i>{pagesOf(b.pages)}</i>
      </span>
    );
  return <span className="ar-tl tx">{(b.kind === "link" ? linkParts(b).main : b.body || b.title).slice(0, 60)}</span>;
}

/* 清点：每种几件，只列有的 */
export function Inventory({ inv, subs = 0 }: { inv: [Kind, number][]; subs?: number }) {
  if (!inv.length && !subs) return null;
  return (
    <span className="ar-inv">
      {inv.map(([k, n]) => (
        <span key={k} className={`ar-inv-i k-${k}`}>
          <KindIcon k={k} />
          {kindName(k)} <span className="n">{fmt.number(n)}</span>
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
export function ShelfRow({ api, row }: { api: ArcApi; row: Row }) {
  const c = row.chan,
    e = c.ev;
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
        {row.thin ? null : row.topic ? <span className="ar-place">{t("专题")}</span> : e?.place ? <span className="ar-place">{String(e.place)}</span> : null}
        <Inventory inv={row.inv} subs={row.subs.length} />
      </span>
      {row.strip.length ? (
        <span className="ar-strip" aria-hidden="true">
          {row.strip.map((b) => (
            <Tile key={b.id} api={api} b={b} c={c} />
          ))}
          {row.more > 0 ? <span className="ar-tl more">+{fmt.number(row.more)}</span> : null}
        </span>
      ) : null}
    </a>
  );
}

/* 描出命中的几处 */
export function Marked({ text, hits }: { text: string; hits: Hit[] }) {
  if (!hits.length) return <>{text}</>;
  const out = [];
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
function Square({ api, b }: { api: ArcApi; b: BlockLike }) {
  return b.pic ? (
    <span className="ar-tl ar-sq">
      <Pic api={api} b={b} alt="" loading="lazy" draggable={false} />
    </span>
  ) : (
    <span className={`ar-tl ar-sq kd k-${b.kind}`}>
      <KindIcon k={b.kind} />
    </span>
  );
}
/* 一个活动、一个专题写在结果里的日期：活动是那一天，专题写「专题」 */
const whenOf = (c: ChanLike) => (c.ev ? mdLabel(wall(c.ev.start, c.ev.tz)) : t("专题"));
/* 一组最多先摆这么多条，余下的点「显示全部」 */
const LIMIT = 100;

function Results({ api, rows, q, w }: { api: ArcApi; rows: Row[]; q: string; w: WorldLike }) {
  const pool: Doc[] = useMemo(() => poolOf(rows, nameOf), [rows]);
  /* 一条录音的句子（这台设备上有的）：同一份记录只读一次 */
  const segs = useMemo(() => {
    const got = new Map<string, Tape["segs"] | null>();
    return (b: BlockLike) => {
      if (!b.take) return null;
      if (!got.has(b.take)) got.set(b.take, api.tapeOf(b.take, w)?.segs || null);
      return got.get(b.take);
    };
  }, [w, api]);
  const lines: LineHit[] = useMemo(() => searchLines(pool, segs, q), [pool, segs, q]);
  const items = useMemo(() => searchItems(pool, q), [pool, q]);
  const [all, setAll] = useState({ q: "", lines: false, items: false });
  const more = all.q === q ? all : { q, lines: false, items: false };
  if (!lines.length && !items.length) return <p className="ar-none">{t("未找到相关素材")}</p>;
  const meta = (b: BlockLike) =>
    b.kind === "audio"
      ? lengthOf(b.dur || 0)
      : b.kind === "deck" || b.kind === "file"
        ? pagesOf(b.pages)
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
                  {nameOf(l.block, l.chan)} · <span className="ar-src-c">{l.chan.title || t("未命名")}</span>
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
              <Square api={api} b={x.block} />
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
                  {kindName(x.block.kind)} · <span className="ar-src-c">{x.chan.title || t("未命名")}</span>
                </span>
              </span>
              <span className="ar-mt">
                {meta(x.block) ? <span>{meta(x.block)}</span> : null}
                <span>{whenOf(x.chan)}</span>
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

/* 搜索框里写了什么，按每一条历史记着：点开一条结果再返回，结果还在 */
const typed = new Map<string, string>();
const keyNow = () => String((history.state as { key?: string } | null)?.key || "");

export function Home({ api, w, canNew }: { os: OsHandle; api: ArcApi; w: WorldLike; canNew: boolean }) {
  const c = api.here();
  const here = c ? { id: c.id, member: !!c.member } : null;
  const seen = (b: BlockLike) => api.seen(w, b);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, these are the values it is recomputed on
  const rows = useMemo(() => homeRows(w, { here, me: api.me, seen }), [w, here?.id, here?.member]);
  const groups = useMemo(() => byMonth(rows), [rows]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, these are the values it is recomputed on
  const rest = useMemo(() => restCount(w, { here, seen, now: Date.now() }), [w, here?.id, here?.member]);
  const [q, setQ] = useState(() => typed.get(keyNow()) || "");
  const query = useDeferredValue(q.trim());
  const type = (v: string) => {
    setQ(v);
    typed.set(keyNow(), v);
  };
  return (
    <div className="ar-home">
      <div className="ar-top">
        <label className="ar-search">
          <KindIcon k="search" />
          <input type="search" value={q} placeholder={t("搜索素材和转写稿")} aria-label={t("搜索素材和转写稿")} onChange={(e) => type(e.target.value)} />
        </label>
      </div>
      {query ? (
        <Results api={api} rows={rows} q={query} w={w} />
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.key} className="ar-month" aria-label={monthLabel({ y: g.y, mo: g.mo, d: 1 })}>
              <h2>{monthLabel({ y: g.y, mo: g.mo, d: 1 })}</h2>
              {g.rows.map((r) => (
                <ShelfRow key={r.chan.id} api={api} row={r} />
              ))}
            </section>
          ))}
          {groups.length ? null : <p className="ar-none">{t("暂无素材")}</p>}
          {rest || canNew ? (
            <div className="ar-rest">
              {rest ? <span>{t("另有 {n} 场活动暂无素材", { n: rest })}</span> : <span />}
              {canNew ? (
                <Button className="ar-new-t" onClick={() => api.askChannel()}>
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
