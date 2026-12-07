import type { ArcBlock, ArcChan, Archive, ArcTape, Block, Chan } from "./model.ts";

export type WallRole = "whole" | "rec" | "minutes" | "plain";
type WallKind = "deck" | "minutes" | "audio" | "video" | "image" | "file" | "link" | "text";

const WALL_RANK: Readonly<Record<WallRole, number>> = { whole: 0, minutes: 1, rec: 2, plain: 3 };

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

export function wallKindOf(b: Pick<ArcBlock, "kind" | "from">): WallKind {
  return b.kind === "report" || (b.kind === "text" && b.from.length > 0) ? "minutes" : b.kind;
}

function wallRoleOf(b: Pick<ArcBlock, "kind" | "title" | "from">, c: Pick<ArcChan, "title">): WallRole {
  if (b.kind === "audio") return niceTitle(b.title, b.kind, c.title).whole ? "whole" : "rec";
  return wallKindOf(b) === "minutes" ? "minutes" : "plain";
}

export function orderedChannelBlocks(archive: Pick<Archive, "blocks">, c: Chan, includeHidden = false): Block[] {
  const out: Block[] = [];
  for (const x of c.list) {
    const b = x.block ? archive.blocks.get(x.block) : undefined;
    if (b && (includeHidden || b.may.see)) out.push(b);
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

export interface ParsedIntakeEntry {
  readonly kind: "link" | "text";
  readonly title: string;
  readonly url?: string;
  readonly body?: string;
  readonly duplicate: boolean;
}

export function parseIntakeText(text: string, existingUrls: Iterable<string> = []): readonly ParsedIntakeEntry[] {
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
    entries.push({ kind: "text", title: (note.split("\n")[0] ?? note).slice(0, 60), body: note, duplicate: false });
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
): { readonly filename: string; readonly mime: string; readonly content: string } {
  const stem = cleanStem(title, "transcript");
  const trMap = lang ? tape.langs.get(lang) : undefined;
  const textOf = (t: number, fallback: string): string => {
    const hit = trMap?.get(t);
    return hit && hit.text.trim() !== "" ? hit.text : fallback;
  };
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
