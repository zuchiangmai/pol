import { expect, test } from "vitest";
import {
  applyStudioTextEdit,
  bakeStaticSite,
  defaultStudioDraft,
  parseStudioAiResponse,
  studioFrom,
  validateStaticHtml,
} from "../src/static-baker.ts";

test("bakeStaticSite renders pure clean static /index.html and /<slug>/index.html in publish mode and plaintext-only bindings in preview mode", () => {
  const base = defaultStudioDraft({ name: "林清禾", bio: "声音田野记录", now: Date.UTC(2026, 11, 3) });
  const studio = {
    ...base,
    profile: {
      ...base.profile,
      avatarPath: "/media/avatar1.png",
    },
    articles: [
      ...base.articles,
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
  expect(published.files.map((f) => f.path)).toEqual(["/index.html", "/pinned-essay/index.html", "/first-note/index.html"]);
  expect(published.homeHtml).toContain("林清禾");
  expect(published.homeHtml.indexOf("置顶长文：山中来信")).toBeLessThan(published.homeHtml.indexOf("写给来访朋友的第一封信"));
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
});
