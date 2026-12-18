import {
  type ArchivePublication,
  compileManuscript,
  detectArticleLang,
  type Manuscript,
  type PublicationBlock,
  publicationBlocks,
  publicationBody,
} from "@pol/app-kit";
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

export interface Publication {
  readonly title: string;
  readonly lead: string;
  readonly lang: string;
  readonly text: string;
  readonly article: Manuscript;
  readonly blocks: readonly PublicationBlock[];
  readonly pages: readonly number[];
}

export function imageDimensions(bytes: Uint8Array): { readonly w: number; readonly h: number } | undefined {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const w = view.getUint32(16, false);
    const h = view.getUint32(20, false);
    return w > 0 && h > 0 ? { w, h } : undefined;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      const marker = bytes[offset];
      if (marker === undefined || marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
        offset++;
        continue;
      }
      if (offset + 2 >= bytes.length) break;
      const len = ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset + 2] ?? 0);
      if (len < 2 || offset + 1 + len > bytes.length) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 8 >= bytes.length) break;
        const h = ((bytes[offset + 4] ?? 0) << 8) | (bytes[offset + 5] ?? 0);
        const w = ((bytes[offset + 6] ?? 0) << 8) | (bytes[offset + 7] ?? 0);
        return w > 0 && h > 0 ? { w, h } : undefined;
      }
      offset += 1 + len;
    }
  }
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const tag = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
    if (tag === "VP8X") {
      const w = 1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16));
      const h = 1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16));
      return w > 0 && h > 0 ? { w, h } : undefined;
    }
    if (tag === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const w = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
      const h = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
      return w > 0 && h > 0 ? { w, h } : undefined;
    }
    if (tag === "VP8L" && bytes[20] === 0x2f) {
      const b0 = bytes[21] ?? 0;
      const b1 = bytes[22] ?? 0;
      const b2 = bytes[23] ?? 0;
      const b3 = bytes[24] ?? 0;
      const w = 1 + (b0 | ((b1 & 0x3f) << 8));
      const h = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      return w > 0 && h > 0 ? { w, h } : undefined;
    }
  }
  return undefined;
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
  const lang = detectArticleLang(blocks, lead, preview.lang);
  return { title, lead: lead === title ? "" : lead, lang, article, blocks, text: publicationBody(article), pages };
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
