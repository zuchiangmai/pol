import { domain, fmt } from "@pol/locale/words";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { useEffect, useRef, useState } from "react";
import { type Inline, type Node, render } from "../lib/ai/render.ts";
import type { Cite } from "../lib/ai/tools.ts";
import type { ReportLines } from "../lib/health/db/ai-query.ts";
import { reviewText, roleText } from "../library/library-pack.tsx";
import { unitLabel } from "../model.ts";
import { metricName } from "../names.ts";
import { useSheetHost } from "../parts.tsx";
import { keyed } from "./chat-blocks.ts";

const t = domain("health");

const sourceName = (name: string) => {
  if (name === "OCR") return t("Photo scan");
  const bed = /^(.+)\/(left|right)$/.exec(name);
  if (!bed) return name;
  return t("{room}, {side}", { room: bed[1] ?? "", side: bed[2] === "left" ? t("Left side") : t("Right side") });
};

export type CiteRead = {
  lines: (a: { import: string; from: number; count: number }) => Promise<ReportLines | null>;
  gone: (sha: string) => Promise<string | null>;
};

const QUOTED_LINES = 12;

const MIN_MS = 60_000;

const citeDay = (at: number, tz?: number): string => {
  if (!Number.isFinite(at) || at < 1) return "";
  if (tz === undefined || !Number.isFinite(tz)) return fmt.date(at, "long");
  return fmt.dateTime(at + tz * MIN_MS, { dateStyle: "long", timeZone: "UTC" });
};

type Quoted = { s: "reading" } | { s: "read"; lines: string[] } | { s: "gone" } | { s: "failed" };

function libBadge(c: Extract<Cite, { kind: "lib" }>): string {
  const s = c.src;
  if (c.from === "expert" || s?.kind === "expert")
    return [t("Expert opinion"), t("Not reviewed"), s ? `${roleText(s.role)} ${s.publisher}` : ""].filter(Boolean).join(" \u00b7 ");
  if (c.from === "public" || s?.kind === "public")
    return `${t("Public library")} \u00b7 ${s ? reviewText({ kind: "public", reviewed: s.reviewed, reviewer: s.reviewer }) : t("Not reviewed")}`;
  return t("Imported by me");
}

function LibCite({ c, read, link }: { c: Extract<Cite, { kind: "lib" }>; read: CiteRead; link: (url: string) => void }) {
  const { gone } = read;
  const [why, setWhy] = useState<string | null>(null);
  useEffect(() => {
    if (!c.sha || c.from === "user") return;
    let on = true;
    void gone(c.sha).then((r) => on && setWhy(r));
    return () => {
      on = false;
    };
  }, [c, gone]);
  const credit = c.src ? [c.src.license, c.src.attribution].filter(Boolean).join(" \u00b7 ") : "";
  return (
    <>
      <p className="h-cite-badge" data-kind={c.src?.kind ?? c.from ?? "user"}>
        {libBadge(c)}
      </p>
      <p className="h-cite-name">{c.src?.topic ?? c.name}</p>
      <p className="h-cite-meta">{c.src ? `${c.src.title} \u00b7 ${c.name}` : c.name}</p>
      {why !== null ? (
        <p className="h-warn">{why ? t("This material has been withdrawn: {why}", { why }) : t("This material has been withdrawn.")}</p>
      ) : null}
      <blockquote className="h-cite-quote h-cite-md">
        <Answer nodes={render(c.text)} cites={{}} link={link} read={read} />
      </blockquote>
      {credit ? <p className="h-cite-meta">{credit}</p> : null}
    </>
  );
}

function CiteCard({ c, read, link }: { c: Cite; read: CiteRead; link: (url: string) => void }) {
  const [quoted, setQuoted] = useState<Quoted>({ s: "reading" });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (c.kind !== "report" || tries < 0) return;
    let on = true;
    setQuoted({ s: "reading" });
    const count = Math.min(QUOTED_LINES, c.lines[1] - c.lines[0] + 1);
    read
      .lines({ import: c.import, from: c.lines[0], count })
      .then((r) => on && setQuoted(r ? { s: "read", lines: r.lines } : { s: "gone" }))
      .catch(() => on && setQuoted({ s: "failed" }));
    return () => {
      on = false;
    };
  }, [c, read, tries]);
  if (c.kind === "obs") {
    const unit = c.unit === "{ratio}" ? "" : unitLabel(c.unit);
    return (
      <>
        <p className="h-cite-name">{metricName(c.code, c.name)}</p>
        <p className="h-cite-value">
          {c.value}
          {unit ? <small> {unit}</small> : null}
        </p>
        <p className="h-cite-meta">{[citeDay(c.at, c.tz_min), sourceName(c.source)].filter(Boolean).join(" · ")}</p>
      </>
    );
  }
  if (c.kind === "lib") return <LibCite c={c} read={read} link={link} />;
  const more = c.lines[1] - c.lines[0] + 1 - QUOTED_LINES;
  const date = citeDay(c.at);
  return (
    <>
      <p className="h-cite-name">{date ? t("Report of {date}", { date }) : t("Report with no date found")}</p>
      <p className="h-cite-meta">{sourceName(c.name)}</p>
      {quoted.s === "reading" ? (
        <p className="h-cite-meta">{t("Reading the report…")}</p>
      ) : quoted.s === "gone" ? (
        <p className="h-cite-meta">{t("This report is no longer in your records.")}</p>
      ) : quoted.s === "failed" ? (
        <p className="h-cite-meta">
          {t("Can't read the report text right now.")}{" "}
          <button type="button" className="h-cite-retry" onClick={() => setTries((n) => n + 1)}>
            {t("Try Again")}
          </button>
        </p>
      ) : (
        <blockquote className="h-cite-quote">
          {quoted.lines.join("\n")}
          {more > 0 ? <small>{t("{n, plural, one {# more line} other {# more lines}}", { n: more })}</small> : null}
        </blockquote>
      )}
    </>
  );
}

interface CiteCtx {
  cites: Record<string, Cite>;
  numbers: Map<string, number>;
  read: CiteRead;
  link: (url: string) => void;
}

const HOVER_OPEN_MS = 80;
const HOVER_CLOSE_MS = 200;

function CiteMark({ id, ctx }: { id: string; ctx: CiteCtx }) {
  const c = ctx.cites[id];
  const n = ctx.numbers.get(id) ?? 0;
  const host = useSheetHost();
  const [open, setOpen] = useState(false);
  const hovered = useRef(false);
  const inCard = useRef(false);
  const show = (next: boolean) => {
    if (!next) inCard.current = !!document.activeElement?.closest(".h-cite-pop");
    setOpen(next);
  };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const later = (fn: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!c) return null;
  const enter = (e: { pointerType: string }) => {
    if (e.pointerType !== "mouse") return;
    if (open) return clearTimeout(timer.current);
    later(() => {
      hovered.current = true;
      setOpen(true);
    }, HOVER_OPEN_MS);
  };
  const leave = (e: { pointerType: string }) => {
    if (e.pointerType !== "mouse") return;
    if (!open) return clearTimeout(timer.current);
    if (hovered.current) later(() => show(false), HOVER_CLOSE_MS);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        clearTimeout(timer.current);
        hovered.current = false;
        show(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="h-cite"
          aria-label={t("Source {n}", { n })}
          onPointerEnter={enter}
          onPointerLeave={leave}
          onClick={(e) => {
            if (!open || !hovered.current) return;
            e.preventDefault();
            clearTimeout(timer.current);
            hovered.current = false;
          }}
        >
          {n}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="h-cite-pop"
        side="top"
        align="center"
        collisionPadding={12}
        container={host}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onOpenAutoFocus={(e) => {
          if (hovered.current) e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          if (!inCard.current) e.preventDefault();
        }}
      >
        <CiteCard c={c} read={ctx.read} link={ctx.link} />
      </PopoverContent>
    </Popover>
  );
}

function Inlines({ list, ctx }: { list: Inline[]; ctx: CiteCtx }) {
  return (
    <>
      {list.map((x, i) => {
        const k = `${i}`;
        if (x.k === "t") return <span key={k}>{x.text}</span>;
        if (x.k === "b")
          return (
            <strong key={k}>
              <Inlines list={x.inl} ctx={ctx} />
            </strong>
          );
        if (x.k === "code") return <code key={k}>{x.text}</code>;
        if (x.k === "cite") return <CiteMark key={k} id={x.id} ctx={ctx} />;
        return (
          <button key={k} type="button" className="h-ai-link" onClick={() => ctx.link(x.url)}>
            {x.text === x.url ? x.url : `${x.text} (${x.url})`}
          </button>
        );
      })}
    </>
  );
}

const inlinesOf = (n: Node): Inline[][] => {
  if (n.k === "code") return [];
  if ("items" in n) return n.items;
  if (n.k === "table") return [...n.head, ...n.rows.flat()];
  return [n.inl];
};

const citesIn = (list: Inline[], into: Map<string, number>): void => {
  for (const x of list)
    if (x.k === "cite" && !into.has(x.id)) into.set(x.id, into.size + 1);
    else if (x.k === "b") citesIn(x.inl, into);
};

export function Answer({
  nodes,
  cites,
  link,
  read,
  live = false,
}: {
  nodes: Node[];
  cites: Record<string, Cite>;
  link: (url: string) => void;
  read: CiteRead;
  live?: boolean;
}) {
  const numbers = new Map<string, number>();
  for (const n of nodes) for (const list of inlinesOf(n)) citesIn(list, numbers);
  const ctx: CiteCtx = { cites, numbers, read, link };
  const il = (list: Inline[]) => <Inlines list={list} ctx={ctx} />;
  return (
    <div className={live ? "h-md h-md-live" : "h-md"}>
      {nodes.map((n, i) => {
        const k = `${i}`;
        switch (n.k) {
          case "p":
            return <p key={k}>{il(n.inl)}</p>;
          case "h":
            return <h3 key={k}>{il(n.inl)}</h3>;
          case "quote":
            return <blockquote key={k}>{il(n.inl)}</blockquote>;
          case "code":
            return <pre key={k}>{n.text}</pre>;
          case "table":
            return (
              <div className="h-md-table" key={k}>
                <table>
                  <thead>
                    <tr>
                      {keyed(n.head).map(([key, h]) => (
                        <th key={key}>{il(h)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {keyed(n.rows).map(([key, r]) => (
                      <tr key={key}>
                        {keyed(r).map(([ck, cell]) => (
                          <td key={ck}>{il(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default: {
            const items = keyed(n.items).map(([key, it]) => <li key={key}>{il(it)}</li>);
            return n.k === "ol" ? (
              <ol key={k} start={n.start}>
                {items}
              </ol>
            ) : (
              <ul key={k}>{items}</ul>
            );
          }
        }
      })}
    </div>
  );
}
