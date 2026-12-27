import { loadImage } from "@napi-rs/canvas";
import { probeImageMeta } from "@pol/app-kit";
import {
  cleanManuscript,
  type DeckArticleRef,
  type Manuscript,
  normalizeArticleLang,
  publicationBlocks,
  publishedImageCid,
} from "@pol/app-kit/kinds";
import { Cid, RAW } from "@pol/zu";
import type { ReadBlobBytes } from "./seo.ts";

export interface ArticleRevision {
  readonly ref: DeckArticleRef;
  readonly deck?: string | undefined;
  readonly pages?: number | undefined;
  readonly helpers?: ReadonlySet<number> | undefined;
  readonly cover?: string | undefined;
}

interface ImageSize {
  readonly w: number;
  readonly h: number;
}

export interface DeliveredArticle extends ArticleRevision {
  readonly manuscript: Manuscript;
  readonly images: ReadonlyMap<string, ImageSize>;
  readonly slides: ReadonlyMap<number, string>;
  readonly photos: ReadonlyMap<string, string>;
}

interface Selection {
  readonly current: DeckArticleRef;
  readonly cover?: string | undefined;
  readonly pages?: number | undefined;
  readonly deck?: string | undefined;
  readonly prior?: readonly ArticleRevision[] | undefined;
  readonly photos: ReadonlyMap<string, string>;
  readonly slides: ReadonlyMap<number, string>;
}

export type ArticleDelivery = ReturnType<typeof createArticleDelivery>;

function keep<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  if (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export function createArticleDelivery(
  read: ReadBlobBytes,
  renderedPage?: (deck: string, page: number) => Promise<string | undefined>,
  repairPhoto?: (body: string, photo: string) => Promise<string | undefined>,
  present?: (cid: Cid) => boolean,
) {
  const pictures = new Map<string, ImageSize>();
  const articles = new Map<string, Manuscript>();
  const checking = new Map<string, Promise<ImageSize | undefined>>();

  async function bytes(key: string, limit: number) {
    const cid = Cid.parse(key);
    if (cid.codec !== RAW || cid.toString() !== key) return;
    const data = await read(cid, limit);
    if (data?.length && data.length <= limit && cid.matches(data)) return data;
  }

  async function inspect(key: string) {
    const data = await bytes(key, 32 * 1024 * 1024);
    if (!data) return;
    const meta = probeImageMeta(data);
    if (!meta || meta.w * meta.h > 40_000_000) return;
    const picture = await loadImage(Buffer.from(data));
    if (!picture.width || !picture.height) return;
    const size = { w: meta.w, h: meta.h };
    keep(pictures, key, size, 4096);
    return size;
  }

  function picture(key: string) {
    const hit = pictures.get(key);
    if (hit && present?.(Cid.parse(key))) return hit;
    let task = checking.get(key);
    if (!task) {
      task = inspect(key).finally(() => checking.delete(key));
      checking.set(key, task);
    }
    return task;
  }

  async function document(ref: DeckArticleRef, pages?: number) {
    const key = [ref.cid, ref.lang, ref.size, pages].join("/");
    const cached = articles.get(key);
    if (cached && present?.(Cid.parse(ref.cid))) return cached;
    const data = await bytes(ref.cid, 524288);
    if (!data || data.length !== ref.size) return;
    const raw: unknown = JSON.parse(new TextDecoder().decode(data));
    if (
      raw &&
      typeof raw === "object" &&
      "lang" in raw &&
      typeof raw.lang === "string" &&
      raw.lang &&
      ref.lang &&
      (normalizeArticleLang(raw.lang) ?? raw.lang).toLowerCase() !== (normalizeArticleLang(ref.lang) ?? ref.lang).toLowerCase()
    )
      return;
    const doc = cleanManuscript(raw, pages || undefined);
    if (!doc || !raw || typeof raw !== "object" || !("sections" in raw) || !Array.isArray(raw.sections)) return;
    const paragraphs = raw.sections.flatMap((section) => section?.paragraphs ?? []);
    const cleaned = doc.sections.flatMap((s) => s.paragraphs);
    if (paragraphs.length !== cleaned.length || paragraphs.some((p, i) => p?.kind === "figure" && cleaned[i]?.kind !== "figure")) return;
    keep(articles, key, doc, 256);
    return doc;
  }

  async function verify(revision: ArticleRevision, selection: Selection): Promise<DeliveredArticle | undefined> {
    const current = revision.ref === selection.current;
    const deck = current ? selection.deck : revision.deck;
    const manuscript = await document(revision.ref, current ? selection.pages : revision.pages);
    if (!manuscript) return;
    const slides = new Map(current ? selection.slides : [...selection.slides].filter(([page]) => revision.helpers?.has(page)));
    const photos = new Map(selection.photos);
    const refs = new Set<string>();
    if (revision.cover) refs.add(revision.cover);
    for (const block of publicationBlocks(manuscript)) {
      if (block.kind !== "image") continue;
      if (block.slide && !block.cid && !slides.has(block.slide) && deck && renderedPage) {
        const cid = await renderedPage(deck, block.slide);
        if (cid) slides.set(block.slide, cid);
      }
      if (block.photo && !block.cid && !photos.has(block.photo) && repairPhoto) {
        const recovered = await repairPhoto(revision.ref.cid, block.photo);
        if (recovered && selection.photos.get(recovered) === recovered) photos.set(block.photo, recovered);
      }
      const cid = publishedImageCid(block, photos, slides);
      if (!cid) return;
      refs.add(cid);
    }
    const images = new Map<string, ImageSize>();
    for (const key of refs) {
      const size = await picture(key);
      if (!size) return;
      images.set(key, size);
    }
    return { ...revision, manuscript, images, slides, photos };
  }

  async function resolve(selection: Selection) {
    const { current, cover, prior = [] } = selection;
    for (const rev of [{ ref: current, cover }, ...prior]) {
      if (rev.ref.by !== current.by || rev.ref.key !== current.key || rev.ref.lang !== current.lang) continue;
      const article = await verify(rev, selection).catch(() => undefined);
      if (article) return article;
    }
    return;
  }

  return { resolve };
}
