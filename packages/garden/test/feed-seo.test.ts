import { type ArchiveMaterialItem, feedPostKey, type Happening } from "@pol/app-kit/kinds";
import { crawlerPage, headOf, rssFeedXml } from "@pol/city-head/head";
import { expect, test } from "vitest";
import { buildCityFeedDocument, buildCityLlmsTxt, buildPublicAgentPages } from "../src/aeo.ts";
import { buildFeedPostsDocument, feedRoutePreview, feedSitemapEntries } from "../src/feed-seo.ts";
import { buildPublicSitemapEntries, type PublicIndex, publicRoutePreview } from "../src/public-preview.ts";
import type { SeoCityContext } from "../src/seo.ts";

const cityDid = "did:zu:city";
const host = "did:zu:host";
const speaker = "did:zu:speakerspeakerspeakerabc";
const start = Date.UTC(2026, 11, 23, 11, 50);
const eventRef = `${host}~lora`;
const recapRef = `${host}~recap`;
const replayRef = `${host}~replay`;

const event = {
  ref: eventRef,
  host,
  key: "lora",
  at: start - 1000,
  standing: "on",
  why: undefined,
  joined: [],
  seen: [],
  body: { title: "Rooftop Mesh Night", start, end: start + 7_200_000, place: "North Roof", about: "", tz: "UTC" },
} as unknown as Happening;

const recap = {
  id: "recap-item",
  ref: recapRef,
  source: "archive",
  kind: "text",
  workKind: "recap",
  title: "Rooftop Mesh Night Recap",
  excerpt: "Three relays ran a week on small panels.",
  tags: [],
  at: start + 86_400_000,
  eventRef,
  origin: { by: host, key: "recap", type: "arc/article", blockRef: recapRef },
  article: { workKey: "recap", kind: "recap", articles: [{ by: host, key: "recap", lang: "en", cid: "file", size: 1 }], pages: 0 },
} as unknown as ArchiveMaterialItem;

const replay = {
  id: "replay-item",
  ref: replayRef,
  source: "archive",
  kind: "file",
  workKind: "replay",
  title: "Rooftop Mesh Night Replay",
  excerpt: "",
  tags: [],
  at: start + 7_200_000,
  durationMs: 1_780_000,
  eventRef,
  origin: { by: host, key: "replay", type: "arc/deck", blockRef: replayRef },
  deck: { key: "replay", pages: 12, files: [], takeRef: `${host}~take`, articles: [] },
} as unknown as ArchiveMaterialItem;

const index = {
  visibleEvents: [event],
  eventCodes: new Map(),
  eventChannels: [],
  eventChannelCodes: new Map(),
  topicChannels: [],
  topicChannelCodes: new Map(),
  blocks: [],
  blockCodes: new Map(),
  plazaWorks: [],
  plazaWorkCodes: new Map(),
  materials: [recap, replay],
  eventByRef: new Map([[eventRef, event]]),
  blockByItemId: new Map(),
  blockByRef: new Map(),
  cityScope: { did: cityDid, label: "ZuChiangMai" },
  feedPosts: [
    {
      key: feedPostKey(eventRef, "en"),
      at: start + 2 * 86_400_000,
      body: {
        event: eventRef,
        recap: recapRef,
        from: [recapRef, replayRef],
        title: "Solar mesh duty cycles",
        lead: "Three rooftop relays kept their batteries above 64% through four overcast days after a longer radio wake interval.",
        body: ["Idle draw fell to 1.4 mA across the 96-hour rain window."],
        lang: "en",
        publishedAt: start + 2 * 86_400_000,
        creator: [
          { did: speaker, name: "Mira", roleName: "Speaker" },
          { name: "Staff", roleName: "Editor" },
        ],
        contributor: [{ name: "Staff" }],
        via: { agent: "did:key:assistant" },
      },
    },
    {
      key: feedPostKey(eventRef, "zh-Hans"),
      at: start + 2 * 86_400_000,
      body: {
        event: eventRef,
        recap: recapRef,
        from: [recapRef, replayRef],
        title: "离网屋顶节点的休眠供电配比",
        lead: "三栋楼顶中继把唤醒间隔拉长后待机压至 1.4 毫安，连阴四天电池不低于 64%。",
        body: ["在连续 96 小时阴雨窗口内无一节点欠压掉线。"],
        lang: "zh-Hans",
        publishedAt: start + 2 * 86_400_000,
        creator: [{ did: speaker, name: "Mira", roleName: "Speaker" }],
      },
    },
  ],
} as unknown as PublicIndex;

const city: SeoCityContext = {
  site: "https://city.example",
  cityName: "ZuChiangMai",
  cityTagline: "",
  cityAbout: "",
  now: start + 3 * 86_400_000,
  resolvePerson: (did) => ({ did }),
  activeGardens: () => [{ did: speaker, handle: "mira", name: "Mira", bio: "Radio tinkerer." }],
};

const noBlob = async () => undefined;

test("/feed and /feed/<slug> emit SEO head tags, RSS link, hreflang alternates, NewsArticle JSON-LD, and crawlable semantic HTML", async () => {
  const list = await publicRoutePreview("/feed", index, noBlob, { city });
  expect(list?.page).toMatchObject({
    title: "Feed",
    canonicalPath: "/feed",
    rssPath: "/feed/rss.xml",
    feedPath: "/feed/feed.xml",
    article: false,
    noscript: true,
  });
  const listHead = headOf(
    { name: "ZuChiangMai" },
    { site: "https://city.example", path: "/feed", logo: undefined, noindex: false },
    list?.page,
  );
  expect(listHead.tags).toContain('<link rel="alternate" type="application/rss+xml" href="https://city.example/feed/rss.xml">');
  expect(list?.page.jsonLd?.some((n) => n["@type"] === "CollectionPage")).toBe(true);

  const slug = /href="\/feed\/([^"]+)"/.exec(list?.page.bodyHtml ?? "")?.[1] ?? "";
  expect(slug).toMatch(/^solar-mesh-duty-cycles-/);

  const detail = await feedRoutePreview(`/feed/${slug}`, index, noBlob, city);
  const page = detail?.page;
  expect(page).toMatchObject({
    title: "Solar mesh duty cycles",
    article: true,
    lang: "en",
    canonicalPath: `/feed/${slug}`,
    noscript: true,
  });
  expect(page?.description).toBe(index.feedPosts?.[0]?.body.lead);
  expect(page?.alternates).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ hreflang: "en", path: `/feed/${slug}` }),
      expect.objectContaining({ hreflang: "zh-Hans" }),
      expect.objectContaining({ hreflang: "x-default", path: `/feed/${slug}` }),
    ]),
  );

  const crawlerHtml = crawlerPage(
    { name: "ZuChiangMai" },
    headOf({ name: "ZuChiangMai" }, { site: "https://city.example", path: `/feed/${slug}`, logo: undefined, noindex: false }, page),
    page,
  );
  expect(crawlerHtml).toContain("<main>");
  expect(crawlerHtml).toContain('<article data-pol-ssr="1">');
  expect(crawlerHtml).toContain("<h1>Solar mesh duty cycles</h1>");
  expect(crawlerHtml).toContain('<a href="/@mira" rel="author">Mira</a>');
  expect(crawlerHtml).not.toContain("Staff");
  expect(crawlerHtml).toContain("<h2>Materials</h2>");
  expect(crawlerHtml).toMatch(/<a href="\/plaza\/work\/[^"]+">Rooftop Mesh Night Recap<\/a>/);
  expect(crawlerHtml).toMatch(/<a href="\/archive\/b\/[^"]+">Rooftop Mesh Night Replay<\/a>/);
  expect(crawlerHtml).toContain('hreflang="zh-Hans"');

  const articleLd = page?.jsonLd?.find((n) => n["@type"] === "NewsArticle");
  expect(articleLd).toMatchObject({
    headline: "Solar mesh duty cycles",
    author: [{ "@type": "Person", name: "Mira", url: "https://city.example/@mira" }],
    publisher: { "@type": "Organization", name: "ZuChiangMai" },
    isBasedOn: expect.stringMatching(/^https:\/\/city\.example\/plaza\/work\//),
    about: { "@type": "Event", name: "Rooftop Mesh Night", location: { name: "North Roof" } },
    inLanguage: "en",
    mainEntityOfPage: { "@id": `https://city.example/feed/${slug}` },
  });
  expect(JSON.stringify(articleLd)).not.toContain("assistant");

  expect(await feedRoutePreview("/feed/rss.xml", index, noBlob, city)).toBeUndefined();
  expect(await feedRoutePreview("/feed/feed.xml", index, noBlob, city)).toBeUndefined();
  expect(await feedRoutePreview("/feed/nothing-here", index, noBlob, city)).toBeUndefined();
});

test("feed posts appear in sitemap.xml, RSS 2.0 /feed/rss.xml, city /feed.xml, llms.txt, and agent.json", async () => {
  const entries = feedSitemapEntries(index, city);
  expect(entries.map((e) => e.path)).toEqual([
    "/feed",
    expect.stringMatching(/^\/feed\/solar-mesh-duty-cycles-/),
    expect.stringMatching(/^\/feed\//),
  ]);
  const fullSitemap = await buildPublicSitemapEntries(index, city, noBlob);
  expect(fullSitemap.some((e) => e.path === "/feed")).toBe(true);

  const feedDoc = buildFeedPostsDocument(index, city);
  expect(feedDoc).toBeDefined();
  if (!feedDoc) return;
  expect(feedDoc.authors).toBeUndefined();
  const rss = rssFeedXml(feedDoc);
  expect(rss).toContain('<rss version="2.0"');
  expect(rss).toContain("https://city.example/feed/rss.xml");
  expect(rss).toContain("<title>Solar mesh duty cycles</title>");

  const cityFeed = await buildCityFeedDocument(index, city, noBlob);
  expect(cityFeed?.authors).toBeUndefined();
  expect(cityFeed?.items.some((i) => i.title === "Solar mesh duty cycles")).toBe(true);

  const llms = await buildCityLlmsTxt(index, city, noBlob);
  expect(llms).toContain("## Feed");
  expect(llms).toContain("[RSS Feed](https://city.example/feed/rss.xml)");
  expect(llms).toContain("[Solar mesh duty cycles](https://city.example/feed/solar-mesh-duty-cycles-");

  const agentPages = await buildPublicAgentPages(index, city, noBlob);
  expect(agentPages?.some((p) => p.path === "/feed")).toBe(true);
});
