import { type Infer, record, s } from "@pol/app-kit";

export const NoticeBodySchema = s.object({
  title: s.optional(s.text(80)),
  text: s.string(4000),
  pinned: s.optional(s.boolean()),
});

export type NoticeBody = Infer<typeof NoticeBodySchema>;

export const Notices = record("notice/post", NoticeBodySchema);
