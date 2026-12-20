import {
  cleanManuscript,
  fillTranscriptGaps,
  fromUtf8,
  type Infer,
  type Manuscript,
  type ManuscriptPara,
  RECAP_SUBTITLE_MAX,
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
        const { text: _text, marks: _marks, t: _time, ...metadata } = old;
        return { ...metadata, ...p };
      }),
    })),
  };
}

function markedText({ marks, text }: ManuscriptPara): string {
  for (const [start, end] of [...(marks ?? [])].reverse()) {
    text = `${text.slice(0, start)}**${text.slice(start, end)}**${text.slice(end)}`;
  }
  return text;
}

function translatedText(raw: string): Pick<ManuscriptPara, "text" | "marks"> {
  const marks: [number, number][] = [];
  let text = "";
  for (const [i, part] of raw.split("**").entries()) {
    if (i % 2 && part) marks.push([text.length, text.length + part.length]);
    text += part;
  }
  return { text, ...(marks.length ? { marks } : {}) };
}

export function articleFields(article: Manuscript) {
  const lines: { t: number; text: string; limit: number }[] = [];
  const field = (text: string, limit = 4000) => lines.push({ t: lines.length, text, limit }) - 1;
  const title = article.title ? field(article.title, 200) : undefined;
  const subtitle = article.subtitle ? field(article.subtitle, RECAP_SUBTITLE_MAX) : undefined;
  const lead = article.lead ? field(article.lead) : undefined;
  const sections = article.sections.map((section) => ({
    slide: section.slide,
    t: section.t,
    title: section.title ? field(section.title, 200) : undefined,
    paragraphs: section.paragraphs.map((para) => {
      const { text, marks: _marks, alt, cite, ...layout } = para;
      return {
        layout,
        textId: text.trim() ? field(markedText(para)) : undefined,
        altId: alt?.trim() ? field(alt, 1000) : undefined,
        citeId: cite?.trim() ? field(cite, 200) : undefined,
      };
    }),
  }));
  return {
    lines,
    build(translated: ReadonlyMap<number, string>): Manuscript {
      const get = (id: number) => {
        const value = translated.get(id)?.trim();
        if (!value) throw new Error("Couldn’t generate. Try again.");
        return value;
      };
      return {
        ...(title !== undefined ? { title: get(title) } : {}),
        ...(subtitle !== undefined ? { subtitle: get(subtitle) } : {}),
        ...(lead !== undefined ? { lead: get(lead) } : {}),
        sections: sections.map((section) => ({
          slide: section.slide,
          t: section.t,
          ...(section.title !== undefined ? { title: get(section.title) } : {}),
          paragraphs: section.paragraphs.map(({ layout, textId, altId, citeId }) => ({
            ...layout,
            ...(textId !== undefined ? translatedText(get(textId)) : { text: "" }),
            ...(altId !== undefined ? { alt: get(altId) } : {}),
            ...(citeId !== undefined ? { cite: get(citeId) } : {}),
          })),
        })),
      };
    },
  };
}
