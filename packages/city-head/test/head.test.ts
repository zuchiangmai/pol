// The head of the city's page, worked out from its card and where the page is (zumind 0173): what is added, what
// is escaped, what is left out, and that nothing else of the page changes.

import { expect, test } from "vitest";
import {
  type Card,
  escapeHtml,
  fillPage,
  hasHead,
  headOf,
  jsonLd,
  logoOf,
  type Place,
  pathOf,
  robotsTxt,
  sitemapXml,
  siteOf,
} from "../src/head.ts";

const SITE = "https://zuchiangmai.com";
const home: Place = { site: SITE, path: "/", logo: undefined, noindex: false };

/** A built page as Vite writes it: scripts, a preload, an inline style, the home-screen icon and the icon. */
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
  expect(head.indexed).toBe(true);
  expect(head.tags).toEqual([
    '<meta name="description" content="A city in Chiang Mai.">',
    '<meta property="og:site_name" content="ZuChiangMai">',
    '<meta property="og:title" content="ZuChiangMai">',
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
  // One script element of JSON-LD: between its tags, the name as JSON with no "<" left, each written \u003c.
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
    const page = fillPage(PAGE, head);
    expect(page).toContain("<title>城</title>");
    expect(page).not.toContain("og:site_name");
    expect(page).not.toContain("og:title");
    expect(page).not.toContain("application/ld+json");
    // The canonical link does not need a name.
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
  // Nobody said which page it is: no address at all.
  const unknown = headOf({ name: "ZuChiangMai" }, { ...home, path: undefined });
  expect(unknown.tags.join("\n")).not.toMatch(/og:url|canonical|ld\+json/);
  // No site: nothing that needs an absolute address.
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
  // What is added is the tags, each on a line of its own, and the title's change.
  expect(page.length - PAGE.length).toBe(
    head.tags.reduce((n, tag) => n + "\n    ".length + tag.length, 0) + "ZuChiangMai".length - "城".length,
  );
  // A <title> in the body is not the page's.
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

test("robots.txt never disallows; it names the sitemap only while the site is indexed", () => {
  expect(robotsTxt(SITE, true)).toBe("User-agent: *\nAllow: /\n\nSitemap: https://zuchiangmai.com/sitemap.xml\n");
  expect(robotsTxt(SITE, false)).toBe("User-agent: *\nAllow: /\n");
  expect(robotsTxt(undefined, true)).toBe("User-agent: *\nAllow: /\n");
  for (const text of [robotsTxt(SITE, true), robotsTxt(SITE, false)]) expect(text).not.toMatch(/disallow/i);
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

test("a logo a search engine takes as a site's icon is the page's icon, on every page; nothing else of the page changes", () => {
  for (const path of ["/", "/@logan", undefined]) {
    const head = headOf({ name: "ZuChiangMai" }, { ...home, path, logo: ICON });
    expect(head.icon).toEqual({ href: ICON.path, type: "image/png" });
    const page = fillPage(PAGE, head);
    expect(page).toContain(`<link rel="icon" href="${ICON.path}" type="image/png" />`);
    expect(page).not.toContain('href="/icon-192.png"');
    // The home screen's icon and the manifest are the app's (zumind 0180).
    expect(page).toContain('<link rel="apple-touch-icon" href="/icon-180.png" />');
    const without = fillPage(PAGE, { ...head, icon: undefined });
    expect(page.replace(`href="${ICON.path}" type="image/png"`, 'href="/icon-192.png"')).toBe(without);
  }
  // No site told: the icon's address is the site's own path, so it is still the page's icon; og:image needs the site.
  const nowhere = headOf({ name: "Z" }, { ...home, site: undefined, logo: ICON });
  expect(nowhere.icon?.href).toBe(ICON.path);
  expect(nowhere.tags.join("\n")).not.toContain("og:image");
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
  // Only the head's first icon link; a link in the body, and one that is not an icon, stay.
  const two = fill('<link rel="preload" href="/f.woff2"><link rel="icon" href="/a.png"><link rel="icon" href="/c.png">');
  expect(two).toContain('<link rel="preload" href="/f.woff2">');
  expect(two).toContain(`<link rel="icon" ${at}><link rel="icon" href="/c.png">`);
  expect(two).toContain('<body><link rel="icon" href="/b.png">');
  // A head with no icon link: nothing to point.
  expect(fill("<title>x</title>")).toBe('<html><head><title>x</title></head><body><link rel="icon" href="/b.png"></body></html>');
});

test("a tagline follows the name on the home page's title and og:title only; the site's name stays the name (zumind 0180)", () => {
  const card = { name: "ZuChiangMai", tagline: " A lasting Zuzalu hub in Chiang Mai " };
  const home = headOf(card, { site: SITE, path: "/", logo: undefined, noindex: false });
  expect(home.title).toBe("ZuChiangMai · A lasting Zuzalu hub in Chiang Mai");
  expect(home.tags).toContain('<meta property="og:title" content="ZuChiangMai · A lasting Zuzalu hub in Chiang Mai">');
  expect(home.tags).toContain('<meta property="og:site_name" content="ZuChiangMai">');
  expect(home.tags.join("\n")).toContain('"@type":"WebSite","name":"ZuChiangMai"');
  // The page reads the tagline on every page, to title the home page as the host does.
  expect(home.tags).toContain('<meta name="pol:tagline" content="A lasting Zuzalu hub in Chiang Mai">');
  for (const path of ["/@logan", undefined]) {
    const other = headOf(card, { site: SITE, path, logo: undefined, noindex: false });
    expect(other.title).toBe("ZuChiangMai");
    expect(other.tags).toContain('<meta property="og:title" content="ZuChiangMai">');
    expect(other.tags).toContain('<meta name="pol:tagline" content="A lasting Zuzalu hub in Chiang Mai">');
  }
  // None, empty, or no name to follow: no tagline anywhere.
  for (const c of [{ name: "ZuChiangMai" }, { name: "ZuChiangMai", tagline: "  " }, { name: "", tagline: "x" }]) {
    const head = headOf(c, { site: SITE, path: "/", logo: undefined, noindex: false });
    expect(head.tags.join("\n")).not.toContain("pol:tagline");
    expect(head.title).toBe(c.name === "" ? undefined : c.name);
  }
  expect(fillPage(PAGE, headOf({ name: "Z", tagline: "<b>&" }, { site: SITE, path: "/", logo: undefined, noindex: false }))).toContain(
    "<title>Z · &lt;b&gt;&amp;</title>",
  );
});
