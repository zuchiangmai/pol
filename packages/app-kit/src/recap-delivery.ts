import type { AppFiles } from "@pol/contract/app";
import type { Manuscript } from "./kinds/manuscript.ts";
import { type Infer, s } from "./schema.ts";

const cids = s.array(s.text(200), 2000);

export const articleDelivery = s.object({
  state: s.oneOf("saved", "uploading", "verifying", "verified", "failed"),
  body: s.text(200),
  images: cids,
  total: s.int(),
  waiting: cids,
  failed: cids,
});
export type ArticleDelivery = Infer<typeof articleDelivery>;

export const articleReceipt = s.object({
  href: s.text(512),
  lang: s.text(35),
  pending: s.boolean(),
  delivery: articleDelivery,
});
type Receipt = Infer<typeof articleReceipt>;

export function articleImages(manuscript: Manuscript, cover?: string): string[] {
  const images = cover ? [cover] : [];
  for (const section of manuscript.sections) {
    for (const para of section.paragraphs) {
      if (para.kind === "figure" && para.cid) images.push(para.cid);
    }
  }
  return images;
}

export async function deliveryProgress(
  files: Pick<AppFiles, "state">,
  body: string,
  images: readonly string[],
  recordPending: boolean,
): Promise<ArticleDelivery> {
  const ids = [...new Set([body, ...images])];
  const states = await Promise.all(ids.map((cid) => files.state(cid).catch(() => "absent")));
  const waiting = ids.filter((_, i) => states[i] === "pending" || states[i] === "absent");
  const failed = ids.filter((_, i) => states[i] === "refused");
  const state = failed.length ? "failed" : waiting.length ? "uploading" : recordPending ? "saved" : "verifying";
  return { state, body, images, total: ids.length, waiting, failed };
}

export async function verifyArticleReceipt(
  receipt: Receipt,
  read: (path: string) => Promise<string | undefined>,
): Promise<ArticleDelivery | undefined> {
  const { lang, href, delivery } = receipt;
  const path = /^\/archive\/b\/[\w-]+\?article=([\w-]+)$/.exec(href);
  if (!path || path[1] !== lang) return;
  const html = await read(href).catch(() => undefined);
  if (!html) return;
  const article = /<article\b([^>]*)>([\s\S]*?)<\/article>/.exec(html);
  if (!article?.[1]?.includes(` data-archive-body="${delivery.body}"`) || !article[1].includes(` lang="${lang}"`)) return;
  const images = [...(article[2] ?? "").matchAll(/<img\b[^>]*\ssrc="\/\.well-known\/rasl\/([\w-]+)"/g)];
  if (images.length !== delivery.images.length || !images.every((match, i) => match[1] === delivery.images[i])) return;
  return { ...delivery, state: "verified", waiting: [], failed: [] };
}
