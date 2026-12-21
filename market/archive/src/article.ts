import {
  cleanManuscript,
  fillTranscriptGaps,
  fromUtf8,
  type Infer,
  type Manuscript,
  type ManuscriptPara,
  s,
  transcriptGaps,
  utf8,
} from "@pol/app-kit";
import type { ArcBlock, ArcTape } from "./model.ts";

export const captionLines = s.array(s.object({ t: s.int(), d: s.int(), text: s.text(5000), sp: s.string(200) }), 12000);

const Supplement = s.object({ source: s.text(200), segs: captionLines });
export interface LinkedArticle extends Manuscript {
  readonly supplement?: Infer<typeof Supplement>;
}

export interface ArticleFile extends LinkedArticle {
  readonly lang: string;
}

export function readingTape(deck: ArcBlock, tape: ArcTape | undefined, paired?: ArcBlock): ArcTape | undefined {
  if (!tape || tape.reel || !tape.source || tape.id !== deck.take || (tape.text && !tape.segs.length)) return tape;
  const manuscripts = deck.articles ?? paired?.articles;
  for (const manuscript of manuscripts?.values() ?? []) {
    const extra = manuscript.supplement;
    if (!extra || extra.source !== tape.source) continue;
    const segs = fillTranscriptGaps(tape.segs, extra.segs, transcriptGaps(tape.segs, tape.dur));
    if (segs.length > tape.segs.length) return { ...tape, segs };
  }
  return tape;
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

export const articleBytes = (lang: string, article: LinkedArticle): Uint8Array => utf8(JSON.stringify({ lang, ...article }));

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
  const article = cleanManuscript(value);
  const supplement = Supplement.is(value.supplement) ? value.supplement : undefined;
  return article ? { lang: value.lang, ...article, ...(supplement ? { supplement } : {}) } : undefined;
}

export function restoreFigureMetadata(article: Manuscript, previous?: Manuscript): Manuscript {
  if (!previous) return article;
  const key = (p: ManuscriptPara) => (p.photo ? "photo:" + p.photo : p.slide ? "slide:" + p.slide : "cid:" + p.cid);
  const media = new Map<string, ManuscriptPara | undefined>();
  for (const section of previous.sections) {
    for (const p of section.paragraphs) {
      if (p.kind !== "figure") continue;
      const ref = key(p);
      media.set(ref, media.has(ref) ? undefined : p);
    }
  }
  if (!media.size) return article;
  return {
    ...article,
    sections: article.sections.map((section) => ({
      ...section,
      paragraphs: section.paragraphs.map((p) => {
        const old = p.kind === "figure" && media.get(key(p));
        if (!old) return p;
        const { text: _text, marks: _marks, links: _links, t: _time, ...metadata } = old;
        return { ...metadata, ...p };
      }),
    })),
  };
}
