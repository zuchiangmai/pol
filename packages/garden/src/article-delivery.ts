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
  readonly type: string;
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

type Problem = "missing" | "read" | "integrity" | "decode" | "manuscript" | "reference";
class DeliveryProblem extends Error {
  readonly stage: Problem;
  constructor(stage: Problem) {
    super(stage);
    this.stage = stage;
  }
}

export function createArticleDelivery(
  read: ReadBlobBytes,
  renderedPage?: (deck: string, page: number) => Promise<string | undefined>,
  repairPhoto?: (body: string, photo: string) => Promise<string | undefined>,
  present?: (cid: Cid) => boolean,
  observe?: (body: string, stage: Problem | "recovered", position: number) => void,
) {
  const problems = new Map<string, string>();
  function report(body: string, stage: Problem | "recovered", position: number) {
    if (!observe) return;
    if (stage === "recovered") {
      if (!problems.delete(body)) return;
    } else {
      const fingerprint = `${stage}/${position}`;
      if (problems.get(body) === fingerprint) return;
      keep(problems, body, fingerprint, 1024);
    }
    observe(body.slice(0, 20), stage, position);
  }
  const pictures = new Map<string, ImageSize>();
  const articles = new Map<string, Manuscript>();
  const checking = new Map<string, Promise<ImageSize | undefined>>();

  async function bytes(key: string, limit: number) {
    const cid = Cid.parse(key);
    if (cid.codec !== RAW || cid.toString() !== key) throw new DeliveryProblem("integrity");
    const data = await read(cid, limit);
    if (!data) throw new DeliveryProblem(present?.(cid) ? "read" : "missing");
    if (!data.length || data.length > limit || !cid.matches(data)) throw new DeliveryProblem("integrity");
    return data;
  }

  async function inspect(key: string) {
    const data = await bytes(key, 32 * 1024 * 1024);
    const meta = probeImageMeta(data);
    if (!meta || meta.w * meta.h > 40_000_000) throw new DeliveryProblem("decode");
    const picture = await loadImage(Buffer.from(data)).catch(() => undefined);
    if (!picture?.width || !picture.height) throw new DeliveryProblem("decode");
    const size = { w: meta.w, h: meta.h, type: meta.type };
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
    if (data.length !== ref.size) throw new DeliveryProblem("integrity");
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(data));
    } catch {
      throw new DeliveryProblem("manuscript");
    }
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

  async function verify(revision: ArticleRevision, selection: Selection, cursor: { position: number }): Promise<DeliveredArticle> {
    const current = revision.ref === selection.current;
    const deck = current ? selection.deck : revision.deck;
    const manuscript = await document(revision.ref, current ? selection.pages : revision.pages);
    if (!manuscript) throw new DeliveryProblem("manuscript");
    const slides = new Map(current ? selection.slides : [...selection.slides].filter(([page]) => revision.helpers?.has(page)));
    const photos = new Map(selection.photos);
    const refs = new Map<string, number>();
    if (revision.cover) refs.set(revision.cover, 0);
    cursor.position = 0;
    for (const block of publicationBlocks(manuscript)) {
      if (block.kind !== "image") continue;
      cursor.position++;
      if (block.slide && !block.cid && !slides.has(block.slide) && deck && renderedPage) {
        const cid = await renderedPage(deck, block.slide);
        if (cid) slides.set(block.slide, cid);
      }
      if (block.photo && !block.cid && !photos.has(block.photo) && repairPhoto) {
        const recovered = await repairPhoto(revision.ref.cid, block.photo);
        if (recovered && selection.photos.get(recovered) === recovered) photos.set(block.photo, recovered);
      }
      const cid = publishedImageCid(block, photos, slides);
      if (!cid) throw new DeliveryProblem("reference");
      if (!refs.has(cid)) refs.set(cid, cursor.position);
    }
    const images = new Map<string, ImageSize>();
    for (const [key, position] of refs) {
      cursor.position = position;
      const size = await picture(key);
      if (!size) throw new DeliveryProblem("decode");
      images.set(key, size);
    }
    return { ...revision, manuscript, images, slides, photos };
  }

  async function resolve(selection: Selection) {
    const { current, cover, prior = [] } = selection;
    for (const rev of [{ ref: current, cover }, ...prior]) {
      if (rev.ref.by !== current.by || rev.ref.key !== current.key || rev.ref.lang !== current.lang) continue;
      const cursor = { position: -1 };
      try {
        const article = await verify(rev, selection, cursor);
        report(rev.ref.cid, "recovered", -1);
        return article;
      } catch (error) {
        report(rev.ref.cid, error instanceof DeliveryProblem ? error.stage : "read", cursor.position);
      }
    }
    return;
  }

  return { resolve };
}
