import { compileManuscript, type Manuscript, normalizeArticleLang } from "@pol/app-kit";
import { DIRECT_RASL_CID } from "./edited.ts";

export interface PublicArticle {
  readonly article: Manuscript;
  readonly lang: string;
  readonly cover?: { readonly cid: string; readonly w: number; readonly h: number };
}

function publicCover(header: string, page: URL, article: Manuscript): PublicArticle["cover"] {
  const value = /^cover: "([^"\s]+)"\r?$/m.exec(header)?.[1];
  if (!value) return;
  const path = value.startsWith(`${page.origin}/`) ? value.slice(page.origin.length) : value;
  const cid = /^\/\.well-known\/rasl\/([^/]+)$/.exec(path)?.[1];
  if (!cid || !DIRECT_RASL_CID.test(cid)) return;
  if (article.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && (p.cid === cid || p.photo === cid)))) return;
  const w = Number(/^coverWidth: (\d{1,5})\r?$/m.exec(header)?.[1] ?? 0);
  const h = Number(/^coverHeight: (\d{1,5})\r?$/m.exec(header)?.[1] ?? 0);
  return { cid, w, h };
}

function publicArticleFrom(text: string, page: URL): PublicArticle | undefined {
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!header) return;
  const url = /^url: "(https?:\/\/[^"\s]+)"\r?$/m.exec(header[1] ?? "")?.[1];
  const lang = /^language: "([\w-]+)"\r?$/m.exec(header[1] ?? "")?.[1];
  if (!url || !lang) return;
  const canonical = new URL(url);
  if (canonical.origin !== page.origin || canonical.pathname !== page.pathname) return;
  const wanted = page.searchParams.get("article");
  const selected = canonical.searchParams.get("article");
  if (selected !== wanted && (selected || normalizeArticleLang(wanted ?? "") !== lang)) return;
  if (wanted && wanted !== "orig" && normalizeArticleLang(wanted) !== lang) return;
  const body = text.slice(header[0].length);
  const start = body.search(/^(?:## |!\[.*\]\((?:https?:\/\/[^)\s]+)?\/\.well-known\/rasl\/[\w-]+\)\r?$)/m);
  if (start < 0) return;
  const intro = body.slice(0, start).replace(/^(?:Event|Topic): \[.*\]\(https?:\/\/\S+\.md\)\r?$/gm, "");
  const content = body.slice(start);
  const article = compileManuscript(intro + (content.startsWith("![") ? "## @0:00\n" : "") + content);
  if (!article?.title || !article.sections.length) return;
  const cover = publicCover(header[1] ?? "", page, article);
  return { article, lang, ...(cover ? { cover } : {}) };
}

export async function readPublicArticle(slug: string, language: string | null, signal: AbortSignal): Promise<PublicArticle | undefined> {
  const page = new URL(location.href);
  if (!/^https?:$/.test(page.protocol) || !slug || page.pathname !== `/archive/b/${slug}` || page.searchParams.get("article") !== language)
    return;
  const path = new URL(`${page.pathname}.md`, page.origin);
  if (language) path.searchParams.set("article", language);
  const response = await fetch(path, {
    signal,
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  if (response.status === 404 || response.status === 410) {
    const alternate = document.querySelector<HTMLLinkElement>('link[rel="alternate"][type="text/markdown"]');
    if (alternate?.href !== path.href) return;
  }
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/markdown")) throw new Error("Public article unavailable");
  const result = publicArticleFrom(await response.text(), page);
  if (!result) throw new Error("Unexpected public article");
  return result;
}
