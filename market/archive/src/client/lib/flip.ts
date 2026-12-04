import { stillTranslates, translationLang } from "@pol/app-kit";
import type { ArcArticle, ArcArticlePara, ArcArticleSec, ArcFlip, ArcFlipSet, ArcTape, ArcTapeSeg } from "../../model.ts";
import { clock, speaker } from "./tape.ts";

/** Supported target languages for AI transcript translation. */
export const TR_LANGS: readonly string[] = [
  "zh-Hans",
  "zh-Hant",
  "en",
  "th",
  "ja",
  "ko",
  "vi",
  "id",
  "hi",
  "es",
  "fr",
  "de",
  "pt",
  "ru",
  "my",
];

interface DeckSection {
  readonly k: number;
  readonly n: number;
  readonly t0: number;
  readonly t1: number;
  readonly idx: number[];
  readonly again: boolean;
}

interface DeckParagraph {
  readonly t: number;
  readonly list: number[];
}

interface TrLine {
  readonly t: number;
  readonly d: number;
  readonly sp: string;
  readonly text: string;
  readonly tr: string;
  readonly state: "ok" | "none";
}

/** Groups transcript segments into slide sections according to `flip`, and reports pages never shown. */
export function sections(
  segs: readonly ArcTapeSeg[],
  flip: ArcFlipSet | undefined,
  pages: number,
): { readonly secs: readonly DeckSection[]; readonly missing: readonly number[] } {
  if (!flip || flip.flips.length === 0) {
    const missing = Array.from({ length: Math.max(0, pages) }, (_, i) => i + 1);
    return { secs: [], missing };
  }
  const fs = flip.flips;
  const secs: { k: number; n: number; t0: number; t1: number; idx: number[]; again: boolean }[] = fs.map((f, k) => ({
    k,
    n: f.page,
    t0: f.t,
    t1: k + 1 < fs.length ? (fs[k + 1]?.t ?? flip.end) : flip.end,
    idx: [],
    again: false,
  }));
  let j = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (!s) continue;
    while (j + 1 < secs.length && s.t >= (secs[j + 1]?.t0 ?? Number.POSITIVE_INFINITY)) j++;
    const cur = secs[j];
    if (cur && s.t >= cur.t0 && s.t < cur.t1) cur.idx.push(i);
  }
  const seen = new Set<number>();
  for (const s of secs) {
    if (s.n > 0) {
      s.again = seen.has(s.n);
      seen.add(s.n);
    }
  }
  const missing: number[] = [];
  for (let n = 1; n <= pages; n++) if (!seen.has(n)) missing.push(n);
  return { secs, missing };
}

const TIGHT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff01-\uff60]/u;

/** Space or empty string needed between two adjacent transcript fragments. */
export const gapOf = (a: string, b: string): string => (!a || !b || TIGHT.test(a.slice(-1)) || TIGHT.test(b[0] ?? "") ? "" : " ");

/** Computes join separators between consecutive transcript segments, healing mid-word splits. */
export function joins(segs: readonly ArcTapeSeg[]): string[] {
  const count = new Map<string, number>();
  for (const s of segs) {
    for (const w of s.text.match(/[A-Za-z]+/g) ?? []) {
      const k = w.toLowerCase();
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  const freq = (w: string): number => count.get(w.toLowerCase()) ?? 0;
  return segs.map((s, i) => {
    if (i === 0) return "";
    const prev = segs[i - 1]?.text ?? "";
    if (/^[.,;:!?…，。、；：！？]/.test(s.text) || !gapOf(prev, s.text)) return "";
    const a = /([A-Za-z]+)$/.exec(prev);
    const b = /^([a-z]+)/.exec(s.text);
    if (a && b && prev.length >= 60 && freq(`${a[1]}${b[1]}`) > 0 && !(freq(a[1] ?? "") > 3 && freq(b[1] ?? "") > 3)) return "";
    return " ";
  });
}

/** Splits a section's segment indices into paragraphs whenever speech pauses at least `pause` ms. */
export function paragraphs(segs: readonly ArcTapeSeg[], idx: readonly number[], pause = 2000): DeckParagraph[] {
  const out: DeckParagraph[] = [];
  let cur: DeckParagraph | null = null;
  let end = Number.NEGATIVE_INFINITY;
  for (const i of idx) {
    const s = segs[i];
    if (!s) continue;
    if (!cur || s.t - end >= pause) {
      cur = { t: s.t, list: [] };
      out.push(cur);
    }
    cur.list.push(i);
    end = Math.max(end, s.t + (s.d || 0));
  }
  return out;
}

/**
 * The transcript language a reader opens on: the one last chosen on this device ("" for the original) when this
 * transcript has it, else the reader's own language when the transcript is kept in it, else the original ("").
 */
export function firstLang(kept: ReadonlyMap<string, unknown>, chosen: string | undefined, mine: string): string {
  if (chosen === "") return "";
  if (chosen !== undefined && kept.has(translationLang(chosen))) return translationLang(chosen);
  const own = translationLang(mine);
  return kept.has(own) ? own : "";
}

/**
 * Projects a recording's transcript segments into `lang`: a line is `ok` when a translation of the sentence now said
 * at its moment is kept, `none` when there is none or the sentence has changed since (the reader sees the original).
 */
export function trLines(tp: ArcTape, lang: string): TrLine[] {
  const map = lang ? tp.langs.get(lang) : undefined;
  return tp.segs.map((s) => {
    if (!lang) return { ...s, tr: s.text, state: "ok" };
    const hit = map?.get(s.t);
    if (!hit || hit.text.trim() === "" || !stillTranslates(hit.of, s.text)) return { ...s, tr: "", state: "none" };
    return { ...s, tr: hit.text, state: "ok" };
  });
}

/** Native endonym for a BCP-47 language code (e.g. `ja` -> `日本語`). */
export function endonym(code: string): string {
  try {
    return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const STOP = new Set(
  (
    "the a an and or of to in on for is are was were be been it its this that these those with as at by from we you i me my they them he she " +
    "our your their there here so but if not no yes do does did done have has had can will would could should just like um uh yeah okay ok right one two " +
    "what which who how when where than then also about into more most very really kind sort thing things going get got make made say said know think want " +
    "see look let well now all some any much many way lot"
  ).split(" "),
);

function words(s: string): string[] {
  const out: string[] = [];
  for (const w of String(s || "")
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? []) {
    if (w.length > 2 && !STOP.has(w)) out.push(w);
  }
  for (const run of String(s || "").match(/[\p{Script=Han}]+/gu) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  }
  return out;
}

const WIN = 3;
const SKIP = 0.8;
const CHANGE = 0.05;
const JUMP = 3;

function vecOf(ws: readonly string[], df: ReadonlyMap<string, number>, nDocs: number): Map<string, number> {
  const c = new Map<string, number>();
  for (const w of ws) c.set(w, (c.get(w) ?? 0) + 1);
  let z = 0;
  for (const [w, k] of c) {
    const x = k * Math.log(nDocs / (1 + (df.get(w) ?? 0)));
    c.set(w, x);
    z += x * x;
  }
  const norm = Math.sqrt(z) || 1;
  for (const [w, x] of c) c.set(w, x / norm);
  return c;
}

const dot = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number => {
  let s = 0;
  for (const [w, x] of a) s += x * (b.get(w) ?? 0);
  return s;
};

/** Suggests monotonic slide page-turn timestamps by TF-IDF DP alignment of slide text against transcript lines. */
export function draftFlips(
  texts: readonly string[],
  segs: readonly ArcTapeSeg[],
): { readonly flips: readonly ArcFlip[]; readonly end: number } | null {
  const m = texts.length;
  const n = segs.length;
  if (m === 0 || n === 0) return null;
  const lastSeg = segs[n - 1];
  if (!lastSeg) return null;
  const end = lastSeg.t + Math.max(1000, lastSeg.d || 0);
  const docs = texts.map(words);
  const sent = segs.map((s) => words(s.text));
  const df = new Map<string, number>();
  const nDocs = m + n;
  for (const d of [...docs, ...sent]) {
    for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  }
  const pVecs = docs.map((d) => vecOf(d, df, nDocs));
  const sim = sent.map((_, i) => {
    const v = vecOf(sent.slice(i, i + WIN).flat(), df, nDocs);
    return pVecs.map((p) => dot(v, p));
  });
  if (!sim.some((row) => row.some((x) => x > 0))) return null;
  const f = Array.from({ length: n }, () => new Float64Array(m).fill(Number.NEGATIVE_INFINITY));
  const back = Array.from({ length: n }, () => new Int32Array(m));
  const f0 = f[0];
  if (!f0) return null;
  for (let j = 0; j < m; j++) f0[j] = (sim[0]?.[j] ?? 0) - SKIP * j;
  for (let i = 1; i < n; i++) {
    const prevRow = f[i - 1];
    const curRow = f[i];
    const backRow = back[i];
    if (!prevRow || !curRow || !backRow) continue;
    for (let j = 0; j < m; j++) {
      let best = prevRow[j] ?? Number.NEGATIVE_INFINITY;
      let arg = j;
      for (let k = Math.max(0, j - JUMP - 1); k < j; k++) {
        const cand = (prevRow[k] ?? Number.NEGATIVE_INFINITY) - CHANGE - SKIP * (j - k - 1);
        if (cand > best) {
          best = cand;
          arg = k;
        }
      }
      curRow[j] = best + (sim[i]?.[j] ?? 0);
      backRow[j] = arg;
    }
  }
  const lastRow = f[n - 1];
  let bestJ = 0;
  for (let k = 1; k < m; k++) {
    if (
      (lastRow?.[k] ?? Number.NEGATIVE_INFINITY) - SKIP * (m - 1 - k) >
      (lastRow?.[bestJ] ?? Number.NEGATIVE_INFINITY) - SKIP * (m - 1 - bestJ)
    ) {
      bestJ = k;
    }
  }
  const path = new Array<number>(n);
  for (let i = n - 1, cur = bestJ; i >= 0; i--) {
    path[i] = cur;
    cur = back[i]?.[cur] ?? 0;
  }
  const flips: ArcFlip[] = [];
  for (let i = 0; i < n; i++) {
    const page = (path[i] ?? 0) + 1;
    const prev = flips[flips.length - 1];
    const seg = segs[i];
    if (!seg) continue;
    if (!prev || prev.page !== page) flips.push({ t: seg.t, page });
  }
  return flips.length > 0 ? { flips, end } : null;
}

/** Builds an even-duration fallback page-turn schedule when slide text cannot be matched (e.g. image-only decks). */
export function evenFlips(pages: number, totalMs: number): ArcFlipSet | undefined {
  const n = Math.max(1, Math.min(pages, 2000));
  const end = Math.max(n * 1000, Math.round(totalMs));
  const step = Math.max(1000, Math.floor(end / n));
  const flips: ArcFlip[] = [];
  for (let i = 0; i < n; i++) flips.push({ t: i * step, page: i + 1 });
  return { flips, end: Math.max(end, (flips.at(-1)?.t ?? 0) + 1000), src: "auto" };
}

function sectionParas(
  tp: ArcTape | undefined,
  sec: DeckSection,
  lines: readonly TrLine[],
  trLang: string,
  seps: readonly string[],
): ArcArticlePara[] {
  const out: ArcArticlePara[] = [];
  for (const p of tp ? paragraphs(tp.segs, sec.idx) : []) {
    let text = "";
    let prev = "";
    for (let pos = 0; pos < p.list.length; pos++) {
      const segIdx = p.list[pos] ?? -1;
      const line = lines[segIdx];
      if (!line) continue;
      const piece = trLang && line.state !== "none" ? line.tr : line.text;
      const sep = pos === 0 ? "" : trLang ? gapOf(prev, piece) : (seps[segIdx] ?? " ");
      text += `${sep}${piece}`;
      prev = piece;
    }
    const clean = text.trim();
    if (clean) out.push({ t: p.t, text: clean });
  }
  return out;
}

/** The transcript as said, slide by slide in paragraphs: what the reader has before an edited transcript is kept. */
export function plainArticle(
  tp: ArcTape | undefined,
  secs: readonly DeckSection[],
  lines: readonly TrLine[],
  trLang: string,
  seps: readonly string[],
): ArcArticle {
  const sections: ArcArticleSec[] = [];
  for (const sec of secs) {
    const paras = sectionParas(tp, sec, lines, trLang, seps);
    if (paras.length > 0) sections.push({ slide: sec.n, t: paras[0]?.t ?? sec.t0, paragraphs: paras });
  }
  return { sections };
}

/** A request to edit part of a talk's transcript. */
export interface ArticleRequest {
  readonly mode: "article";
  readonly lang: string;
  readonly sections: readonly { readonly page: number; readonly t0: number; readonly text: string }[];
}

/** Requests that edit a talk's transcript slide by slide, each at most about `max` characters so one answer can hold it. */
export function articleRequests(secs: readonly DeckSection[], lines: readonly TrLine[], trLang: string, max = 3000): ArticleRequest[] {
  const out: ArticleRequest[] = [];
  let cur: { page: number; t0: number; text: string }[] = [];
  let size = 0;
  const flush = (): void => {
    if (cur.length > 0) out.push({ mode: "article", lang: trLang, sections: cur });
    cur = [];
    size = 0;
  };
  for (const sec of secs) {
    let piece: string[] = [];
    let pieceT = sec.t0;
    for (const i of sec.idx) {
      const line = lines[i];
      if (!line) continue;
      const row = `[${line.t}] ${trLang && line.state !== "none" ? line.tr : line.text}`;
      if (size + row.length > max && (piece.length > 0 || cur.length > 0)) {
        if (piece.length > 0) cur.push({ page: sec.n, t0: pieceT, text: piece.join("\n") });
        flush();
        piece = [];
      }
      if (piece.length === 0) pieceT = line.t;
      piece.push(row);
      size += row.length + 1;
    }
    if (piece.length > 0) cur.push({ page: sec.n, t0: pieceT, text: piece.join("\n") });
  }
  flush();
  return out;
}

/**
 * One edited transcript from the answers to `articleRequests`: each slide's section takes the edited paragraphs that
 * start within its time, and keeps its plain paragraphs where no answer covered it, so no slide's words are lost.
 */
export function joinArticle(
  tp: ArcTape | undefined,
  secs: readonly DeckSection[],
  lines: readonly TrLine[],
  trLang: string,
  seps: readonly string[],
  answers: readonly ArcArticle[],
): ArcArticle {
  const edited = answers.flatMap((a) => a.sections.flatMap((s) => s.paragraphs)).sort((a, b) => a.t - b.t);
  const sections: ArcArticleSec[] = [];
  for (const sec of secs) {
    const mine = edited.filter((p) => p.t >= sec.t0 && p.t < sec.t1);
    const paras = mine.length > 0 ? mine : sectionParas(tp, sec, lines, trLang, seps);
    if (paras.length > 0) sections.push({ slide: sec.n, t: paras[0]?.t ?? sec.t0, paragraphs: paras });
  }
  return { sections };
}

/** Builds a compact AI alignment payload sampling long transcripts into at most 240 time-anchored windows. */
export function buildAlignPayload(
  slideTexts: readonly string[],
  segs: readonly ArcTapeSeg[],
): {
  readonly mode: "align";
  readonly slides: readonly { readonly page: number; readonly text: string }[];
  readonly segs: readonly { readonly t: number; readonly text: string }[];
} {
  const slides = slideTexts.slice(0, 120).map((text, idx) => ({ page: idx + 1, text: text.slice(0, 280) }));
  const step = Math.max(1, Math.ceil(segs.length / 240));
  const sampled: { t: number; text: string }[] = [];
  for (let i = 0; i < segs.length; i += step) {
    const chunk = segs.slice(i, i + step);
    const first = chunk[0];
    if (!first) continue;
    sampled.push({
      t: first.t,
      text: chunk
        .map((s) => s.text)
        .join(" ")
        .slice(0, 240),
    });
  }
  return { mode: "align", slides, segs: sampled };
}

/** Parses and validates the JSON response returned by `design({ mode: "align" })`. */
export function parseAlignResult(raw: unknown): readonly ArcFlip[] | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { flips?: unknown }).flips)) return null;
  const out: ArcFlip[] = [];
  for (const item of (raw as { flips: unknown[] }).flips) {
    if (!item || typeof item !== "object") continue;
    const x = item as { t?: unknown; page?: unknown };
    if (typeof x.t !== "number" || typeof x.page !== "number") continue;
    const t = Math.max(0, Math.round(x.t));
    const page = Math.trunc(x.page);
    const prev = out[out.length - 1];
    if (prev && (t <= prev.t || page === prev.page)) continue;
    out.push({ t, page });
  }
  return out.length > 0 ? out : null;
}

/** Plain-text export of a slide transcript organized by slide section in the currently active language. */
export function formatDeckTranscriptText(
  tp: ArcTape,
  secs: readonly DeckSection[],
  lines: readonly TrLine[],
  title: string,
  trLang: string,
  t: (s: string, v?: Record<string, unknown>) => string,
): string {
  const out: string[] = [];
  const head = title.trim();
  if (head) out.push(head);
  if (trLang) out.push(endonym(trLang));
  if (out.length > 0) out.push("");
  if (secs.length > 0) {
    for (const sec of secs) {
      const label = sec.n > 0 ? t("Page {n}", { n: sec.n }) : t("No slide");
      out.push(`=== ${label} (${clock(sec.t0)}–${clock(sec.t1)}) ===`);
      for (const idx of sec.idx) {
        const line = lines[idx];
        if (!line) continue;
        const body = trLang && line.state !== "none" ? line.tr : line.text;
        const who = line.sp ? speaker(tp, line.sp, t) : "";
        out.push(who ? `[${clock(line.t)}] ${who}: ${body}` : `[${clock(line.t)}] ${body}`);
      }
      out.push("");
    }
  } else {
    for (const line of lines) {
      const body = trLang && line.state !== "none" ? line.tr : line.text;
      const who = line.sp ? speaker(tp, line.sp, t) : "";
      out.push(who ? `[${clock(line.t)}] ${who}: ${body}` : `[${clock(line.t)}] ${body}`);
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
}
