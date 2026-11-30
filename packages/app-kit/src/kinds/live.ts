import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { blobSchema } from "./archive.ts";
import { fromUtf8, utf8 } from "./tape.ts";

/** Media type of a sealed Live discussion pack stored as a CID blob. */
export const LIVE_PACK_TYPE = "application/json";

/** Synthetic Archive item key corresponding to a `live/report` record key. */
export const liveReportArchiveKey = (reportKey: string): string => `live-${reportKey}`;

/** Host-signed record hiding a Live thought (`key` is the thought's `<author>~<key>` ref). */
export const LiveHides = record("live/hide", s.object({}));

const LiveReportViewEntry = s.object({
  id: s.int(),
  slot: s.int(),
  name: s.text(80),
  n: s.int(),
  say: s.optional(s.string(400)),
});

const PackFileEntry = s.object({
  file: s.string(200),
  size: s.int(),
  blob: s.optional(blobSchema),
});

const LiveReportBody = s.object({
  event: s.string(600),
  title: s.text(120),
  about: s.optional(s.string(1000)),
  archivedAt: s.int(),
  people: s.int(),
  says: s.int(),
  undecided: s.optional(s.int()),
  agree: s.optional(s.string(600)),
  views: s.optional(s.array(LiveReportViewEntry, 8)),
  pack: PackFileEntry,
});

/** Host-signed sealed discussion report for an event (`key` is the event's ref). */
export const LiveReports = record("live/report", LiveReportBody);
export type LiveReportBody = Infer<typeof LiveReportBody>;
export type LiveReport = Item<LiveReportBody>;
export type LiveReportViewSummary = Infer<typeof LiveReportViewEntry>;

/** One verbatim open thought preserved inside a `LivePackFile`. */
export interface LivePackQuote {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly text: string;
  readonly ups: number;
  readonly anon?: boolean;
}

/** One clustered stance inside a `LivePackFile`, referencing human quotes by `id`. */
export interface LivePackView {
  readonly id: number;
  readonly slot: number;
  readonly name: string;
  readonly n: number;
  readonly say: string;
  readonly quoteIds: readonly string[];
}

/** Deterministic v1 JSON pack holding the full structured discussion of an event. */
export interface LivePackFile {
  readonly v: 1;
  readonly event: {
    readonly id: string;
    readonly title: string;
    readonly start: number;
    readonly end: number;
    readonly tz?: string;
    readonly place?: string;
  };
  readonly archivedAt: number;
  readonly people: number;
  readonly says: number;
  readonly undecided: number;
  readonly agreeId?: string;
  readonly views: readonly LivePackView[];
  readonly looseIds: readonly string[];
  readonly quotes: readonly LivePackQuote[];
}

/** Encodes a `LivePackFile` deterministically so identical packs always produce the same RAW CID. */
export function livePackBytes(pack: LivePackFile): Uint8Array {
  const event: Record<string, unknown> = {
    id: pack.event.id,
    title: pack.event.title,
    start: pack.event.start,
    end: pack.event.end,
  };
  if (pack.event.tz !== undefined && pack.event.tz !== "") event.tz = pack.event.tz;
  if (pack.event.place !== undefined && pack.event.place !== "") event.place = pack.event.place;

  const views = pack.views.map((v) => ({
    id: v.id,
    slot: v.slot,
    name: v.name,
    n: v.n,
    say: v.say,
    quoteIds: [...v.quoteIds],
  }));

  const quotes = pack.quotes.map((q) =>
    q.anon === true
      ? { id: q.id, by: q.by, at: q.at, text: q.text, ups: q.ups, anon: true }
      : { id: q.id, by: q.by, at: q.at, text: q.text, ups: q.ups },
  );

  const root: Record<string, unknown> = {
    v: 1,
    event,
    archivedAt: pack.archivedAt,
    people: pack.people,
    says: pack.says,
    undecided: pack.undecided,
  };
  if (pack.agreeId !== undefined && pack.agreeId !== "") root.agreeId = pack.agreeId;
  root.views = views;
  root.looseIds = [...pack.looseIds];
  root.quotes = quotes;

  return utf8(JSON.stringify(root));
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const safeInt = (x: unknown): number | undefined => (typeof x === "number" && Number.isSafeInteger(x) ? x : undefined);
const nonNeg = (x: unknown): number | undefined => {
  const n = safeInt(x);
  return n !== undefined && n >= 0 ? n : undefined;
};
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

/** Parses and validates a `LivePackFile` from raw UTF-8 JSON bytes; returns `undefined` if invalid. */
export function readLivePack(bytes: Uint8Array): LivePackFile | undefined {
  const raw = fromUtf8(bytes);
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isMap(parsed) || parsed.v !== 1 || !isMap(parsed.event)) return undefined;
  const evId = str(parsed.event.id);
  const evTitle = str(parsed.event.title);
  const evStart = safeInt(parsed.event.start);
  const evEnd = safeInt(parsed.event.end);
  const archivedAt = safeInt(parsed.archivedAt);
  const people = nonNeg(parsed.people);
  const says = nonNeg(parsed.says);
  const undecided = nonNeg(parsed.undecided);
  if (
    evId === undefined ||
    evTitle === undefined ||
    evStart === undefined ||
    evEnd === undefined ||
    archivedAt === undefined ||
    people === undefined ||
    says === undefined ||
    undecided === undefined ||
    !Array.isArray(parsed.views) ||
    !Array.isArray(parsed.looseIds) ||
    !Array.isArray(parsed.quotes)
  ) {
    return undefined;
  }

  const views: LivePackView[] = [];
  for (const item of parsed.views) {
    if (!isMap(item) || !Array.isArray(item.quoteIds)) continue;
    const id = nonNeg(item.id);
    const slot = nonNeg(item.slot);
    const name = str(item.name);
    const n = nonNeg(item.n);
    const say = str(item.say);
    if (id === undefined || slot === undefined || name === undefined || n === undefined || say === undefined) continue;
    const quoteIds = item.quoteIds.filter((q): q is string => typeof q === "string");
    views.push({ id, slot, name, n, say, quoteIds });
  }

  const quotes: LivePackQuote[] = [];
  for (const item of parsed.quotes) {
    if (!isMap(item)) continue;
    const id = str(item.id);
    const by = str(item.by);
    const at = safeInt(item.at);
    const text = str(item.text);
    const ups = nonNeg(item.ups);
    if (id === undefined || by === undefined || at === undefined || text === undefined || ups === undefined) continue;
    quotes.push(item.anon === true ? { id, by, at, text, ups, anon: true } : { id, by, at, text, ups });
  }

  const looseIds = parsed.looseIds.filter((q): q is string => typeof q === "string");
  const tz = str(parsed.event.tz);
  const place = str(parsed.event.place);
  const agreeId = str(parsed.agreeId);

  return {
    v: 1,
    event: {
      id: evId,
      title: evTitle,
      start: evStart,
      end: evEnd,
      ...(tz ? { tz } : {}),
      ...(place ? { place } : {}),
    },
    archivedAt,
    people,
    says,
    undecided,
    ...(agreeId ? { agreeId } : {}),
    views,
    looseIds,
    quotes,
  };
}

function relClock(at: number, baseStart: number | undefined): string {
  if (baseStart === undefined) return "";
  const diffSec = Math.max(0, Math.floor((at - baseStart) / 1000));
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Formats a `LiveReportBody` header into plain text for search indexing and studio pickers without reading blobs. */
export function formatLiveReportSummary(body: Pick<LiveReportBody, "title" | "about" | "people" | "says" | "agree" | "views">): string {
  const lines: string[] = [];
  if (body.about?.trim()) lines.push(body.about.trim());
  lines.push(`${body.people} 人参与 · ${body.says} 条想法`);
  if (body.agree?.trim()) lines.push(`共识：${body.agree.trim()}`);
  for (const v of body.views ?? []) {
    lines.push(`${v.name}（${v.n} 人）${v.say?.trim() ? `：${v.say.trim()}` : ""}`);
  }
  return lines.join("\n");
}

/**
 * Formats a `LivePackFile` into speaker- and timestamp-aligned plain text so AI minutes generation
 * can correlate spoken `tape/take` transcript segments with audience thoughts and consensus.
 */
export function formatLivePackForMinutes(
  pack: LivePackFile,
  hiddenIds: ReadonlySet<string>,
  nameOf: (did: string) => string,
  baseStart?: number,
): string {
  const quotesById = new Map(pack.quotes.filter((q) => !hiddenIds.has(q.id)).map((q) => [q.id, q]));
  const start = baseStart ?? pack.event.start;
  const formatQuote = (q: LivePackQuote): string => {
    const t = relClock(q.at, start);
    const who = q.anon ? "匿名" : nameOf(q.by);
    const prefix = t ? `${t} ` : "";
    return `${prefix}${who}（${q.ups} 赞）：${q.text}`;
  };

  const lines: string[] = [`现场讨论（${pack.people} 人参与，${pack.says} 条想法）`];
  if (pack.agreeId) {
    const agree = quotesById.get(pack.agreeId);
    if (agree) lines.push(`共识：\n${formatQuote(agree)}`);
  }
  for (const v of pack.views) {
    lines.push(`观点：${v.name}（${v.n} 人）${v.say ? `—— ${v.say}` : ""}`);
    for (const qid of v.quoteIds) {
      const q = quotesById.get(qid);
      if (q) lines.push(`- ${formatQuote(q)}`);
    }
  }
  const loose = pack.looseIds.map((id) => quotesById.get(id)).filter((q): q is LivePackQuote => q !== undefined);
  if (loose.length > 0) {
    lines.push("其他想法与提问：");
    for (const q of loose) lines.push(`- ${formatQuote(q)}`);
  }
  return lines.join("\n");
}
