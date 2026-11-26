// Record schemas for `@pol-market/bulletin`.

import { type Infer, record, s } from "@pol/app-kit";

/** A notice as 布告栏 keeps it; earlier notices may also carry a `title`. */
export const NoticeBodySchema = s.object({
  title: s.optional(s.text(80)),
  text: s.string(4000),
  pinned: s.optional(s.boolean()),
});

export type NoticeBody = Infer<typeof NoticeBodySchema>;

export const Notices = record("notice/post", NoticeBodySchema);
