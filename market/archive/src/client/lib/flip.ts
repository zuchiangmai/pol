import { stillTranslates, translationLang } from "@pol/app-kit";
import { buildAlignPayload, draftFlips, evenFlips, parseAlignResult, segMatchText } from "../../flip-align.ts";
import type { ArcFlipSet, ArcTape, ArcTapeSeg } from "../../model.ts";
import { clock, speaker } from "./tape.ts";

export { legacyCityPair, manuscriptLang } from "../../article-languages.ts";
export { buildAlignPayload, draftFlips, evenFlips, parseAlignResult, segMatchText };

export const TR_LANGS: readonly string[] = [
  "en",
  "zh-Hans",
  "zh-Hant",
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
  const lastSegEnd = segs.reduce((m, s) => Math.max(m, s.t + Math.max(1000, s.d || 0)), 0);
  const secs: { k: number; n: number; t0: number; t1: number; idx: number[]; again: boolean }[] = [];
  const firstT = fs[0]?.t ?? 0;
  if (segs.length > 0 && firstT > 0 && (segs[0]?.t ?? 0) < firstT) {
    secs.push({ k: -1, n: 0, t0: 0, t1: firstT, idx: [], again: false });
  }
  const endBound = flip.src === "auto" ? Math.max(flip.end, lastSegEnd) : flip.end;
  for (let k = 0; k < fs.length; k++) {
    const f = fs[k];
    if (!f) continue;
    secs.push({
      k,
      n: f.page,
      t0: f.t,
      t1: k + 1 < fs.length ? (fs[k + 1]?.t ?? endBound) : endBound,
      idx: [],
      again: false,
    });
  }
  let j = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (!s) continue;
    while (j + 1 < secs.length && s.t >= (secs[j + 1]?.t0 ?? Number.POSITIVE_INFINITY)) j++;
    const cur = secs[j];
    const inRange = cur && s.t >= cur.t0 && (flip.src === "auto" && j === secs.length - 1 ? s.t <= cur.t1 : s.t < cur.t1);
    if (inRange) cur.idx.push(i);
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

export const gapOf = (a: string, b: string): string => (!a || !b || TIGHT.test(a.slice(-1)) || TIGHT.test(b[0] ?? "") ? "" : " ");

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

type LanguageKeys = Pick<ReadonlySet<string>, "has" | "keys">;

export function firstLang(kept: LanguageKeys, chosen: string | undefined, mine: string): string {
  if (chosen && kept.has(translationLang(chosen))) return translationLang(chosen);
  const own = translationLang(mine);
  const family = own.startsWith("zh") ? ["zh-Hant", "zh-Hans"] : [own.split("-")[0] ?? ""];
  for (const code of [own, ...family, "en", "zh-Hans"]) if (code && kept.has(code)) return code;
  for (const code of kept.keys()) if (code) return code;
  return "";
}

type Translations = NonNullable<ReturnType<ArcTape["langs"]["get"]>>;

function translated(map: Translations, s: ArcTapeSeg): string {
  const hit = map.get(s.t);
  return hit?.text.trim() && stillTranslates(hit.of, s.text) ? hit.text : "";
}

export function transcriptLanguages(tp: ArcTape | undefined): ReadonlyMap<string, boolean> {
  const languages = new Map<string, boolean>();
  if (!tp) return languages;
  for (const [lang, map] of tp.langs) {
    if (!lang) continue;
    let kept = 0;
    for (const s of tp.segs) if (translated(map, s)) kept++;
    if (kept) languages.set(lang, kept === tp.segs.length);
  }
  return languages;
}

export function trLines(tp: ArcTape, lang: string): TrLine[] {
  const map = tp.langs.get(lang);
  return tp.segs.map((s) => {
    const tr = lang ? (map ? translated(map, s) : "") : s.text;
    return { ...s, tr, state: tr ? "ok" : "none" };
  });
}

export function endonym(code: string): string {
  try {
    return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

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
        const body = line.tr || "…";
        const who = line.sp ? speaker(tp, line.sp, t) : "";
        out.push(who ? `[${clock(line.t)}] ${who}: ${body}` : `[${clock(line.t)}] ${body}`);
      }
      out.push("");
    }
  } else {
    for (const line of lines) {
      const body = line.tr || "…";
      const who = line.sp ? speaker(tp, line.sp, t) : "";
      out.push(who ? `[${clock(line.t)}] ${who}: ${body}` : `[${clock(line.t)}] ${body}`);
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
}
