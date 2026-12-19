import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

async function start(head: { page?: string; noindex?: boolean }, page: string | undefined = PAGE): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-city-head-"));
  if (page !== undefined) writeFileSync(join(dir, "index.html"), page);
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
  expect(first.headers.get("vary")).toBe("User-Agent");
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
  const robotsLines = [
    "User-agent: *",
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
  expect(await text(fetch(`${origin}/.well-known/pol-head/sitemap.xml`))).toContain("<loc>https://city.test/</loc>");
  expect(await text(fetch(`${origin}/.well-known/pol-head/robots.txt`))).toBe(`${robotsLines}\n\nSitemap: https://city.test/sitemap.xml\n`);

  await card({ name: "Zu & Co", about: "A city <here>.", listed: false });
  const hidden = await page();
  expect(hidden.headers.get("x-robots-tag")).toBe("noindex");
  expect(await hidden.text()).toContain('<meta name="robots" content="noindex">');
  const sitemap = await fetch(`${origin}/.well-known/pol-head/sitemap.xml`);
  expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  expect(await sitemap.text()).not.toContain("<url>");
  expect(await text(fetch(`${origin}/.well-known/pol-head/robots.txt`))).toBe(`${robotsLines}\n`);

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
    id: "/",
    start_url: "/",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  writeFileSync(join(dir, "manifest.webmanifest"), JSON.stringify(manifest));
  expect((await asset("favicon.ico")).status).toBe(404);
  await card({ name: "Zuzalu", logo: square("#00796b") });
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
  const manifestRes = await asset("manifest.webmanifest");
  expect(manifestRes.headers.get("content-type")).toContain("application/manifest+json");
  expect(manifestRes.headers.get("cache-control")).toBe("no-cache");
  const manifestHash = createHash("sha256")
    .update(await manifestRes.clone().text())
    .digest("hex")
    .slice(0, 16);
  expect(manifestRes.headers.get("etag")).toBe(`"${manifestHash}"`);
  expect(await manifestRes.json()).toEqual({ ...manifest, icons: manifest.icons.map((i) => ({ ...i, src: url(i.src) })) });
  expect(await text(page("/archive"))).toContain(`href="${url("/icon-180.png")}"`);
  await card({ name: "Zuzalu", logo: square("#852e17", "jpeg") });
  const next = await asset("favicon.ico", { headers: { "if-none-match": etag } });
  expect(next.status).toBe(200);
  expect(next.headers.get("etag")).not.toBe(etag);
  expect((await asset(url("icon-192.png"))).headers.get("cache-control")).toBe("no-cache");
  expect(await text(asset("manifest.webmanifest"))).not.toContain(version);
  expect(await text(page())).not.toContain(version);
  await card({ name: "Zuzalu" });
  for (const file of ["icon-192.png", "manifest.webmanifest", "favicon.ico"]) expect((await asset(file)).status).toBe(404);
  expect(await text(page())).toContain('href="/icon-180.png"');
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
  expect(await titleOf("/")).toBe("测试城 · 一座做东西的城");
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
  for (const denied of ["/", "/login", "/health-desk", "/@logan", "/health/../login", "/health/%2e%2e/login"]) {
    const res = await page(denied);
    expect(res.status, denied).toBe(200);
    expect(res.headers.get("content-security-policy"), denied).toBe("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options"), denied).toBe("DENY");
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
    "Mozilla/5.0 Reflectionbot/1.0 (+https://reflection.ai/bot) Chrome/159",
    "Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)",
    "Twitterbot/1.0",
  ]) {
    const res = await page("/", botUa);
    expect(res.status, botUa).toBe(200);
    expect(res.headers.get("vary"), botUa).toBe("User-Agent");
    const html = await res.text();
    expect(html, botUa).toContain("<title>ZuChiangMai · Zuzalu hub</title>");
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
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 MicroMessenger/8.0.50",
  ]) {
    const res = await page("/", shellUa);
    expect(res.headers.get("vary"), shellUa).toBe("User-Agent");
    const html = await res.text();
    expect(html, shellUa).toContain('<script type="module" crossorigin src="/assets/index-AbCdEf12.js"></script>');
    expect(html, shellUa).toContain('<main id="app"></main>');
  }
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

  const homeRes = await page("/");
  expect(homeRes.status).toBe(200);
  expect(homeRes.headers.get("x-robots-tag")).toBeNull();
  const homeHtml = await homeRes.text();
  expect(homeHtml).toContain("<title>Harbor · Open port</title>");
  expect(homeHtml).toContain('<meta property="og:type" content="website">');
  expect(homeHtml).toContain('<link rel="canonical" href="https://city.test/">');
  expect(homeHtml).toContain('<article data-pol-ssr="1"><h1>Harbor</h1></article>');

  const smokeRes = await page("/@smoke-check");
  expect(smokeRes.status).toBe(200);
  expect(smokeRes.headers.get("x-robots-tag")).toBe("noindex");
  const smokeHtml = await smokeRes.text();
  expect(smokeHtml).toContain("<title>Harbor</title>");
  expect(smokeHtml).toContain('<meta property="og:type" content="website">');
  expect(smokeHtml).toContain('<meta name="robots" content="noindex">');
  expect(smokeHtml).not.toContain('<link rel="canonical"');
  expect(smokeHtml).toMatch(/<link rel="icon" href="\/\.well-known\/pol-head\/logo\?v=[0-9a-f]{16}" type="image\/png" \/>/);

  for (const missing of [
    "/events/no-such-talk",
    "/archive/b/no-such-work",
    "/archive/e/no-such",
    "/archive/c/no-such",
    "/plaza/work/no-such",
  ]) {
    const res = await page(missing);
    expect(res.headers.get("x-robots-tag"), missing).toBe("noindex");
    expect(await res.text(), missing).toContain('<meta name="robots" content="noindex">');
  }
  const eventNewRes = await page("/events/new");
  expect(eventNewRes.headers.get("x-robots-tag")).toBeNull();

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

  const sitemapRes = await fetch(`${origin}/.well-known/pol-head/sitemap.xml`);
  const sitemapText = await sitemapRes.text();
  expect(sitemapText).toContain("<loc>https://city.test/</loc><lastmod>2026-06-01T00:00:00.000Z</lastmod>");
  expect(sitemapText).toContain("<loc>https://city.test/events</loc><lastmod>2026-06-02T00:00:00.000Z</lastmod>");
  expect(sitemapText).toContain("<loc>https://city.test/archive/b/work-1</loc>");
  expect(sitemapText).toContain("<loc>https://city.test/archive/b/work-1?article=zh-Hans</loc>");

  await card({ name: "Harbor", listed: false });
  expect(await text(fetch(`${origin}/.well-known/pol-head/sitemap.xml`))).not.toContain("<url>");
});
