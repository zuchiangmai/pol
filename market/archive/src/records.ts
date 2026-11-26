// The archive's own record types, all written to the city (the shared ones,
// arc/item, arc/file, arc/hide and arc/mark, are in @pol/app-kit's kinds):
//   arc/channel  a topic, by its owner; key newKey. { title, about, status
//                open|closed } or a set { set: true } that only coordinators
//                add to. Its owner writes it again to change it.
//   arc/connect  a block or a channel placed into a channel, by who placed
//                it; key: hashes of the two refs. { chan, to } as refs;
//                { off: true } takes it out.
//   arc/edit     a block's title, caption or text, by its author; key: the
//                block's ref. One per block: written again with every field.
//   arc/comment  what someone said of a block; key newKey. { item: <its
//                ref>, text }.
//   arc/sharer   who shared a block, by its author or a coordinator of a
//                city it belongs to; key: the block's ref.
// And on this device only (ctx.data): arc/pref, how the person looks.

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
  /** The card picture was wrong: draw none. */
  bare: s.optional(s.boolean()),
});
export type Edit = Infer<typeof EditBody>;
export const Edits = record("arc/edit", EditBody);

export const SharerBody = s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) });
export const Sharers = record("arc/sharer", s.object({ sharer: SharerBody }));

// An older version kept `person` here too: an object schema lets fields it does not name through, so such a value
// is still read, and that field is no longer looked at.
export const Prefs = local("arc/pref", s.object({ space: s.optional(s.oneOf("me", "city")), tidy: s.optional(s.boolean()) }));

export const Comments = record("arc/comment", s.object({ item: s.string(600), text: s.text(2000) }));
