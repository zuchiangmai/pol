/* 编辑翻页（#502）：图文稿页原地变成编辑。左边（手机上是底边一条）是「待放入」的那一页和全部页的格子，右边是讲稿一句一行：
   点时刻从那句放，点那句话把待放入的那一页放在这句前面。已放的页在它开始的那句上面有一条标记（提前一句、推后一句、移除），
   时段的开头、结尾各一条（开始、结束）。机器的建议画成虚线的一条（采用、忽略），只在本机算（lib/flip-edit.ts 的 suggest），不签记录。
   一次「保存」签一条完整的翻页记录（src hand，档案馆的 saveFlip），中途不签；有改动时「取消」先问。⌘Z、Ctrl+Z 也是撤销。
   逻辑都在 lib/flip-edit.ts，这里只管画和点 */
import { type ComponentType, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { AlertDialog } from "../../v02/ui/alert-dialog";
import { Button } from "../../v02/ui/button";
import { Sheet } from "../../v02/ui/sheet";
import {
  canEnd,
  canMove,
  canStart,
  type EditState,
  type Flip,
  fromFlip,
  liveSuggestions,
  markAt,
  move,
  moveEnd,
  moveStart,
  nextPick,
  place,
  placedOf,
  remove,
  type Seg,
  type Suggestion,
  sameFlip,
  suggest,
  toFlip,
} from "./lib/flip-edit.ts";
import { clock } from "./lib/tape.js";

const t = domain("archive");

/* 打开的文稿（lib/deck.js 的 openDeck）：这里只取每页的字 */
export type OpenDeck = { count: number; text: (i: number) => Promise<string> };
export type SlideProps = { d: OpenDeck | null; i: number; label: string };
export type DeckEditProps = {
  b: { id: string; pages: number };
  segs: Seg[];
  flip: Flip;
  d: OpenDeck | null;
  Slide: ComponentType<SlideProps>;
  save: (flip: Flip) => Promise<void>;
  done: () => void;
  seek: (ms: number) => void;
  playing: boolean;
  /* 放到了录音的第几毫秒（正在放的那一句按这一次编辑的句子算） */
  cur: number;
  /* 算数的每一版翻页记录（#503），先签的在前；不止一版时顶上有「更早的版本」 */
  versions?: Version[];
};
export type Version = Flip & { id: string; at: number; name: string };

/* 每页的字：一份打开的文稿读一次留着（lib/deck.js 的 text 不留，大文稿每读一遍都要把每页再解析一次） */
const TEXTS = new WeakMap<OpenDeck, Promise<string[]>>();
function textsOf(d: OpenDeck): Promise<string[]> {
  let got = TEXTS.get(d);
  if (!got) {
    got = (async () => {
      const out: string[] = [];
      for (let i = 0; i < d.count; i++) out.push(await d.text(i).catch(() => ""));
      return out;
    })();
    TEXTS.set(d, got);
  }
  return got;
}
const pageName = (n: number) => (n ? t("第 {n} 页", { n }) : t("无幻灯片"));
const CONTEXT = 3;
type Snap = { st: EditState; ignored: Set<number>; last: number };

/* 一句话，和这一页相同的词加下划线 */
function Hit({ text, hits }: { text: string; hits: [number, number][] }) {
  if (!hits.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [a, z] of hits) {
    if (a > at) out.push(text.slice(at, a));
    out.push(
      <span key={a} className="ar-ed-hit">
        {text.slice(a, z)}
      </span>,
    );
    at = z;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

/* 「更早的版本」那张纸：一行一版，新的在上；签的时刻、签的人、已放几页；现在用的标「当前」，别的「恢复」 */
function History({
  versions,
  open,
  onOpenChange,
  restore,
  busy,
}: {
  versions: Version[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
  restore: (v: Version) => void;
  busy: boolean;
}) {
  const rows = [...versions].reverse();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t("更早的版本")} closeLabel={t("关闭")} className="ar-ed-hist">
      <ol className="ar-ed-vers">
        {rows.map((v, k) => (
          <li key={v.id}>
            <b>{fmt.dateTime(v.at)}</b>
            <span>{v.name}</span>
            <span>{t("已放 {n} 页", { n: fmt.number(new Set(v.flips.map((f) => f[1]).filter((n) => n > 0)).size) })}</span>
            <span className="grow" />
            {k === 0 ? (
              <span className="ar-tag">{t("当前", { $ctx: "更早的版本：现在用的这一版" })}</span>
            ) : (
              <Button className="ar-ed-sm" disabled={busy} onClick={() => restore(v)}>
                {t("恢复", { $ctx: "按钮：恢复图文稿翻页记录的一个更早的版本" })}
              </Button>
            )}
          </li>
        ))}
      </ol>
    </Sheet>
  );
}

export function DeckEdit({ b, segs: segsNow, flip, d, Slide, save, done, seek, playing, cur, versions = [] }: DeckEditProps) {
  /* 一次编辑用打开时的那一份句子（#506）：画、放页、挪标记、保存、建议都按它。记录一变图文稿页就重画、传进来新的一份句子；
     编辑途中有人把一句改空、补了转写，句子的序号会变，跟着换就会错位（标记落到别的句子上、保存的时刻偏掉）。关掉再开按新的算。
     打开时的那一份翻页记录也一样定下来（改动、建议都不跟着丢、不重算） */
  const [segs] = useState(segsNow);
  const [init] = useState(() => fromFlip(segs, flip));
  let nowSeg = -1;
  if (playing) for (let i = 0; i < segs.length && segs[i].t <= cur; i++) nowSeg = i;
  const [snap, setSnap] = useState<Snap>(() => ({ st: init as EditState, ignored: new Set(), last: 0 }));
  const [past, setPast] = useState<Snap[]>([]);
  const [pick, setPick] = useState<number | null | undefined>(undefined);
  const [all, setAll] = useState<Suggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [asking, setAsking] = useState<null | (() => void)>(null);
  const [hist, setHist] = useState(false);
  const { st, ignored } = snap;
  /* 建议：打开编辑时在本机算一次（每页的字和讲稿的词），文稿还没打开就等它；每页的字一份打开的文稿只读一次（textsOf） */
  useEffect(() => {
    if (!d || !init) return;
    let off = false;
    textsOf(d).then((texts) => {
      if (!off) setAll(suggest(texts, segs, init.start, init.endIdx));
    });
    return () => {
      off = true;
    };
  }, [d, init, segs]);
  const live = liveSuggestions(all, st, ignored);
  const placed = placedOf(st);
  const auto = nextPick(st, b.pages, snap.last);
  const now = pick === undefined ? auto : pick;
  const dirty = !!init && !sameFlip(toFlip(segs, st), toFlip(segs, init));
  const keep = (next: Partial<Snap>) => {
    setPast((q) => [...q, snap].slice(-80));
    setSnap({ ...snap, ...next });
  };
  const undo = () => {
    const p = past[past.length - 1];
    if (!p) return;
    setPast(past.slice(0, -1));
    setSnap(p);
    setPick(undefined);
  };
  const undoRef = useRef(undo);
  undoRef.current = undo;
  /* ⌘Z、Ctrl+Z：编辑开着、焦点不在输入框里时撤销一步 */
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== "z" || el?.closest?.("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      undoRef.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!init) return null;
  const put = (i: number, n: number) => {
    keep({ st: place(st, i, n), last: n || snap.last });
    setPick(undefined);
  };
  const putHere = (i: number) => {
    if (now === null || now === undefined) return;
    put(i, now);
  };
  /* 手机上「‹」「›」：一页一页换，最后是无幻灯片（放过的页也能再放一次） */
  const step = (dir: number) => {
    const list: number[] = [];
    for (let n = 1; n <= b.pages; n++) list.push(n);
    list.push(0);
    const at = list.indexOf(now ?? -1);
    setPick(list[(at + dir + list.length) % list.length]);
  };
  /* 放弃改动要先问：有改动时弹「放弃修改？」，then 是放弃以后接着做的事 */
  const ask = (then: () => void) => (dirty ? setAsking(() => then) : then());
  const onSave = async () => {
    setBusy(true);
    setErr("");
    try {
      await save(toFlip(segs, st));
      done();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const lo = Math.max(0, st.start - CONTEXT);
  const hi = Math.min(segs.length, st.endIdx + CONTEXT);
  const thumb = (n: number) => (n ? <Slide d={d} i={n - 1} label={pageName(n)} /> : <span className="ar-dnos" />);
  const edge = (label: string, i: number, d0: boolean, d1: boolean, m0: () => void, m1: () => void, at: number) => (
    <div className="ar-ed-mk edge">
      <b>{label}</b>
      <span className="ar-ed-mk-t">{clock(at)}</span>
      <span className="grow" />
      <Button className="ar-ed-sm" disabled={!d0} onClick={m0}>
        {t("提前一句")}
      </Button>
      <Button className="ar-ed-sm" disabled={!d1} onClick={m1} data-i={i}>
        {t("推后一句")}
      </Button>
    </div>
  );
  const endAt = st.endIdx < segs.length ? segs[st.endIdx].t : segs[segs.length - 1].t + Math.max(1000, segs[segs.length - 1].d || 0);
  const endMark = edge(
    t("结束"),
    st.endIdx,
    canEnd(st, -1, segs.length),
    canEnd(st, 1, segs.length),
    () => keep({ st: moveEnd(st, -1, segs.length) }),
    () => keep({ st: moveEnd(st, 1, segs.length) }),
    endAt,
  );
  const rows: ReactNode[] = [];
  for (let i = lo; i < hi; i++) {
    const s = segs[i];
    const inside = i >= st.start && i < st.endIdx;
    const m = markAt(st, i);
    const g = live.find((x) => x.i === i);
    if (i === st.endIdx) rows.push(<Fragment key="end">{endMark}</Fragment>);
    if (i === st.start)
      rows.push(
        <Fragment key="start">
          {edge(
            t("开始"),
            i,
            canStart(st, -1),
            canStart(st, 1),
            () => keep({ st: moveStart(st, -1) }),
            () => keep({ st: moveStart(st, 1) }),
            s.t,
          )}
        </Fragment>,
      );
    if (m)
      rows.push(
        <div key={`m${i}`} className="ar-ed-mk" data-page={m[1]}>
          <span className="ar-ed-th">{thumb(m[1])}</span>
          <b>{pageName(m[1])}</b>
          <span className="ar-ed-mk-t">{clock(s.t)}</span>
          <span className="grow" />
          <Button className="ar-ed-sm" disabled={!canMove(st, i, -1)} onClick={() => keep({ st: move(st, i, -1) })}>
            {t("提前一句")}
          </Button>
          <Button className="ar-ed-sm" disabled={!canMove(st, i, 1)} onClick={() => keep({ st: move(st, i, 1) })}>
            {t("推后一句")}
          </Button>
          <Button className="ar-ed-sm" onClick={() => keep({ st: remove(st, i) })}>
            {t("移除")}
          </Button>
        </div>,
      );
    else if (g)
      rows.push(
        <div key={`g${i}`} className="ar-ed-mk sug" data-page={g.n}>
          <span className="ar-ed-th">{thumb(g.n)}</span>
          <b>{t("建议放第 {n} 页", { n: g.n })}</b>
          <span className="grow" />
          <Button className="ar-ed-sm" onClick={() => put(i, g.n)}>
            {t("采用", { $ctx: "按钮：采用一条翻页建议" })}
          </Button>
          <Button className="ar-ed-sm" onClick={() => keep({ ignored: new Set([...ignored, g.n]) })}>
            {t("忽略", { $ctx: "按钮：忽略一条翻页建议" })}
          </Button>
        </div>,
      );
    rows.push(
      <div key={`s${i}`} className={`ar-ed-row${inside ? "" : " out"}`}>
        <button type="button" className="ar-ed-t" aria-label={t("从 {time} 播放", { time: clock(s.t) })} onClick={() => seek(s.t)}>
          {clock(s.t)}
        </button>
        <button type="button" className={`ar-ed-x${i === nowSeg ? " on" : ""}`} disabled={!inside || now === null} onClick={() => putHere(i)}>
          <Hit text={s.text} hits={g ? g.hits : []} />
        </button>
      </div>,
    );
  }
  if (st.endIdx >= hi) rows.push(<Fragment key="end">{endMark}</Fragment>);
  const film: ReactNode[] = [];
  for (let n = 1; n <= b.pages; n++)
    film.push(
      <button
        key={n}
        type="button"
        className={`ar-ed-ft${placed.has(n) ? " done" : ""}${now === n ? " sel" : ""}`}
        aria-pressed={now === n}
        onClick={() => setPick(n)}
      >
        <Slide d={d} i={n - 1} label={pageName(n)} />
        <span>{placed.has(n) ? t("{n} · 已放", { n, $ctx: "编辑翻页的页格子：第几页，已经放进讲稿" }) : String(n)}</span>
      </button>,
    );
  film.push(
    <button key="0" type="button" className={`ar-ed-ft${now === 0 ? " sel" : ""}`} aria-pressed={now === 0} onClick={() => setPick(0)}>
      <span className="ar-dnos">{t("无幻灯片")}</span>
      <span>{t("提问、换人", { $ctx: "编辑翻页：无幻灯片那一格下面的说明" })}</span>
    </button>,
  );
  const left = b.pages - placed.size;
  return (
    <div className="ar-ed">
      <div className="ar-ed-bar">
        <span className="ar-tag">
          {left ? t("已放 {n} 页 · 待添加 {m} 页", { n: fmt.number(placed.size), m: fmt.number(left) }) : t("已放 {n} 页", { n: fmt.number(placed.size) })}
        </span>
        <span className="grow" />
        {live.length ? (
          <Button
            onClick={() => {
              let x = st;
              for (const s of live) x = place(x, s.i, s.n);
              keep({ st: x });
              setPick(undefined);
            }}
          >
            {t("采用全部建议")}
          </Button>
        ) : null}
        {versions.length > 1 ? <Button onClick={() => setHist(true)}>{t("更早的版本")}</Button> : null}
        <Button disabled={!past.length || busy} onClick={undo}>
          {t("撤销")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => ask(done)}>
          {t("取消")}
        </Button>
        <Button variant="primary" disabled={!dirty || busy} onClick={onSave}>
          {t("保存", { $ctx: "按钮：保存改动" })}
        </Button>
      </div>
      {err ? <p className="ar-fill-why">{err}</p> : null}
      <div className="ar-ed-main">
        <div className="ar-ed-tray">
          <div className="ar-ed-now">
            <div className="ar-ed-lab">{t("待添加", { $ctx: "编辑翻页：下一页要放进讲稿的那一页" })}</div>
            <div className="ar-ed-big">{now === null ? <span className="ar-dnos" /> : thumb(now)}</div>
            <div className="ar-ed-cap">
              <b>{now === null ? t("已全部添加", { $ctx: "编辑翻页：每一页都放进讲稿了" }) : pageName(now)}</b>
              {now === null ? null : <span>{t("点一句话，从那句开始")}</span>}
            </div>
            <div className="ar-ed-nav">
              <Button className="ar-ed-sm" aria-label={t("上一页")} onClick={() => step(-1)}>
                ‹
              </Button>
              <Button className="ar-ed-sm" aria-label={t("下一页")} onClick={() => step(1)}>
                ›
              </Button>
            </div>
            {playing && now !== null && nowSeg >= st.start && nowSeg < st.endIdx ? (
              <Button className="ar-ed-here" onClick={() => putHere(nowSeg)}>
                {t("放在当前这句")}
              </Button>
            ) : null}
          </div>
          <div className="ar-ed-film">{film}</div>
        </div>
        <div className="ar-ed-stream">{rows}</div>
      </div>
      <History
        versions={versions}
        open={hist}
        onOpenChange={setHist}
        busy={busy}
        restore={(v) => {
          /* 纸先收起来再问（纸上不叠确认框）；恢复是照那一版再签一条 */
          setHist(false);
          ask(async () => {
            setBusy(true);
            try {
              await save({ flips: v.flips, end: v.end });
              done();
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
              setBusy(false);
            }
          });
        }}
      />
      <AlertDialog
        open={!!asking}
        onOpenChange={(o) => {
          if (!o) setAsking(null);
        }}
        title={t("放弃修改？")}
        cancelLabel={t("取消")}
        actionLabel={t("放弃", { $ctx: "按钮：放弃编辑翻页时没保存的改动" })}
        danger
        onAction={() => {
          const then = asking;
          setAsking(null);
          then?.();
        }}
      />
    </div>
  );
}
