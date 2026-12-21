import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const CONFIGS = ["deploy/zuchiangmai.com/locations.inc", "deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf"] as const;

type LocationKind = "exact" | "preferential" | "regex" | "named" | "prefix";

interface LocationBlock {
  readonly kind: LocationKind;
  readonly pattern: string;
  readonly body: string;
}

function stripLineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && i + 1 < line.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function extractBracedBody(text: string, openBraceIndex: number): { readonly body: string; readonly endIndex: number } {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let inComment = false;
  for (let i = openBraceIndex; i < text.length; i++) {
    const ch = text[i];
    if (inComment) {
      if (ch === "\n") inComment = false;
      continue;
    }
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "#") {
      inComment = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return { body: text.slice(openBraceIndex + 1, i), endIndex: i + 1 };
      }
    }
  }
  throw new Error(`Unclosed brace starting at ${openBraceIndex}`);
}

function parseLocations(rawText: string): LocationBlock[] {
  const cleaned = rawText
    .split("\n")
    .map((line) => stripLineComment(line))
    .join("\n");
  const scope = cleaned.includes("server {") ? extractBracedBody(cleaned, cleaned.indexOf("{", cleaned.indexOf("server {"))).body : cleaned;

  const blocks: LocationBlock[] = [];
  const headerRe = /\blocation\s+(?:(=|\^~|~)\s+)?("[^"]+"|'[^']+'|\S+)\s*\{/g;
  let cursor = 0;
  while (cursor < scope.length) {
    headerRe.lastIndex = cursor;
    const match = headerRe.exec(scope);
    if (!match) break;
    const modifier = match[1] ?? "";
    const rawPattern = match[2] ?? "";
    const pattern =
      (rawPattern.startsWith('"') && rawPattern.endsWith('"')) || (rawPattern.startsWith("'") && rawPattern.endsWith("'"))
        ? rawPattern.slice(1, -1)
        : rawPattern;
    const braceIdx = match.index + match[0].length - 1;
    const { body, endIndex } = extractBracedBody(scope, braceIdx);
    const kind: LocationKind =
      modifier === "="
        ? "exact"
        : modifier === "^~"
          ? "preferential"
          : modifier === "~"
            ? "regex"
            : pattern.startsWith("@")
              ? "named"
              : "prefix";
    blocks.push({ kind, pattern, body });
    cursor = endIndex;
  }
  return blocks;
}

function resolveLocation(blocks: readonly LocationBlock[], uri: string): LocationBlock | undefined {
  for (const block of blocks) {
    if (block.kind === "exact" && block.pattern === uri) return block;
  }
  let longestPrefix: LocationBlock | undefined;
  for (const block of blocks) {
    if ((block.kind === "prefix" || block.kind === "preferential") && uri.startsWith(block.pattern)) {
      if (!longestPrefix || block.pattern.length > longestPrefix.pattern.length) {
        longestPrefix = block;
      }
    }
  }
  if (longestPrefix?.kind === "preferential") return longestPrefix;
  for (const block of blocks) {
    if (block.kind === "regex" && new RegExp(block.pattern).test(uri)) return block;
  }
  return longestPrefix;
}

function simulateHandleRedirect(blocks: readonly LocationBlock[], domain: string, handle: string, requestUri: string): string {
  const qIndex = requestUri.indexOf("?");
  const uri = qIndex === -1 ? requestUri : requestUri.slice(0, qIndex);
  const args = qIndex === -1 ? "" : requestUri.slice(qIndex + 1);
  const isArgs = qIndex === -1 ? "" : "?";
  const matched = resolveLocation(blocks, uri);
  expect(matched).toBeDefined();
  const ret = /\breturn\s+301\s+([^;]+);/.exec(matched?.body ?? "");
  expect(ret).not.toBeNull();
  return (ret?.[1] ?? "")
    .replaceAll("__DOMAIN__", domain)
    .replaceAll("$pol_name", handle)
    .replaceAll("$request_uri", requestUri)
    .replaceAll("$is_args", isArgs)
    .replaceAll("$args", args);
}

test.each(CONFIGS)("release metadata and missing chunks never fall through to the SPA or cache a miss in %s", (path) => {
  const blocks = parseLocations(readFileSync(join(ROOT, path), "utf8"));
  const missing = blocks.find((block) => block.pattern === "@asset_missing");
  expect(missing?.body).toContain('add_header Cache-Control "no-store" always;');
  expect(missing?.body).toContain("types {}");
  expect(missing?.body).toContain("default_type text/plain;");
  expect(missing?.body).toContain("return 404 ");
  const manifest = resolveLocation(blocks, "/release-assets.json");
  expect(manifest?.kind).toBe("exact");
  expect(manifest?.body).toContain("try_files $uri @asset_missing;");
  expect(manifest?.body).toContain('add_header Cache-Control "no-store" always;');
  for (const uri of ["/assets/routes/client.js", "/assets/routes/old-12345678.html", "/assets/other/client-12345678.js"]) {
    expect(resolveLocation(blocks, uri)?.body, uri).toContain("try_files $uri @asset_missing;");
  }
  for (const uri of [
    "/assets/index-Abcd__0Z.js",
    "/assets/routes/tag-input-B2brpFN0.js",
    "/assets/routes/tag-input-DCe0B-x9.css",
    "/assets/plugins/0123456789abcdef01234567/@pol-view/events/client.manage.17.js",
    "/assets/plugins/0123456789abcdef01234567/@pol-market/events/client.js",
  ]) {
    const route = resolveLocation(blocks, uri);
    expect(route?.body, uri).toContain('add_header Cache-Control "public, max-age=31536000, immutable";');
    expect(route?.body, uri).toContain(path.endsWith(".inc") ? "try_files $uri @previous_asset;" : "try_files $uri @asset_missing;");
  }
});

test("only the production server may read the previously active site's hashed assets on rollback", () => {
  const blocks = parseLocations(readFileSync(join(ROOT, "deploy/zuchiangmai.com/locations.inc"), "utf8"));
  const previous = blocks.find((block) => block.pattern === "@previous_asset");
  expect(previous?.body).toContain("if ($pol_release != /srv/pol)");
  expect(previous?.body).toContain("root /srv/pol-previous/site;");
  expect(previous?.body).toContain("try_files $uri @asset_missing;");
  expect(previous?.body).toContain('add_header Cache-Control "public, max-age=31536000, immutable";');
});

test("handles.conf uses permanent 301 redirects, drops trailing slash on root, and preserves deep paths and queries", () => {
  const conf = readFileSync(join(ROOT, "deploy/zuchiangmai.com/handles.conf"), "utf8");
  expect(conf).not.toMatch(/\breturn\s+302\b/);

  const wwwSplit = conf.indexOf("server_name www.__DOMAIN__;");
  expect(wwwSplit).toBeGreaterThan(0);
  const handleServer = conf.slice(0, conf.lastIndexOf("server {", wwwSplit));
  const blocks = parseLocations(handleServer);

  const zuDid = resolveLocation(blocks, "/.well-known/zu-did");
  expect(zuDid?.kind).toBe("exact");
  expect(zuDid?.body).toContain("proxy_pass http://127.0.0.1:4100;");

  expect(simulateHandleRedirect(blocks, "zuchiangmai.com", "logan", "/")).toBe("https://zuchiangmai.com/@logan");
  expect(simulateHandleRedirect(blocks, "zuchiangmai.com", "logan", "/?lang=zh")).toBe("https://zuchiangmai.com/@logan?lang=zh");
  expect(simulateHandleRedirect(blocks, "zuchiangmai.com", "logan", "/works")).toBe("https://zuchiangmai.com/@logan/works");
  expect(simulateHandleRedirect(blocks, "zuchiangmai.com", "logan", "/works?tag=essay")).toBe(
    "https://zuchiangmai.com/@logan/works?tag=essay",
  );
  expect(simulateHandleRedirect(blocks, "zuchiangmai.com", "logan", "/llms.txt")).toBe("https://zuchiangmai.com/@logan/llms.txt");
});

test("top-level machine files and /.well-known/agent.json route to pol-head and fall back to @missing 404 across all nginx configs", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const blocks = parseLocations(text);
    const expectedProxy = path.endsWith(".inc") ? "proxy_pass http://127.0.0.1:$pol_host_port;" : "proxy_pass http://127.0.0.1:4100;";

    const missing = blocks.find((b) => b.kind === "named" && b.pattern === "@missing");
    expect(missing?.body, path).toContain("return 404;");

    for (const uri of ["/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt", "/feed.xml", "/feed.json"]) {
      const matched = resolveLocation(blocks, uri);
      expect(matched?.kind, `${path} ${uri}`).toBe("regex");
      expect(matched?.body, `${path} ${uri}`).toContain("rewrite ^/(.*)$ /.well-known/pol-head/$1? break;");
      expect(matched?.body, `${path} ${uri}`).toContain(expectedProxy);
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_intercept_errors on;");
      expect(matched?.body, `${path} ${uri}`).toContain("error_page 404 500 502 503 504 = @missing;");
      expect(matched?.body, `${path} ${uri}`).not.toContain("@page_as_built");
    }

    const agent = resolveLocation(blocks, "/.well-known/agent.json");
    expect(agent?.kind, path).toBe("exact");
    expect(agent?.body, path).toContain("rewrite ^ /.well-known/pol-head/agent.json? break;");
    expect(agent?.body, path).toContain(expectedProxy);
    expect(agent?.body, path).toContain("proxy_connect_timeout 1s;");
    expect(agent?.body, path).toContain("proxy_send_timeout 3s;");
    expect(agent?.body, path).toContain("proxy_read_timeout 3s;");
    expect(agent?.body, path).toContain("proxy_intercept_errors on;");
    expect(agent?.body, path).toContain("error_page 404 500 502 503 504 = @missing;");
    expect(agent?.body, path).not.toContain("@page_as_built");

    const zuSvc = resolveLocation(blocks, "/.well-known/zu-svc");
    expect(zuSvc?.kind, path).toBe("prefix");
    expect(zuSvc?.pattern, path).toBe("/.well-known/");
  }
});

test("creator machine files and Markdown twins route to pol-head/page with @missing 404 while preserving V0.2 podcasts and SPA routes", () => {
  const machineAndMarkdownRoutes = [
    "/@logan/llms.txt",
    "/@logan/feed.xml",
    "/@logan/feed.json",
    "/archive/b/gene-therapy-d81694b554.md",
    "/events/night-market-kxoqs5b.md",
    "/@logan.md",
    "/@logan/works.md",
    "/@logan/works/essay-1.md",
    "/plaza/work/city-notes-123.md",
    "/events.md",
    "/archive.md",
    "/index.md",
  ];
  const spaRoutes = [
    "/archive/b/d81694b554",
    "/@logan",
    "/@logan/works",
    "/events/night-market-kxoqs5b",
    "/plaza/work/city-notes-123",
    "/settings",
    "/",
  ];

  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const blocks = parseLocations(text);
    const expectedProxy = path.endsWith(".inc") ? "proxy_pass http://127.0.0.1:$pol_host_port;" : "proxy_pass http://127.0.0.1:4100;";

    for (const uri of machineAndMarkdownRoutes) {
      const matched = resolveLocation(blocks, uri);
      expect(matched?.kind, `${path} ${uri}`).toBe("regex");
      expect(matched?.body, `${path} ${uri}`).toContain("rewrite ^ /.well-known/pol-head/page? break;");
      expect(matched?.body, `${path} ${uri}`).toContain(expectedProxy);
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_set_header Host $host;");
      expect(matched?.body, `${path} ${uri}`).toContain('proxy_set_header Connection "";');
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_set_header X-Original-URI $request_uri;");
      if (path.endsWith(".inc")) {
        expect(matched?.body, `${path} ${uri}`).toContain("proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;");
      }
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_intercept_errors on;");
      expect(matched?.body, `${path} ${uri}`).toContain("error_page 404 500 502 503 504 = @missing;");
      expect(matched?.body, `${path} ${uri}`).not.toContain("@page_as_built");
    }

    const v02Podcast = resolveLocation(blocks, "/@logan/podcast/feed.xml");
    if (path.endsWith(".inc")) {
      expect(v02Podcast?.kind, path).toBe("regex");
      expect(v02Podcast?.body, path).toContain("Retry-After 86400");
      expect(v02Podcast?.body, path).toContain("return 503;");
    } else {
      expect(v02Podcast?.kind, path).toBe("prefix");
      expect(v02Podcast?.pattern, path).toBe("/");
    }

    for (const scopedFeedRequest of ["/@lin/feed.xml?scope=articles", "/@lin/feed.json?scope=articles"]) {
      const q = scopedFeedRequest.indexOf("?");
      const uriOnly = scopedFeedRequest.slice(0, q);
      const matched = resolveLocation(blocks, uriOnly);
      expect(matched?.kind, `${path} ${scopedFeedRequest}`).toBe("regex");
      expect(matched?.body, `${path} ${scopedFeedRequest}`).toContain("rewrite ^ /.well-known/pol-head/page? break;");
      expect(matched?.body, `${path} ${scopedFeedRequest}`).toContain("proxy_set_header X-Original-URI $request_uri;");
      expect(matched?.body, `${path} ${scopedFeedRequest}`).not.toContain("return 503;");
    }

    const nestedArticlesFeedXml = resolveLocation(blocks, "/@lin/articles/feed.xml");
    if (path.endsWith(".inc")) {
      expect(nestedArticlesFeedXml?.kind, path).toBe("regex");
      expect(nestedArticlesFeedXml?.body, path).toContain("Retry-After 86400");
      expect(nestedArticlesFeedXml?.body, path).toContain("return 503;");
    }

    for (const uri of spaRoutes) {
      const matched = resolveLocation(blocks, uri);
      expect(matched?.kind, `${path} ${uri}`).toBe("prefix");
      expect(matched?.pattern, `${path} ${uri}`).toBe("/");
      expect(matched?.body, `${path} ${uri}`).toContain("try_files $uri $uri/ /index.html;");
    }

    const indexHtml = resolveLocation(blocks, "/index.html");
    expect(indexHtml?.kind, path).toBe("exact");
    expect(indexHtml?.body, path).toContain("error_page 400 403 405 429 500 502 503 504 = @page_as_built;");
    expect(indexHtml?.body, path).not.toMatch(/\berror_page\b[^;]*\b404\b/);
  }
});
