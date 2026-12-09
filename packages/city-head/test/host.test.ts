import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, audit, boot, type Layer, REQUIRED } from "@pol/boot";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/host/cities";
import { profiles } from "@pol/profiles";
import { afterEach, expect, test } from "vitest";

const PAGE = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>城</title>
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

const page = (path = "/") => fetch(`${origin}/.well-known/pol-head/page`, { headers: { "x-original-uri": path } });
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
  expect(await text(fetch(`${origin}/.well-known/pol-head/sitemap.xml`))).toContain("<loc>https://city.test/</loc>");
  expect(await text(fetch(`${origin}/.well-known/pol-head/robots.txt`))).toBe(
    "User-agent: *\nAllow: /\n\nSitemap: https://city.test/sitemap.xml\n",
  );

  await card({ name: "Zu & Co", about: "A city <here>.", listed: false });
  const hidden = await page();
  expect(hidden.headers.get("x-robots-tag")).toBe("noindex");
  expect(await hidden.text()).toContain('<meta name="robots" content="noindex">');
  const sitemap = await fetch(`${origin}/.well-known/pol-head/sitemap.xml`);
  expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  expect(await sitemap.text()).not.toContain("<url>");
  expect(await text(fetch(`${origin}/.well-known/pol-head/robots.txt`))).toBe("User-agent: *\nAllow: /\n");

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
