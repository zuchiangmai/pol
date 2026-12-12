import { cleanManuscript, fromUtf8, type Manuscript, utf8 } from "@pol/app-kit";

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
