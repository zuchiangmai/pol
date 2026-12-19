import { botMemoryMaxBytes } from "./bot-memory-limit.ts";
import { withoutSavedDate } from "./memory-expiry.ts";
import { unescapePromptData } from "./prompt-data.ts";
import { byteLength, truncateUtf8 } from "./utf8.ts";

const REDACTED_MARKER = "[redacted]";
const ARCHIVE_SCOPE_LABELS = {
  member: "Private archive with this member",
  bot: "Your archive",
  user: "Shared archive",
} as const;
const ARCHIVE_INACTIVE_NOTE = "These entries are archived/ended and no longer active.";
const ARCHIVE_EMPTY_NOTE = "The memory archive is empty.";
const ARCHIVE_NO_MATCH_NOTE =
  "No archived entries matched that query. Call read_memory_archive without a query to read the archive.";
const ARCHIVE_TRUNCATED_NOTE = `${ARCHIVE_INACTIVE_NOTE} Results were truncated; pass a query to narrow them.`;
const ARCHIVE_NARROW_TRUNCATED_NOTE = `${ARCHIVE_INACTIVE_NOTE} Results were truncated; pass a narrower query.`;

export function appendMemoryFact(existing: string, fact: string): string {
  const current = existing.trimEnd().replace(/\r\n/g, "\n");
  const next = fact.trim();
  const comparableFact = next.replace(/\r\n/g, "\n");
  const unstamped = withoutSavedDate(next);
  if (
    !next ||
    `\n${current}\n`.includes(`\n${comparableFact}\n`) ||
    (!next.includes("\n") &&
      current.split("\n").some((line) => withoutSavedDate(line.trim()) === unstamped))
  )
    return existing;
  return existing ? `${existing}${existing.endsWith("\n") ? "" : "\n"}${next}\n` : `${next}\n`;
}

export type MemoryOperation =
  | { action: "add"; content: string; until?: string }
  | { action: "replace"; old_text: string; content: string; until?: string }
  | { action: "remove"; old_text: string };

export type MemoryEdit =
  | { content: string; alreadySaved?: string[] }
  | { error: string; entries: string[] };
type EntryRange = { start: number; end: number };
type ShowLines = (lines: string[]) => string[];

export function editMemory(
  existing: string,
  operations: readonly MemoryOperation[],
  maxBytes = botMemoryMaxBytes(),
  show: ShowLines = (lines) => lines,
): MemoryEdit {
  let content = existing;
  const alreadySaved: string[] = [];
  for (const [index, operation] of operations.entries()) {
    const result = applyOperation(content, operation, show);
    if ("error" in result) {
      const which = operations.length > 1 ? `Operation ${index + 1}: ` : "";
      return { ...result, error: `${which}${result.error} Nothing was saved.` };
    }
    alreadySaved.push(...(result.alreadySaved ?? []));
    content = result.content;
  }
  const bytes = byteLength(content);
  if (bytes > maxBytes && bytes > byteLength(existing)) {
    const over = bytes - maxBytes;
    return {
      error: `Memory is full: this would be ${over} bytes over the ${maxBytes}-byte limit, so nothing was saved. Send one remember call that makes this change and frees at least ${over} bytes by removing what ended or is outdated, merging duplicates, rewriting dated histories as how things now stand, or moving detail to a file, never by abbreviating.`,
      entries: entriesOf(existing, show),
    };
  }
  const stillSaved = [
    ...new Set(
      alreadySaved
        .filter((fact) => appendMemoryFact(content, fact) === content)
        .map(withoutSavedDate),
    ),
  ];
  return stillSaved.length ? { content, alreadySaved: stillSaved } : { content };
}

export function droppedQuotes(before: string, after: string): string[] {
  const kept = after.split("\n");
  const entries = kept.map((line) => normalized(withoutSavedDate(line.trim())).toLowerCase());
  const unchanged = new Set(kept);
  const quotes = before
    .split("\n")
    .filter((line) => !unchanged.has(line))
    .flatMap((line) => line.match(/(?<![\p{L}\p{N}])"[^"]*"|„[^“]*“|“[^”]*”/gu) ?? []);
  return [...new Set(quotes)].filter((quote) => {
    const words = normalized(quote.slice(1, -1)).toLowerCase();
    return words !== "" && !entries.some((entry) => holdsWords(entry, words));
  });
}

function holdsWords(text: string, words: string): boolean {
  const wordChar = (char = "") => /[\p{L}\p{M}\p{N}]/u.test(char);
  for (let at = text.indexOf(words); at !== -1; at = text.indexOf(words, at + 1))
    if (!wordChar(text[at - 1]) && !wordChar(text[at + words.length])) return true;
  return false;
}

function applyOperation(current: string, operation: MemoryOperation, show: ShowLines): MemoryEdit {
  const fact = unescapePromptData(operation.action === "remove" ? "" : operation.content)
    .trim()
    .replace(/\r\n/g, "\n");
  if (operation.action === "add") {
    if (!fact) return { error: "add needs content.", entries: [] };
    const content = appendMemoryFact(current, fact);
    return content === current ? { content, alreadySaved: [fact] } : { content };
  }
  if (operation.action === "replace" && !fact)
    return { error: "replace needs content. Use remove to drop an entry.", entries: [] };
  const target = unescapePromptData(operation.old_text).trim().replace(/\r\n/g, "\n");
  if (!target) return { error: `${operation.action} needs old_text.`, entries: [] };
  const lines = current.replace(/\r\n/g, "\n").split("\n");
  const found = findEntries(lines, target, show);
  if ("error" in found) return found;
  for (const [index, range] of [...found.entries()].reverse()) {
    const next = index === 0 && operation.action === "replace" ? fact.split("\n") : [];
    lines.splice(range.start, range.end - range.start + 1, ...next);
  }
  return { content: lines.join("\n") };
}

function findEntries(
  lines: string[],
  target: string,
  show: ShowLines,
): EntryRange[] | { error: string; entries: string[] } {
  const tiers = [
    () => lines.flatMap((line, i) => (line.trim() === target ? [{ start: i, end: i }] : [])),
    () => quoted(lines, target),
    () => {
      const loose = normalized(target);
      const span = target.split("\n").length;
      return lines.flatMap((line, i) =>
        line.trim() && normalized(lines.slice(i, i + span).join("\n")).includes(loose)
          ? [{ start: i, end: Math.min(i + span, lines.length) - 1 }]
          : [],
      );
    },
  ];
  for (const tier of tiers) {
    const matches = tier();
    if (!matches.length) continue;
    const texts = new Set(matches.map((m) => lines.slice(m.start, m.end + 1).join("\n")));
    if (texts.size === 1) {
      const copies: EntryRange[] = [];
      for (const m of matches) if (m.start > (copies.at(-1)?.end ?? -1)) copies.push(m);
      return copies;
    }
    const shown = show(lines);
    return {
      error: "old_text matches more than one entry. Quote more of the one to change.",
      entries: [...new Set(matches.map((m) => shown.slice(m.start, m.end + 1).join("\n")))],
    };
  }
  return {
    error: "No entry matches old_text. Quote the entry as it is written; the closest are listed.",
    entries: closestEntries(lines, target, show),
  };
}

function quoted(lines: string[], target: string): EntryRange[] {
  const text = lines.join("\n");
  const lineAt = (offset: number) => text.slice(0, offset).split("\n").length - 1;
  const ranges = new Map<number, EntryRange>();
  for (let at = text.indexOf(target); at !== -1; at = text.indexOf(target, at + 1)) {
    const start = lineAt(at);
    if (!ranges.has(start)) ranges.set(start, { start, end: lineAt(at + target.length - 1) });
  }
  return [...ranges.values()];
}

function normalized(text: string): string {
  return text
    .replace(/[‘’‚‛′`]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function closestEntries(lines: string[], target: string, show: ShowLines): string[] {
  const words = (text: string) =>
    new Set(
      text
        .replaceAll(REDACTED_MARKER, " ")
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? [],
    );
  const wanted = words(target);
  const shown = show(lines);
  return shown
    .map((line, i) => ({ i, score: [...words(line)].filter((w) => wanted.has(w)).length }))
    .filter(({ i, score }) => score > 0 && (lines[i] ?? "").trim())
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ i }) => shown[i] ?? "");
}

function entriesOf(content: string, show: ShowLines): string[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const shown = show(lines);
  return shown.filter((_, i) => (lines[i] ?? "").trim());
}

const MEMORY_ARCHIVE_MAX_BYTES = 8_000;
const MARKDOWN_HEADING = /^#{1,6}\s/;
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

export type MemoryArchiveDocument = {
  scope: "member" | "bot" | "user";
  content: string;
};

function archiveQueryTokens(query: string): string[] {
  const tokens: string[] = [];
  const runs =
    query
      .toLowerCase()
      .match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}]+/gu) ?? [];
  for (const run of runs) {
    if (CJK_CHAR.test(run) && run.length > 1) {
      for (let i = 0; i < run.length - 1; i += 1) tokens.push(run.slice(i, i + 2));
    } else {
      tokens.push(run);
    }
  }
  return [...new Set(tokens)];
}

export function readMemoryArchiveEntries(
  archives: readonly MemoryArchiveDocument[],
  query?: string,
  maxBytes = MEMORY_ARCHIVE_MAX_BYTES,
): { content: string; truncated?: boolean; note: string } {
  const nonEmpty = archives
    .map((doc) => ({ scope: doc.scope, content: doc.content.trim() }))
    .filter((doc) => doc.content.length > 0);
  if (!nonEmpty.length) {
    return { content: "", note: ARCHIVE_EMPTY_NOTE };
  }
  const tokens = archiveQueryTokens(query ?? "");
  if (!tokens.length) {
    const full = nonEmpty
      .map((doc) => `## ${ARCHIVE_SCOPE_LABELS[doc.scope]}\n${doc.content}`)
      .join("\n\n");
    const clipped = truncateUtf8(full, maxBytes, "start");
    return clipped === full
      ? { content: full, note: ARCHIVE_INACTIVE_NOTE }
      : { content: clipped, truncated: true, note: ARCHIVE_TRUNCATED_NOTE };
  }
  const scored: Array<{
    scope: MemoryArchiveDocument["scope"];
    heading: string;
    entry: string;
    score: number;
  }> = [];
  for (const doc of nonEmpty) {
    let heading = "";
    for (const rawLine of doc.content.replace(/\r\n/g, "\n").split("\n")) {
      const line = rawLine.trim();
      if (!line) {
        heading = "";
        continue;
      }
      if (MARKDOWN_HEADING.test(line)) {
        heading = line;
        continue;
      }
      const haystack = `${heading}\n${line}`.toLowerCase();
      const score = tokens.filter((token) => haystack.includes(token)).length;
      if (score > 0) scored.push({ scope: doc.scope, heading, entry: line, score });
    }
  }
  if (!scored.length) {
    return { content: "", note: ARCHIVE_NO_MATCH_NOTE };
  }
  const exact = scored.filter((item) => item.score === tokens.length);
  const chosen = exact.length ? exact : scored.sort((a, b) => b.score - a.score);
  const grouped = new Map<MemoryArchiveDocument["scope"], Map<string, string[]>>();
  for (const item of chosen) {
    const sections = grouped.get(item.scope) ?? new Map<string, string[]>();
    const list = sections.get(item.heading) ?? [];
    list.push(item.entry);
    sections.set(item.heading, list);
    grouped.set(item.scope, sections);
  }
  const full = [...grouped.entries()]
    .map(([scope, sections]) => {
      const body = [...sections.entries()]
        .map(([heading, entries]) =>
          heading ? `${heading}\n${entries.join("\n")}` : entries.join("\n"),
        )
        .join("\n\n");
      return `## ${ARCHIVE_SCOPE_LABELS[scope]}\n${body}`;
    })
    .join("\n\n");
  const clipped = truncateUtf8(full, maxBytes, "start");
  return clipped === full
    ? { content: full, note: ARCHIVE_INACTIVE_NOTE }
    : { content: clipped, truncated: true, note: ARCHIVE_NARROW_TRUNCATED_NOTE };
}
