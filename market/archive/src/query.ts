import { type ArchiveTextKind, stillTranslates } from "@pol/app-kit";
import type { ArcBlock, ArcChan, Archive, ArcTape, Block, Chan } from "./model.ts";

export type WallRole = "whole" | "recap" | "replay" | "rec" | "plain";
export type WallKind = Exclude<ArcBlock["kind"], "report">;

const WALL_RANK: Readonly<Record<WallRole, number>> = {
  whole: 0,
  recap: 1,
  replay: 2,
  rec: 3,
  plain: 4,
};

export function wallRank(role: WallRole): number {
  return WALL_RANK[role];
}

const PREFIX_TEXT =
  "Recording|录音|錄音|録音|녹음|Aufnahme|Grabación|Enregistrement|Gravação|Аудиозапись|Ghi âm|Rekaman|रिकॉर्डिंग|เสียงที่อัด|အသံဖမ်းချက်|Slides";
const PREFIXES = PREFIX_TEXT.split("|");
const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

function niceTitle(title: string, kind: string, ctxTitle: string): { readonly whole: boolean; readonly text: string } {
  const s = String(title || "");
  const i = s.indexOf("·");
  if (i > 0) {
    const head = s.slice(0, i).trim();
    const tail = s.slice(i + 1).trim();
    if (tail && PREFIXES.some((p) => p.toLowerCase() === head.toLowerCase())) {
      if (kind === "audio" && ctxTitle && sameText(tail, ctxTitle)) return { whole: true, text: "" };
      return { whole: false, text: tail };
    }
  }
  return { whole: false, text: s };
}

export function wallKindOf(b: Pick<ArcBlock, "kind" | "from" | "publication" | "event" | "reel" | "transcribed">): WallKind {
  if (b.kind === "report") return "text";
  if (b.kind === "recap") return "recap";
  if (b.kind === "article") return "article";
  if (b.kind === "audio" && !b.reel && b.transcribed) return "deck";
  if (b.publication) return b.event ? "recap" : "article";
  return b.kind === "text" && b.from.length > 0 ? "recap" : b.kind;
}

export function wallRoleOf(
  b: Pick<ArcBlock, "kind" | "title" | "from" | "publication" | "event" | "reel" | "transcribed">,
  c: Pick<ArcChan, "title">,
): WallRole {
  if (b.kind === "audio" && !(!b.reel && b.transcribed)) return niceTitle(b.title, b.kind, c.title).whole ? "whole" : "rec";
  if (wallKindOf(b) === "recap" || b.kind === "report") return "recap";
  if (wallKindOf(b) === "deck") return "replay";
  return "plain";
}

export function orderedChannelBlocks(archive: Pick<Archive, "blocks">, c: Chan): Block[] {
  const out: Block[] = [];
  for (const x of c.list) {
    const b = x.block ? archive.blocks.get(x.block) : undefined;
    if (b?.may.see && !b.supersededBy) out.push(b);
  }
  if (c.ordered) return out;
  return out.sort((a, b) => wallRank(wallRoleOf(a, c)) - wallRank(wallRoleOf(b, c)));
}

const TRACK = /^(utm_\w*|fbclid|gclid)$/i;
function cleanUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const drop = [...u.searchParams.keys()].filter((k) => TRACK.test(k));
  if (drop.length === 0) return url;
  for (const k of new Set(drop)) u.searchParams.delete(k);
  return u.href;
}

function urlKey(url: string): string {
  try {
    return new URL(cleanUrl(url.trim())).href;
  } catch {
    return url.trim();
  }
}

const URL_RE = /https?:\/\/[^\s<>"'`，。；、！？「」『』《》【】（）]+/gi;
const countChar = (s: string, c: string): number => s.split(c).length - 1;
function trimTail(u: string): string {
  let s = u;
  for (;;) {
    const last = s.slice(-1);
    if (/[.,;:!?'"*]/.test(last)) s = s.slice(0, -1);
    else if (last === ")" && countChar(s, "(") < countChar(s, ")")) s = s.slice(0, -1);
    else if (last === "]" && countChar(s, "[") < countChar(s, "]")) s = s.slice(0, -1);
    else return s;
  }
}

const isWebUrl = (u: string): boolean => {
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) && Boolean(x.hostname);
  } catch {
    return false;
  }
};

const MARKS = /^[\s\d.\-*•·、:：,，;；()（）[\]#>|+]*$/;

interface ParsedIntakeEntry {
  readonly kind: "link" | ArchiveTextKind;
  readonly title: string;
  readonly url?: string;
  readonly body?: string;
  readonly duplicate: boolean;
}

export function pastedText(text: string, kind: ArchiveTextKind) {
  const title = text.trimStart().split("\n", 1)[0]?.trim().slice(0, 60);
  return title ? { kind, title, body: text } : undefined;
}

export function parseIntakeText(text: string, existingUrls: Iterable<string> = [], kind?: ArchiveTextKind): readonly ParsedIntakeEntry[] {
  if (kind) {
    const entry = pastedText(text, kind);
    return entry ? [{ ...entry, duplicate: false }] : [];
  }
  const existing = new Set([...existingUrls].map(urlKey));
  const seen = new Set<string>();
  const entries: ParsedIntakeEntry[] = [];
  let rest = "";
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const raw = trimTail(m[0]);
    if (!isWebUrl(raw)) continue;
    const start = m.index ?? 0;
    rest += `${text.slice(at, start)} `;
    at = start + raw.length;
    const url = cleanUrl(raw);
    const key = urlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    let title = url;
    try {
      const parsed = new URL(url);
      const tail = decodeURIComponent(parsed.pathname).split("/").filter(Boolean).pop() ?? "";
      title = tail.replace(/[-_]+/g, " ").trim() || parsed.hostname.replace(/^www\./, "");
    } catch {}
    entries.push({ kind: "link", title, url, duplicate: existing.has(key) });
  }
  rest += text.slice(at);
  const lines = rest
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t　]+/g, " ").trim())
    .filter((l) => !MARKS.test(l));
  const note = lines.join("\n");
  if (note !== "") {
    entries.push({
      kind: "text",
      title: (note.split("\n")[0] ?? note).slice(0, 60),
      body: note,
      duplicate: false,
    });
  }
  return entries;
}

function cleanStem(raw: string, fallback: string): string {
  let sanitized = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    sanitized += code <= 0x1f || '\\/:*?"<>|'.includes(ch) ? "-" : ch;
  }
  const collapsed = sanitized
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 96)
    .trim();
  return collapsed || fallback;
}

function clockText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}

function subtitleClock(ms: number, decimalSep: "," | "."): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3_600_000);
  const m = Math.floor((clamped % 3_600_000) / 60_000);
  const s = Math.floor((clamped % 60_000) / 1000);
  const rem = clamped % 1000;
  const two = (n: number): string => String(n).padStart(2, "0");
  const three = (n: number): string => String(n).padStart(3, "0");
  return `${two(h)}:${two(m)}:${two(s)}${decimalSep}${three(rem)}`;
}

export function formatTranscriptExport(
  tape: ArcTape,
  title: string,
  format: "txt" | "srt" | "vtt",
  lang?: string,
):
  | {
      readonly filename: string;
      readonly mime: string;
      readonly content: string;
    }
  | undefined {
  const stem = cleanStem(title, "transcript");
  const trMap = lang ? tape.langs.get(lang) : undefined;
  if (
    lang &&
    (!trMap ||
      !tape.segs.length ||
      !tape.segs.every((seg) => {
        const hit = trMap.get(seg.t);
        return hit?.text.trim() && stillTranslates(hit.of, seg.text);
      }))
  )
    return;
  const textOf = (t: number, original: string): string => (trMap ? (trMap.get(t)?.text ?? "") : original);
  const speakerOf = (sp: string): string => (sp ? (tape.names.get(sp) ?? `Speaker ${sp}`) : "");

  if (format === "srt" || format === "vtt") {
    const sep = format === "srt" ? "," : ".";
    const blocks: string[] = [];
    if (format === "vtt") blocks.push("WEBVTT", "");
    tape.segs.forEach((seg, idx) => {
      const start = subtitleClock(seg.t, sep);
      const end = subtitleClock(seg.t + Math.max(500, seg.d || 1500), sep);
      const who = speakerOf(seg.sp);
      const body = textOf(seg.t, seg.text);
      const line = who ? `${who}: ${body}` : body;
      if (format === "srt") blocks.push(String(idx + 1), `${start} --> ${end}`, line, "");
      else blocks.push(`${start} --> ${end}`, line, "");
    });
    return {
      filename: `${stem}.${format}`,
      mime: format === "vtt" ? "text/vtt; charset=utf-8" : "application/x-subrip; charset=utf-8",
      content: `${blocks.join("\n").trimEnd()}\n`,
    };
  }

  const lines: string[] = [];
  const head = title.trim();
  if (head) lines.push(head, "");
  for (const seg of tape.segs) {
    const who = speakerOf(seg.sp);
    const body = textOf(seg.t, seg.text);
    lines.push(who ? `[${clockText(seg.t)}] ${who}: ${body}` : `[${clockText(seg.t)}] ${body}`);
  }
  return {
    filename: `${stem}.txt`,
    mime: "text/plain; charset=utf-8",
    content: `${lines.join("\n")}\n`,
  };
}

const SHORT_RECORDING_MS = 60_000;
const OPENING_CHATTER_MS = 90_000;
const MAX_SLIDE_TERMS_ITEMS = 48;

const CHATTER_RE =
  /\b(mic\s*check|testing\s*(one|1|two|2|mic)|can\s+(you|everyone)\s+hear|audio\s+check|is\s+recording)\b|喂喂|试一下(麦|音)|试麦|试音|能听(到|清)吗|听得清吗|开始录了吗/i;

const SLIDE_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "will",
  "your",
  "you",
  "our",
  "not",
  "but",
  "can",
  "all",
  "how",
  "why",
  "what",
  "when",
  "where",
  "who",
  "into",
  "about",
  "over",
  "under",
  "more",
  "than",
  "then",
  "they",
  "them",
  "their",
  "page",
  "slide",
  "slides",
]);

export function cleanRecordingOwnName(rawTitle: string): string {
  const s = String(rawTitle || "").trim();
  const i = s.indexOf("·");
  if (i > 0) {
    const head = s.slice(0, i).trim();
    const tail = s.slice(i + 1).trim();
    if (tail && PREFIXES.some((p) => p.toLowerCase() === head.toLowerCase())) {
      return tail;
    }
  }
  return s;
}

function isOpeningChatter(seg: { readonly t: number; readonly text: string }): boolean {
  if (seg.t >= OPENING_CHATTER_MS) return false;
  const trimmed = seg.text.trim();
  if (trimmed.length === 0) return true;
  if (CHATTER_RE.test(trimmed)) return true;
  return trimmed.length < 18 && seg.t < 45_000;
}

export function extractSlideTerms(rawText: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (term: string): void => {
    const k = term.toLowerCase();
    if (seen.has(k) || SLIDE_STOPWORDS.has(k)) return;
    seen.add(k);
    out.push(k);
  };
  const matches = rawText.match(/[A-Za-z][A-Za-z0-9-]{2,}|[\u4e00-\u9fff]{2,12}/g) ?? [];
  for (const token of matches) {
    if (out.length >= MAX_SLIDE_TERMS_ITEMS) break;
    if (/^[\u4e00-\u9fff]+$/.test(token)) {
      if (token.length <= 4) {
        push(token);
      } else {
        for (let i = 0; i <= token.length - 2 && out.length < MAX_SLIDE_TERMS_ITEMS; i += 2) {
          push(token.slice(i, Math.min(token.length, i + 3)));
        }
      }
    } else {
      push(token);
    }
  }
  return out;
}

function safeZone(tz: string | undefined): string {
  if (!tz) return "UTC";
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

function wallDayKey(ms: number, tz?: string): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const zone = safeZone(tz);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === "year")?.value ?? "";
  const m = parts.find((p) => p.type === "month")?.value ?? "";
  const d = parts.find((p) => p.type === "day")?.value ?? "";
  return y && m && d ? `${y}-${m}-${d}` : "";
}

function wallClockHm(ms: number, tz?: string): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const zone = safeZone(tz);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const h = parts.find((p) => p.type === "hour")?.value ?? "";
  const m = parts.find((p) => p.type === "minute")?.value ?? "";
  return h && m ? `${h}:${m}` : "";
}

function countTranscriptWords(texts: readonly string[]): number {
  let total = 0;
  for (const line of texts) {
    const cjk = line.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
    const words = line
      .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    total += cjk + words;
  }
  return total;
}

function preferredLangMap(
  tape: ArcTape,
  preferred?: string,
): ReadonlyMap<number, { readonly text: string; readonly of: string }> | undefined {
  if (!preferred || tape.langs.size === 0) return undefined;
  const direct = tape.langs.get(preferred);
  if (direct) return direct;
  const base = preferred.split("-")[0]?.toLowerCase() ?? "";
  if (!base) return undefined;
  for (const [k, map] of tape.langs) {
    if (k.toLowerCase() === base || k.toLowerCase().startsWith(`${base}-`)) return map;
  }
  return undefined;
}

export interface RecordingSegView {
  readonly t: number;
  readonly sp: string;
  readonly speaker: string;
  readonly text: string;
  readonly orig?: string;
  readonly chatter: boolean;
}

interface RecordingEntry {
  readonly takeId: string;
  readonly blockId: string;
  readonly ownName: string;
  readonly rawTitle: string;
  readonly eventId: string;
  readonly eventTitle: string;
  readonly eventStart?: number;
  readonly eventTz?: string;
  readonly sameAsEvent: boolean;
  readonly dayKey: string;
  readonly startClock: string;
  readonly at: number;
  readonly dur: number;
  readonly short: boolean;
  readonly sttStatus: string;
  readonly wordCount: number;
  readonly segs: readonly RecordingSegView[];
  readonly preview: {
    readonly t: number;
    readonly text: string;
    readonly matched: boolean;
  } | null;
  readonly matchCount: number;
  readonly slideScore: number;
  readonly audioPart?: { readonly cid: string; readonly mime: string };
}

interface RecordingQueryOptions {
  readonly channel?: string;
  readonly onlyChannel?: boolean;
  readonly day?: string;
  readonly query?: string;
  readonly includeShort?: boolean;
  readonly keepTakeId?: string;
  readonly slideTerms?: readonly string[];
  readonly lang?: string;
  readonly fallbackName?: string;
}

interface RecordingQueryResult {
  readonly items: readonly RecordingEntry[];
  readonly totalFormal: number;
  readonly channelCount: number;
  readonly shortHidden: number;
  readonly days: ReadonlySet<string>;
  readonly tz: string;
}

export function queryRecordingOptions(archive: Archive, opts: RecordingQueryOptions = {}): RecordingQueryResult {
  const needle = (opts.query ?? "").trim().toLowerCase();
  const slideTerms = opts.slideTerms ?? [];
  const targetChan = opts.channel ?? "";
  const seenTakes = new Set<string>();
  const days = new Set<string>();
  let firstTz = "";
  let totalFormal = 0;
  let channelCount = 0;
  let shortHidden = 0;
  const matched: RecordingEntry[] = [];

  const blocks = [...archive.blocks.values()]
    .filter((b) => b.kind === "audio" && b.take !== "" && b.may.see && b.state !== "drop")
    .sort((a, b) => b.at - a.at);

  for (const b of blocks) {
    if (seenTakes.has(b.take)) continue;
    const tape = archive.tapes.get(b.take);
    if (tape?.reel !== undefined) continue;
    seenTakes.add(b.take);

    const directEvent = b.event ? archive.chans.get(b.event) : undefined;
    const connEvent = b.in.map((x) => archive.chans.get(x.chan)).find((c): c is Chan => !!c && c.kind === "event");
    const evChan = directEvent?.kind === "event" ? directEvent : connEvent;
    const eventId = evChan?.id ?? "";
    const eventTitle = evChan ? evChan.title || evChan.ev?.title || "" : "";
    const eventTz = evChan?.ev?.tz || undefined;
    if (!firstTz && eventTz) firstTz = eventTz;

    const at = tape && tape.at > 0 ? tape.at : b.at;
    const dur = tape && tape.dur > 0 ? tape.dur : b.dur;
    const short = dur > 0 && dur < SHORT_RECORDING_MS;
    const dayKey = evChan?.ev ? wallDayKey(evChan.ev.start, eventTz) : at > 0 ? wallDayKey(at, firstTz || undefined) : "";
    const startClock = at > 0 ? wallClockHm(at, eventTz || firstTz || undefined) : "";

    if (!short) {
      totalFormal += 1;
      if (targetChan && (eventId === targetChan || b.in.some((x) => x.chan === targetChan))) {
        channelCount += 1;
      }
      if (dayKey) days.add(dayKey);
    } else if (opts.includeShort && dayKey) {
      days.add(dayKey);
    }

    const cleaned = cleanRecordingOwnName(b.title);
    const ownName = cleaned || opts.fallbackName || "Recording";
    const sameAsEvent = eventTitle !== "" && sameText(ownName, eventTitle);

    const trMap = tape ? preferredLangMap(tape, opts.lang) : undefined;
    const segs: RecordingSegView[] = [];
    let segMatchCount = 0;
    let firstMatchSeg: { readonly t: number; readonly text: string } | null = null;

    if (tape) {
      for (const seg of tape.segs) {
        const trHit = trMap?.get(seg.t);
        const shownText = trHit?.text.trim() && stillTranslates(trHit.of, seg.text) ? trHit.text : seg.text;
        const chatter = isOpeningChatter(seg);
        const spName = seg.sp ? (tape.names.get(seg.sp) ?? "") : "";
        segs.push({
          t: seg.t,
          sp: seg.sp,
          speaker: spName,
          text: shownText,
          ...(shownText !== seg.text ? { orig: seg.text } : {}),
          chatter,
        });

        if (needle !== "") {
          let hitText = "";
          if (shownText.toLowerCase().includes(needle)) {
            hitText = shownText;
          } else if (seg.text.toLowerCase().includes(needle)) {
            hitText = seg.text;
          } else {
            for (const map of tape.langs.values()) {
              const hit = map.get(seg.t);
              const other = hit && stillTranslates(hit.of, seg.text) ? hit.text : undefined;
              if (other?.toLowerCase().includes(needle)) {
                hitText = other;
                break;
              }
            }
          }
          if (hitText !== "") {
            segMatchCount += 1;
            if (!firstMatchSeg) firstMatchSeg = { t: seg.t, text: hitText };
          }
        }
      }
    }

    const inTargetChan = !opts.onlyChannel || !targetChan || eventId === targetChan || b.in.some((x) => x.chan === targetChan);
    if (!inTargetChan) continue;
    if (opts.day && dayKey !== opts.day) continue;

    const metaMatches =
      needle === "" ||
      ownName.toLowerCase().includes(needle) ||
      b.title.toLowerCase().includes(needle) ||
      eventTitle.toLowerCase().includes(needle);
    if (needle !== "" && !metaMatches && segMatchCount === 0) continue;

    if (short && !opts.includeShort && b.take !== opts.keepTakeId) {
      shortHidden += 1;
      continue;
    }

    let slideScore = 0;
    let firstSlideSeg: { readonly t: number; readonly text: string } | null = null;
    if (slideTerms.length > 0 && segs.length > 0) {
      const fullHay = `${ownName} ${segs.map((s) => `${s.text} ${s.orig ?? ""}`).join(" ")}`.toLowerCase();
      for (const term of slideTerms) {
        if (fullHay.includes(term)) {
          slideScore += 1;
          if (!firstSlideSeg) {
            const hit = segs.find((s) => !s.chatter && `${s.text} ${s.orig ?? ""}`.toLowerCase().includes(term));
            if (hit) firstSlideSeg = { t: hit.t, text: hit.text };
          }
        }
      }
    }

    const defaultSeg = segs.find((s) => !s.chatter) ?? segs[0];
    const preview = firstMatchSeg
      ? { t: firstMatchSeg.t, text: firstMatchSeg.text, matched: true }
      : firstSlideSeg
        ? { t: firstSlideSeg.t, text: firstSlideSeg.text, matched: true }
        : defaultSeg
          ? { t: defaultSeg.t, text: defaultSeg.text, matched: false }
          : null;

    const firstPart = tape?.parts[0];
    matched.push({
      takeId: b.take,
      blockId: b.id,
      ownName,
      rawTitle: b.title,
      eventId,
      eventTitle,
      ...(evChan?.ev ? { eventStart: evChan.ev.start } : {}),
      ...(eventTz ? { eventTz } : {}),
      sameAsEvent,
      dayKey,
      startClock,
      at,
      dur,
      short,
      sttStatus: archive.stt?.get(b.take) ?? "",
      wordCount: countTranscriptWords(segs.map((s) => s.text)),
      segs,
      preview,
      matchCount: segMatchCount,
      slideScore,
      ...(firstPart
        ? {
            audioPart: {
              cid: firstPart.file,
              mime: firstPart.mime || "audio/mpeg",
            },
          }
        : {}),
    });
  }

  const inDest = (x: RecordingEntry): number => (targetChan && x.eventId === targetChan ? 1 : 0);
  matched.sort((a, b) => {
    if (needle !== "") {
      return b.matchCount - a.matchCount || inDest(b) - inDest(a) || b.at - a.at;
    }
    return b.slideScore - a.slideScore || inDest(b) - inDest(a) || Number(!b.short) - Number(!a.short) || b.at - a.at;
  });

  return {
    items: matched,
    totalFormal,
    channelCount,
    shortHidden,
    days,
    tz: firstTz || "UTC",
  };
}
