import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { blobSchema } from "./archive.ts";
import { creatorFields, withCreatorChecks } from "./creator.ts";

export const postNoteArchiveKey = (noteKey: string): string => `post-${noteKey}`;

const PostNoteMediaEntry = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  origin: s.optional(s.oneOf("archive", "pod", "local")),
  fromRef: s.optional(s.string(600)),
  posterCid: s.optional(s.string(200)),
  posterMime: s.optional(s.string(80)),
  durationMs: s.optional(s.int()),
  width: s.optional(s.int()),
  height: s.optional(s.int()),
  size: s.optional(s.int()),
  blob: s.optional(blobSchema),
});

const PostNoteReceiptEntry = s.object({
  platform: s.string(32),
  id: s.string(300),
  url: s.string(2000),
  handle: s.optional(s.string(200)),
  owner: s.optional(s.oneOf("me", "city", "delegated")),
  holder: s.optional(s.string(256)),
});

const PostNoteRecordBody = s.object({
  ...creatorFields,
  text: s.optional(s.string(100_000)),
  segments: s.array(s.string(5000), 60),
  media: s.optional(s.array(PostNoteMediaEntry, 80)),
  receipts: s.optional(s.array(PostNoteReceiptEntry, 30)),
  event: s.optional(s.string(600)),
  from: s.optional(s.array(s.string(600), 60)),
});

export const PostNotes = record("post/note", withCreatorChecks(PostNoteRecordBody));
export type PostNoteMediaRecord = Infer<typeof PostNoteMediaEntry>;
export type PostNoteReceiptRecord = Infer<typeof PostNoteReceiptEntry>;
export type PostNoteRecord = Infer<typeof PostNoteRecordBody>;
export type PostNoteItem = Item<PostNoteRecord>;

const PLATFORM_LABELS: Readonly<Record<string, string>> = {
  x: "X",
  "x-article": "X",
  twitter: "X",
  ins: "Instagram",
  instagram: "Instagram",
  bsky: "Bluesky",
  bluesky: "Bluesky",
  fb: "Facebook",
  facebook: "Facebook",
  threads: "Threads",
  farcaster: "Farcaster",
  substack: "Substack",
  "substack-note": "Substack",
  medium: "Medium",
  linkedin: "LinkedIn",
  "linkedin-article": "LinkedIn",
  reddit: "Reddit",
};

export function postPlatformLabel(platform: string): string {
  const key = platform.trim().toLowerCase();
  const known = PLATFORM_LABELS[key];
  if (known) return known;
  if (key === "") return "Web";
  return `${key.slice(0, 1).toUpperCase()}${key.slice(1)}`;
}

export function postNoteTitle(body: PostNoteRecord): string {
  const source = body.segments.find((seg) => seg.trim() !== "") ?? body.text ?? "";
  const firstLine =
    source
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find((line) => line !== "") ?? "";
  return firstLine.slice(0, 120);
}
