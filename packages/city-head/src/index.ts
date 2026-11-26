// city-head on the host: what search engines and link previews get of the city's site (zumind 0173). nginx hands
// each request for the page to this row, which answers with the built page (apps/web's index.html) and its head
// filled from the city's card (pol/city, packages/host cities.ts: name, tagline, about, logo, listed) as the card is at that
// request: a card changed in 大使馆 is in the next answer, with no restart. When the row does not answer (the host
// is down, slow, or runs without it), nginx sends the built page as it is.
//
//   GET /.well-known/pol-head/page         the page; X-Original-URI ($request_uri) says the address it was asked at
//   GET /.well-known/pol-head/robots.txt   the site's /robots.txt
//   GET /.well-known/pol-head/sitemap.xml  the site's /sitemap.xml
//   GET /.well-known/pol-head/logo         the card's logo as a picture, for og:image and, when a search engine
//                                          takes it as a site's icon, for the page's icon (zumind 0180)
//
// A card off the public list (listed: false) is off search engines too: noindex in the page and in X-Robots-Tag,
// and a sitemap with no address. So is everything of a deployment whose config says `noindex` (the previews).
// robots.txt never disallows: a crawler kept from a page never reads its noindex.
//
// The site's origin is the cities row's `endpoint`, the address the city's DID document gives. The page is read
// once, when the row loads: a release's page does not change while its host runs.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ConfigIssue, type Field, field, fields } from "@pol/boot/config";
import { CORS, problem } from "@pol/boot/http";
import { iconTypeOf } from "@pol/contract/logo";
import type { CardBody } from "@pol/host/cities";
import type { Context } from "cordis";
import { type Card, fillPage, hasHead, headOf, isIndexed, type Logo, logoOf, pathOf, robotsTxt, sitemapXml, siteOf } from "./head.ts";

export const name = "city-head";
export const inject = ["http", "cities"];

/** Where the endpoints are, after /.well-known/. */
export const PREFIX = "pol-head/";

export interface Config {
  /** The built page (apps/web's index.html), relative to the host's working directory, the release. Absent: nothing is mounted. */
  readonly page: string | undefined;
  /** Off search engines whatever the card says: a preview or a test city. */
  readonly noindex: boolean;
}

function path(): Field<string> {
  const text = field.string();
  return (value) => {
    const v = text(value);
    if (v.trim() === "") throw new ConfigIssue("must be the path of the built page, such as site/index.html");
    return v;
  };
}

export const Config = fields<Config>({
  page: field.optional(path()),
  noindex: field.boolean(false),
});

export class HeadError extends Error {
  override name = "HeadError";
}

/** The card as the head is made from it. */
function cardOf(body: CardBody | undefined): Card | undefined {
  if (body === undefined) return undefined;
  return {
    name: body.name,
    ...(body.tagline !== undefined ? { tagline: body.tagline } : {}),
    ...(body.about !== undefined ? { about: body.about } : {}),
    ...(body.listed === false ? { listed: false as const } : {}),
  };
}

export function apply(ctx: Context, config: Config): void {
  if (config.page === undefined) return;
  const file = resolve(config.page);
  // Read once: a page that cannot be read, or has no head to fill, fails the row as it loads.
  const page = readFileSync(file, "utf8");
  if (!hasHead(page)) throw new HeadError(`${file} has no </head>`);

  // The logo's version, so that its address changes with the picture, and whether it is the site's icon; worked out
  // again only when the logo changes.
  let seen: { readonly logo: string; readonly version: string; readonly at: Logo } | undefined;
  const look = (logo: string): { readonly version: string; readonly at: Logo } => {
    if (seen?.logo !== logo) {
      const version = createHash("sha256").update(logo).digest("hex").slice(0, 16);
      seen = { logo, version, at: { path: `/.well-known/${PREFIX}logo?v=${version}`, icon: iconTypeOf(logo) } };
    }
    return seen;
  };

  const text = (body: string, type: string, extra: Record<string, string> = {}) =>
    new Response(body, { status: 200, headers: { "content-type": type, "cache-control": "no-cache", ...CORS, ...extra } });

  ctx.http.mount({
    path: PREFIX,
    methods: ["GET", "HEAD"],
    handle: async (req, rest) => {
      const body = ctx.cities.card();
      const card = cardOf(body);
      const site = siteOf(ctx.cities.site());
      const indexed = isIndexed(card, config.noindex);
      switch (rest) {
        case "page": {
          const logo = body?.logo === undefined ? undefined : look(body.logo).at;
          const head = headOf(card, { site, path: pathOf(req.headers.get("x-original-uri")), logo, noindex: config.noindex });
          return text(fillPage(page, head), "text/html; charset=utf-8", head.indexed ? {} : { "x-robots-tag": "noindex" });
        }
        case "robots.txt":
          return text(robotsTxt(site, indexed), "text/plain; charset=utf-8");
        case "sitemap.xml":
          return text(sitemapXml(site, indexed), "application/xml; charset=utf-8");
        case "logo": {
          const picture = body?.logo === undefined ? undefined : logoOf(body.logo);
          if (body?.logo === undefined || picture === undefined) return problem(404, "the city's card has no logo");
          const { version } = look(body.logo);
          const etag = `"${version}"`;
          // The address og:image gives names the picture's version: that address keeps it for good; any other asks again.
          const keep = new URL(req.url).searchParams.get("v") === version ? "public, max-age=31536000, immutable" : "no-cache";
          const headers = { "content-type": picture.type, "cache-control": keep, etag, ...CORS };
          if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
          return new Response(picture.bytes, { status: 200, headers: { ...headers, "content-length": String(picture.bytes.length) } });
        }
        default:
          return problem(404, "not found");
      }
    },
  });
}
