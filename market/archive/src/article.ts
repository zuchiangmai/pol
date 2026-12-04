import { fromUtf8, utf8 } from "@pol/app-kit";
import type { ArcArticle, ArcArticlePara, ArcArticleSec } from "./model.ts";

/** An edited transcript's file: the language it is in ("" the recording's own) and its sections, slide by slide. */
export interface ArticleFile extends ArcArticle {
  readonly lang: string;
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const ms = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined);

/** The sections an edited transcript keeps from untrusted input: paragraphs with text, each at a moment; empty sections dropped. */
export function cleanArticle(raw: unknown, maxSlide = Number.POSITIVE_INFINITY): ArcArticle | undefined {
  if (!isMap(raw) || !Array.isArray(raw.sections)) return undefined;
  const sections: ArcArticleSec[] = [];
  for (const sec of raw.sections) {
    if (!isMap(sec)) continue;
    const slide = Math.trunc(Number(sec.slide) || 0);
    const at = ms(sec.t) ?? 0;
    const paragraphs: ArcArticlePara[] = [];
    for (const p of Array.isArray(sec.paragraphs) ? sec.paragraphs : []) {
      if (!isMap(p) || typeof p.text !== "string") continue;
      const text = p.text.replace(/\s+/g, " ").trim().slice(0, 4000);
      if (text !== "") paragraphs.push({ t: ms(p.t) ?? at, text });
    }
    if (paragraphs.length === 0) continue;
    sections.push({ slide: slide >= 0 && slide <= maxSlide ? slide : 0, t: paragraphs[0]?.t ?? at, paragraphs });
  }
  return sections.length > 0 ? { sections } : undefined;
}

/** An edited transcript's file, made the same way every time. */
export function articleBytes(file: ArticleFile): Uint8Array {
  const sections = file.sections.map((s) => ({ slide: s.slide, t: s.t, paragraphs: s.paragraphs.map((p) => ({ t: p.t, text: p.text })) }));
  return utf8(JSON.stringify({ lang: file.lang, sections }));
}

/** An edited transcript from its file; undefined when the bytes are not one. */
export function readArticle(bytes: Uint8Array): ArticleFile | undefined {
  const text = fromUtf8(bytes);
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isMap(value) || typeof value.lang !== "string") return undefined;
  const article = cleanArticle(value);
  return article ? { lang: value.lang, sections: article.sections } : undefined;
}
