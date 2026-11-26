/* A block's page (decided 2026-11-26): on the left the block itself with its own action (a picture; a link and
   「打开」; a recording and its player; a document and 「下载」; a text), on the right a column, top to bottom: its name
   and caption; 「添加到…」 and 「送往发布台」 (a recording's 「生成纪要」 between them) with the 「…」 menu at the end
   (公开, 隐藏, 不公开, 删除…); the facts (分享者, 活动, 添加于, 来源); 所用素材; 所在专题; comments. All of it drawn
   open, nothing folds. An event is an attribute of a block (zumind 0174): 活动 names the event it came from, then those
   it was placed into later; 所在专题 lists topics only.
   Opened inside an event or a topic: on a wide screen a layer over that page (layer.tsx draws its top line), on a phone
   a page of its own whose column starts with that page's name and 上一件、下一件; opened on its own, a page whose
   column starts with the first place it is in.
   录音：几段文件接着播；波形上是标的重点（红旗）；下面是转写稿，点一句就跳到那一秒。
   文件（#163，上传的 PDF、PPTX）：顶上一行格式、大小、页数和「下载」，下面一页一屏往下排，滚到才画。 */

import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Menu, type MenuItem } from "@pol/ui-kit/menu";
import { Unsent } from "@pol/ui-kit/unsent";
import { Check, Ellipsis } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Archive, ArcMarkTo, ArcTape, Block, Chan } from "../model.ts";
import type { ArchiveFace, ArchiveProps, Names, T } from "./face.ts";
import { blockHref, nameOf } from "./home.tsx";
import type { Deck } from "./lib/deck.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { hostOf, linkParts } from "./lib/link.ts";
import { bars, clock, locate, speaker } from "./lib/tape.ts";
import { wallOf } from "./lib/wall.ts";
import { ArrowIcon, ago, Editable, Kv, LinkIcon, Mine, PersonMark, Pic, Say } from "./parts.tsx";
import { docLabel } from "./sections.tsx";
import { SharerName, SharerPick } from "./sharer.tsx";
import type { Ask } from "./sheets.tsx";

/* 文字素材行内改的上限：添加时不限长，一场讲座的转录稿就有几万字。上限太小，改一个字就会被截断再自动存上 */
const TEXT_MAX = 200000;
/* 侧栏、一个人的页面上，频道的颜色跟它是哪一种、谁能放 */
export const visOf = (c: Chan): string => (c.kind === "channel" ? c.status : c.kind);
/** Whether the design assistant may make minutes for a place: it is on for the person, or its city says it is not. */
export type MinutesOk = (chanId: string) => boolean;

/** Builds a slash-safe `/post/...` handoff path carrying `ArcBlock.ref`s (`<did>~<key>`) and optional `eventRef`. */
export function publishHref(eventRef: string | undefined, refs: readonly string[]): string {
  const cleanRefs = refs.filter(Boolean);
  if (eventRef && cleanRefs.length > 0) {
    return `/post/from-event/${encodeURIComponent(`${eventRef}|${cleanRefs.join(",")}`)}`;
  }
  if (cleanRefs.length > 0) {
    return `/post/from/${encodeURIComponent(cleanRefs.join(","))}`;
  }
  return "/post";
}

/** The name the page writes for a block's sharer. */
export const sharerName = (s: Block["sharer"], names: Names): string => ("by" in s ? names.of(s.by) : s.who || "");
/** Who may be picked as a block's sharer: the person, its author and the residents of its cities; by name. */
export function peopleOf(w: Archive, b: Block, names: Names): { id: string; name: string }[] {
  const ids = [...new Set([w.me, b.by, ...(b.inCity ? w.residents : [])].filter((id) => id !== ""))];
  return named(ids, w.me, names);
}
/** People by name, the person first. */
export function named(ids: readonly string[], me: string, names: Names): { id: string; name: string }[] {
  return ids
    .map((id) => ({ id, name: names.of(id) }))
    .sort((a, b) => Number(b.id === me) - Number(a.id === me) || a.name.localeCompare(b.name));
}

/** The blocks of a channel in the order its wall shows them (lib/wall.ts): what 上一件、下一件 and the arrows go through. */
export const seqOf = (w: Archive, c: Chan | undefined): readonly string[] => (c ? wallOf(w, c).map((x) => x.b.id) : []);

/** Where a block stands among a channel's (n / N) with 上一件 and 下一件; nothing when it is not there or alone. */
export function Pager({
  at,
  total,
  step,
  t,
}: {
  readonly at: number;
  readonly total: number;
  readonly step: (d: number) => void;
  readonly t: T;
}): ReactNode {
  if (at < 0 || total < 2) return null;
  return (
    <span className="ar-pager">
      {/* Each button has a class: the shell draws a button with none as its own accent button (ui-layout base.css) */}
      <button
        type="button"
        className="pv"
        aria-label={t("上一件", { $ctx: "按钮：频道里的上一件素材" })}
        disabled={at === 0}
        onClick={() => step(-1)}
      >
        <Chevron />
      </button>
      <span className="ar-pager-n">{`${fmt.number(at + 1)} / ${fmt.number(total)}`}</span>
      <button
        type="button"
        className="nx"
        aria-label={t("下一件", { $ctx: "按钮：频道里的下一件素材" })}
        disabled={at === total - 1}
        onClick={() => step(1)}
      >
        <Chevron />
      </button>
    </span>
  );
}

/** The events a block is in: the one it came from (its own record's), then those it was placed into later. */
function eventsOf(w: Archive, b: Block): Chan[] {
  const origin = b.event !== undefined ? w.chans.get(b.event) : undefined;
  const first = origin?.kind === "event" ? [origin] : [];
  const later = b.in.map((x) => w.chans.get(x.chan)).filter((c): c is Chan => !!c && c.kind === "event" && c.id !== origin?.id);
  return [...first, ...later];
}

/** The topics a block is collected in: 所在专题 lists these, events are in 信息's 活动. */
const topicsOf = (w: Archive, b: Block): Chan[] => b.in.map((x) => w.chans.get(x.chan)).filter((c): c is Chan => !!c && c.kind !== "event");

export interface BlockProps {
  readonly w: Archive;
  readonly id: string;
  /** The channel it was opened from; "" when opened on its own. */
  readonly inChan: string;
  /** Drawn in a layer over that channel's page (layer.tsx), which draws the line at the top itself. */
  readonly layered: boolean;
  readonly names: Names;
  readonly back: () => void;
  readonly ask: Ask;
  readonly minutesOk: MinutesOk;
  readonly face: Pick<ArchiveFace, "edit" | "comment" | "mark" | "fillCard" | "keys" | "missing" | "openDeck" | "at">;
  readonly go: ArchiveProps["go"];
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

export function BlockPage({ w, id, inChan, layered, names, back, ask, minutesOk, face, go, toast, useFile, t }: BlockProps): ReactNode {
  const b = w.blocks.get(id);
  /* The channel it is looked at in: 上一件 and 下一件 (or the arrow keys) go through its wall in the wall's order, each
     step an entry in history */
  const ctx = inChan ? w.chans.get(inChan) : undefined;
  const seq = seqOf(w, ctx);
  const at = seq.indexOf(id);
  const step = (d: number): void => {
    const n = seq[at + d];
    if (at >= 0 && n && ctx) go(blockHref(n, ctx.id));
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(
    () =>
      face.keys((e) => {
        if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
          return;
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest("input, textarea, select, [contenteditable], [role=slider], [role=menu], audio, .ui-sheet")) return;
        e.preventDefault();
        stepRef.current(e.key === "ArrowLeft" ? -1 : 1);
      }),
    [face],
  );
  /* 早先放的链接还没有那一页的卡片：作者打开时补一次。
     钩子都放在下面几个提前返回之前：素材被删、还没取到时少调一个钩子，React 会把整个应用画成「页面无法显示」 */
  const fillId = b && b.kind === "link" && b.by === w.me && b.state !== "drop" && b.may.see ? b.id : "";
  useEffect(() => {
    if (fillId) void face.fillCard(fillId);
  }, [fillId, face]);
  if (!b) return <p className="ar-none">{t("素材不存在")}</p>;
  if (b.state === "drop") return <p className="ar-none">{t("此素材已删除")}</p>;
  if (!b.may.see) return <p className="ar-none">{t("素材不存在")}</p>;
  const mine = b.by === w.me;
  const talk = w.comments.get(b.id) || [];
  const save =
    (key: string) =>
    async (v: string): Promise<boolean | string> => {
      try {
        await face.edit("b", b.id, key, v);
        return true;
      } catch (x) {
        return said(x);
      }
    };
  const say = async (text: string): Promise<boolean | string> => {
    if (!text) return t("请先输入内容");
    try {
      await face.comment(b.id, text);
      return true;
    } catch (x) {
      return said(x);
    }
  };
  /* 分享者（#515）：居民点了去他的档案馆页面，写的名字带链接的点了打开链接；作者和协调者名字旁边多一个「编辑」，挑城里的人或者写一个名字 */
  const sharer = (
    <span className="ar-sharer-v">
      <SharerName s={b.sharer} name={sharerName(b.sharer, names)} />
      {b.may.share ? (
        <SharerPick
          edit
          value={b.sharer}
          name={sharerName(b.sharer, names)}
          people={peopleOf(w, b, names)}
          onPick={async (s) => {
            try {
              await face.edit("b", b.id, "sharer", s);
            } catch (x) {
              toast(said(x), true);
            }
          }}
          t={t}
        />
      ) : null}
    </span>
  );
  const lp = b.kind === "link" ? linkParts(b) : null;
  const content =
    b.kind === "image" && b.pic ? (
      <Pic useFile={useFile} b={b} alt={b.title} />
    ) : b.kind === "link" && lp ? (
      <div className={`ar-link big${b.pic ? " pic" : ""}`}>
        {b.pic ? <Pic useFile={useFile} b={b} className="ar-link-i" alt="" /> : null}
        <span className="ar-link-h">
          <LinkIcon />
          {b.site ? `${b.site} · ${lp.host}` : lp.host}
        </span>
        <span className="ar-link-t">{lp.main}</span>
        {b.desc ? <span className="ar-link-d">{b.desc}</span> : null}
        <span className="ar-link-u">{b.url}</span>
        <a className="btn primary" href={b.url} target="_blank" rel="noopener noreferrer">
          {t("打开 {host}", { host: lp.host })} <ArrowIcon />
        </a>
      </div>
    ) : b.kind === "audio" ? (
      <Player b={b} w={w} face={face} useFile={useFile} t={t} />
    ) : b.kind === "file" ? (
      <FileRead b={b} face={face} useFile={useFile} t={t} />
    ) : mine ? (
      <Editable
        as="div"
        className="ar-text big"
        data-edit="body"
        value={b.body}
        onSave={save("body")}
        ph={t("输入内容")}
        max={TEXT_MAX}
        multi
        t={t}
      />
    ) : (
      <div className="ar-text big">{b.body}</div>
    );
  /* 在哪个频道里：侧栏顶上一行小字。从频道点进来的就是那个频道；直接打开的，是它所在的第一个 */
  const home = ctx ?? b.in.map((x) => w.chans.get(x.chan)).find((c): c is Chan => !!c);
  /* 录音做成纪要放进哪个频道：活动的那个，没有就是第一个；设计助手用那个频道所在的城 */
  const minutesIn = (b.in.find((x) => w.chans.get(x.chan)?.kind === "event") || b.in[0])?.chan;
  /* 「…」: 公开, 隐藏, 不公开 and 删除…, each to those who may (may.open, may.hide, may.mine, may.drop; a private block
     is opened again only by its author, and not hidden); the way the block stands now is checked, and choosing it again
     writes nothing */
  const now: ArcMarkTo = b.private ? "mine" : b.state === "hide" ? "hide" : "open";
  const markItem = (what: ArcMarkTo, label: string): MenuItem => ({
    label,
    icon: <Tick on={what === now} t={t} />,
    onSelect: () => {
      if (what !== now) face.mark(b.id, what).catch((x: unknown) => toast(said(x), true));
    },
  });
  const marks: MenuItem[] = [];
  if (b.may.open) {
    if (!b.private || mine) marks.push(markItem("open", t("公开")));
    if (!b.private && b.may.hide) marks.push(markItem("hide", t("隐藏")));
    if (b.may.mine && ["text", "link", "image", "file"].includes(b.kind)) marks.push(markItem("mine", t("不公开")));
    if (b.may.drop)
      marks.push({
        label: t("删除…"),
        icon: <Tick on={false} t={t} />,
        danger: true,
        onSelect: () => ask({ kind: "drop", id: b.id, after: back }),
      });
  }
  /* 活动: the event it came from first, those it was placed into later after it; each its name (a link to its page in
     the archive) and its day in the event's own zone */
  const events = eventsOf(w, b);
  const topics = topicsOf(w, b);
  return (
    <div className={`ar-bpage k-${b.kind}`}>
      <div className="ar-bview">{content}</div>
      <aside className="ar-bside">
        {!layered && home ? (
          <nav className="ar-up ar-bnav">
            <a href={`/archive/c/${home.id}`} className={`vis-${visOf(home)}`}>
              <Chevron />
              {home.title || t("未命名")}
            </a>
            <Pager at={at} total={seq.length} step={step} t={t} />
          </nav>
        ) : null}
        {mine ? (
          <Editable
            as="h2"
            className="ar-btitle"
            data-edit="title"
            value={lp ? lp.main : b.title}
            onSave={save("title")}
            ph={t("标题")}
            max={120}
            t={t}
          />
        ) : b.title ? (
          <h2 className="ar-btitle">{lp ? lp.main : nameOf(b, home, t)}</h2>
        ) : null}
        {b.kind === "text" || b.kind === "audio" ? null : mine ? (
          <Editable
            as="p"
            className="ar-about"
            data-edit="body"
            value={b.body}
            onSave={save("body")}
            ph={t("说明")}
            max={1000}
            multi
            t={t}
          />
        ) : b.body ? (
          <p className="ar-about">{b.body}</p>
        ) : null}
        {b.private ? (
          <p className="ar-who">
            <Mine t={t} />
            {mine ? t("仅本人和协调者可见") : t("仅作者和协调者可见")}
          </p>
        ) : null}
        <div className="ar-btns">
          {/* biome-ignore lint/a11y/useButtonType: V0.2's markup, kept: no form around it, so a button with no type does nothing more */}
          <button className="btn" onClick={() => ask({ kind: "connect", target: b.id })}>
            {t("添加到…", { $ctx: "按钮：把这件素材添加到别的活动或专题" })}
          </button>
          {b.kind === "audio" && minutesIn && minutesOk(minutesIn) ? (
            // biome-ignore lint/a11y/useButtonType: V0.2's markup, kept (see above)
            <button className="btn" onClick={() => ask({ kind: "minutes", chan: minutesIn, ids: [b.id] })}>
              {t("生成纪要")}
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            onClick={() => {
              const evRef = ctx?.kind === "event" ? ctx.ref : b.in.map((x) => w.chans.get(x.chan)).find((ch) => ch?.kind === "event")?.ref;
              go(publishHref(evRef, [b.ref]));
            }}
          >
            {t("送往发布台")}
          </button>
          {marks.length ? (
            <Menu
              trigger={
                <button type="button" className="btn ar-bmore" aria-label={t("更多")}>
                  <Ellipsis />
                </button>
              }
              items={marks}
            />
          ) : null}
        </div>
        <Kv
          rows={[
            [t("分享者"), sharer],
            events.length
              ? [
                  t("活动", { $ctx: "频道的种类标记" }),
                  <span key="ev" className="ar-evs">
                    {events.map((c, i) => (
                      <Fragment key={c.id}>
                        {i ? t("、", { $ctx: "并列的几个名字之间的分隔号" }) : ""}
                        <a href={`/archive/c/${c.id}`}>{c.title || t("未命名")}</a>
                        {c.ev ? ` · ${mdLabel(wall(c.ev.start, c.ev.tz))}` : ""}
                      </Fragment>
                    ))}
                  </span>,
                ]
              : null,
            [
              t("添加于"),
              <>
                {ago(b.at)}
                <Unsent pending={!!b.pending} />
              </>,
            ],
            b.url
              ? [
                  t("来源"),
                  <a key="src" href={b.url} target="_blank" rel="noopener noreferrer">
                    {lp ? lp.host : hostOf(b.url)}
                  </a>,
                ]
              : null,
          ]}
        />
        {b.from.length ? (
          <>
            <h3 className="ar-side-h">{t("所用素材 {n} 件", { n: b.from.length })}</h3>
            <div className="ar-from">
              {b.from.map((f) => {
                const x = w.blocks.get(f);
                return x?.may.see ? (
                  <a key={f} href={`/archive/b/${f}`}>
                    {x.title || (x.kind === "image" ? t("图片") : (x.body || "").slice(0, 30))}
                  </a>
                ) : null;
              })}
            </div>
          </>
        ) : null}
        <h3 className="ar-side-h">
          {t("所在专题")}
          <span className="ar-sec-n">{topics.length ? fmt.number(topics.length) : ""}</span>
        </h3>
        {topics.length ? (
          <div className="ar-ins">
            {topics.map((c) => (
              <a key={c.id} className={`ar-in vis-${visOf(c)}`} href={`/archive/c/${c.id}`}>
                <b>{c.title || t("未命名")}</b>
                <span>{c.byName || names.of(c.by)}</span>
              </a>
            ))}
          </div>
        ) : (
          <p className="ar-none-s">{t("未添加到专题")}</p>
        )}
        <h3 className="ar-side-h">
          {t("评论")}
          <span className="ar-sec-n">{talk.length ? fmt.number(talk.length) : ""}</span>
        </h3>
        {talk.map((r) => (
          <div key={r.id} className="ar-comment">
            <PersonMark did={r.by} size={28} />
            <div>
              <div className="ar-comment-h">
                <a href={`/archive/u/${r.by}`}>{names.of(r.by)}</a>
                <span>{ago(r.at)}</span>
              </div>
              <p>{r.body.text}</p>
              <Unsent pending={!!r.pending} />
            </div>
          </div>
        ))}
        {b.may.talk ? <Say onSay={say} t={t} /> : null}
      </aside>
    </div>
  );
}

/* Before an item of 「…」: a check on the way the block stands now (said as 当前 to a screen reader), an empty space as
   wide before the others, so the words line up */
function Tick({ on, t }: { readonly on: boolean; readonly t: T }): ReactNode {
  if (!on) return <span className="ar-tick" aria-hidden="true" />;
  return (
    <>
      <Check className="ar-tick" />
      <span className="visually-hidden">{`${t("当前", { $ctx: "更早的版本：现在用的这一版" })} `}</span>
    </>
  );
}

/* ---------- 录音 ---------- */
/* 格子：一条小波形和时长 */
export function AudioCell({ b, tapes }: { readonly b: Block; readonly tapes: Archive["tapes"] }): ReactNode {
  const tp = tapes.get(b.take);
  const w = tp ? bars(tp, 36).map((v, pos) => ({ pos, v })) : [];
  return (
    <div className="ar-aud">
      <span className="ar-aud-w">
        {w.length ? w.map((bar) => <i key={bar.pos} style={{ height: `${Math.round(10 + bar.v * 90)}%` }} />) : <em />}
      </span>
      <span className="ar-aud-d">{clock(b.dur || tp?.dur || 0)}</span>
    </div>
  );
}

/* 素材页：几段文件接着播；波形上是标的重点（红旗）；下面是转写稿，点一句就跳到那一秒。
   pol keeps no speaker names, no fixes and no translations by sentence: the recorder's names and lines are drawn as
   V0.2 drew them for the recorder, and change nothing. */
function Player({
  b,
  w,
  face,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly w: Archive;
  readonly face: BlockProps["face"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const tp: ArcTape | undefined = w.tapes.get(b.take);
  const audio = useRef<HTMLAudioElement | null>(null);
  const after = useRef<{ at: number; play: boolean } | null>(null);
  const [n, setN] = useState(-1);
  const [cur, setCur] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const shown = tp ? (tp.parts.find((p) => p.n === n) ?? tp.parts[0]) : undefined;
  const url = useFile(shown?.file ?? "", shown?.mime || "application/octet-stream");
  /* pol: whether no one has the part's file (a file V0.2 did not keep) */
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    setMissing(false);
    if (!shown?.file) return undefined;
    let gone = false;
    face.missing(shown.file, shown.mime || "application/octet-stream").then(
      (no) => {
        if (!gone) setMissing(no);
      },
      () => {
        if (!gone) setMissing(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [face, shown?.file, shown?.mime]);
  /* 从搜索结果里点的一句（地址上的 ?t=秒，不签名、不进记录）：停在那一句（对准、标出来、滚到眼前），不自己放。
     录音的记录还没到时等它到了再对准，只对准一次 */
  const want = useRef(face.at() * 1000 || 0);
  const jump = useRef(0);
  const onLine = useRef<HTMLLIElement | null>(null);
  const nRef = useRef(n);
  nRef.current = n;
  useEffect(() => {
    const ms = want.current;
    if (!tp || !ms) return;
    want.current = 0;
    setCur(ms);
    /* 文件还没到这台设备上（没有段）也标出那一句；有段的把播放器对准它 */
    const L = locate(tp, ms);
    if (L) {
      after.current = { at: L.at, play: false };
      if (L.part.n !== (tp.parts.find((p) => p.n === nRef.current) ?? tp.parts[0])?.n) setN(L.part.n);
      else if ((audio.current?.readyState ?? 0) >= 1 && audio.current) {
        audio.current.currentTime = L.at / 1000;
        after.current = null;
      }
    }
    jump.current = ms;
  }, [tp]);
  /* 标出来的那一句画好以后滚到眼前（只滚一次） */
  useEffect(() => {
    const el = jump.current && cur === jump.current ? onLine.current : null;
    if (el) {
      jump.current = 0;
      el.scrollIntoView({ block: "center" });
    }
  }, [cur]);
  const lines = useMemo(() => tp?.segs ?? [], [tp]);
  if (!tp) return <p className="ar-none">{t("录音尚未同步")}</p>;
  const part = shown;
  const total = Math.max(tp.dur, b.dur);
  const mine = tp.by === w.me;
  const wave = bars(tp, 140);
  const at = total ? cur / total : 0;
  const seek = (ms: number, play = true): void => {
    const L = locate(tp, ms);
    if (!L || !part) return;
    setCur(ms);
    if (L.part.n !== part.n) {
      after.current = { at: L.at, play };
      setN(L.part.n);
      return;
    }
    if (!audio.current) return;
    audio.current.currentTime = L.at / 1000;
    if (play) audio.current.play().catch(() => {});
  };
  const loaded = (): void => {
    const a = audio.current;
    const go = after.current;
    if (!a) return;
    a.playbackRate = rate;
    if (go) {
      after.current = null;
      a.currentTime = go.at / 1000;
      if (go.play) a.play().catch(() => {});
    }
  };
  const ended = (): void => {
    const nx = part ? tp.parts.find((p) => p.n > part.n) : undefined;
    if (nx) {
      after.current = { at: 0, play: true };
      setN(nx.n);
    } else setPlaying(false);
  };
  const toggle = (): void => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) a.play().catch(() => {});
    else a.pause();
  };
  const speed = (): void => {
    const r = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(r);
    if (audio.current) audio.current.playbackRate = r;
  };
  const now = tp.segs.reduce((k, s, i) => (s.t <= cur ? i : k), -1);
  return (
    <div className="ar-tape">
      <div className="ar-wave-top">
        {tp.marks
          .map((m, pos) => ({ key: `m${pos}-${m}`, m }))
          .map((mark) => (
            <span key={mark.key} className="ar-flag" style={{ left: `${(mark.m / total) * 100}%` }} title={clock(mark.m)} />
          ))}
      </div>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as in V0.2, the wave is a slider reached by keyboard; the click is the mouse's way */}
      <div
        className="ar-wave"
        role="slider"
        aria-label={t("播放进度")}
        aria-valuemin={0}
        aria-valuemax={Math.round(total / 1000)}
        aria-valuenow={Math.round(cur / 1000)}
        tabIndex={0}
        onClick={(ev) => {
          const r = ev.currentTarget.getBoundingClientRect();
          seek(((ev.clientX - r.left) / r.width) * total);
        }}
      >
        {wave
          .map((v, pos) => ({ pos, v }))
          .map((bar) => (
            <i key={bar.pos} className={bar.pos / wave.length < at ? "on" : ""} style={{ height: `${Math.round(8 + bar.v * 92)}%` }} />
          ))}
        <span className="ar-playhead" style={{ left: `${at * 100}%` }} />
      </div>
      <div className="ar-player">
        <button type="button" className="ar-play" aria-label={playing ? t("暂停", { $ctx: "按钮：暂停录音" }) : t("播放")} onClick={toggle}>
          {playing ? "❚❚" : "▶"}
        </button>
        <span className="ar-time">
          <b>{clock(cur)}</b> / {clock(total)}
        </span>
        <button type="button" className="ar-rate" onClick={speed}>
          {`${rate}×`}
        </button>
      </div>
      {part ? (
        // biome-ignore lint/a11y/useMediaCaption: a recording's words are its transcript, drawn below it
        <audio
          ref={audio}
          preload="metadata"
          src={url || undefined}
          onLoadedMetadata={loaded}
          onEnded={ended}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(ev) => setCur(part.t0 + ev.currentTarget.currentTime * 1000)}
        />
      ) : null}
      {part && missing ? <p className="ar-none-s">{t("这段录音的文件没有保留下来，转写稿照常可读。")}</p> : null}
      {tp.segs.length ? (
        <div className="ar-script-h">
          <h3 className="ar-side-h">{t("转写稿")}</h3>
        </div>
      ) : null}
      {tp.segs.length ? (
        <ol className="ar-script">
          {lines.map((s, i) => (
            <li key={s.t} className={i === now ? "on" : ""} ref={i === now ? onLine : undefined}>
              <button type="button" className="ar-at" onClick={() => seek(s.t)}>
                {clock(s.t)}
              </button>
              {s.sp ? (
                mine ? (
                  <button type="button" className="ar-sp">
                    {speaker(tp, s.sp, t)}
                  </button>
                ) : (
                  <b className="ar-sp">{speaker(tp, s.sp, t)}</b>
                )
              ) : (
                <span />
              )}
              {mine ? (
                <Editable as="span" className="ar-line" value={s.text} onSave={async () => true} ph="" max={2000} multi t={t} />
              ) : (
                <span className="ar-line">{s.text}</span>
              )}
            </li>
          ))}
        </ol>
      ) : null}
      {/* Captions translated while recording (字幕译成): the translation under the transcript, drawn open, a few minutes
          a paragraph, each at the last sentence of its minutes */}
      {tp.trText.length && !tp.langs.has(tp.tr) ? (
        <div className="ar-trs">
          <h3 className="ar-side-h">{t("译文 · {lang}", { lang: fmt.language(tp.tr, lang()) })}</h3>
          {tp.trText.map((x) => (
            <p key={x.t} lang={tp.tr}>
              <button type="button" className="ar-at" onClick={() => seek(x.t)}>
                {clock(x.t)}
              </button>
              {x.text}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* 一页：宽度跟着框走（ResizeObserver），滚到附近才画（IntersectionObserver）。能点的是一个按钮，点了从这一页开始放 */
const pageName = (n: number, t: T): string => (n ? t("第 {n} 页", { n }) : t("无幻灯片"));
function Slide({ d, i, label, t }: { readonly d: Deck | null; readonly i: number; readonly label: string; readonly t: T }): ReactNode {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el || !d) return undefined;
    let last = 0;
    let near = typeof IntersectionObserver === "undefined";
    const draw = (): void => {
      const width = Math.floor(el.clientWidth);
      if (!near || !width || Math.abs(width - last) < 2) return;
      last = width;
      if (frame.current) {
        frame.current.style.width = `${width}px`;
        frame.current.style.height = `${Math.floor(width * d.ratio(i))}px`;
      }
      const into = d.kind === "pdf" ? canvas.current : frame.current;
      if (into) Promise.resolve(d.draw(i, into, width)).catch(() => setBad(true));
    };
    const io = near
      ? null
      : new IntersectionObserver(
          (xs) => {
            if (xs.some((x) => x.isIntersecting)) {
              near = true;
              io?.disconnect();
              draw();
            }
          },
          { rootMargin: "900px 0px" },
        );
    io?.observe(el);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(draw) : null;
    ro?.observe(el);
    draw();
    return () => {
      io?.disconnect();
      ro?.disconnect();
    };
  }, [d, i]);
  const inner = !d ? null : bad ? (
    <span className="ar-dbad">{t("无法预览此文件")}</span>
  ) : d.kind === "pdf" ? (
    <canvas ref={canvas} />
  ) : (
    <iframe ref={frame} sandbox="" referrerPolicy="no-referrer" title={label} tabIndex={-1} />
  );
  return (
    <div
      ref={box}
      className={`ar-dslide${d ? "" : " wait"}`}
      style={{ aspectRatio: d ? `1 / ${d.ratio(i)}` : "16 / 9" }}
      role="img"
      aria-label={label}
      aria-busy={!d}
    >
      {inner}
    </div>
  );
}

/* 文件素材（#163，上传的 PDF、PPTX）：顶上一行格式、大小、页数和「下载」，下面一页一屏往下排，滚到才画 */
const sizeOf = (n: number): string =>
  n >= 1048576 ? `${fmt.number(Math.round(n / 104857.6) / 10)} MB` : `${fmt.number(Math.max(1, Math.round(n / 1024)))} KB`;
function FileRead({
  b,
  face,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly face: BlockProps["face"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const f = b.files?.[0];
  const [d, setD] = useState<Deck | null>(null);
  const [bad, setBad] = useState(false);
  const fileId = f?.file ?? "";
  const blockRef = useRef(b);
  blockRef.current = b;
  useEffect(() => {
    let off = false;
    let opened: Deck | null = null;
    setD(null);
    setBad(false);
    if (fileId)
      face.openDeck(blockRef.current).then(
        (dd) => {
          if (off) {
            dd.close();
            return;
          }
          opened = dd;
          setD(dd);
        },
        () => {
          if (!off) setBad(true);
        },
      );
    return () => {
      off = true;
      opened?.close();
    };
  }, [fileId, face]);
  /* pol: the file's address on this device, by its CID */
  const href = useFile(f?.file ?? "", f?.type || "application/octet-stream");
  if (!f) return null;
  const n = d ? d.count : b.pages;
  const slideNums = Array.from({ length: Math.max(1, n || 1) }, (_, idx) => idx);
  return (
    <div className="ar-fread">
      <div className="ar-ftop">
        <span className="ar-fmeta">
          {[docLabel(b), sizeOf(f.size), n ? t("{n} 页", { n: fmt.number(n) }) : ""].filter(Boolean).join(" · ")}
        </span>
        <a className="btn" download={f.name || b.title || docLabel(b).toLowerCase()} href={href || undefined}>
          {t("下载", { $ctx: "按钮：下载原文件" })}
        </a>
      </div>
      {bad ? (
        <p className="ar-fill-why">{t("无法预览此文件")}</p>
      ) : (
        slideNums.map((num) => <Slide key={num} d={d} i={num} label={pageName(num + 1, t)} t={t} />)
      )}
    </div>
  );
}
