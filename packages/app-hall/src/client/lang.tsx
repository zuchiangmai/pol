import { domain } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { HOME } from "../model.ts";
import { type Dump, type HallProps, type LangRow, savePreference, type T } from "./kit.ts";
import { section } from "./section.tsx";

type SelectKit = typeof import("@pol/ui-kit/select");
let selectKit: SelectKit | undefined;
let loadingSelect: Promise<SelectKit | undefined> | undefined;
const loadSelect = (): Promise<SelectKit | undefined> =>
  (loadingSelect ??= import("@pol/ui-kit/select").then(
    (m) => {
      selectKit = m;
      return m;
    },
    () => {
      loadingSelect = undefined;
      return undefined;
    },
  ));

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
  const [kit, setKit] = useState<SelectKit | undefined>(selectKit);

  useEffect(() => {
    if (kit) return;
    let on = true;
    void loadSelect().then((m) => {
      if (on) setKit(m);
    });
    return () => {
      on = false;
    };
  }, [kit]);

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

  if (inner && rows === null) return <SectionSkeleton variant="reader" label={t("All Languages")} />;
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
          <span>{t("Interface language")}</span>
          {kit ? (
            <kit.Select value={cur || AUTO} onValueChange={(v) => savePreference(choose(v === AUTO ? "" : v), toast)}>
              <kit.SelectTrigger className="hl-lang-pick" aria-label={t("Interface language")}>
                <kit.SelectValue>{cur ? <span lang={cur}>{chosenName}</span> : autoTitle}</kit.SelectValue>
              </kit.SelectTrigger>
              <kit.SelectContent align="end">
                <kit.SelectItem value={AUTO} {...(autoHint ? { hint: autoHint } : {})}>
                  {autoTitle}
                </kit.SelectItem>
                <kit.SelectSeparator />
                {list.map(([tag, name]) => (
                  <kit.SelectItem key={tag} value={tag}>
                    <span lang={tag}>{name}</span>
                  </kit.SelectItem>
                ))}
              </kit.SelectContent>
            </kit.Select>
          ) : (
            <button type="button" className="ui-select hl-lang-pick" aria-label={t("Interface language")}>
              {cur ? <span lang={cur}>{chosenName}</span> : autoTitle}
            </button>
          )}
        </li>
        <li>
          <span>{t("Language order")}</span>
          <span className="meta hl-order">{order}</span>
        </li>
      </ul>
      <h3 className="hl-sub">{t("All Languages")}</h3>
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
        <SectionSkeleton variant="rows" rows={5} label={t("All Languages")} />
      )}
    </>
  );
}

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
            {t("Download Strings to Translate")}
          </button>
        </li>
        <li>
          <button
            type="button"
            className="link"
            onClick={() =>
              toast(
                t(
                  "Uploading a language pack needs a signed record type that pol doesn’t have yet. For now, send your translated file to pol’s maintainers.",
                ),
                true,
              )
            }
          >
            {t("Upload Language Pack")}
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
    if (await copy(dump.text)) return toast(os("Copied"));
    const node = pre.current;
    const selection = globalThis.getSelection?.();
    if (node && selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    toast(os("Selected. Copy it manually."));
  };
  return (
    <Sheet
      open={dump !== undefined}
      onOpenChange={(on) => {
        if (!on) onClose();
      }}
      title={dump?.name ?? ""}
      closeLabel={os("Close")}
      closable={false}
      actions={
        <div className="hl-copy-acts">
          <Button variant="ghost" onClick={onClose}>
            {os("Close")}
          </Button>
          <Button variant="primary" onClick={() => void take()}>
            {os("Copy")}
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

const tHall = domain("hall");

export const plugin = section({
  id: "lang",
  order: 2,
  label: () => tHall("Language"),
  color: "#7B4FA3",
  icon: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5M12 3.5C9.6 5.9 8.4 8.7 8.4 12s1.2 6.1 3.6 8.5" />
    </>
  ),
  Pane: Lang,
  Peek({ useLanguages }) {
    const here = useLanguages((l) => l.here);
    return fmt.language(here, here);
  },
});
