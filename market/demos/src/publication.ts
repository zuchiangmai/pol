import { type ArchivePublication, compileManuscript, type PublicationBlock, publicationBlocks, publicationBody } from "@pol/app-kit";
import { blobRef } from "@pol/zu";
import { archiveDeckCid, type DemosDeliverable, isPlainRecord, previewDeliverable } from "./model.ts";

type Figure = ArchivePublication["figures"][number];
type Jpeg = { readonly bytes: Uint8Array; readonly width: number; readonly height: number };
interface Deck {
  readonly count: number;
  renderSlideJpeg(page: number, width: number): Promise<Jpeg | undefined>;
  close(): void;
}

export interface SlideSource {
  readonly read: (cid: string) => Promise<Uint8Array | undefined>;
  readonly open: (bytes: Uint8Array) => Promise<Deck | undefined>;
  readonly store: (image: Jpeg) => Promise<unknown>;
}

interface Publication {
  readonly title: string;
  readonly lead: string;
  readonly text: string;
  readonly blocks: readonly PublicationBlock[];
  readonly pages: readonly number[];
}

const figureRef = /!\[[^\n]*?\]\((?:slide|photo):/g;
const chapterCue = /^##\s+.+?\s+@\d{1,3}(?::\d{2}){1,2}(?:\s+#\d+)?\s*$/m;

export function publicationFor(draft: DemosDeliverable): Publication | null | undefined {
  if (draft.kind !== "archive_batch") return;
  const preview = previewDeliverable(draft);
  if (preview.kind !== "archive_batch" || !preview.manuscript) return;
  const markdown = preview.manuscript;
  const references = markdown.match(figureRef)?.length ?? 0;
  if (!references && !chapterCue.test(markdown)) return;
  const article = compileManuscript(markdown, { forPublication: true });
  if (!article) return null;
  const title = article.title || draft.title;
  const lead = (article.lead || preview.lead?.trim() || "").replace(/^\[\d{1,3}(?::\d{2}){1,2}\]\s+/, "");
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
  return { title, lead: lead === title ? "" : lead, blocks, text: publicationBody(article), pages };
}

export async function prepareFigures(
  draft: DemosDeliverable,
  pages: readonly number[],
  source: SlideSource | undefined,
  allowed: () => boolean,
): Promise<Figure[] | undefined> {
  if (!pages.length) return [];
  const cid = archiveDeckCid(draft);
  if (!source || !cid || !allowed()) return;
  const bytes = await source.read(cid);
  if (!bytes || !allowed()) return;
  const deck = await source.open(bytes);
  if (!deck) return;
  try {
    if (pages.some((n) => !Number.isSafeInteger(n) || n < 1 || n > deck.count)) return;
    const figures: Figure[] = [];
    for (const slide of pages) {
      if (!allowed()) return;
      const image = await deck.renderSlideJpeg(slide, 1600);
      if (!image?.bytes.length || !allowed()) return;
      const type = "image/jpeg";
      const blob = blobRef(image.bytes, type);
      const stored = await source.store(image);
      if (!isPlainRecord(stored) || stored.cid !== blob.ref.toString() || stored.mime !== type || stored.size !== blob.size || !allowed())
        return;
      figures.push({ slide, cid: stored.cid, type, size: image.bytes.length, w: image.width, h: image.height, blob });
    }
    return figures;
  } finally {
    deck.close();
  }
}

export function articleBlocks(publication: Publication, figures: readonly Figure[]) {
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
