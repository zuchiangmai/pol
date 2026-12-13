import { cleanManuscript, fromUtf8, type Manuscript, type ManuscriptPara, utf8 } from "@pol/app-kit";

export interface ArticleFile extends Manuscript {
  readonly lang: string;
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

export const articleBytes = (lang: string, article: Manuscript): Uint8Array => utf8(JSON.stringify({ lang, ...article }));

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
  return article ? { lang: value.lang, ...article } : undefined;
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
