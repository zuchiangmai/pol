import type { Infer } from "@pol/app-kit";
import type { PostSnapshot } from "../model.ts";
import { exactXAccount, wireDraft, type XDraftReceipt, type XDraftRequest } from "../x-draft.ts";

type WireImage = NonNullable<Infer<typeof wireDraft>["article"]["cover"]>;

export async function saveFromZuPost(
  raw: unknown,
  snapshot: PostSnapshot,
  save: ((input: XDraftRequest) => Promise<XDraftReceipt>) | undefined,
  decode: (encoded: string) => Uint8Array,
): Promise<XDraftReceipt> {
  if (!save) throw new Error("Update Post to save X drafts.");
  if (!wireDraft.is(raw)) throw new Error("Check the article and image sizes.");
  if (
    !snapshot.me ||
    raw.viewerDid !== snapshot.me ||
    !snapshot.cityDid ||
    raw.cityDid !== snapshot.cityDid ||
    raw.cityHost !== window.location.host
  ) {
    throw new Error("City session mismatch.");
  }
  exactXAccount(snapshot.platforms, raw.target, raw.expectedHandle);
  const image = (item: WireImage) => ({
    cid: item.cid,
    mime: item.mime,
    ...(item.alt ? { alt: item.alt } : {}),
    ...(item.bytesBase64 ? { bytes: decode(item.bytesBase64) } : {}),
  });
  const article = raw.article;
  const result = await save({
    cityHost: raw.cityHost,
    cityDid: raw.cityDid,
    viewerDid: raw.viewerDid,
    sourceId: raw.sourceId,
    expectedHandle: raw.expectedHandle,
    target: raw.target,
    article: {
      title: article.title,
      ...(article.lead ? { lead: article.lead } : {}),
      ...(article.cover ? { cover: image(article.cover) } : {}),
      blocks: article.blocks.map(({ media, ...block }) => ({
        ...block,
        ...(media ? { media: image(media) } : {}),
      })),
    },
  });
  if (!/^[1-9]\d*$/.test(result.id) || result.account !== raw.target.account) throw new Error("Check X Drafts before trying again.");
  return result;
}
