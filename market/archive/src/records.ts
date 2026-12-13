import { blobSchema, type Infer, local, record, s } from "@pol/app-kit";
import { CatalogBody, TidyInput } from "./catalog.ts";
import { AUTO_EVENTS, AUTO_TAG_LENGTH, AUTO_TAGS, ORDER_MAX } from "./model.ts";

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

const AutoBody = s.object({
  events: s.array(s.string(600), AUTO_EVENTS),
  tags: s.array(s.string(AUTO_TAG_LENGTH), AUTO_TAGS),
});
export type AutoRecord = Infer<typeof AutoBody>;
export const AutoCollects = record("arc/auto", AutoBody);

const OrderBody = s.object({ items: s.array(s.string(600), ORDER_MAX) });
export type OrderRecord = Infer<typeof OrderBody>;
export const Orders = record("arc/order", OrderBody);

const Pic = s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int(), blob: s.optional(blobSchema) });

const CachePack = s.object({
  file: s.string(200),
  size: s.int(),
  chars: s.int(),
  author: s.optional(s.string(160)),
  blob: s.optional(blobSchema),
});

const EditBody = s.object({
  catalog: s.optional(CatalogBody),
  title: s.optional(s.string(120)),
  body: s.optional(s.string(20_000)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
  pic: s.optional(Pic),
  pics: s.optional(s.array(Pic, 12)),
  cache: s.optional(CachePack),
  bare: s.optional(s.boolean()),
});
export type Edit = Infer<typeof EditBody>;
export const Edits = record("arc/edit", EditBody);

export const SharerBody = s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) });
export const Sharers = record("arc/sharer", s.object({ sharer: SharerBody }));

const DeckFileRef = s.object({
  cid: s.string(200),
  type: s.string(120),
  size: s.int(),
  name: s.optional(s.string(120)),
  blob: s.optional(blobSchema),
});

const DeckBody = s.object({
  title: s.text(120),
  pages: s.int(),
  files: s.array(DeckFileRef, 200),
  take: s.optional(s.string(600)),
  cover: s.optional(Pic),
  event: s.optional(s.string(600)),
  about: s.optional(s.string(1000)),
  private: s.optional(s.boolean()),
  sharer: s.optional(SharerBody),
  from: s.optional(s.array(s.string(600), 60)),
});
export type DeckRecord = Infer<typeof DeckBody>;
export const Decks = record("arc/deck", DeckBody);

const FlipBody = s.object({
  flips: s.array(s.object({ t: s.int(), page: s.int() }), 2000),
  end: s.int(),
  src: s.optional(s.oneOf("auto", "hand", "live")),
});
export type FlipRecord = Infer<typeof FlipBody>;
export const Flips = record("arc/flip", FlipBody);

const TrBody = s.object({
  take: s.string(600),
  lang: s.string(40),
  file: s.string(200),
  size: s.int(),
  blob: s.optional(blobSchema),
});
export type TrRecord = Infer<typeof TrBody>;
export const Translations = record("arc/tr", TrBody);

const ArtBody = s.object({
  deck: s.string(600),
  lang: s.string(40),
  file: s.string(200),
  size: s.int(),
  blob: s.optional(blobSchema),
});
export type ArtRecord = Infer<typeof ArtBody>;
export const Articles = record("arc/article", ArtBody);

const Job = s.object({
  id: s.text(64),
  city: s.text(600),
  by: s.text(600),
  title: s.string(120),
  input: TidyInput,
});
export type CatalogJob = Infer<typeof Job>;

export const Prefs = local(
  "arc/pref",
  s.object({
    space: s.optional(s.oneOf("me", "city")),
    tidy: s.optional(s.boolean()),
    job: s.optional(Job),
    tr: s.optional(s.string(35)),
    stt: s.optional(s.array(s.object({ take: s.string(600), n: s.int(), job: s.string(200) }), 2000)),
  }),
);
export const STT_KEY = "stt";

export const Comments = record("arc/comment", s.object({ item: s.string(600), text: s.text(2000) }));
