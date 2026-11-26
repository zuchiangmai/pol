// 设置's 语言: which language the interface is in, and how far each language is
// covered. Interface language uses @pol/ui-kit's Select (English by default;
// following the browser or another language once picked, kept on this device
// and applied at once). Below,
// every language is named in its own words with its coverage ratio only;
// clicking a language opens /settings/hall/lang/<locale> for per-domain ratios
// and language pack export/upload.

import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { HOME } from "../model.ts";
import type { Dump, HallProps, LangRow, T } from "./kit.ts";

/** Sentinel value for Radix Select while the browser's languages are followed (picked, never the default). */
const AUTO = "__pol_auto__";

interface DisplayDomain {
  readonly domain: string;
  readonly total: number;
  readonly pct: number;
}

interface DisplayRow {
  readonly locale: string;
  readonly pct: number;
  readonly domains: readonly DisplayDomain[];
}

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

function labelPair(locale: string, here: string, names: string): { readonly self: string; readonly sub: string } {
  const self = fmt.language(locale, locale);
  const other = locale === here || here.startsWith(`${locale}-`) ? "" : fmt.language(locale, names);
  return { self, sub: other && other !== self ? other : "" };
}

export function Lang({
  useLanguages,
  choose,
  coverage,
  exportPack,
  copy,
  toast,
  t,
  words,
  inner = "",
}: HallProps & { readonly inner?: string }): ReactNode {
  const cur = useLanguages((l) => l.cur);
  const list = useLanguages((l) => l.list);
  const auto = useLanguages((l) => l.auto);
  const here = useLanguages((l) => l.here);
  const names = useLanguages((l) => l.names);
  const order = useLanguages((l) => l.order);
  const source = useLanguages((l) => l.source);
  const [cov, setCov] = useState<readonly LangRow[] | null>(null);

  // Coverage loads every pack, so it is read only while 语言 is shown.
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

  const rows: readonly DisplayRow[] | null = cov
    ? [...(cov.some((r) => r.locale === source) ? cov : [{ locale: source, pct: 100, domains: [] }, ...cov])].sort((a, b) =>
        fmt.language(a.locale, a.locale).localeCompare(fmt.language(b.locale, b.locale)),
      )
    : null;

  if (inner && rows === null) return <PageSkeleton />;
  const selected = inner && rows ? rows.find((r) => r.locale === decoded(inner)) : undefined;
  if (selected) {
    return (
      <LangDetail
        key={selected.locale}
        c={selected}
        here={here}
        names={names}
        exportPack={exportPack}
        copy={copy}
        toast={toast}
        t={t}
        os={words.os}
      />
    );
  }

  const sep = auto.indexOf(" · ");
  const autoTitle = sep >= 0 ? auto.slice(0, sep) : auto;
  const autoHint = sep >= 0 ? auto.slice(sep + 3) : undefined;
  const chosenName = cur ? (list.find(([tag]) => tag === cur)?.[1] ?? fmt.language(cur, cur)) : "";

  return (
    <>
      <ul className="plain set hl-rows">
        <li>
          <span>{t("界面语言")}</span>
          <Select value={cur || AUTO} onValueChange={(v) => choose(v === AUTO ? "" : v)}>
            <SelectTrigger className="hl-lang-pick" aria-label={t("界面语言")}>
              <SelectValue>{cur ? <span lang={cur}>{chosenName}</span> : autoTitle}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value={AUTO} {...(autoHint ? { hint: autoHint } : {})}>
                {autoTitle}
              </SelectItem>
              <SelectSeparator />
              {list.map(([tag, name]) => (
                <SelectItem key={tag} value={tag}>
                  <span lang={tag}>{name}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </li>
        <li>
          <span>{t("语言顺序")}</span>
          <span className="meta hl-order">{order}</span>
        </li>
      </ul>
      <h3 className="hl-sub">{t("全部语言")}</h3>
      {rows ? (
        <ul className="plain set hl-rows hl-langs">
          {rows.map((c) => {
            const { self, sub } = labelPair(c.locale, here, names);
            return (
              <li key={c.locale}>
                <a className="hl-lang" href={`${HOME}/lang/${encodeURIComponent(c.locale)}`}>
                  <span className="grow hl-lang-name">
                    <b lang={c.locale}>{self}</b>
                    {sub ? <span className="meta"> · {sub}</span> : null}
                  </span>
                  <Bar pct={c.pct} />
                  <span className="hl-pct">{c.pct}%</span>
                  <i className="hl-go" aria-hidden="true">
                    ›
                  </i>
                </a>
              </li>
            );
          })}
        </ul>
      ) : (
        <PageSkeleton />
      )}
    </>
  );
}

/** One language at /settings/hall/lang/<locale>: overall ratio, per-domain ratios, and language pack actions. */
function LangDetail({
  c,
  here,
  names,
  exportPack,
  copy,
  toast,
  t,
  os,
}: {
  readonly c: DisplayRow;
  readonly here: string;
  readonly names: string;
  readonly exportPack: HallProps["exportPack"];
  readonly copy: HallProps["copy"];
  readonly toast: HallProps["toast"];
  readonly t: T;
  readonly os: HallProps["words"]["os"];
}): ReactNode {
  const [dump, setDump] = useState<Dump | undefined>(undefined);
  const { self, sub } = labelPair(c.locale, here, names);
  const domains = c.domains.filter((d) => d.total > 0);

  const take = async (): Promise<void> => {
    try {
      const next = await exportPack(c.locale);
      if (next) setDump(next);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };

  return (
    <>
      <div className="hl-langhead">
        <b lang={c.locale}>{self}</b>
        {sub ? <span className="meta">{sub}</span> : null}
        <div className="hl-langhead-stat">
          <Bar pct={c.pct} />
          <span className="hl-pct">{c.pct}%</span>
        </div>
      </div>
      {domains.length > 0 ? (
        <ul className="plain set hl-rows hl-doms">
          {domains.map((d) => (
            <li key={d.domain}>
              <span>{d.domain}</span>
              <Bar pct={d.pct} />
              <span className="hl-pct">{d.pct}%</span>
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="plain set hl-rows hl-lang-acts">
        <li>
          <button type="button" className="link" onClick={() => void take()}>
            {t("下载待译文本")}
          </button>
        </li>
        <li>
          <button
            type="button"
            className="link"
            onClick={() => toast(t("上传语言包要把译文签成记录发给本城，pol 还没有这种记录。现在请把译好的文件交给 pol 的维护者。"), true)}
          >
            {t("上传语言包")}
          </button>
        </li>
      </ul>
      <Copy dump={dump} onClose={() => setDump(undefined)} copy={copy} toast={toast} os={os} />
    </>
  );
}

function Bar({ pct }: { readonly pct: number }): ReactNode {
  const width = Math.max(0, Math.min(100, pct));
  return (
    <span className="hl-bar" aria-hidden="true">
      <i style={{ width: `${width}%` }} />
    </span>
  );
}

/** A file the page may not download (it is in a frame), shown to copy in the parts library's Sheet. */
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
    // The browser would not copy: select the text for the person to copy manually.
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
        <div className="hl-copy-acts">
          <Button variant="ghost" onClick={onClose}>
            {os("关闭")}
          </Button>
          <Button variant="primary" onClick={() => void take()}>
            {os("复制")}
          </Button>
        </div>
      }
    >
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text that scrolls is reached by keyboard */}
      <pre ref={pre} className="hl-dump" tabIndex={0}>
        {dump?.text}
      </pre>
    </Sheet>
  );
}
