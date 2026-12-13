import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { blobSchema } from "./archive.ts";

const PartEntry = s.object({
  n: s.int(),
  file: s.string(200),
  size: s.int(),
  t0: s.int(),
  dur: s.int(),
  mime: s.string(60),
  lv: s.string(3600),
  blob: s.optional(blobSchema),
});
const FileEntry = s.object({ file: s.string(200), size: s.int(), blob: s.optional(blobSchema) });
const TranslationEntry = s.object({ lang: s.string(40), file: s.string(200), size: s.int(), blob: s.optional(blobSchema) });
const TurnEntry = s.object({
  deck: s.optional(s.string(600)),
  src: s.optional(s.string(600)),
  flips: s.array(s.object({ t: s.int(), page: s.int() }), 5000),
  end: s.optional(s.int()),
});
const TakeBody = s.object({
  event: s.string(600),
  title: s.text(80),
  start: s.int(),
  end: s.optional(s.int()),
  mime: s.optional(s.string(60)),
  tr: s.optional(s.string(16)),
  parts: s.optional(s.array(PartEntry, 2000)),
  marks: s.optional(s.array(s.object({ at: s.int(), text: s.optional(s.text(400)) }), 2000)),
  speakers: s.optional(s.array(s.object({ sp: s.string(8), name: s.string(40) }), 200)),
  turns: s.optional(s.array(TurnEntry, 50)),
  text: s.optional(FileEntry),
  translations: s.optional(s.array(TranslationEntry, 20)),
});

export const Takes = record("tape/take", TakeBody);
export type TakeBody = Infer<typeof TakeBody>;
export type Take = Item<TakeBody>;
export type TakePart = Infer<typeof PartEntry>;
export type TakeMark = NonNullable<TakeBody["marks"]>[number];

/** A migrated deck ref takes precedence over its old file id. A lone unassigned group may carry a capture label. */
export function turnsForDeck(turns: TakeBody["turns"], file: string | undefined, matchesDeck: (ref: string) => boolean) {
  if (!turns?.length) return undefined;
  const exact = turns.find((turn) => turn.deck && matchesDeck(turn.deck));
  if (exact) return exact;
  const byFile = file && turns.find((turn) => !turn.deck && turn.src === file);
  if (byFile) return byFile;
  const only = turns.length === 1 ? turns[0] : undefined;
  if (!only || only.deck) return undefined;
  return !only.src || only.src === "hand" || only.src === "live" || only.src === "auto" ? only : undefined;
}

export const ReelBody = s.object({
  space: s.string(600),
  spaceName: s.optional(s.text(80)),
  start: s.int(),
  end: s.int(),
  state: s.oneOf("recording", "sealed"),
  mime: s.oneOf("audio/ogg"),
  parts: s.array(PartEntry, 64),
  spoken: s.optional(s.array(s.string(40), 20)),
  shown: s.optional(s.array(s.string(40), 20)),
  terms: s.optional(s.array(s.text(120), 200)),
});
export type ReelBody = Infer<typeof ReelBody>;
/** Recording lifecycle state of a venue `tape/reel` stream. */
export type ReelState = ReelBody["state"];
export const Reels = record("tape/reel", ReelBody);
export type Reel = Item<ReelBody>;

/** Canonical English baseline Archive title for a whole-session venue `tape/reel` recording. */
export function defaultVenueReelTitle(spaceName?: string): string {
  const clean = (spaceName ?? "").trim();
  return clean !== "" ? `${clean} · Venue Recording` : "Venue Recording";
}

/** The media type of a take's transcript and translations: JSON, as below. */
export const TAPE_FILE_TYPE = "application/json";

/** One sentence of a transcript: when it starts and how long it lasts (ms from the take's start), who said it. */
export interface TranscriptSeg {
  readonly t: number;
  readonly d: number;
  readonly sp: string;
  readonly text: string;
}
/** The captions' translation of some minutes, in the take's `tr` language, at the moment of their last sentence. */
export interface CaptionLine {
  readonly t: number;
  readonly text: string;
}
/** A take's transcript file: its sentences in order of time, and the captions' translations. */
export interface TranscriptFile {
  readonly segs: readonly TranscriptSeg[];
  readonly tr?: readonly CaptionLine[];
}
/** One translated sentence: at the moment of the sentence it translates, `of` that sentence when it was kept. */
export interface TranslatedSeg {
  readonly t: number;
  readonly text: string;
  readonly of?: string;
}
/** One language's translation of a take. */
export interface TranslationFile {
  readonly lang: string;
  readonly segs: readonly TranslatedSeg[];
}

/** V0.2's fingerprint of a sentence, which its translations keep in `of`: FNV-1a 32-bit over UTF-16 code units, 8 hex digits. */
export function textMark(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Whether a translated sentence still translates the sentence now said at its moment: `of` is empty (nothing kept),
 * the sentence itself (V0.3), or the sentence's fingerprint (V0.2).
 */
export function stillTranslates(of: string | undefined, sentence: string): boolean {
  return of === undefined || of === "" || of === sentence || of === textMark(sentence);
}

/** Language codes a translation was kept under that name a language V0.3 names otherwise: V0.2 said `zh` for Simplified Chinese. */
export const SAME_LANGUAGE: Readonly<Record<string, string>> = { zh: "zh-Hans" };

/** The code a translation's language goes by in V0.3. */
export const translationLang = (code: string): string => SAME_LANGUAGE[code] ?? code;

/** UTF-8, without TextEncoder: an app's compartment has none. */
export function utf8(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

/** Text from UTF-8 bytes; undefined when they are not UTF-8. */
export function fromUtf8(bytes: Uint8Array): string | undefined {
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i] as number;
    const need = b < 0x80 ? 0 : b >= 0xf0 && b < 0xf8 ? 3 : b >= 0xe0 ? 2 : b >= 0xc0 ? 1 : -1;
    if (need < 0 || i + need >= bytes.length) return undefined;
    let c = need === 0 ? b : b & (0x3f >> need);
    for (let k = 1; k <= need; k++) {
      const x = bytes[i + k];
      if (x === undefined || (x & 0xc0) !== 0x80) return undefined;
      c = (c << 6) | (x & 63);
    }
    out += String.fromCodePoint(c);
    i += need + 1;
  }
  return out;
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const int = (x: unknown): number | undefined => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : undefined);

/**
 * A transcript's file. The same transcript makes the same bytes, field by field in this order: the city's host,
 * which keeps what it read of V0.2, and the person's device, which signs it again, name one file.
 */
export function transcriptBytes(file: TranscriptFile): Uint8Array {
  const segs = file.segs.map((x) => ({ t: x.t, d: x.d, sp: x.sp, text: x.text }));
  const tr = (file.tr ?? []).map((x) => ({ t: x.t, text: x.text }));
  return utf8(JSON.stringify(tr.length > 0 ? { segs, tr } : { segs }));
}

/** A transcript from its file; undefined when the bytes are not one. A sentence that does not read is left out. */
export function readTranscript(bytes: Uint8Array): TranscriptFile | undefined {
  const value = parse(bytes);
  if (!isMap(value) || !Array.isArray(value.segs)) return undefined;
  const segs: TranscriptSeg[] = [];
  for (const x of value.segs) {
    if (!isMap(x)) continue;
    const t = int(x.t);
    if (t === undefined || typeof x.text !== "string") continue;
    segs.push({ t, d: int(x.d) ?? 0, sp: typeof x.sp === "string" ? x.sp : "", text: x.text });
  }
  const tr: CaptionLine[] = [];
  for (const x of Array.isArray(value.tr) ? value.tr : []) {
    const t = isMap(x) ? int(x.t) : undefined;
    if (t !== undefined && isMap(x) && typeof x.text === "string") tr.push({ t, text: x.text });
  }
  return tr.length > 0 ? { segs, tr } : { segs };
}

/** One piece of a transcription, as the city's svc.stt hands it back: its text, start and end in ms, and who spoke. */
export interface SpeechToken {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly speaker?: string;
}

const MIN_SEG_MS = 20;
const PAUSE_GAP_MS = 350;
const MAX_SEG_CHARS = 24;
const MAX_SEG_MS = 4000;
const HARD_BREAK = /[。！？!?；;…\n]$/;
const SOFT_BREAK = /[，,、：:]$/;
const ONLY_PUNCT = /^[，。！？；：、,.!?;:…\s]+$/;

/**
 * Transcription tokens grouped into short sentences, `offset` ms later than the tokens say: a new sentence on a new
 * speaker, a pause, a sentence's end, or once one runs long, never inside a word; an unnamed speaker is "1".
 */
export function segsOfTokens(tokens: readonly SpeechToken[], offset = 0): TranscriptSeg[] {
  const out: TranscriptSeg[] = [];
  let text = "";
  let from = 0;
  let to = 0;
  let sp = "";
  const flush = (): void => {
    const said = text.trim();
    if (said !== "") {
      const t = Math.max(0, Math.round(from));
      out.push({ t, d: Math.max(MIN_SEG_MS, Math.round(to) - t), sp: sp || "1", text: said.slice(0, 500) });
    }
    text = "";
  };
  for (const tok of tokens) {
    const raw = tok.text;
    if (!raw) continue;
    const who = (tok.speaker ?? "").trim() || sp || "1";
    const start = Math.max(0, offset + Math.round(tok.start));
    const end = Math.max(start + MIN_SEG_MS, offset + Math.round(tok.end));
    if (text !== "" && !ONLY_PUNCT.test(raw)) {
      const long = ([...text.trim()].length >= MAX_SEG_CHARS || to - from >= MAX_SEG_MS) && /^[\s\u4e00-\u9fff]/.test(raw);
      if (who !== sp || start - to >= PAUSE_GAP_MS || long) flush();
    }
    if (text === "") {
      from = start;
      to = end;
      sp = who;
      text = raw;
    } else {
      text += raw;
      to = Math.max(to, end);
    }
    const said = text.trim();
    if (HARD_BREAK.test(said) || (SOFT_BREAK.test(said) && ([...said].length >= 6 || to - from >= 1200))) flush();
  }
  flush();
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1] as TranscriptSeg;
    const cur = out[i] as TranscriptSeg;
    const prevEnd = prev.t + prev.d;
    const curEnd = cur.t + cur.d;
    if (cur.t < prevEnd && curEnd > prevEnd + MIN_SEG_MS) out[i] = { ...cur, t: prevEnd, d: curEnd - prevEnd };
  }
  return out;
}

/** A translation's file, made the same way every time (transcriptBytes). */
export function translationBytes(file: TranslationFile): Uint8Array {
  const segs = file.segs.map((x) => (x.of === undefined ? { t: x.t, text: x.text } : { t: x.t, text: x.text, of: x.of }));
  return utf8(JSON.stringify({ lang: file.lang, segs }));
}

/** A translation from its file; undefined when the bytes are not one. */
export function readTranslation(bytes: Uint8Array): TranslationFile | undefined {
  const value = parse(bytes);
  if (!isMap(value) || typeof value.lang !== "string" || !Array.isArray(value.segs)) return undefined;
  const segs: TranslatedSeg[] = [];
  for (const x of value.segs) {
    const t = isMap(x) ? int(x.t) : undefined;
    if (t === undefined || !isMap(x) || typeof x.text !== "string") continue;
    segs.push(typeof x.of === "string" ? { t, text: x.text, of: x.of } : { t, text: x.text });
  }
  return { lang: value.lang, segs };
}

function parse(bytes: Uint8Array): unknown {
  const text = fromUtf8(bytes);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
