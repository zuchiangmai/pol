import { blobSchema, CardLinkSchema, type Infer, record, type Schema, s } from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";
import type { Block } from "./model.ts";

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

const blocks: Schema<readonly Block[]> = {
  is: (x): x is readonly Block[] =>
    Array.isArray(x) && x.length <= 2000 && x.every((b) => isObj(b) && typeof b.id === "string" && typeof b.type === "string"),
};
const map: Schema<Readonly<Record<string, unknown>>> = { is: (x): x is Readonly<Record<string, unknown>> => isObj(x) };

const PageBody = s.object({
  title: s.text(120),
  text: s.string(20_000),
  order: s.optional(s.int()),
  blocks: s.optional(blocks),
  pageTitle: s.optional(s.string(200)),
  home: s.optional(s.boolean()),
  slug: s.optional(s.string(80)),
  prevSlugs: s.optional(s.array(s.string(80), 32)),
  summary: s.optional(s.string(400)),
  html: s.optional(s.string(80_000)),
  date: s.optional(s.string(32)),
  pinned: s.optional(s.boolean()),
});
export type PageRecord = Infer<typeof PageBody>;
export const Pages = record("site/page", PageBody);

type AvatarRecord = { style: string; seed: string } | { file: { hash: string; mime: string; size: number; blob?: BlobRef } };
const Avatar: Schema<AvatarRecord> = {
  is: (x): x is AvatarRecord => {
    if (!isObj(x)) return false;
    if (typeof x.style === "string" && typeof x.seed === "string") return /^[A-Za-z0-9]{1,32}$/.test(x.seed);
    const f = x.file;
    return (
      isObj(f) &&
      typeof f.hash === "string" &&
      typeof f.mime === "string" &&
      typeof f.size === "number" &&
      (f.blob === undefined || blobSchema.is(f.blob))
    );
  },
};
const LinkBody = CardLinkSchema;
const cardBlocks: Schema<readonly Readonly<Record<string, unknown>>[]> = {
  is: (x): x is readonly Readonly<Record<string, unknown>>[] =>
    Array.isArray(x) && x.length <= 20 && x.every((b) => isObj(b) && (b.type === "text" || b.type === "links")),
};
const CardBody = s.object({
  name: s.string(40),
  bio: s.string(400),
  links: s.array(LinkBody, 8),
  avatar: s.optional(Avatar),
  direction: s.optional(s.string(200)),
  blocks: s.optional(cardBlocks),
});
export type CardRecord = Infer<typeof CardBody>;
export const Cards = record("site/card", CardBody);

const CoverFocalBody = s.object({
  x: s.int(),
  y: s.int(),
});
export type CoverFocalRecord = Infer<typeof CoverFocalBody>;

const CoverSnapBody = s.object({
  bg: s.string(40),
  ink: s.string(40),
  accent: s.optional(s.string(40)),
  kicker: s.optional(s.string(120)),
  headline: s.string(120),
  subline: s.optional(s.string(240)),
  coverCid: s.optional(s.string(200)),
});
export type CoverSnapRecord = Infer<typeof CoverSnapBody>;

const SiteEventBody = s.object({
  hidden: s.optional(s.boolean()),
  title: s.optional(s.string(200)),
  place: s.optional(s.string(200)),
  date: s.optional(s.string(80)),
  note: s.optional(s.string(200)),
});

const FileRefBody = s.object({ hash: s.string(200), mime: s.string(100), size: s.int(), blob: s.optional(blobSchema) });
const IndexBody = s.object({
  kind: s.optional(s.oneOf("garden", "static")),
  root: s.optional(s.string(16)),
  pages: s.optional(s.array(s.string(16), 300)),
  cids: s.optional(s.array(s.string(200), 300)),
  style: s.optional(map),
  files: s.optional(s.object({}) as Schema<Readonly<Record<string, unknown>>>),
  off: s.optional(s.boolean()),
  events: s.optional(s.record(SiteEventBody)),
  coverFocal: s.optional(CoverFocalBody),
  coverSnap: s.optional(CoverSnapBody),
  styleDna: s.optional(s.string(300)),
});
export type IndexRecord = Infer<typeof IndexBody>;
export const Indexes = record("site/index", IndexBody);

const CurationItemBody = s.object({
  ref: s.string(600),
  title: s.string(160),
  url: s.optional(s.string(2000)),
  excerpt: s.optional(s.string(400)),
  cid: s.optional(s.string(200)),
  mime: s.optional(s.string(80)),
});
export type CurationItemRecord = Infer<typeof CurationItemBody>;

const CurationBody = s.object({
  title: s.text(120),
  note: s.string(600),
  enabled: s.boolean(),
  slug: s.optional(s.string(80)),
  prevSlugs: s.optional(s.array(s.string(80), 32)),
  tags: s.optional(s.array(s.string(64), 32)),
  order: s.optional(s.int()),
  pinned: s.optional(s.boolean()),
  channelRef: s.optional(s.string(600)),
  items: s.array(CurationItemBody, 50),
});
export type CurationRecord = Infer<typeof CurationBody>;
export const Curations = record("site/curation", CurationBody);

const SiteWorkBody = s.object({
  workRef: s.string(600),
  slug: s.optional(s.string(80)),
  prevSlugs: s.optional(s.array(s.string(80), 32)),
  tags: s.optional(s.array(s.string(64), 32)),
  hidden: s.optional(s.boolean()),
});
export type SiteWorkRecord = Infer<typeof SiteWorkBody>;
export const SiteWorks = record("site/work", SiteWorkBody);

const FeaturedBody = s.object({
  handles: s.array(s.string(40), 100),
});
export type FeaturedRecord = Infer<typeof FeaturedBody>;
export const Featured = record("garden/featured", FeaturedBody);

export const fileRef = (x: unknown): Infer<typeof FileRefBody> | undefined => (FileRefBody.is(x) ? x : undefined);

export const TYPES = ["site/card", "site/page", "site/index", "site/curation", "site/work", "garden/name", "garden/featured"] as const;
export const LOCAL = ["garden/draft", "garden/studio", "garden/local"] as const;
