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
  const subtitle = article.subtitle ? field(article.subtitle, 160) : undefined;
  const lead = article.lead ? field(article.lead) : undefined;
  const sections = article.sections.map((section) => ({
    slide: section.slide,
    t: section.t,
    title: section.title ? field(section.title, 200) : undefined,
    paragraphs: section.paragraphs.map((para) => {
      const { text: _, marks: __, ...layout } = para;
      return { layout, id: field(markedText(para)) };
    }),
  }));
  return {
    lines,
    build(translated: ReadonlyMap<number, string>): Manuscript {
      const get = (id: number) => {
        const value = translated.get(id);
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
          paragraphs: section.paragraphs.map(({ layout, id }) => ({ ...layout, ...translatedText(get(id)) })),
        })),
      };
    },
  };
}
