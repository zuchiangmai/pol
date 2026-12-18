import { compileManuscript, publicationBlocks } from "@pol/app-kit";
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
  Pick<PostDraft, "id" | "format" | "title" | "lead" | "segments" | "blocks" | "updatedAt" | "lang" | "transcriptSlides"> & {
    readonly workKind?: "recap" | "article";
  };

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
