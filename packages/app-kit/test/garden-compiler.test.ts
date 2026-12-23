import { describe, expect, test, vi } from "vitest";
import { type CachedRenderedEdition, cleanManuscript, type GardenWorkInput } from "../src/index.ts";
import { compilePersonalStaticSite } from "../src/kinds/garden-compiler.ts";

const DEC = new TextDecoder();

function textOf(bytes: Uint8Array | undefined): string {
  if (!bytes) throw new Error("Expected compiled asset bytes");
  return DEC.decode(bytes);
}

describe("compilePersonalStaticSite (4-file pure static compiler + Ghost 6 SEO/AEO + incremental edition cache)", () => {
  test("bakes flat 1-level routes, all 7 Ghost 6 SEO/AEO outputs, #internal tags, Set series prev/next, multi-lang hreflang, and the built-in default theme", async () => {
    const walkEnMs = cleanManuscript({
      title: "Walking Home",
      sections: [
        {
          slide: 0,
          t: 0,
          title: "Mountain Dusk",
          paragraphs: [
            {
              t: 0,
              text: "Cool mountain air lowers peripheral skin temperature before twilight settles across the valley floor and the quiet stone steps.",
            },
          ],
        },
      ],
    })!;

    const walkZhMs = cleanManuscript({
      title: "山中归途",
      lead: "傍晚山风拂过石阶时的体温与步态观察。",
      sections: [
        {
          slide: 0,
          t: 0,
          title: "山谷暮色",
          paragraphs: [{ t: 0, text: "凉爽的山风在暮色降临前带走体表余温。" }],
        },
      ],
    })!;

    const panelRecapMs = cleanManuscript({
      title: "Sleep and Cognition Roundtable",
      lead: "Two-speaker experimental findings on slow-wave sleep.",
      sections: [
        {
          slide: 1,
          t: 1000,
          title: "Slow-Wave Phase",
          paragraphs: [
            {
              t: 1000,
              kind: "figure",
              cid: "bafkreicoverfigure0000000000000000000000000000000000000000",
              text: "Figure 1",
              alt: "Phase chart",
            },
            { t: 2000, text: "Deep slow-wave sleep consolidates declarative memory." },
          ],
        },
      ],
    })!;

    const ogSpy = vi.fn(() => new Uint8Array([137, 80, 78, 71]));

    const compiled = await compilePersonalStaticSite({
      handle: "lin",
      did: "did:zu:lin000000000000000000000000000000",
      siteOrigin: "https://zuchiangmai.com",
      unclaimedSeat: true,
      postsPerPage: 1,
      profile: {
        name: "Dr. Lin",
        links: [{ label: "X", url: "https://x.com/drlin" }],
      },
      pages: [
        {
          key: "about",
          title: "About",
          summary: "Research background and notes.",
          markdown: "Studying sleep and memory in mountain communities.",
          order: 1,
        },
      ],
      sets: [
        {
          key: "sleep-series",
          title: "Sleep Field Series",
          description: "Ordered notes and talks on sleep.",
          workRefs: ["work:walk", "work:panel-recap"],
          order: 1,
        },
      ],
      events: [
        {
          ref: "did:zu:city~sleep-panel",
          slug: "sleep-roundtable-1122334455",
          path: "/events/sleep-roundtable-1122334455",
          title: "Sleep Roundtable",
          start: Date.UTC(2026, 3, 10, 10, 0, 0),
          end: Date.UTC(2026, 3, 10, 12, 0, 0),
          place: "Main Hall",
          recapSlug: "sleep-and-cognition-roundtable",
        },
      ],
      works: [
        {
          workRef: "work:walk",
          workKind: "article",
          shortCode: "7a3c812fd0",
          archiveSlug: "walking-home-7a3c812fd0",
          publishedAt: Date.UTC(2026, 3, 1),
          updatedAt: Date.UTC(2026, 3, 2),
          soleOwnerAuthor: true,
          ownerTags: ["Essays", "#featured"],
          editions: [
            {
              lang: "en",
              isDefault: true,
              cid: "bafy-walk-en",
              title: "Walking Home",
              publishedAt: Date.UTC(2026, 3, 1),
              updatedAt: Date.UTC(2026, 3, 2),
              credits: [
                {
                  roleKind: "author",
                  roleLabel: "Author",
                  name: "Dr. Lin",
                  did: "did:zu:lin000000000000000000000000000000",
                  handle: "lin",
                  entityType: "Person",
                },
              ],
              manuscript: walkEnMs,
            },
            {
              lang: "zh-Hans",
              isDefault: false,
              cid: "bafy-walk-zh",
              title: "山中归途",
              about: "傍晚山风拂过石阶时的体温与步态观察。",
              publishedAt: Date.UTC(2026, 3, 1),
              updatedAt: Date.UTC(2026, 3, 2),
              credits: [
                {
                  roleKind: "author",
                  roleLabel: "Author",
                  name: "Dr. Lin",
                  did: "did:zu:lin000000000000000000000000000000",
                  handle: "lin",
                  entityType: "Person",
                },
              ],
              manuscript: walkZhMs,
            },
          ],
        },
        {
          workRef: "work:panel-recap",
          workKind: "recap",
          shortCode: "9b4d112233",
          archiveSlug: "sleep-and-cognition-roundtable-9b4d112233",
          publishedAt: Date.UTC(2026, 3, 10),
          updatedAt: Date.UTC(2026, 3, 11),
          soleOwnerAuthor: false,
          ownerTags: ["Sleep"],
          event: {
            title: "Sleep Roundtable",
            path: "/events/sleep-roundtable-1122334455",
            start: Date.UTC(2026, 3, 10, 10, 0, 0),
            place: "Main Hall",
          },
          editions: [
            {
              lang: "en",
              isDefault: true,
              cid: "bafy-panel-en",
              title: "Sleep and Cognition Roundtable",
              about: "Two-speaker experimental findings on slow-wave sleep.",
              publishedAt: Date.UTC(2026, 3, 10),
              updatedAt: Date.UTC(2026, 3, 11),
              credits: [
                {
                  roleKind: "speaker",
                  roleLabel: "Speaker",
                  name: "Dr. Lin",
                  did: "did:zu:lin000000000000000000000000000000",
                  handle: "lin",
                  entityType: "Person",
                },
                {
                  roleKind: "speaker",
                  roleLabel: "Speaker",
                  name: "Prof. Mei",
                  did: "did:zu:mei000000000000000000000000000000",
                  handle: "mei",
                  entityType: "Person",
                },
              ],
              manuscript: panelRecapMs,
            },
          ],
        },
      ],
      renderOgPng: ogSpy,
    });

    const homeHtml = textOf(compiled.files.get("/index.html")?.bytes);
    expect(homeHtml).toContain('<base target="_top">');
    expect(homeHtml).not.toContain("garden:portfolio");
    expect(homeHtml).toContain("/passport/claim/@lin");
    expect(homeHtml).toContain('href="/@lin/walking-home"');
    expect(homeHtml).toContain('href="/@lin/sleep-and-cognition-roundtable"');
    expect(homeHtml).not.toContain('<meta name="description"');
    expect(homeHtml).toContain('property="og:description"');
    expect(homeHtml).toContain('"@id":"https://zuchiangmai.com/@lin#person"');
    expect(homeHtml).toContain('"identifier":"did:zu:lin000000000000000000000000000000"');
    expect(homeHtml).toContain("https://x.com/drlin");

    const page2Html = textOf(compiled.files.get("/page/2/index.html")?.bytes);
    expect(page2Html).toContain("<title>Dr. Lin (Page 2)</title>");
    expect(page2Html).toContain('<link rel="canonical" href="https://zuchiangmai.com/@lin/page/2">');
    expect(page2Html).toContain('<link rel="prev" href="https://zuchiangmai.com/@lin">');
    expect(page2Html).not.toContain('property="og:title"');
    expect(page2Html).not.toContain("application/ld+json");

    const walkHtml = textOf(compiled.files.get("/walking-home/index.html")?.bytes);
    expect(walkHtml).toContain("<title>Walking Home</title>");
    expect(walkHtml).not.toContain('<meta name="description"');
    expect(walkHtml).toContain('property="og:description" content="Cool mountain air lowers peripheral skin temperature');
    expect(walkHtml).toContain('name="robots" content="max-image-preview:large"');
    expect(walkHtml).toContain('<link rel="canonical" href="https://zuchiangmai.com/@lin/walking-home">');
    expect(walkHtml).toContain('hreflang="en" href="https://zuchiangmai.com/@lin/walking-home"');
    expect(walkHtml).toContain('hreflang="zh-Hans" href="https://zuchiangmai.com/@lin/walking-home?article=zh-Hans"');
    expect(walkHtml).toContain('hreflang="x-default" href="https://zuchiangmai.com/@lin/walking-home"');
    expect(walkHtml).toContain("tag-article");
    expect(walkHtml).toContain("tag-essays");
    expect(walkHtml).toContain("tag-hash-featured");
    expect(walkHtml).not.toContain("/@lin/tag/featured");
    expect(walkHtml).not.toContain("g-editions");
    expect(walkHtml).not.toContain('aria-label="Editions"');
    expect(walkHtml).toContain('<a href="/@lin/tag/essays" style="color:var(--lib-accent);text-decoration:none">Essays</a>');
    expect(walkHtml).not.toContain("#Essays");
    expect(walkHtml).not.toContain("#Article");
    expect(walkHtml).not.toContain('href="/@lin/tag/article"');
    expect(compiled.files.has("/tag/article/index.html")).toBe(true);
    expect(walkHtml).toContain('name="twitter:label1" content="Written by"');
    expect(walkHtml).toContain('name="twitter:label2" content="Filed under"');
    expect(walkHtml).toContain('href="/@lin/sleep-field-series"');
    expect(walkHtml).toContain('href="/@lin/sleep-and-cognition-roundtable"');
    expect(walkHtml).toContain('<base target="_top">');
    expect(walkHtml).toContain("← Dr. Lin");
    expect(walkHtml).toMatch(/\/@lin\/_og\/walking-home-[0-9a-f]{16}\.png/);

    const walkZhHtml = textOf(compiled.queryVariants.get("/walking-home?article=zh-Hans")?.bytes);
    expect(walkZhHtml).toContain("<title>山中归途</title>");
    expect(walkZhHtml).toContain('<meta name="description" content="傍晚山风拂过石阶时的体温与步态观察。">');

    const recapHtml = textOf(compiled.files.get("/sleep-and-cognition-roundtable/index.html")?.bytes);
    expect(recapHtml).toContain(
      '<link rel="canonical" href="https://zuchiangmai.com/archive/b/sleep-and-cognition-roundtable-9b4d112233">',
    );
    expect(recapHtml).toContain('href="/events/sleep-roundtable-1122334455"');
    expect(recapHtml).toContain("bafkreicoverfigure0000000000000000000000000000000000000000");

    expect(compiled.files.has("/tag/featured/index.html")).toBe(false);
    expect(compiled.files.has("/tag/essays/index.html")).toBe(true);
    expect(compiled.files.has("/tag/recap/index.html")).toBe(true);
    expect(compiled.files.has("/sleep-field-series/index.html")).toBe(true);
    const setHtml = textOf(compiled.files.get("/sleep-field-series/index.html")?.bytes);
    expect(setHtml).toContain('"@type":"Series"');

    const walkMd = textOf(compiled.files.get("/walking-home.md")?.bytes);
    expect(walkMd).toContain("> ## Content Index");
    expect(walkMd).toContain("https://zuchiangmai.com/@lin/llms.txt");
    expect(walkMd).not.toContain("featured");

    const llmsTxt = textOf(compiled.files.get("/llms.txt")?.bytes);
    const pagesPos = llmsTxt.indexOf("## Pages");
    const postsPos = llmsTxt.indexOf("## Posts");
    const recapsPos = llmsTxt.indexOf("## Talks & Recaps");
    const optPos = llmsTxt.indexOf("## Optional");
    expect(pagesPos).toBeGreaterThan(0);
    expect(postsPos).toBeGreaterThan(pagesPos);
    expect(recapsPos).toBeGreaterThan(postsPos);
    expect(optPos).toBeGreaterThan(recapsPos);

    const sitemap = textOf(compiled.files.get("/sitemap.xml")?.bytes);
    expect(sitemap).toContain("https://zuchiangmai.com/@lin/walking-home");
    expect(sitemap).toContain("https://zuchiangmai.com/@lin/about");
    expect(sitemap).toContain("https://zuchiangmai.com/@lin/sleep-field-series");
    expect(sitemap).not.toContain("sleep-and-cognition-roundtable");
    expect(sitemap).not.toContain("/tag/featured");

    const rss = textOf(compiled.files.get("/feed.xml")?.bytes);
    expect(rss).toContain('<guid isPermaLink="false">urn:pol:work:lin:work:walk</guid>');
    expect(rss).not.toContain("<category>featured</category>");

    expect(compiled.redirects.get("/@lin/page/1")).toBe("/@lin");
    expect(compiled.redirects.get("/@lin/articles/walking-home")).toBe("/@lin/walking-home");
    expect(compiled.redirects.get("/@lin/articles/walking-home-7a3c812fd0")).toBe("/@lin/walking-home");
  });

  test("editionCache + workPageCache skip loadManuscript and page re-renders for unchanged 100 posts when post #101 is added", async () => {
    const editionCache = new Map<string, CachedRenderedEdition>();
    const workPageCache = new Map();
    const ogCardCache = new Map<string, Uint8Array>();
    const loadSpy = vi.fn((cid: string) =>
      cleanManuscript({
        title: `Post ${cid}`,
        lead: `Summary for ${cid}`,
        sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: `Body text for ${cid}.` }] }],
      }),
    );

    const makeWork = (n: number): GardenWorkInput => ({
      workRef: `work:p-${n}`,
      workKind: "article",
      publishedAt: 1_700_000_000_000 + n * 1000,
      updatedAt: 1_700_000_000_000 + n * 1000,
      soleOwnerAuthor: true,
      editions: [
        {
          lang: "en",
          isDefault: true,
          cid: `bafy-cid-${n}`,
          title: `Field Note Number ${n}`,
          about: `Summary ${n}`,
          publishedAt: 1_700_000_000_000 + n * 1000,
          updatedAt: 1_700_000_000_000 + n * 1000,
          credits: [{ roleKind: "author", roleLabel: "Author", name: "Lin", handle: "lin", entityType: "Person" }],
        },
      ],
    });

    const first100 = Array.from({ length: 100 }, (_, i) => makeWork(i + 1));
    const initial = await compilePersonalStaticSite({
      handle: "lin",
      did: "did:zu:lin",
      siteOrigin: "https://zuchiangmai.com",
      postsPerPage: 50,
      profile: { name: "Lin", bio: "Notes" },
      works: first100,
      editionCache,
      workPageCache,
      ogCardCache,
      loadManuscript: loadSpy,
    });
    expect(loadSpy).toHaveBeenCalledTimes(100);
    expect(workPageCache.size).toBe(100);

    loadSpy.mockClear();
    const editionWrites = vi.spyOn(editionCache, "set");
    const pageWrites = vi.spyOn(workPageCache, "set");
    const with101 = [...first100, makeWork(101)];
    const incremental = await compilePersonalStaticSite({
      handle: "lin",
      did: "did:zu:lin",
      siteOrigin: "https://zuchiangmai.com",
      postsPerPage: 50,
      profile: { name: "Lin", bio: "Notes" },
      works: with101,
      editionCache,
      workPageCache,
      ogCardCache,
      loadManuscript: loadSpy,
    });
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledWith("bafy-cid-101", undefined);
    expect(editionWrites).toHaveBeenCalledTimes(1);
    expect(pageWrites).toHaveBeenCalledTimes(1);
    expect(incremental.files.has("/field-note-number-101/index.html")).toBe(true);
    for (let n = 1; n <= 100; n++) {
      const page = `/field-note-number-${n}/index.html`;
      expect(initial.files.get(page)).toBeDefined();
      expect(incremental.files.get(page)).toBe(initial.files.get(page));
    }
  });

  test("follows the personal website's overall default language automatically without rendering a per-article language switcher", async () => {
    const enMs = cleanManuscript({
      title: "Evening Footpaths",
      sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "English stone steps at dusk." }] }],
    })!;
    const zhMs = cleanManuscript({
      title: "傍晚步道",
      lead: "暮色中的石阶观察。",
      sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "傍晚山风吹过石阶。" }] }],
    })!;
    const enOnlyMs = cleanManuscript({
      title: "Untranslated Sketch",
      sections: [{ slide: 0, t: 0, paragraphs: [{ t: 0, text: "Fallback when no Chinese edition exists." }] }],
    })!;

    const compiledZhSite = await compilePersonalStaticSite({
      handle: "lin",
      did: "did:zu:lin",
      siteOrigin: "https://zuchiangmai.com",
      profile: { name: "林舟", bio: "建筑与街巷随笔", lang: "zh-Hans" },
      works: [
        {
          workRef: "work:bilingual",
          workKind: "article",
          publishedAt: Date.UTC(2026, 4, 1),
          updatedAt: Date.UTC(2026, 4, 1),
          soleOwnerAuthor: true,
          editions: [
            {
              lang: "en",
              isDefault: true,
              cid: "bafy-bi-en",
              title: "Evening Footpaths",
              publishedAt: Date.UTC(2026, 4, 1),
              updatedAt: Date.UTC(2026, 4, 1),
              credits: [{ roleKind: "author", roleLabel: "Author", name: "林舟", handle: "lin", entityType: "Person" }],
              manuscript: enMs,
            },
            {
              lang: "zh-Hans",
              isDefault: false,
              cid: "bafy-bi-zh",
              title: "傍晚步道",
              about: "暮色中的石阶观察。",
              publishedAt: Date.UTC(2026, 4, 1),
              updatedAt: Date.UTC(2026, 4, 1),
              credits: [{ roleKind: "author", roleLabel: "Author", name: "林舟", handle: "lin", entityType: "Person" }],
              manuscript: zhMs,
            },
          ],
        },
        {
          workRef: "work:en-only",
          workKind: "article",
          publishedAt: Date.UTC(2026, 4, 2),
          updatedAt: Date.UTC(2026, 4, 2),
          soleOwnerAuthor: true,
          editions: [
            {
              lang: "en",
              isDefault: true,
              cid: "bafy-en-only",
              title: "Untranslated Sketch",
              publishedAt: Date.UTC(2026, 4, 2),
              updatedAt: Date.UTC(2026, 4, 2),
              credits: [{ roleKind: "author", roleLabel: "Author", name: "林舟", handle: "lin", entityType: "Person" }],
              manuscript: enOnlyMs,
            },
          ],
        },
      ],
    });

    const homeHtml = textOf(compiledZhSite.files.get("/index.html")?.bytes);
    expect(homeHtml).toContain('<html lang="zh-Hans">');
    expect(homeHtml).toContain("傍晚步道");
    expect(homeHtml).toContain('href="/@lin/evening-footpaths"');

    const defaultPostHtml = textOf(compiledZhSite.files.get("/evening-footpaths/index.html")?.bytes);
    expect(defaultPostHtml).toContain('<html lang="zh-Hans">');
    expect(defaultPostHtml).toContain("<title>傍晚步道</title>");
    expect(defaultPostHtml).toContain("傍晚山风吹过石阶。");
    expect(defaultPostHtml).not.toContain('aria-label="Editions"');

    const fallbackPostHtml = textOf(compiledZhSite.files.get("/untranslated-sketch/index.html")?.bytes);
    expect(fallbackPostHtml).toContain("<title>Untranslated Sketch</title>");
  });

  const enc = new TextEncoder();
  const asset = (text: string, mime = "text/html") => ({ bytes: enc.encode(text), mime });
  const credit = { roleKind: "author" as const, roleLabel: "Author", name: "Lin", handle: "lin", entityType: "Person" as const };
  const contractWorks: GardenWorkInput[] = [
    {
      workRef: "work:a",
      workKind: "article",
      publishedAt: Date.UTC(2026, 1, 1),
      updatedAt: Date.UTC(2026, 1, 1),
      soleOwnerAuthor: true,
      ownerTags: ["Essays"],
      editions: [
        {
          lang: "en",
          isDefault: true,
          cid: "bafy-a",
          title: "First Essay",
          subtitle: "On paths",
          about: "Short summary.",
          publishedAt: Date.UTC(2026, 1, 1),
          updatedAt: Date.UTC(2026, 1, 1),
          credits: [credit],
        },
      ],
    },
    {
      workRef: "work:r",
      workKind: "recap",
      publishedAt: Date.UTC(2026, 1, 5),
      updatedAt: Date.UTC(2026, 1, 5),
      soleOwnerAuthor: true,
      event: { title: "Night Talk", path: "/events/night-talk-1", start: Date.UTC(2026, 1, 4) },
      editions: [
        {
          lang: "en",
          isDefault: true,
          cid: "bafy-r",
          title: "Night Talk Recap",
          publishedAt: Date.UTC(2026, 1, 5),
          updatedAt: Date.UTC(2026, 1, 5),
          credits: [credit],
        },
      ],
    },
  ];
  const contractEvents = [
    {
      ref: "did:zu:city~night",
      slug: "night-talk-1",
      path: "/events/night-talk-1",
      title: "Night Talk",
      start: Date.UTC(2026, 1, 4),
      end: Date.UTC(2026, 1, 4, 2),
      place: "Hall",
      ended: true,
    },
    {
      ref: "did:zu:city~next",
      slug: "next-1",
      path: "/events/next-1",
      title: "Next Walk",
      start: Date.UTC(2027, 1, 4),
      end: Date.UTC(2027, 1, 4, 2),
      ended: false,
    },
  ];

  test("a 4-file theme renders every route from its own templates and the documented view, never shipping template sources", async () => {
    const home = `<!doctype html><html lang="en"><head><style>.mine{}</style></head><body>
<p id="site">{{&site.basePath}}|{{&site.homeHref}}|{{&site.feedXmlHref}}|{{&site.articlesFeedXmlHref}}|{{&site.llmsTxtHref}}|{{site.lang}}</p>
<p id="profile">{{profile.name}}|{{profile.bio}}|{{#profile.hasAvatar}}{{&profile.avatarUrl}}{{/profile.hasAvatar}}|{{#profile.links}}{{label}}={{&url}}{{/profile.links}}</p>
<ul id="articles">{{#articles}}<li>{{title}}|{{typeLabel}}|{{&href}}</li>{{/articles}}</ul>
<ul id="recaps">{{#recaps}}<li>{{title}}|{{#isRecap}}recap{{/isRecap}}|{{&eventHref}}</li>{{/recaps}}</ul>
<ul id="events">{{#events}}<li>{{title}}|{{status}}|{{actionLabel}}|{{&actionHref}}|{{#hasRecap}}{{recapTitle}}{{/hasRecap}}</li>{{/events}}</ul>
<ul id="tags">{{#tags}}<li>{{name}}={{&href}}</li>{{/tags}}</ul>
</body></html>`;
    const post = `<!doctype html><html><head></head><body><article>
<h1>{{post.title}}</h1>{{#post.hasSubtitle}}<h2>{{post.subtitle}}</h2>{{/post.hasSubtitle}}
<p id="meta">{{post.typeLabel}}|{{post.bylineText}}|{{#post.credits}}{{roleLabel}}:{{name}}@{{&href}}{{/post.credits}}|{{#post.publicTags}}{{name}}{{/post.publicTags}}|{{#post.hasEvent}}{{post.eventTitle}}={{&post.eventHref}}{{/post.hasEvent}}</p>
<div>{{{post.bodyHtml}}}</div></article></body></html>`;
    const tag = `<!doctype html><html><head></head><body><h1 id="collection">{{collection.kind}}|{{collection.title}}|{{collection.countLabel}}</h1>{{#collection.posts}}<a href="{{href}}">{{title}}</a>{{/collection.posts}}</body></html>`;
    const compiled = await compilePersonalStaticSite({
      handle: "lin",
      did: "did:zu:lin",
      siteOrigin: "https://zuchiangmai.com",
      profile: {
        name: "Lin",
        bio: "Walker",
        avatarSrc: "/.well-known/rasl/bafyavatar",
        links: [{ label: "Site", url: "https://lin.example" }],
      },
      theme: {
        homeTemplate: home,
        postTemplate: post,
        tagTemplate: tag,
        staticFiles: {
          "/home.html": asset(home),
          "/post.html": asset(post),
          "/index.html": asset("<p>preview</p>"),
          "/style.css": asset(".a{}", "text/css"),
        },
      },
      works: contractWorks,
      events: contractEvents,
    });
    const homeHtml = textOf(compiled.files.get("/index.html")?.bytes);
    expect(homeHtml).toContain('<base target="_top">');
    expect(homeHtml).toContain("/@lin|/@lin|/@lin/feed.xml|/@lin/feed.xml?scope=articles|/@lin/llms.txt|en");
    expect(homeHtml).toContain("Lin|Walker|/.well-known/rasl/bafyavatar|Site=https://lin.example");
    expect(homeHtml).toContain("<li>First Essay|Article|/@lin/first-essay</li>");
    expect(homeHtml).not.toMatch(/id="articles">[\s\S]*Night Talk Recap[\s\S]*<\/ul>\s*<ul id="recaps"/);
    expect(homeHtml).toContain("<li>Night Talk Recap|recap|/events/night-talk-1</li>");
    expect(homeHtml).toContain("<li>Next Walk|upcoming|Register|/events/next-1|</li>");
    expect(homeHtml).toContain("<li>Night Talk|past|Read recap|/@lin/night-talk-recap|Night Talk Recap</li>");
    expect(homeHtml).toContain("<li>Essays=/@lin/tag/essays</li>");
    expect(homeHtml).not.toContain("<p>preview</p>");
    const postHtml = textOf(compiled.files.get("/first-essay/index.html")?.bytes);
    expect(postHtml).toContain('<base target="_top">');
    expect(postHtml).toContain("<h2>On paths</h2>");
    expect(postHtml).toContain("Article|Author: Lin|Author:Lin@/@lin|Essays|");
    expect(postHtml).not.toContain(".mine");
    const recapHtml = textOf(compiled.files.get("/night-talk-recap/index.html")?.bytes);
    expect(recapHtml).toContain("Night Talk=/events/night-talk-1");
    const tagHtml = textOf(compiled.files.get("/tag/essays/index.html")?.bytes);
    expect(tagHtml).toContain("tag|Essays|1 post");
    expect(compiled.files.has("/home.html")).toBe(false);
    expect(compiled.files.has("/post.html")).toBe(false);
    expect(compiled.files.has("/style.css")).toBe(true);
  });

  test("a plain index.html site passes through untouched while its works use the built-in inner templates", async () => {
    const plain = `<!doctype html><html lang="en"><head><title>Kit Mah</title><style>body{background:#0b191e;--lib-accent:#efb673}</style></head><body><header><button type="button" data-garden-portfolio="articles" hidden></button></header><section data-garden-portfolio="events" hidden><div data-output></div></section><img src="assets/me.png"><a href="#about">About</a></body></html>`;
    const compiled = await compilePersonalStaticSite({
      handle: "kitmah",
      did: "did:zu:kit",
      siteOrigin: "https://zuchiangmai.com",
      profile: { name: "" },
      theme: {
        staticFiles: {
          "/index.html": asset(plain),
          "/assets/me.png": asset("png", "image/png"),
          "/notes/index.html": asset('<html><head></head><body><img src="a.png"></body></html>'),
        },
      },
      works: contractWorks,
      events: contractEvents,
    });
    const homeHtml = textOf(compiled.files.get("/index.html")?.bytes);
    expect(homeHtml).toContain('<base href="/@kitmah/" target="_top">');
    expect(homeHtml).toContain("<title>Kit Mah</title>");
    expect(homeHtml).toContain('<section data-garden-portfolio="events" hidden=""><div data-output=""></div></section>');
    expect(homeHtml).toContain('<button type="button" data-garden-portfolio="articles" hidden=""></button>');
    expect(homeHtml).toContain('<img src="assets/me.png">');
    expect(homeHtml).not.toContain("garden-articles");
    expect(homeHtml).not.toContain("garden:portfolio");
    expect(homeHtml).not.toContain("data-garden-static");
    const postHtml = textOf(compiled.files.get("/first-essay/index.html")?.bytes);
    expect(postHtml).toContain('<base target="_top">');
    expect(postHtml).toContain("--lib-accent: #2f6f55");
    expect(postHtml).not.toContain("#efb673");
    expect(postHtml).not.toContain("#0b191e");
    const notesHtml = textOf(compiled.files.get("/notes/index.html")?.bytes);
    expect(notesHtml).toContain('<base href="/@kitmah/notes/" target="_top">');
  });
});
