// 设置's 语言: which language the interface is in, and how far each is
// translated. The interface language follows the browser by default; picking
// one keeps it on this device and applies it at once. Below, a row for each
// language, named in its own words, with how far it is translated and a mark
// on the machine-translated; opened, each domain's share, the text still to
// translate to download, and 上传语言包, which pol cannot do yet. A file the
// page may not download (it is in a frame) is shown to copy instead, in the
// parts library's Sheet.

import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Dump, HallProps, LangRow, T } from "./kit.ts";

/** The share of a language or a domain, drawn as one bar of three parts: by a person, by machine, stale. */
interface Share {
  readonly total: number;
  readonly human: number;
  readonly machine: number;
  readonly stale: number;
}

/** A row of 全部语言: a language that came with pol, or the source language pol is written in. */
type Row = LangRow | { readonly locale: string; readonly source: "source" };

export function Lang({ useLanguages, choose, coverage, exportPack, copy, toast, t, words }: HallProps): ReactNode {
  const cur = useLanguages((l) => l.cur);
  const list = useLanguages((l) => l.list);
  const auto = useLanguages((l) => l.auto);
  const here = useLanguages((l) => l.here);
  const names = useLanguages((l) => l.names);
  const order = useLanguages((l) => l.order);
  const source = useLanguages((l) => l.source);
  const [cov, setCov] = useState<readonly LangRow[] | null>(null);
  const [open, setOpen] = useState("");
  const [dump, setDump] = useState<Dump | undefined>(undefined);
  // How far each language is translated loads every pack: counted as 语言 is shown.
  useEffect(() => {
    let on = true;
    coverage().then(
      (c) => {
        if (on) setCov(c);
      },
      () => {
        if (on) setCov([]);
      },
    );
    return () => {
      on = false;
    };
  }, [coverage]);
  const rows: readonly Row[] = cov
    ? [{ locale: source, source: "source" } as const, ...cov].sort((a, b) =>
        fmt.language(a.locale, a.locale).localeCompare(fmt.language(b.locale, b.locale)),
      )
    : [];
  return (
    <>
      <ul className="plain set hl-rows">
        <li>
          <span>{t("界面语言")}</span>
          <select className="lang-pick" value={cur} aria-label={t("界面语言")} onChange={(e) => choose(e.target.value)}>
            <option value="">{auto}</option>
            {list.map(([tag, name]) => (
              <option key={tag} value={tag} lang={tag}>
                {name}
              </option>
            ))}
          </select>
        </li>
        <li>
          <span>{t("语言顺序")}</span>
          <span className="meta">{order}</span>
        </li>
      </ul>
      <h3 className="hl-sub">{t("全部语言")}</h3>
      {cov ? (
        <ul className="plain set hl-rows hl-langs">
          {rows.map((c) => (
            <li key={c.locale} className={open === c.locale ? "open" : ""}>
              <button
                type="button"
                className="hl-lang"
                onClick={() => setOpen(open === c.locale ? "" : c.locale)}
                aria-expanded={open === c.locale}
              >
                <span className="grow">
                  <b lang={c.locale}>{fmt.language(c.locale, c.locale)}</b>
                  {c.locale === here || here.startsWith(`${c.locale}-`) ? null : (
                    <span className="meta"> · {fmt.language(c.locale, names)}</span>
                  )}
                </span>
                {c.source === "source" ? (
                  <span className="chip sm">{t("原文")}</span>
                ) : (
                  <>
                    {c.source === "machine" ? <span className="chip sm warn">{t("机翻")}</span> : null}
                    {"total" in c && c.total ? (
                      <>
                        <Bar c={c} />
                        <span className="hl-pct">{c.pct}%</span>
                      </>
                    ) : null}
                  </>
                )}
              </button>
              {open === c.locale && "total" in c ? <More c={c} exportPack={exportPack} setDump={setDump} toast={toast} t={t} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta">…</p>
      )}
      <Copy dump={dump} onClose={() => setDump(undefined)} copy={copy} toast={toast} os={words.os} />
    </>
  );
}

/** One language opened: each domain's share, the text still to translate, and 上传语言包. */
function More({
  c,
  exportPack,
  setDump,
  toast,
  t,
}: {
  readonly c: LangRow;
  readonly exportPack: HallProps["exportPack"];
  readonly setDump: (dump: Dump) => void;
  readonly toast: HallProps["toast"];
  readonly t: T;
}): ReactNode {
  /* 待译：每句带原文、英文、说明、现在的译文，翻好了原样传回来 */
  const take = async (): Promise<void> => {
    try {
      const dump = await exportPack(c.locale);
      if (dump) setDump(dump);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };
  return (
    <div className="hl-more">
      {c.domains.length ? (
        <ul className="plain hl-doms">
          {c.domains
            .filter((d) => d.total)
            .map((d) => (
              <li key={d.domain}>
                <span>{d.domain}</span>
                <Bar c={d} />
                <span className="hl-pct">{d.pct}%</span>
              </li>
            ))}
        </ul>
      ) : null}
      <div className="links">
        <button type="button" className="link" onClick={() => void take()}>
          {t("下载待译文本")}
        </button>
        <button
          type="button"
          className="link"
          onClick={() => toast(t("上传语言包要把译文签成记录发给本城，pol 还没有这种记录。现在请把译好的文件交给 pol 的维护者。"), true)}
        >
          {t("上传语言包")}
        </button>
      </div>
    </div>
  );
}

function Bar({ c }: { readonly c: Share }): ReactNode {
  return (
    <span className="hl-bar" aria-hidden="true">
      <i className="h" style={{ width: `${(c.human / c.total) * 100}%` }} />
      <i className="m" style={{ width: `${(c.machine / c.total) * 100}%` }} />
      <i className="s" style={{ width: `${(c.stale / c.total) * 100}%` }} />
    </span>
  );
}

/** A file the page may not download (it is in a frame), shown to copy (its words are V0.2's shared ones). */
function Copy({
  dump,
  onClose,
  copy,
  toast,
  os,
}: {
  readonly dump: Dump | undefined;
  readonly onClose: () => void;
  readonly copy: HallProps["copy"];
  readonly toast: HallProps["toast"];
  readonly os: HallProps["words"]["os"];
}): ReactNode {
  const pre = useRef<HTMLPreElement>(null);
  const take = async (): Promise<void> => {
    if (!dump) return;
    if (await copy(dump.text)) return toast(os("已复制"));
    // The browser would not copy: the text is selected, for the person to copy.
    const node = pre.current;
    const selection = globalThis.getSelection?.();
    if (node && selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    toast(os("已选中，请手动复制"));
  };
  return (
    <Sheet
      open={dump !== undefined}
      onOpenChange={(on) => {
        if (!on) onClose();
      }}
      title={dump?.name ?? ""}
      closeLabel={os("关闭")}
      closable={false}
      actions={
        <div className="links">
          <button type="button" className="btn primary" onClick={() => void take()}>
            {os("复制")}
          </button>
          <button type="button" className="link" onClick={onClose}>
            {os("关闭")}
          </button>
        </div>
      }
    >
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text that scrolls is reached by keyboard */}
      <pre ref={pre} className="dump" tabIndex={0}>
        {dump?.text}
      </pre>
    </Sheet>
  );
}
