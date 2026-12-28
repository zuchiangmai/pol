import type { AppFiles } from "@pol/contract/app";
import type { Manuscript } from "./kinds/manuscript.ts";
import { normalizeArticleLang } from "./kinds/recap.ts";
import { type Infer, type ObjectSchema, s } from "./schema.ts";

const cids = s.array(s.text(200), 2000);
const page = { href: s.text(512), lang: s.text(35) };
const content = { body: s.text(200), images: cids };
const progress = {
  state: s.oneOf("saved", "uploading", "verifying", "verified", "failed"),
  total: s.int(),
  waiting: cids,
  failed: cids,
};

export const articleDelivery = s.object({ ...progress, ...content });
export type ArticleDelivery = Infer<typeof articleDelivery>;

export const articleReceipt = s.object({ ...page, pending: s.boolean(), delivery: articleDelivery });
type Receipt = Infer<typeof articleReceipt>;

const edition = s.object({ ...page, ...content });
export type EditionTarget = Infer<typeof edition>;
const editions = s.array(edition, 20);
export const recapDelivery = s.object({ ...progress, editions });
const recapReceipt = s.object({
  keys: s.array(s.text(200), 80),
  standalone: s.boolean(),
  pending: s.boolean(),
  delivery: recapDelivery,
});

export function articleImages(manuscript: Manuscript, cover?: string): string[] {
  const images = cover ? [cover] : [];
  for (const section of manuscript.sections) {
    for (const para of section.paragraphs) {
      if (para.kind === "figure" && para.cid) images.push(para.cid);
    }
  }
  return images;
}

function pageWork({ lang, href }: EditionTarget) {
  const path = /^\/archive\/b\/([\w-]+)\?article=([\w-]+)$/.exec(href);
  return path && path[2] === lang ? path[1] : undefined;
}

function onlyDeclaredFields(value: object, schema: ObjectSchema<unknown>) {
  return Object.keys(value).every((name) => Object.hasOwn(schema.shape ?? {}, name));
}

export function validEditions(targets: readonly EditionTarget[]): boolean {
  if (!editions.is(targets) || !targets.length) return false;
  let work: string | undefined;
  const languages = new Set<string>();
  for (const target of targets) {
    const code = pageWork(target);
    if (!onlyDeclaredFields(target, edition) || !code || (work && code !== work) || normalizeArticleLang(target.lang) !== target.lang)
      return false;
    work = code;
    const key = target.lang.toLowerCase();
    if (languages.has(key)) return false;
    languages.add(key);
  }
  return true;
}

type Files = Pick<EditionTarget, "body" | "images">;

function batchFiles(targets: readonly Files[]) {
  return new Set(targets.flatMap(({ body, images }) => [body, ...images]));
}

export function isRecapReceipt(value: unknown): value is Infer<typeof recapReceipt> {
  if (!recapReceipt.is(value) || !value.standalone || !value.keys.length) return false;
  const { delivery } = value;
  if (!onlyDeclaredFields(value, recapReceipt) || !onlyDeclaredFields(delivery, recapDelivery) || !validEditions(delivery.editions))
    return false;
  const ids = batchFiles(delivery.editions);
  const listed = [...delivery.waiting, ...delivery.failed];
  return ids.size === delivery.total && new Set(listed).size === listed.length && listed.every((id) => ids.has(id));
}

export async function editionProgress(files: Pick<AppFiles, "state">, targets: readonly Files[], recordPending: boolean) {
  const ids = [...batchFiles(targets)];
  const states = await Promise.all(ids.map((cid) => files.state(cid).catch(() => "pending")));
  const waiting = ids.filter((_, i) => states[i] === "pending" || states[i] === "absent");
  const failed = ids.filter((_, i) => states[i] === "refused");
  const state: ArticleDelivery["state"] = failed.length ? "failed" : waiting.length ? "uploading" : recordPending ? "saved" : "verifying";
  const canVerify = !recordPending && states.every((s) => s === "sent" || s === "absent");
  return { progress: { state, total: ids.length, waiting, failed }, canVerify };
}

export async function deliveryProgress(
  files: Pick<AppFiles, "state">,
  body: string,
  images: readonly string[],
  recordPending: boolean,
): Promise<ArticleDelivery> {
  const { progress } = await editionProgress(files, [{ body, images }], recordPending);
  return { ...progress, body, images };
}

export function articleTarget({ lang, href, delivery }: Receipt): EditionTarget {
  return { lang, href, body: delivery.body, images: delivery.images };
}

function matchesEdition(html: string, target: EditionTarget) {
  const article = /<article\b([^>]*)>([\s\S]*?)<\/article>/.exec(html);
  if (!article?.[1]?.includes(` data-archive-body="${target.body}"`) || !article[1].includes(` lang="${target.lang}"`)) return false;
  const images = article[2]?.match(/<img\b[^>]*>/g) ?? [];
  return (
    images.length === target.images.length &&
    images.every((tag, i) => /\ssrc="\/\.well-known\/rasl\/([\w-]+)"/.exec(tag)?.[1] === target.images[i])
  );
}

export async function verifyEditions(
  targets: readonly EditionTarget[],
  read: (path: string) => Promise<string | undefined>,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!targets.length || !targets.every(pageWork)) return false;
  let complete = true;
  for (const target of targets) {
    if (signal?.aborted) return false;
    const html = await read(target.href).catch(() => undefined);
    if (!html || !matchesEdition(html, target)) complete = false;
  }
  return complete && !signal?.aborted;
}

export async function verifyArticleReceipt(
  receipt: Receipt,
  read: (path: string) => Promise<string | undefined>,
): Promise<ArticleDelivery | undefined> {
  if (!(await verifyEditions([articleTarget(receipt)], read))) return;
  return { ...receipt.delivery, state: "verified", waiting: [], failed: [] };
}
