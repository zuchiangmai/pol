// The records of a person's site, as 园地 writes and reads them. Three are
// app-kit's (kinds/site.ts) and keep their shape: a page still has a title and
// a plain text, so garden's reader at /@name (packages/garden device.ts), which
// knows nothing of blocks, still shows it; what V0.2's editor adds rides in
// fields of its own, which a schema lets through. One is new:
//
//   site/page   key: the page's id (a-z, 0-9). Adds the page's blocks, its
//               exact title (V0.2 allows an empty one for the home page and
//               up to 200 characters), and `home` on the home page.
//   site/card   key "card". Adds the avatar: a drawn one (style, seed) or a
//               picture of the person's own (a file); and what V0.2's card
//               had besides (its direction, its blocks of text and links),
//               which a card carried over from V0.2 keeps and signs again.
//   site/index  key "site": one published version of the whole site, its
//               home page, its pages in the contents' order (each by the CID
//               of the page record it was published with), its style and
//               the files its pages show. Every publish writes it again, so
//               its versions are the site's history; taking the site down
//               is a version that says `off`.
//
// A file a record names (a listed picture or video, an avatar picture) also
// carries `blob`, the reference ctx.files gave: what lets the city's host take
// the file. Records written before files were carried have none.

import { blobSchema, type Infer, record, type Schema, s } from "@pol/app-kit";
import type { Block } from "@pol/app-kit/views/garden";
import type { BlobRef } from "@pol/zu";

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** Blocks as V0.2 shapes them: an id, a kind, and the rest as that kind has it (cleaned before signing, model.ts cleanBlock). */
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
const LinkBody = s.object({ label: s.text(40), url: s.string(2000) });
/** V0.2's card blocks (lib/card-core.ts): text { title, text } and links { title, links }. */
const cardBlocks: Schema<readonly Readonly<Record<string, unknown>>[]> = {
  is: (x): x is readonly Readonly<Record<string, unknown>>[] =>
    Array.isArray(x) && x.length <= 20 && x.every((b) => isObj(b) && (b.type === "text" || b.type === "links")),
};
const CardBody = s.object({
  name: s.text(40),
  bio: s.string(400),
  links: s.array(LinkBody, 8),
  avatar: s.optional(Avatar),
  direction: s.optional(s.string(200)),
  blocks: s.optional(cardBlocks),
});
export type CardRecord = Infer<typeof CardBody>;
export const Cards = record("site/card", CardBody);

const FileRefBody = s.object({ hash: s.string(200), mime: s.string(100), size: s.int(), blob: s.optional(blobSchema) });
const IndexBody = s.object({
  kind: s.optional(s.oneOf("garden", "static")),
  root: s.optional(s.string(16)),
  pages: s.optional(s.array(s.string(16), 300)),
  cids: s.optional(s.array(s.string(200), 300)),
  style: s.optional(map),
  /** By path: "/media/<cid>" for a page's pictures, the site's own paths for an uploaded one. */
  files: s.optional(s.object({}) as Schema<Readonly<Record<string, unknown>>>),
  off: s.optional(s.boolean()),
});
export type IndexRecord = Infer<typeof IndexBody>;
export const Indexes = record("site/index", IndexBody);

/** A file a version lists, if it has the shape of one. */
export const fileRef = (x: unknown): Infer<typeof FileRefBody> | undefined => (FileRefBody.is(x) ? x : undefined);

export const TYPES = ["site/card", "site/page", "site/index", "garden/name"] as const;
/** What 园地 keeps on this device only (ctx.data): the draft, and this device's settings. */
export const LOCAL = ["garden/draft", "garden/local"] as const;
