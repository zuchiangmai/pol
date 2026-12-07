import { sentence } from "@pol/locale/said";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { Unsent } from "@pol/ui-kit/unsent";
import { memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LogBook, LogCheck, LogExportKind, LogImport, LogRecord, LogSigner, LogStats } from "../model.ts";
import type { Dump } from "./browser.ts";
import { jsonNodes } from "./json.tsx";
import { type Choice, CopySheet, type Line, LinesSheet, MenuSheet, PasteSheet } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./log.css";

export const PAGE = 200;

interface Scrolled {
  list: number;
  frame: number;
}

export interface LogFace {
  readonly hooks: { readonly book: Source<LogBook> };
  readonly kindOf: (type: string, signer: LogSigner | undefined) => string;
  readonly scrolled: Scrolled;
  readonly json: (id: string) => Promise<unknown>;
  readonly check: () => Promise<LogCheck>;
  readonly give: () => Promise<void>;
  readonly take: () => Promise<void>;
  readonly importFile: (file: File) => Promise<LogImport>;
  readonly importText: (text: string) => Promise<LogImport>;
  readonly exportFile: (kind: LogExportKind, name: string) => Promise<Dump | undefined>;
  readonly copy: (text: string) => Promise<boolean>;
}

export interface LogUi {
  type: string;
  limit: number;
}

interface LogStoreProps {
  readonly useStore: SourceHook<LogUi>;
  readonly actions: {
    readonly pick: (type: string) => void;
    readonly drop: () => void;
    readonly more: () => void;
  };
}

export type LogProps = MainProps<LogFace, "log"> & LogStoreProps;

type T = LogProps["t"];
type UseName = LogProps["useName"];

const HOME = "/settings/log";
const ID = /^b[a-z2-7]{20,}$/;

const when = (at: number, t: T): string =>
  at ? fmt.stamp(at) : t("Identity created", { $ctx: "Log time column: identity records have no time, so show this" });
const said = (err: unknown): string => sentence("log", err instanceof Error ? err.message : String(err));

type Open =
  | { readonly kind: "menu" }
  | { readonly kind: "paste" }
  | { readonly kind: "lines"; readonly title: string; readonly lines: readonly Line[] }
  | { readonly kind: "dump"; readonly dump: Dump }
  | null;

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

function Mark({ did }: { readonly did: string }): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <Sigil value={did} size={16} />
    </span>
  );
}

function Refused({ word, t }: { readonly word: string | undefined; readonly t: T }): ReactNode {
  return word === undefined ? null : (
    <span className="unkept" title={sentence("log", word)}>
      {t("Rejected")}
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
  const type = chosen && counts.has(chosen) ? chosen : "";
  useEffect(() => {
    if (chosen && !counts.has(chosen)) actions.drop();
  }, [chosen, counts, actions]);
  const shown = useMemo(() => all.filter((r) => !type || word(r.type) === type).reverse(), [all, type, word]);
  const kinds = useMemo(() => [...counts].sort((a, b) => a[0].localeCompare(b[0])), [counts]);

  const frame = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const rec = useRef<HTMLElement>(null);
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

  const logTitle = t("Signed Records", { $ctx: "Page title: all signed records on this device" });
  const parentAddress = at ? HOME : "/settings";
  const barActions = (
    <>
      <span className="lg-sum">{t("{n, plural, one {# record} other {# records}}", { n: all.length })}</span>
      <Actions {...props} />
    </>
  );
  const plain = (
    <PageBar
      title={logTitle}
      picture={<Picture art="stele" />}
      back={{ label: t("Back"), go: () => (props.up ? props.up(parentAddress) : props.go(parentAddress)) }}
      actions={barActions}
    />
  );
  const bar =
    props.renderFactorySlot(
      "city.bar",
      { title: logTitle, picture: { art: "stele" }, goBack: parentAddress, actions: barActions },
      { fallback: plain },
    ) ?? plain;
  const line = props.renderFactorySlot("city.line", {});

  return (
    <div
      className="frame"
      ref={frame}
      onScroll={() => {
        if (!at && frame.current) scrolled.frame = frame.current.scrollTop;
      }}
    >
      <div className="lg" data-at={at}>
        {bar}
        {line}
        <div className="lg-cols">
          <nav className="lg-types">
            <button type="button" className={`lg-type${type ? "" : " on"}`} onClick={() => pick("")}>
              <span>{t("All", { $ctx: "Log: filter by type, all types" })}</span>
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
              <span>{t("Type")}</span>
              <span>{t("Signed by")}</span>
              <span>{t("Time")}</span>
            </div>
            {shown.slice(0, limit).map((r) => (
              <Row key={r.id} r={r} kind={word(r.type)} on={r.id === at} useName={props.useName} t={t} />
            ))}
            {shown.length > limit ? (
              <button type="button" className="lg-page" onClick={actions.more}>
                {t("{n, plural, one {Show # older record} other {Show # older records}}", { n: Math.min(PAGE, shown.length - limit) })}
              </button>
            ) : null}
            {shown.length ? null : <p className="lg-none">{t("No records yet")}</p>}
          </section>
          <aside className="lg-rec" ref={rec}>
            <Rec {...props} at={at} total={all.length} />
          </aside>
        </div>
      </div>
    </div>
  );
}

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

function Rec(props: LogProps & { readonly at: string; readonly total: number }): ReactNode {
  const { at, total, useBook, t } = props;
  const r = useBook((b) => (at ? b.byId.get(at) : undefined));
  const stats = useBook((b) => b.stats);
  if (r) return <Opened {...props} r={r} />;
  if (at) return <p className="lg-none">{t("Record Not Found")}</p>;
  return <Stats total={total} stats={stats} t={t} />;
}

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

function Opened({ r, useBook, useName, json, t }: LogProps & { readonly r: LogRecord }): ReactNode {
  const byId = useBook((b) => b.byId);
  const name = useName(r.by);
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
        <dt>{t("Record ID")}</dt>
        <dd>{r.id}</dd>
        <dt>{t("Depends on", { $note: "earlier records by the same author that this one depends on (deps)" })}</dt>
        <dd>{refs(r.prev, (d) => byId.has(d))}</dd>
        <dt>{t("Links to", { $note: "identities or records this one points to (links)" })}</dt>
        <dd>{refs(r.to ? [r.to] : [], () => false)}</dd>
        {r.refused !== undefined ? (
          <>
            <dt>{t("Rejected")}</dt>
            <dd>{sentence("log", r.refused)}</dd>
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
        <span>
          {t("{n, plural, one {record} other {records}}", {
            n: total,
            $note: "the number is shown separately before this; write only the unit",
          })}
        </span>
      </div>
      <div>
        <b>{stats.authors}</b>
        <span>
          {t("{n, plural, one {author} other {authors}}", {
            n: stats.authors,
            $note: "the number is shown separately before this; write only the unit",
          })}
        </span>
      </div>
      <div>
        <b>{stats.mine}</b>
        <span>
          {t("{n, plural, other {signed by you}}", {
            n: stats.mine,
            $note: "the number is shown separately before this; write only the rest of the sentence",
          })}
        </span>
      </div>
      <div>
        <b>{stats.pending}</b>
        <span>
          {t("{n, plural, one {unsent} other {unsent}}", {
            n: stats.pending,
            $note: "the number is shown separately before this; write only the rest of the sentence",
          })}
        </span>
      </div>
      <div>
        <b>{stats.refused}</b>
        <span>
          {t("{n, plural, one {rejected} other {rejected}}", {
            n: stats.refused,
            $note: "the number is shown separately before this; write only the rest of the sentence",
          })}
        </span>
      </div>
    </div>
  );
}

function Actions({ check, importFile, importText, exportFile, give, take, copy, toast, t }: LogProps): ReactNode {
  const [open, setOpen] = useState<Open>(null);
  const close = (): void => setOpen(null);

  const took = (r: LogImport): void => {
    const parts = [t("{n, plural, one {Received # record} other {Received # records}}", { n: r.kept })];
    if (r.held) parts.push(t("{n} already here", { n: r.held }));
    if (r.refused.length) parts.push(t("{n} rejected", { n: r.refused.length }));
    toast(parts.join(" · "), r.refused.length > 0);
    if (r.refused.length) setOpen({ kind: "lines", title: t("{n} rejected", { n: r.refused.length }), lines: r.refused });
  };
  const checkAll = async (): Promise<void> => {
    try {
      const r = await check();
      const unchecked = r.unchecked
        ? ` · ${t("{n, plural, one {# record couldn’t be verified because its key is unavailable.} other {# records couldn’t be verified because their keys are unavailable.}}", { n: r.unchecked })}`
        : "";
      const head = r.failed.length
        ? t("{n, plural, one {# record couldn’t be verified} other {# records couldn’t be verified}}", { n: r.failed.length })
        : t("{n, plural, one {# record verified} other {All # records verified}}", { n: r.passed });
      toast(head + unchecked, r.failed.length > 0 || r.unchecked > 0);
      if (r.failed.length)
        setOpen({
          kind: "lines",
          title: t("{n, plural, one {# record couldn’t be verified} other {# records couldn’t be verified}}", { n: r.failed.length }),
          lines: r.failed,
        });
    } catch (e) {
      toast(said(e), true);
    }
  };
  const choose = async (choice: Choice): Promise<void> => {
    if (choice === "paste") return setOpen({ kind: "paste" });
    close();
    try {
      if (choice === "give") return await give();
      if (choice === "take") return await take();
      const name =
        choice === "mine"
          ? t("signed-records", { $note: "file name of the export; .json is added after it" })
          : t("all-records", { $note: "file name of the export; .json is added after it" });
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
        {t("Verify All Again")}
      </button>
      <button type="button" className="lg-more" aria-label={t("Export and Import")} onClick={() => setOpen({ kind: "menu" })}>
        <MoreIcon />
      </button>
      {open?.kind === "menu" ? <MenuSheet onClose={close} choose={choose} pick={fromFile} t={t} /> : null}
      {open?.kind === "paste" ? <PasteSheet onClose={close} take={fromText} t={t} /> : null}
      {open?.kind === "lines" ? <LinesSheet title={open.title} lines={open.lines} onClose={close} t={t} /> : null}
      {open?.kind === "dump" ? <CopySheet dump={open.dump} onClose={close} copy={copy} toast={toast} t={t} /> : null}
    </>
  );
}
