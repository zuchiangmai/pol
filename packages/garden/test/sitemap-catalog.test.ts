import { expect, test } from "vitest";
import {
  buildSitemapCatalog,
  catalogFileEntries,
  catalogIndexEntries,
  parseGardenSitemapEntries,
  shardSitemapEntries,
  sitemapShardPath,
  splitGardenSitemapEntries,
} from "../src/sitemap-catalog.ts";

const SITE = "https://city.test";
const NOW = Date.parse("2026-06-10T00:00:00.000Z");

test("shardSitemapEntries splits at the configured size and names shards only when needed", () => {
  expect(shardSitemapEntries([{ path: "/a" }, { path: "/b" }, { path: "/c" }], 2)).toEqual([
    [{ path: "/a" }, { path: "/b" }],
    [{ path: "/c" }],
  ]);
  expect(sitemapShardPath("sitemap-events", 1, 1)).toBe("/sitemap-events.xml");
  expect(sitemapShardPath("sitemap-events", 2, 2)).toBe("/sitemap-events-2.xml");
});

test("parseGardenSitemapEntries reads locs and lastmods and splitGardenSitemapEntries separates the homepage", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE}/@lin</loc>
    <lastmod>2026-06-01T00:00:00.000Z</lastmod>
  </url>
  <url>
    <loc>${SITE}/@lin/walking-home</loc>
    <lastmod>2026-06-02T00:00:00.000Z</lastmod>
  </url>
  <url>
    <loc>${SITE}/@lin/articles</loc>
  </url>
</urlset>
`;
  const entries = parseGardenSitemapEntries(xml, SITE);
  expect(entries.map((e) => e.path)).toEqual(["/@lin", "/@lin/walking-home", "/@lin/articles"]);
  const split = splitGardenSitemapEntries("lin", entries);
  expect(split.homes).toEqual([{ path: "/@lin", lastmod: "2026-06-01T00:00:00.000Z" }]);
  expect(split.posts.map((e) => e.path)).toEqual(["/@lin/walking-home", "/@lin/articles"]);
});

test("buildSitemapCatalog consolidates content-type files, skips noindex gardens, shards, and never emits a future lastmod", () => {
  const catalog = buildSitemapCatalog({
    pages: [
      { path: "/", lastmod: "2026-06-03T00:00:00.000Z" },
      { path: "/garden", lastmod: "2026-06-04T00:00:00.000Z" },
    ],
    events: [
      { path: "/events/one", lastmod: "2026-06-01T00:00:00.000Z" },
      { path: "/events/two", lastmod: "2028-01-14T00:00:00.000Z" },
      { path: "/events/three", lastmod: "2026-06-02T00:00:00.000Z" },
    ],
    archive: [{ path: "/archive/b/work", lastmod: "2026-06-05T00:00:00.000Z" }],
    gardens: [
      {
        handle: "lin",
        xml: `<urlset><url><loc>${SITE}/@lin</loc><lastmod>2026-06-06T00:00:00.000Z</lastmod></url><url><loc>${SITE}/@lin/note</loc><lastmod>2026-06-07T00:00:00.000Z</lastmod></url></urlset>`,
      },
      {
        handle: "hidden",
        noindex: true,
        xml: `<urlset><url><loc>${SITE}/@hidden</loc></url></urlset>`,
      },
    ],
    site: SITE,
    now: NOW,
    shardSize: 2,
  });

  expect(catalog.files.map((f) => f.path)).toEqual([
    "/sitemap-pages.xml",
    "/sitemap-events-1.xml",
    "/sitemap-events-2.xml",
    "/sitemap-archive.xml",
    "/sitemap-gardens.xml",
    "/sitemap-garden-posts.xml",
  ]);
  expect(catalogFileEntries(catalog, "sitemap-gardens.xml")?.map((e) => e.path)).toEqual(["/@lin"]);
  expect(catalogFileEntries(catalog, "sitemap-garden-posts.xml")?.map((e) => e.path)).toEqual(["/@lin/note"]);
  const index = catalogIndexEntries(catalog);
  expect(index.every((e) => typeof e.lastmod === "string" && e.lastmod.length > 0)).toBe(true);
  expect(index.every((e) => Date.parse(e.lastmod ?? "") <= NOW)).toBe(true);
  expect(catalog.files.find((f) => f.path === "/sitemap-events-1.xml")?.lastmod).toBe("2026-06-10T00:00:00.000Z");
  expect(catalog.files.find((f) => f.path === "/sitemap-events-2.xml")?.lastmod).toBe("2026-06-02T00:00:00.000Z");
  expect(catalog.files.find((f) => f.path === "/sitemap-pages.xml")?.lastmod).toBe("2026-06-04T00:00:00.000Z");
});
