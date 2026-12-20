import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ConfigIssue, type Field, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { CORS, problem } from "@pol/boot/http";
import { iconTypeOf } from "@pol/contract/logo";
import type { CardBody } from "@pol/host/cities";
import type { Context } from "cordis";
import {
  agentMapOf,
  allowsFraming,
  articleLangOf,
  atomFeedXml,
  type Card,
  cityLlmsTxt,
  crawlerPage,
  emptyCityFeed,
  fallbackHomeMarkdown,
  fallbackPreviewMarkdown,
  fillPage,
  hasHead,
  headOf,
  isIndexed,
  isPublicMarkdownRoute,
  isScriptlessCrawlerUa,
  jsonFeedText,
  type Logo,
  logoOf,
  markdownTargetOf,
  markdownTokensOf,
  pathOf,
  prefersMarkdown,
  robotsTxt,
  sitemapXml,
  siteOf,
} from "./head.ts";
import { renderIcons } from "./icons.ts";

export const name = "city-head";
export const inject = ["http", "cities"];

export const PREFIX = "pol-head/";

export interface Config {
  readonly page: string | undefined;
  readonly noindex: Volatile<boolean>;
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
  noindex: field.volatile(field.boolean(false)),
});

export class HeadError extends Error {
  override name = "HeadError";
}

function cardOf(body: CardBody | undefined): Card | undefined {
  if (body === undefined) return undefined;
  return {
    name: body.name,
    ...(body.tagline !== undefined ? { tagline: body.tagline } : {}),
    ...(body.about !== undefined ? { about: body.about } : {}),
    ...(body.listed === false ? { listed: false as const } : {}),
  };
}

const PREVIEW_ROUTE = /^\/(?:$|@|events(?:\/|$)|archive(?:\/|$)|plaza(?:\/|$))/;
const ENTITY_ROUTE = /^\/(?:@[^/]+|events\/(?!new(?:\/|$)|host-apply(?:\/|$)|peek(?:\/|$))[^/]+|archive\/[ecb]\/|plaza\/work\/)/;
const CREATOR_LLMS_ROUTE = /^\/@([^/]+)\/llms\.txt$/;
const CREATOR_FEED_ROUTE = /^\/@([^/]+)\/feed\.(xml|json)$/;

export function apply(ctx: Context, config: LiveFields<Config>): void {
  if (config.page === undefined) return;
  const file = resolve(config.page);
  const page = readFileSync(file, "utf8");
  if (!hasHead(page)) throw new HeadError(`${file} has no </head>`);

  let seen: { readonly logo: string; readonly version: string; readonly at: Logo; icons?: ReturnType<typeof renderIcons> } | undefined;
  const look = (logo: string) => {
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
      const noindex = readLive(config.noindex);
      const indexed = isIndexed(card, noindex);
      const logo = body?.logo === undefined ? undefined : look(body.logo).at;

      const serveCityLlms = async (full: boolean): Promise<Response> => {
        if (!indexed) return problem(404, "not found");
        const content = (await ctx.bail("head/llms", { full })) ?? cityLlmsTxt(card, site);
        return text(content, "text/plain; charset=utf-8", { "x-content-type-options": "nosniff" });
      };

      const serveCityFeed = async (format: "xml" | "json"): Promise<Response> => {
        if (!indexed || !site) return problem(404, "not found");
        const doc = (await ctx.bail("head/feed")) ?? emptyCityFeed(card, site, logo?.path);
        return format === "xml"
          ? text(atomFeedXml(doc), "application/atom+xml; charset=utf-8", { "x-content-type-options": "nosniff" })
          : text(jsonFeedText(doc), "application/feed+json; charset=utf-8", { "x-content-type-options": "nosniff" });
      };

      const serveAgentMap = async (): Promise<Response> => {
        if (!indexed || !site) return problem(404, "not found");
        const pages = await ctx.bail("head/agent-pages");
        return text(`${JSON.stringify(agentMapOf(card, site, pages), null, 2)}\n`, "application/json; charset=utf-8", {
          "x-content-type-options": "nosniff",
        });
      };

      switch (rest) {
        case "page": {
          const rawUri = req.headers.get("x-original-uri");
          const reqPath = pathOf(rawUri);
          const articleLang = articleLangOf(rawUri);
          if (reqPath === "/llms.txt") return serveCityLlms(false);
          if (reqPath === "/llms-full.txt") return serveCityLlms(true);
          if (reqPath === "/feed.xml") return serveCityFeed("xml");
          if (reqPath === "/feed.json") return serveCityFeed("json");
          if (reqPath === "/.well-known/agent.json") return serveAgentMap();
          if (reqPath) {
            const creatorLlms = CREATOR_LLMS_ROUTE.exec(reqPath);
            if (creatorLlms) {
              if (!indexed) return problem(404, "not found");
              const handle = (creatorLlms[1] ?? "").toLowerCase();
              const content = handle ? await ctx.bail("head/llms", { handle }) : undefined;
              return content
                ? text(content, "text/plain; charset=utf-8", { "x-content-type-options": "nosniff" })
                : problem(404, "not found");
            }
            const creatorFeed = CREATOR_FEED_ROUTE.exec(reqPath);
            if (creatorFeed) {
              if (!indexed || !site) return problem(404, "not found");
              const handle = (creatorFeed[1] ?? "").toLowerCase();
              const format = creatorFeed[2];
              const doc = handle ? await ctx.bail("head/feed", { handle }) : undefined;
              if (!doc) return problem(404, "not found");
              return format === "xml"
                ? text(atomFeedXml(doc), "application/atom+xml; charset=utf-8", { "x-content-type-options": "nosniff" })
                : text(jsonFeedText(doc), "application/feed+json; charset=utf-8", { "x-content-type-options": "nosniff" });
            }
          }
          const isExplicitMd = reqPath?.endsWith(".md") === true;
          const wantNegotiatedMd =
            !isExplicitMd && reqPath !== undefined && isPublicMarkdownRoute(reqPath) && prefersMarkdown(req.headers.get("accept"));
          if (isExplicitMd || wantNegotiatedMd) {
            const targetPath = isExplicitMd ? markdownTargetOf(reqPath) : reqPath;
            if (!indexed || !targetPath) return problem(404, "not found");
            const mdPreview = await ctx.bail("head/preview", targetPath, articleLang ? { lang: articleLang } : undefined);
            if (mdPreview?.noindex === true) return problem(404, "not found");
            if (!mdPreview && targetPath !== "/") return problem(404, "not found");
            const markdown = mdPreview
              ? (mdPreview.markdown ?? fallbackPreviewMarkdown(card, site, targetPath, mdPreview))
              : fallbackHomeMarkdown(card, site);
            return text(markdown, "text/markdown; charset=utf-8", {
              vary: "Accept, User-Agent",
              "x-markdown-tokens": markdownTokensOf(markdown),
              "x-content-type-options": "nosniff",
            });
          }
          const pendingPreview =
            reqPath && PREVIEW_ROUTE.test(reqPath)
              ? ctx.bail("head/preview", reqPath, articleLang ? { lang: articleLang } : undefined)
              : undefined;
          const hasPreviewListener = pendingPreview !== undefined;
          const preview = await pendingPreview;
          const missingEntity = hasPreviewListener && preview === undefined && reqPath !== undefined && ENTITY_ROUTE.test(reqPath);
          const head = headOf(card, { site, path: reqPath, logo, noindex: noindex || missingEntity }, preview);
          const html = isScriptlessCrawlerUa(req.headers.get("user-agent")) ? crawlerPage(card, head, preview) : fillPage(page, head);
          return text(html, "text/html; charset=utf-8", {
            vary: "Accept, User-Agent",
            ...(allowsFraming(reqPath)
              ? {}
              : {
                  "content-security-policy": "frame-ancestors 'none'",
                  "x-frame-options": "DENY",
                }),
            ...(head.indexed ? {} : { "x-robots-tag": "noindex" }),
          });
        }
        case "robots.txt":
          return text(robotsTxt(site, indexed), "text/plain; charset=utf-8");
        case "sitemap.xml": {
          const entries = indexed && site ? await ctx.bail("head/sitemap") : undefined;
          return text(sitemapXml(site, indexed, entries), "application/xml; charset=utf-8");
        }
        case "llms.txt":
          return serveCityLlms(false);
        case "llms-full.txt":
          return serveCityLlms(true);
        case "feed.xml":
          return serveCityFeed("xml");
        case "feed.json":
          return serveCityFeed("json");
        case "agent.json":
          return serveAgentMap();
        case "logo":
        case "icon-180.png":
        case "icon-192.png":
        case "icon-512.png":
        case "favicon.ico":
        case "manifest.webmanifest": {
          if (body?.logo === undefined) return problem(404, "the city's card has no logo");
          const current = look(body.logo);
          const { version, at } = current;
          let picture: ReturnType<typeof logoOf>;
          if (rest === "logo") picture = logoOf(body.logo);
          else if (at.icon) {
            current.icons ??= renderIcons(body.logo, at.icon, file, version);
            picture = (await current.icons).get(rest);
          }
          if (!picture) return problem(404, "no image for this city icon");
          const tag = rest === "manifest.webmanifest" ? createHash("sha256").update(picture.bytes).digest("hex").slice(0, 16) : version;
          const etag = `"${tag}"`;
          const pinned = rest !== "manifest.webmanifest" && new URL(req.url).searchParams.get("v") === version;
          const keep = pinned ? "public, max-age=31536000, immutable" : "no-cache";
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
