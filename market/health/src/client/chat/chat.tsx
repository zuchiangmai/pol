import { domain, fmt, lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpFromLine,
  BedDouble,
  BookOpen,
  ChartColumn,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  FileText,
  FileUp,
  History,
  LoaderCircle,
  MessageCircleQuestion,
  PencilLine,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  SquarePen,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AiSteps } from "../ai/ai-steps.tsx";
import { failLabel } from "../ai/ai-trust.tsx";
import { BoneRows, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { AiFailCode } from "../lib/ai/protocol.ts";
import { type Inline, type LinkGate, linkGate, type Node, render } from "../lib/ai/render.ts";
import { splitStable, tailView } from "../lib/ai/stream-md.ts";
import type { Cite } from "../lib/ai/tools.ts";
import { msg } from "../lib/ai/wait.ts";
import type { ReportLines } from "../lib/health/db/ai-query.ts";
import { type ChatSession, keptOnly } from "../lib/health/db/chat.ts";
import { uuidv7 } from "../lib/health/uuidv7.ts";
import { reviewText, roleText } from "../library/library-pack.tsx";
import { ChatLibraryAsk } from "../library/library-page.tsx";
import { withdrawnLookup } from "../library/pack-flow.ts";
import { DotMark } from "../loading/dots.tsx";
import { unitLabel } from "../model.ts";
import { type MetricTerm, metricName } from "../names.ts";
import { readReport, renamePending, saveReport } from "../ocr/ocr-flow.ts";
import { failText, unnamedText } from "../ocr/ocr-import.tsx";
import { autoSave } from "../ocr/ocr-review-form.ts";
import { Confirm, copier, Failed, MetricName, TopBar, useLive, useSheetHost } from "../parts.tsx";
import { isOcr } from "../review-form.ts";
import { heardOf } from "../room/room-flow.ts";
import { type Block, CITE, historyOf, type Live, runTurn } from "./chat-flow.ts";
import { hintAt } from "./chat-hint.ts";
import { cardRows, reportData } from "./chat-report.ts";
import type { ReportTerms } from "./report-terms.ts";

const t = domain("health");

interface Msg {
  uid: string;
  role: "user" | "assistant";
  blocks: Block[];
}

const parse = (s: string): Block[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as Block[]) : [];
  } catch {
    return [];
  }
};

const toolName = (n: string) =>
  n === "query_health_indicators"
    ? t("Look up metrics")
    : n === "search_reports"
      ? t("Search reports")
      : n === "read_report"
        ? t("Read report")
        : n === "list_reports"
          ? t("List reports")
          : n === "propose_records"
            ? t("Prepare records")
            : n === "query_sleep_room"
              ? t("Check the Sleep Room")
              : n === "search_library"
                ? t("Search the library")
                : n === "read_library"
                  ? t("Read the library")
                  : n;

const keyed = <T,>(list: readonly T[]): [string, T][] => list.map((v, i) => [String(i), v]);

const sourceName = (name: string) => {
  if (name === "OCR") return t("Photo scan");
  const bed = /^(.+)\/(left|right)$/.exec(name);
  if (!bed) return name;
  return t("{room}, {side}", { room: bed[1] ?? "", side: bed[2] === "left" ? t("Left side") : t("Right side") });
};

type CiteRead = {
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

function Answer({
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

type Of<K extends Block["type"]> = Extract<Block, { type: K }>;

const find = <K extends Block["type"]>(blocks: readonly Block[], type: K): Of<K> | undefined =>
  blocks.find((b): b is Of<K> => b.type === type);

function activity(blocks: readonly Block[]): string {
  const by = new Map<string, { runs: number; rows: number; failed: number }>();
  for (const b of blocks) {
    if (b.type !== "tool_result" || b.held) continue;
    const s = by.get(b.name) ?? { runs: 0, rows: 0, failed: 0 };
    if (b.ok) {
      s.runs++;
      s.rows += b.rows;
    } else s.failed++;
    by.set(b.name, s);
  }
  return [...by]
    .map(([name, s]) => {
      const tool = toolName(name);
      const did = !s.runs
        ? ""
        : s.runs === 1
          ? t("{tool}: {n} rows", { tool, n: s.rows })
          : t("{tool}: {k} times, {n} rows", { tool, k: s.runs, n: s.rows });
      const bad = s.failed ? t("{tool} failed {k} times", { tool, k: s.failed }) : "";
      return [did, bad].filter(Boolean).join(t(", ", { $ctx: "Separator between several names in a list" }));
    })
    .join(t(", ", { $ctx: "Separator between several names in a list" }));
}

function DoneSeal({ blocks }: { blocks: readonly Block[] }) {
  const verify = find(blocks, "verify");
  if (verify?.status !== "ok" || !verify.receipts.length) return null;
  const did = activity(blocks);
  return (
    <p className="h-seal-done">
      <ShieldCheck aria-hidden="true" />
      <span>
        {verify.gpuUnchecked
          ? t("Verified except the GPU, {n} encrypted calls", { n: verify.receipts.length })
          : t("Verified, {n} encrypted calls", { n: verify.receipts.length })}
      </span>
      {did ? <small>{did}</small> : null}
    </p>
  );
}

function Decide({
  ask,
  yes,
  no,
  busy,
  onYes,
  onNo,
}: {
  ask: string;
  yes: string;
  no: string;
  busy: boolean;
  onYes: () => Promise<void>;
  onNo: () => Promise<void>;
}) {
  const [doing, setDoing] = useState<"yes" | "no" | null>(null);
  const run = (which: "yes" | "no", f: () => Promise<void>) => {
    setDoing(which);
    void f().finally(() => setDoing(null));
  };
  return (
    <div className="h-decide">
      <p>{ask}</p>
      <div className="h-decide-b">
        <Button variant="primary" disabled={busy || !!doing} onClick={() => run("yes", onYes)}>
          {doing === "yes" ? <LoaderCircle className="h-turn" aria-hidden="true" /> : null}
          {yes}
        </Button>
        <Button variant="ghost" disabled={busy || !!doing} onClick={() => run("no", onNo)}>
          {no}
        </Button>
      </div>
    </div>
  );
}

function Settled({ ok, text, action }: { ok: boolean; text: string; action?: ReactNode }) {
  return (
    <p className="h-settled" data-ok={ok ? "" : undefined}>
      {ok ? <CircleCheck aria-hidden="true" /> : <CircleMinus aria-hidden="true" />}
      <span>{text}</span>
      {action}
    </p>
  );
}

function SavedCard({ listed, text, open, review }: { listed: boolean; text: string; open: () => void; review?: (() => void) | undefined }) {
  const id = useId();
  return (
    <section className="h-saved" aria-labelledby={id}>
      <h3 id={id} className="h-saved-t">
        <CircleCheck aria-hidden="true" />
        {listed ? t("Saved to your records") : t("Saved for review")}
      </h3>
      <p className="h-saved-at">
        <span>{t("Where it is")}</span>
        <b>{t("Dashboard")}</b>
        <ChevronRight aria-hidden="true" />
        {listed ? (
          <>
            <b>{t("Lab Tests")}</b>
            <ChevronRight aria-hidden="true" />
            <b>{t("Latest lab report uploaded")}</b>
          </>
        ) : (
          <b>{t("To review")}</b>
        )}
      </p>
      <p className="h-saved-b">{text}</p>
      <div className="h-saved-go">
        {listed ? <Button onClick={open}>{t("View this report")}</Button> : null}
        {review ? (
          listed ? (
            <Button variant="ghost" onClick={review}>
              {t("Review and confirm")}
            </Button>
          ) : (
            <Button onClick={review}>{t("Review and confirm")}</Button>
          )
        ) : null}
      </div>
    </section>
  );
}

const flagWord = (f: string | undefined): string | null => (f === "H" ? t("High") : f === "L" ? t("Low") : f ? f : null);

function RowName({ term, printed, copy }: { term: MetricTerm | null | undefined; printed: string; copy: (line: string) => void }) {
  return term ? <MetricName term={term} copy={copy} /> : <>{printed}</>;
}

function ReportCard({ block, names, copy }: { block: Of<"report">; names: ReportTerms; copy: (line: string) => void }) {
  const [all, setAll] = useState(false);
  const rows = cardRows(block.got);
  const [terms, setTerms] = useState<readonly (MetricTerm | null)[]>([]);
  useEffect(() => {
    if (block.kept) return;
    let live = true;
    names(cardRows(block.got)).then(
      (n) => live && setTerms(n),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [block, names]);
  const LIMIT = 5;
  const shown = all ? rows : rows.slice(0, LIMIT);
  const count = block.kept?.items ?? rows.length;
  const high = block.kept?.flagged ?? rows.filter((r) => r.flag).length;
  const check = rows.filter((r) => r.unverified).length;
  const d = block.got.day;
  return (
    <section className="h-rep" aria-label={t("Test report")}>
      <header className="h-rep-h">
        <span className="h-rep-ico">
          <FileText aria-hidden="true" />
        </span>
        <span>
          <strong>{block.name}</strong>
          <small>
            {d ? fmt.date(new Date(d.y, d.m - 1, d.d).getTime(), "long") : t("No date found")}
            {" · "}
            {t("{n} results", { n: count })}
          </small>
        </span>
      </header>
      {high || check || (block.scan && !block.kept) ? (
        <p className="h-rep-tags">
          {high ? <span data-k="flag">{t("{n} out of range", { n: high })}</span> : null}
          {check ? <span data-k="check">{t("{n} to check against the original", { n: check })}</span> : null}
          {block.scan && !block.kept ? <span data-k="check">{t("Read from a photo or scan; check it against the original")}</span> : null}
        </p>
      ) : null}
      {block.kept ? null : (
        <ul className="h-rep-rows">
          {keyed(shown).map(([k, r], i) => (
            <li key={k} data-flag={r.flag ? "" : undefined} data-check={r.unverified ? "" : undefined}>
              <span className="h-rep-n">
                <RowName term={terms[i]} printed={r.name} copy={copy} />
              </span>
              <span className="h-rep-v">
                {r.cmp ?? ""}
                {typeof r.v === "number" ? fmt.number(r.v, { maximumFractionDigits: 4 }) : r.v}
                {r.unit ? <small>{r.unit}</small> : null}
              </span>
              {flagWord(r.flag) ? <span className="h-rep-f">{flagWord(r.flag)}</span> : null}
              {r.ref ? <small className="h-rep-ref">{t("Range {ref}", { ref: r.ref })}</small> : null}
              {r.unverified ? (
                <small className="h-rep-chk">{t("This result wasn't found in the report's text. Check it against the original.")}</small>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {rows.length > LIMIT ? (
        <button type="button" className="h-rep-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? t("Show Less") : t("Show all {n}", { n: rows.length })}
          <ChevronDown aria-hidden="true" />
        </button>
      ) : null}
    </section>
  );
}

function RecordsCard({ block }: { block: Of<"records"> }) {
  return (
    <section className="h-rep" aria-label={t("Values to record")}>
      <ul className="h-rep-rows">
        {keyed(block.items).map(([k, x]) => (
          <li key={k}>
            <span className="h-rep-n">{x.name}</span>
            <span className="h-rep-v">
              {fmt.number(x.value, { maximumFractionDigits: 4 })}
              {x.unit ? <small>{x.unit}</small> : null}
            </span>
            <small className="h-rep-ref">
              {fmt.dateTime(x.at.ms, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}

const cutAt = (s: string, n: number): number => {
  const c = s.charCodeAt(n - 1);
  return c >= 0xd800 && c <= 0xdbff ? n + 1 : n;
};

function usePaced(target: string): string {
  const [shown, setShown] = useState(target);
  const at = useRef(target);
  useEffect(() => {
    if (!target.startsWith(at.current) || typeof requestAnimationFrame === "undefined" || document.hidden) {
      at.current = target;
      setShown(target);
      return;
    }
    let frame = 0;
    let last = 0;
    const step = (now: number) => {
      const dt = last ? Math.min(now - last, 100) : 16;
      last = now;
      const left = target.length - at.current.length;
      if (left <= 0) return;
      const n = document.hidden ? left : Math.max(1, Math.ceil((left * dt) / 200));
      at.current = target.slice(0, cutAt(target, at.current.length + n));
      setShown(at.current);
      if (at.current.length < target.length) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

const gateOf = (asked: string, cites: Iterable<Cite>): LinkGate =>
  linkGate([asked, ...[...cites].map((c) => (c.kind === "lib" ? c.text : ""))]);

function useStreamed(
  text: string,
  cites: ReadonlyMap<string, Cite> | undefined,
  asked: string,
): { nodes: Node[]; cites: Record<string, Cite> } {
  const size = cites?.size ?? 0;
  const ids = useMemo(() => new Set(size && cites ? cites.keys() : []), [cites, size]);
  const gate = useMemo(() => gateOf(asked, size && cites ? cites.values() : []), [asked, cites, size]);
  const { stable, tail } = splitStable(text);
  const done = useMemo(() => render(stable, ids, gate), [stable, ids, gate]);
  const drawn = [...done, ...render(tailView(tail), ids, gate)];
  const nodes: Node[] = drawn.length || !text ? drawn : [{ k: "p", inl: [] }];
  const used: Record<string, Cite> = {};
  for (const m of text.matchAll(CITE)) {
    const c = cites?.get(m[1] as string);
    if (c) used[m[1] as string] = c;
  }
  return { nodes, cites: used };
}

function AssistantMsg({
  blocks,
  live,
  fresh,
  link,
  read,
  checks,
  lead,
  tail,
  retry,
  pick,
  asked,
}: {
  asked: string;
  blocks: Block[];
  live?: Live;
  fresh?: boolean;
  link: (url: string) => void;
  read: CiteRead;
  checks?: (folded: boolean) => ReactNode;
  lead?: ReactNode;
  tail?: ReactNode;
  retry?: () => void;
  pick?: (() => void) | undefined;
}) {
  const notices = blocks.filter((b): b is Of<"notice"> => b.type === "notice");
  const text = find(blocks, "text")?.text ?? "";
  const cites = find(blocks, "cites")?.map ?? {};
  const reasoning = blocks
    .filter((b): b is Of<"reasoning"> => b.type === "reasoning")
    .map((b) => b.text)
    .join("\n\n");
  const err = find(blocks, "error");
  const end = find(blocks, "end");
  const pending = live && blocks.at(-1)?.type === "tool_call" ? (blocks.at(-1) as Of<"tool_call">).name : null;
  const paced = usePaced(live?.streaming ?? "");
  const streamed = useStreamed(paced, live?.cites, asked);
  const said = !!(text || live?.streaming);
  return (
    <article className="h-msg" data-role="assistant" data-fresh={fresh ? "" : undefined} aria-busy={!!live}>
      {lead}
      {reasoning || live?.thinking ? (
        <details className="h-think">
          <summary>{t("Reasoning")}</summary>
          <p>{live?.thinking || reasoning}</p>
        </details>
      ) : null}
      {notices.map((n) =>
        n.failed ? (
          <section key={n.text} className="h-saved" data-bad="" aria-label={t("This report was not saved")}>
            <h3 className="h-saved-t">
              <CircleMinus aria-hidden="true" />
              {t("This report was not saved")}
            </h3>
            <p className="h-saved-b">{n.text}</p>
            {pick ? (
              <div className="h-saved-go">
                <Button onClick={pick}>{t("Choose another file")}</Button>
              </div>
            ) : null}
          </section>
        ) : (
          <p key={n.text} className="h-said">
            {n.text}
          </p>
        ),
      )}
      {text ? (
        <Answer
          nodes={render(text, new Set(Object.keys(cites)), gateOf(asked, Object.values(cites)))}
          cites={cites}
          link={link}
          read={read}
        />
      ) : streamed.nodes.length ? (
        <Answer nodes={streamed.nodes} cites={streamed.cites} link={link} read={read} live />
      ) : null}
      {live && (pending || activity(blocks)) ? (
        <p className="h-did">
          {pending ? <LoaderCircle className="h-turn" aria-hidden="true" /> : <Search aria-hidden="true" />}
          {pending ? t("{tool}…", { tool: toolName(pending) }) : activity(blocks)}
        </p>
      ) : null}
      {live && checks ? checks(said) : null}
      {err ? (
        <div className="h-oops" role="alert">
          <p>{failLabel(err.code as AiFailCode)}</p>
          {err.detail ? (
            <details className="h-oops-more">
              <summary>{t("Technical details")}</summary>
              <pre>{err.detail}</pre>
            </details>
          ) : null}
          {retry ? (
            <Button variant="ghost" onClick={retry}>
              <RotateCcw aria-hidden="true" />
              {t("Try Again")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {end?.cut ? (
        <p className="h-said">{t("This answer was too long and was cut off. Ask it to go on, or ask something narrower.")}</p>
      ) : null}
      {end?.reason === "budget" ? <p className="h-said">{t("This turn reached its call limit; try a more specific question")}</p> : null}
      {end?.reason === "cancelled" ? <p className="h-said">{t("Stopped")}</p> : null}
      {tail}
      {live ? null : <DoneSeal blocks={blocks} />}
    </article>
  );
}

function Empty({ deps, fill, pick, trust }: { deps: Deps; fill: (s: string) => void; pick: () => void; trust: () => void }) {
  const [room, setRoom] = useState(false);
  useEffect(() => {
    let live = true;
    void deps.room.stays().then(
      (s) => live && setRoom(s.length > 0),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [deps]);
  return (
    <div className="h-hello">
      <h2>{t("Helps you understand your body's data")}</h2>
      <p className="h-help">{t("Answers come from your records and can't replace a doctor.")}</p>
      <ul className="h-hello-list">
        <li>
          <button type="button" onClick={() => fill(t("How has my blood glucose been lately?"))}>
            <MessageCircleQuestion aria-hidden="true" />
            <span>{t("How has my blood glucose been lately?")}</span>
          </button>
        </li>
        {room ? (
          <li>
            <button type="button" onClick={() => fill(t("How was the Sleep Room over my last few nights?"))}>
              <BedDouble aria-hidden="true" />
              <span>{t("How was the Sleep Room over my last few nights?")}</span>
            </button>
          </li>
        ) : null}
        <li>
          <button type="button" onClick={() => fill(t("Record today's weight: "))}>
            <PencilLine aria-hidden="true" />
            <span>{t("Record today's weight")}</span>
          </button>
        </li>
        <li>
          <button type="button" onClick={pick}>
            <FileText aria-hidden="true" />
            <span>{t("Explain a lab or checkup report")}</span>
          </button>
        </li>
      </ul>
      <button type="button" className="h-hello-trust" onClick={trust}>
        <ShieldCheck aria-hidden="true" />
        {t("End-to-end encrypted; no third party collects your data (see Data privacy).")}
      </button>
    </div>
  );
}

const hintLines = (): string[] => [
  t("I lost 1 kg, please record it."),
  t("How has my blood sugar been lately?"),
  t("Please help me read this lab report."),
];

const touchKeys = (): boolean => window.matchMedia?.("(pointer: coarse)").matches ?? false;

function useHint(on: boolean): string {
  const still = t("Discuss a healthy lifestyle");
  const [text, setText] = useState(still);
  useEffect(() => {
    if (!on) return setText(still);
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return setText(hintLines()[0] ?? still);
    const lines = hintLines();
    const t0 = Date.now();
    setText("");
    const id = setInterval(() => setText(hintAt(lines, Date.now() - t0)), 55);
    return () => clearInterval(id);
  }, [on, still]);
  return text;
}

function SessionList({
  deps,
  db,
  go,
  erased,
}: {
  deps: Deps;
  db: boolean;
  go: (sid: string | null) => void;
  erased: (sessions: readonly string[]) => void;
}) {
  const [list, setList] = useState<ChatSession[] | "failed" | null>(null);
  const [drop, setDrop] = useState<ChatSession | null>(null);
  const [wipe, setWipe] = useState(0);
  const load = useCallback(() => void deps.db.rpc.chatSessions().then(setList, () => setList("failed")), [deps]);
  useEffect(() => {
    if (db) load();
  }, [db, load]);
  const undeleted = () => {
    deps.shell.toast(t("Couldn’t delete. Try again, and reload the page if it keeps failing."), true);
    load();
  };
  if (!list)
    return (
      <Placeholder title={t("Opening…")}>
        <BoneRows n={4} h={60} />
      </Placeholder>
    );
  if (list === "failed") return <Failed title={t("Couldn’t open. Try again, and reload the page if it keeps failing.")} retry={load} />;
  return (
    <>
      {list.length ? (
        <ul className="h-chat-list">
          {list.map((s) => (
            <li key={s.session_uid}>
              <button type="button" className="h-chat-item" onClick={() => go(s.session_uid)}>
                <span>{s.title || t("(Untitled)")}</span>
                <small>{t("{n} messages", { n: s.count })}</small>
              </button>
              <Button variant="ghost" onClick={() => setDrop(s)} aria-label={t("Delete “{title}”", { title: s.title || t("(Untitled)") })}>
                {t("Delete")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="h-help">{t("No conversations yet")}</p>
      )}
      {list.length ? (
        <Button
          variant="ghost"
          className="h-chat-wipe"
          onClick={() =>
            void deps.db.rpc.chatSessions().then((now) => {
              setList(now);
              setWipe(now.length);
            }, load)
          }
        >
          {t("Delete all conversations")}
        </Button>
      ) : null}
      <Confirm
        open={wipe > 0}
        onOpenChange={(o) => !o && setWipe(0)}
        title={t("{n, plural, one {Delete the only conversation?} other {Delete all # conversations?}}", { n: wipe || 1 })}
        description={t("Every conversation on this device is deleted, and on the other devices once they sync. It can't be undone.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete all")}
        danger
        onAction={() => {
          setWipe(0);
          void deps.db.rpc
            .chatSessions()
            .then(async (now) => {
              deps.chat.stop();
              for (const s of now) deps.chat.drop(s.session_uid);
              await deps.db.rpc.chatEraseAll();
              erased(now.map((s) => s.session_uid));
              load();
            })
            .catch(undeleted);
        }}
      />
      <Confirm
        open={!!drop}
        onOpenChange={(o) => !o && setDrop(null)}
        title={t("Delete this conversation?")}
        description={t("The conversation is deleted from this device and the other devices it syncs with. It can't be undone.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete")}
        danger
        onAction={() => {
          const s = drop;
          setDrop(null);
          if (!s) return;
          deps.chat.drop(s.session_uid);
          void deps.db.rpc.chatErase({ session: s.session_uid }).then(() => {
            erased([s.session_uid]);
            load();
          }, undeleted);
        }}
      />
    </>
  );
}

const textOf = (m: Msg): string => find(m.blocks, "text")?.text ?? "";
const askedText = (m: Msg): string => {
  const data = find(m.blocks, "data");
  return data ? `${textOf(m)}\n\n${data.text}` : textOf(m);
};

const quiet = (m: Msg): boolean => m.blocks.length > 0 && m.blocks.every((b) => b.type === "report_done" || b.type === "records_done");

const offeredNext = new Set<string>();
const NEAR = 24;

export function Chat({ deps, sub, db, changed }: { deps: Deps; sub: string; db: boolean; changed?: () => void }) {
  const route = sub.startsWith("chat/") ? sub.slice(5) : "";
  const listing = route === "list";
  const [done, setDone] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const [reads, setReads] = useState(0);
  const opening = !listing && !lost && done !== route;
  const [ready, setReady] = useState<boolean | null>(null);
  const [sid, setSid] = useState<string | null>(route && !listing && route !== "new" ? route : null);
  const [stored, setMsgs] = useState<Msg[]>([]);
  const run = useLive().useChat((x) => x);
  const ours = run && run.session === sid ? run : null;
  const live = ours?.live ?? null;
  const arrived = ours?.answer ?? null;
  const msgs: Msg[] =
    arrived && !stored.some((m) => m.uid === arrived.uid)
      ? [...stored, { uid: arrived.uid, role: "assistant", blocks: arrived.blocks }]
      : stored;
  const elsewhere = run?.live && run.session !== sid ? run.session : null;
  const [fresh, setFresh] = useState<string | null>(null);
  const steps = ours?.steps ?? [];
  const started = ours?.started ?? 0;
  const [draft, setDraft] = useState("");
  const [touched, setTouched] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [dragging, setDragging] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState<string | null>(null);
  const readLines = useMemo<CiteRead>(
    () => ({ lines: (a) => deps.db.rpc.aiReadReport(a), gone: withdrawnLookup(deps.db.rpc, deps.now) }),
    [deps],
  );
  const [decidedHere, setDecidedHere] = useState<ReadonlySet<string>>(() => new Set());
  const markDecided = (key: string) => setDecidedHere((s) => new Set(s).add(key));
  useEffect(() => {
    if (listing) setDecidedHere(new Set());
  }, [listing]);
  const alive = useRef(true);
  const page = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const mine = useRef<string | null>(null);
  const asked = useRef(0);
  const latest = useRef(route);
  const loading = useRef<string | null>(null);
  const follow = useRef(true);
  const end = useRef<HTMLDivElement>(null);
  const shown = msgs.filter((m) => !quiet(m));
  const askedAt = (k: number): string => {
    const m = shown[k];
    return m?.role === "user" ? textOf(m) : "";
  };
  const said = live ? t("Answering…") : arrived ? t("The answer is ready.") : "";
  const empty = !opening && !lost && !shown.length && !live;
  const composing = !!ready && !lost && !(opening && !shown.length && !live);
  const hinting = empty && !touched && !draft;
  const hint = useHint(hinting);
  const scroller = useCallback((): Element | null => page.current?.closest(".h-shell") ?? document.scrollingElement, []);
  const toEnd = useCallback(
    (smooth = false) => {
      const el = scroller();
      if (!el) return;
      if (smooth)
        el.scrollTo?.({
          top: el.scrollHeight,
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      else el.scrollTop = el.scrollHeight;
    },
    [scroller],
  );
  const pin = useCallback((on: boolean) => {
    follow.current = on;
    setPinned(on);
  }, []);
  const away = (up: boolean) => {
    const shell = scroller();
    if (!follow.current || !up || !shell) return;
    if (shell.scrollHeight - shell.scrollTop - shell.clientHeight > NEAR + 1) pin(false);
  };

  useEffect(() => {
    if (!db) return;
    void deps.ai.usable().then(
      (k) => setReady(!!k),
      () => setReady(false),
    );
  }, [deps, db]);
  useEffect(() => {
    latest.current = route;
    void reads;
    if (!db || listing) return;
    const n = ++asked.current;
    const want = route === "new" ? null : route || deps.chatOpen.session;
    deps.chatOpen.session = want;
    void Promise.resolve().then(() => {
      if (n !== asked.current) return;
      if (want === mine.current) {
        if (!want || loading.current !== want) setDone(route);
        return;
      }
      mine.current = want;
      setSid(want);
      setDecidedHere(new Set());
      setFresh(null);
      setMsgs([]);
      setLost(false);
      pin(true);
      if (!want) {
        loading.current = null;
        setMsgs([]);
        return setDone(route);
      }
      loading.current = want;
      const settle = (rows: Msg[] | null) => {
        if (mine.current !== want) return;
        loading.current = null;
        if (!rows) {
          mine.current = null;
          return setLost(true);
        }
        if (rows.length) setMsgs(rows);
        else {
          mine.current = null;
          setSid(null);
          if (deps.chatOpen.session === want) deps.chatOpen.session = null;
        }
        setDone(latest.current);
      };
      void deps.db.rpc.chatRead({ session: want }).then(
        (rows) => settle(rows.map((r) => ({ uid: r.uid, role: r.role, blocks: parse(r.blocks) }))),
        () => settle(null),
      );
    });
  }, [deps, db, route, listing, pin, reads]);
  useEffect(() => {
    const mark = end.current;
    const shell = scroller();
    if (!mark || listing || !composing) return;
    const seen =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            ([e]) => {
              if (e?.isIntersecting) {
                if (!follow.current) pin(true);
              } else if (follow.current) pin(false);
            },
            { root: shell === document.scrollingElement ? null : shell, rootMargin: `0px 0px ${NEAR}px 0px` },
          );
    seen?.observe(mark);
    const grew = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => follow.current && toEnd());
    for (const el of [list.current, page.current, shell]) if (el) grew?.observe(el);
    if (form.current) grew?.observe(form.current, { box: "border-box" });
    return () => {
      seen?.disconnect();
      grew?.disconnect();
    };
  }, [listing, composing, scroller, toEnd, pin]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const watched = useRef<string | null>(null);
  useEffect(() => {
    if (live) watched.current = sid;
    else if (arrived && watched.current === sid) {
      watched.current = null;
      setFresh(arrived.uid);
    }
  }, [live, arrived, sid]);

  const erased = (sessions: readonly string[]) => {
    const open = deps.chatOpen.session;
    if (open && sessions.includes(open)) deps.chatOpen.session = null;
    if (!sid || !sessions.includes(sid)) return;
    mine.current = null;
    loading.current = null;
    setSid(null);
    setMsgs([]);
  };
  const sending = useRef(false);
  const begin = async (user: Msg): Promise<{ session: string; before: Msg[] } | null> => {
    if (sending.current) return null;
    sending.current = true;
    const from = latest.current;
    const add = async (session: string) => {
      await deps.db.rpc.chatAdd({ session_uid: session, uid: user.uid, role: "user", blocks: JSON.stringify(user.blocks) });
      return session;
    };
    let session: string;
    let before = msgs;
    try {
      session = await add(sid ?? uuidv7()).catch((e: unknown) => {
        if (!sid || (e as { code?: unknown } | null)?.code !== "chat_erased") throw e;
        before = [];
        return add(uuidv7());
      });
    } catch {
      deps.shell.toast(t("Couldn’t save. Try again, and reload the page if it keeps failing."), true);
      return null;
    } finally {
      sending.current = false;
    }
    if (sid && session !== sid)
      deps.shell.toast(t("This conversation was deleted on another device or tab, so your message started a new one."));
    if (!alive.current || latest.current !== from) return { session, before };
    pin(true);
    setMsgs([...before, user]);
    if (session !== sid) {
      mine.current = session;
      deps.chatOpen.session = session;
      setSid(session);
      setDone(session);
      deps.shell.go(`health/chat/${session}`);
    }
    return { session, before };
  };
  const here = (session: string) => mine.current === session;
  const reply = async (session: string, blocks: Block[], ctl?: AbortController): Promise<boolean> => {
    const answer: Msg = { uid: uuidv7(), role: "assistant", blocks };
    const kept = await deps.db.rpc
      .chatAdd({ session_uid: session, uid: answer.uid, role: "assistant", blocks: JSON.stringify(blocks) })
      .then(
        () => true,
        () => false,
      );
    if (!kept && !ctl?.signal.aborted) deps.shell.toast(t("Couldn't save this on this device; it will be gone after a refresh"), true);
    if (ctl) deps.chat.end(ctl, { uid: answer.uid, blocks });
    else if (here(session)) setMsgs((m) => (m.some((x) => x.uid === answer.uid) ? m : [...m, answer]));
    return kept;
  };
  const turnDeps = () => ({
    ai: deps.ai,
    db: deps.db.rpc,
    heard: async () => heardOf(await deps.room.stays()),
    now: deps.now,
    lang: lang(),
  });
  const answered = async (session: string, ctl: AbortController, turn: () => Promise<Block[]>) => {
    const crashed = (e: unknown): Block[] => [
      { type: "error", code: "crash", detail: msg(e).slice(0, 2000) },
      { type: "end", reason: "failed" },
    ];
    await reply(session, await turn().catch(crashed), ctl);
  };
  const ask = async (session: string, before: Msg[], q: string) => {
    const ctl = deps.chat.start(session);
    if (!ctl) return;
    await answered(session, ctl, () =>
      runTurn(
        turnDeps(),
        historyOf(before),
        q,
        (l) => deps.chat.live(ctl, l),
        ctl.signal,
        (s) => deps.chat.step(ctl, s),
      ),
    );
  };

  const [libAsk, setLibAsk] = useState(false);
  const [held, setHeld] = useState<string | null>(null);
  const send = async () => {
    const q = draft.trim();
    if (!q || run?.live || opening) return;
    const data = attached;
    const at = await begin({
      uid: uuidv7(),
      role: "user",
      blocks: data
        ? [
            { type: "text", text: q },
            { type: "data", ...data },
          ]
        : [{ type: "text", text: q }],
    });
    if (!at) return;
    setDraft("");
    setAttached(null);
    setLibAsk(true);
    await ask(at.session, at.before, data ? `${q}\n\n${data.text}` : q);
  };
  const placed = useRef<{ empty: boolean; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = form.current;
    const prev = placed.current;
    placed.current = el ? { empty, top: el.getBoundingClientRect().top } : null;
    if (!el || !prev || prev.empty === empty || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const dy = prev.top - (placed.current?.top ?? prev.top);
    if (Math.abs(dy) > 4)
      el.animate?.([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)" });
  });
  const last = msgs.at(-1);
  const nextOf = !live && arrived && last?.uid === arrived.uid ? arrived.uid : null;
  const suggested = nextOf && last ? (find(last.blocks, "next")?.text ?? null) : null;
  const [attached, setAttached] = useState<{ label: string; text: string } | null>(null);
  const filled = useRef<string | null>(null);
  const filledIn = useRef(sid);
  useEffect(() => {
    if (filledIn.current === sid) return;
    filledIn.current = sid;
    setAttached(null);
    const auto = filled.current;
    filled.current = null;
    if (auto) setDraft((d) => (d === auto ? "" : d));
  }, [sid]);
  useEffect(() => {
    if (!suggested || !nextOf || offeredNext.has(nextOf)) return;
    offeredNext.add(nextOf);
    if (draft && draft !== filled.current) return;
    filled.current = suggested;
    setDraft(suggested);
  }, [suggested, nextOf, draft]);
  const question = msgs.findLast((m) => m.role === "user");
  const unanswered = last?.role === "user" || !!(last && find(last.blocks, "error"));
  const retry =
    sid && !run?.live && unanswered && question && !find(question.blocks, "file")
      ? () => void ask(sid, msgs.slice(0, msgs.indexOf(question)), askedText(question))
      : undefined;

  const attach = async (file: File) => {
    if (run?.live || opening) return;
    const at = await begin({
      uid: uuidv7(),
      role: "user",
      blocks: [
        { type: "file", name: file.name, size: file.size },
        { type: "text", text: t("Uploaded “{name}”", { name: file.name }) },
      ],
    });
    if (!at) return;
    const ctl = deps.chat.start(at.session);
    if (!ctl) return;
    await answered(at.session, ctl, () => explain(file, at.before, ctl));
  };
  const explain = async (file: File, asked: Msg[], ctl: AbortController): Promise<Block[]> => {
    const usable = !!(await deps.ai.usable().catch(() => null));
    const r = await readReport(
      {
        db: deps.db,
        now: deps.now,
        ai: usable ? deps.ai : null,
        signal: ctl.signal,
        cancelled: () => ctl.signal.aborted,
        onStep: (s) => deps.chat.step(ctl, s),
      },
      file,
    );
    if (!r.ok) {
      const why = r.code === "empty" ? t("No test results were found in this file.") : failText(r.code, r.ai) || t("Stopped");
      return [{ type: "notice", text: why, failed: true }];
    }
    const scan = r.input.pages.some((p) => "img" in p);
    const card: Block = { type: "report", name: file.name, sha: r.input.sha, scan, got: r.got };
    const before: Block[] = r.seen
      ? [{ type: "notice", text: t("You uploaded this report before. It is read again; saving it will not record anything twice.") }]
      : [];
    deps.chat.again(ctl, [card, ...before]);
    const blocks = await runTurn(
      turnDeps(),
      historyOf(asked),
      reportData(file.name, r.got, scan),
      (l) => deps.chat.live(ctl, { ...l, blocks: [card, ...before, ...l.blocks] }),
      ctl.signal,
      (s) => deps.chat.step(ctl, s),
      { kind: "report", scan, got: r.got },
    );
    const cut: Block[] =
      r.input.total > r.input.pages.length
        ? [
            {
              type: "notice",
              text: t("This file has {total} pages; only the first {n} were read. Upload the rest separately.", {
                total: r.input.total,
                n: r.input.pages.length,
              }),
            },
          ]
        : [];
    return [card, ...before, ...cut, ...blocks];
  };
  const takes = (e: DragEvent) => composing && e.dataTransfer.types.includes("Files");
  const over = (e: DragEvent) => {
    if (!takes(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = run?.live || opening ? "none" : "copy";
    setDragging(true);
  };
  const left = (e: DragEvent) => {
    if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false);
  };
  const dropped = (e: DragEvent) => {
    if (!takes(e)) return;
    e.preventDefault();
    setDragging(false);
    if (run?.live || opening) return deps.shell.toast(t("Wait for this answer to finish, then upload the next one"), true);
    const files = [...e.dataTransfer.files];
    const f = files.find((x) => /^image\//.test(x.type) || x.type === "application/pdf");
    if (!f) return deps.shell.toast(t("Only images and PDFs are supported."), true);
    if (files.length > 1) deps.shell.toast(t('One report at a time: reading "{name}" first', { name: f.name }));
    void attach(f);
  };
  useEffect(() => {
    if (route !== "new" || opening || !db || ready !== true) return;
    const file = deps.report.take();
    const wait = !!run?.live || sending.current;
    if (file && wait) deps.report.put(file);
    else if (file) void attach(file);
    setHeld(file && wait ? file.name : null);
  });
  const picked = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) void attach(f);
  };
  const pick = () => fileIn.current?.click();
  const fill = (s: string) => {
    setDraft(s);
    box.current?.focus();
  };
  useEffect(() => {
    if (route !== "new") return;
    const got = deps.draft.take();
    if (!got) return;
    setAttached(got.data ?? null);
    fill(got.text);
  });

  const decided = new Map<string, Of<"report_done">>();
  const byFile = new Map<string, Of<"report_done">>();
  const settled = new Map<string, Of<"records_done">>();
  for (const m of msgs)
    for (const b of m.blocks) {
      if (b.type === "report_done") {
        if (b.of) decided.set(b.of, b);
        else byFile.set(b.sha, { ...b, of: m.uid });
      }
      if (b.type === "records_done") settled.set(b.id, b);
    }
  const decisionOf = (b: Of<"report">, of?: string) => {
    if (!of) return undefined;
    const old = byFile.get(b.sha);
    return decided.get(of) ?? (old?.of && old.of > of ? old : undefined);
  };
  const review = () => deps.shell.go("health/review");
  const keepMatched = async (importId: number): Promise<{ saved: number; left: number; id?: number }> => {
    const item = (await deps.db.rpc.reviews()).find((i) => i.importId === importId);
    const c = item?.candidates;
    if (!isOcr(c)) return { saved: 0, left: 0 };
    const codes = [...new Set(c.items.flatMap((x) => (x.code ? [x.code] : [])))];
    const known = new Map((codes.length ? await deps.db.rpc.metricsByCode({ codes }) : []).map((m) => [m.code, m]));
    const plan = autoSave(c, known);
    if (!plan) return { saved: 0, left: c.items.length };
    try {
      const res = await deps.db.rpc.confirmReview({
        importId,
        rows: plan.rows,
        text: c.text,
        strict: true,
        noOverwrite: true,
        keep: plan.keep,
      });
      return { saved: res.written, left: plan.left, id: res.importId };
    } catch {
      deps.shell.toast(t("Couldn't save the matched results right away; the whole report is waiting in review"), true);
      return { saved: 0, left: c.items.length };
    }
  };
  const keepAll = async (ids: readonly number[]): Promise<{ saved: number; left: number; id?: number }> => {
    let id: number | undefined;
    let saved = 0;
    let left = 0;
    for (const from of ids) {
      const r: Awaited<ReturnType<typeof keepMatched>> = await keepMatched(from).catch(() => ({ saved: 0, left: 1 }));
      id = r.id ?? id;
      saved += r.saved;
      left += r.left;
    }
    return { saved, left, ...(id === undefined ? {} : { id }) };
  };
  const decide = async (b: Of<"report">, of: string, save: boolean) => {
    if (!sid || live) return;
    markDecided(of);
    let done: Block = { type: "report_done", sha: b.sha, of, saved: false };
    if (save) {
      const from = latest.current;
      const flow = { db: deps.db, now: deps.now, ai: deps.ai };
      const r = await saveReport(flow, { sha: b.sha, scan: b.scan }, b.got);
      if (!r.ok && r.code !== "dup") return deps.shell.toast(failText(r.code, r.ai), true);
      const again = r.ok
        ? null
        : await renamePending(flow, b.sha, b.got).catch((): { ids: number[]; failed?: AiFailCode } => ({ ids: [] }));
      const failed = r.ok ? r.unnamed : again?.failed;
      if (failed) deps.shell.toast(unnamedText(failed), true);
      const { saved, left, id } = await keepAll(r.ok ? [r.importId] : (again?.ids ?? []));
      const earlier =
        (r.ok && !saved && !left) || (!r.ok && !again?.ids.length && (await deps.db.rpc.blobKept({ sha: b.sha }).catch(() => false)));
      done = {
        type: "report_done",
        sha: b.sha,
        of,
        saved: true,
        ...(r.ok ? { items: r.items, matched: r.matched, importId: id ?? r.importId } : {}),
        ...(saved ? { confirmed: saved } : {}),
        ...(saved && left ? { pending: left } : {}),
        ...(earlier ? { earlier: true as const } : {}),
      };
      changed?.();
      if (!saved && !earlier && alive.current && latest.current === from) review();
    }
    if (await reply(sid, [done]))
      setMsgs((list) =>
        list.map((m) => (m.uid === of ? { ...m, blocks: m.blocks.map((x) => (x.type === "report" ? keptOnly(x) : x)) } : m)),
      );
  };
  const keep = async (b: Of<"records">, save: boolean): Promise<void> => {
    if (!sid || live) return;
    markDecided(b.id);
    if (!save) {
      await reply(sid, [{ type: "records_done", id: b.id, saved: false }]);
      return;
    }
    try {
      const r = await deps.db.rpc.enterManual({
        entries: b.items.map((x) => ({ metric: x.metric, value: x.value, ...(x.unit ? { unit: x.unit } : {}), at: x.at })),
      });
      changed?.();
      await reply(sid, [
        {
          type: "records_done",
          id: b.id,
          saved: true,
          written: r.written,
          rejected: Object.values(r.rejected).reduce((n, k) => n + (k ?? 0), 0),
        },
      ]);
    } catch {
      deps.shell.toast(t("Couldn’t save. Try again, and reload the page if it keeps failing."), true);
    }
  };
  const copy = copier(deps);
  const leadOf = (blocks: readonly Block[]): ReactNode => {
    const rep = find(blocks, "report");
    return rep ? <ReportCard block={rep} names={deps.reportTerms} copy={copy} /> : null;
  };
  const tailOf = (blocks: readonly Block[], uid?: string): ReactNode => {
    const rep = find(blocks, "report");
    const rec = find(blocks, "records");
    const out: ReactNode[] = [];
    if (rec) {
      const s = settled.get(rec.id);
      out.push(<RecordsCard key="rec" block={rec} />);
      if (s && decidedHere.has(rec.id))
        out.push(
          <Settled
            key="rec-s"
            ok={s.saved}
            text={
              s.saved
                ? `${t("Saved {n} records.", { n: s.written ?? 0 })}${s.rejected ? ` ${t("{n} did not pass the checks and were not saved.", { n: s.rejected })}` : ""}`
                : t("These values were not saved.")
            }
          />,
        );
      else if (!s && uid !== undefined)
        out.push(
          <Decide
            key="rec-d"
            ask={t("Save these if they look right. They will then appear in your records.")}
            yes={t("Save {n}", { n: rec.items.length })}
            no={t("Don't save")}
            busy={!!live}
            onYes={() => keep(rec, true)}
            onNo={() => keep(rec, false)}
          />,
        );
    }
    if (rep) {
      const s = decisionOf(rep, uid);
      if (s?.saved && uid !== undefined && decidedHere.has(uid))
        out.push(
          <SavedCard
            key="rep-s"
            listed={!!s.confirmed || !!s.earlier}
            text={
              s.confirmed && s.pending
                ? t("Saved the {n} results that matched a metric to your records; the other {m} are in review for you to confirm.", {
                    n: s.confirmed,
                    m: s.pending,
                  })
                : s.confirmed
                  ? t("Every result matched a metric; saved {n} to your records.", { n: s.confirmed })
                  : s.earlier
                    ? t("This report is already in your records from an earlier save.")
                    : t("Saved for review. Results join your records once you confirm each one.")
            }
            open={() => deps.shell.go(s.importId === undefined ? "health/sources/ocr" : `health/sources/ocr/${s.importId}`)}
            review={(!s.confirmed || s.pending) && !s.earlier ? review : undefined}
          />,
        );
      else if (s && uid !== undefined && decidedHere.has(uid))
        out.push(<Settled key="rep-s" ok={false} text={t("This report was not saved.")} />);
      else if (!s && uid !== undefined)
        out.push(
          <Decide
            key="rep-d"
            ask={t(
              "Save this report's {n} results to your records? Results that match a metric are saved right away; the rest go to review for you to confirm.",
              {
                n: rep.got.items.length,
              },
            )}
            yes={t("Save to my records")}
            no={t("Don't save")}
            busy={!!live}
            onYes={() => decide(rep, uid, true)}
            onNo={() => decide(rep, uid, false)}
          />,
        );
    }
    return out.length ? out : null;
  };

  const trust = () => deps.shell.go("health/ai");
  const right = (
    <>
      <Button variant="ghost" aria-label={t("Reference Library")} onClick={() => deps.shell.go("health/chat/library")}>
        <BookOpen />
      </Button>
      <Button variant="ghost" aria-label={t("Past conversations")} onClick={() => deps.shell.go("health/chat/list")}>
        <History />
      </Button>
      <Button
        variant="ghost"
        aria-label={t("New conversation")}
        disabled={!msgs.length}
        onClick={() => {
          deps.chatOpen.session = null;
          deps.shell.go("health/chat/new");
        }}
      >
        <SquarePen />
      </Button>
    </>
  );

  if (listing)
    return (
      <div className="h-page h-chat">
        <TopBar title={t("Past conversations")} back="page" onBack={() => deps.shell.go(sid ? `health/chat/${sid}` : "health/chat/new")} />
        <SessionList deps={deps} db={db} go={(s) => deps.shell.go(s ? `health/chat/${s}` : "health/chat/new")} erased={erased} />
      </div>
    );

  return (
    <section
      className="h-page h-chat"
      aria-label={t("Health Assistant")}
      ref={page}
      onWheel={(e) => away(e.deltaY < 0)}
      onTouchMove={() => away(true)}
      data-empty={empty ? "" : undefined}
      onDragEnter={over}
      onDragOver={over}
      onDragLeave={left}
      onDrop={dropped}
    >
      <TopBar title={t("Health Assistant")} right={right} />
      {dragging ? (
        <div className="h-drop" aria-hidden="true">
          <FileUp />
          <p>{run?.live || opening ? t("Wait for this answer to finish, then upload the next one") : t("Drop to read this report")}</p>
          <small>{t("Image or PDF")}</small>
        </div>
      ) : null}
      {ready === false ? (
        <section className="h-card">
          <h2>{t("Turn on the health assistant first")}</h2>
          <p className="h-help">{t("The health assistant runs on encrypted, verified hardware. Turn it on to start.")}</p>
          <div className="h-actions">
            <Button variant="primary" onClick={() => deps.shell.go("health/ai")}>
              {t("Go to settings")}
            </Button>
          </div>
        </section>
      ) : null}
      {ready !== false && (!db || ready === null || (opening && !shown.length && !live)) ? (
        <div className="h-chat-wait" role="status">
          <DotMark />
          <p>{db ? t("Loading the conversation…") : t("Unlocking your encrypted data…")}</p>
          {db ? null : <small>{t("The more data, the longer it takes to open")}</small>}
        </div>
      ) : null}
      {ready && lost ? <Failed title={t("Couldn’t load this conversation.")} retry={() => setReads((n) => n + 1)} /> : null}
      {ready && empty ? <Empty deps={deps} fill={fill} pick={pick} trust={trust} /> : null}
      <p className="visually-hidden" role="status">
        {said}
      </p>
      <div className="h-chat-msgs" ref={list}>
        {shown.map((m, i) =>
          m.role === "user" ? (
            <div className="h-msg" data-role="user" key={m.uid}>
              {find(m.blocks, "file") ? (
                <p className="h-file">
                  <FileText aria-hidden="true" />
                  <span>
                    {find(m.blocks, "file")?.name}
                    <small>{fmt.bytes(find(m.blocks, "file")?.size ?? 0)}</small>
                  </span>
                </p>
              ) : (
                <p>{textOf(m)}</p>
              )}
              {find(m.blocks, "data") ? (
                <p className="h-att">
                  <ChartColumn aria-hidden="true" />
                  <span>{find(m.blocks, "data")?.label}</span>
                </p>
              ) : null}
            </div>
          ) : (
            <AssistantMsg
              key={m.uid}
              asked={askedAt(i - 1)}
              blocks={m.blocks}
              fresh={m.uid === fresh}
              link={setLink}
              read={readLines}
              lead={leadOf(m.blocks)}
              tail={tailOf(m.blocks, m.uid)}
              {...(m === last && retry ? { retry } : {})}
              pick={m === last && !live ? pick : undefined}
            />
          ),
        )}
        {last?.role === "user" && retry ? (
          <div className="h-notice">
            <p className="h-notice-t">{t("This question wasn’t answered.")}</p>
            <Button onClick={retry}>{t("Try Again")}</Button>
          </div>
        ) : null}
        {live ? (
          <AssistantMsg
            asked={askedAt(shown.length - 1)}
            blocks={live.blocks}
            live={live}
            link={setLink}
            read={readLines}
            lead={leadOf(live.blocks)}
            tail={tailOf(live.blocks)}
            checks={(folded) => (steps.length ? <AiSteps steps={steps} started={started} folded={folded} /> : null)}
          />
        ) : null}
      </div>
      {composing && libAsk && db ? <ChatLibraryAsk deps={deps} /> : null}
      {composing ? (
        <form
          ref={form}
          className="h-compose"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          {!pinned && shown.length ? (
            <button
              type="button"
              className="h-jump"
              aria-label={t("Back to Latest")}
              onClick={() => {
                pin(true);
                toEnd(true);
              }}
            >
              <ArrowDown aria-hidden="true" />
            </button>
          ) : null}
          {elsewhere ? (
            <p className="h-compose-note">
              <span>{t("Another conversation is still being answered; ask a new question when it's done")}</span>
              <button type="button" onClick={() => deps.shell.go(`health/chat/${elsewhere}`)}>
                {t("Go there")}
              </button>
            </p>
          ) : null}
          {held && route === "new" ? (
            <p className="h-att h-compose-att">
              <FileText aria-hidden="true" />
              <span>{t("“{name}” will be read when the current answer is finished", { name: held })}</span>
              <button
                type="button"
                aria-label={t("Remove the waiting report")}
                onClick={() => {
                  deps.report.take();
                  setHeld(null);
                }}
              >
                <X aria-hidden="true" />
              </button>
            </p>
          ) : null}
          {attached ? (
            <p className="h-att h-compose-att">
              <ChartColumn aria-hidden="true" />
              <span>{attached.label}</span>
              <button type="button" aria-label={t("Remove the attached data")} onClick={() => setAttached(null)}>
                <X aria-hidden="true" />
              </button>
            </p>
          ) : null}
          <div className="h-compose-box">
            <input ref={fileIn} type="file" accept="image/*,application/pdf" hidden onChange={picked} />
            <button
              type="button"
              className="h-tool h-tool-up"
              title={t("Upload a report or image, or take a photo")}
              disabled={!!run?.live || opening}
              onClick={pick}
            >
              <ArrowUpFromLine aria-hidden="true" />
              <span>{t("Upload report")}</span>
            </button>
            <div className="h-grow" data-text={`${draft} `}>
              <textarea
                ref={box}
                value={draft}
                rows={1}
                maxLength={4000}
                placeholder={hint}
                aria-label={t("Type a question")}
                onFocus={() => setTouched(true)}
                onCompositionStart={() => setTouched(true)}
                onChange={(e) => {
                  setTouched(true);
                  setDraft(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  if (e.metaKey || e.ctrlKey || (!e.shiftKey && !touchKeys())) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
            </div>
            <div className="h-compose-bar">
              {live ? (
                <button type="button" className="h-send" data-stop="" aria-label={t("Stop")} onClick={() => deps.chat.stop()}>
                  <Square aria-hidden="true" />
                </button>
              ) : (
                <button type="submit" className="h-send" aria-label={t("Send")} disabled={!draft.trim() || opening || !!elsewhere}>
                  <ArrowUp aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </form>
      ) : null}
      <div ref={end} className="h-chat-end" />
      <Confirm
        open={!!link}
        onOpenChange={(o) => !o && setLink(null)}
        title={t("Open this link?")}
        description={link ?? ""}
        cancelLabel={t("Cancel")}
        actionLabel={t("Open")}
        onAction={() => {
          if (link) window.open(link, "_blank", "noopener,noreferrer");
          setLink(null);
        }}
      />
    </section>
  );
}
