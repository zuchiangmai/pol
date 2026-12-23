import { expect, test } from "vitest";
import {
  applyStudioTextEdit,
  bakeStaticSite,
  buildStudioAiMessages,
  defaultStudioDraft,
  FOUNDATION_STYLES,
  inspectStudioPublicationSupport,
  normalizeSlug,
  parseStudioAiResponse,
  studioFrom,
  upgradeStudioWithArticlesSection,
  validateStaticHtml,
} from "../src/static-baker.ts";

test("bakeStaticSite renders pure clean static /index.html and /<slug>/index.html in publish mode and plaintext-only bindings in preview mode", () => {
  const base = defaultStudioDraft({ name: "林清禾", bio: "声音田野记录", now: Date.UTC(2026, 11, 3) });
  expect(base.profile.secArticlesTitle).toBe("文章");
  expect(base.articles).toEqual([]);
  const studio = {
    ...base,
    profile: {
      ...base.profile,
      avatarPath: "/media/avatar1.png",
    },
    articles: [
      {
        id: "art-unpinned",
        slug: "autumn-note",
        date: "2026-12-01",
        title: "秋日短札",
        summary: "普通文章",
        html: "<p>秋日散步记录。</p>",
        enabled: true,
      },
      {
        id: "art-pinned",
        slug: "pinned-essay",
        date: "2026-12-03",
        title: "置顶长文：山中来信",
        summary: "排在最前面的精选文章",
        html: '<p>附图：</p><img src="/media/photo1.png" alt="" />',
        enabled: true,
        pinned: true,
      },
    ],
    curations: [
      {
        id: "cur-1",
        title: "四海圆桌录音精选",
        note: "最值得反复听的四段对话",
        enabled: true,
        pinned: true,
        items: [{ ref: "did:zu:ada/1", title: "夜谈一", url: "https://zuchiangmai.com" }],
      },
    ],
  };
  const events = [
    {
      id: "did:zu:ada/ev1",
      title: "清迈声音漫步",
      date: "2026/12/06",
      startMs: 1_796_500_000_000,
      place: "4Seas 庭院",
      note: "主理人 · 12 人报名",
      enabled: true,
    },
  ];

  const published = bakeStaticSite(studio, events, [{ label: "GitHub", url: "https://github.com/example" }], { preview: false });
  expect(published.files.map((f) => f.path)).toEqual(["/index.html", "/pinned-essay/index.html", "/autumn-note/index.html"]);
  expect(published.homeHtml).toContain("林清禾");
  expect(published.homeHtml.indexOf("置顶长文：山中来信")).toBeLessThan(published.homeHtml.indexOf("秋日短札"));
  expect(published.homeHtml).toContain("四海圆桌录音精选");
  expect(published.homeHtml).toContain("夜谈一");
  expect(published.homeHtml).toContain("清迈声音漫步");
  expect(published.homeHtml).toContain("./media/avatar1.png");
  expect(published.homeHtml).not.toContain("contenteditable");
  expect(published.homeHtml).not.toContain("data-garden-studio");
  expect(published.articleHtmlBySlug["pinned-essay"]).toContain("← 林清禾");
  expect(published.articleHtmlBySlug["pinned-essay"]).toContain("../index.html");
  expect(published.articleHtmlBySlug["pinned-essay"]).toContain("../media/photo1.png");

  const preview = bakeStaticSite(studio, events, [], {
    preview: true,
    mediaUrls: { "/media/avatar1.png": "data:image/png;base64,AAAA" },
  });
  expect(preview.homeHtml).toContain('contenteditable="plaintext-only"');
  expect(preview.homeHtml).toContain('data-bind="profile.name"');
  expect(preview.homeHtml).toContain("data:image/png;base64,AAAA");
  expect(preview.homeHtml).toContain("garden:text");

  const edited = applyStudioTextEdit(studio, { bind: "profile.tagline", value: "原地修改后的新简介" });
  expect(edited.profile.tagline).toBe("原地修改后的新简介");
  const eventEdited = applyStudioTextEdit(edited, { bind: "event:did:zu:ada/ev1:note", value: "主理人 · 已满员" });
  expect(eventEdited.eventOverrides["did:zu:ada/ev1"]?.note).toBe("主理人 · 已满员");
  const roundtripped = studioFrom(JSON.parse(JSON.stringify(eventEdited)));
  expect(roundtripped?.profile.tagline).toBe("原地修改后的新简介");
  expect(roundtripped?.articles.find((a) => a.id === "art-pinned")?.pinned).toBe(true);
});

test("an imported page's pictures under any folder show in the studio preview and keep their own paths when published", () => {
  const base = defaultStudioDraft({ name: "Dr. Kim Lye", bio: "", now: Date.UTC(2026, 11, 5) });
  const studio = {
    ...base,
    externalHtml: [
      "<!doctype html><html><head><style>h1{color:red}</style></head><body>",
      '<img src="assets/portrait.jpg" alt="">',
      '<img src="./assets/logo.png?v=2" alt="">',
      '<img src="/assets/wide.jpg" alt="">',
      '<img src="assets/missing.jpg" alt="">',
      '<img src="https://example.com/far.jpg" alt="">',
      "<h1>Dr. Kim Lye</h1></body></html>",
    ].join(""),
  };
  const mediaUrls = {
    "/assets/portrait.jpg": "data:image/jpeg;base64,PORTRAIT",
    "/assets/logo.png": "data:image/png;base64,LOGO",
    "/assets/wide.jpg": "data:image/jpeg;base64,WIDE",
  };

  const preview = bakeStaticSite(studio, [], [], { preview: true, mediaUrls });
  expect(preview.homeHtml).toContain('src="data:image/jpeg;base64,PORTRAIT"');
  expect(preview.homeHtml).toContain('src="data:image/png;base64,LOGO"');
  expect(preview.homeHtml).toContain('src="data:image/jpeg;base64,WIDE"');
  expect(preview.homeHtml).toContain('src="assets/missing.jpg"');
  expect(preview.homeHtml).toContain('src="https://example.com/far.jpg"');
  expect(preview.homeHtml).toContain("h1{color:red}");

  const published = bakeStaticSite(studio, [], [], { preview: false });
  expect(published.homeHtml).toContain('src="assets/portrait.jpg"');
  expect(published.homeHtml).toContain('src="./assets/logo.png?v=2"');
  expect(published.homeHtml).not.toContain("data:image");
});

test("validateStaticHtml strips external scripts, external stylesheets, inline event handlers, and javascript: URLs while preserving inline SVG/style", () => {
  const dirty = `<!doctype html><html><head>
    <link rel="stylesheet" href="https://evil.example/a.css" />
    <script src="https://evil.example/x.js"></script>
    <style>body { background: #f5f1e6; }</style>
  </head><body>
    <h1 onclick="alert(1)">林清禾</h1>
    <a href="javascript:alert(2)">bad</a>
    <a href="https://zuchiangmai.com">good</a>
    <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>
  </body></html>`;
  const res = validateStaticHtml(dirty);
  expect(res.ok).toBe(false);
  expect(res.cleanHtml).not.toContain("evil.example");
  expect(res.cleanHtml).not.toContain("onclick");
  expect(res.cleanHtml).not.toContain("javascript:");
  expect(res.cleanHtml).toContain("https://zuchiangmai.com");
  expect(res.cleanHtml).toContain("<circle");
});

test("parseStudioAiResponse extracts fenced JSON and sanitizes AI-generated templates", () => {
  const raw = [
    "```json",
    JSON.stringify({
      styleLabel: "水系手卷",
      styleDna: "Warm serif scroll with river lines",
      bg: "#f5f1e6",
      ink: "#231f1a",
      accent: "#a6402c",
      summaryReply: "已生成专属水系手卷静态页。",
      homeTemplate:
        '<!doctype html><html><head><script src="https://cdn.example/bad.js"></script></head><body><h1 data-bind="profile.name">{{profile.name}}</h1></body></html>',
    }),
    "```",
  ].join("\n");
  const parsed = parseStudioAiResponse(raw);
  expect(parsed).not.toBeNull();
  expect(parsed?.styleLabel).toBe("水系手卷");
  expect(parsed?.homeTemplate).not.toContain("cdn.example");
  expect(parsed?.homeTemplate).toContain("{{profile.name}}");
  expect(parsed?.homeTemplate).toContain('data-garden-portfolio="events"');
  expect(parsed?.homeTemplate).toContain("data-garden-home");
  expect(parsed?.homeTemplate).toContain('property="og:site_name"');
  expect(parsed?.homeTemplate).toContain("data-locale");
  const again = parseStudioAiResponse(JSON.stringify(parsed));
  expect(again?.homeTemplate.match(/data-garden-portfolio=/g)).toHaveLength(4);
  expect(again?.homeTemplate.match(/data-garden-agenda/g)).toHaveLength(1);
  expect(again?.homeTemplate).toContain("data-action");
  expect(again?.homeTemplate).toContain("data-collection-title");
});

test("a live section is an explicit per-page choice and survives a Studio round trip", () => {
  const draft = defaultStudioDraft({ name: "Reader", bio: "", now: 100 });
  const homeTemplate =
    '<!doctype html><html><body><aside data-garden-portfolio="events" hidden><template><button data-open><strong data-title></strong></button></template><div data-output></div></aside></body></html>';
  const studio = { ...draft, homeTemplate };
  const custom = parseStudioAiResponse(JSON.stringify({ homeTemplate }));
  expect(custom?.homeTemplate).not.toContain("data-garden-agenda");
  const plain = bakeStaticSite(
    { ...draft, homeTemplate: "<!doctype html><html><body><h1>{{profile.name}}</h1></body></html>" },
    [],
  ).homeHtml;
  expect(plain).not.toContain("garden:portfolio:v1");
  const site = bakeStaticSite(studio, []).homeHtml;
  expect(site).not.toContain("garden:portfolio:v1");
  expect(site).toContain('data-garden-portfolio="events"');
  expect(site).toContain("data-title");
  expect(bakeStaticSite(studio, [], [], { preview: true }).homeHtml).not.toContain("garden:portfolio:v1");
  expect(bakeStaticSite({ ...studio, externalHtml: site }, []).homeHtml).toContain('data-garden-portfolio="events"');
});

test("a translated span keeps all editions through authoring, preview and another bake", () => {
  const draft = defaultStudioDraft({ name: "Poet", now: 1 });
  const source = `<!doctype html><html><body><p data-i='["A line","一行","บรรทัด"]'>A line</p></body></html>`;
  const parsed = parseStudioAiResponse(JSON.stringify({ homeTemplate: source }));
  if (!parsed) throw new Error("Missing home");
  const authoring = { ...draft, homeTemplate: parsed.homeTemplate };
  const preview = bakeStaticSite(authoring, [], [], { preview: true }).homeHtml;
  const saved = bakeStaticSite(authoring, []).homeHtml;
  const uploaded = bakeStaticSite({ ...draft, externalHtml: saved }, []).homeHtml;
  for (const html of [preview, saved, uploaded]) {
    expect(html).toContain('data-i="[&quot;A line&quot;,&quot;一行&quot;,&quot;บรรทัด&quot;]"');
  }
});

test("the design brief reserves the stage for the author and opens finished events in the site reader", () => {
  const draft = defaultStudioDraft({ name: "Reader", bio: "", now: 100 });
  const brief = buildStudioAiMessages(draft, { prompt: "My personal home" })[0]?.content;
  expect(brief).toContain('data-garden-portfolio="events"');
  expect(brief).toContain('data-garden-portfolio="articles"');
  expect(brief).toContain("data-garden-home");
  expect(brief).toContain("Finished events open the matching edited article immediately");
  expect(brief).toContain("owner selected for display");
  expect(brief).toContain("optional portrait");
  expect(brief).toContain("never display or link raw PDFs");
  expect(brief).not.toContain("accurately labeled source link");
  expect(brief).not.toContain("Only display Articles and Events");
  expect(brief).not.toMatch(/Hosted Events section|data-link|data-include/);
});

test("only an unspecified contact list inherits card links across serialization, preview and publication", () => {
  const base = defaultStudioDraft({ now: 0 });
  const card = [{ label: "Card", url: "https://public.example" }];
  const fresh = studioFrom(JSON.parse(JSON.stringify(base)));
  const hidden = studioFrom({ ...base, links: [] });
  if (!fresh || !hidden) throw new Error("Missing studio draft");
  for (const preview of [true, false]) {
    expect(bakeStaticSite(fresh, [], card, { preview }).homeHtml).toContain("https://public.example");
    expect(bakeStaticSite(hidden, [], card, { preview }).homeHtml).not.toContain("https://public.example");
  }
});

test("static contacts support one safe email recipient, bare domains and existing web links", () => {
  const base = defaultStudioDraft({ now: 0 });
  const url = `https://example.org/${"a".repeat(600)}`;
  const raw = [
    { label: "Bookings", url: "mail+work@example.org" },
    { label: "Website", url: "example.org/home" },
    { label: "Shop", url },
    { label: "Contact", kind: "email", value: "artist@example.org", url: "" },
    ...[
      "javascript:alert(1)",
      "mailto:bad",
      "a@@example.org",
      "mailto:a@example.org?bcc=b@example.org",
      "x%0a@example.org",
      "mailto:x@example.org?subject=secret",
      "https://user@example.org",
      "https://",
      "mailto:x@.example.org",
    ].map((url) => ({ label: "Unsafe", url })),
  ];
  const studio = studioFrom({ ...base, links: raw });
  if (!studio) throw new Error("Missing studio draft");
  const html = bakeStaticSite(studio, []).homeHtml;
  expect(html).toContain('href="mailto:mail+work@example.org"');
  expect(html).toContain('href="mailto:artist@example.org"');
  expect(html).toContain('href="https://example.org/home"');
  expect(html).toContain(url);
  for (const link of raw.slice(4))
    expect(bakeStaticSite({ ...base, links: [{ label: link.label, url: link.url }] }, []).homeHtml).not.toContain(">Unsafe<");
});

test("homepages show a selectable business address once, even when the address itself is the label", () => {
  const base = defaultStudioDraft({ now: 0 });
  const url = "mailto:artist@example.org";
  for (const label of ["Bookings", "artist@example.org"]) {
    const links = [{ label, url }];
    const { homeHtml } = bakeStaticSite({ ...base, links }, []);
    expect(homeHtml.match(/artist@example\.org/g)).toHaveLength(2);
    const homeTemplate = "<html><body>{{#links}}{{#email}}<span>{{email}}</span>{{/email}}{{/links}}</body></html>";
    expect(bakeStaticSite({ ...base, links, homeTemplate }, []).homeHtml).toContain("<span>artist@example.org</span>");
  }
});

test("defaultStudioDraft starts with zero sample articles and bakes only /index.html", () => {
  const base = defaultStudioDraft({ name: "Ada", bio: "Field notes", now: Date.UTC(2026, 11, 21) });
  expect(base.articles).toEqual([]);
  const baked = bakeStaticSite(base, []);
  expect(baked.files.map((f) => f.path)).toEqual(["/index.html"]);
  expect(baked.articleHtmlBySlug).toEqual({});
  expect(baked.homeHtml).not.toContain("first-note");
  expect(baked.homeHtml).not.toContain("写给来访朋友的第一封信");
});

test("colliding slugs disambiguate deterministically without overwriting HTML, and pure CJK slugs stay pinned to article.id across reorder, pin, and draft toggles", () => {
  expect(normalizeSlug("One Book", "fallback")).toBe("one-book");
  const base = defaultStudioDraft({ name: "Lin", bio: "", now: Date.UTC(2026, 11, 21) });
  const bookUpper = {
    id: "art-book-1",
    slug: "One Book",
    date: "2026-12-01",
    title: "One Book",
    summary: "",
    html: "<p>First book content</p>",
    enabled: true,
  };
  const bookLower = {
    id: "art-book-2",
    slug: "one-book",
    date: "2026-12-02",
    title: "one-book",
    summary: "",
    html: "<p>Second book content</p>",
    enabled: true,
  };
  const bookFromTitle = {
    id: "art-book-3",
    slug: "",
    date: "2026-12-03",
    title: "One   Book!",
    summary: "",
    html: "<p>Third book content</p>",
    enabled: true,
  };
  const cjkArticle = {
    id: "art-shan-7",
    slug: "山中来信",
    date: "2026-12-04",
    title: "山中来信",
    summary: "纯中文标题",
    html: "<p>松风煮茗正文</p>",
    enabled: true,
  };
  const draftArticle = {
    id: "art-draft-9",
    slug: "春夜草稿",
    date: "2026-12-05",
    title: "春夜草稿",
    summary: "",
    html: "<p>私密草稿正文</p>",
    enabled: false,
  };

  const baked = bakeStaticSite(
    {
      ...base,
      articles: [bookUpper, bookLower, bookFromTitle, cjkArticle, draftArticle],
    },
    [],
  );

  expect(baked.files.map((f) => f.path)).toEqual([
    "/index.html",
    "/one-book/index.html",
    "/one-book-2/index.html",
    "/one-book-3/index.html",
    "/art-shan-7/index.html",
  ]);
  expect(baked.articleHtmlBySlug["one-book"]).toContain("First book content");
  expect(baked.articleHtmlBySlug["one-book"]).not.toContain("Second book content");
  expect(baked.articleHtmlBySlug["one-book-2"]).toContain("Second book content");
  expect(baked.articleHtmlBySlug["one-book-2"]).not.toContain("First book content");
  expect(baked.articleHtmlBySlug["one-book-3"]).toContain("Third book content");
  expect(baked.articleHtmlBySlug["art-shan-7"]).toContain("松风煮茗正文");
  expect(baked.articleHtmlBySlug["art-draft-9"]).toBeUndefined();
  expect(baked.slugConflicts).toEqual([
    { id: "art-book-2", requestedSlug: "one-book", resolvedSlug: "one-book-2", conflictWithId: "art-book-1" },
    { id: "art-book-3", requestedSlug: "one-book", resolvedSlug: "one-book-3", conflictWithId: "art-book-1" },
  ]);

  const reordered = bakeStaticSite(
    {
      ...base,
      articles: [{ ...bookLower, pinned: true }, { ...cjkArticle, pinned: true }, { ...bookUpper, enabled: false }, bookFromTitle],
    },
    [],
  );
  expect(reordered.files.some((f) => f.path === "/art-shan-7/index.html")).toBe(true);
  expect(reordered.files.some((f) => /\/post-\d+\/index\.html$/.test(f.path))).toBe(false);
  expect(reordered.articleHtmlBySlug["art-shan-7"]).toContain("松风煮茗正文");

  const previewBaked = bakeStaticSite(
    {
      ...base,
      articles: [bookUpper, cjkArticle, draftArticle],
    },
    [],
    [],
    { preview: true },
  );
  expect(previewBaked.files.map((f) => f.path)).toEqual(["/index.html", "/one-book/index.html", "/art-shan-7/index.html"]);
  expect(previewBaked.homeHtml).not.toContain("春夜草稿");
  expect(previewBaked.articleHtmlBySlug["art-shan-7"]).toContain("松风煮茗正文");
  expect(previewBaked.articleHtmlBySlug["art-draft-9"]).toContain("私密草稿正文");
});

test("all five foundation templates and generatedHome wire hidden articles (data-limit=3) and events portfolio sections", () => {
  expect(FOUNDATION_STYLES.map((s) => s.id)).toEqual(["letter", "folio", "horizon", "chrono", "void"]);
  for (const style of FOUNDATION_STYLES) {
    const draft = {
      ...defaultStudioDraft({ name: "Lin", bio: "Notes", now: Date.UTC(2026, 11, 21) }),
      styleId: style.id,
      homeTemplate: style.homeTemplate,
      postTemplate: style.postTemplate,
    };
    const support = inspectStudioPublicationSupport(draft);
    expect(support).toEqual({
      status: "connected",
      conflictingPaths: [],
      hasArticlesSection: true,
    });
    const { homeHtml } = bakeStaticSite(draft, []);
    expect(homeHtml).toMatch(/<section\b[^>]*data-garden-portfolio="articles"[^>]*data-limit="3"[^>]*hidden/);
    expect(homeHtml).toMatch(/<section\b[^>]*data-garden-portfolio="events"[^>]*hidden/);
  }

  const aiParsed = parseStudioAiResponse(
    JSON.stringify({
      styleLabel: "静谧纸页",
      styleDna: "Minimal editorial paper",
      bg: "#faf8f4",
      ink: "#1f1d1a",
      accent: "#2f6f55",
      summaryReply: "已生成新版主页。",
      homeTemplate: "<!doctype html><html><head><title>Lin</title></head><body><main><h1>{{profile.name}}</h1></main></body></html>",
    }),
  );
  if (!aiParsed) throw new Error("Expected parsed AI response");
  expect(aiParsed.homeTemplate).toMatch(/<section\b[^>]*data-garden-portfolio="articles"[^>]*data-limit="3"[^>]*hidden/);
  expect(aiParsed.homeTemplate).toMatch(/<section\b[^>]*data-garden-portfolio="events"[^>]*hidden/);
});

test("inspectStudioPublicationSupport distinguishes connected, custom-unconnected, and /articles* conflicts without silently rewriting custom externalHtml", () => {
  const customHtml = "<!doctype html><html><head><title>Custom</title></head><body><main><h1>Bespoke Archive</h1></main></body></html>";
  const customDraft = {
    ...defaultStudioDraft({ name: "Custom", bio: "", now: Date.UTC(2026, 11, 21) }),
    externalHtml: customHtml,
  };
  const unconnected = inspectStudioPublicationSupport(customDraft);
  expect(unconnected).toEqual({
    status: "custom-unconnected",
    conflictingPaths: [],
    hasArticlesSection: false,
  });

  const bakedUntouched = bakeStaticSite(customDraft, []);
  expect(bakedUntouched.homeHtml).toContain("<h1>Bespoke Archive</h1>");
  expect(bakedUntouched.homeHtml).not.toContain('data-garden-portfolio="articles"');

  const previewUpgraded = upgradeStudioWithArticlesSection(customDraft);
  expect(customDraft.externalHtml).toBe(customHtml);
  expect(inspectStudioPublicationSupport(previewUpgraded)).toEqual({
    status: "connected",
    conflictingPaths: [],
    hasArticlesSection: true,
  });
  const bakedUpgraded = bakeStaticSite(previewUpgraded, []);
  expect(bakedUpgraded.homeHtml).toContain("<h1>Bespoke Archive</h1>");
  expect(bakedUpgraded.homeHtml).toMatch(/<section\b[^>]*data-garden-portfolio="articles"[^>]*data-limit="3"[^>]*hidden/);

  const slugConflictDraft = {
    ...defaultStudioDraft({ name: "Lin", bio: "", now: Date.UTC(2026, 11, 21) }),
    articles: [
      {
        id: "legacy-articles",
        slug: "articles",
        date: "2026-12-01",
        title: "Articles",
        summary: "Legacy static articles index",
        html: "<p>Legacy static page</p>",
        enabled: true,
      },
    ],
  };
  expect(inspectStudioPublicationSupport(slugConflictDraft)).toEqual({
    status: "conflict",
    conflictingPaths: ["/articles/index.html"],
    hasArticlesSection: true,
  });

  expect(inspectStudioPublicationSupport(customDraft, ["/articles.html", "/articles/my-essay/index.html", "/about.html"])).toEqual({
    status: "conflict",
    conflictingPaths: ["/articles.html", "/articles/my-essay/index.html"],
    hasArticlesSection: false,
  });
});
