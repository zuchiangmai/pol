import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { type App, audit, boot, type Layer, REQUIRED } from "@pol/boot";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/host/cities";
import { profiles } from "@pol/profiles";
import { afterEach, expect, test } from "vitest";

const PAGE = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>城</title>
    <link rel="apple-touch-icon" href="/icon-180.png" />
    <link rel="icon" href="/icon-192.png" />
    <script type="module" crossorigin src="/assets/index-AbCdEf12.js"></script>
  </head>
  <body><main id="app"></main></body>
</html>
`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let dir = "";
let host: App | undefined;
let origin = "";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

const BUILT = "<dir>/index.html";

async function start(head: { page?: string; noindex?: boolean }, page: string | undefined = PAGE, upload?: string): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-city-head-"));
  if (page !== undefined) writeFileSync(join(dir, "index.html"), page);
  if (upload) writeFileSync(join(dir, "event-upload.html"), upload);
  const config = head.page === undefined ? head : { ...head, page: head.page.replace("<dir>", dir) };
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory: `http://127.0.0.1:${dirPort}`, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: "https://city.test", admit: "open", name: "测试城" },
        },
        { op: "config", id: "head", config },
      ],
    },
  ]);
  await host.ctx.get("cities")?.settled();
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

const page = (path = "/", userAgent?: string) =>
  fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": path, ...(userAgent === undefined ? {} : { "user-agent": userAgent }) },
  });
const text = async (res: Response | Promise<Response>) => (await res).text();

async function card(body: Record<string, string | boolean>): Promise<void> {
  expect(await host?.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, body)).toBe("ok");
}

test("the page's head is the city's card, and follows the card at the next request", async () => {
  await start({ page: BUILT });
  const first = await page();
  expect(first.status).toBe(200);
  expect(first.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(first.headers.get("cache-control")).toBe("no-cache");
  expect(first.headers.get("vary")).toBe("Accept, User-Agent");
  expect(first.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  expect(first.headers.get("x-frame-options")).toBe("DENY");
  expect(first.headers.get("x-robots-tag")).toBeNull();
  const html = await first.text();
  expect(html).toContain("<title>测试城</title>");
  expect(html).toContain('<meta property="og:url" content="https://city.test/">');
  expect(html).toContain('<link rel="canonical" href="https://city.test/">');
  expect(html).toContain('"@type":"WebSite","name":"测试城","url":"https://city.test/"');
  expect(html).not.toContain('name="description"');
  expect(html).toContain('<script type="module" crossorigin src="/assets/index-AbCdEf12.js"></script>');
  expect(html).toContain('<link rel="icon" href="/icon-192.png" />');

  await card({ name: "Zu & Co", about: "A city <here>." });
  const named = await text(page());
  expect(named).toContain("<title>Zu &amp; Co</title>");
  expect(named).toContain('<meta name="description" content="A city &lt;here&gt;.">');
  expect(named).not.toContain("noindex");
  const robotsRules = [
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
  const sitemapIndexRes = await fetch(`${origin}/.well-known/pol-head/sitemap.xml`);
  expect(sitemapIndexRes.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=1800");
  expect(sitemapIndexRes.headers.get("etag")).toMatch(/^"[0-9a-f]{16}"$/);
  const sitemapIndexXmlText = await sitemapIndexRes.text();
  expect(sitemapIndexXmlText).toContain("<loc>https://city.test/sitemap-pages.xml</loc>");
  expect(sitemapIndexXmlText).toMatch(/<loc>https:\/\/city\.test\/sitemap-pages\.xml<\/loc><lastmod>[^<]+<\/lastmod>/);
  const sitemapPagesRes = await fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`);
  expect(await sitemapPagesRes.text()).toContain("<loc>https://city.test/</loc>");
  const etag = sitemapPagesRes.headers.get("etag");
  expect(etag).toMatch(/^"[0-9a-f]{16}"$/);
  const notModified = await fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`, { headers: { "if-none-match": etag ?? "" } });
  expect(notModified.status).toBe(304);
  expect(await text(fetch(`${origin}/.well-known/pol-head/robots.txt`))).toBe(
    `User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\n${robotsRules}\n\nSitemap: https://city.test/sitemap.xml\n`,
  );

  await card({ name: "Zu & Co", about: "A city <here>.", listed: false });
  const hidden = await page();
  expect(hidden.headers.get("x-robots-tag")).toBe("noindex");
  expect(await hidden.text()).toContain('<meta name="robots" content="noindex">');
  const sitemap = await fetch(`${origin}/.well-known/pol-head/sitemap.xml`);
  expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  expect(await sitemap.text()).not.toContain("<sitemap>");
  expect(await text(fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`))).not.toContain("<url>");
  expect(await text(fetch(`${origin}/.well-known/pol-head/robots.txt`))).toBe(`User-agent: *\n${robotsRules}\n`);

  const other = await text(page("/@logan?x=1"));
  expect(other).toContain('<meta property="og:url" content="https://city.test/@logan">');
  expect(other).not.toContain("canonical");
  expect(other).not.toContain("ld+json");
});

test("the card's logo is a picture at an address og:image gives, kept for good under its version", async () => {
  await start({ page: BUILT });
  expect((await fetch(`${origin}/.well-known/pol-head/logo`)).status).toBe(404);
  await card({ name: "测试城", logo: `data:image/png;base64,${PNG}` });
  const html = await text(page());
  const image = /<meta property="og:image" content="([^"]+)">/.exec(html)?.[1] ?? "";
  expect(image).toMatch(/^https:\/\/city\.test\/\.well-known\/pol-head\/logo\?v=[0-9a-f]{16}$/);
  const at = `${origin}${new URL(image).pathname}${new URL(image).search}`;
  const res = await fetch(at);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(Buffer.from(await res.arrayBuffer()).toString("base64")).toBe(PNG);
  const etag = res.headers.get("etag") ?? "";
  expect((await fetch(at, { headers: { "if-none-match": etag } })).status).toBe(304);
  expect((await fetch(`${origin}/.well-known/pol-head/logo`)).headers.get("cache-control")).toBe("no-cache");
});

function pngOf(w: number, h: number): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, w);
  new DataView(bytes.buffer).setUint32(20, h);
  return Buffer.from(bytes).toString("base64");
}

test("a square PNG logo is the page's icon on every page, and follows the card; WebP, another shape or 1x1 is not", async () => {
  await start({ page: BUILT });
  const iconOf = async (path: string): Promise<string> => /<link rel="icon"[^>]*>/.exec(await text(page(path)))?.[0] ?? "";
  for (const logo of [
    `data:image/png;base64,${PNG}`,
    `data:image/webp;base64,${pngOf(192, 192)}`,
    `data:image/png;base64,${pngOf(256, 128)}`,
  ]) {
    await card({ name: "测试城", logo });
    expect(await iconOf("/")).toBe('<link rel="icon" href="/icon-192.png" />');
  }
  await card({ name: "测试城", logo: `data:image/png;base64,${pngOf(192, 192)}` });
  const home = await text(page("/"));
  const image = /<meta property="og:image" content="https:\/\/city\.test([^"]+)">/.exec(home)?.[1] ?? "";
  expect(image).toMatch(/^\/\.well-known\/pol-head\/logo\?v=[0-9a-f]{16}$/);
  for (const path of ["/", "/@logan", "/health"]) expect(await iconOf(path)).toBe(`<link rel="icon" href="${image}" type="image/png" />`);
  const res = await fetch(`${origin}${image}`);
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  await card({ name: "测试城", logo: `data:image/png;base64,${pngOf(96, 96)}` });
  const next = await iconOf("/");
  expect(next).toMatch(/^<link rel="icon" href="\/\.well-known\/pol-head\/logo\?v=[0-9a-f]{16}" type="image\/png" \/>$/);
  expect(next).not.toContain(image);
  await card({ name: "测试城" });
  expect(await iconOf("/")).toBe('<link rel="icon" href="/icon-192.png" />');
});

function square(color: string, type: "png" | "jpeg" = "png"): string {
  const tile = createCanvas(64, 64);
  const ctx = tile.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 64, 64);
  return type === "jpeg" ? tile.toDataURL("image/jpeg") : tile.toDataURL("image/png");
}

const asset = (file: string, init?: RequestInit) => fetch(`${origin}/.well-known/pol-head/${file}`, init);

test("city icons follow the card through replacement and removal, preserving the installed app identity", async () => {
  await start({ page: BUILT });
  const manifest = {
    name: "Polis",
    short_name: "Polis",
    description: "Your identity, cities, events, and records, signed by you.",
    id: "/",
    start_url: "/",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  writeFileSync(join(dir, "manifest.webmanifest"), JSON.stringify(manifest));
  expect((await asset("favicon.ico")).status).toBe(404);
  expect((await asset("og.png")).status).toBe(404);
  await card({ name: "Zuzalu", about: "Community research city.", logo: square("#00796b") });
  const logo = await asset("logo");
  const version = logo.headers.get("etag")?.replaceAll('"', "");
  expect(version).toMatch(/^[a-f0-9]{16}$/);
  const url = (src: string) => `${src}?v=${version}`;
  const ico = await asset("favicon.ico");
  expect(ico.status).toBe(200);
  expect(ico.headers.get("content-type")).toBe("image/x-icon");
  expect(ico.headers.get("cache-control")).toBe("no-cache");
  const bytes = Buffer.from(await ico.arrayBuffer());
  expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
  const sizes = [];
  for (let i = 0; i < bytes.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    const offset = bytes.readUInt32LE(entry + 12);
    const size = bytes.readUInt32LE(entry + 8);
    const img = await loadImage(bytes.subarray(offset, offset + size));
    expect(img.width).toBe(bytes[entry]);
    expect(img.height).toBe(bytes[entry + 1]);
    sizes.push(img.width);
  }
  expect(sizes).toEqual(expect.arrayContaining([16, 32, 48]));
  const etag = ico.headers.get("etag") ?? "";
  expect((await asset("favicon.ico", { headers: { "if-none-match": etag } })).status).toBe(304);
  for (const side of [180, 192, 512]) {
    const path = `icon-${side}.png`;
    const current = await asset(path);
    expect(current.headers.get("cache-control")).toBe("no-cache");
    expect(current.headers.get("content-type")).toBe("image/png");
    const img = await loadImage(Buffer.from(await current.arrayBuffer()));
    expect([img.width, img.height]).toEqual([side, side]);
    const ctx = createCanvas(1, 1).getContext("2d");
    ctx.drawImage(img, 0, 0, 1, 1);
    expect(Array.from(ctx.getImageData(0, 0, 1, 1).data)).toEqual([0, 121, 107, 255]);
    const head = await asset(url(path), { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("cache-control")).toContain("immutable");
    expect(head.headers.get("etag")).toBe(current.headers.get("etag"));
    expect(await head.text()).toBe("");
  }
  const ogRes = await asset("og.png");
  expect(ogRes.status).toBe(200);
  expect(ogRes.headers.get("content-type")).toBe("image/png");
  expect(ogRes.headers.get("cache-control")).toBe("no-cache");
  const ogImg = await loadImage(Buffer.from(await ogRes.arrayBuffer()));
  expect([ogImg.width, ogImg.height]).toEqual([1200, 630]);
  const ogProbe = createCanvas(1200, 630).getContext("2d");
  ogProbe.drawImage(ogImg, 0, 0);
  expect(Array.from(ogProbe.getImageData(10, 10, 1, 1).data)).toEqual([247, 246, 242, 255]);
  expect(Array.from(ogProbe.getImageData(600, 315, 1, 1).data)).toEqual([0, 121, 107, 255]);
  expect((await asset("og.png", { headers: { "if-none-match": `"${version}"` } })).status).toBe(304);
  const ogHead = await asset(url("og.png"), { method: "HEAD" });
  expect(ogHead.status).toBe(200);
  expect(ogHead.headers.get("cache-control")).toContain("immutable");
  expect(ogHead.headers.get("etag")).toBe(`"${version}"`);
  expect(Number(ogHead.headers.get("content-length") ?? "0")).toBeGreaterThan(0);
  expect(await ogHead.text()).toBe("");
  const homeHtmlWithOg = await text(page("/"));
  expect(homeHtmlWithOg).toContain(`<meta property="og:image" content="https://city.test/.well-known/pol-head/${url("og.png")}">`);
  expect(homeHtmlWithOg).toContain('<meta property="og:image:width" content="1200">');
  expect(homeHtmlWithOg).toContain('<meta property="og:image:height" content="630">');
  expect(homeHtmlWithOg).toContain('<meta name="twitter:card" content="summary_large_image">');
  expect(homeHtmlWithOg).toContain('<meta name="application-name" content="Zuzalu">');

  const manifestRes = await asset("manifest.webmanifest");
  expect(manifestRes.headers.get("content-type")).toContain("application/manifest+json");
  expect(manifestRes.headers.get("cache-control")).toBe("no-cache");
  const manifestHash = createHash("sha256")
    .update(await manifestRes.clone().text())
    .digest("hex")
    .slice(0, 16);
  expect(manifestRes.headers.get("etag")).toBe(`"${manifestHash}"`);
  expect((await asset("manifest.webmanifest", { headers: { "if-none-match": `"${manifestHash}"` } })).status).toBe(304);
  const manifestHead = await asset("manifest.webmanifest", { method: "HEAD" });
  expect(manifestHead.status).toBe(200);
  expect(manifestHead.headers.get("etag")).toBe(`"${manifestHash}"`);
  expect(await manifestHead.text()).toBe("");
  expect(await manifestRes.json()).toEqual({
    ...manifest,
    name: "Zuzalu",
    short_name: "Zuzalu",
    description: "Community research city.",
    icons: manifest.icons.map((i) => ({ ...i, src: url(i.src) })),
  });
  expect(await text(page("/archive"))).toContain(`href="${url("/icon-180.png")}"`);
  await card({ name: "Zuzalu", logo: square("#852e17", "jpeg") });
  const next = await asset("favicon.ico", { headers: { "if-none-match": etag } });
  expect(next.status).toBe(200);
  expect(next.headers.get("etag")).not.toBe(etag);
  expect((await asset(url("icon-192.png"))).headers.get("cache-control")).toBe("no-cache");
  expect(await text(asset("manifest.webmanifest"))).not.toContain(version);
  expect(await text(page())).not.toContain(version);
  await card({ name: "Zuzalu", tagline: "Open city without logo" });
  for (const file of ["icon-192.png", "og.png", "favicon.ico"]) expect((await asset(file)).status).toBe(404);
  const noLogoManifestRes = await asset("manifest.webmanifest");
  expect(noLogoManifestRes.status).toBe(200);
  expect(await noLogoManifestRes.json()).toEqual({
    ...manifest,
    name: "Zuzalu",
    short_name: "Zuzalu",
    description: "Open city without logo",
  });
  expect(await text(page())).toContain('href="/icon-180.png"');
  await card({ name: "" });
  expect((await asset("manifest.webmanifest")).status).toBe(404);
});

test("invalid or unsupported city logos leave the built icons available", async () => {
  await start({ page: BUILT });
  for (const logo of [
    `data:image/png;base64,${PNG}`,
    `data:image/png;base64,${pngOf(48, 32)}`,
    `data:image/png;base64,${pngOf(192, 192)}`,
    `data:image/png;base64,${pngOf(20000, 20000)}`,
  ]) {
    await card({ name: "Zuzalu", logo });
    expect((await asset("favicon.ico")).status).toBe(404);
    expect((await asset("icon-180.png")).status).toBe(404);
  }
  await card({ name: "Zuzalu", logo: square("#00796b") });
  for (const file of ["health-icon-192.png", "health.webmanifest", "icon-4096.png", "manifest.webmanifest"])
    expect((await asset(file)).status).toBe(404);
  expect((await asset("icon-192.png")).status).toBe(200);
});

test("a deployment that says noindex is off search engines whatever the card says", async () => {
  await start({ page: BUILT, noindex: true });
  const res = await page();
  expect(res.headers.get("x-robots-tag")).toBe("noindex");
  expect(await res.text()).toContain('<meta name="robots" content="noindex">');
  expect(await text(fetch(`${origin}/.well-known/pol-head/sitemap.xml`))).not.toContain("<url>");
});

test("mounted while the row is loaded; unloaded, its endpoints go", async () => {
  await start({ page: BUILT });
  const http = host?.ctx.get("http");
  expect(http?.paths()).toContain("pol-head/");
  expect((await fetch(`${origin}/.well-known/pol-head/nothing`)).status).toBe(404);
  expect((await fetch(`${origin}/.well-known/pol-head/page`, { method: "POST" })).status).toBe(405);
  await host?.loader.update("head", { disabled: true });
  await host?.loader.await();
  expect(http?.paths()).not.toContain("pol-head/");
  expect((await page()).status).toBe(404);
  expect((await fetch(`${origin}/.well-known/pol-city`)).status).toBe(200);
});

test("with no page, nothing is mounted", async () => {
  await start({});
  expect(host?.ctx.get("http")?.paths()).not.toContain("pol-head/");
});

test("a page that cannot be read fails the row as it loads, and the host stays up", async () => {
  await start({ page: "/no/such/page/index.html" }, undefined);
  expect(host?.ctx.get("http")?.paths()).not.toContain("pol-head/");
  const loader = host?.loader;
  const failures = loader ? await audit(loader, REQUIRED.host) : [];
  expect(failures).toEqual([{ id: "head", required: false, reason: expect.stringContaining("/no/such/page/index.html") }]);
  expect((await fetch(`${origin}/.well-known/zu-svc`)).status).toBe(200);
});

test("a page with no head to fill fails the row as it loads", async () => {
  await start({ page: BUILT }, "<p>no head</p>");
  const loader = host?.loader;
  const failures = loader ? await audit(loader, REQUIRED.host) : [];
  expect(failures).toEqual([{ id: "head", required: false, reason: expect.stringContaining("has no </head>") }]);
});

test("pol-host has the row, with no page", () => {
  const layers: readonly Layer[] = profiles.host.layers;
  const rows = layers.flatMap((l) => l.patches).filter((p) => p.op === "insert" && p.row.id === "head");
  expect(rows).toEqual([{ op: "insert", row: { id: "head", name: "@pol/city-head", config: {} } }]);
});

test("a tagline on the card titles the home page, and follows the card; other pages keep the name (zumind 0180)", async () => {
  await start({ page: BUILT });
  const titleOf = async (path: string): Promise<string> => /<title>([^<]*)<\/title>/.exec(await text(page(path)))?.[1] ?? "";
  expect(await titleOf("/")).toBe("测试城");
  await card({ name: "测试城", tagline: "一座做东西的城" });
  expect(await titleOf("/")).toBe("测试城 — 一座做东西的城");
  expect(await titleOf("/@logan")).toBe("测试城");
  expect(await text(page("/@logan"))).toContain('<meta name="pol:tagline" content="一座做东西的城">');
  await card({ name: "测试城" });
  expect(await titleOf("/")).toBe("测试城");
  expect(await text(page("/"))).not.toContain("pol:tagline");
});

test("standalone /health omits anti-framing headers while all city and traversal paths keep them", async () => {
  await start({ page: BUILT });
  for (const allowed of ["/health", "/health/", "/health/more?via=escape"]) {
    const res = await page(allowed);
    expect(res.status, allowed).toBe(200);
    expect(res.headers.get("content-security-policy"), allowed).toBeNull();
    expect(res.headers.get("x-frame-options"), allowed).toBeNull();
  }
  for (const denied of ["/", "/login", "/health-desk"]) {
    const res = await page(denied);
    expect(res.status, denied).toBe(200);
    expect(res.headers.get("content-security-policy"), denied).toBe("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options"), denied).toBe("DENY");
  }
  for (const deniedMissing of ["/@logan", "/health/../login", "/health/%2e%2e/login"]) {
    const res = await page(deniedMissing);
    expect(res.status, deniedMissing).toBe(404);
    expect(res.headers.get("content-security-policy"), deniedMissing).toBe("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options"), deniedMissing).toBe("DENY");
  }
  const missingUri = await fetch(`${origin}/.well-known/pol-head/page`);
  expect(missingUri.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  expect(missingUri.headers.get("x-frame-options")).toBe("DENY");
});

test("/plaza/ paths invoke head/preview so shared Plaza work links emit rich OpenGraph tags", async () => {
  await start({ page: BUILT });
  host?.ctx.on(
    "head/preview",
    async (reqPath: string) =>
      reqPath === "/plaza/work/cool-rooms-kkw464e"
        ? {
            personal: false,
            title: "Why Cool Rooms Deepen Slow-Wave Sleep",
            description: "Thermal gradient mechanisms from the audio session.",
            article: true,
          }
        : undefined,
    true,
  );
  const html = await text(page("/plaza/work/cool-rooms-kkw464e"));
  expect(html).toContain('property="og:type" content="article"');
  expect(html).toContain('property="og:title" content="Why Cool Rooms Deepen Slow-Wave Sleep"');
  expect(html).toContain('property="og:description" content="Thermal gradient mechanisms from the audio session."');
});

test("AI and social bots receive scriptless preview HTML with Vary: User-Agent, while search indexers, HeadlessChrome, and MicroMessenger receive the SPA shell", async () => {
  await start({ page: BUILT });
  await host?.loader.update("garden", { disabled: true });
  await host?.loader.await();
  await card({ name: "ZuChiangMai", tagline: "Zuzalu hub", about: "Community city." });
  host?.ctx.on("head/preview", async (reqPath) => {
    if (reqPath === "/@river") {
      return { author: "River", title: "River Notes", description: "Field notes.", article: false };
    }
    if (reqPath === "/archive/a1") {
      return { personal: false, title: "Archive Entry", description: "Public talk.", article: true };
    }
    return undefined;
  });

  for (const botUa of [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 Reflectionbot/1.0 (+https://reflection.ai/bot) Chrome/159",
    "Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)",
    "Twitterbot/1.0",
  ]) {
    const res = await page("/", botUa);
    expect(res.status, botUa).toBe(200);
    expect(res.headers.get("vary"), botUa).toBe("Accept, User-Agent");
    const html = await res.text();
    expect(html, botUa).toContain("<title>ZuChiangMai — Zuzalu hub</title>");
    expect(html, botUa).toContain("<h1>ZuChiangMai</h1>");
    expect(html, botUa).toContain("<p>Zuzalu hub</p>");
    expect(html, botUa).toContain("<p>Community city.</p>");
    expect(html, botUa).not.toContain("/assets/index-AbCdEf12.js");
    expect(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ""), botUa).not.toMatch(/<script\b/i);
  }

  const personalBot = await text(page("/@river", "Twitterbot/1.0"));
  expect(personalBot).toContain("<title>River Notes</title>");
  expect(personalBot).toContain("<h1>River Notes</h1>");
  expect(personalBot).toContain("<p>River</p>");
  expect(personalBot).toContain("<p>Field notes.</p>");
  expect(personalBot).not.toContain("/assets/index-AbCdEf12.js");

  const archiveBot = await text(page("/archive/a1", "GPTBot/1.0"));
  expect(archiveBot).toContain("<title>Archive Entry · ZuChiangMai</title>");
  expect(archiveBot).toContain("<h1>Archive Entry</h1>");
  expect(archiveBot).toContain("<p>Public talk.</p>");
  expect(archiveBot).not.toContain("/assets/index-AbCdEf12.js");

  for (const shellUa of [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 MicroMessenger/8.0.50",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  ]) {
    const res = await page("/", shellUa);
    expect(res.headers.get("vary"), shellUa).toBe("Accept, User-Agent");
    const html = await res.text();
    expect(html, shellUa).toContain('<script type="module" crossorigin src="/assets/index-AbCdEf12.js"></script>');
    expect(html, shellUa).toContain('<main id="app"></main>');
  }
});

test("an incomplete edition retains its retry response through the public page and Markdown gateway", async () => {
  await start({ page: BUILT });
  const path = "/archive/b/writing-abcdef1234";
  host?.ctx.on(
    "head/preview",
    async (target) =>
      target === path ? { title: "Archive", description: "", article: false, noindex: true, articlePending: true } : undefined,
    true,
  );
  for (const suffix of ["", ".md"]) {
    const response = await page(path + suffix);
    expect(response.status).toBe(409);
    expect(response.headers.get("retry-after")).toBe("10");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("content-type")).toContain(suffix ? "text/markdown" : "text/html");
    const body = await response.text();
    expect(body).toContain("This edition is not ready yet.");
    expect(body).not.toContain("index-AbCdEf12.js");
    if (!suffix) {
      expect(response.headers.get("x-pol-article")).toBe("1");
      expect(body).toContain("Try Again");
    }
  }
  expect(await text(page(`${path}?full=1`))).toContain("index-AbCdEf12.js");
});

test("head/preview forwards ?article=<lang>, marks missing entity routes noindex while keeping release-smoke invariants, and serves head/sitemap", async () => {
  await start({ page: BUILT });
  await host?.loader.update("garden", { disabled: true });
  await host?.loader.await();
  await card({ name: "Harbor", tagline: "Open port", logo: square("#00796b") });

  const seenCalls: Array<{ readonly path: string; readonly lang?: string }> = [];
  host?.ctx.on("head/preview", async (reqPath, options) => {
    seenCalls.push({ path: reqPath, ...(options?.lang ? { lang: options.lang } : {}) });
    if (reqPath === "/") {
      return {
        personal: false,
        keepHomeTitle: true,
        canonicalPath: "/",
        title: "Harbor",
        description: "Harbor commons.",
        article: false,
        bodyHtml: "<h1>Harbor</h1>",
      };
    }
    if (reqPath === "/archive/b/work-1") {
      const zh = options?.lang === "zh-Hans";
      return {
        personal: false,
        canonicalPath: zh ? "/archive/b/work-1?article=zh-Hans" : "/archive/b/work-1",
        lang: zh ? "zh-Hans" : "en",
        title: zh ? "作品一" : "Work One",
        description: "Summary.",
        article: true,
        bodyHtml: zh ? "<h1>作品一</h1>" : "<h1>Work One</h1>",
      };
    }
    if (reqPath === "/archive/b/photo-raw") {
      return {
        personal: false,
        canonicalPath: "/archive/b/photo-raw",
        title: "Raw Photo",
        description: "Photo.",
        article: false,
        noindex: true,
      };
    }
    return undefined;
  });

  host?.ctx.on("head/sitemap", async () => [
    { path: "/", lastmod: "2026-06-01T00:00:00.000Z" },
    { path: "/events", lastmod: "2026-06-02T00:00:00.000Z" },
    { path: "/archive/b/work-1" },
    { path: "/archive/b/work-1?article=zh-Hans" },
  ]);
  host?.ctx.on("head/sitemaps", async () => [{ path: "/@lin/sitemap.xml", lastmod: "2026-06-03T00:00:00.000Z" }]);

  const homeRes = await page("/");
  expect(homeRes.status).toBe(200);
  expect(homeRes.headers.get("x-robots-tag")).toBeNull();
  const homeHtml = await homeRes.text();
  expect(homeHtml).toContain("<title>Harbor — Open port</title>");
  expect(homeHtml).toContain('<meta property="og:type" content="website">');
  expect(homeHtml).toContain('<link rel="canonical" href="https://city.test/">');
  expect(homeHtml).toContain('<main id="app"></main>');
  expect(homeHtml).not.toContain("data-pol-ssr");

  const googlebotHomeHtml = await text(page("/", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"));
  expect(googlebotHomeHtml).toContain('<article data-pol-ssr="1"><h1>Harbor</h1></article>');

  const settingsRes = await page("/settings");
  expect(settingsRes.status).toBe(200);
  expect(settingsRes.headers.get("x-robots-tag")).toBe("noindex");
  const settingsHtml = await settingsRes.text();
  expect(settingsHtml).toContain("<title>Harbor</title>");
  expect(settingsHtml).toContain('<meta property="og:type" content="website">');
  expect(settingsHtml).toContain('<meta name="robots" content="noindex">');
  expect(settingsHtml).not.toContain('<link rel="canonical"');
  expect(settingsHtml).toMatch(/<link rel="icon" href="\/\.well-known\/pol-head\/logo\?v=[0-9a-f]{16}" type="image\/png" \/>/);

  for (const spaShellPath of [
    "/events/new",
    "/events/open-day-k1a2b3/upload?from=qr",
    "/plaza",
    "/board",
    "/board?task=review",
    "/demos?work=1",
    "/did:zu:city123",
    "/polis.exe.xyz",
  ]) {
    const res = await page(spaShellPath);
    expect(res.status, spaShellPath).toBe(200);
    expect(res.headers.get("x-robots-tag"), spaShellPath).toBe("noindex");
    expect(await res.text(), spaShellPath).toContain('<meta name="robots" content="noindex">');
  }

  for (const missing of [
    "/@smoke-check",
    "/does-not-exist-xyz",
    "/wp-login.php",
    "/events/no-such-talk",
    "/events/open-day-k1a2b3/uploads",
    "/archive/b/no-such-work",
    "/archive/e/no-such",
    "/archive/c/no-such",
    "/plaza/work/no-such",
  ]) {
    const res = await page(missing);
    expect(res.status, missing).toBe(404);
    expect(res.headers.get("x-robots-tag"), missing).toBe("noindex");
    const html = await res.text();
    expect(html, missing).toContain('<meta name="robots" content="noindex">');
    expect(html, missing).toContain('<main id="app"></main>');
    const botRes = await page(missing, "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)");
    expect(botRes.status, `bot ${missing}`).toBe(404);
    expect(botRes.headers.get("x-robots-tag"), `bot ${missing}`).toBe("noindex");
    expect(await botRes.text(), `bot ${missing}`).toContain('<meta name="robots" content="noindex">');
  }

  const zhRes = await page("/archive/b/work-1?article=zh-Hans&utm_source=test");
  expect(zhRes.headers.get("x-robots-tag")).toBeNull();
  const zhHtml = await zhRes.text();
  expect(zhHtml).toContain('<html lang="zh-Hans">');
  expect(zhHtml).toContain("<title>作品一 · Harbor</title>");
  expect(zhHtml).toContain('<link rel="canonical" href="https://city.test/archive/b/work-1?article=zh-Hans">');
  expect(seenCalls).toContainEqual({ path: "/archive/b/work-1", lang: "zh-Hans" });

  const rawPhotoRes = await page("/archive/b/photo-raw");
  expect(rawPhotoRes.headers.get("x-robots-tag")).toBe("noindex");
  expect(await rawPhotoRes.text()).toContain('<meta name="robots" content="noindex">');

  const sitemapIndexRes = await fetch(`${origin}/.well-known/pol-head/sitemap.xml`);
  const sitemapIndexText = await sitemapIndexRes.text();
  expect(sitemapIndexText).toContain("<sitemapindex");
  expect(sitemapIndexText).toContain("<loc>https://city.test/sitemap-pages.xml</loc>");
  expect(sitemapIndexText).toContain("<loc>https://city.test/@lin/sitemap.xml</loc><lastmod>2026-06-03T00:00:00.000Z</lastmod>");

  const sitemapPagesRes = await fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`);
  const sitemapText = await sitemapPagesRes.text();
  expect(sitemapText).toContain("<loc>https://city.test/</loc><lastmod>2026-06-01T00:00:00.000Z</lastmod>");
  expect(sitemapText).toContain("<loc>https://city.test/events</loc><lastmod>2026-06-02T00:00:00.000Z</lastmod>");
  expect(sitemapText).toContain("<loc>https://city.test/archive/b/work-1</loc>");
  expect(sitemapText).toContain("<loc>https://city.test/archive/b/work-1?article=zh-Hans</loc>");

  await card({ name: "Harbor", listed: false });
  expect(await text(fetch(`${origin}/.well-known/pol-head/sitemap.xml`))).not.toContain("<sitemap>");
  expect(await text(fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`))).not.toContain("<url>");
});

test("non-canonical preview paths 301 to the canonical URL and the retired test host returns 410", async () => {
  await start({ page: BUILT });
  await host?.loader.update("garden", { disabled: true });
  await host?.loader.await();
  await card({ name: "Harbor", tagline: "Open port" });

  host?.ctx.on("head/preview", async (reqPath, options) => {
    if (reqPath === "/archive/b/old-work" || reqPath === "/archive/b/new-work") {
      const zh = options?.lang === "zh-Hans";
      return {
        personal: false,
        canonicalPath: zh ? "/archive/b/new-work?article=zh-Hans" : "/archive/b/new-work",
        title: "Work",
        description: "Summary.",
        article: true,
        bodyHtml: "<h1>Work</h1>",
      };
    }
    if (reqPath === "/events/" || reqPath === "/events") {
      return {
        personal: false,
        canonicalPath: "/events",
        title: "Events",
        description: "Gatherings.",
        article: false,
        bodyHtml: "<h1>Events</h1>",
      };
    }
    return undefined;
  });

  const stale = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": "/archive/b/old-work?article=zh-Hans" },
    redirect: "manual",
  });
  expect(stale.status).toBe(301);
  expect(stale.headers.get("location")).toBe("/archive/b/new-work?article=zh-Hans");

  const canonical = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": "/archive/b/new-work?article=zh-Hans" },
    redirect: "manual",
  });
  expect(canonical.status).toBe(200);

  const trailing = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": "/events/" },
    redirect: "manual",
  });
  expect(trailing.status).toBe(301);
  expect(trailing.headers.get("location")).toBe("/events");

  const gone = await new Promise<{ status: number; robots: string | undefined }>((resolve, reject) => {
    const req = httpRequest(
      `${origin}/.well-known/pol-head/page`,
      { headers: { host: "test.city.test", "x-original-uri": "/" } },
      (res) => {
        resolve({ status: res.statusCode ?? 0, robots: res.headers["x-robots-tag"]?.toString() });
        res.resume();
      },
    );
    req.on("error", reject);
    req.end();
  });
  expect(gone.status).toBe(410);
  expect(gone.robots).toBe("noindex");
});

test("Markdown twins, Accept content negotiation, llms.txt, Atom/JSON feeds, agent.json, and 404 unlisted/noindex guards", async () => {
  await start({ page: BUILT });
  await host?.loader.update("garden", { disabled: true });
  await host?.loader.await();
  await card({ name: "Harbor Commons", tagline: "Open port", about: "Public talks and research." });

  host?.ctx.on("head/preview", async (reqPath, options) => {
    if (reqPath === "/") {
      return {
        personal: false,
        keepHomeTitle: true,
        canonicalPath: "/",
        markdownPath: "/index.md",
        feedPath: "/feed.xml",
        markdown: '---\ntitle: "Harbor Commons"\nurl: "https://city.test/"\nlanguage: "en"\n---\n\n# Harbor Commons\n',
        title: "Harbor Commons",
        description: "Public talks and research.",
        article: false,
        bodyHtml: "<h1>Harbor Commons</h1>",
      };
    }
    if (reqPath === "/archive/b/work-1") {
      const zh = options?.lang === "zh-Hans";
      return {
        personal: false,
        canonicalPath: zh ? "/archive/b/work-1?article=zh-Hans" : "/archive/b/work-1",
        markdownPath: zh ? "/archive/b/work-1.md?article=zh-Hans" : "/archive/b/work-1.md",
        feedPath: "/feed.xml",
        lang: zh ? "zh-Hans" : "en",
        title: zh ? "作品一" : "Work One",
        description: "Summary.",
        article: true,
        markdown: zh
          ? '---\ntitle: "作品一"\nurl: "https://city.test/archive/b/work-1?article=zh-Hans"\nlanguage: "zh-Hans"\n---\n\n# 作品一\n'
          : '---\ntitle: "Work One"\nurl: "https://city.test/archive/b/work-1"\nlanguage: "en"\n---\n\n# Work One\n',
      };
    }
    if (reqPath === "/archive/b/photo-raw") {
      return {
        personal: false,
        canonicalPath: "/archive/b/photo-raw",
        title: "Raw Photo",
        description: "Photo.",
        article: false,
        noindex: true,
      };
    }
    if (reqPath === "/@mira") {
      return {
        author: "Dr. Mira Lin",
        canonicalPath: "/@mira",
        markdownPath: "/@mira.md",
        feedPath: "/@mira/feed.xml",
        title: "Dr. Mira Lin",
        description: "Biologist.",
        article: false,
        markdown:
          '---\ntitle: "Dr. Mira Lin"\nurl: "https://city.test/@mira"\nlanguage: "en"\nauthor: "Dr. Mira Lin"\n---\n\n# Dr. Mira Lin\n',
      };
    }
    return undefined;
  });

  host?.ctx.on("head/llms", async (options) => {
    if (options?.handle === "mira") return "# Dr. Mira Lin (@mira)\n\n> Biologist.\n";
    if (options?.handle) return undefined;
    return options?.full ? "# Harbor Commons\n\n> Open port\n\n---\n\n# Work One\n" : "# Harbor Commons\n\n> Open port\n";
  });

  host?.ctx.on("head/feed", async (options) => {
    if (options?.handle && options.handle !== "mira") return undefined;
    const isCreator = options?.handle === "mira";
    const baseUrl = isCreator ? "https://city.test/@mira" : "https://city.test";
    return {
      id: isCreator ? baseUrl : `${baseUrl}/`,
      title: isCreator ? "Dr. Mira Lin" : "Harbor Commons",
      homePageUrl: isCreator ? baseUrl : `${baseUrl}/`,
      feedXmlUrl: `${baseUrl}/feed.xml`,
      feedJsonUrl: `${baseUrl}/feed.json`,
      updated: "2026-06-01T12:00:00.000Z",
      authors: [{ name: isCreator ? "Dr. Mira Lin" : "Harbor Commons" }],
      items: [
        {
          id: "https://city.test/archive/b/work-1",
          url: "https://city.test/archive/b/work-1",
          title: "Work One",
          summary: "Summary.",
          contentHtml: "<p>Body.</p>",
          published: "2026-06-01T12:00:00.000Z",
          updated: "2026-06-01T12:00:00.000Z",
        },
      ],
    };
  });

  const askPage = (uri: string, accept?: string) =>
    fetch(`${origin}/.well-known/pol-head/page`, {
      headers: { "x-original-uri": uri, ...(accept ? { accept } : {}) },
    });

  const homeHtml = await (await askPage("/", "text/html,application/xhtml+xml,*/*;q=0.8")).text();
  expect(homeHtml).toContain('<link rel="alternate" type="text/markdown" href="https://city.test/index.md">');
  expect(homeHtml).toContain('<link rel="alternate" type="application/atom+xml" href="https://city.test/feed.xml">');

  const wildcardRes = await askPage("/archive/b/work-1", "*/*");
  expect(wildcardRes.headers.get("content-type")).toBe("text/html; charset=utf-8");

  for (const res of [
    await askPage("/index.md"),
    await askPage("/", "text/markdown"),
    await askPage("/", "text/markdown, text/html;q=0.8"),
  ]) {
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("vary")).toBe("Accept, User-Agent");
    const body = await res.text();
    expect(res.headers.get("x-markdown-tokens")).toBe(String(Math.max(1, Math.ceil(body.length / 4))));
    expect(body).toContain("# Harbor Commons");
  }

  const zhMdRes = await askPage("/archive/b/work-1.md?article=zh-Hans");
  expect(zhMdRes.status).toBe(200);
  expect(await zhMdRes.text()).toContain("# 作品一");

  expect((await askPage("/archive/b/photo-raw.md")).status).toBe(404);
  expect((await askPage("/archive/b/photo-raw", "text/markdown")).status).toBe(404);
  expect((await askPage("/@nobody.md")).status).toBe(404);
  expect((await askPage("/@nobody", "text/markdown")).status).toBe(404);
  expect((await askPage("/settings.md")).status).toBe(404);

  for (const url of [`${origin}/.well-known/pol-head/llms.txt`]) {
    const r1 = await fetch(url);
    const r2 = await askPage("/llms.txt");
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await r1.text()).toBe("# Harbor Commons\n\n> Open port\n");
    expect(await r2.text()).toBe("# Harbor Commons\n\n> Open port\n");
  }

  expect(await (await fetch(`${origin}/.well-known/pol-head/llms-full.txt`)).text()).toContain("# Work One");
  expect(await (await askPage("/llms-full.txt")).text()).toContain("# Work One");
  expect(await (await askPage("/@mira/llms.txt")).text()).toContain("# Dr. Mira Lin (@mira)");
  expect((await askPage("/@nobody/llms.txt")).status).toBe(404);

  for (const r of [await fetch(`${origin}/.well-known/pol-head/feed.xml`), await askPage("/feed.xml")]) {
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
    expect(await r.text()).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
  }
  for (const r of [await fetch(`${origin}/.well-known/pol-head/feed.json`), await askPage("/feed.json")]) {
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/feed+json; charset=utf-8");
    expect((await r.json()) as { version: string }).toMatchObject({ version: "https://jsonfeed.org/version/1.1" });
  }
  expect((await askPage("/@mira/feed.xml")).status).toBe(200);
  expect((await askPage("/@mira/feed.json")).status).toBe(200);
  expect((await askPage("/@nobody/feed.xml")).status).toBe(404);
  expect((await askPage("/@nobody/feed.json")).status).toBe(404);

  for (const r of [await fetch(`${origin}/.well-known/pol-head/agent.json`), await askPage("/.well-known/agent.json")]) {
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const agent = (await r.json()) as { version: number; site: { actions: unknown[] }; pages: Array<{ actions: unknown[] }> };
    expect(agent.version).toBe(2);
    expect(agent.site.actions).toEqual([]);
    expect(agent.pages[0]?.actions).toEqual([]);
  }

  await card({ name: "Harbor Commons", listed: false });
  for (const endpoint of ["llms.txt", "llms-full.txt", "feed.xml", "feed.json", "agent.json"]) {
    expect((await fetch(`${origin}/.well-known/pol-head/${endpoint}`)).status, endpoint).toBe(404);
  }
  for (const uri of [
    "/llms.txt",
    "/llms-full.txt",
    "/feed.xml",
    "/feed.json",
    "/.well-known/agent.json",
    "/@mira/llms.txt",
    "/@mira/feed.xml",
    "/@mira/feed.json",
    "/index.md",
    "/archive/b/work-1.md",
    "/@mira.md",
  ]) {
    expect((await askPage(uri)).status, uri).toBe(404);
  }
  expect((await askPage("/", "text/markdown")).status).toBe(404);
});

test("/@handle/articles and /@handle/articles/<slug> forward ?article=<lang>, emit published/modified times, render browser <noscript> and crawler bodyHtml, serve .md twins, and return 404 when missing", async () => {
  await start({ page: BUILT });
  await host?.loader.update("garden", { disabled: true });
  await host?.loader.await();
  await card({ name: "Harbor Commons", tagline: "Open port", about: "Public talks and research." });

  const seen: Array<{ readonly path: string; readonly lang?: string }> = [];
  host?.ctx.on("head/preview", async (reqPath, options) => {
    seen.push({ path: reqPath, ...(options?.lang ? { lang: options.lang } : {}) });
    if (reqPath === "/@lin/articles") {
      return {
        author: "Lin",
        canonicalPath: "/@lin/articles",
        markdownPath: "/@lin/articles.md",
        feedPath: "/@lin/feed.xml?scope=articles",
        title: "Articles · Lin",
        description: "Original articles by Lin.",
        article: false,
        noscript: true,
        bodyHtml: '<h1>Articles</h1><ul><li><a href="/@lin/articles/walking-home-7a3c812fd0">Walking Home</a></li></ul>',
        markdown:
          '---\ntitle: "Articles · Lin"\nurl: "https://city.test/@lin/articles"\nlanguage: "en"\nauthor: "Lin"\n---\n\n# Articles\n',
      };
    }
    if (reqPath === "/@lin/articles/walking-home-7a3c812fd0") {
      const zh = options?.lang === "zh-Hans";
      return {
        author: "Lin",
        canonicalPath: zh ? "/@lin/articles/walking-home-7a3c812fd0?article=zh-Hans" : "/@lin/articles/walking-home-7a3c812fd0",
        markdownPath: zh ? "/@lin/articles/walking-home-7a3c812fd0.md?article=zh-Hans" : "/@lin/articles/walking-home-7a3c812fd0.md",
        feedPath: "/@lin/feed.xml?scope=articles",
        lang: zh ? "zh-Hans" : "en",
        alternates: [
          { hreflang: "en", path: "/@lin/articles/walking-home-7a3c812fd0" },
          { hreflang: "zh-Hans", path: "/@lin/articles/walking-home-7a3c812fd0?article=zh-Hans" },
          { hreflang: "x-default", path: "/@lin/articles/walking-home-7a3c812fd0" },
        ],
        title: zh ? "山中归途" : "Walking Home",
        description: zh ? "山行随笔。" : "Evening walk notes.",
        article: true,
        publishedTime: "2026-05-01T10:00:00.000Z",
        modifiedTime: "2026-05-02T12:00:00.000Z",
        noscript: true,
        bodyHtml: zh ? "<h1>山中归途</h1><p>山行随笔。</p>" : "<h1>Walking Home</h1><p>Evening walk notes.</p>",
        jsonLd: [
          {
            "@type": "Article",
            headline: zh ? "山中归途" : "Walking Home",
            datePublished: "2026-05-01T10:00:00.000Z",
            dateModified: "2026-05-02T12:00:00.000Z",
          },
        ],
        markdown: zh
          ? '---\ntitle: "山中归途"\nurl: "https://city.test/@lin/articles/walking-home-7a3c812fd0?article=zh-Hans"\nlanguage: "zh-Hans"\nauthor: "Lin"\n---\n\n# 山中归途\n'
          : '---\ntitle: "Walking Home"\nurl: "https://city.test/@lin/articles/walking-home-7a3c812fd0"\nlanguage: "en"\nauthor: "Lin"\n---\n\n# Walking Home\n',
      };
    }
    return undefined;
  });

  const dirRes = await page("/@lin/articles");
  expect(dirRes.status).toBe(200);
  const dirHtml = await dirRes.text();
  expect(dirHtml).toContain("<title>Articles · Lin</title>");
  expect(dirHtml).toContain('<link rel="canonical" href="https://city.test/@lin/articles">');
  expect(dirHtml).toContain('<link rel="alternate" type="application/atom+xml" href="https://city.test/@lin/feed.xml?scope=articles">');
  expect(dirHtml).toContain('<main id="app"></main>');
  expect(dirHtml).not.toContain("data-pol-ssr");
  expect(dirHtml).toContain("<noscript><style>#landing{display:none!important}</style><article><h1>Articles</h1>");

  const zhBrowserRes = await page("/@lin/articles/walking-home-7a3c812fd0?article=zh-Hans");
  expect(zhBrowserRes.status).toBe(200);
  expect(seen).toContainEqual({ path: "/@lin/articles/walking-home-7a3c812fd0", lang: "zh-Hans" });
  const zhBrowserHtml = await zhBrowserRes.text();
  expect(zhBrowserHtml).toContain('<html lang="zh-Hans">');
  expect(zhBrowserHtml).toContain("<title>山中归途</title>");
  expect(zhBrowserHtml).toContain('<meta property="og:type" content="article">');
  expect(zhBrowserHtml).toContain('<meta property="article:published_time" content="2026-05-01T10:00:00.000Z">');
  expect(zhBrowserHtml).toContain('<meta property="article:modified_time" content="2026-05-02T12:00:00.000Z">');
  expect(zhBrowserHtml).toContain('<link rel="canonical" href="https://city.test/@lin/articles/walking-home-7a3c812fd0?article=zh-Hans">');
  expect(zhBrowserHtml).toContain(
    '<link rel="alternate" hreflang="x-default" href="https://city.test/@lin/articles/walking-home-7a3c812fd0">',
  );
  expect(zhBrowserHtml).toContain('<main id="app"></main>');
  expect(zhBrowserHtml).not.toContain("data-pol-ssr");
  expect(zhBrowserHtml).toContain(
    "<noscript><style>#landing{display:none!important}</style><article><h1>山中归途</h1><p>山行随笔。</p></article></noscript>",
  );

  const botHtml = await text(
    page(
      "/@lin/articles/walking-home-7a3c812fd0?article=zh-Hans",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    ),
  );
  expect(botHtml).toContain('<article data-pol-ssr="1"><h1>山中归途</h1><p>山行随笔。</p></article>');
  expect(botHtml).toContain('"dateModified":"2026-05-02T12:00:00.000Z"');

  const askMd = (uri: string, accept?: string) =>
    fetch(`${origin}/.well-known/pol-head/page`, {
      headers: { "x-original-uri": uri, ...(accept ? { accept } : {}) },
    });
  const dirMdRes = await askMd("/@lin/articles.md");
  expect(dirMdRes.status).toBe(200);
  expect(await dirMdRes.text()).toContain("# Articles");

  const zhMdRes = await askMd("/@lin/articles/walking-home-7a3c812fd0.md?article=zh-Hans");
  expect(zhMdRes.status).toBe(200);
  expect(await zhMdRes.text()).toContain("# 山中归途");

  for (const missingPath of ["/@lin/articles/no-such-slug", "/@lin/articles/walking-home-7a3c812fd0/extra"]) {
    const res = await page(missingPath);
    expect(res.status, missingPath).toBe(404);
    expect(res.headers.get("x-robots-tag"), missingPath).toBe("noindex");
    const botRes = await page(missingPath, "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)");
    expect(botRes.status, `bot ${missingPath}`).toBe(404);
    expect((await askMd(`${missingPath}.md`)).status, `md ${missingPath}`).toBe(404);
  }
});

test("creator feed routes parse ?scope=articles from X-Original-URI, emit distinct self-links/IDs, reject unknown scopes, and pair Atom + JSON Feed auto-discovery", async () => {
  await start({ page: BUILT });
  await host?.loader.update("garden", { disabled: true });
  await host?.loader.await();
  await card({ name: "Harbor Commons", tagline: "Open port", about: "Public talks and research." });

  const feedCalls: Array<{ readonly handle?: string; readonly scope?: string }> = [];
  host?.ctx.on("head/feed", async (options) => {
    feedCalls.push({ ...(options?.handle ? { handle: options.handle } : {}), ...(options?.scope ? { scope: options.scope } : {}) });
    if (options?.handle !== "lin") return undefined;
    const articlesOnly = options.scope === "articles";
    const suffix = articlesOnly ? "?scope=articles" : "";
    return {
      id: `https://city.test/@lin${suffix}`,
      title: articlesOnly ? "Lin · Articles" : "Lin",
      homePageUrl: articlesOnly ? "https://city.test/@lin/articles" : "https://city.test/@lin",
      feedXmlUrl: `https://city.test/@lin/feed.xml${suffix}`,
      feedJsonUrl: `https://city.test/@lin/feed.json${suffix}`,
      updated: "2026-06-01T12:00:00.000Z",
      authors: [{ name: "Lin", url: "https://city.test/@lin" }],
      items: [],
    };
  });

  host?.ctx.on("head/preview", async (reqPath) => {
    if (reqPath === "/@lin") {
      return {
        author: "Lin",
        canonicalPath: "/@lin",
        markdownPath: "/@lin.md",
        feedPath: "/@lin/feed.xml",
        title: "Lin",
        description: "Notes.",
        article: false,
      };
    }
    if (reqPath === "/@lin/articles" || reqPath === "/@lin/articles/walking-home-7a3c812fd0") {
      return {
        author: "Lin",
        canonicalPath: reqPath,
        markdownPath: `${reqPath}.md`,
        feedPath: "/@lin/feed.xml?scope=articles",
        title: reqPath.endsWith("/articles") ? "Articles · Lin" : "Walking Home",
        description: "Notes.",
        article: !reqPath.endsWith("/articles"),
      };
    }
    return undefined;
  });

  const combinedXmlRes = await page("/@lin/feed.xml");
  expect(combinedXmlRes.status).toBe(200);
  const combinedXml = await combinedXmlRes.text();
  expect(combinedXml).toContain("<id>https://city.test/@lin</id>");
  expect(combinedXml).toContain('<link rel="self" type="application/atom+xml" href="https://city.test/@lin/feed.xml"/>');
  expect(combinedXml).toContain('<link rel="alternate" type="application/feed+json" href="https://city.test/@lin/feed.json"/>');

  const articlesXmlRes = await page("/@lin/feed.xml?scope=articles");
  expect(articlesXmlRes.status).toBe(200);
  const articlesXml = await articlesXmlRes.text();
  expect(articlesXml).toContain("<id>https://city.test/@lin?scope=articles</id>");
  expect(articlesXml).toContain('<link rel="self" type="application/atom+xml" href="https://city.test/@lin/feed.xml?scope=articles"/>');
  expect(articlesXml).toContain(
    '<link rel="alternate" type="application/feed+json" href="https://city.test/@lin/feed.json?scope=articles"/>',
  );

  const articlesJsonRes = await page("/@lin/feed.json?scope=articles");
  expect(articlesJsonRes.status).toBe(200);
  const articlesJson = (await articlesJsonRes.json()) as { feed_url: string; home_page_url: string; title: string };
  expect(articlesJson.feed_url).toBe("https://city.test/@lin/feed.json?scope=articles");
  expect(articlesJson.home_page_url).toBe("https://city.test/@lin/articles");
  expect(articlesJson.title).toBe("Lin · Articles");

  expect(feedCalls).toContainEqual({ handle: "lin" });
  expect(feedCalls).toContainEqual({ handle: "lin", scope: "articles" });

  expect((await page("/@lin/feed.xml?scope=podcasts")).status).toBe(404);
  expect((await page("/@lin/feed.json?scope=invalid")).status).toBe(404);

  const homeHtml = await text(page("/@lin"));
  expect(homeHtml).toContain('<link rel="alternate" type="application/atom+xml" href="https://city.test/@lin/feed.xml">');
  expect(homeHtml).toContain('<link rel="alternate" type="application/feed+json" href="https://city.test/@lin/feed.json">');

  const dirHtml = await text(page("/@lin/articles"));
  expect(dirHtml).toContain('<link rel="alternate" type="application/atom+xml" href="https://city.test/@lin/feed.xml?scope=articles">');
  expect(dirHtml).toContain('<link rel="alternate" type="application/feed+json" href="https://city.test/@lin/feed.json?scope=articles">');

  const artHtml = await text(page("/@lin/articles/walking-home-7a3c812fd0"));
  expect(artHtml).toContain('<link rel="alternate" type="application/atom+xml" href="https://city.test/@lin/feed.xml?scope=articles">');
  expect(artHtml).toContain('<link rel="alternate" type="application/feed+json" href="https://city.test/@lin/feed.json?scope=articles">');
});

test("city-head holds /.well-known/pol-ready at 503 while warming icons and initial head preview, then serves warmed head at 200", async () => {
  await start({ page: BUILT });
  await card({ name: "ZuChiangMai", tagline: "Open hub", logo: square("#00796b") });

  await host?.loader.update("head", { disabled: true });
  await host?.loader.await();

  let releasePreview!: () => void;
  const previewGate = new Promise<void>((resolve) => {
    releasePreview = resolve;
  });
  let previewStarted!: () => void;
  const previewReached = new Promise<void>((resolve) => {
    previewStarted = resolve;
  });
  let previewCalls = 0;
  host?.ctx.on(
    "head/preview",
    async (reqPath) => {
      if (reqPath !== "/") return undefined;
      previewCalls += 1;
      previewStarted();
      await previewGate;
      return undefined;
    },
    true,
  );

  try {
    await host?.loader.update("head", { disabled: false });
    await host?.loader.await();
    await previewReached;

    const warmingRes = await fetch(`${origin}/.well-known/pol-ready`);
    expect(warmingRes.status).toBe(503);
    expect(await warmingRes.json()).toEqual({ ready: false, pending: ["head"] });
    expect((await fetch(`${origin}/.well-known/zu-svc`)).status).toBe(200);
    expect(previewCalls).toBe(1);

    releasePreview();
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const res = await fetch(`${origin}/.well-known/pol-ready`);
      if (res.status === 200) {
        expect(await res.json()).toEqual({ ready: true });
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    expect((await fetch(`${origin}/.well-known/pol-ready`)).status).toBe(200);

    const html = await text(page("/"));
    expect(html).toContain("<title>ZuChiangMai — Open hub</title>");
    expect(html).toContain("/.well-known/pol-head/og.png?v=");
    expect((await asset("og.png")).status).toBe(200);
    expect((await asset("favicon.ico")).status).toBe(200);
  } finally {
    releasePreview();
  }
});

test("renderIcons encodes PNG, ICO, and OG assets asynchronously without stalling timer ticks", async () => {
  const { renderIcons } = await import("../src/icons.ts");
  const logo = square("#123456");
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 1);
  try {
    const assets = await renderIcons(logo, "image/png");
    expect(assets.has("favicon.ico")).toBe(true);
    expect(assets.has("icon-180.png")).toBe(true);
    expect(assets.has("icon-192.png")).toBe(true);
    expect(assets.has("icon-512.png")).toBe(true);
    expect(assets.has("og.png")).toBe(true);
    expect(ticks).toBeGreaterThan(0);
  } finally {
    clearInterval(timer);
  }
});

test("city-head warmup completes cleanly and marks /.well-known/pol-ready 200 when no head/preview listener is registered", async () => {
  await start({ page: BUILT });
  await host?.loader.update("garden", { disabled: true });
  await host?.loader.await();
  await host?.loader.update("head", { disabled: true });
  await host?.loader.await();
  await host?.loader.update("head", { disabled: false });
  await host?.loader.await();

  const deadline = Date.now() + 5_000;
  let readyRes = await fetch(`${origin}/.well-known/pol-ready`);
  while (readyRes.status !== 200 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
    readyRes = await fetch(`${origin}/.well-known/pol-ready`);
  }
  expect(readyRes.status).toBe(200);
  expect(await readyRes.json()).toEqual({ ready: true });
  expect((await page("/")).status).toBe(200);
});

test("pol-head/page injects #pol-config with the operated city DID and configured directory on browser routes only", async () => {
  const pageWithBoot = PAGE.replace(
    "<title>城</title>",
    '<title>城</title>\n    <script type="application/json" id="boot-assets">{"build":"abc","release":"0123456789abcdef","files":{}}</script>',
  );
  await start({ page: BUILT }, pageWithBoot);
  const expectedDid = host?.ctx.get("cities")?.city();
  const expectedDirectory = host?.ctx.get("did")?.directory;
  expect(expectedDid).toMatch(/^did:zu:/);
  expect(expectedDirectory).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

  for (const route of ["/", "/settings", "/@unknown"]) {
    const html = await text(page(route));
    const match = /<script type="application\/json" id="pol-config">([^<]+)<\/script>/.exec(html);
    expect(match?.[1], route).toBeDefined();
    expect(JSON.parse(match?.[1] ?? "{}"), route).toEqual({
      did: expectedDid,
      directory: expectedDirectory,
    });
    expect(html, route).toContain(
      '<script type="application/json" id="boot-assets">{"build":"abc","release":"0123456789abcdef","files":{}}</script>',
    );
    expect(html.indexOf('id="pol-config"'), route).toBeLessThan(html.indexOf("</head>"));
  }

  const crawlerHtml = await text(page("/", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"));
  expect(crawlerHtml).not.toContain('id="pol-config"');
});

test("event details preload the two city modules after the import map without warming them on other routes", async () => {
  const kernel = "/assets/city-kernel-1Abc3_xY.js";
  const shell = "/assets/city-shell-X9s-aBB1.js";
  const files = {
    [kernel]: "a",
    [shell]: "b",
    "/assets/boot-test-12345678.js": "c",
    "https://example.org/assets/city-shell-12345678.js": "d",
  };
  const built = PAGE.replace(
    "</head>",
    `<script type="application/json" id="boot-assets">${JSON.stringify({ files })}</script><script type="importmap">{}</script></head>`,
  );
  await start({ page: BUILT }, built, built.replace("index-AbCdEf12.js", "guest.js"));
  const html = await text(page("/events/open-day-k1a2b3?from=test"));
  expect(html.match(/rel="modulepreload"/g)).toHaveLength(2);
  for (const file of [kernel, shell]) {
    expect(html.indexOf(`<link rel="modulepreload" crossorigin href="${file}">`)).toBeGreaterThan(html.indexOf('type="importmap"'));
  }
  for (const route of [
    "/",
    "/events",
    "/events/new",
    "/events/host-apply",
    "/events/open-day-k1a2b3/upload",
    "/events/open-day-k1a2b3/edit",
    "/archive/e/sample-abcdef1234",
    "/health",
  ]) {
    expect(await text(page(route)), route).not.toContain('rel="modulepreload"');
  }
});

test("a public Archive event sends a scoped guest page without changing crawler, full app or other routes", async () => {
  await start({ page: BUILT }, PAGE, PAGE.replace("index-AbCdEf12.js", "guest.js"));
  const route = "/archive/e/sample-abcdef1234";
  const gallery = {
    event: "host~sample",
    uploadHref: "/events/an-event-sample/upload",
    title: "An event </script><script>untrusted()</script>",
    items: [
      { title: "Photo", href: "/archive/b/picture-abcdef1234", photo: "/.well-known/rasl/photo", preview: "/.well-known/rasl/small" },
    ],
  };
  host?.ctx.on(
    "head/preview",
    async (path) =>
      path === route
        ? {
            title: gallery.title,
            description: "Meetup",
            article: false,
            canonicalPath: route,
            gallery,
          }
        : undefined,
    true,
  );
  const html = await text(page(route));
  expect(html).toContain("guest.js");
  expect(html).toContain('id="pol-config"');
  expect(html).toContain('rel="preload" as="image" href="/.well-known/rasl/small"');
  expect(html).not.toContain("<script>untrusted()");
  expect(JSON.parse(/id="event-gallery">([^<]+)<\/script>/.exec(html)?.[1] ?? "")).toEqual(gallery);
  for (const path of [`${route}?full=1`, "/archive/e/missing", "/archive", "/archive/b/photo"]) {
    const fallback = await text(page(path));
    expect(fallback).toContain("index-AbCdEf12.js");
    expect(fallback).not.toContain("event-gallery");
  }
  const bot = await text(page(route, "Googlebot"));
  expect(bot).not.toContain("guest.js");
  expect(bot).not.toContain("event-gallery");
});

test("event upload links use the independent page, with the runtime city and no indexing", async () => {
  await start({ page: BUILT }, PAGE, PAGE.replace("index-AbCdEf12.js", "guest.js"));
  const previews: string[] = [];
  host?.ctx.on(
    "head/preview",
    async (path) => {
      previews.push(path);
      return undefined;
    },
    true,
  );
  for (const path of ["/events/open-day-k1a2b3/upload?from=qr", "/events/open-day-k1a2b3/upload/"]) {
    const res = await page(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const html = await res.text();
    expect(html).toContain("guest.js");
    expect(html).toContain('id="pol-config"');
  }
  expect(previews).toEqual([]);
  for (const path of ["/", "/events", "/events/open-day-k1a2b3", "/events/open-day-k1a2b3/upload/extra"]) {
    expect(await text(page(path))).toContain("index-AbCdEf12.js");
  }
});
