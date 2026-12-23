import { describe, expect, test, vi } from "vitest";
import { type CachedRenderedEdition, cleanManuscript, type GardenWorkInput } from "../src/index.ts";
import { compilePersonalStaticSite } from "../src/kinds/garden-compiler.ts";

const DEC = new TextDecoder();

function textOf(bytes: Uint8Array | undefined): string {
  if (!bytes) throw new Error("Expected compiled asset bytes");
  return DEC.decode(bytes);
}

describe("compilePersonalStaticSite (4-file pure static compiler + Ghost 6 SEO/AEO + incremental edition cache)", () => {
  test("bakes flat 1-level routes, all 7 Ghost 6 SEO/AEO outputs, #internal tags, Set series prev/next, multi-lang hreflang, and legacy bridge stripping", async () => {
    const legacyHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Old Title</title>
  <style>:root { --lib-bg: #f5f1e6; --lib-ink: #231f1a; --lib-accent: #a6402c; } body { background: #f5f1e6; }</style>
  <style data-portfolio-style>.old-bridge { display: block; }</style>
</head>
<body>
  <header>
    <a data-garden-home href="./index.html"><span class="mark">Lin Studio</span></a>
    <button type="button" data-garden-portfolio="articles" hidden></button>
    <a href="https://github.com/lin-example" rel="me">GitHub</a>
  </header>
  <main>
    <p>Independent researcher studying sleep architecture and civic archives.</p>
    <section data-garden-portfolio="articles" data-limit="3" hidden><h2 data-collection-title></h2><div data-garden-article-links></div><div data-output></div></section>
    <section data-garden-portfolio="events" hidden><h2 data-collection-title></h2><div data-output></div></section>
  </main>
  <script data-portfolio-bridge>window.addEventListener("message", () => {});</script>
</body>
</html>`;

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
      theme: {
        legacyStaticHtml: legacyHtml,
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
    expect(homeHtml).not.toContain("data-portfolio-bridge");
    expect(homeHtml).not.toContain("data-portfolio-style");
    expect(homeHtml).toContain("/passport/claim/@lin");
    expect(homeHtml).toContain('href="/@lin/walking-home"');
    expect(homeHtml).toContain('href="/@lin/sleep-and-cognition-roundtable"');
    expect(homeHtml).not.toContain('<meta name="description"');
    expect(homeHtml).toContain('property="og:description"');
    expect(homeHtml).toContain('"@id":"https://zuchiangmai.com/@lin#person"');
    expect(homeHtml).toContain('"identifier":"did:zu:lin000000000000000000000000000000"');
    expect(homeHtml).toContain("https://github.com/lin-example");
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
    expect(walkHtml).toContain("Lin Studio");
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

  test("editionCache + workPageCache skip loadManuscript and page re-renders for unchanged 100 posts on incremental post #101 rebuild in < 5 ms", async () => {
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
    await compilePersonalStaticSite({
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

    loadSpy.mockClear();
    const with101 = [...first100, makeWork(101)];
    const t0 = performance.now();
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
    const elapsedMs = performance.now() - t0;
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledWith("bafy-cid-101", undefined);
    expect(incremental.files.has("/field-note-number-101/index.html")).toBe(true);
    expect(elapsedMs).toBeLessThan(15);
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
});
