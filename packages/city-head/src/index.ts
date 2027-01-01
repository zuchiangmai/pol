import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type {} from "@pol/boot";
import { ConfigIssue, type Field, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { CORS, problem } from "@pol/boot/http";
import { CITY_CARD_TYPE } from "@pol/contract/city";
import { iconTypeOf } from "@pol/contract/logo";
import { type PluginDescriptor, parsePluginCatalog, parsePluginDescriptor, WEB_PLATFORM_ABI } from "@pol/contract/market";
import type { CardBody } from "@pol/host/cities";
import type {} from "@pol/host/did";
import type {} from "@pol/host/records";
import type { Context } from "cordis";
import {
  agentMapOf,
  allowsFraming,
  articleLangOf,
  atomFeedXml,
  type Card,
  CITY_SITEMAP_FILE,
  cityLlmsTxt,
  crawlerPage,
  emptyCityFeed,
  escapeHtml,
  fallbackHomeMarkdown,
  fallbackPreviewMarkdown,
  feedScopeOf,
  fillPage,
  hasHead,
  headOf,
  isEventUploadRoute,
  isIndexed,
  isKnownSpaShellRoute,
  isPublicMarkdownRoute,
  isScriptlessCrawlerUa,
  jsonFeedText,
  jsonLd,
  type Logo,
  latestSitemapLastmod,
  logoOf,
  markdownTargetOf,
  markdownTokensOf,
  type Place,
  pathOf,
  prefersMarkdown,
  previewCanonicalRedirect,
  renderCityManifest,
  retiredHandleHost,
  robotsTxt,
  rssFeedXml,
  SITEMAP_CACHE_CONTROL,
  type SitemapCatalog,
  sitemapIndexXml,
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
  readonly pluginsDir: string | undefined;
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
  pluginsDir: field.optional(field.string()),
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

const PREVIEW_ROUTE = /^\/(?:$|@|garden\/?$|events(?:\/|$)|feed(?:\/|$)|archive(?:\/|$)|plaza(?:\/|$))/;
const SITEMAP_TTL_MS = 60_000;
const CREATOR_LLMS_ROUTE = /^\/@([^/]+)\/llms\.txt$/;
const CREATOR_FEED_ROUTE = /^\/@([^/]+)\/feed\.(xml|json)$/;

async function readPluginEntries(entriesDir: string): Promise<Map<string, PluginDescriptor>> {
  const found = new Map<string, PluginDescriptor>();
  let names: string[];
  try {
    names = (await readdir(entriesDir)).filter((entry) => entry.endsWith(".json")).sort();
  } catch {
    return found;
  }
  await Promise.all(
    names.map(async (entry) => {
      const expectedName = entry.slice(0, -".json".length);
      try {
        const parsed = parsePluginDescriptor(JSON.parse(await readFile(join(entriesDir, entry), "utf8")));
        if (!parsed || parsed.name !== expectedName || parsed.abi !== WEB_PLATFORM_ABI) return;
        found.set(parsed.name, parsed);
      } catch {}
    }),
  );
  return found;
}

async function readBaselineSpecifierFiles(siteDir: string): Promise<Readonly<Record<string, readonly string[]>> | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(siteDir, "plugins", "index.json"), "utf8"));
    const parsed = parsePluginCatalog(raw);
    return parsed?.abi === WEB_PLATFORM_ABI ? parsed.specifierFiles : undefined;
  } catch {
    return undefined;
  }
}

function preloadCityModules(page: string): string {
  const manifest = /<script type="application\/json" id="boot-assets">([^<]+)<\/script>/.exec(page)?.[1];
  if (!manifest) return page;
  try {
    const { files } = JSON.parse(manifest);
    const links = Object.keys(files)
      .filter((file) => /^\/assets\/city-(?:shell|kernel)-[\w-]{8}\.js$/.test(file) && !page.includes(`href="${file}"`))
      .map((file) => `<link rel="modulepreload" crossorigin href="${file}">`);
    return page.replace(/<\/head>/i, (end) => links.join("") + end);
  } catch {
    return page;
  }
}

export function apply(ctx: Context, config: LiveFields<Config>): void {
  if (config.page === undefined) return;
  const file = resolve(config.page);
  const page = readFileSync(file, "utf8");
  const eventPage = preloadCityModules(page);
  const readerFile = join(dirname(file), "article.html");
  const readerPage = existsSync(readerFile)
    ? readFileSync(readerFile, "utf8")
    : '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Archive</title></head><body><main id="reader"></main></body></html>';
  const uploadFile = join(dirname(file), "event-upload.html");
  const guestPage = existsSync(uploadFile) ? readFileSync(uploadFile, "utf8") : undefined;
  if (!hasHead(page)) throw new HeadError(`${file} has no </head>`);

  let seen:
    | {
        readonly logo: string;
        readonly version: string;
        readonly at: Logo;
        icons?: ReturnType<typeof renderIcons> | undefined;
      }
    | undefined;
  const look = (logo: string) => {
    if (seen?.logo !== logo) {
      const version = createHash("sha256").update(logo).digest("hex").slice(0, 16);
      seen = { logo, version, at: { path: `/.well-known/${PREFIX}logo?v=${version}`, icon: iconTypeOf(logo) } };
    }
    return seen;
  };
  const iconsOf = (current: { readonly logo: string; readonly at: Logo; icons?: ReturnType<typeof renderIcons> | undefined }) => {
    if (!current.at.icon) return undefined;
    if (!current.icons) {
      const task = renderIcons(current.logo, current.at.icon);
      task.catch(() => {
        if (current.icons === task) current.icons = undefined;
      });
      current.icons = task;
    }
    return current.icons;
  };
  const warmIcons = async (): Promise<void> => {
    const logo = ctx.cities.card()?.logo;
    if (logo === undefined) return;
    const task = iconsOf(look(logo));
    if (task) await task;
  };

  let disposed = false;
  ctx.effect(
    () => () => {
      disposed = true;
    },
    "city-head.warm",
  );
  let sitemapEpoch = 0;
  const sitemapCache = new Map<string, { readonly xml: string; readonly etag: string; readonly builtAt: number; readonly epoch: number }>();
  const sitemapInflight = new Map<string, Promise<{ readonly xml: string; readonly etag: string } | undefined>>();

  ctx.on("records/kept", (header) => {
    sitemapEpoch += 1;
    if (header.type === CITY_CARD_TYPE && header.by === ctx.cities.city() && !disposed) {
      void warmIcons().catch(() => undefined);
    }
  });

  const text = (body: string, type: string, extra: Record<string, string> = {}, status = 200) =>
    new Response(body, { status, headers: { "content-type": type, "cache-control": "no-cache", ...CORS, ...extra } });

  const pendingEdition = (markdown: boolean) =>
    text(
      markdown
        ? "This edition is not ready yet.\n"
        : '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Archive</title></head><body><main><h1>Archive</h1><p>This edition is not ready yet.</p><a href="">Try Again</a></main></body></html>',
      markdown ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8",
      { "retry-after": "10", "cache-control": "no-store", "x-robots-tag": "noindex", "x-pol-article": "1", vary: "Accept, User-Agent" },
      409,
    );

  ctx.http.mount({
    path: PREFIX,
    methods: ["GET", "HEAD"],
    handle: async (req, rest) => {
      const body = ctx.cities.card();
      const card = cardOf(body);
      const site = siteOf(ctx.cities.site());
      if (retiredHandleHost(req.headers.get("host"), site)) {
        return new Response(null, {
          status: 410,
          headers: {
            "cache-control": "no-cache",
            "x-robots-tag": "noindex",
            ...CORS,
          },
        });
      }
      const noindex = readLive(config.noindex);
      const indexed = isIndexed(card, noindex);
      const logo = body?.logo === undefined ? undefined : look(body.logo).at;

      const sitemapEtagOf = (xml: string) => `"${createHash("sha256").update(xml).digest("hex").slice(0, 16)}"`;

      const sitemapResponse = (xml: string, status = 200): Response => {
        const etag = sitemapEtagOf(xml);
        const headers = {
          "content-type": "application/xml; charset=utf-8",
          "cache-control": SITEMAP_CACHE_CONTROL,
          etag,
          ...CORS,
        };
        if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
        return new Response(req.method === "HEAD" ? null : xml, {
          status,
          headers: { ...headers, "content-length": String(Buffer.byteLength(xml)) },
        });
      };

      const sitemapUnavailable = (): Response =>
        new Response("sitemap temporarily unavailable\n", {
          status: 503,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "no-store",
            "retry-after": "30",
            ...CORS,
          },
        });

      const catalogIndex = (catalog: SitemapCatalog) =>
        catalog.files.map((file) => ({ path: file.path, ...(file.lastmod ? { lastmod: file.lastmod } : {}) }));

      const buildSitemapXml = async (name: string): Promise<string | undefined> => {
        if (!indexed || !site) {
          if (name === "sitemap.xml") return sitemapIndexXml(site, indexed, undefined);
          if (name === "sitemap-pages.xml") return sitemapXml(site, indexed, undefined);
          return undefined;
        }
        const catalog = await ctx.bail("head/sitemap-catalog");
        if (catalog) {
          if (name === "sitemap.xml") return sitemapIndexXml(site, true, catalogIndex(catalog));
          const file = catalog.files.find((entry) => entry.path === `/${name}`);
          if (!file) return undefined;
          return sitemapXml(site, true, file.entries, { root: name === "sitemap-pages.xml" });
        }
        if (name === "sitemap.xml") {
          const pages = await ctx.bail("head/sitemap");
          const pagesLastmod = latestSitemapLastmod(pages);
          const sitemaps = (await ctx.bail("head/sitemaps")) ?? [];
          return sitemapIndexXml(site, true, [
            { path: "/sitemap-pages.xml", ...(pagesLastmod ? { lastmod: pagesLastmod } : {}) },
            ...sitemaps,
          ]);
        }
        if (name === "sitemap-pages.xml") {
          const entries = await ctx.bail("head/sitemap");
          return sitemapXml(site, true, entries);
        }
        const entries = await ctx.bail("head/sitemap-file", name);
        return entries ? sitemapXml(site, true, entries, { root: false }) : undefined;
      };

      const serveCitySitemap = async (name: string): Promise<Response> => {
        const key = `${indexed ? "1" : "0"}:${site ?? ""}:${name}`;
        const cached = sitemapCache.get(key);
        const now = Date.now();
        if (cached && cached.epoch === sitemapEpoch && now - cached.builtAt < SITEMAP_TTL_MS) {
          return sitemapResponse(cached.xml);
        }
        const pending = sitemapInflight.get(key);
        if (pending) {
          const shared = await pending;
          if (shared) return sitemapResponse(shared.xml);
          if (cached) return sitemapResponse(cached.xml);
          return problem(404, "not found");
        }
        let failed = false;
        const task = (async () => {
          try {
            const xml = await buildSitemapXml(name);
            if (xml === undefined) return undefined;
            const stored = { xml, etag: sitemapEtagOf(xml), builtAt: Date.now(), epoch: sitemapEpoch };
            sitemapCache.set(key, stored);
            return stored;
          } catch {
            failed = true;
            return cached;
          }
        })();
        sitemapInflight.set(key, task);
        try {
          const built = await task;
          if (built) return sitemapResponse(built.xml);
          if (cached) return sitemapResponse(cached.xml);
          if (failed || name === "sitemap.xml" || name === "sitemap-pages.xml") return sitemapUnavailable();
          return problem(404, "not found");
        } finally {
          sitemapInflight.delete(key);
        }
      };

      const serveCityLlms = async (full: boolean): Promise<Response> => {
        if (!indexed) return problem(404, "not found");
        const content = (await ctx.bail("head/llms", { full })) ?? cityLlmsTxt(card, site);
        return text(content, "text/plain; charset=utf-8", { "x-content-type-options": "nosniff" });
      };

      const serveCityFeed = async (format: "xml" | "json" | "rss", scope?: "feed"): Promise<Response> => {
        if (!indexed || !site) return problem(404, "not found");
        const doc = scope
          ? await ctx.bail("head/feed", { scope })
          : ((await ctx.bail("head/feed")) ?? emptyCityFeed(card, site, logo?.path));
        if (!doc) return problem(404, "not found");
        if (format === "rss") {
          return text(rssFeedXml(doc), "application/rss+xml; charset=utf-8", { "x-content-type-options": "nosniff" });
        }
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

      if (CITY_SITEMAP_FILE.test(rest)) return serveCitySitemap(rest);
      switch (rest) {
        case "page": {
          const rawUri = req.headers.get("x-original-uri");
          const reqPath = pathOf(rawUri);
          const articleLang = articleLangOf(rawUri);
          if (reqPath === "/llms.txt") return serveCityLlms(false);
          if (reqPath === "/llms-full.txt") return serveCityLlms(true);
          if (reqPath === "/feed.xml") return serveCityFeed("xml");
          if (reqPath === "/feed.json") return serveCityFeed("json");
          if (reqPath === "/feed/rss.xml") return serveCityFeed("rss", "feed");
          if (reqPath === "/feed/feed.xml") return serveCityFeed("xml", "feed");
          if (reqPath === "/feed/feed.json") return serveCityFeed("json", "feed");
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
              const scope = feedScopeOf(rawUri);
              if (scope === null) return problem(404, "not found");
              const doc = handle ? await ctx.bail("head/feed", { handle, ...(scope ? { scope } : {}) }) : undefined;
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
            if (mdPreview?.articlePending) return pendingEdition(true);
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
          const forUpload = isEventUploadRoute(reqPath);
          const pendingPreview =
            reqPath && !forUpload && PREVIEW_ROUTE.test(reqPath)
              ? ctx.bail("head/preview", reqPath, articleLang ? { lang: articleLang } : undefined)
              : undefined;
          const preview = await pendingPreview;
          const full = new URLSearchParams(rawUri?.split("?")[1]).get("full") === "1";
          if (preview?.articlePending && !full) return pendingEdition(false);
          const canonicalRedirect = previewCanonicalRedirect(rawUri, reqPath, preview?.canonicalPath);
          if (canonicalRedirect !== undefined) {
            return new Response(null, {
              status: 301,
              headers: {
                location:
                  full && preview?.readerHtml
                    ? `${canonicalRedirect}${canonicalRedirect.includes("?") ? "&" : "?"}full=1`
                    : canonicalRedirect,
                "cache-control": "no-cache",
                ...CORS,
              },
            });
          }
          let pageStatus = 200;
          let routeNoindex = false;
          if (preview !== undefined) {
            pageStatus = 200;
            routeNoindex = false;
          } else if (reqPath === undefined || reqPath === "/") {
            pageStatus = 200;
            routeNoindex = false;
          } else if (isKnownSpaShellRoute(reqPath)) {
            pageStatus = 200;
            routeNoindex = true;
          } else {
            pageStatus = 404;
            routeNoindex = true;
          }
          let ogImage: Place["ogImage"];
          if (body?.logo !== undefined) {
            const current = look(body.logo);
            const icons = iconsOf(current);
            if (icons && (await icons).has("og.png")) {
              ogImage = { path: `/.well-known/${PREFIX}og.png?v=${current.version}`, width: 1200, height: 630 };
            }
          }
          const cityDid = ctx.cities.city()?.trim();
          const directory = ctx.get("did")?.directory?.trim();
          const runtimeConfig =
            cityDid || directory
              ? {
                  ...(cityDid ? { did: cityDid } : {}),
                  ...(directory ? { directory } : {}),
                }
              : undefined;
          const head = headOf(
            card,
            {
              site,
              path: reqPath,
              logo,
              ...(ogImage ? { ogImage } : {}),
              noindex: noindex || routeNoindex,
              ...(runtimeConfig ? { runtimeConfig } : {}),
            },
            preview,
          );
          const gallery =
            guestPage &&
            preview?.gallery &&
            reqPath &&
            /^\/archive\/e\/[a-z0-9_-]+\/?$/.test(reqPath) &&
            ctx.cities.closedAt() === undefined &&
            new URLSearchParams(rawUri?.split("?")[1]).get("full") !== "1"
              ? preview.gallery
              : undefined;
          const appPage = reqPath?.startsWith("/events/") && isPublicMarkdownRoute(reqPath) ? eventPage : page;
          const reader =
            preview?.readerHtml && reqPath?.startsWith("/archive/") && !full && ctx.cities.closedAt() === undefined
              ? preview.readerHtml
              : undefined;
          const html = reader
            ? fillPage(readerPage, head).replace('<main id="reader"></main>', () => reader)
            : isScriptlessCrawlerUa(req.headers.get("user-agent"))
              ? crawlerPage(card, head, preview)
              : gallery && guestPage
                ? fillPage(guestPage, {
                    ...head,
                    tags: [
                      ...head.tags,
                      ...gallery.items.slice(0, 3).flatMap((item) => {
                        const url = item.preview ?? item.photo;
                        return url ? [`<link rel="preload" as="image" href="${escapeHtml(url)}">`] : [];
                      }),
                      `<script type="application/json" id="event-gallery">${jsonLd(gallery)}</script>`,
                    ],
                  })
                : fillPage(forUpload && guestPage ? guestPage : appPage, head);
          return text(
            html,
            "text/html; charset=utf-8",
            {
              vary: "Accept, User-Agent",
              ...(reader ? { "x-pol-article": "1" } : {}),
              ...(allowsFraming(reqPath)
                ? {}
                : {
                    "content-security-policy": "frame-ancestors 'none'",
                    "x-frame-options": "DENY",
                  }),
              ...(head.indexed ? {} : { "x-robots-tag": "noindex" }),
            },
            pageStatus,
          );
        }
        case "robots.txt":
          return text(robotsTxt(site, indexed), "text/plain; charset=utf-8");
        case "llms.txt":
          return serveCityLlms(false);
        case "llms-full.txt":
          return serveCityLlms(true);
        case "feed.xml":
          return serveCityFeed("xml");
        case "feed.json":
          return serveCityFeed("json");
        case "feed/rss.xml":
          return serveCityFeed("rss", "feed");
        case "feed/feed.xml":
          return serveCityFeed("xml", "feed");
        case "feed/feed.json":
          return serveCityFeed("json", "feed");
        case "agent.json":
          return serveAgentMap();
        case "plugins": {
          const siteDir = dirname(file);
          const overlayEntriesDir = config.pluginsDir?.trim() ? join(resolve(config.pluginsDir.trim()), "entries") : undefined;
          const [baseline, overlay, specifierFiles] = await Promise.all([
            readPluginEntries(join(siteDir, "plugins", "entries")),
            overlayEntriesDir ? readPluginEntries(overlayEntriesDir) : Promise.resolve(new Map<string, PluginDescriptor>()),
            readBaselineSpecifierFiles(siteDir),
          ]);
          const merged = new Map<string, PluginDescriptor>(baseline);
          for (const [pluginName, descriptor] of overlay) merged.set(pluginName, descriptor);
          const plugins = [...merged.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
          const payload = {
            abi: WEB_PLATFORM_ABI,
            plugins,
            ...(specifierFiles ? { specifierFiles } : {}),
          };
          const bytes = new TextEncoder().encode(`${JSON.stringify(payload)}\n`);
          const tag = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
          const etag = `"${tag}"`;
          const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache", etag, ...CORS };
          if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
          return new Response(req.method === "HEAD" ? null : bytes, {
            status: 200,
            headers: { ...headers, "content-length": String(bytes.length) },
          });
        }
        case "manifest.webmanifest": {
          let iconVersion: string | undefined;
          if (body?.logo !== undefined) {
            const current = look(body.logo);
            const icons = iconsOf(current);
            if (icons && (await icons).has("icon-192.png")) iconVersion = current.version;
          }
          if (iconVersion === undefined && (card?.name.trim() ?? "") === "") {
            return problem(404, "the city's card has no name or logo");
          }
          const rawManifest = await readFile(join(dirname(file), "manifest.webmanifest"), "utf8").catch(() => undefined);
          if (rawManifest === undefined) return problem(404, "no manifest for this page");
          const bytes = new TextEncoder().encode(renderCityManifest(rawManifest, card, iconVersion));
          const tag = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
          const etag = `"${tag}"`;
          const headers = { "content-type": "application/manifest+json", "cache-control": "no-cache", etag, ...CORS };
          if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
          return new Response(req.method === "HEAD" ? null : bytes, {
            status: 200,
            headers: { ...headers, "content-length": String(bytes.length) },
          });
        }
        case "logo":
        case "og.png":
        case "icon-180.png":
        case "icon-192.png":
        case "icon-512.png":
        case "favicon.ico": {
          if (body?.logo === undefined) return problem(404, "the city's card has no logo");
          const current = look(body.logo);
          const { version } = current;
          let picture: ReturnType<typeof logoOf>;
          if (rest === "logo") picture = logoOf(body.logo);
          else {
            const icons = iconsOf(current);
            if (icons) picture = (await icons).get(rest);
          }
          if (!picture) return problem(404, "no image for this city icon");
          const etag = `"${version}"`;
          const pinned = new URL(req.url).searchParams.get("v") === version;
          const keep = pinned ? "public, max-age=31536000, immutable" : "no-cache";
          const headers = { "content-type": picture.type, "cache-control": keep, etag, ...CORS };
          if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
          return new Response(req.method === "HEAD" ? null : picture.bytes, {
            status: 200,
            headers: { ...headers, "content-length": String(picture.bytes.length) },
          });
        }
        default:
          return problem(404, "not found");
      }
    },
  });

  const releaseReady = ctx.http.holdReady("head");
  void (async () => {
    try {
      await warmIcons().catch(() => undefined);
      const garden = ctx.get("loader")?.store.garden;
      if (!disposed && garden && !garden.options.disabled) {
        await garden.settle().catch(() => undefined);
      }
      if (!disposed) {
        await new Promise<void>((r) => setImmediate(r));
      }
      if (!disposed) {
        await Promise.resolve(ctx.bail("head/preview", "/")).catch(() => undefined);
      }
    } catch {
      return;
    } finally {
      releaseReady();
    }
  })();
}
