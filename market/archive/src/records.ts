import { type Infer, local, record, s } from "@pol/app-kit";

export const Channels = record(
  "arc/channel",
  s.object({
    title: s.text(80),
    about: s.optional(s.string(400)),
    status: s.optional(s.oneOf("open", "closed")),
    set: s.optional(s.boolean()),
  }),
);

export const Connects = record("arc/connect", s.object({ chan: s.string(600), to: s.string(600), off: s.optional(s.boolean()) }));

const Pic = s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int() });

const EditBody = s.object({
  title: s.optional(s.string(120)),
  body: s.optional(s.string(20_000)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
  pic: s.optional(Pic),
  bare: s.optional(s.boolean()),
});
export type Edit = Infer<typeof EditBody>;
export const Edits = record("arc/edit", EditBody);

export const SharerBody = s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) });
export const Sharers = record("arc/sharer", s.object({ sharer: SharerBody }));

export const Prefs = local("arc/pref", s.object({ space: s.optional(s.oneOf("me", "city")), tidy: s.optional(s.boolean()) }));

export const Comments = record("arc/comment", s.object({ item: s.string(600), text: s.text(2000) }));
