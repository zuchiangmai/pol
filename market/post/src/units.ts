// Pure order-invariant projection unit for `@pol-market/post`: folds public
// `post/note` records signed to the city into `PublishedNote` items sorted newest
// first. Verified with `checkUnit` in tests.

import {
  blobSchema,
  EMPTY_PATHS,
  entriesOf,
  type HeldRecord,
  type Infer,
  type Item,
  isReading,
  latest,
  type Paths,
  record,
  s,
  type Unit,
} from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";
import type { ExternalReceipt, MediaAttachment, MediaOrigin, PublishedNote } from "./model.ts";

const MediaItemBody = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  origin: s.optional(s.oneOf("archive", "pod", "local")),
  fromRef: s.optional(s.string(600)),
  blob: s.optional(blobSchema),
});

const ReceiptBody = s.object({
  platform: s.oneOf("bsky", "farcaster", "x", "ins"),
  id: s.string(300),
  url: s.string(2000),
});

export const NoteBody = s.object({
  text: s.optional(s.string(20_000)),
  segments: s.array(s.string(5000), 25),
  media: s.optional(s.array(MediaItemBody, 20)),
  receipts: s.optional(s.array(ReceiptBody, 10)),
  event: s.optional(s.string(600)),
  from: s.optional(s.array(s.string(600), 40)),
});

export type NoteRecord = Infer<typeof NoteBody>;
export const Notes = record("post/note", NoteBody);

function toPublishedNote(item: Item<NoteRecord>): PublishedNote {
  const media: MediaAttachment[] = (item.body.media ?? []).map((m) => ({
    cid: m.cid,
    mime: m.mime,
    ...(m.alt !== undefined ? { alt: m.alt } : {}),
    ...(m.origin !== undefined ? { origin: m.origin as MediaOrigin } : {}),
    ...(m.fromRef !== undefined ? { fromRef: m.fromRef } : {}),
  }));
  const receipts: ExternalReceipt[] = (item.body.receipts ?? []).map((r) => ({
    platform: r.platform as SocialPlatform,
    id: r.id,
    url: r.url,
  }));
  return {
    key: item.key,
    cid: item.cid,
    by: item.by,
    at: item.at,
    pending: item.pending,
    segments: item.body.segments,
    media,
    receipts,
    ...(item.body.event !== undefined ? { event: item.body.event } : {}),
    ...(item.body.from !== undefined && item.body.from.length > 0 ? { from: item.body.from } : {}),
  };
}

/** Pure order-invariant fold over `post/note` records in `city`. */
export function postNotesUnit(city: string): Unit<Paths<HeldRecord>, readonly PublishedNote[]> {
  return {
    key: "post.notes",
    reads: [{ to: city, type: "post/note" }],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, rec) {
      if (rec.header.to !== city || rec.header.type !== "post/note") return state;
      if (isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, (r) => r);
    },
    view(state) {
      const notes: PublishedNote[] = [];
      for (const entry of entriesOf(state)) {
        const parsed = Notes.parse(entry.value);
        if (parsed) notes.push(toPublishedNote(parsed));
      }
      return notes.sort((a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
    },
  };
}
