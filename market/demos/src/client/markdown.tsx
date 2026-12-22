import { Icon } from "@pol/ui-kit/figures";
import { Menu } from "@pol/ui-kit/menu";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import type { DemosRichBlockNode, DemosRichInlineNode } from "../model.ts";
import type { DemosWebCitation } from "../turns.ts";
import { type MentionEntityMap, renderTextWithMentions } from "./mention-capsule.tsx";
import { downloadMessageFile, tableCsv, tableHtml, tableText } from "./message-export.ts";
import { copyToClipboardSafe, type DemosTranslator } from "./shared.ts";
import "./message.css";

interface MarkdownProps {
  readonly manuscript?:
    | {
        readonly title: string;
        readonly figure: (page: number, caption: string) => ReactNode;
      }
    | undefined;
  readonly text: string;
  readonly citations?: readonly DemosWebCitation[];
  readonly entities?: MentionEntityMap | undefined;
  readonly streaming?: boolean;
  readonly onNavigate?: ((href: string) => void) | undefined;
  readonly t?: DemosTranslator;
}

interface KeyedItem<T> {
  readonly id: string;
  readonly value: T;
  readonly order: number;
}

function toKeyedList<T>(items: readonly T[], prefix: string): readonly KeyedItem<T>[] {
  const out: KeyedItem<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item !== undefined) {
      out.push({ id: `${prefix}-${i}`, value: item, order: i });
    }
  }
  return out;
}

type MdBlock =
  | {
      readonly id: string;
      readonly kind: "slide";
      readonly page: number;
      readonly caption: string;
    }
  | {
      readonly id: string;
      readonly kind: "heading";
      readonly level: 2 | 3 | 4;
      readonly text: string;
    }
  | {
      readonly id: string;
      readonly kind: "paragraph";
      readonly lines: readonly KeyedItem<string>[];
    }
  | {
      readonly id: string;
      readonly kind: "code";
      readonly lang: string;
      readonly code: string;
    }
  | {
      readonly id: string;
      readonly kind: "ul";
      readonly items: readonly KeyedItem<string>[];
    }
  | {
      readonly id: string;
      readonly kind: "ol";
      readonly items: readonly KeyedItem<string>[];
    }
  | {
      readonly id: string;
      readonly kind: "quote";
      readonly lines: readonly KeyedItem<string>[];
    }
  | {
      readonly id: string;
      readonly kind: "table";
      readonly source: string;
      readonly headers: readonly KeyedItem<string>[];
      readonly rows: readonly KeyedItem<readonly KeyedItem<string>[]>[];
    }
  | { readonly id: string; readonly kind: "hr" };

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
  return cells.length >= 1 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replaceAll("\\|", "|"));
}

const slideLine = /^!\[(.*)\]\(slide:(\d+)\)$/;
const cue = /^\[\d{1,3}(?::\d{2}){1,2}\]\s+/;
const chapter = /\s+@\d{1,3}(?::\d{2}){1,2}(?:\s+#\d+)?$/;

function parseMarkdownBlocks(raw: string, title?: string): readonly MdBlock[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const anchored =
    title !== undefined &&
    lines.some((row) => {
      const line = row.trim();
      return slideLine.test(line) || (line.startsWith("## ") && chapter.test(line));
    });
  const prose = (line: string) => (anchored ? line.replace(cue, "") : line);
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    const blockId = `b-${blocks.length}`;

    if (trimmed === "") {
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})\s*([^\s`]*)[^\n]*$/.exec(trimmed);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "";
      const lang = (fenceMatch[2] ?? "").slice(0, 40);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        const close = cur.trim();
        if (close.startsWith(fence) && /^(`+|~+)$/.test(close)) {
          i += 1;
          break;
        }
        codeLines.push(cur);
        i += 1;
      }
      blocks.push({ id: blockId, kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      blocks.push({ id: blockId, kind: "hr" });
      i += 1;
      continue;
    }

    const figure = anchored && slideLine.exec(trimmed);
    if (figure) {
      blocks.push({ id: blockId, kind: "slide", page: Number(figure[2]), caption: prose(figure[1] ?? "") });
      i += 1;
      continue;
    }
    if (anchored && title !== undefined && blocks.length === 0 && trimmed === `# ${title.trim()}`) {
      i += 1;
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const hashes = (headingMatch[1] ?? "##").length;
      const level: 2 | 3 | 4 = hashes <= 2 ? 2 : hashes === 3 ? 3 : 4;
      const label = (headingMatch[2] ?? "").trim();
      blocks.push({ id: blockId, kind: "heading", level, text: anchored && hashes === 2 ? label.replace(chapter, "") : label });
      i += 1;
      continue;
    }

    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1] ?? "")) {
      const start = i;
      const headers = toKeyedList(splitTableCells(line), `${blockId}-th`);
      i += 2;
      const rows: KeyedItem<readonly KeyedItem<string>[]>[] = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        const rowOrder = rows.length;
        const rowId = `${blockId}-tr-${rowOrder}`;
        rows.push({
          id: rowId,
          order: rowOrder,
          value: toKeyedList(splitTableCells(rowLine), `${rowId}-td`),
        });
        i += 1;
      }
      blocks.push({ id: blockId, kind: "table", headers, rows, source: lines.slice(start, i).join("\n") });
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const ql = (lines[i] ?? "").trim();
        if (!/^>\s?/.test(ql)) break;
        quoteLines.push(prose(ql.replace(/^>\s?/, "")));
        i += 1;
      }
      blocks.push({ id: blockId, kind: "quote", lines: toKeyedList(quoteLines, `${blockId}-q`) });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const ul = (lines[i] ?? "").trim();
        const m = /^[-*+]\s+(.+)$/.exec(ul);
        if (!m) break;
        items.push(prose((m[1] ?? "").trim()));
        i += 1;
      }
      blocks.push({ id: blockId, kind: "ul", items: toKeyedList(items, `${blockId}-ul`) });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const ol = (lines[i] ?? "").trim();
        const m = /^\d+\.\s+(.+)$/.exec(ol);
        if (!m) break;
        items.push(prose((m[1] ?? "").trim()));
        i += 1;
      }
      blocks.push({ id: blockId, kind: "ol", items: toKeyedList(items, `${blockId}-ol`) });
      continue;
    }

    const paraLines: string[] = [prose(trimmed)];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? "";
      const nt = next.trim();
      if (
        nt === "" ||
        (anchored && slideLine.test(nt)) ||
        /^(`{3,}|~{3,})/.test(nt) ||
        /^#{1,6}\s+/.test(nt) ||
        /^>\s?/.test(nt) ||
        /^[-*+]\s+/.test(nt) ||
        /^\d+\.\s+/.test(nt) ||
        /^(?:---|\*\*\*|___)\s*$/.test(nt) ||
        (nt.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1] ?? ""))
      ) {
        break;
      }
      paraLines.push(prose(nt));
      i += 1;
    }
    blocks.push({ id: blockId, kind: "paragraph", lines: toKeyedList(paraLines, `${blockId}-ln`) });
  }

  return blocks;
}

function isSafeExternalUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function isSafeRelativeUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) return undefined;
  if (/[\s<>"'`]/.test(trimmed)) return undefined;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return undefined;
  }
  try {
    const parsed = new URL(trimmed, "https://pol.invalid");
    if (parsed.origin !== "https://pol.invalid" || !parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return undefined;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return undefined;
  }
}

function renderInlineMarkdown(
  raw: string,
  citationByIndex: ReadonlyMap<number, DemosWebCitation>,
  keyPrefix: string,
  allowLinks = true,
  onNavigate?: (href: string) => void,
  entities?: MentionEntityMap,
): readonly ReactNode[] {
  const out: ReactNode[] = [];
  const tokenRe =
    /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_|\[(\d{1,2})\](?!\()|<(https?:\/\/[^\s<>"]+)>|\b(https?:\/\/[^\s<>"，。；！？]+)/gi;
  let lastIdx = 0;
  let count = 0;
  const pushPlain = (plain: string): void => {
    if (!plain) return;
    if (allowLinks && entities && entities.sorted.length > 0) {
      out.push(...renderTextWithMentions(plain, entities, `${keyPrefix}-p${count++}`));
    } else {
      out.push(plain);
    }
  };

  for (const m of raw.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      pushPlain(raw.slice(lastIdx, idx));
    }
    lastIdx = idx + m[0].length;
    const key = `${keyPrefix}-${count++}`;

    if (m[1] !== undefined) {
      out.push(
        <code key={key} className="dm-md-code-inline">
          {m[1]}
        </code>,
      );
      continue;
    }
    if (m[2] !== undefined && m[3] !== undefined) {
      const safeExternal = isSafeExternalUrl(m[3]);
      if (allowLinks && safeExternal) {
        out.push(
          <a key={key} className="dm-md-link" href={safeExternal} target="_blank" rel="noreferrer">
            {renderInlineMarkdown(m[2], citationByIndex, key, false, onNavigate)}
          </a>,
        );
      } else {
        const safeInternal = allowLinks ? isSafeRelativeUrl(m[3]) : undefined;
        if (safeInternal) {
          out.push(
            <a
              key={key}
              className="dm-md-link"
              href={safeInternal}
              onClick={
                onNavigate
                  ? (ev) => {
                      if (!ev.defaultPrevented && ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey) {
                        ev.preventDefault();
                        onNavigate(safeInternal);
                      }
                    }
                  : undefined
              }
            >
              {renderInlineMarkdown(m[2], citationByIndex, key, false, onNavigate)}
            </a>,
          );
        } else {
          out.push(m[2]);
        }
      }
      continue;
    }
    if (m[4] !== undefined || m[5] !== undefined) {
      const boldBody = m[4] ?? m[5] ?? "";
      out.push(<strong key={key}>{renderInlineMarkdown(boldBody, citationByIndex, key, allowLinks, onNavigate, entities)}</strong>);
      continue;
    }
    if (m[6] !== undefined || m[7] !== undefined) {
      const italicBody = m[6] ?? m[7] ?? "";
      out.push(<em key={key}>{renderInlineMarkdown(italicBody, citationByIndex, key, allowLinks, onNavigate, entities)}</em>);
      continue;
    }
    if (m[8] !== undefined) {
      const citeNum = Number.parseInt(m[8], 10);
      const cite = citationByIndex.get(citeNum);
      if (allowLinks && cite) {
        out.push(
          <a key={key} className="dm-cite-badge" href={cite.url} target="_blank" rel="noreferrer" title={`${cite.site} · ${cite.title}`}>
            {citeNum}
          </a>,
        );
      } else {
        out.push(
          <span key={key} className="dm-cite-badge">
            {citeNum}
          </span>,
        );
      }
    }
    if (m[9] || m[10]) {
      const source = m[9] ?? m[10] ?? "";
      const bare = source.replace(/[.,;!?:）】\]]+$/u, "");
      const link = m[9] ?? (bare.endsWith(")") && !bare.includes("(") ? bare.slice(0, -1) : bare);
      const href = allowLinks && isSafeExternalUrl(link);
      out.push(
        href ? (
          <a key={key} className="dm-md-link" href={href} target="_blank" rel="noreferrer">
            {link}
          </a>
        ) : (
          link
        ),
      );
      if (link.length < source.length) out.push(source.slice(link.length));
    }
  }

  if (lastIdx < raw.length) {
    pushPlain(raw.slice(lastIdx));
  }
  return out;
}

function useCopyFeedback(t: DemosTranslator) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 2_000);
    return () => clearTimeout(timer);
  }, [status]);
  const copy = async (text: string): Promise<void> => {
    setStatus((await copyToClipboardSafe(text)) ? t("Copied") : t("Couldn’t copy."));
  };
  return { status, setStatus, copy };
}

function CodeBlock({ lang, code, t }: { readonly lang: string; readonly code: string; readonly t: DemosTranslator }): ReactNode {
  const { copy, status } = useCopyFeedback(t);
  return (
    <div className="dm-md-codeblock">
      <div className="dm-md-codehead">
        <span className="dm-md-codelang">{lang || "code"}</span>
        <button
          type="button"
          className="dm-md-copybtn"
          aria-live="polite"
          aria-label={status || t("Copy Code")}
          onClick={() => void copy(code)}
        >
          {status || t("Copy")}
        </button>
      </div>
      <pre className="dm-md-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function TableBlock({
  block,
  citations,
  entities,
  onNavigate,
  t,
}: {
  readonly block: Extract<MdBlock, { kind: "table" }>;
  readonly citations: ReadonlyMap<number, DemosWebCitation>;
  readonly entities?: MentionEntityMap | undefined;
  readonly onNavigate?: ((href: string) => void) | undefined;
  readonly t: DemosTranslator;
}): ReactNode {
  const table = useRef<HTMLTableElement>(null);
  const { copy, status, setStatus } = useCopyFeedback(t);
  const rows = () => Array.from(table.current?.rows ?? [], (row) => Array.from(row.cells, (cell) => cell.textContent ?? ""));
  const saveCsv = (): void => {
    if (!downloadMessageFile(t("Table"), tableCsv(rows()), "csv")) setStatus(t("Couldn’t download."));
  };
  return (
    <div className="dm-table-block">
      <div className="dm-md-table-wrap">
        <table className="dm-md-table" ref={table}>
          <thead>
            <tr>
              {block.headers.map((h) => (
                <th scope="col" key={h.id}>
                  {renderInlineMarkdown(h.value, citations, h.id, true, onNavigate, entities)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row) => (
              <tr key={row.id}>
                {row.value.map((cell) => (
                  <td key={cell.id}>{renderInlineMarkdown(cell.value, citations, cell.id, true, onNavigate, entities)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="dm-table-tools">
        <button type="button" aria-live="polite" onClick={() => void copy(tableText(rows()))}>
          {status || t("Copy Table")}
        </button>
        <Menu
          modal={false}
          trigger={
            <button type="button" aria-label={t("Copy Options")}>
              <Icon name="i-down" />
            </button>
          }
          items={[
            { label: t("Copy as HTML"), onSelect: () => void copy(tableHtml(rows())) },
            { label: t("Copy as Markdown"), onSelect: () => void copy(block.source) },
            { label: t("Download CSV"), onSelect: saveCsv },
          ]}
        />
      </div>
    </div>
  );
}

function sameCitations(a: readonly DemosWebCitation[] | undefined, b: readonly DemosWebCitation[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.index !== y.index || x.url !== y.url || x.title !== y.title || x.site !== y.site) return false;
  }
  return true;
}

export const Markdown = memo(
  function Markdown({
    text,
    manuscript,
    citations = [],
    entities,
    streaming = false,
    onNavigate,
    t = (key) => key,
  }: MarkdownProps): ReactNode {
    const citationByIndex = new Map(citations.map((c) => [c.index, c]));
    const blocks = parseMarkdownBlocks(text, manuscript?.title);

    return (
      <div className="dm-md" dir="auto">
        {blocks.map((block) => {
          if (block.kind === "slide") {
            return (
              <figure key={block.id} className="dm-figure">
                {manuscript?.figure(block.page, block.caption)}
                <figcaption className="dm-caption">{block.caption}</figcaption>
              </figure>
            );
          }
          if (block.kind === "hr") {
            return <hr key={block.id} className="dm-hr" />;
          }
          if (block.kind === "heading") {
            const content = renderInlineMarkdown(block.text, citationByIndex, block.id, true, onNavigate, entities);
            if (block.level === 2) {
              return (
                <h2 key={block.id} className="dm-md-h2">
                  {content}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={block.id} className="dm-md-h3">
                  {content}
                </h3>
              );
            }
            return (
              <h4 key={block.id} className="dm-md-h4">
                {content}
              </h4>
            );
          }
          if (block.kind === "code") {
            return <CodeBlock key={block.id} lang={block.lang} code={block.code} t={t} />;
          }
          if (block.kind === "quote") {
            return (
              <blockquote key={block.id} className="dm-md-quote">
                {block.lines.map((line) => (
                  <p key={line.id}>{renderInlineMarkdown(line.value, citationByIndex, line.id, true, onNavigate, entities)}</p>
                ))}
              </blockquote>
            );
          }
          if (block.kind === "ul") {
            return (
              <ul key={block.id} className="dm-md-list">
                {block.items.map((it) => {
                  const task = /^\[([ xX])\]\s+(.+)$/.exec(it.value);
                  if (!task)
                    return <li key={it.id}>{renderInlineMarkdown(it.value, citationByIndex, it.id, true, onNavigate, entities)}</li>;
                  return (
                    <li key={it.id} className="dm-task-row">
                      <label>
                        <input type="checkbox" checked={task[1] !== " "} disabled />
                        <span>{renderInlineMarkdown(task[2] ?? "", citationByIndex, it.id, true, onNavigate, entities)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            );
          }
          if (block.kind === "ol") {
            return (
              <ol key={block.id} className="dm-md-list">
                {block.items.map((it) => (
                  <li key={it.id}>{renderInlineMarkdown(it.value, citationByIndex, it.id, true, onNavigate, entities)}</li>
                ))}
              </ol>
            );
          }
          if (block.kind === "table") {
            return (
              <TableBlock key={block.id} block={block} citations={citationByIndex} entities={entities} onNavigate={onNavigate} t={t} />
            );
          }
          return (
            <p key={block.id} className="dm-md-p">
              {block.lines.map((ln) => (
                <span key={ln.id}>
                  {ln.order > 0 ? <br /> : null}
                  {renderInlineMarkdown(ln.value, citationByIndex, ln.id, true, onNavigate, entities)}
                </span>
              ))}
            </p>
          );
        })}
        {streaming ? <span className="dm-stream-cursor" aria-hidden="true" /> : null}
      </div>
    );
  },
  (prev, next) =>
    prev.text === next.text &&
    prev.streaming === next.streaming &&
    prev.manuscript === next.manuscript &&
    prev.onNavigate === next.onNavigate &&
    prev.t === next.t &&
    prev.entities === next.entities &&
    sameCitations(prev.citations, next.citations),
);

function renderRichInlineNodes(nodes: readonly DemosRichInlineNode[], keyPrefix: string): readonly ReactNode[] {
  const keyed = toKeyedList(nodes, keyPrefix);
  return keyed.map((entry) => {
    const node = entry.value;
    if (node.kind === "text") return node.text;
    if (node.kind === "br") return <br key={entry.id} />;
    if (node.kind === "code") {
      return (
        <code key={entry.id} className="dm-md-code-inline">
          {node.text}
        </code>
      );
    }
    if (node.kind === "strong") {
      return <strong key={entry.id}>{renderRichInlineNodes(node.children, entry.id)}</strong>;
    }
    if (node.kind === "em") {
      return <em key={entry.id}>{renderRichInlineNodes(node.children, entry.id)}</em>;
    }
    return (
      <a key={entry.id} className="dm-md-link" href={node.href} target="_blank" rel="noreferrer">
        {renderRichInlineNodes(node.children, entry.id)}
      </a>
    );
  });
}

export function RichHtmlBlocks({ blocks }: { readonly blocks: readonly DemosRichBlockNode[] }): ReactNode {
  const keyedBlocks = toKeyedList(blocks, "rh");
  return (
    <div className="dm-md" dir="auto">
      {keyedBlocks.map((entry) => {
        const block = entry.value;
        if (block.kind === "ul") {
          const items = toKeyedList(block.items, `${entry.id}-li`);
          return (
            <ul key={entry.id} className="dm-md-list">
              {items.map((item) => (
                <li key={item.id}>{renderRichInlineNodes(item.value, item.id)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === "ol") {
          const items = toKeyedList(block.items, `${entry.id}-li`);
          return (
            <ol key={entry.id} className="dm-md-list">
              {items.map((item) => (
                <li key={item.id}>{renderRichInlineNodes(item.value, item.id)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={entry.id} className="dm-md-p">
            {renderRichInlineNodes(block.inlines, entry.id)}
          </p>
        );
      })}
    </div>
  );
}
