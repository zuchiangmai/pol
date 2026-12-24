import { describe, expect, test } from "vitest";
import {
  allocateGardenSiteSlugs,
  buildGardenPostClass,
  claimUniqueGardenSlug,
  GARDEN_SLUG_MAX,
  GARDEN_SLUG_RE,
  isInternalGardenTag,
  normalizeExplicitGardenSlug,
  normalizeGardenTag,
  PROTECTED_GARDEN_SLUGS,
  resolveGardenWorkBaseSlug,
  resolveGardenWorkTags,
  transliterateGardenSlug,
} from "../src/index.ts";

describe("Garden flat 1-level slug generation, collision rules, and tag taxonomy", () => {
  test("transliterateGardenSlug handles Chinese pinyin, mixed Latin/CJK, accents, Cyrillic, word-boundary 80-char cap, and emoji", () => {
    expect(transliterateGardenSlug("散步回家")).toBe("san-bu-hui-jia");
    expect(transliterateGardenSlug("AI 与睡眠")).toBe("ai-yu-shui-mian");
    expect(transliterateGardenSlug("  Café & Übergröße — Łódź  ")).toBe("cafe-ubergrosse-lodz");
    expect(transliterateGardenSlug("🌱 ✨")).toBe("");

    const longChinese = "在漫长的雨季里我们重新思考城市公共空间与社区共同体记忆的关系以及未来的可能性";
    const capped = transliterateGardenSlug(longChinese);
    expect(capped.length).toBeLessThanOrEqual(GARDEN_SLUG_MAX);
    expect(GARDEN_SLUG_RE.test(capped)).toBe(true);
    expect(capped.endsWith("-")).toBe(false);
  });

  test("4-tier resolveGardenWorkBaseSlug prioritizes explicit slug, then English sibling edition, then pinyin, then post fallback", () => {
    expect(
      resolveGardenWorkBaseSlug({
        explicitSlug: "Why We Sleep",
        editions: [
          { lang: "zh-Hans", title: "睡眠与认知" },
          { lang: "en", title: "Sleep and Cognition" },
        ],
        defaultTitle: "睡眠与认知",
      }),
    ).toBe("why-we-sleep");

    expect(
      resolveGardenWorkBaseSlug({
        editions: [
          { lang: "zh-Hans", title: "睡眠与认知" },
          { lang: "en-US", title: "Sleep and Cognition" },
        ],
        defaultTitle: "睡眠与认知",
      }),
    ).toBe("sleep-and-cognition");

    expect(
      resolveGardenWorkBaseSlug({
        editions: [{ lang: "zh-Hans", title: "散步回家" }],
        defaultTitle: "散步回家",
      }),
    ).toBe("san-bu-hui-jia");

    expect(
      resolveGardenWorkBaseSlug({
        editions: [{ lang: "zh-Hans", title: "🌱" }],
        defaultTitle: "🌱",
      }),
    ).toBe("post");

    expect(normalizeExplicitGardenSlug("  Custom_Slug!  ")).toBe("custom-slug");
  });

  test("allocateGardenSiteSlugs reserves PROTECTED_GARDEN_SLUGS, pages, and sets first, appends -2/-3 chronologically, locks published slugs, and emits 301 redirects", () => {
    expect(PROTECTED_GARDEN_SLUGS).toEqual([
      "tag",
      "page",
      "_og",
      "assets",
      "feed.xml",
      "feed.json",
      "llms.txt",
      "llms-full.txt",
      "sitemap.xml",
    ]);

    const used = new Set<string>(PROTECTED_GARDEN_SLUGS);
    expect(claimUniqueGardenSlug("Page", used)).toBe("page-2");
    expect(claimUniqueGardenSlug("Tag", used)).toBe("tag-2");

    const allocated = allocateGardenSiteSlugs({
      handle: "lin",
      pages: [{ key: "about", title: "About", order: 1 }],
      sets: [{ key: "sleep-notes", title: "Sleep Notes", prevSlugs: ["old-sleep-series"], order: 1 }],
      works: [
        {
          workRef: "work:second",
          publishedAt: 2000,
          tieBreaker: "bafy2",
          shortCode: "bbbbbbbbbb",
          legacyArticleSlug: "walking-home-bbbbbbbbbb",
          defaultTitle: "Walking Home",
        },
        {
          workRef: "work:first",
          publishedAt: 1000,
          tieBreaker: "bafy1",
          shortCode: "aaaaaaaaaa",
          legacyArticleSlug: "walking-home-aaaaaaaaaa",
          lockedSlug: "walking-home",
          defaultTitle: "Walking Home Slowly",
        },
        {
          workRef: "work:reserved-title",
          publishedAt: 3000,
          defaultTitle: "Page",
        },
        {
          workRef: "work:renamed-slug",
          publishedAt: 4000,
          explicitSlug: "deep-rest",
          lockedSlug: "early-rest",
          prevSlugs: ["sleep-draft"],
          defaultTitle: "Deep Rest",
        },
        {
          workRef: "work:collides-with-page",
          publishedAt: 5000,
          defaultTitle: "About",
        },
      ],
    });

    expect(allocated.pageSlugs.get("about")).toBe("about");
    expect(allocated.setSlugs.get("sleep-notes")).toBe("sleep-notes");
    expect(allocated.workSlugs.get("work:first")).toBe("walking-home");
    expect(allocated.workSlugs.get("work:second")).toBe("walking-home-2");
    expect(allocated.workSlugs.get("work:reserved-title")).toBe("page-2");
    expect(allocated.workSlugs.get("work:renamed-slug")).toBe("deep-rest");
    expect(allocated.workSlugs.get("work:collides-with-page")).toBe("about-2");

    expect(allocated.redirects.get("/@lin/page/1")).toBe("/@lin");
    expect(allocated.redirects.has("/@lin/articles")).toBe(false);
    expect(allocated.redirects.get("/@lin/articles/walking-home")).toBe("/@lin/walking-home");
    expect(allocated.redirects.get("/@lin/articles/walking-home-2")).toBe("/@lin/walking-home-2");
    expect(allocated.redirects.get("/@lin/articles/walking-home-slowly")).toBe("/@lin/walking-home");
    expect(allocated.redirects.get("/@lin/articles/walking-home-aaaaaaaaaa")).toBe("/@lin/walking-home");
    expect(allocated.redirects.get("/@lin/walking-home-aaaaaaaaaa")).toBe("/@lin/walking-home");
    expect(allocated.redirects.get("/@lin/aaaaaaaaaa")).toBe("/@lin/walking-home");
    expect(allocated.redirects.get("/@lin/early-rest")).toBe("/@lin/deep-rest");
    expect(allocated.redirects.get("/@lin/sleep-draft")).toBe("/@lin/deep-rest");
    expect(allocated.redirects.get("/@lin/articles/sleep-draft")).toBe("/@lin/deep-rest");
    expect(allocated.redirects.get("/@lin/old-sleep-series")).toBe("/@lin/sleep-notes");
  });

  test("/articles is the generated list unless the owner's own page or set claims it, and a work never takes it", () => {
    const works = [{ workRef: "work:a", publishedAt: 1000, defaultTitle: "Articles" }];

    const generated = allocateGardenSiteSlugs({ handle: "alice", works });
    expect(generated.hasArticlesPage).toBe(true);
    expect(generated.workSlugs.get("work:a")).toBe("articles-2");

    const empty = allocateGardenSiteSlugs({ handle: "alice" });
    expect(empty.hasArticlesPage).toBe(false);
    expect(empty.redirects.get("/@alice/articles")).toBe("/@alice");

    const ownPage = allocateGardenSiteSlugs({ handle: "alice", works, pages: [{ key: "own", explicitSlug: "articles" }] });
    expect(ownPage.hasArticlesPage).toBe(false);
    expect(ownPage.pageSlugs.get("own")).toBe("articles");

    const renamedPage = allocateGardenSiteSlugs({ handle: "alice", works, pages: [{ key: "articles", title: "My Writing" }] });
    expect(renamedPage.hasArticlesPage).toBe(false);
    expect(renamedPage.redirects.get("/@alice/articles")).toBe("/@alice/my-writing");
  });

  test("Garden tag taxonomy merges intrinsic article/recap type tags, supports #internal tags, and builds Ghost post_class tokens", () => {
    expect(isInternalGardenTag("#featured")).toBe(true);
    expect(isInternalGardenTag("essays")).toBe(false);
    expect(normalizeGardenTag("#featured")).toEqual({
      raw: "#featured",
      name: "featured",
      slug: "featured",
      internal: true,
      cssClass: "tag-hash-featured",
    });

    const recapTags = resolveGardenWorkTags("recap", ["Sleep", "#featured"]);
    expect(recapTags.map((t) => [t.slug, t.internal, t.cssClass])).toEqual([
      ["recap", false, "tag-recap"],
      ["sleep", false, "tag-sleep"],
      ["featured", true, "tag-hash-featured"],
    ]);

    const hiddenTypeTags = resolveGardenWorkTags("recap", ["#recap", "Essays"]);
    expect(hiddenTypeTags.map((t) => [t.slug, t.internal, t.cssClass])).toEqual([
      ["recap", true, "tag-hash-recap"],
      ["essays", false, "tag-essays"],
    ]);

    expect(buildGardenPostClass({ tags: recapTags, hasImage: false })).toBe("post tag-recap tag-sleep tag-hash-featured featured no-image");
    expect(buildGardenPostClass({ isPage: true, hasImage: true })).toBe("post page");
  });
});
