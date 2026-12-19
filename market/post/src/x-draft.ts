import { type Infer, refusal, type Schema, s } from "@pol/app-kit";
import type { DraftTarget, PlatformStatus } from "./model.ts";
import { MAX_POST_IMAGE_BYTES } from "./video.ts";

const asset = {
  cid: s.text(256),
  mime: s.oneOf("image/jpeg", "image/png", "image/webp", "image/gif"),
  alt: s.optional(s.string(1_000)),
};

function request<T>(image: Schema<T>) {
  return s.object({
    cityHost: s.optional(s.doc(s.text(256), "Host of the city page that received this request from ZuPost.")),
    cityDid: s.doc(s.text(256), "DID of the current city."),
    viewerDid: s.doc(s.text(256), "DID of the signed-in resident requesting the save."),
    sourceId: s.doc(s.text(600), "Stable ID of the source Recap or Article edition. Reuse it for retries."),
    target: s.doc(
      s.object({
        platform: s.oneOf("x"),
        owner: s.oneOf("me", "city", "delegated"),
        holder: s.optional(s.text(256)),
        account: s.text(256),
      }),
      "Explicit X account ID and ownership, including the holder DID for a delegated account.",
    ),
    expectedHandle: s.doc(s.text(80), "X username that must match the selected account."),
    article: s.doc(
      s.object({
        title: s.text(250),
        lead: s.optional(s.string(2_000)),
        cover: s.optional(image),
        blocks: s.array(
          s.object({
            kind: s.oneOf("paragraph", "heading", "quote", "image"),
            text: s.optional(s.string(50_000)),
            html: s.optional(s.string(75_000)),
            media: s.optional(image),
            caption: s.optional(s.string(1_000)),
          }),
          500,
        ),
      }),
      "Article title, optional lead and cover, and ordered text and image blocks with captions.",
    ),
  });
}

export const wireDraft = request(s.object({ ...asset, bytesBase64: s.optional(s.text(4 * Math.ceil(MAX_POST_IMAGE_BYTES / 3))) }));
export const draftCommand = request(s.object({ ...asset, bytes: s.optional(s.bytes(MAX_POST_IMAGE_BYTES)) }));
export const draftReceipt = s.object({ id: s.text(64), account: s.text(256), url: s.text(256), handle: s.text(80) });
export type XDraftRequest = Infer<typeof draftCommand>;
export type XDraftReceipt = Infer<typeof draftReceipt>;

const handleOf = (input: string) => input.trim().replace(/^@/, "").toLowerCase();

export function exactXAccount(platforms: readonly PlatformStatus[], target: DraftTarget, expectedHandle?: string) {
  const x = platforms.find((p) => p.platform === "x");
  if (
    !x?.available ||
    !x.known ||
    x.trouble ||
    target.platform !== "x" ||
    !target.account ||
    (target.owner === "delegated") !== Boolean(target.holder)
  ) {
    throw refusal("Reconnect the selected X account.");
  }
  const matches = x.accounts.filter(
    (a) => a.platform === "x" && a.owner === target.owner && a.id === target.account && a.holder === target.holder,
  );
  const account = matches[0];
  if (
    matches.length !== 1 ||
    !account?.handle ||
    account.broken ||
    (expectedHandle !== undefined && handleOf(account.handle) !== handleOf(expectedHandle))
  ) {
    throw refusal("Check the selected X account before saving this draft.");
  }
  return account;
}

type Image = NonNullable<XDraftRequest["article"]["cover"]>;

export async function prepareXDraft(
  article: XDraftRequest["article"],
  put: (bytes: Uint8Array, mime: string) => Promise<{ cid: string; type: string }>,
) {
  if (!article.blocks.length) throw refusal("Write something first.");
  let length = 0;
  for (const block of article.blocks) {
    if (block.kind === "image" ? !block.media || block.text || block.html : !block.text?.trim() || block.media || block.caption) {
      throw refusal("Check every text and image block before saving this draft.");
    }
    length += block.text?.length ?? 0;
  }
  if (length > 100_000) throw refusal("Article exceeds X’s 100,000-character limit.");
  const media = new Map<string, { cid: string; mime: string }>();
  const materialize = async (item: Image) => {
    const local = item.bytes;
    if (local && !local.byteLength) throw refusal("An image is empty.");
    const stored = local ? await put(local, item.mime) : { cid: item.cid, type: item.mime };
    const prev = media.get(item.cid);
    if (!stored.cid || stored.type !== item.mime || (prev && (prev.cid !== stored.cid || prev.mime !== stored.type))) {
      throw refusal("The image changed. Check the original and try again.");
    }
    const result = { cid: stored.cid, mime: stored.type };
    media.set(item.cid, result);
    return { ...result, ...(item.alt ? { alt: item.alt } : {}) };
  };
  const cover = article.cover ? await materialize(article.cover) : undefined;
  const blocks = [];
  for (const b of article.blocks) {
    if (b.kind === "image" && b.media) {
      blocks.push({ kind: b.kind, media: await materialize(b.media), ...(b.caption ? { caption: b.caption } : {}) });
    } else {
      blocks.push({ kind: b.kind, text: b.text ?? "", ...(b.html ? { html: b.html } : {}) });
    }
  }
  return {
    article: {
      title: article.title,
      ...(article.lead ? { lead: article.lead } : {}),
      ...(cover ? { cover } : {}),
      blocks,
      draftOnly: true,
    },
    media: [...media.values()],
  };
}
