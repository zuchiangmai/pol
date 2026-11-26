/* 档案馆首页（空间页，space.tsx）的搜索结果：输入以后，页头和下面的列表换成「转写稿」「素材」两组（#490）；搜什么在
   lib/shelf.ts。还有几样各页共用的小东西：种类的名字和图标（KindIcon），一件素材在一页上叫什么（nameOf）、它的地址
   （blockHref），一条录音的波形（Wave）。
   转写稿是录音记录里写着的一个文件（app-kit 的 kinds/tape.ts），读档案馆时一起取来；搜的是已经取到这台设备上的 */
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useMemo, useState } from "react";
import type { Archive, ArcTape, Block, Chan } from "../model.ts";
import type { ArchiveProps, T } from "./face.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { linkParts } from "./lib/link.ts";
import { type Doc, type Hit, type LineHit, niceTitle, poolOf, type Row, searchItems, searchLines } from "./lib/shelf.ts";
import { bars, clock as lengthOf } from "./lib/tape.ts";
import { Pic } from "./parts.tsx";

type UseFile = ArchiveProps["useFile"];
type Tapes = Archive["tapes"];

/* ---------- 种类：名字和图标 ---------- */
/** What one item of a kind is called (an untitled item's name, its kind in search results). */
export const kindName = (k: string, t: T): string =>
  ({
    audio: t("录音"),
    image: t("图片"),
    file: t("文件"),
    link: t("链接"),
    text: t("文字"),
  })[k] || t("文字");
/** What all the items of a kind are called, as 查看 lists the kinds to show (plural in English). */
export const kindsName = (k: string, t: T): string =>
  ({
    audio: t("录音", { $ctx: "查看：按种类筛选，这一种的全部素材" }),
    image: t("图片", { $ctx: "查看：按种类筛选，这一种的全部素材" }),
    file: t("文件", { $ctx: "查看：按种类筛选，这一种的全部素材" }),
    link: t("链接", { $ctx: "查看：按种类筛选，这一种的全部素材" }),
    text: t("文字", { $ctx: "查看：按种类筛选，这一种的全部素材" }),
    minutes: t("纪要", { $ctx: "查看：按种类筛选，这一种的全部素材" }),
  })[k] || t("文字", { $ctx: "查看：按种类筛选，这一种的全部素材" });
const PATHS: Readonly<Record<string, string>> = {
  audio: "M9 2h6v12H9zM5 11a7 7 0 0 0 14 0M12 18v4",
  image: "M3 3h18v18H3zM21 15l-4.5-4.5L6 21",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  text: "M4 6h16M4 12h16M4 18h10",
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
export function Square({ b, useFile }: { readonly b: Block; readonly useFile: UseFile }): ReactNode {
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
const whenOf = (c: Chan, t: T): string => (c.ev ? mdLabel(wall(c.ev.start, c.ev.tz)) : t("专题", { $ctx: "种类：这一个是专题" }));
/* 一组最多先摆这么多条，余下的点「显示全部」 */
const LIMIT = 100;

export function Results({ rows, q, tapes, useFile, t }: Shared & { readonly rows: readonly Row[]; readonly q: string }): ReactNode {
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
