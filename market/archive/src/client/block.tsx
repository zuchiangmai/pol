import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Menu, type MenuItem } from "@pol/ui-kit/menu";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { Check, Copy, Download, Ellipsis, Link2, Maximize2 } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Archive, ArcMarkTo, ArcTape, Block, Chan } from "../model.ts";
import type { ArchiveFace, ArchiveProps, Names, T } from "./face.ts";
import { KindIcon, nameOf } from "./home.tsx";
import type { Deck } from "./lib/deck.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { bytesOf, sizeText, sortCells, specOf } from "./lib/items.ts";
import { hostOf, linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf, chanHref, personHrefOf } from "./lib/routes.ts";
import { bars, clock, locate, speaker } from "./lib/tape.ts";
import { wallOf } from "./lib/wall.ts";
import { when } from "./lib/when.ts";
import { LiveReportView } from "./live-report.tsx";
import { ArrowIcon, Editable, Kv, LinkIcon, Mine, Pic } from "./parts.tsx";
import { videoLabel } from "./sections.tsx";
import { SharerName, SharerPick } from "./sharer.tsx";
import type { Ask } from "./sheets.tsx";

const TEXT_MAX = 200000;
export const visOf = (c: Chan): string => (c.kind === "channel" ? c.status : c.kind);
/** Whether the design assistant may make minutes for a place: it is on for the person, or its city says it is not. */
export type MinutesOk = (chanId: string) => boolean;

/** The name the page writes for a block's sharer. */
export const sharerName = (s: Block["sharer"], names: Names): string => ("by" in s ? names.of(s.by) : s.who || "");
function peopleOf(w: Archive, b: Block, names: Names): { id: string; name: string }[] {
  const ids = [...new Set([w.me, b.by, ...(b.inCity ? w.residents : [])].filter((id) => id !== ""))];
  return named(ids, w.me, names);
}
/** People by name, the person first. */
export function named(ids: readonly string[], me: string, names: Names): { id: string; name: string }[] {
  return ids
    .map((id) => ({ id, name: names.of(id) }))
    .sort((a, b) => Number(b.id === me) - Number(a.id === me) || a.name.localeCompare(b.name));
}

const seqOf = (w: Archive, c: Chan | undefined): readonly string[] =>
  c ? sortCells(wallOf(w, c), "new", () => "").map((x) => x.b.id) : [];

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

function eventsOf(w: Archive, b: Block): Chan[] {
  const origin = b.event !== undefined ? w.chans.get(b.event) : undefined;
  const first = origin?.kind === "event" ? [origin] : [];
  const later = b.in.map((x) => w.chans.get(x.chan)).filter((c): c is Chan => !!c && c.kind === "event" && c.id !== origin?.id);
  return [...first, ...later];
}

const topicsOf = (w: Archive, b: Block): Chan[] => b.in.map((x) => w.chans.get(x.chan)).filter((c): c is Chan => !!c && c.kind !== "event");

interface BlockProps {
  readonly w: Archive;
  readonly id: string;
  readonly inChan: string;
  readonly layered: boolean;
  readonly names: Names;
  readonly back: () => void;
  readonly ask: Ask;
  readonly minutesOk: MinutesOk;
  readonly closed: boolean;
  readonly face: Pick<
    ArchiveFace,
    "edit" | "copy" | "address" | "mark" | "fillCard" | "loadTapes" | "loadReports" | "keys" | "missing" | "openDeck" | "at" | "replace"
  > &
    Pick<ArchiveProps, "useStore" | "actions">;
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

function minuteSourcesOf(w: Archive, chanId: string, current: Block): string[] {
  const out = [current.id];
  const chan = w.chans.get(chanId);
  if (chan?.kind !== "event") return out;
  for (const conn of chan.list) {
    if (!conn.block || conn.block === current.id) continue;
    const sibling = w.blocks.get(conn.block);
    if (!sibling?.may.see || sibling.private || sibling.state !== "open") continue;
    if (sibling.kind === "audio" || sibling.kind === "report") out.push(sibling.id);
  }
  return out;
}

const EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
  "audio/mpeg": "mp3",
  "video/quicktime": "mov",
};

function saveName(title: string, type: string): string {
  const ext = EXT[type] ?? type.split("/")[1] ?? "";
  if (!ext || /\.[a-z0-9]{2,5}$/i.test(title)) return title;
  return `${title}.${ext}`;
}

function fileOf(b: Block | undefined): { readonly cid: string; readonly type: string; readonly name: string } | null {
  if (!b) return null;
  if (b.kind === "image")
    return b.pic ? { cid: b.pic, type: b.picType || "application/octet-stream", name: saveName(b.title || "image", b.picType) } : null;
  const f = b.files?.[0];
  if (!f || (b.kind !== "file" && b.kind !== "video" && b.kind !== "audio")) return null;
  const fallback = b.kind === "video" ? "video/mp4" : b.kind === "audio" ? "audio/mpeg" : "application/octet-stream";
  return { cid: f.file, type: f.type || fallback, name: f.name || saveName(b.title || b.kind, f.type) };
}

export function BlockPage({ w, id, inChan, layered, names, back, ask, minutesOk, closed, face, toast, useFile, t }: BlockProps): ReactNode {
  const b = w.blocks.get(id);
  const [zoomed, setZoomed] = useState("");
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const ctx = inChan ? w.chans.get(inChan) : undefined;
  const seq = seqOf(w, ctx);
  const at = seq.indexOf(id);
  const step = (d: number): void => {
    const n = seq[at + d];
    if (at >= 0 && n && ctx) face.replace(blockHrefOf(w, n, ctx.id, chanCodes, blockCodes));
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(
    () =>
      face.keys((e) => {
        if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
          return;
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest("input, textarea, select, [contenteditable], [role=slider], [role=menu], audio, video, .ui-sheet")) return;
        e.preventDefault();
        stepRef.current(e.key === "ArrowLeft" ? -1 : 1);
      }),
    [face],
  );
  const fillId = b && b.kind === "link" && b.by === w.me && b.state !== "drop" && b.may.see && !closed ? b.id : "";
  const takeId = b && b.kind === "audio" && b.take !== "" && b.state !== "drop" && b.may.see ? b.take : "";
  const reportId = b && b.kind === "report" && b.report && b.state !== "drop" && b.may.see ? b.report : "";
  useEffect(() => {
    if (fillId) void face.fillCard(fillId);
    if (takeId) void face.loadTapes?.([takeId]);
    if (reportId) void face.loadReports?.([reportId]);
  }, [fillId, takeId, reportId, face]);
  const file = fileOf(b);
  const fileUrl = useFile(file?.cid ?? "", file?.type ?? "application/octet-stream");
  if (!b) return <p className="ar-none">{t("素材不存在")}</p>;
  if (b.state === "drop") return <p className="ar-none">{t("此素材已删除")}</p>;
  if (!b.may.see) return <p className="ar-none">{t("素材不存在")}</p>;
  const author = b.by === w.me;
  const mine = author && !closed;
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
  const copy = (text: string): void => {
    face.copy(text).then(
      (ok) => toast(ok ? t("已复制") : t("复制失败"), !ok),
      () => toast(t("复制失败"), true),
    );
  };
  const sharer = (
    <span className="ar-sharer-v">
      <SharerName s={b.sharer} name={sharerName(b.sharer, names)} personHref={(did) => personHrefOf(w, names, did)} />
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
  const zoomable = (b.kind === "image" && !!b.pic) || (b.kind === "file" && !!b.files?.length);
  const content =
    b.kind === "image" ? (
      <Pic useFile={useFile} b={b} alt={b.title} fallback={<KindIcon k="image" className="ar-ic ar-bnone" />} />
    ) : b.kind === "link" && lp ? (
      <div className={`ar-link big${b.pic ? " pic" : ""}`}>
        {b.pic ? <Pic useFile={useFile} b={b} className="ar-link-i" alt="" /> : null}
        <span className="ar-link-h">
          <LinkIcon />
          {b.site ? `${b.site} · ${lp.host}` : lp.host}
        </span>
        {b.desc ? <span className="ar-link-d">{b.desc}</span> : null}
        <span className="ar-link-u">{b.url}</span>
        <a className="btn primary" href={b.url} target="_blank" rel="noopener noreferrer">
          {t("打开 {host}", { host: lp.host })} <ArrowIcon />
        </a>
      </div>
    ) : b.kind === "audio" && b.take === "" ? (
      <AudioRead b={b} face={face} useFile={useFile} t={t} />
    ) : b.kind === "audio" ? (
      <Player b={b} w={w} face={face} useFile={useFile} t={t} />
    ) : b.kind === "report" ? (
      <LiveReportView b={b} w={w} inChan={inChan ?? ""} names={names} t={t} />
    ) : b.kind === "video" ? (
      <VideoRead b={b} face={face} useFile={useFile} t={t} />
    ) : b.kind === "file" ? (
      <FileRead b={b} face={face} cover t={t} />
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
  const home = ctx ?? b.in.map((x) => w.chans.get(x.chan)).find((c): c is Chan => !!c);
  const minutesIn = (b.in.find((x) => w.chans.get(x.chan)?.kind === "event") || b.in[0])?.chan;
  const now: ArcMarkTo = b.private ? "mine" : b.state === "hide" ? "hide" : "open";
  const markItem = (what: ArcMarkTo, label: string): MenuItem => ({
    label,
    icon: <Tick on={what === now} t={t} />,
    onSelect: () => {
      if (what !== now) face.mark(b.id, what).catch((x: unknown) => toast(said(x), true));
    },
  });
  const more: MenuItem[] = [];
  if (!closed && (b.kind === "audio" || b.kind === "report") && minutesIn && minutesOk(minutesIn))
    more.push({ label: t("生成纪要"), onSelect: () => ask({ kind: "minutes", chan: minutesIn, ids: minuteSourcesOf(w, minutesIn, b) }) });
  if (!closed && b.may.open) {
    if (!b.private || mine) more.push(markItem("open", t("公开")));
    if (!b.private && b.may.hide) more.push(markItem("hide", t("隐藏")));
    if (b.may.mine && ["text", "link", "image", "video", "file"].includes(b.kind)) more.push(markItem("mine", t("不公开")));
    if (b.may.drop)
      more.push({
        label: t("删除…"),
        icon: <Tick on={false} t={t} />,
        danger: true,
        onSelect: () => ask({ kind: "drop", id: b.id, after: back }),
      });
  }
  const events = eventsOf(w, b);
  const topics = topicsOf(w, b);
  const format =
    b.kind === "video" ? videoLabel(b) : b.kind === "audio" ? (b.files?.[0]?.name.match(/\.([^.]+)$/)?.[1] ?? "").toUpperCase() : "";
  const spec = b.kind === "link" ? "" : [format, specOf(b, t), bytesOf(b) ? sizeText(bytesOf(b)) : ""].filter(Boolean).join(" · ");
  const page = face.address(blockHrefOf(w, b.id));
  return (
    <div className={`ar-bpage k-${b.kind}`}>
      <div className={zoomable ? "ar-bview zoomable" : "ar-bview"}>
        {content}
        {zoomable ? (
          <button type="button" className="ar-zoom-in" onClick={() => setZoomed(b.id)}>
            <span>
              <Maximize2 aria-hidden="true" />
              {t("放大查看")}
            </span>
          </button>
        ) : null}
      </div>
      <aside className="ar-bside">
        {!layered && home ? (
          <nav className="ar-up ar-bnav">
            <a href={chanHref(w, home, chanCodes)} className={`vis-${visOf(home)}`}>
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
        ) : (
          <h2 className="ar-btitle">{lp ? lp.main : nameOf(b, home, t)}</h2>
        )}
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
            {author ? t("仅本人和协调者可见") : t("仅作者和协调者可见")}
          </p>
        ) : null}
        <div className="ar-btns">
          {file ? (
            <a className="btn" download={file.name} href={fileUrl || undefined} aria-disabled={fileUrl ? undefined : true}>
              <Download aria-hidden="true" />
              {t("下载", { $ctx: "按钮：下载原文件" })}
            </a>
          ) : null}
          {b.kind === "link" && b.url ? (
            <button type="button" className="btn" onClick={() => copy(b.url)}>
              <Copy aria-hidden="true" />
              {t("复制网址")}
            </button>
          ) : b.kind === "text" && b.body ? (
            <button type="button" className="btn" onClick={() => copy(b.body)}>
              <Copy aria-hidden="true" />
              {t("复制文字")}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={() => copy(page)}>
            <Link2 aria-hidden="true" />
            {t("复制链接", { $ctx: "按钮：复制这件资料在档案馆里的地址" })}
          </button>
          {closed ? null : (
            // biome-ignore lint/a11y/useButtonType: V0.2's markup, kept: no form around it, so a button with no type does nothing more
            <button className="btn ar-addto" onClick={() => ask({ kind: "addTo", ids: [b.id] })}>
              {t("添加到…", { $ctx: "按钮：把这件素材添加到别的活动或专题" })}
            </button>
          )}
          {more.length ? (
            <Menu
              trigger={
                <button type="button" className="btn ar-bmore" aria-label={t("更多")}>
                  <Ellipsis />
                </button>
              }
              items={more}
            />
          ) : null}
        </div>
        {closed && (author || w.here?.member) ? <p className="ar-none-s ar-shut">{t("这座城已关闭，不能再添加或更改内容。")}</p> : null}
        <Kv
          rows={[
            [t("上传人"), sharer],
            events.length
              ? [
                  t("活动", { $ctx: "频道的种类标记" }),
                  <span key="ev" className="ar-evs">
                    {events.map((c, i) => (
                      <Fragment key={c.id}>
                        {i ? t("、", { $ctx: "并列的几个名字之间的分隔号" }) : ""}
                        <a href={chanHref(w, c, chanCodes)}>{c.title || t("未命名")}</a>
                        {c.ev ? ` · ${mdLabel(wall(c.ev.start, c.ev.tz))}` : ""}
                      </Fragment>
                    ))}
                  </span>,
                ]
              : null,
            topics.length
              ? [
                  t("专题", { $ctx: "种类：这一个是专题" }),
                  <span key="tp" className="ar-evs">
                    {topics.map((c, i) => (
                      <Fragment key={c.id}>
                        {i ? t("、", { $ctx: "并列的几个名字之间的分隔号" }) : ""}
                        <a href={chanHref(w, c, chanCodes)}>{c.title || t("未命名")}</a>
                      </Fragment>
                    ))}
                  </span>,
                ]
              : null,
            spec ? [t("规格"), spec] : null,
            [
              t("上传时间"),
              <>
                {when(b.at)}
                <Unsent pending={!!b.pending} />
              </>,
            ],
            b.url && b.kind !== "link"
              ? [
                  t("来源"),
                  <a key="src" href={b.url} target="_blank" rel="noopener noreferrer">
                    {hostOf(b.url)}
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
                  <a key={f} href={blockHrefOf(w, x.id, undefined, chanCodes, blockCodes)}>
                    {x.title || (x.kind === "image" ? t("图片") : x.kind === "video" ? t("视频") : (x.body || "").slice(0, 30))}
                  </a>
                ) : null;
              })}
            </div>
          </>
        ) : null}
      </aside>
      {zoomable ? (
        <Sheet
          open={zoomed === b.id}
          onOpenChange={(on) => setZoomed(on ? b.id : "")}
          title={lp ? lp.main : nameOf(b, home, t)}
          closeLabel={t("关闭")}
          className="ar-zoom"
        >
          {file ? (
            <a className="btn ar-zoom-dl" download={file.name} href={fileUrl || undefined} aria-disabled={fileUrl ? undefined : true}>
              <Download aria-hidden="true" />
              {t("下载", { $ctx: "按钮：下载原文件" })}
            </a>
          ) : null}
          <div className="ar-zoom-body">
            {b.kind === "image" ? (
              <Pic useFile={useFile} b={b} alt={b.title} fallback={<KindIcon k="image" className="ar-ic ar-bnone" />} />
            ) : (
              <FileRead b={b} face={face} cover={false} t={t} />
            )}
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}

function Tick({ on, t }: { readonly on: boolean; readonly t: T }): ReactNode {
  if (!on) return <span className="ar-tick" aria-hidden="true" />;
  return (
    <>
      <Check className="ar-tick" />
      <span className="visually-hidden">{`${t("当前", { $ctx: "更早的版本：现在用的这一版" })} `}</span>
    </>
  );
}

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

function VideoRead({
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
  const [missing, setMissing] = useState(false);
  const [bad, setBad] = useState(false);
  const fileId = f?.file ?? "";
  const fileType = f?.type || "video/mp4";
  useEffect(() => {
    setMissing(false);
    setBad(false);
    if (!fileId) return undefined;
    let gone = false;
    face.missing(fileId, fileType).then(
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
  }, [face, fileId, fileType]);
  const href = useFile(fileId, fileType);
  const poster = useFile(b.pic, b.picType || "application/octet-stream");
  if (!f) return null;
  return (
    <div className="ar-fread ar-vread">
      {missing && !href ? (
        <p className="ar-fill-why">{t("视频尚未同步")}</p>
      ) : (
        <div className="ar-vbox">
          {/* biome-ignore lint/a11y/useMediaCaption: user-uploaded event short videos carry no separate caption track */}
          <video
            controls
            playsInline
            preload="metadata"
            poster={poster || undefined}
            src={href || undefined}
            onError={() => setBad(true)}
          />
          {bad ? <p className="ar-fill-why">{t("无法预览此视频，可下载原文件查看")}</p> : null}
        </div>
      )}
    </div>
  );
}
function AudioRead({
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
  const [missing, setMissing] = useState(false);
  const [bad, setBad] = useState(false);
  const fileId = f?.file ?? "";
  const fileType = f?.type || "audio/mpeg";
  useEffect(() => {
    setMissing(false);
    setBad(false);
    if (!fileId) return undefined;
    let gone = false;
    face.missing(fileId, fileType).then(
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
  }, [face, fileId, fileType]);
  const href = useFile(fileId, fileType);
  if (!f) return null;
  return (
    <div className="ar-fread ar-aread">
      {missing && !href ? (
        <p className="ar-fill-why">{t("录音尚未同步")}</p>
      ) : (
        <>
          {/* biome-ignore lint/a11y/useMediaCaption: an uploaded recording carries no caption track */}
          <audio controls preload="metadata" src={href || undefined} onError={() => setBad(true)} />
          {bad ? <p className="ar-fill-why">{t("无法播放此录音，可下载原文件收听")}</p> : null}
        </>
      )}
    </div>
  );
}
function FileRead({
  b,
  face,
  cover,
  t,
}: {
  readonly b: Block;
  readonly face: BlockProps["face"];
  readonly cover: boolean;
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
  if (!f) return null;
  const n = d ? d.count : b.pages;
  if (bad)
    return (
      <div className="ar-fread">
        <p className="ar-fill-why">{t("无法预览此文件")}</p>
      </div>
    );
  if (cover)
    return (
      <div className="ar-fread cover">
        <Slide d={d} i={0} label={pageName(1, t)} t={t} />
        {n && n > 1 ? <span className="ar-fpages">{t("共 {n} 页", { n: fmt.number(n) })}</span> : null}
      </div>
    );
  const slideNums = Array.from({ length: Math.max(1, n || 1) }, (_, idx) => idx);
  return (
    <div className="ar-fread">
      {slideNums.map((num) => (
        <Slide key={num} d={d} i={num} label={pageName(num + 1, t)} t={t} />
      ))}
    </div>
  );
}
