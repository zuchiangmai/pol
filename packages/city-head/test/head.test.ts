import { expect, test } from "vitest";
import {
  agentMapOf,
  articleLangOf,
  atomFeedXml,
  type Card,
  cityLlmsTxt,
  clampSitemapLastmod,
  crawlerPage,
  emptyCityFeed,
  escapeHtml,
  fallbackHomeMarkdown,
  fallbackPreviewMarkdown,
  feedScopeOf,
  fillPage,
  hasHead,
  headOf,
  isKnownSpaShellRoute,
  isPublicMarkdownRoute,
  isScriptlessCrawlerUa,
  jsonFeedText,
  jsonLd,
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
  runtimeConfigTag,
  sitemapIndexXml,
  sitemapXml,
  siteOf,
} from "../src/head.ts";

const SITE = "https://zuchiangmai.com";
const home: Place = { site: SITE, path: "/", logo: undefined, noindex: false };

const PAGE = [
  "<!doctype html>",
  '<html lang="zh-CN">',
  "  <head>",
  '    <meta charset="utf-8" />',
  "    <title>城</title>",
  '    <link rel="apple-touch-icon" href="/icon-180.png" />',
  '    <link rel="icon" href="/icon-192.png" />',
  "    <style>#landing { inset: 0; }</style>",
  '    <script type="module" crossorigin src="/assets/index-AbCdEf12.js"></script>',
  '    <link rel="modulepreload" crossorigin href="/assets/kernel-12345678.js">',
  "  </head>",
  "  <body>",
  "    <svg><title>not the page's</title></svg>",
  '    <main id="app"></main>',
  "  </body>",
  "</html>",
  "",
].join("\n");

test("the city's name is the title, the site's name and og:title; its description the description and og:description", () => {
  const head = headOf({ name: "ZuChiangMai", about: "A city in Chiang Mai." }, home);
  expect(head.title).toBe("ZuChiangMai");
  expect(head.appTitle).toBe("ZuChiangMai");
  expect(head.indexed).toBe(true);
  expect(head.tags).toEqual([
    '<meta name="description" content="A city in Chiang Mai.">',
    '<meta property="og:site_name" content="ZuChiangMai">',
    '<meta name="application-name" content="ZuChiangMai">',
    '<meta property="og:title" content="ZuChiangMai">',
    '<meta name="twitter:title" content="ZuChiangMai">',
    '<meta property="og:description" content="A city in Chiang Mai.">',
    '<meta property="og:type" content="website">',
    '<meta property="og:url" content="https://zuchiangmai.com/">',
    '<meta name="twitter:card" content="summary">',
    '<link rel="canonical" href="https://zuchiangmai.com/">',
    '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"ZuChiangMai","url":"https://zuchiangmai.com/"}</script>',
  ]);
});

test("text and attributes are escaped; JSON-LD cannot close its script", () => {
  const name = `A&B <"city"> 'x' </script><script>alert(1)</script>`;
  const head = headOf({ name, about: `"about" & <b>` }, home);
  const page = fillPage(PAGE, head);
  expect(page).toContain(
    "<title>A&amp;B &lt;&quot;city&quot;&gt; &#39;x&#39; &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>",
  );
  expect(page).toContain('<meta name="description" content="&quot;about&quot; &amp; &lt;b&gt;">');
  const open = '<script type="application/ld+json">';
  const element = head.tags.find((tag) => tag.startsWith(open)) ?? "";
  expect(element.endsWith("</script>")).toBe(true);
  const ld = element.slice(open.length, -"</script>".length);
  expect(ld).not.toContain("<");
  expect(ld).toContain("\\u003c/script>");
  expect(JSON.parse(ld)).toMatchObject({ "@type": "WebSite", name });
  expect(page).toContain(element);
  expect(page.match(/<script>alert/g)).toBeNull();
  expect(jsonLd({ a: "</script>" })).toBe('{"a":"\\u003c/script>"}');
  expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
});

test("an empty description: no description, no og:description", () => {
  for (const card of [{ name: "ZuChiangMai" }, { name: "ZuChiangMai", about: "" }, { name: "ZuChiangMai", about: "   " }]) {
    const tags = headOf(card, home).tags.join("\n");
    expect(tags).not.toContain('name="description"');
    expect(tags).not.toContain("og:description");
    expect(tags).toContain('property="og:title"');
  }
});

test("an empty name, or no card: the built title stays, and nothing names the site", () => {
  for (const card of [{ name: "" }, { name: "  " }, undefined]) {
    const head = headOf(card, home);
    expect(head.title).toBeUndefined();
    expect(head.appTitle).toBeUndefined();
    const page = fillPage(PAGE, head);
    expect(page).toContain("<title>城</title>");
    expect(page).not.toContain("og:site_name");
    expect(page).not.toContain("application-name");
    expect(page).not.toContain("og:title");
    expect(page).not.toContain("application/ld+json");
    expect(page).toContain('<link rel="canonical" href="https://zuchiangmai.com/">');
  }
});

test("off the public list, or a deployment that says noindex: robots noindex, and not indexed", () => {
  const listed: Card = { name: "ZuChiangMai" };
  const unlisted: Card = { name: "ZuChiangMai", listed: false };
  expect(headOf(listed, home).indexed).toBe(true);
  expect(headOf(listed, home).tags).not.toContain('<meta name="robots" content="noindex">');
  for (const head of [headOf(unlisted, home), headOf(listed, { ...home, noindex: true }), headOf(undefined, { ...home, noindex: true })]) {
    expect(head.indexed).toBe(false);
    expect(head.tags).toContain('<meta name="robots" content="noindex">');
  }
});

test("a page other than the city's home: og:url is its address, and there is no canonical link and no JSON-LD", () => {
  const head = headOf({ name: "ZuChiangMai" }, { ...home, path: "/@logan" });
  expect(head.tags).toContain('<meta property="og:url" content="https://zuchiangmai.com/@logan">');
  expect(head.tags.join("\n")).not.toContain("canonical");
  expect(head.tags.join("\n")).not.toContain("ld+json");
  const unknown = headOf({ name: "ZuChiangMai" }, { ...home, path: undefined });
  expect(unknown.tags.join("\n")).not.toMatch(/og:url|canonical|ld\+json/);
  const nowhere = headOf({ name: "ZuChiangMai" }, { site: undefined, path: "/", logo: { path: "/x", icon: undefined }, noindex: false });
  expect(nowhere.tags.join("\n")).not.toMatch(/og:url|canonical|ld\+json/);
});

test("the logo's address is og:image, only when there is one", () => {
  const logo = { path: "/.well-known/pol-head/logo?v=0123456789abcdef", icon: undefined };
  expect(headOf({ name: "Z" }, { ...home, logo }).tags).toContain(`<meta property="og:image" content="${SITE}${logo.path}">`);
  expect(headOf({ name: "Z" }, home).tags.join("\n")).not.toContain("og:image");
});

test("the page is filled after its title; every other byte stays as built", () => {
  const head = headOf({ name: "ZuChiangMai", about: "About." }, home);
  const page = fillPage(PAGE, head);
  const [before, after] = PAGE.split("<title>城</title>");
  expect(page.startsWith(`${before}<title>ZuChiangMai</title>\n    <meta name="description" content="About.">`)).toBe(true);
  expect(page.endsWith(after ?? "")).toBe(true);
  expect(page.length - PAGE.length).toBe(
    head.tags.reduce((n, tag) => n + "\n    ".length + tag.length, 0) + "ZuChiangMai".length - "城".length,
  );
  expect(page).toContain("<svg><title>not the page's</title></svg>");
});

test("a page with no title in its head: the title and tags go before </head>; with no head, the page stays", () => {
  const page = "<html><head><meta charset=utf-8></head><body><svg><title>x</title></svg></body></html>";
  const filled = fillPage(page, { title: "Z", tags: ['<meta name="twitter:card" content="summary">'], icon: undefined, indexed: true });
  expect(filled).toBe(
    '<html><head><meta charset=utf-8><title>Z</title><meta name="twitter:card" content="summary"></head><body><svg><title>x</title></svg></body></html>',
  );
  expect(hasHead(page)).toBe(true);
  expect(hasHead("<p>no head</p>")).toBe(false);
  expect(fillPage("<p>no head</p>", { title: "Z", tags: ["<meta>"], icon: undefined, indexed: true })).toBe("<p>no head</p>");
});

const ROBOTS_RULES = [
  "Allow: /",
  "Allow: /.well-known/pol-head/",
  "Allow: /.well-known/pol-garden/public-preview/",
  "Allow: /.well-known/pol-city",
  "Allow: /.well-known/zu-recs",
  "Allow: /.well-known/rasl/",
  "Disallow: /.well-known/zu-diff",
  "Disallow: /.well-known/zu-live",
  "Disallow: /.well-known/zu-pack",
  "Disallow: /.well-known/zu-svc",
  "Disallow: /.well-known/zu-relay/",
  "Disallow: /.well-known/zu-blob/",
].join("\n");

const ROBOTS_INDEXED = `User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\n${ROBOTS_RULES}`;
const ROBOTS_UNINDEXED = `User-agent: *\n${ROBOTS_RULES}`;

test("robots.txt allows public pages, preview assets, and read endpoints, disallows sync and service endpoints, and emits Content-Signal and Sitemap while indexed", () => {
  expect(robotsTxt(SITE, true)).toBe(`${ROBOTS_INDEXED}\n\nSitemap: https://zuchiangmai.com/sitemap.xml\n`);
  expect(robotsTxt(SITE, false)).toBe(`${ROBOTS_UNINDEXED}\n`);
  expect(robotsTxt(undefined, true)).toBe(`${ROBOTS_INDEXED}\n`);
});

test("sitemap.xml lists the home page while the site is indexed, and no address when it is not", () => {
  expect(sitemapXml(SITE, true)).toBe(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://zuchiangmai.com/</loc></url>\n</urlset>\n',
  );
  expect(sitemapXml(SITE, false)).toBe(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>\n',
  );
  expect(sitemapXml(undefined, true)).not.toContain("<url>");
});

test("the path nginx passes: up to the query; nothing, or not a path, is no path", () => {
  expect(pathOf("/")).toBe("/");
  expect(pathOf("/?utm_source=x")).toBe("/");
  expect(pathOf("/@logan/notes?x=1#y")).toBe("/@logan/notes");
  expect(pathOf("/%E5%9F%8E")).toBe("/%E5%9F%8E");
  for (const bad of [null, "", "relative", "/a b", "/\u57ce", "/a\nb"]) expect(pathOf(bad)).toBeUndefined();
});

test("the site is an origin: a path or a slash after it is dropped; no address, or none that parses, is none", () => {
  expect(siteOf("https://zuchiangmai.com")).toBe(SITE);
  expect(siteOf("https://zuchiangmai.com/")).toBe(SITE);
  expect(siteOf("http://localhost:4102")).toBe("http://localhost:4102");
  expect(siteOf(undefined)).toBeUndefined();
  expect(siteOf("not a url")).toBeUndefined();
});

test("a logo is the picture its data: URL holds; anything else is none", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
  expect(logoOf(`data:image/png;base64,${png}`)).toEqual({ type: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) });
  expect(logoOf(`data:image/webp;base64,${png}`)?.type).toBe("image/webp");
  for (const bad of [`data:image/svg+xml;base64,${png}`, "https://example.com/logo.png", "data:image/png;base64,***"])
    expect(logoOf(bad)).toBeUndefined();
});

const ICON = { path: "/.well-known/pol-head/logo?v=0123456789abcdef", icon: "image/png" as const };

test("the page icon and the Apple icon share the city logo version on every page", () => {
  for (const path of ["/", "/@logan", undefined]) {
    const head = headOf({ name: "ZuChiangMai" }, { ...home, path, logo: ICON });
    expect(head.icon).toEqual({ href: ICON.path, type: "image/png" });
    const page = fillPage(PAGE, head);
    expect(page).toContain(`<link rel="icon" href="${ICON.path}" type="image/png" />`);
    expect(page).not.toContain('href="/icon-192.png"');
    expect(page).toContain('<link rel="apple-touch-icon" href="/icon-180.png?v=0123456789abcdef" />');
    const without = fillPage(PAGE, { ...head, icon: undefined });
    expect(
      page
        .replace(`href="${ICON.path}" type="image/png"`, 'href="/icon-192.png"')
        .replace("/icon-180.png?v=0123456789abcdef", "/icon-180.png"),
    ).toBe(without);
  }
  const nowhere = headOf({ name: "Z" }, { ...home, site: undefined, logo: ICON });
  expect(nowhere.icon?.href).toBe(ICON.path);
  expect(nowhere.tags.join("\n")).not.toContain("og:image");
});

test("only the Apple touch link receives the version, even when it follows the tab icon", () => {
  const preload = '<link rel="preload" href="/icon-180.png">';
  const legacy = '<link rel="apple-touch-icon" href="/health-icon-180.png">';
  const markup = `<head>${preload}<link rel=icon href=/icon-192.png><LINK HREF='/icon-180.png' REL='apple-touch-icon'>${legacy}</head>`;
  const page = fillPage(markup, headOf(undefined, { ...home, logo: ICON }));
  expect(page).toContain(preload);
  expect(page).toContain(legacy);
  expect(page).toContain("/icon-180.png?v=0123456789abcdef");
});

test("no logo, or one a search engine does not take as an icon (WebP, not square): the icon link keeps every byte", () => {
  for (const logo of [undefined, { ...ICON, icon: undefined }]) {
    const head = headOf({ name: "ZuChiangMai" }, { ...home, logo });
    expect(head.icon).toBeUndefined();
    expect(fillPage(PAGE, head)).toContain('    <link rel="icon" href="/icon-192.png" />\n');
  }
});

test("the icon link is found however it is written; its type is the logo's, its other attributes stay", () => {
  const icon = { href: "/l?v=1&x=2", type: "image/jpeg" as const };
  const fill = (head: string): string =>
    fillPage(`<html><head>${head}</head><body><link rel="icon" href="/b.png"></body></html>`, {
      title: undefined,
      tags: [],
      icon,
      indexed: true,
    });
  const at = 'href="/l?v=1&amp;x=2" type="image/jpeg"';
  expect(fill(`<link rel="shortcut icon" href='/a.ico' type="image/x-icon" sizes="32x32">`)).toContain(
    `<link rel="shortcut icon" ${at} sizes="32x32">`,
  );
  expect(fill("<LINK REL=icon HREF=/a.png>")).toContain(`<LINK REL=icon ${at}>`);
  expect(fill('<link rel="icon">')).toContain(`<link ${at} rel="icon">`);
  const two = fill('<link rel="preload" href="/f.woff2"><link rel="icon" href="/a.png"><link rel="icon" href="/c.png">');
  expect(two).toContain('<link rel="preload" href="/f.woff2">');
  expect(two).toContain(`<link rel="icon" ${at}><link rel="icon" href="/c.png">`);
  expect(two).toContain('<body><link rel="icon" href="/b.png">');
  expect(fill("<title>x</title>")).toBe('<html><head><title>x</title></head><body><link rel="icon" href="/b.png"></body></html>');
});

test("a tagline follows the name on the home page's title and og:title only; the site's name stays the name (zumind 0180)", () => {
  const card = { name: "ZuChiangMai", tagline: " A Lasting Zuzalu Hub in Chiang Mai " };
  const home = headOf(card, { site: SITE, path: "/", logo: undefined, noindex: false });
  expect(home.title).toBe("ZuChiangMai — A Lasting Zuzalu Hub in Chiang Mai");
  expect(home.appTitle).toBe("ZuChiangMai");
  expect(home.tags).toContain('<meta property="og:title" content="ZuChiangMai — A Lasting Zuzalu Hub in Chiang Mai">');
  expect(home.tags).toContain('<meta name="twitter:title" content="ZuChiangMai — A Lasting Zuzalu Hub in Chiang Mai">');
  expect(home.tags).toContain('<meta property="og:site_name" content="ZuChiangMai">');
  expect(home.tags).toContain('<meta name="application-name" content="ZuChiangMai">');
  expect(home.tags.join("\n")).toContain('"@type":"WebSite","name":"ZuChiangMai"');
  expect(home.tags).toContain('<meta name="pol:tagline" content="A Lasting Zuzalu Hub in Chiang Mai">');
  const homePreview = headOf(
    card,
    { site: SITE, path: "/", logo: undefined, noindex: false },
    {
      personal: false,
      keepHomeTitle: true,
      canonicalPath: "/",
      title: "ZuChiangMai",
      description: "A city in Chiang Mai.",
      article: false,
    },
  );
  expect(homePreview.title).toBe("ZuChiangMai — A Lasting Zuzalu Hub in Chiang Mai");
  expect(homePreview.tags).toContain('<meta property="og:title" content="ZuChiangMai — A Lasting Zuzalu Hub in Chiang Mai">');
  expect(homePreview.tags).toContain('<meta name="twitter:title" content="ZuChiangMai — A Lasting Zuzalu Hub in Chiang Mai">');
  expect(homePreview.tags).toContain('<meta property="og:site_name" content="ZuChiangMai">');
  expect(homePreview.tags).toContain('<meta name="application-name" content="ZuChiangMai">');
  const events = headOf(
    card,
    { site: SITE, path: "/events", logo: undefined, noindex: false },
    { personal: false, title: "Events", description: "Gatherings.", article: false },
  );
  expect(events.title).toBe("Events · ZuChiangMai");
  expect(events.appTitle).toBe("ZuChiangMai");
  expect(events.tags).toContain('<meta property="og:title" content="Events">');
  expect(events.tags).toContain('<meta name="twitter:title" content="Events">');
  expect(events.tags).toContain('<meta property="og:site_name" content="ZuChiangMai">');
  expect(events.tags).toContain('<meta name="application-name" content="ZuChiangMai">');
  for (const path of ["/@logan", undefined]) {
    const other = headOf(card, { site: SITE, path, logo: undefined, noindex: false });
    expect(other.title).toBe("ZuChiangMai");
    expect(other.tags).toContain('<meta property="og:title" content="ZuChiangMai">');
    expect(other.tags).toContain('<meta name="twitter:title" content="ZuChiangMai">');
    expect(other.tags).toContain('<meta name="pol:tagline" content="A Lasting Zuzalu Hub in Chiang Mai">');
  }
  for (const c of [{ name: "ZuChiangMai" }, { name: "ZuChiangMai", tagline: "  " }, { name: "", tagline: "x" }]) {
    const head = headOf(c, { site: SITE, path: "/", logo: undefined, noindex: false });
    expect(head.tags.join("\n")).not.toContain("pol:tagline");
    expect(head.title).toBe(c.name === "" ? undefined : c.name);
  }
  expect(fillPage(PAGE, headOf({ name: "Z", tagline: "<b>&" }, { site: SITE, path: "/", logo: undefined, noindex: false }))).toContain(
    "<title>Z — &lt;b&gt;&amp;</title>",
  );
});

test("a personal page uses the author's own image, icon and title while retaining the city's indexing choice", () => {
  const place = { ...home, path: "/@river", logo: { path: "/city.png", icon: "image/png" as const } };
  const card = { name: "City", about: "The city", listed: false as const };
  const author = { author: "River", title: "River & Reed", description: 'Our "notes"', article: false };
  const bare = fillPage(PAGE, headOf(card, place, author));
  expect(bare).not.toMatch(/city|icon-180|icon-192|og:image|WebSite/i);
  expect(bare).toContain('<meta name="robots" content="noindex">');
  expect(bare).toContain('<meta property="og:title" content="River &amp; Reed">');
  expect(bare).toContain('<meta name="twitter:description" content="Our &quot;notes&quot;">');
  expect(bare).toContain(`<link rel="canonical" href="${SITE}/@river">`);
  const page = fillPage(
    PAGE,
    headOf(card, place, {
      ...author,
      image: { path: "/photo.jpg", wide: true },
      icon: { href: "/portrait.png", type: "image/png" },
    }),
  );
  expect(page).toContain('name="twitter:card" content="summary_large_image"');
  expect(page).toContain(`name="twitter:image" content="${SITE}/photo.jpg"`);
  expect(page).toContain(`property="og:image" content="${SITE}/photo.jpg"`);
  expect(page).toContain('<link rel="icon" href="/portrait.png" type="image/png">');
  expect(page).toContain('<link rel="apple-touch-icon" href="/portrait.png" type="image/png">');
  expect(page).toContain("<svg><title>not the page's</title></svg>");
});

test("the community manifest stays on the city page and out of personal pages", () => {
  const manifest = '<LINK rel=manifest href="/manifest.webmanifest">';
  const body = '<body><link rel=icon href="/example.png"></body>';
  const built = `<head>${manifest}<link rel="shortcut icon" href="/city.png"><link rel=APPLE-TOUCH-ICON href="/touch.png"><meta name="apple-mobile-web-app-title" content="Polis" /></head>${body}`;
  const card = { name: "Harbor & Co", tagline: "Open port" };
  const cityHome = fillPage(built, headOf(card, home));
  expect(cityHome).toContain(manifest);
  expect(cityHome).toContain('<meta name="apple-mobile-web-app-title" content="Harbor &amp; Co">');
  expect(cityHome).toContain('<meta name="application-name" content="Harbor &amp; Co">');
  const citySubpage = fillPage(
    built,
    headOf(card, { ...home, path: "/events" }, { personal: false, title: "Events", description: "Gatherings.", article: false }),
  );
  expect(citySubpage).toContain('<meta name="apple-mobile-web-app-title" content="Harbor &amp; Co">');
  expect(citySubpage).toContain('<meta name="application-name" content="Harbor &amp; Co">');
  const page = fillPage(
    built,
    headOf(card, { ...home, path: "/@river" }, { author: "River", title: "Reeds & Water", description: "Marshes", article: false }),
  );
  expect(page).not.toMatch(/manifest|Harbor|touch.png|application-name/i);
  expect(page).toContain('name="apple-mobile-web-app-title" content="Reeds &amp; Water"');
  expect(page).toContain(body);
});

test("a public city content page (/events/..., /archive/...) keeps the city icon and manifest while sharing its own card", () => {
  const manifest = '<link rel="manifest" href="/manifest.webmanifest">';
  const built = `<head><title>城</title>${manifest}<link rel="icon" href="/icon-192.png"><link rel="apple-touch-icon" href="/icon-180.png"></head><body></body>`;
  const card = { name: "ZuChiangMai", tagline: "Zuzalu hub", about: "City description" };
  const place = { ...home, path: "/archive/e/emerging-longevity-technologies-k123", logo: ICON };
  const filled = fillPage(
    built,
    headOf(card, place, {
      personal: false,
      title: "Emerging Longevity Technologies",
      description: "Five-year outlook on combinatorial gene therapies.",
      article: true,
      image: { path: "/.well-known/pol-garden/public-preview/deck.jpg?v=abcdef0123456789", wide: true },
    }),
  );
  expect(filled).toContain("<title>Emerging Longevity Technologies · ZuChiangMai</title>");
  expect(filled).toContain(manifest);
  expect(filled).toContain(`href="${ICON.path}" type="image/png"`);
  expect(filled).toContain('<meta property="og:site_name" content="ZuChiangMai">');
  expect(filled).toContain('<meta name="pol:tagline" content="Zuzalu hub">');
  expect(filled).toContain('<meta property="og:type" content="article">');
  expect(filled).toContain('<meta property="og:title" content="Emerging Longevity Technologies">');
  expect(filled).toContain('<meta name="twitter:title" content="Emerging Longevity Technologies">');
  expect(filled).toContain('<meta name="twitter:description" content="Five-year outlook on combinatorial gene therapies.">');
  expect(filled).toContain('<meta name="twitter:card" content="summary_large_image">');
  expect(filled).toContain(
    `<meta property="og:image" content="${SITE}/.well-known/pol-garden/public-preview/deck.jpg?v=abcdef0123456789">`,
  );
  expect(filled).toContain(`<link rel="canonical" href="${SITE}/archive/e/emerging-longevity-technologies-k123">`);
  expect(filled).not.toContain('name="author"');
});

test("isScriptlessCrawlerUa matches explicit search, AI, and social crawlers while sparing headless automation and browsers", () => {
  const scriptless = [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)",
    "GoogleOther",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) Applebot/0.1",
    "DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)",
    "DuckAssistBot/1.0",
    "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
    "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)",
    "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
    "Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.com/bot.html)",
    "WebForAgents/1.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Reflectionbot/1.0 (+https://reflection.ai/bot) Chrome/159",
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.0; +https://openai.com/gptbot)",
    "OAI-SearchBot/1.0; +https://openai.com/searchbot",
    "ChatGPT-User/1.0; +https://openai.com/bot",
    "ClaudeBot/1.0; +claudebot@anthropic.com",
    "Claude-SearchBot/1.0",
    "Claude-User/1.0",
    "Claude-Web/1.0",
    "anthropic-ai",
    "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)",
    "CCBot/2.0 (https://commoncrawl.org/faq/)",
    "PerplexityBot/1.0",
    "Perplexity-User/1.0",
    "Amazonbot/0.1",
    "meta-externalagent/1.1",
    "Meta-ExternalFetcher/1.1",
    "FacebookBot/1.0",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Facebot",
    "Twitterbot/1.0",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "Slack-ImgProxy (+https://api.slack.com/robots)",
    "TelegramBot (like TwitterBot)",
    "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
    "LinkedInBot/1.0",
    "WhatsApp/2.23.20.0",
    "Pinterestbot/1.0",
    "Mozilla/5.0 (compatible; Embedly/0.2)",
  ];
  for (const ua of scriptless) expect(isScriptlessCrawlerUa(ua), ua).toBe(true);

  const fullShell = [
    undefined,
    null,
    "",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.50",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  ];
  for (const ua of fullShell) expect(isScriptlessCrawlerUa(ua), String(ua)).toBe(false);
});

test("crawlerPage synthesizes scriptless preview HTML for city home, personal pages, public archive pages, noindex, and XSS payloads", () => {
  const cityCard: Card = { name: "ZuChiangMai", tagline: "A lasting Zuzalu hub", about: "A city in Chiang Mai." };
  const homeHead = headOf(cityCard, { ...home, logo: ICON });
  const homeHtml = crawlerPage(cityCard, homeHead);
  expect(homeHtml.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
  expect(homeHtml).toContain('<meta charset="utf-8">');
  expect(homeHtml).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
  expect(homeHtml).toContain("<title>ZuChiangMai — A lasting Zuzalu hub</title>");
  expect(homeHtml).toContain(`<link rel="icon" href="${ICON.path}" type="image/png">`);
  expect(homeHtml).toContain('<link rel="apple-touch-icon" href="/icon-180.png?v=0123456789abcdef">');
  expect(homeHtml).toContain('<link rel="canonical" href="https://zuchiangmai.com/">');
  expect(homeHtml).toContain('<script type="application/ld+json">');
  expect(homeHtml).toContain("<h1>ZuChiangMai</h1>");
  expect(homeHtml).toContain("<p>A lasting Zuzalu hub</p>");
  expect(homeHtml).toContain("<p>A city in Chiang Mai.</p>");
  expect(homeHtml.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "")).not.toMatch(/<script\b/i);
  expect(homeHtml).not.toContain("boot-guard");

  const defaultIconHtml = crawlerPage(undefined, headOf(undefined, home));
  expect(defaultIconHtml).toContain("<title>Polis</title>");
  expect(defaultIconHtml).toContain('<link rel="apple-touch-icon" href="/icon-180.png">');
  expect(defaultIconHtml).toContain('<link rel="icon" href="/icon-192.png">');
  expect(defaultIconHtml).toContain("<article></article>");

  const personalPreview = {
    author: " River ",
    title: "River & Reed",
    description: 'Our "notes"',
    article: false,
    icon: { href: "/portrait.png", type: "image/png" as const },
  };
  const personalPlace = { ...home, path: "/@river", logo: ICON, noindex: true };
  const personalHead = headOf({ name: "City", about: "The city" }, personalPlace, personalPreview);
  const personalHtml = crawlerPage({ name: "City", about: "The city" }, personalHead, personalPreview);
  expect(personalHtml).toContain("<title>River &amp; Reed</title>");
  expect(personalHtml).toContain('<meta name="robots" content="noindex">');
  expect(personalHtml).toContain('<link rel="icon" href="/portrait.png" type="image/png">');
  expect(personalHtml).toContain('<link rel="apple-touch-icon" href="/portrait.png" type="image/png">');
  expect(personalHtml).not.toMatch(/City|icon-180|icon-192|<script\b/i);
  expect(personalHtml).toContain("<h1>River &amp; Reed</h1>");
  expect(personalHtml).toContain("<p>River</p>");
  expect(personalHtml).toContain("<p>Our &quot;notes&quot;</p>");

  const barePersonalPreview = { author: "River", title: "River", description: "", article: false };
  const barePersonalHtml = crawlerPage(
    cityCard,
    headOf(cityCard, { ...home, path: "/@river", logo: ICON }, barePersonalPreview),
    barePersonalPreview,
  );
  expect(barePersonalHtml).not.toMatch(/icon-180|icon-192|pol-head\/logo/);

  const archivePreview = {
    personal: false,
    title: "Emerging Longevity Technologies",
    description: "Five-year outlook.",
    article: true,
    image: { path: "/.well-known/pol-garden/public-preview/deck.jpg?v=abcdef0123456789", wide: true },
  };
  const archivePlace = { ...home, path: "/archive/e/emerging-longevity-technologies-k123", logo: ICON };
  const archiveHead = headOf(cityCard, archivePlace, archivePreview);
  const archiveHtml = crawlerPage(cityCard, archiveHead, archivePreview);
  expect(archiveHtml).toContain("<title>Emerging Longevity Technologies · ZuChiangMai</title>");
  expect(archiveHtml).toContain(`<link rel="icon" href="${ICON.path}" type="image/png">`);
  expect(archiveHtml).toContain('<link rel="apple-touch-icon" href="/icon-180.png?v=0123456789abcdef">');
  expect(archiveHtml).toContain("<h1>Emerging Longevity Technologies</h1>");
  expect(archiveHtml).toContain("<p>Five-year outlook.</p>");
  expect(archiveHtml).not.toMatch(/<script\b/i);

  const xssCard: Card = {
    name: `</title><script>alert(1)</script>`,
    tagline: `<img src=x onerror=alert(2)>`,
    about: `</article><script>alert(3)</script>`,
  };
  const xssHtml = crawlerPage(xssCard, headOf(xssCard, home));
  expect(xssHtml.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "")).not.toMatch(/<script\b/i);
  expect(xssHtml).not.toContain("<img src=x");
  expect(xssHtml).toContain("<h1>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h1>");
  expect(xssHtml).toContain("<p>&lt;img src=x onerror=alert(2)&gt;</p>");
  expect(xssHtml).toContain("<p>&lt;/article&gt;&lt;script&gt;alert(3)&lt;/script&gt;</p>");
});

test("PagePreview supports keepHomeTitle, canonicalPath, lang, alternates, noindex, bodyHtml, and jsonLd @graph without XSS", () => {
  const card: Card = { name: "Harbor City", tagline: "Shared commons", about: "Local civic commons." };

  const homePreview = {
    personal: false,
    keepHomeTitle: true,
    canonicalPath: "/",
    title: "Harbor City",
    description: "Local civic commons.",
    article: false,
    bodyHtml: '<h1>Harbor City</h1><p>Price $&amp; and $1 literal</p><a href="/events">Events</a>',
    jsonLd: [
      { "@type": "Organization", "@id": `${SITE}/#organization`, name: `Harbor </script><script>alert(1)</script>` },
      { "@type": "WebSite", name: "Harbor City", url: `${SITE}/`, "@id": `${SITE}/#website` },
    ],
  };
  const homeHead = headOf(card, home, homePreview);
  expect(homeHead.title).toBe("Harbor City — Shared commons");
  expect(homeHead.indexed).toBe(true);
  expect(homeHead.tags).toContain('<meta property="og:type" content="website">');
  expect(homeHead.tags).toContain('<meta name="generator" content="Pol">');
  expect(homeHead.tags).toContain(`<link rel="canonical" href="${SITE}/">`);

  const filledHome = fillPage(PAGE, homeHead);
  expect(filledHome).toContain('<html lang="zh-CN">');
  expect(filledHome).not.toContain("data-pol-ssr");
  expect(filledHome).toContain('<main id="app"></main>');
  const crawlerHome = crawlerPage(card, homeHead, homePreview);
  expect(crawlerHome).toContain(
    '<article data-pol-ssr="1"><h1>Harbor City</h1><p>Price $&amp; and $1 literal</p><a href="/events">Events</a></article>',
  );
  expect(filledHome.match(/<script>alert/g)).toBeNull();
  const ldMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(filledHome);
  expect(ldMatch).not.toBeNull();
  expect(ldMatch?.[1]).not.toContain("<");
  expect(JSON.parse(ldMatch?.[1] ?? "{}")).toMatchObject({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": `${SITE}/#organization` },
      { "@type": "WebSite", "@id": `${SITE}/#website` },
    ],
  });

  const workPlace: Place = { ...home, path: "/plaza/work/old-code" };
  const workPreview = {
    personal: false,
    canonicalPath: "/archive/b/gene-therapies-abc123?article=zh-Hans",
    lang: "zh-Hans",
    title: "基因疗法",
    description: "多靶点递送综述。",
    article: true,
    alternates: [
      { hreflang: "en", path: "/archive/b/gene-therapies-abc123" },
      { hreflang: "zh-Hans", path: "/archive/b/gene-therapies-abc123?article=zh-Hans" },
      { hreflang: "x-default", path: "/archive/b/gene-therapies-abc123" },
    ],
    bodyHtml: "<h1>基因疗法</h1><h2>递送</h2><p>正文段落。</p>",
  };
  const workHead = headOf(card, workPlace, workPreview);
  const filledWork = fillPage(PAGE, workHead);
  expect(filledWork).toContain('<html lang="zh-Hans">');
  expect(filledWork).toContain(`<link rel="canonical" href="${SITE}/archive/b/gene-therapies-abc123?article=zh-Hans">`);
  expect(filledWork).toContain(`<meta property="og:url" content="${SITE}/archive/b/gene-therapies-abc123?article=zh-Hans">`);
  expect(filledWork).toContain(`<link rel="alternate" hreflang="en" href="${SITE}/archive/b/gene-therapies-abc123">`);
  expect(filledWork).toContain(`<link rel="alternate" hreflang="zh-Hans" href="${SITE}/archive/b/gene-therapies-abc123?article=zh-Hans">`);
  expect(filledWork).toContain(`<link rel="alternate" hreflang="x-default" href="${SITE}/archive/b/gene-therapies-abc123">`);

  const crawlerWork = crawlerPage(card, workHead, workPreview);
  expect(crawlerWork.startsWith('<!doctype html>\n<html lang="zh-Hans">')).toBe(true);
  expect(crawlerWork).toContain('<article data-pol-ssr="1"><h1>基因疗法</h1><h2>递送</h2><p>正文段落。</p></article>');

  const rawPhotoHead = headOf(
    card,
    { ...home, path: "/archive/b/photo-123" },
    {
      personal: false,
      canonicalPath: "/archive/b/photo-123",
      title: "Event Photo",
      description: "Raw photo.",
      article: false,
      noindex: true,
    },
  );
  expect(rawPhotoHead.indexed).toBe(false);
  expect(rawPhotoHead.tags).toContain('<meta name="robots" content="noindex">');
});

test("retiredHandleHost matches the retired test subdomain of the city site", () => {
  expect(retiredHandleHost("test.zuchiangmai.com", "https://zuchiangmai.com")).toBe(true);
  expect(retiredHandleHost("TEST.zuchiangmai.com:443", "https://zuchiangmai.com")).toBe(true);
  expect(retiredHandleHost("test.polis.exe.xyz", "https://polis.exe.xyz")).toBe(true);
  expect(retiredHandleHost("logan.zuchiangmai.com", "https://zuchiangmai.com")).toBe(false);
  expect(retiredHandleHost("zuchiangmai.com", "https://zuchiangmai.com")).toBe(false);
  expect(retiredHandleHost("www.zuchiangmai.com", "https://zuchiangmai.com")).toBe(false);
  expect(retiredHandleHost(null, "https://zuchiangmai.com")).toBe(false);
});

test("previewCanonicalRedirect sends stale slugs, trailing slashes, and UI language aliases to the canonical path", () => {
  expect(previewCanonicalRedirect("/archive/b/old-slug-abc", "/archive/b/old-slug-abc", "/archive/b/new-slug-abc")).toBe(
    "/archive/b/new-slug-abc",
  );
  expect(
    previewCanonicalRedirect(
      "/archive/b/old-slug-abc?article=zh-Hant",
      "/archive/b/old-slug-abc",
      "/archive/b/new-slug-abc?article=zh-Hant",
    ),
  ).toBe("/archive/b/new-slug-abc?article=zh-Hant");
  expect(previewCanonicalRedirect("/events/6a38a71b5e", "/events/6a38a71b5e", "/events/talk-6a38a71b5e")).toBe("/events/talk-6a38a71b5e");
  expect(previewCanonicalRedirect("/events/", "/events/", "/events")).toBe("/events");
  expect(previewCanonicalRedirect("/events", "/events", "/events")).toBeUndefined();
  expect(
    previewCanonicalRedirect(
      "/archive/b/new-slug-abc?article=zh-Hans",
      "/archive/b/new-slug-abc",
      "/archive/b/new-slug-abc?article=zh-Hans",
    ),
  ).toBeUndefined();
  expect(
    previewCanonicalRedirect(
      "/archive/b/new-slug-abc?article=zh-Hans&utm_source=test",
      "/archive/b/new-slug-abc",
      "/archive/b/new-slug-abc?article=zh-Hans",
    ),
  ).toBeUndefined();
  expect(
    previewCanonicalRedirect("/@anna/articles?garden-lang=zh&article=zh-Hans", "/@anna/articles", "/@anna/articles?article=zh-Hans"),
  ).toBe("/@anna/articles?article=zh-Hans");
  expect(previewCanonicalRedirect("/archive/b/new-slug-abc?garden-lang=zh", "/archive/b/new-slug-abc", "/archive/b/new-slug-abc")).toBe(
    "/archive/b/new-slug-abc?article=zh",
  );
});

test("articleLangOf extracts valid BCP-47 ?article= tags and rejects malformed or unsafe values", () => {
  expect(articleLangOf("/archive/b/work?article=orig")).toBe("orig");
  expect(articleLangOf("/archive/b/work?article=zh-Hans")).toBe("zh-Hans");
  expect(articleLangOf("/archive/b/work?from=%2Farchive&article=en-US#top")).toBe("en-US");
  expect(articleLangOf("/archive/b/work?article=zh-Hant-HK")).toBe("zh-Hant-HK");
  expect(articleLangOf("/archive/b/work")).toBeUndefined();
  expect(articleLangOf("/archive/b/work?article=")).toBeUndefined();
  expect(articleLangOf("/archive/b/work?article=123")).toBeUndefined();
  expect(articleLangOf("/archive/b/work?article=<script>")).toBeUndefined();
  expect(articleLangOf(null)).toBeUndefined();

  expect(feedScopeOf("/@lin/feed.xml")).toBeUndefined();
  expect(feedScopeOf("/@lin/feed.xml?utm_source=reader")).toBeUndefined();
  expect(feedScopeOf("/@lin/feed.xml?scope=")).toBeUndefined();
  expect(feedScopeOf("/@lin/feed.xml?scope=all")).toBe("all");
  expect(feedScopeOf("/@lin/feed.xml?scope=articles#top")).toBe("articles");
  expect(feedScopeOf("/@lin/feed.json?x=1&scope=articles")).toBe("articles");
  expect(feedScopeOf("/@lin/feed.xml?scope=podcasts")).toBeNull();
  expect(feedScopeOf(null)).toBeUndefined();
});

test("sitemapXml renders deduplicated entries with optional lastmod, keeps root first, and empties when unindexed", () => {
  const xml = sitemapXml(SITE, true, [
    { path: "/events", lastmod: "2026-06-01T10:00:00.000Z" },
    { path: "/", lastmod: "2026-06-02T12:00:00.000Z" },
    { path: "/events" },
    { path: "/archive/b/work?article=zh-Hans&x=1", lastmod: "2026-06-03" },
  ]);
  expect(xml).toBe(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      "  <url><loc>https://zuchiangmai.com/</loc><lastmod>2026-06-02T12:00:00.000Z</lastmod></url>",
      "  <url><loc>https://zuchiangmai.com/events</loc><lastmod>2026-06-01T10:00:00.000Z</lastmod></url>",
      "  <url><loc>https://zuchiangmai.com/archive/b/work?article=zh-Hans&amp;x=1</loc><lastmod>2026-06-03</lastmod></url>",
      "</urlset>",
      "",
    ].join("\n"),
  );
  expect(sitemapXml(SITE, false, [{ path: "/events" }])).not.toContain("<url>");
});

test("sitemap XML clamps future lastmod values and child urlsets can omit the city root", () => {
  const now = Date.parse("2026-06-10T00:00:00.000Z");
  expect(clampSitemapLastmod("2028-01-14T00:00:00.000Z", now)).toBe("2026-06-10T00:00:00.000Z");
  expect(latestSitemapLastmod([{ path: "/events/a", lastmod: "2026-06-01T00:00:00.000Z" }], now)).toBe("2026-06-01T00:00:00.000Z");
  const xml = sitemapXml(SITE, true, [{ path: "/events/night", lastmod: "2028-01-14T00:00:00.000Z" }], { root: false, now });
  expect(xml).toContain("<loc>https://zuchiangmai.com/events/night</loc><lastmod>2026-06-10T00:00:00.000Z</lastmod>");
  expect(xml).not.toContain("<loc>https://zuchiangmai.com/</loc>");
  const index = sitemapIndexXml(SITE, true, [{ path: "/sitemap-pages.xml", lastmod: "2026-06-04T00:00:00.000Z" }], now);
  expect(index).toContain("<loc>https://zuchiangmai.com/sitemap-pages.xml</loc><lastmod>2026-06-04T00:00:00.000Z</lastmod>");
});

test("prefersMarkdown negotiates Markdown only when Accept explicitly prefers text/markdown over text/html", () => {
  for (const accept of [
    "text/markdown",
    "text/markdown; charset=utf-8",
    "text/markdown, text/html;q=0.8",
    "text/html;q=0.5, text/markdown;q=0.9",
    "text/markdown, */*;q=0.8",
    "text/markdown, */*",
  ]) {
    expect(prefersMarkdown(accept), accept).toBe(true);
  }
  for (const accept of [
    undefined,
    null,
    "",
    "*/*",
    "text/*",
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "text/html, text/markdown",
    "text/html, text/markdown;q=0.9",
    "text/markdown;q=0",
    "text/markdown;q=0.4, */*;q=0.8",
  ]) {
    expect(prefersMarkdown(accept), String(accept)).toBe(false);
  }
});

test("markdownTargetOf and isPublicMarkdownRoute resolve canonical preview targets and reject traversal or UI-only routes", () => {
  expect(markdownTargetOf("/index.md")).toBe("/");
  expect(markdownTargetOf("/events.md")).toBe("/events");
  expect(markdownTargetOf("/events/symposium-123.md")).toBe("/events/symposium-123");
  expect(markdownTargetOf("/archive.md")).toBe("/archive");
  expect(markdownTargetOf("/archive/c/topic-1.md")).toBe("/archive/c/topic-1");
  expect(markdownTargetOf("/archive/e/event-1.md")).toBe("/archive/e/event-1");
  expect(markdownTargetOf("/archive/b/work-1.md")).toBe("/archive/b/work-1");
  expect(markdownTargetOf("/plaza/work/work-1.md")).toBe("/plaza/work/work-1");
  expect(markdownTargetOf("/@mira.md")).toBe("/@mira");
  expect(markdownTargetOf("/@mira/notes.md")).toBe("/@mira/notes");

  for (const bad of [
    undefined,
    "/.md",
    "/settings.md",
    "/events/new.md",
    "/events/host-apply.md",
    "/events/peek.md",
    "/../index.md",
    "/%2e%2e/index.md",
    "/@mira//notes.md",
  ]) {
    expect(markdownTargetOf(bad), String(bad)).toBeUndefined();
  }

  expect(isPublicMarkdownRoute("/")).toBe(true);
  expect(isPublicMarkdownRoute("/@mira")).toBe(true);
  expect(isPublicMarkdownRoute("/@mira/llms.txt")).toBe(false);
  expect(isPublicMarkdownRoute("/@mira/feed.xml")).toBe(false);
  expect(isPublicMarkdownRoute("/@mira/feed.json")).toBe(false);
  expect(isPublicMarkdownRoute("/events/new")).toBe(false);
  expect(isPublicMarkdownRoute("/settings")).toBe(false);
});

test("headOf emits Markdown and Atom alternate links on indexed pages and omits them when noindex or unlisted", () => {
  const card: Card = { name: "Harbor Commons", tagline: "Open research city", about: "Civic commons." };
  const cityHead = headOf(card, home, {
    personal: false,
    keepHomeTitle: true,
    canonicalPath: "/",
    markdownPath: "/index.md",
    title: "Harbor Commons",
    description: "Civic commons.",
    article: false,
  });
  expect(cityHead.tags).toContain(`<link rel="alternate" type="text/markdown" href="${SITE}/index.md">`);
  expect(cityHead.tags).toContain(`<link rel="alternate" type="application/atom+xml" href="${SITE}/feed.xml">`);

  const creatorHead = headOf(
    card,
    { ...home, path: "/@mira/notes" },
    {
      author: "Dr. Mira Lin",
      canonicalPath: "/@mira/notes",
      markdownPath: "/@mira/notes.md",
      title: "Lab Notes",
      description: "Protocols.",
      article: true,
    },
  );
  expect(creatorHead.tags).toContain(`<link rel="alternate" type="text/markdown" href="${SITE}/@mira/notes.md">`);
  expect(creatorHead.tags).toContain(`<link rel="alternate" type="application/atom+xml" href="${SITE}/@mira/feed.xml">`);

  const noindexHead = headOf(
    card,
    { ...home, path: "/archive/b/raw-photo" },
    {
      personal: false,
      canonicalPath: "/archive/b/raw-photo",
      markdownPath: "/archive/b/raw-photo.md",
      title: "Raw Photo",
      description: "",
      article: false,
      noindex: true,
    },
  );
  expect(noindexHead.tags.join("\n")).not.toContain('type="text/markdown"');
  expect(noindexHead.tags.join("\n")).not.toContain('type="application/atom+xml"');

  const unlistedHead = headOf({ ...card, listed: false }, home, {
    personal: false,
    keepHomeTitle: true,
    canonicalPath: "/",
    markdownPath: "/index.md",
    title: "Harbor Commons",
    description: "Civic commons.",
    article: false,
  });
  expect(unlistedHead.tags.join("\n")).not.toContain('type="text/markdown"');
  expect(unlistedHead.tags.join("\n")).not.toContain('type="application/atom+xml"');
  expect(unlistedHead.tags.join("\n")).not.toContain('type="application/feed+json"');
});

test("headOf emits both Atom and JSON Feed auto-discovery links and scopes /@handle/articles feeds to ?scope=articles", () => {
  const card: Card = { name: "Harbor Commons", tagline: "Open research city", about: "Civic commons." };
  const cityHead = headOf(card, home, {
    personal: false,
    keepHomeTitle: true,
    canonicalPath: "/",
    markdownPath: "/index.md",
    feedPath: "/feed.xml",
    title: "Harbor Commons",
    description: "Civic commons.",
    article: false,
  });
  expect(cityHead.tags).toContain(`<link rel="alternate" type="application/atom+xml" href="${SITE}/feed.xml">`);
  expect(cityHead.tags).toContain(`<link rel="alternate" type="application/feed+json" href="${SITE}/feed.json">`);

  const profileHead = headOf(
    card,
    { ...home, path: "/@lin" },
    {
      author: "Lin",
      canonicalPath: "/@lin",
      markdownPath: "/@lin.md",
      feedPath: "/@lin/feed.xml",
      title: "Lin",
      description: "Notes.",
      article: false,
    },
  );
  expect(profileHead.tags).toContain(`<link rel="alternate" type="application/atom+xml" href="${SITE}/@lin/feed.xml">`);
  expect(profileHead.tags).toContain(`<link rel="alternate" type="application/feed+json" href="${SITE}/@lin/feed.json">`);

  const tagHead = headOf(
    card,
    { ...home, path: "/@lin/tag/article" },
    {
      author: "Lin",
      canonicalPath: "/@lin/tag/article",
      markdownPath: "/@lin/tag/article.md",
      feedPath: "/@lin/feed.xml?scope=articles",
      title: "Article - Lin",
      description: "Original articles by Lin.",
      article: false,
    },
  );
  expect(tagHead.tags).toContain(`<link rel="alternate" type="application/atom+xml" href="${SITE}/@lin/feed.xml?scope=articles">`);
  expect(tagHead.tags).toContain(`<link rel="alternate" type="application/feed+json" href="${SITE}/@lin/feed.json?scope=articles">`);

  const articleHead = headOf(
    card,
    { ...home, path: "/@lin/walking-home" },
    {
      author: "Lin",
      canonicalPath: "/@lin/walking-home",
      markdownPath: "/@lin/walking-home.md",
      feedPath: "/@lin/feed.xml?scope=articles",
      title: "Walking Home",
      description: "Evening walk.",
      article: true,
    },
  );
  expect(articleHead.tags).toContain(`<link rel="alternate" type="application/atom+xml" href="${SITE}/@lin/feed.xml?scope=articles">`);
  expect(articleHead.tags).toContain(`<link rel="alternate" type="application/feed+json" href="${SITE}/@lin/feed.json?scope=articles">`);
});

test("fallback markdown, llms.txt, Atom 1.0, JSON Feed 1.1, and AgentMap v2 formatters escape untrusted content cleanly", () => {
  const card: Card = { name: "Harbor Commons", tagline: "Open port", about: "Public talks and essays." };
  const homeMd = fallbackHomeMarkdown(card, SITE);
  expect(homeMd).toContain('title: "Harbor Commons"');
  expect(homeMd).toContain(`url: "${SITE}/"`);
  expect(homeMd).toContain('language: "en"');
  expect(homeMd).toContain("# Harbor Commons");
  expect(markdownTokensOf(homeMd)).toBe(String(Math.max(1, Math.ceil(homeMd.length / 4))));

  const previewMd = fallbackPreviewMarkdown(card, SITE, "/@mira", {
    author: "Dr. Mira Lin",
    canonicalPath: "/@mira",
    lang: "en",
    title: 'Mira: "Notes"',
    description: "Field experiments.",
    article: false,
  });
  expect(previewMd).toContain('author: "Dr. Mira Lin"');
  expect(previewMd).toContain('title: "Mira: \\"Notes\\""');

  const llms = cityLlmsTxt(card, SITE);
  expect(llms.startsWith("# Harbor Commons\n\n> Open port")).toBe(true);
  expect(llms).toContain(`Official website: ${SITE}/`);
  expect(llms).toContain(`- [Website](${SITE}/): Canonical web home for Harbor Commons`);
  expect(llms).toContain(`- [Home](${SITE}/index.md): Open port`);
  expect(llms).toContain(`- [JSON Feed](${SITE}/feed.json): JSON Feed 1.1 stream of public works and events`);
  expect(llms).toContain(`- [Sitemap](${SITE}/sitemap.xml): Complete public URL index`);
  expect(llms).toContain(`- [Agent Map](${SITE}/.well-known/agent.json): Read-only machine page directory`);
  const offlineLlms = cityLlmsTxt(undefined, undefined);
  expect(offlineLlms).not.toContain("Official website:");
  expect(offlineLlms).not.toContain("- [Website](");
  expect(offlineLlms).toContain("- [Sitemap](/sitemap.xml): Complete public URL index");

  const emptyFeed = emptyCityFeed(card, SITE, "/.well-known/pol-head/logo?v=1234");
  expect(emptyFeed.authors).toBeUndefined();
  expect(atomFeedXml(emptyFeed)).not.toContain("<author>");
  expect(JSON.parse(jsonFeedText(emptyFeed)) as Record<string, unknown>).not.toHaveProperty("authors");
  const populatedFeed = {
    ...emptyFeed,
    updated: "2026-06-10T12:00:00.000Z",
    items: Array.from({ length: 55 }, (_, i) => ({
      id: `${SITE}/archive/b/work-${i + 1}`,
      url: `${SITE}/archive/b/work-${i + 1}`,
      title: `Work ${i + 1} & <script>\u0007`,
      summary: `Summary ${i + 1}`,
      contentHtml: `<p>Body ${i + 1}</p>`,
      published: "2026-06-10T12:00:00.000Z",
      updated: "2026-06-10T12:00:00.000Z",
      language: "en",
      authors: [{ name: "Dr. Mira Lin", url: `${SITE}/@mira` }],
      tags: ["recap"],
    })),
  };
  const atom = atomFeedXml(populatedFeed);
  expect(atom.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">')).toBe(true);
  expect(atom.split("<entry")[0]).not.toContain("<author>");
  expect(atom).not.toContain("\u0007");
  expect(atom).toContain("Work 1 &amp; &lt;script&gt;");
  expect(atom.match(/<entry\b/g)?.length).toBe(50);

  const jf = JSON.parse(jsonFeedText(populatedFeed)) as { version: string; authors?: unknown; items: unknown[] };
  expect(jf.version).toBe("https://jsonfeed.org/version/1.1");
  expect(jf.authors).toBeUndefined();
  expect(jf.items).toHaveLength(50);

  const creatorAtom = atomFeedXml({ ...emptyFeed, authors: [{ name: "Dr. Mira Lin", url: `${SITE}/@mira` }] });
  expect(creatorAtom).toContain(`<author><name>Dr. Mira Lin</name><uri>${SITE}/@mira</uri></author>`);
  expect(isKnownSpaShellRoute("/@cobot03")).toBe(false);

  const agentMap = agentMapOf(card, SITE);
  expect(agentMap).toEqual({
    version: 2,
    site: {
      name: "Harbor Commons",
      description: "Public talks and essays.",
      url: `${SITE}/`,
      actions: [],
    },
    pages: [
      {
        path: "/",
        url: `${SITE}/`,
        title: "Harbor Commons",
        description: "Public talks and essays.",
        markdownUrl: `${SITE}/index.md`,
        actions: [],
      },
    ],
  });
});

test("renderCityManifest aligns manifest name, short_name, description, and versioned icons dynamically from card", () => {
  const raw = JSON.stringify({
    name: "Polis",
    short_name: "Polis",
    description: "Your identity, cities, events, and records, signed by you.",
    id: "/",
    start_url: "/",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/custom.png", sizes: "64x64", type: "image/png" },
    ],
  });

  const full = JSON.parse(
    renderCityManifest(raw, { name: " Harbor Commons ", tagline: "Open port", about: "Civic research hub." }, "0123456789abcdef"),
  ) as Record<string, unknown>;
  expect(full).toMatchObject({
    name: "Harbor Commons",
    short_name: "Harbor Commons",
    description: "Civic research hub.",
    icons: [
      { src: "/icon-192.png?v=0123456789abcdef", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png?v=0123456789abcdef", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/custom.png", sizes: "64x64", type: "image/png" },
    ],
  });

  const taglineFallback = JSON.parse(renderCityManifest(raw, { name: "Harbor Commons", tagline: "Open port" })) as Record<string, unknown>;
  expect(taglineFallback.name).toBe("Harbor Commons");
  expect(taglineFallback.short_name).toBe("Harbor Commons");
  expect(taglineFallback.description).toBe("Open port");
  expect(taglineFallback.icons).toEqual([
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/custom.png", sizes: "64x64", type: "image/png" },
  ]);

  const keepBuiltDesc = JSON.parse(renderCityManifest(raw, { name: "Harbor Commons" })) as Record<string, unknown>;
  expect(keepBuiltDesc.description).toBe("Your identity, cities, events, and records, signed by you.");

  const minimal = JSON.parse(renderCityManifest(JSON.stringify({ name: "Polis", id: "/" }), { name: "Harbor", about: "Hub" })) as Record<
    string,
    unknown
  >;
  expect(minimal).toEqual({ name: "Harbor", id: "/" });

  const unnamed = JSON.parse(renderCityManifest(raw, { name: "  " }, "fedcba9876543210")) as Record<string, unknown>;
  expect(unnamed.name).toBe("Polis");
  expect(unnamed.short_name).toBe("Polis");
  expect(unnamed.icons).toEqual([
    { src: "/icon-192.png?v=fedcba9876543210", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png?v=fedcba9876543210", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/custom.png", sizes: "64x64", type: "image/png" },
  ]);

  expect(renderCityManifest('{"icons":["/icon-192.png"', { name: "Harbor" }, "abcd")).toBe('{"icons":["/icon-192.png?v=abcd"');
  expect(renderCityManifest('["/icon-512.png"]', { name: "Harbor" }, "abcd")).toBe('["/icon-512.png?v=abcd"]');
  expect(renderCityManifest("not-json", { name: "Harbor" })).toBe("not-json");
});

test("isKnownSpaShellRoute classifies shipped SPA shells and city switches while rejecting unknown, entity, static, and traversal paths", () => {
  for (const okPath of [
    undefined,
    "/",
    "/settings",
    "/board",
    "/settings/account",
    "/app/abcdefghijklmnopqrstuvwx23",
    "/notes",
    "/login",
    "/passport/join/did:zu:123",
    "/events",
    "/events/",
    "/events/new",
    "/events/new/",
    "/events/host-apply",
    "/events/peek",
    "/events/open-day-k1a2b3/upload",
    "/events/k1a2b3/upload/",
    "/archive",
    "/archive/",
    "/plaza",
    "/plaza/",
    "/did:zu:abc123",
    "/did:zu:abc123/",
    "/polis.exe.xyz",
    "/harbor-city.example.org/",
    "/health",
    "/health/whoop",
    "/health-desk",
    "/garden",
    "/podcast-r2",
    "/spaces/hall-a",
    "/who",
    "/zutalk",
  ]) {
    expect(isKnownSpaShellRoute(okPath), String(okPath)).toBe(true);
  }

  for (const missingPath of [
    "",
    "settings",
    "/does-not-exist-xyz",
    "/@nobody",
    "/@mira/missing-page",
    "/events/missing-talk",
    "/events//upload",
    "/events/open-day%2Fextra/upload",
    "/events/../upload",
    "/events/open-day-k1a2b3/upload/extra",
    "/archive/b/missing-work",
    "/archive/c/missing-topic",
    "/archive/e/missing-event",
    "/plaza/work/missing-work",
    "/missing.html",
    "/wp-login.php",
    "/sitemap.xml",
    "/feed.json",
    "/readme.md",
    "/bundle.js",
    "/logo.png",
    "/app.webmanifest",
    "/settings/../admin",
    "/%2e%2e/settings",
    "/settings/%2f/sub",
    "/settings//sub",
    "/settings\\sub",
  ]) {
    expect(isKnownSpaShellRoute(missingPath), missingPath).toBe(false);
  }
});

test("headOf emits 1200x630 og.png summary_large_image fallback on non-personal pages without overriding explicit preview images", () => {
  const card: Card = { name: "Harbor Commons", tagline: "Open port", about: "Civic hub." };
  const ogPlace: Place = {
    ...home,
    logo: ICON,
    ogImage: { path: "/.well-known/pol-head/og.png?v=0123456789abcdef", width: 1200, height: 630 },
  };

  const rootHead = headOf(card, ogPlace);
  expect(rootHead.tags).toContain(`<meta property="og:image" content="${SITE}/.well-known/pol-head/og.png?v=0123456789abcdef">`);
  expect(rootHead.tags).toContain('<meta property="og:image:width" content="1200">');
  expect(rootHead.tags).toContain('<meta property="og:image:height" content="630">');
  expect(rootHead.tags).toContain(`<meta name="twitter:image" content="${SITE}/.well-known/pol-head/og.png?v=0123456789abcdef">`);
  expect(rootHead.tags).toContain('<meta name="twitter:card" content="summary_large_image">');

  const dirPreviewHead = headOf(
    card,
    { ...ogPlace, path: "/events" },
    { personal: false, canonicalPath: "/events", title: "Events", description: "Gatherings.", article: false },
  );
  expect(dirPreviewHead.tags).toContain(`<meta property="og:image" content="${SITE}/.well-known/pol-head/og.png?v=0123456789abcdef">`);
  expect(dirPreviewHead.tags).toContain('<meta property="og:image:width" content="1200">');
  expect(dirPreviewHead.tags).toContain('<meta property="og:image:height" content="630">');
  expect(dirPreviewHead.tags).toContain('<meta name="twitter:card" content="summary_large_image">');

  const customImgHead = headOf(
    card,
    { ...ogPlace, path: "/events/talk-1" },
    {
      personal: false,
      canonicalPath: "/events/talk-1",
      title: "Talk",
      description: "Desc.",
      article: false,
      image: { path: "/.well-known/pol-garden/public-preview/events/talk-1?v=aaaa", wide: false },
    },
  );
  expect(customImgHead.tags).toContain(
    `<meta property="og:image" content="${SITE}/.well-known/pol-garden/public-preview/events/talk-1?v=aaaa">`,
  );
  expect(customImgHead.tags.join("\n")).not.toContain("og:image:width");
  expect(customImgHead.tags).toContain('<meta name="twitter:card" content="summary">');

  const personalHead = headOf(
    card,
    { ...ogPlace, path: "/@mira" },
    { author: "Mira", title: "Mira", description: "Notes.", article: false },
  );
  expect(personalHead.tags.join("\n")).not.toContain("og.png");
});

test("runtimeConfigTag and fillPage inject #pol-config with XSS escaping, omit empty fields, and exclude scriptless crawlers", () => {
  expect(runtimeConfigTag(undefined)).toBeUndefined();
  expect(runtimeConfigTag({})).toBeUndefined();
  expect(runtimeConfigTag({ did: "   ", directory: "" })).toBeUndefined();
  expect(runtimeConfigTag({ did: "did:zu:abc" })).toBe('<script type="application/json" id="pol-config">{"did":"did:zu:abc"}</script>');

  const malicious = 'https://plc.example/</script><script>alert("xss")</script>';
  const tag = runtimeConfigTag({ did: "did:zu:city1", directory: malicious });
  expect(tag).toBeDefined();
  expect(tag?.startsWith('<script type="application/json" id="pol-config">')).toBe(true);
  expect(tag?.endsWith("</script>")).toBe(true);
  const inner = (tag ?? "").slice('<script type="application/json" id="pol-config">'.length, -"</script>".length);
  expect(inner).not.toContain("<");
  expect(inner).toContain("\\u003c/script>");
  expect(JSON.parse(inner)).toEqual({ did: "did:zu:city1", directory: malicious });

  const runtimeConfig = { did: "did:zu:city1", directory: "https://plc.zuzalu.ink" };
  for (const preview of [
    undefined,
    { personal: false, canonicalPath: "/events", title: "Events", description: "Gatherings.", article: false },
    { author: "Mira", canonicalPath: "/@mira", title: "Mira", description: "Notes.", article: false },
  ]) {
    const head = headOf({ name: "ZuChiangMai" }, { ...home, runtimeConfig }, preview);
    const filled = fillPage(PAGE, head);
    const match = /<script type="application\/json" id="pol-config">([^<]+)<\/script>/.exec(filled);
    expect(match?.[1]).toBeDefined();
    expect(JSON.parse(match?.[1] ?? "{}")).toEqual(runtimeConfig);
    expect(filled.indexOf('id="pol-config"')).toBeLessThan(filled.indexOf("</head>"));
    const crawler = crawlerPage({ name: "ZuChiangMai" }, head, preview);
    expect(crawler).not.toContain('id="pol-config"');
  }
});
