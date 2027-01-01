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

  test("a cached teaser and a deferred slide both give way to the full recap without another edit", async () => {
    const editionCache = new Map<string, CachedRenderedEdition>();
    const workPageCache = new Map();
    const cid = "bafkreicoverfigure0000000000000000000000000000000000000000";
    const render = async (ready: boolean, page: boolean) => {
      const now = 1_700_000_000_000;
      const compiled = await compilePersonalStaticSite({
        handle: "lin",
        did: "did:zu:lin",
        profile: { name: "Lin" },
        siteOrigin: "https://city.example",
        editionCache,
        workPageCache,
        works: [
          {
            workRef: "work:recap",
            workKind: "recap",
            soleOwnerAuthor: true,
            publishedAt: now,
            updatedAt: now,
            editions: [
              {
                lang: "en",
                isDefault: true,
                cid: "same",
                title: "Recap",
                about: "Draft excerpt",
                publishedAt: now,
                updatedAt: now,
                credits: [],
                slideCids: page ? new Map([[1, cid]]) : new Map(),
              },
            ],
          },
        ],
        loadManuscript: () =>
          ready
            ? cleanManuscript({
                title: "Recap",
                sections: [
                  {
                    slide: 1,
                    t: 0,
                    paragraphs: [
                      { t: 0, text: "Full report" },
                      { t: 0, kind: "figure", slide: 1, text: "Page one" },
                    ],
                  },
                ],
              })
            : undefined,
      });
      const slug = compiled.allocated.workSlugs.get("work:recap");
      return textOf(compiled.files.get(`/${slug}/index.html`)?.bytes);
    };
    expect(await render(false, false)).not.toContain("Full report");
    expect(await render(true, false)).toContain("Full report");
    expect(await render(true, true)).toContain(`/.well-known/rasl/${cid}`);
    expect(await render(true, false)).not.toContain(`/.well-known/rasl/${cid}`);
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
  describe("/articles", () => {
    const edition = (lang: string, title: string, about: string | undefined, isDefault = false) => ({
      lang,
      isDefault,
      cid: `bafy-${lang}-${title}`,
      title,
      ...(about ? { about } : {}),
      publishedAt: Date.UTC(2026, 11, 18),
      updatedAt: Date.UTC(2026, 11, 18),
      credits: [credit],
    });
    const articleWorks: GardenWorkInput[] = [
      {
        workRef: "work:old-essay",
        workKind: "article",
        publishedAt: Date.UTC(2026, 11, 1),
        updatedAt: Date.UTC(2026, 11, 1),
        soleOwnerAuthor: true,
        editions: [edition("en", "Old Essay", undefined, true)],
      },
      {
        workRef: "work:new-recap",
        workKind: "recap",
        publishedAt: Date.UTC(2026, 11, 18),
        updatedAt: Date.UTC(2026, 11, 18),
        soleOwnerAuthor: false,
        cover: { src: "/.well-known/rasl/cover", width: 1600, height: 900 },
        editions: [
          edition("en", "Balance Training", "How balance is trained.", true),
          edition("zh-Hans", "平衡训练", "平衡能力如何训练。"),
          edition("th", "การฝึกสมดุล", undefined),
        ],
      },
      {
        workRef: "work:hidden",
        workKind: "article",
        hidden: true,
        publishedAt: Date.UTC(2026, 11, 19),
        updatedAt: Date.UTC(2026, 11, 19),
        soleOwnerAuthor: true,
        editions: [edition("en", "Hidden Essay", undefined, true)],
      },
    ];
    const compileArticles = (over: Partial<Parameters<typeof compilePersonalStaticSite>[0]> = {}) =>
      compilePersonalStaticSite({
        handle: "alice",
        did: "did:zu:alice",
        siteOrigin: "https://zuchiangmai.com",
        profile: { name: "Alice" },
        works: articleWorks,
        ...over,
      });

    test("lists recaps and articles newest first, each with its whole cover, kind, date, title and lead", async () => {
      const site = await compileArticles();
      const html = textOf(site.files.get("/articles/index.html")?.bytes);
      expect(html).toContain("<title>Articles - Alice</title>");
      expect(html).toContain('<link rel="canonical" href="https://zuchiangmai.com/@alice/articles">');
      expect(html.indexOf("Balance Training</h2>")).toBeGreaterThan(0);
      expect(html.indexOf("Balance Training</h2>")).toBeLessThan(html.indexOf("Old Essay</h2>"));
      expect(html).toMatch(/<img src="\/\.well-known\/rasl\/cover"[^>]* width="1600" height="900"/);
      expect(html).toContain('Recap · <time datetime="2026-12-18T00:00:00.000Z">December 18, 2026</time>');
      expect(html).toContain("How balance is trained.");
      expect(html).toMatch(/class="g-article no-cover" href="\/@alice\/old-essay"/);
      expect(html.match(/<img /g)).toHaveLength(1);
      expect(html).not.toContain("Hidden Essay");

      expect(textOf(site.files.get("/articles.md")?.bytes)).toContain(
        "- [Balance Training](https://zuchiangmai.com/@alice/balance-training.md)",
      );
      expect(textOf(site.files.get("/sitemap.xml")?.bytes)).toContain("<loc>https://zuchiangmai.com/@alice/articles</loc>");
      expect(textOf(site.files.get("/index.html")?.bytes)).toContain('href="/@alice/articles">Articles</a>');
    });

    test("serves the list in every edition language and links each work in that language", async () => {
      const site = await compileArticles();
      const zh = textOf(site.queryVariants.get("/articles?article=zh-Hans")?.bytes);
      expect(zh).toContain('<html lang="zh-Hans">');
      expect(zh).toContain("<title>文章 - Alice</title>");
      expect(zh).toContain('回顾稿 · <time datetime="2026-12-18T00:00:00.000Z">2026年12月18日</time>');
      expect(zh).toContain('<h2 lang="zh-Hans">平衡训练</h2>');
      expect(zh).toContain("平衡能力如何训练。");
      expect(zh).toContain('href="/@alice/balance-training?article=zh-Hans"');
      expect(zh).toContain('href="/@alice/old-essay"');
      expect(zh).toContain('<h2 lang="en">Old Essay</h2>');
      expect(zh).toContain('<link rel="canonical" href="https://zuchiangmai.com/@alice/articles?article=zh-Hans">');
      expect(zh).toContain('hreflang="th" href="https://zuchiangmai.com/@alice/articles?article=th"');
      expect(zh).toContain('hreflang="x-default" href="https://zuchiangmai.com/@alice/articles"');

      const th = textOf(site.queryVariants.get("/articles?article=th")?.bytes);
      expect(th).toContain("ธันวาคม");
      expect(th).toContain("2026</time>");
      expect(th).not.toContain("How balance is trained.");

      const zhPost = textOf(site.queryVariants.get("/balance-training?article=zh-Hans")?.bytes);
      expect(zhPost).toContain('href="/@alice/articles?article=zh-Hans">文章</a>');
    });

    test("shows the original alone when a second edition claims its language", async () => {
      const works = articleWorks.map((work) =>
        work.workRef === "work:new-recap"
          ? { ...work, editions: [edition("en", "Balance Training, Translated Back", undefined), ...work.editions] }
          : work,
      );
      for (const lang of [undefined, "zh-Hans"]) {
        const site = await compileArticles({ works, profile: { name: "Alice", ...(lang ? { lang } : {}) } });
        const pages = [...site.files, ...site.queryVariants].filter(([, file]) => file.mime.startsWith("text/"));
        expect(
          pages.filter(([, file]) => textOf(file.bytes).includes("Translated Back")).map(([path]) => path),
          lang,
        ).toEqual([]);
        const post = site.queryVariants.get("/balance-training?article=en") ?? site.files.get("/balance-training/index.html");
        expect(textOf(post?.bytes), lang).toContain("<title>Balance Training");
        expect(textOf(post?.bytes).match(/hreflang="en"/g), lang).toHaveLength(1);
      }
    });

    test("a site in Chinese opens the list in Chinese and still answers in English", async () => {
      const site = await compileArticles({ profile: { name: "Alice", lang: "zh-Hans" } });
      const zh = site.files.get("/articles/index.html");
      expect(textOf(zh?.bytes)).toContain('<h2 lang="zh-Hans">平衡训练</h2>');
      expect(site.queryVariants.get("/articles?article=zh-Hans")).toBe(zh);
      expect(textOf(site.queryVariants.get("/articles?article=en")?.bytes)).toContain('href="/@alice/balance-training?article=en"');
    });

    test("a home page with a malformed lang still compiles, with English dates", async () => {
      const homeTemplate = '<!doctype html><html lang="zh-12"><head></head><body>{{profile.name}}</body></html>';
      const site = await compileArticles({ theme: { homeTemplate } });
      expect(textOf(site.files.get("/articles/index.html")?.bytes)).toContain("December 18, 2026</time>");
    });

    test("keeps a custom theme's own header and shell and swaps only its list", async () => {
      const tagTemplate = `<!doctype html><html><head><style>body{--lib-accent:#afdaff}</style></head><body><header id="own">{{profile.name}}</header>{{#collection.isArticles}}<i id="flag"></i>{{/collection.isArticles}}<h1>{{collection.title}}</h1><div class="own-list">{{#collection.posts}}<a class="own-row" href="{{&href}}">{{title}}</a>{{/collection.posts}}</div></body></html>`;
      const theme = { homeTemplate: "<!doctype html><html><head></head><body>{{profile.name}}</body></html>", tagTemplate };
      const site = await compileArticles({ theme });
      const html = textOf(site.files.get("/articles/index.html")?.bytes);
      expect(html).toContain('<header id="own">Alice</header>');
      expect(html).toContain('id="flag"');
      expect(html).toContain("--lib-accent:#afdaff");
      expect(html).toContain('class="g-article"');
      expect(html).not.toContain("own-row");
      const tag = textOf(site.files.get("/tag/recap/index.html")?.bytes);
      expect(tag).toContain('class="own-row"');
      expect(tag).not.toContain("g-article");
      expect(tag).not.toContain('id="flag"');

      const listless = await compileArticles({
        theme: { ...theme, tagTemplate: "<!doctype html><html><body>{{collection.title}}</body></html>" },
      });
      expect(textOf(listless.files.get("/articles/index.html")?.bytes)).toContain("Balance Training</h2>");
    });

    test("an uploaded articles.html stays at /articles, and a site with no works sends /articles home", async () => {
      for (const path of ["/articles.html", "/articles/index.html"]) {
        const own = await compileArticles({
          theme: { staticFiles: { [path]: asset("<!doctype html><html><head><title>My own list</title></head><body>Mine</body></html>") } },
        });
        const html = textOf(own.files.get("/articles/index.html")?.bytes);
        expect(html, path).toContain("<title>My own list</title>");
        expect(html, path).not.toContain("g-article");
        expect(
          [...own.queryVariants.keys()].some((key) => key.startsWith("/articles?")),
          path,
        ).toBe(false);
      }

      const empty = await compileArticles({ works: [] });
      expect(empty.files.has("/articles/index.html")).toBe(false);
      expect(empty.redirects.get("/@alice/articles")).toBe("/@alice");
      expect(textOf(empty.files.get("/index.html")?.bytes)).not.toContain("/@alice/articles");
    });
  });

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

  test("pictures and styles that a template names from its own folder open at every page address", async () => {
    const template = (tag: string) => `<!doctype html><html><head><style>main{background:url(assets/paper.png)}</style>
<link rel="stylesheet" href="site.css"></head><body><nav><a href="#work">Work</a><a href="/events/night-talk-1">Event</a><a href="{{site.homeHref}}">Home</a></nav>
<main id="${tag}"><img src="./assets/me.png" srcset="assets/me.png 1x, assets/me.png 2x"><i style="background:url('/assets/paper.png')"></i>
<img src="data:image/svg+xml,%3Csvg fill='url(%23a)'/%3E"><img src="https://example.com/far.png"></main></body></html>`;
    const compiled = await compilePersonalStaticSite({
      handle: "alice",
      did: "did:zu:alice",
      siteOrigin: "https://example.com",
      profile: { name: "Alice" },
      theme: { homeTemplate: template("home"), postTemplate: template("post"), tagTemplate: template("tag") },
      works: contractWorks,
      events: contractEvents,
    });
    for (const path of ["/index.html", "/first-essay/index.html", "/tag/essays/index.html"]) {
      const html = textOf(compiled.files.get(path)?.bytes);
      expect(html).toContain('src="/@alice/assets/me.png" srcset="/@alice/assets/me.png 1x, /@alice/assets/me.png 2x"');
      expect(html).toContain("main{background:url(/@alice/assets/paper.png)}");
      expect(html).toContain("background:url('/@alice/assets/paper.png')");
      expect(html).toContain('href="/@alice/site.css"');
      expect(html).toContain('<a href="#work">');
      expect(html).toContain('<a href="/events/night-talk-1">');
      expect(html).toContain('<a href="&#x2F;@alice">Home</a>');
      expect(html).toContain("fill='url(%23a)'");
      expect(html).toContain('src="https://example.com/far.png"');
    }
  });

  test("static article slots work outside the old portfolio frame without duplicating links or changing custom sites", async () => {
    const slot = '<button type="button" class="reader" data-garden-portfolio="articles" hidden></button>';
    const compile = async (html: string, works: GardenWorkInput[] = contractWorks, did = "did:zu:alice") => {
      const result = await compilePersonalStaticSite({
        handle: "alice",
        did,
        siteOrigin: "https://example.com",
        profile: { name: "Alice" },
        theme: { staticFiles: { "/index.html": asset(`<html lang="en"><body>${html}</body></html>`) } },
        works,
      });
      return textOf(result.files.get("/index.html")?.bytes);
    };
    const result = await compile(`<header>${slot}</header><main>${slot}</main>`);
    expect(result.match(/href="\/@alice\/articles"/g)).toHaveLength(1);
    expect(result).toMatch(/<header><a [^>]*class="reader"[^>]*>Articles<\/a><\/header>/);
    expect(await compile(slot, [])).not.toContain("/@alice/articles");
    expect(
      await compile(
        slot,
        contractWorks.map((w) => ({ ...w, hidden: true })),
      ),
    ).not.toContain("/@alice/articles");
    expect(await compile(`<template>${slot}</template>`)).not.toContain("/@alice/articles");
    expect(await compile(`<a href="articles?lang=en">All talks</a>${slot}`)).not.toContain("/@alice/articles");
    expect(await compile("<footer><nav></nav></footer>")).not.toContain("/@alice/articles");
    expect(await compile("<footer><nav></nav></footer>", contractWorks, `did:v02:${"a".repeat(64)}`)).toContain(
      '<footer><nav><a href="/@alice/articles"',
    );
  });

  test("a plain index.html site passes through untouched while its works use the built-in inner templates", async () => {
    const plain = `<!doctype html><html lang="en"><head><title>Alice</title><style>body{background:#0b191e;--lib-accent:#efb673}</style></head><body><button type="button" hidden>{{profile.name}}</button><p data-i='["Hello","你好"]'>Hello</p><img src="assets/me.png"><a href="#about">About</a></body></html>`;
    const compiled = await compilePersonalStaticSite({
      handle: "alice",
      did: "did:zu:alice",
      siteOrigin: "https://example.com",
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
    expect(homeHtml).toContain('<base href="/@alice/" target="_top">');
    expect(homeHtml).toContain("<title>Alice</title>");
    expect(homeHtml).toContain('<button type="button" hidden="">{{profile.name}}</button>');
    expect(homeHtml).toContain('<p data-i="[&quot;Hello&quot;,&quot;你好&quot;]">Hello</p>');
    expect(homeHtml).toContain('<img src="assets/me.png">');
    expect(homeHtml).not.toContain("garden-articles");
    expect(homeHtml).not.toContain("data-garden-static");
    const postHtml = textOf(compiled.files.get("/first-essay/index.html")?.bytes);
    expect(postHtml).toContain('<base target="_top">');
    expect(postHtml).toContain("--lib-accent: #2f6f55");
    expect(postHtml).not.toContain("#efb673");
    expect(postHtml).not.toContain("#0b191e");
    const notesHtml = textOf(compiled.files.get("/notes/index.html")?.bytes);
    expect(notesHtml).toContain('<base href="/@alice/notes/" target="_top">');
  });

  test("personal Garden canonical archive slugs follow the English manuscript title", async () => {
    const currentMs = cleanManuscript({
      title: "Practical Guide to Gene Therapy From Cellular Fundamentals",
      sections: [{ slide: 0, t: 0, title: "Guide", paragraphs: [{ t: 0, text: "Updated plasmid DNA notes for the archive slug." }] }],
    });
    if (!currentMs) throw new Error("expected manuscript");
    const compiled = await compilePersonalStaticSite({
      handle: "anna",
      did: "did:zu:anna",
      siteOrigin: "https://zuchiangmai.com",
      profile: { name: "Anna" },
      works: [
        {
          workRef: "work:gene",
          workKind: "article",
          shortCode: "3a4d9f7c61",
          archiveSlug: "a-field-guide-to-gene-therapy-from-3a4d9f7c61",
          publishedAt: Date.UTC(2026, 3, 1),
          updatedAt: Date.UTC(2026, 3, 2),
          soleOwnerAuthor: false,
          editions: [
            {
              lang: "en",
              isDefault: true,
              cid: "bafy-gene-en",
              title: "A Field Guide to Gene Therapy From Cellular Fundamentals",
              publishedAt: Date.UTC(2026, 3, 1),
              updatedAt: Date.UTC(2026, 3, 2),
              credits: [{ roleKind: "author", roleLabel: "Author", name: "Anna", entityType: "Person" }],
              manuscript: currentMs,
            },
          ],
        },
      ],
    });
    const html = [...compiled.files.entries()]
      .filter(([path, asset]) => path.endsWith("/index.html") && asset.mime.startsWith("text/html"))
      .map(([, asset]) => textOf(asset.bytes))
      .find((page) => page.includes('rel="canonical"') && page.includes("archive/b/"));
    expect(html).toContain(
      '<link rel="canonical" href="https://zuchiangmai.com/archive/b/practical-guide-to-gene-therapy-from-3a4d9f7c61">',
    );
    expect(html).not.toContain("a-field-guide-to-gene-therapy-from-3a4d9f7c61");
  });

  test("sitemap lastmod never uses a future event start", async () => {
    const now = Date.UTC(2026, 5, 1);
    const compiled = await compilePersonalStaticSite({
      handle: "lin",
      did: "did:zu:lin000000000000000000000000000000",
      siteOrigin: "https://zuchiangmai.com",
      now,
      profile: { name: "Lin" },
      events: [
        {
          ref: "did:zu:city~future-talk",
          slug: "future-talk",
          path: "/events/future-talk",
          title: "Future Talk",
          start: Date.UTC(2028, 0, 14),
          end: Date.UTC(2028, 0, 14, 2),
        },
      ],
    });
    const sitemap = textOf(compiled.files.get("/sitemap.xml")?.bytes);
    expect(sitemap).toContain("https://zuchiangmai.com/@lin");
    expect(sitemap).not.toContain("2028-01-14");
    expect(compiled.lastmod).toBeDefined();
    expect(Date.parse(compiled.lastmod ?? "")).toBeLessThanOrEqual(now);
  });
});
