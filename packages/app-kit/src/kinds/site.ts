import type { BlobRef } from "@pol/zu";
import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { blobSchema } from "./archive.ts";
import { isStandIn, readV02, standIn } from "./v02.ts";

/** Avatar stored on a `site/card` record: a DiceBear preset or an uploaded image file. */
export type CardAvatar =
  | { readonly style: string; readonly seed: string }
  | { readonly file: { readonly hash: string; readonly mime: string; readonly size: number; readonly blob?: BlobRef } };

const isRecordMap = (x: unknown): x is Readonly<Record<string, unknown>> => x !== null && typeof x === "object" && !Array.isArray(x);

/** Schema validating `CardAvatar` values in `site/card` bodies. */
export const cardAvatarSchema: Schema<CardAvatar> = {
  is: (x): x is CardAvatar => {
    if (!isRecordMap(x)) return false;
    if (typeof x.style === "string" && typeof x.seed === "string") return /^[A-Za-z0-9]{1,32}$/.test(x.seed);
    const f = x.file;
    return (
      isRecordMap(f) &&
      typeof f.hash === "string" &&
      typeof f.mime === "string" &&
      typeof f.size === "number" &&
      (f.blob === undefined || blobSchema.is(f.blob))
    );
  },
};

const LinkBody = s.object({ label: s.text(40), url: s.string(2000) });
const CardBody = s.object({
  name: s.string(40),
  bio: s.string(400),
  links: s.array(LinkBody, 8),
  avatar: s.optional(cardAvatarSchema),
});
const PageBody = s.object({ title: s.text(120), text: s.string(20_000), order: s.optional(s.int()) });
export type Card = Infer<typeof CardBody>;
export type SitePage = Infer<typeof PageBody>;

export const Cards = record("site/card", CardBody);
export const Pages = record("site/page", PageBody);
export const Names = record("garden/name", s.object({}));

/** A name as the city's host takes it (garden/name; the site's address /@name): 2 to 32 of a-z, 0-9 and "-", not at either end. */
export const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;

export interface Site {
  /** Their own card; until they sign one, the card the city keeps from their V0.2 identity (`archived`, kinds/v02.ts). */
  readonly card: Item<Card> | undefined;
  /** In the order their owner gave, then newest first. */
  readonly pages: Item<SitePage>[];
}

const LAST = Number.MAX_SAFE_INTEGER;

/** What one person signed for their site in a city. */
export async function readSite(store: AppServices["store"], city: string, did: string): Promise<Site> {
  const [cards, pages, v02] = await Promise.all([
    Cards.list(store, { to: city, by: did, key: "card" }),
    Pages.list(store, { to: city, by: did }),
    readV02(store, city, ["site/card", "site/page"]),
  ]);
  const old = isStandIn(did) ? did : v02.links.old(did) === undefined ? undefined : standIn(v02.links.old(did) as string);
  const own = cards.find((c) => c.by === did);
  const card = own ?? (old === undefined ? undefined : v02.of(Cards).find((c) => c.by === old));
  const mine = pages.filter((p) => p.by === did);
  const kept = mine.length > 0 || old === undefined ? [] : v02.of(Pages).filter((p) => p.by === old);
  return {
    card,
    pages: [...mine, ...kept].sort((a, b) => (a.body.order ?? LAST) - (b.body.order ?? LAST) || b.at - a.at),
  };
}
