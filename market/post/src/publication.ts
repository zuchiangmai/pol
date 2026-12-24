import {
  type ArchivePublication,
  compileManuscript,
  detectArticleLang,
  type Manuscript,
  type PublicationBlock,
  publicationBlocks,
  publicationBody,
} from "@pol/app-kit";
import {
  ARTICLE_BLOCK_LIMIT,
  type ArticleBlock,
  creditsOf,
  type MaterialItem,
  materialEvent,
  type PostDraft,
  type PostRelations,
} from "./model.ts";

export type ArticleSource = PostRelations &
  Pick<
    PostDraft,
    "id" | "workKind" | "format" | "title" | "subtitle" | "lead" | "segments" | "blocks" | "updatedAt" | "lang" | "transcriptSlides"
  >;

export function archivedPublication(item: MaterialItem): ArticleSource | undefined {
  const publication = item.publication;
  if (!publication || !item.fullText) return;
  const article = compileManuscript(item.fullText, { forPublication: true });
  if (!article || article.title || article.lead) return;
  const pages = new Map(publication.figures.map((f) => [f.slide, f]));
  if (pages.size !== publication.figures.length) return;
  const blocks: ArticleBlock[] = [];
  for (const { slide, ...block } of publicationBlocks(article)) {
    if (
      blocks.length >= ARTICLE_BLOCK_LIMIT ||
      (block.html?.length ?? 0) > 12000 ||
      (block.text?.length ?? 0) > 5000 ||
      (block.caption?.length ?? 0) > 400
    )
      return;
    const id = `publication-${blocks.length}`;
    if (block.kind !== "image") {
      blocks.push({ id, ...block });
      continue;
    }
    const page = slide && pages.get(slide);
    if (!page) return;
    blocks.push({
      id,
      ...block,
      media: {
        cid: page.cid,
        mime: page.type,
        size: page.size,
        width: page.w,
        height: page.h,
        alt: block.caption || item.title,
        origin: item.source === "private" ? "pod" : "archive",
        fromRef: item.ref,
      },
    });
  }
  const event = materialEvent(item);
  return {
    ...creditsOf(item),
    id: item.ref,
    workKind: event ? "recap" : "article",
    format: "article",
    title: item.title,
    lead: publication.lead ?? "",
    blocks,
    segments: [],
    updatedAt: item.at,
    ...(event ? { event } : {}),
    from: [item.ref],
  };
}

export interface DraftPublication {
  readonly title: string;
  readonly lead: string;
  readonly lang: string;
  readonly text: string;
  readonly article: Manuscript;
  readonly blocks: readonly PublicationBlock[];
  readonly pages: readonly number[];
}

const figureRef = /!\[[^\n]*?\]\((?:slide|photo):/g;
const chapterCue = /^##\s+.+?\s+@\d{1,3}(?::\d{2}){1,2}(?:\s+#\d+)?\s*$/m;

export function parseDraftPublication(opts: {
  readonly title: string;
  readonly markdown: string | undefined;
  readonly lead?: string | undefined;
  readonly lang?: string | undefined;
}): DraftPublication | null | undefined {
  const { markdown } = opts;
  if (!markdown) return;
  const references = markdown.match(figureRef)?.length ?? 0;
  if (!references && !chapterCue.test(markdown)) return;
  const article = compileManuscript(markdown, { forPublication: true });
  if (!article) return null;
  const title = article.title || opts.title;
  const lead = (article.lead || opts.lead?.trim() || "").replace(/^\[\d{1,3}(?::\d{2}){1,2}\]\s+/, "");
  const blocks = publicationBlocks(article);
  const images = blocks.filter((b) => b.kind === "image");
  const pages = [...new Set(images.flatMap((b) => (b.slide ? [b.slide] : [])))];
  if (
    references !== images.length ||
    images.some((b) => !b.slide || (b.caption?.length ?? 0) > 400) ||
    pages.length > 80 ||
    lead.length > 2000 ||
    blocks.some((b) => (b.html?.length ?? 0) > 12000 || (b.text?.length ?? 0) > 5000)
  )
    return null;
  const lang = detectArticleLang(blocks, lead, opts.lang);
  return { title, lead: lead === title ? "" : lead, lang, article, blocks, text: publicationBody(article), pages };
}

type PublicationFigure = Pick<ArchivePublication["figures"][number], "slide" | "cid" | "type" | "size" | "w" | "h">;

export function publicationArticleBlocks(publication: DraftPublication, figures: readonly PublicationFigure[]) {
  const byPage = new Map(figures.map((f) => [f.slide, f]));
  return publication.blocks.map(({ slide, ...block }) => {
    const image = slide && byPage.get(slide);
    if (!image) return block;
    return {
      ...block,
      media: {
        cid: image.cid,
        mime: image.type,
        size: image.size,
        width: image.w,
        height: image.h,
        origin: "local" as const,
        alt: block.caption ?? "",
      },
    };
  });
}
