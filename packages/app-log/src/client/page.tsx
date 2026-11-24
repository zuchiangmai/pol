/* 日志的界面。界面插件（index.ts）管导出、导入的文件和剪贴板，这里只管画：
   记录进来了只重画变了的那几行（每一行的记录不变就是同一个引用）。
   筛到哪一类、翻到多少条记在登记的 store 里，滚到哪儿记在登记给的 scrolled 里：离开这一页再回来还在原处。
   pol: the records come from the model's source (useBook), not V0.2's facts; a record is named by its CID; the page is
   at /settings/log; a record written here that the city has not kept says so on its row (Unsent), and one the city
   refused says 没收下 with the host's word; the side's numbers are pol's (pending and refused instead of V0.2's waiting
   records and gaps). The page is 签名记录, not 日志, which is the notes app's name. The list says a kind in people's
   words (kindOf); the type, the fingerprint and the data are on the record's own page, not in the list. The sheets
   are the parts library's (sheets.tsx). */

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Sigil } from "@pol/ui-kit/figures";
import { Unsent } from "@pol/ui-kit/unsent";
import { memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LogImport, LogRecord, LogStats } from "../model.ts";
import { type Dump, type LogProps, PAGE } from "./face.ts";
import { jsonNodes } from "./json.tsx";
import { type Choice, CopySheet, type Line, LinesSheet, MenuSheet, PasteSheet } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./log.css";

export type { LogFace, LogProps } from "./face.ts";

type T = LogProps["t"];
type UseName = LogProps["useName"];

const HOME = "/settings/log";
/* A CID in its string form: base32, starting with b */
const ID = /^b[a-z2-7]{20,}$/;

const when = (at: number, t: T): string => (at ? fmt.stamp(at) : t("身份创建", { $ctx: "日志的时间一栏：开户记录没有时间，写这个" }));
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The sheet open over the page, if any. */
type Open =
  | { readonly kind: "menu" }
  | { readonly kind: "paste" }
  | { readonly kind: "lines"; readonly title: string; readonly lines: readonly Line[] }
  | { readonly kind: "dump"; readonly dump: Dump }
  | null;

/** The mark of 导出与导入: three dots. */
function MoreIcon(): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="5" cy="12" r="2" />
        <circle cx="12" cy="12" r="2" />
        <circle cx="19" cy="12" r="2" />
      </svg>
    </span>
  );
}

/** The signer's mark, small, before their name. */
function Mark({ did }: { readonly did: string }): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <Sigil value={did} size={16} />
    </span>
  );
}

/* A record the city would not keep: the word, and the host's word for why */
function Refused({ word, t }: { readonly word: string | undefined; readonly t: T }): ReactNode {
  return word === undefined ? null : (
    <span className="unkept" title={word}>
      {t("没收下")}
    </span>
  );
}

export function LogPage(props: LogProps): ReactNode {
  const { sub, useBook, useStore, actions, kindOf, scrolled, t } = props;
  const all = useBook((b) => b.records);
  const signers = useBook((b) => b.signers);
  const chosen = useStore((s) => s.type);
  const limit = useStore((s) => s.limit);
  const at = ID.test(sub || "") ? sub : "";

  /* pol: a record's kind in people's words, asked once per type while the apps here and the words stay the same */
  // A kind's word changes with the language, which a new t stands for.
  const word = useMemo(() => {
    void t;
    const words = new Map<string, string>();
    return (type: string): string => {
      let w = words.get(type);
      if (w === undefined) {
        w = kindOf(type, signers[type]);
        words.set(type, w);
      }
      return w;
    };
  }, [kindOf, signers, t]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const r of all) c.set(word(r.type), (c.get(word(r.type)) ?? 0) + 1);
    return c;
  }, [all, word]);
  /* 筛着的那一类没了，回到全部（之后它再出现也不跳回去） */
  const type = chosen && counts.has(chosen) ? chosen : "";
  useEffect(() => {
    if (chosen && !counts.has(chosen)) actions.drop();
  }, [chosen, counts, actions]);
  const shown = useMemo(() => all.filter((r) => !type || word(r.type) === type).reverse(), [all, type, word]);
  const kinds = useMemo(() => [...counts].sort((a, b) => a[0].localeCompare(b[0])), [counts]);

  /* 换地址组件不重挂：自己把滚动摆回去。点进一条从顶上看起，回来时列表还在原来的地方 */
  const frame = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const rec = useRef<HTMLElement>(null);
  // Put back once for each record opened or closed, not as the positions are kept.
  const scrolledRef = useRef(scrolled);
  scrolledRef.current = scrolled;
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = scrolledRef.current.list;
    if (rec.current) rec.current.scrollTop = 0;
    if (frame.current) frame.current.scrollTop = at ? 0 : scrolledRef.current.frame;
  }, [at]);

  const pick = (ty: string): void => {
    actions.pick(ty);
    if (list.current) list.current.scrollTop = 0;
  };

  return (
    <div
      className="frame"
      ref={frame}
      onScroll={() => {
        if (!at && frame.current) scrolled.frame = frame.current.scrollTop;
      }}
    >
      <div className="lg" data-at={at}>
        <header className="lg-bar">
          {at ? (
            <a className="home ghost lg-back" href={HOME} aria-label={t("返回")}>
              <Chevron />
            </a>
          ) : null}
          {(() => {
            const logTitle = t("签名记录", { $ctx: "页面标题：这台设备上全部已签名的记录" });
            const fallbackHead = (
              <>
                <button type="button" className={`home${at ? " lg-home" : ""}`} data-home aria-label={t("返回桌面")}>
                  <Chevron />
                </button>
                <h1>{logTitle}</h1>
              </>
            );
            return (
              props.renderFactorySlot("city.switcher", { title: logTitle, picture: { art: "stele" } }, { fallback: fallbackHead }) ??
              fallbackHead
            );
          })()}
          <span className="lg-sum">{t("{n} 条", { n: all.length })}</span>
          <span className="grow" />
          <Actions {...props} />
        </header>
        <div className="lg-cols">
          <nav className="lg-types">
            <button type="button" className={`lg-type${type ? "" : " on"}`} onClick={() => pick("")}>
              <span>{t("全部", { $ctx: "日志：按类型筛，全部类型" })}</span>
              <i>{all.length}</i>
            </button>
            {kinds.map(([ty, n]) => (
              <button type="button" key={ty} className={`lg-type${type === ty ? " on" : ""}`} onClick={() => pick(ty)}>
                <span>{ty}</span>
                <i>{n}</i>
              </button>
            ))}
          </nav>
          <section
            className="lg-list"
            ref={list}
            onScroll={() => {
              if (list.current) scrolled.list = list.current.scrollTop;
            }}
          >
            <div className="lg-head" aria-hidden="true">
              <span>{t("类型")}</span>
              <span>{t("签名者")}</span>
              <span>{t("时间")}</span>
            </div>
            {shown.slice(0, limit).map((r) => (
              <Row key={r.id} r={r} kind={word(r.type)} on={r.id === at} useName={props.useName} t={t} />
            ))}
            {shown.length > limit ? (
              <button type="button" className="lg-page" onClick={actions.more}>
                {t("更早的 {n} 条", { n: Math.min(PAGE, shown.length - limit) })}
              </button>
            ) : null}
            {shown.length ? null : <p className="lg-none">{t("暂无记录")}</p>}
          </section>
          <aside className="lg-rec" ref={rec}>
            <Rec {...props} at={at} total={all.length} />
          </aside>
        </div>
      </div>
    </div>
  );
}

/* 一行。记录没变就不重画：同步进来一批，只多出新的几行 */
const Row = memo(function Row({
  r,
  kind,
  on,
  useName,
  t,
}: {
  readonly r: LogRecord;
  readonly kind: string;
  readonly on: boolean;
  readonly useName: UseName;
  readonly t: T;
}): ReactNode {
  const name = useName(r.by);
  return (
    <a className={`lg-row${on ? " on" : ""}`} href={`${HOME}/${r.id}`}>
      <span className="lg-t">
        {kind} <Unsent pending={r.pending} />
        <Refused word={r.refused} t={t} />
      </span>
      <span className="lg-by">
        <Mark did={r.by} />
        {name}
      </span>
      <span className="lg-at">{when(r.at, t)}</span>
    </a>
  );
});

/* 右栏：点开的那一条；没点的时候是这本账的几个数 */
function Rec(props: LogProps & { readonly at: string; readonly total: number }): ReactNode {
  const { at, total, useBook, t } = props;
  const r = useBook((b) => (at ? b.byId.get(at) : undefined));
  const stats = useBook((b) => b.stats);
  if (r) return <Opened {...props} r={r} />;
  if (at) return <p className="lg-none">{t("记录不存在")}</p>;
  return <Stats total={total} stats={stats} t={t} />;
}

/** The CIDs a record names, each by its end: a link to the record when it is held here. */
function refs(ds: readonly string[], known: (d: string) => boolean): ReactNode {
  const out: ReactNode[] = [];
  ds.forEach((d, i) => {
    if (i) out.push(" ");
    out.push(
      known(d) ? (
        <a key={d} href={`${HOME}/${d}`}>
          {d.slice(-12)}
        </a>
      ) : (
        <span key={d}>{d.slice(-12)}</span>
      ),
    );
  });
  return out.length ? out : "—";
}

/** The record opened: its type, who signed it and when, its fingerprint, what it follows and whom it is to, its data. */
function Opened({ r, useBook, useName, json, t }: LogProps & { readonly r: LogRecord }): ReactNode {
  const byId = useBook((b) => b.byId);
  const name = useName(r.by);
  // The record's data is asked of the model each time the records were read again; it is shown once it is here.
  const [data, setData] = useState<{ readonly id: string; readonly value: unknown } | undefined>(undefined);
  useEffect(() => {
    void byId;
    let live = true;
    json(r.id).then(
      (value) => {
        if (live) setData({ id: r.id, value });
      },
      () => {
        if (live) setData({ id: r.id, value: { cid: r.id } });
      },
    );
    return () => {
      live = false;
    };
  }, [json, r, byId]);
  return (
    <>
      <div className="lg-rhead">
        <b>{r.type}</b>
        <span>
          {name} · {when(r.at, t)} <Unsent pending={r.pending} />
          <Refused word={r.refused} t={t} />
        </span>
      </div>
      <dl className="lg-kv">
        <dt>{t("指纹")}</dt>
        <dd>{r.id}</dd>
        <dt>{t("依赖记录", { $note: "这一条依赖的同一作者此前的记录（deps）" })}</dt>
        <dd>{refs(r.prev, (d) => byId.has(d))}</dd>
        <dt>{t("指向", { $note: "这一条指向的身份或记录（links）" })}</dt>
        <dd>{refs(r.to ? [r.to] : [], () => false)}</dd>
        {r.refused !== undefined ? (
          <>
            <dt>{t("没收下")}</dt>
            <dd>{r.refused}</dd>
          </>
        ) : null}
      </dl>
      <pre className="lg-json">{data?.id === r.id ? jsonNodes(data.value) : null}</pre>
    </>
  );
}

function Stats({ total, stats, t }: { readonly total: number; readonly stats: LogStats; readonly t: T }): ReactNode {
  return (
    <div className="lg-stats">
      <div>
        <b>{total}</b>
        <span>{t("{n, plural, other {条记录}}", { n: total, $note: "数字在前面单独显示，这里只写单位" })}</span>
      </div>
      <div>
        <b>{stats.authors}</b>
        <span>{t("{n, plural, other {个作者}}", { n: stats.authors, $note: "数字在前面单独显示，这里只写单位" })}</span>
      </div>
      <div>
        <b>{stats.mine}</b>
        <span>{t("{n, plural, other {条为本人签名}}", { n: stats.mine, $note: "数字在前面单独显示，这里只写后半句" })}</span>
      </div>
      <div>
        <b>{stats.pending}</b>
        <span>{t("{n, plural, other {条未送出}}", { n: stats.pending, $note: "数字在前面单独显示，这里只写后半句" })}</span>
      </div>
      <div>
        <b>{stats.refused}</b>
        <span>{t("{n, plural, other {条没收下}}", { n: stats.refused, $note: "数字在前面单独显示，这里只写后半句" })}</span>
      </div>
    </div>
  );
}

/** 重新逐条验证, the button of 导出与导入, and the sheets they open; what they say after is said at the foot of the page. */
function Actions({ check, importFile, importText, exportFile, give, take, copy, toast, t }: LogProps): ReactNode {
  const [open, setOpen] = useState<Open>(null);
  const close = (): void => setOpen(null);

  /* 已接收 · 已存在 · 拒收; the ones not kept on a sheet, with why */
  const took = (r: LogImport): void => {
    const parts = [t("已接收 {n} 条", { n: r.kept })];
    if (r.held) parts.push(t("已存在 {n}", { n: r.held }));
    if (r.refused.length) parts.push(t("拒收 {n}", { n: r.refused.length }));
    toast(parts.join(" · "), r.refused.length > 0);
    if (r.refused.length) setOpen({ kind: "lines", title: t("拒收 {n}", { n: r.refused.length }), lines: r.refused });
  };
  const checkAll = async (): Promise<void> => {
    try {
      const r = await check();
      const unchecked = r.unchecked ? ` · ${t("{n} 条现在读不到钥匙，没有验完", { n: r.unchecked })}` : "";
      const head = r.failed.length ? t("{n} 条未通过验证", { n: r.failed.length }) : t("{n} 条全部通过验证", { n: r.passed });
      toast(head + unchecked, r.failed.length > 0 || r.unchecked > 0);
      if (r.failed.length) setOpen({ kind: "lines", title: t("{n} 条未通过验证", { n: r.failed.length }), lines: r.failed });
    } catch (e) {
      toast(said(e), true);
    }
  };
  /* 不常用的几样收进一张纸：导出、导入、当面递 */
  const choose = async (choice: Choice): Promise<void> => {
    if (choice === "paste") return setOpen({ kind: "paste" });
    close();
    try {
      if (choice === "give") return await give();
      if (choice === "take") return await take();
      const name =
        choice === "mine"
          ? t("本人签名的记录", { $note: "导出的文件名，后面会接 .json" })
          : t("全部记录", { $note: "导出的文件名，后面会接 .json" });
      const dump = await exportFile(choice, `${name}.json`);
      if (dump) setOpen({ kind: "dump", dump });
    } catch (e) {
      toast(said(e), true);
    }
  };
  const fromFile = async (file: File): Promise<void> => {
    close();
    try {
      took(await importFile(file));
    } catch (e) {
      toast(said(e), true);
    }
  };
  const fromText = async (text: string): Promise<string | undefined> => {
    let r: LogImport;
    try {
      r = await importText(text);
    } catch (e) {
      return said(e);
    }
    close();
    took(r);
    return undefined;
  };

  return (
    <>
      <button type="button" className="lg-check" onClick={checkAll}>
        {t("重新逐条验证")}
      </button>
      <button type="button" className="lg-more" aria-label={t("导出与导入")} onClick={() => setOpen({ kind: "menu" })}>
        <MoreIcon />
      </button>
      {open?.kind === "menu" ? <MenuSheet onClose={close} choose={choose} pick={fromFile} t={t} /> : null}
      {open?.kind === "paste" ? <PasteSheet onClose={close} take={fromText} t={t} /> : null}
      {open?.kind === "lines" ? <LinesSheet title={open.title} lines={open.lines} onClose={close} t={t} /> : null}
      {open?.kind === "dump" ? <CopySheet dump={open.dump} onClose={close} copy={copy} toast={toast} t={t} /> : null}
    </>
  );
}
