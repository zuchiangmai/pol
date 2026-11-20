// The shape of a show (pod/show) and its episodes (pod/episode), as 播客 read
// them before it was taken out of pol (2026-11-21). The upgrade still carries
// a person's V0.2 podcast into these records, which the host's feed service
// reads, so the converted bodies are checked against this shape.

import { blobSchema, record, s } from "@pol/app-kit";

const FileAt = s.object({
  path: s.string(300),
  hash: s.string(64),
  mime: s.string(80),
  size: s.int(),
  /** The file's CID, and its blob reference. */
  cid: s.optional(s.string(200)),
  blob: s.optional(blobSchema),
});

export const Shows = record(
  "pod/show",
  s.object({
    title: s.text(80),
    about: s.string(2000),
    /** Who hosts it (V0.2: 主播). */
    author: s.optional(s.string(200)),
    /** Public in the feed, for platforms to claim the show. */
    email: s.optional(s.string(254)),
    lang: s.optional(s.string(35)),
    /** One of Apple's first-level categories. */
    category: s.optional(s.string(40)),
    explicit: s.optional(s.boolean()),
    cover: s.optional(FileAt),
    /** podcast:guid, set once from the feed's address. */
    guid: s.optional(s.string(100)),
  }),
);

export const Episodes = record(
  "pod/episode",
  s.object({
    /** The show's ref. */
    show: s.string(600),
    title: s.text(120),
    about: s.string(4000),
    /** Where the audio is, http(s). */
    audio: s.optional(s.string(2000)),
    /** When it came out, in milliseconds. */
    at: s.int(),
    /** Length in seconds. */
    dur: s.optional(s.int()),
    n: s.optional(s.int()),
    season: s.optional(s.int()),
    type: s.optional(s.oneOf("full", "trailer", "bonus")),
    /** The audio file, kept on the city's host. */
    file: s.optional(FileAt),
  }),
);
