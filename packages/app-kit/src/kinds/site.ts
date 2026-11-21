// The record types of a person's own site, shared by 花园 (which writes them)
// and garden (which draws them at /@name).
//
//   site/card    by its owner, to the city; key "card": a name, a bio, a few links
//   site/page    by its owner, to the city; key: the page's slug (a-z, 0-9, "-")
//   garden/name  by a resident, to the city; key: the name they take, body {}.
//                The host decides who holds a name (packages/garden host.ts).
//
// A site is whatever its owner signed: a card or a page is read only under
// the DID that signed it.

import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { isStandIn, readV02, standIn } from "./v02.ts";

const LinkBody = s.object({ label: s.text(40), url: s.string(2000) });
const CardBody = s.object({ name: s.text(40), bio: s.string(400), links: s.array(LinkBody, 8) });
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
  // Until they sign their own, what the city keeps from their V0.2 identity: by their stand-in, or the identity
  // the city says this DID continues (a name held for someone who has not upgraded leads to their stand-in).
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
