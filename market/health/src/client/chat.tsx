import { domain, fmt, lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleCheck,
  CircleMinus,
  FileText,
  FileUp,
  History,
  LoaderCircle,
  MessageCircleQuestion,
  Paperclip,
  PencilLine,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  SquarePen,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AiSteps } from "./ai-steps.tsx";
import { failLabel } from "./ai-trust.tsx";
import { type Block, CITE, historyOf, type Live, runTurn } from "./chat-flow.ts";
import { hintAt } from "./chat-hint.ts";
import { cardRows, reportPrompt } from "./chat-report.ts";
import type { ReviewItem } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import type { AiFailCode } from "./lib/ai/protocol.ts";
import { type Inline, type Node, render } from "./lib/ai/render.ts";
import { splitStable, tailView } from "./lib/ai/stream-md.ts";
import type { Cite } from "./lib/ai/tools.ts";
import type { ReportLines } from "./lib/health/db/ai-query.ts";
import { type ChatSession, keptOnly } from "./lib/health/db/chat.ts";
import type { OcrCandidates } from "./lib/health/db/ocr.ts";
import { uuidv7 } from "./lib/health/uuidv7.ts";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { readReport, renamePending, saveReport } from "./ocr-flow.ts";
import { failText, unnamedText } from "./ocr-import.tsx";
import { autoSave } from "./ocr-review-form.ts";
import { Confirm, TopBar, useLive, useSheetHost } from "./parts.tsx";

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
    ? t("查询指标")
    : n === "search_reports"
      ? t("搜索报告")
      : n === "read_report"
        ? t("阅读报告")
        : n === "list_reports"
          ? t("列出报告")
          : n === "propose_records"
            ? t("准备记录")
            : n;

const keyed = <T,>(list: readonly T[]): [string, T][] => list.map((v, i) => [String(i), v]);

const sourceName = (name: string) => (name === "OCR" ? t("拍照识别") : name);

type ReadLines = (a: { import: string; from: number; count: number }) => Promise<ReportLines | null>;

const QUOTED_LINES = 12;

const MIN_MS = 60_000;

const citeDay = (at: number, tz?: number): string => {
  if (!Number.isFinite(at) || at < 1) return "";
  if (tz === undefined || !Number.isFinite(tz)) return fmt.date(at, "long");
  return fmt.dateTime(at + tz * MIN_MS, { dateStyle: "long", timeZone: "UTC" });
};

type Quoted = { s: "reading" } | { s: "read"; lines: string[] } | { s: "gone" } | { s: "failed" };

function CiteCard({ c, read }: { c: Cite; read: ReadLines }) {
  const [quoted, setQuoted] = useState<Quoted>({ s: "reading" });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (c.kind !== "report" || tries < 0) return;
    let on = true;
    setQuoted({ s: "reading" });
    const count = Math.min(QUOTED_LINES, c.lines[1] - c.lines[0] + 1);
    read({ import: c.import, from: c.lines[0], count })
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
  const more = c.lines[1] - c.lines[0] + 1 - QUOTED_LINES;
  const date = citeDay(c.at);
  return (
    <>
      <p className="h-cite-name">{date ? t("{date}的报告", { date }) : t("没有识别到日期的报告")}</p>
      <p className="h-cite-meta">{sourceName(c.name)}</p>
      {quoted.s === "reading" ? (
        <p className="h-cite-meta">{t("正在读取原文…")}</p>
      ) : quoted.s === "gone" ? (
        <p className="h-cite-meta">{t("这份报告已不在你的记录里。")}</p>
      ) : quoted.s === "failed" ? (
        <p className="h-cite-meta">
          {t("暂时读不到原文。")}{" "}
          <button type="button" className="h-cite-retry" onClick={() => setTries((n) => n + 1)}>
            {t("重试")}
          </button>
        </p>
      ) : (
        <blockquote className="h-cite-quote">
          {quoted.lines.join("\n")}
          {more > 0 ? <small>{t("还有 {n} 行", { n: more })}</small> : null}
        </blockquote>
      )}
    </>
  );
}

interface CiteCtx {
  cites: Record<string, Cite>;
  numbers: Map<string, number>;
  read: ReadLines;
  link: (url: string) => void;
}

function CiteMark({ id, ctx }: { id: string; ctx: CiteCtx }) {
  const c = ctx.cites[id];
  const n = ctx.numbers.get(id) ?? 0;
  const host = useSheetHost();
  if (!c) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="h-cite" aria-label={t("来源 {n}", { n })}>
          {n}
        </button>
      </PopoverTrigger>
      <PopoverContent className="h-cite-pop" side="top" align="center" collisionPadding={12} container={host}>
        <CiteCard c={c} read={ctx.read} />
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
  read: ReadLines;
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
            return n.k === "ol" ? <ol key={k}>{items}</ol> : <ul key={k}>{items}</ul>;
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
          ? t("{tool} {n} 条", { tool, n: s.rows })
          : t("{tool} {k} 次，共 {n} 条", { tool, k: s.runs, n: s.rows });
      const bad = s.failed ? t("{tool} {k} 次未成功", { tool, k: s.failed }) : "";
      return [did, bad].filter(Boolean).join(t("、"));
    })
    .join(t("、"));
}

function DoneSeal({ blocks }: { blocks: readonly Block[] }) {
  const verify = find(blocks, "verify");
  if (verify?.status !== "ok") return null;
  const did = activity(blocks);
  return (
    <p className="h-seal-done">
      <ShieldCheck aria-hidden="true" />
      <span>{t("已验证，{n} 次加密调用", { n: verify.receipts.length })}</span>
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

const flagWord = (f: string | undefined): string | null => (f === "H" ? t("偏高") : f === "L" ? t("偏低") : f ? f : null);

function ReportCard({ block }: { block: Of<"report"> }) {
  const [all, setAll] = useState(false);
  const rows = cardRows(block.got);
  const LIMIT = 5;
  const shown = all ? rows : rows.slice(0, LIMIT);
  const count = block.kept?.items ?? rows.length;
  const high = block.kept?.flagged ?? rows.filter((r) => r.flag).length;
  const check = rows.filter((r) => r.unverified).length;
  const d = block.got.day;
  return (
    <section className="h-rep" aria-label={t("检测报告")}>
      <header className="h-rep-h">
        <span className="h-rep-ico">
          <FileText aria-hidden="true" />
        </span>
        <span>
          <strong>{block.name}</strong>
          <small>
            {d ? fmt.date(new Date(d.y, d.m - 1, d.d).getTime(), "long") : t("没有识别到日期")}
            {"，"}
            {t("{n} 项结果", { n: count })}
          </small>
        </span>
      </header>
      {high || check || (block.scan && !block.kept) ? (
        <p className="h-rep-tags">
          {high ? <span data-k="flag">{t("{n} 项超出范围", { n: high })}</span> : null}
          {check ? <span data-k="check">{t("{n} 项需要对照原件", { n: check })}</span> : null}
          {block.scan && !block.kept ? <span data-k="check">{t("从照片或扫描件读出，请对照原件核对")}</span> : null}
        </p>
      ) : null}
      {block.kept ? null : (
        <ul className="h-rep-rows">
          {keyed(shown).map(([k, r]) => (
            <li key={k} data-flag={r.flag ? "" : undefined} data-check={r.unverified ? "" : undefined}>
              <span className="h-rep-n">{r.name}</span>
              <span className="h-rep-v">
                {r.cmp ?? ""}
                {typeof r.v === "number" ? fmt.number(r.v, { maximumFractionDigits: 4 }) : r.v}
                {r.unit ? <small>{r.unit}</small> : null}
              </span>
              {flagWord(r.flag) ? <span className="h-rep-f">{flagWord(r.flag)}</span> : null}
              {r.ref ? <small className="h-rep-ref">{t("参考 {ref}", { ref: r.ref })}</small> : null}
              {r.unverified ? <small className="h-rep-chk">{t("原文里没找到这个结果，请对照原件核对")}</small> : null}
            </li>
          ))}
        </ul>
      )}
      {rows.length > LIMIT ? (
        <button type="button" className="h-rep-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? t("收起") : t("显示全部 {n} 项", { n: rows.length })}
          <ChevronDown aria-hidden="true" />
        </button>
      ) : null}
    </section>
  );
}

function RecordsCard({ block }: { block: Of<"records"> }) {
  return (
    <section className="h-rep" aria-label={t("要记录的数据")}>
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

function useStreamed(text: string, cites: ReadonlyMap<string, Cite> | undefined): { nodes: Node[]; cites: Record<string, Cite> } {
  const size = cites?.size ?? 0;
  const ids = useMemo(() => new Set(size && cites ? cites.keys() : []), [cites, size]);
  const { stable, tail } = splitStable(text);
  const done = useMemo(() => render(stable, ids), [stable, ids]);
  const drawn = [...done, ...render(tailView(tail), ids)];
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
}: {
  blocks: Block[];
  live?: Live;
  fresh?: boolean;
  link: (url: string) => void;
  read: ReadLines;
  checks?: (folded: boolean) => ReactNode;
  lead?: ReactNode;
  tail?: ReactNode;
  retry?: () => void;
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
  const streamed = useStreamed(paced, live?.cites);
  const said = !!(text || live?.streaming);
  return (
    <article className="h-msg" data-role="assistant" data-fresh={fresh ? "" : undefined} aria-busy={!!live}>
      {lead}
      {reasoning || live?.thinking ? (
        <details className="h-think">
          <summary>{t("思考过程")}</summary>
          <p>{live?.thinking || reasoning}</p>
        </details>
      ) : null}
      {notices.map((n) => (
        <p key={n.text} className="h-said">
          {n.text}
        </p>
      ))}
      {text ? (
        <Answer nodes={render(text, new Set(Object.keys(cites)))} cites={cites} link={link} read={read} />
      ) : streamed.nodes.length ? (
        <Answer nodes={streamed.nodes} cites={streamed.cites} link={link} read={read} live />
      ) : null}
      {live && (pending || activity(blocks)) ? (
        <p className="h-did">
          {pending ? <LoaderCircle className="h-turn" aria-hidden="true" /> : <Search aria-hidden="true" />}
          {pending ? t("正在{tool}…", { tool: toolName(pending) }) : activity(blocks)}
        </p>
      ) : null}
      {live && checks ? checks(said) : null}
      {err ? (
        <div className="h-oops" role="alert">
          <p>{failLabel(err.code as AiFailCode)}</p>
          {err.detail ? (
            <details className="h-oops-more">
              <summary>{t("技术细节")}</summary>
              <pre>{err.detail}</pre>
            </details>
          ) : null}
          {retry ? (
            <Button variant="ghost" onClick={retry}>
              <RotateCcw aria-hidden="true" />
              {t("重试")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {end?.reason === "budget" ? <p className="h-said">{t("这一轮调用次数已到上限，请把问题问得更具体一些")}</p> : null}
      {end?.reason === "cancelled" ? <p className="h-said">{t("已停止")}</p> : null}
      {tail}
      {live ? null : <DoneSeal blocks={blocks} />}
    </article>
  );
}

function Empty({ fill, pick, trust }: { fill: (s: string) => void; pick: () => void; trust: () => void }) {
  return (
    <div className="h-hello">
      <h2>{t("帮你理解你的身体数据")}</h2>
      <p className="h-help">{t("回答来自你的记录，不能代替医生。")}</p>
      <ul className="h-hello-list">
        <li>
          <button type="button" onClick={() => fill(t("我最近的血糖怎么样？"))}>
            <MessageCircleQuestion aria-hidden="true" />
            <span>{t("我最近的血糖怎么样？")}</span>
          </button>
        </li>
        <li>
          <button type="button" onClick={() => fill(t("记一下今天的体重 "))}>
            <PencilLine aria-hidden="true" />
            <span>{t("记一下今天的体重")}</span>
          </button>
        </li>
        <li>
          <button type="button" onClick={pick}>
            <FileText aria-hidden="true" />
            <span>{t("解读一份化验单或体检报告")}</span>
          </button>
        </li>
      </ul>
      <button type="button" className="h-hello-trust" onClick={trust}>
        <ShieldCheck aria-hidden="true" />
        {t("端到端加密，你的数据不会被任何第三方收集（参见数据隐私）。")}
      </button>
    </div>
  );
}

const hintLines = (): string[] => [t("我的体重降低了 1kg，帮我记录下来。"), t("我最近的血糖情况如何？"), t("请你帮我解读下这份化验单。")];

const touchKeys = (): boolean => window.matchMedia?.("(pointer: coarse)").matches ?? false;

function useHint(on: boolean): string {
  const still = t("问问你的记录");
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

function SessionList({ deps, db, go }: { deps: Deps; db: boolean; go: (sid: string | null) => void }) {
  const [list, setList] = useState<ChatSession[] | null>(null);
  const [drop, setDrop] = useState<ChatSession | null>(null);
  const [wipe, setWipe] = useState(0);
  const load = useCallback(() => void deps.db.rpc.chatSessions().then(setList, () => setList([])), [deps]);
  useEffect(() => {
    if (db) load();
  }, [db, load]);
  if (!list) return <p className="h-note">{t("正在打开…")}</p>;
  return (
    <>
      {list.length ? (
        <ul className="h-chat-list">
          {list.map((s) => (
            <li key={s.session_uid}>
              <button type="button" className="h-chat-item" onClick={() => go(s.session_uid)}>
                <span>{s.title || t("（无标题）")}</span>
                <small>{t("{n} 条消息", { n: s.count })}</small>
              </button>
              <Button variant="ghost" onClick={() => setDrop(s)}>
                {t("删除")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="h-help">{t("还没有对话")}</p>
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
          {t("删除全部对话")}
        </Button>
      ) : null}
      <Confirm
        open={wipe > 0}
        onOpenChange={(o) => !o && setWipe(0)}
        title={t("删除全部 {n} 个对话？", { n: wipe || 1 })}
        description={t("这台设备上的所有对话都会删除，同步后其他设备上的也会删除，不能恢复。")}
        cancelLabel={t("取消")}
        actionLabel={t("全部删除")}
        danger
        onAction={() => {
          setWipe(0);
          void deps.db.rpc
            .chatSessions()
            .then(async (now) => {
              deps.chat.stop();
              for (const s of now) deps.chat.drop(s.session_uid);
              await deps.db.rpc.chatEraseAll();
              load();
            })
            .catch(() => {
              deps.shell.toast(t("删除失败"), true);
              load();
            });
        }}
      />
      <Confirm
        open={!!drop}
        onOpenChange={(o) => !o && setDrop(null)}
        title={t("删除这个对话？")}
        description={t("对话会从这台设备和同步的其他设备上删除，不能恢复。")}
        cancelLabel={t("取消")}
        actionLabel={t("删除")}
        danger
        onAction={() => {
          const s = drop;
          setDrop(null);
          if (!s) return;
          deps.chat.drop(s.session_uid);
          void deps.db.rpc.chatErase({ session: s.session_uid }).then(load);
        }}
      />
    </>
  );
}

const textOf = (m: Msg): string => find(m.blocks, "text")?.text ?? "";

const quiet = (m: Msg): boolean => m.blocks.length > 0 && m.blocks.every((b) => b.type === "report_done" || b.type === "records_done");

const isOcr = (c: ReviewItem["candidates"] | undefined): c is OcrCandidates => c?.kind === "ocr";

const RESUME_MS = 12 * 3600_000;
const msOf = (uid: string): number => Number.parseInt(uid.slice(0, 8) + uid.slice(9, 13), 16);
const NEAR = 24;

/** The AI health assistant: a conversation over the person's own records, through the verified channel. */

export function Chat({ deps, sub, db, changed }: { deps: Deps; sub: string; db: boolean; changed?: () => void }) {
  const route = sub.startsWith("chat/") ? sub.slice(5) : "";
  const listing = route === "list";
  const [done, setDone] = useState<string | null>(null);
  const opening = !listing && done !== route;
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
  const readLines = useCallback<ReadLines>((a) => deps.db.rpc.aiReadReport(a), [deps]);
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
  const empty = !opening && !shown.length && !live;
  const composing = !!ready && !(opening && !shown.length && !live);
  const hinting = empty && !touched && !draft;
  const hint = useHint(hinting);
  const scroller = useCallback((): Element | null => page.current?.closest(".h-shell") ?? document.scrollingElement, []);
  const toEnd = useCallback(
    (smooth = false) => {
      const el = scroller();
      if (!el) return;
      if (smooth) el.scrollTo?.({ top: el.scrollHeight, behavior: "smooth" });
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
    if (!db || listing) return;
    const n = ++asked.current;
    const target = async (): Promise<string | null> => {
      if (route === "new") return null;
      if (route) return route;
      const [last, fresh] = await Promise.all([
        deps.db.rpc.chatSessions().then(
          (l) => l[0],
          () => undefined,
        ),
        deps.chatNew.at().catch(() => 0),
      ]);
      const used = last ? msOf(last.last) : 0;
      return last && deps.now() - used < RESUME_MS && used > fresh ? last.session_uid : null;
    };
    void target().then((want) => {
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
        if (rows) setMsgs(rows);
        else mine.current = null;
        setDone(latest.current);
      };
      void deps.db.rpc.chatRead({ session: want }).then(
        (rows) => settle(rows.map((r) => ({ uid: r.uid, role: r.role, blocks: parse(r.blocks) }))),
        () => settle(null),
      );
    });
  }, [deps, db, route, listing, pin]);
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

  const begin = async (user: Msg): Promise<{ session: string; before: Msg[] } | null> => {
    const session = sid ?? uuidv7();
    const from = latest.current;
    try {
      await deps.db.rpc.chatAdd({ session_uid: session, uid: user.uid, role: "user", blocks: JSON.stringify(user.blocks) });
    } catch {
      deps.shell.toast(t("保存失败"), true);
      return null;
    }
    const before = msgs;
    if (!alive.current || latest.current !== from) return { session, before };
    pin(true);
    setMsgs([...before, user]);
    if (!sid) {
      mine.current = session;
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
    if (!kept && !ctl?.signal.aborted) deps.shell.toast(t("没能存到这台设备上，刷新后会消失"), true);
    if (ctl) deps.chat.end(ctl, { uid: answer.uid, blocks });
    else if (here(session)) setMsgs((m) => (m.some((x) => x.uid === answer.uid) ? m : [...m, answer]));
    return kept;
  };
  const turnDeps = () => ({ ai: deps.ai, db: deps.db.rpc, now: deps.now, lang: lang() });
  const ask = async (session: string, before: Msg[], q: string) => {
    const ctl = deps.chat.start(session);
    if (!ctl) return;
    const blocks = await runTurn(
      turnDeps(),
      historyOf(before),
      q,
      (l) => deps.chat.live(ctl, l),
      ctl.signal,
      (s) => deps.chat.step(ctl, s),
    );
    await reply(session, blocks, ctl);
  };

  const send = async () => {
    const q = draft.trim();
    if (!q || run?.live || opening) return;
    const at = await begin({ uid: uuidv7(), role: "user", blocks: [{ type: "text", text: q }] });
    if (!at) return;
    setDraft("");
    await ask(at.session, at.before, q);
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
  const question = msgs.findLast((m) => m.role === "user");
  const retry =
    sid && !run?.live && last?.role === "assistant" && find(last.blocks, "error") && question && !find(question.blocks, "file")
      ? () => void ask(sid, msgs.slice(0, msgs.indexOf(question)), textOf(question))
      : undefined;

  const attach = async (file: File) => {
    if (run?.live || opening) return;
    const at = await begin({
      uid: uuidv7(),
      role: "user",
      blocks: [
        { type: "file", name: file.name, size: file.size },
        { type: "text", text: t("上传了「{name}」", { name: file.name }) },
      ],
    });
    if (!at) return;
    const ctl = deps.chat.start(at.session);
    if (!ctl) return;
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
      () => {},
      { again: true },
    );
    if (!r.ok) {
      const why = r.code === "empty" ? t("这份文件里没有找到检测结果。") : failText(r.code, r.ai) || t("已停止");
      return reply(at.session, [{ type: "notice", text: why }], ctl);
    }
    const scan = r.input.pages.some((p) => "img" in p);
    const card: Block = { type: "report", name: file.name, sha: r.input.sha, scan, got: r.got };
    const before: Block[] = r.seen ? [{ type: "notice", text: t("这份报告之前上传过，这次照样读一遍；保存时不会重复记录。") }] : [];
    deps.chat.again(ctl, [card, ...before]);
    const blocks = await runTurn(
      turnDeps(),
      historyOf(at.before),
      reportPrompt(file.name, r.got, scan),
      (l) => deps.chat.live(ctl, { ...l, blocks: [card, ...before, ...l.blocks] }),
      ctl.signal,
      (s) => deps.chat.step(ctl, s),
      { kind: "report", scan },
    );
    const cut: Block[] =
      r.input.total > r.input.pages.length
        ? [
            {
              type: "notice",
              text: t("这份文件共 {total} 页，只读了前 {n} 页；后面的页请分开上传。", { total: r.input.total, n: r.input.pages.length }),
            },
          ]
        : [];
    await reply(at.session, [card, ...before, ...cut, ...blocks], ctl);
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
    if (run?.live || opening) return deps.shell.toast(t("等这次回答完，再上传下一份"), true);
    const files = [...e.dataTransfer.files];
    const f = files.find((x) => /^image\//.test(x.type) || x.type === "application/pdf");
    if (!f) return deps.shell.toast(t("只支持图片和 PDF"), true);
    if (files.length > 1) deps.shell.toast(t("一次读一份报告，先读「{name}」", { name: f.name }));
    void attach(f);
  };
  useEffect(() => {
    if (route !== "new" || opening || !db || ready !== true) return;
    const file = deps.report.take();
    if (!file) return;
    if (run?.live) deps.shell.toast(t("等这次回答完，再上传下一份"), true);
    else void attach(file);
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
  const keepMatched = async (importId: number): Promise<{ saved: number; left: number }> => {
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
      return { saved: res.written, left: plan.left };
    } catch {
      deps.shell.toast(t("没能直接保存对上的几项，整份报告留在待确认"), true);
      return { saved: 0, left: c.items.length };
    }
  };
  const keepAll = async (ids: readonly number[]): Promise<{ saved: number; left: number }> => {
    let saved = 0;
    let left = 0;
    for (const id of ids) {
      const r = await keepMatched(id).catch(() => ({ saved: 0, left: 1 }));
      saved += r.saved;
      left += r.left;
    }
    return { saved, left };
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
      const { saved, left } = await keepAll(r.ok ? [r.importId] : (again?.ids ?? []));
      const earlier =
        (r.ok && !saved && !left) || (!r.ok && !again?.ids.length && (await deps.db.rpc.blobKept({ sha: b.sha }).catch(() => false)));
      done = {
        type: "report_done",
        sha: b.sha,
        of,
        saved: true,
        ...(r.ok ? { items: r.items, matched: r.matched } : {}),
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
      deps.shell.toast(t("保存失败"), true);
    }
  };
  const leadOf = (blocks: readonly Block[]): ReactNode => {
    const rep = find(blocks, "report");
    return rep ? <ReportCard block={rep} /> : null;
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
                ? `${t("已保存 {n} 条记录。", { n: s.written ?? 0 })}${s.rejected ? ` ${t("{n} 条没有通过检查，没有保存。", { n: s.rejected })}` : ""}`
                : t("没有保存这些数据。")
            }
          />,
        );
      else if (!s && uid !== undefined)
        out.push(
          <Decide
            key="rec-d"
            ask={t("确认无误就保存，保存后会出现在你的记录里。")}
            yes={t("保存 {n} 条", { n: rec.items.length })}
            no={t("不保存")}
            busy={!!live}
            onYes={() => keep(rec, true)}
            onNo={() => keep(rec, false)}
          />,
        );
    }
    if (rep) {
      const s = decisionOf(rep, uid);
      if (s && uid !== undefined && decidedHere.has(uid))
        out.push(
          <Settled
            key="rep-s"
            ok={s.saved}
            text={
              !s.saved
                ? t("没有保存这份报告。")
                : s.confirmed && s.pending
                  ? t("已保存对上指标的 {n} 项到你的记录；另外 {m} 项放进待确认，由你确认。", { n: s.confirmed, m: s.pending })
                  : s.confirmed
                    ? t("每项都对上了指标，已保存 {n} 项到你的记录。", { n: s.confirmed })
                    : s.earlier
                      ? t("这份报告之前已经存进你的记录了。")
                      : t("已放进待确认，逐项确认后才进入你的记录。")
            }
            action={
              s.saved && (!s.confirmed || s.pending) && !s.earlier ? (
                <Button variant="ghost" onClick={review}>
                  {t("去确认")}
                </Button>
              ) : undefined
            }
          />,
        );
      else if (!s && uid !== undefined)
        out.push(
          <Decide
            key="rep-d"
            ask={t("要把这份报告的 {n} 项结果存进你的记录吗？对上指标的直接保存；对不上的放进待确认，由你确认。", {
              n: rep.got.items.length,
            })}
            yes={t("保存到我的记录")}
            no={t("不保存")}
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
      <Button variant="ghost" aria-label={t("历史对话")} onClick={() => deps.shell.go("health/chat/list")}>
        <History />
      </Button>
      <Button
        variant="ghost"
        aria-label={t("新对话")}
        disabled={!msgs.length}
        onClick={() => {
          void deps.chatNew.mark().catch(() => {});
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
        <TopBar title={t("历史对话")} back="page" onBack={() => deps.shell.go(sid ? `health/chat/${sid}` : "health/chat/new")} />
        <SessionList deps={deps} db={db} go={(s) => deps.shell.go(s ? `health/chat/${s}` : "health/chat/new")} />
      </div>
    );

  return (
    <section
      className="h-page h-chat"
      aria-label={t("AI 健康助理")}
      ref={page}
      onWheel={(e) => away(e.deltaY < 0)}
      onTouchMove={() => away(true)}
      data-empty={empty ? "" : undefined}
      onDragEnter={over}
      onDragOver={over}
      onDragLeave={left}
      onDrop={dropped}
    >
      <TopBar title={t("AI 健康助理")} right={right} />
      {dragging ? (
        <div className="h-drop" aria-hidden="true">
          <FileUp />
          <p>{run?.live || opening ? t("等这次回答完，再上传下一份") : t("松开，读这份报告")}</p>
          <small>{t("图片或 PDF")}</small>
        </div>
      ) : null}
      {ready === false ? (
        <section className="h-card">
          <h2>{t("先设置隐私 AI")}</h2>
          <p className="h-help">{t("AI 健康助理需要先在设置里填好 Phala API key。")}</p>
          <div className="h-actions">
            <Button variant="primary" onClick={() => deps.shell.go("health/ai")}>
              {t("去设置")}
            </Button>
          </div>
        </section>
      ) : null}
      {ready !== false && (!db || ready === null || (opening && !shown.length && !live)) ? (
        <div className="h-chat-wait" role="status">
          <span className="h-spin" aria-hidden="true" />
          <p>{db ? t("正在载入对话…") : t("正在解锁你的加密数据…")}</p>
          {db ? null : <small>{t("数据越多，打开得越久")}</small>}
        </div>
      ) : null}
      {ready && empty ? <Empty fill={fill} pick={pick} trust={trust} /> : null}
      <div className="h-chat-msgs" ref={list}>
        {shown.map((m) =>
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
            </div>
          ) : (
            <AssistantMsg
              key={m.uid}
              blocks={m.blocks}
              fresh={m.uid === fresh}
              link={setLink}
              read={readLines}
              lead={leadOf(m.blocks)}
              tail={tailOf(m.blocks, m.uid)}
              {...(m === last && retry ? { retry } : {})}
            />
          ),
        )}
        {live ? (
          <AssistantMsg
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
              aria-label={t("回到最新")}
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
              <span>{t("另一个对话还在回答，答完才能问新问题")}</span>
              <button type="button" onClick={() => deps.shell.go(`health/chat/${elsewhere}`)}>
                {t("去看看")}
              </button>
            </p>
          ) : null}
          <div className="h-compose-box">
            <div className="h-grow" data-text={`${draft} `}>
              <textarea
                ref={box}
                value={draft}
                rows={1}
                maxLength={4000}
                placeholder={hint}
                aria-label={t("输入问题")}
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
              <input ref={fileIn} type="file" accept="image/*,application/pdf" hidden onChange={picked} />
              <button type="button" className="h-tool" aria-label={t("上传报告、图片或拍照")} disabled={!!run?.live} onClick={pick}>
                <Paperclip aria-hidden="true" />
              </button>
              {live ? (
                <button type="button" className="h-send" data-stop="" aria-label={t("停止")} onClick={() => deps.chat.stop()}>
                  <Square aria-hidden="true" />
                </button>
              ) : (
                <button type="submit" className="h-send" aria-label={t("发送")} disabled={!draft.trim() || opening || !!elsewhere}>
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
        title={t("打开这个链接？")}
        description={link ?? ""}
        cancelLabel={t("取消")}
        actionLabel={t("打开")}
        onAction={() => {
          if (link) window.open(link, "_blank", "noopener,noreferrer");
          setLink(null);
        }}
      />
    </section>
  );
}
