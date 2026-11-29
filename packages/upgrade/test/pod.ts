import { blobSchema, record, s } from "@pol/app-kit";

const FileAt = s.object({
  path: s.string(300),
  hash: s.string(64),
  mime: s.string(80),
  size: s.int(),
  cid: s.optional(s.string(200)),
  blob: s.optional(blobSchema),
});

export const Shows = record(
  "pod/show",
  s.object({
    title: s.text(80),
    about: s.string(2000),
    author: s.optional(s.string(200)),
    email: s.optional(s.string(254)),
    lang: s.optional(s.string(35)),
    category: s.optional(s.string(40)),
    explicit: s.optional(s.boolean()),
    cover: s.optional(FileAt),
    guid: s.optional(s.string(100)),
  }),
);

export const Episodes = record(
  "pod/episode",
  s.object({
    show: s.string(600),
    title: s.text(120),
    about: s.string(4000),
    audio: s.optional(s.string(2000)),
    at: s.int(),
    dur: s.optional(s.int()),
    n: s.optional(s.int()),
    season: s.optional(s.int()),
    type: s.optional(s.oneOf("full", "trailer", "bonus")),
    file: s.optional(FileAt),
  }),
);
