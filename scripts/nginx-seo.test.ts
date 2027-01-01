import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const CONFIGS = ["deploy/zuchiangmai.com/locations.inc", "deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf"] as const;
const SERVER_CONFIGS = [
  "deploy/zuchiangmai.com/nginx.conf",
  "deploy/zuchiangmai.com/nginx-smoke.conf",
  "deploy/zuchiangmai.com/handles.conf",
  "deploy/polis.exe.xyz/nginx.conf",
  "deploy/polis2.exe.xyz/nginx.conf",
  "deploy/devplc.zuzalu.ink/nginx.conf",
] as const;
const BUILTIN_NGINX_VARS = new Set([
  "args",
  "host",
  "is_args",
  "proxy_add_x_forwarded_for",
  "remote_addr",
  "request_method",
  "request_uri",
  "uri",
]);

type LocationKind = "exact" | "preferential" | "regex" | "named" | "prefix";

interface LocationBlock {
  readonly kind: LocationKind;
  readonly pattern: string;
  readonly body: string;
}

interface NginxStatement {
  readonly header: string;
  readonly blockBody: string | undefined;
}

interface ServerRewrite {
  readonly condition: string;
  readonly status: number;
  readonly target: string;
}

interface ServerBlock {
  readonly serverNames: readonly string[];
  readonly body: string;
  readonly locations: readonly LocationBlock[];
  readonly rewrites: readonly ServerRewrite[];
  readonly declaredVars: ReadonlySet<string>;
}

type ServerEvaluation =
  | { readonly type: "return"; readonly status: number; readonly locationHeader: string }
  | { readonly type: "location"; readonly matchedLocation: LocationBlock | undefined };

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

function unquoteNginxToken(raw: string): string {
  return (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")) ? raw.slice(1, -1) : raw;
}

function stripComments(rawText: string): string {
  return rawText
    .split("\n")
    .map((line) => stripLineComment(line))
    .join("\n");
}

function scanStatements(scope: string): NginxStatement[] {
  const statements: NginxStatement[] = [];
  let tokenStart = 0;
  let quote: '"' | "'" | null = null;
  let i = 0;
  while (i < scope.length) {
    const ch = scope[i];
    if (quote) {
      if (ch === "\\" && i + 1 < scope.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === ";") {
      const header = scope.slice(tokenStart, i).trim();
      if (header.length > 0) {
        statements.push({ header, blockBody: undefined });
      }
      i++;
      tokenStart = i;
      continue;
    }
    if (ch === "{") {
      const header = scope.slice(tokenStart, i).trim();
      const { body, endIndex } = extractBracedBody(scope, i);
      statements.push({ header, blockBody: body });
      i = endIndex;
      tokenStart = i;
      continue;
    }
    i++;
  }
  return statements;
}

function resolveIncludePath(target: string): string {
  const match = /^\/srv\/pol(?:-next|-previous)?\/(.+)$/.exec(target);
  if (!match?.[1]) {
    throw new Error(`Unsupported nginx include target: ${target}`);
  }
  return match[1];
}

function expandIncludes(rawText: string, seen: ReadonlySet<string> = new Set()): string {
  const cleaned = stripComments(rawText);
  return cleaned.replace(/\binclude\s+("[^"]+"|'[^']+'|[^;\s]+)\s*;/g, (_full, rawTarget: string) => {
    const relPath = resolveIncludePath(unquoteNginxToken(rawTarget));
    if (seen.has(relPath)) {
      throw new Error(`Cyclic nginx include: ${relPath}`);
    }
    const nextSeen = new Set(seen);
    nextSeen.add(relPath);
    return expandIncludes(readFileSync(join(ROOT, relPath), "utf8"), nextSeen);
  });
}

function parseLocationsFromScope(scope: string): LocationBlock[] {
  const blocks: LocationBlock[] = [];
  for (const stmt of scanStatements(scope)) {
    if (stmt.blockBody === undefined) continue;
    if (!/^location(?:\s|$)/.test(stmt.header)) continue;
    const match = /^location\s+(?:(=|\^~|~\*?)\s+)?("[^"]+"|'[^']+'|\S+)$/.exec(stmt.header);
    if (!match) {
      throw new Error(`Malformed location header: ${stmt.header}`);
    }
    const modifier = match[1] ?? "";
    const pattern = unquoteNginxToken(match[2] ?? "");
    const kind: LocationKind =
      modifier === "="
        ? "exact"
        : modifier === "^~"
          ? "preferential"
          : modifier.startsWith("~")
            ? "regex"
            : pattern.startsWith("@")
              ? "named"
              : "prefix";
    blocks.push({ kind, pattern, body: stmt.blockBody });
  }
  return blocks;
}

function parseLocations(rawText: string): LocationBlock[] {
  const cleaned = stripComments(rawText);
  const scope = cleaned.includes("server {") ? extractBracedBody(cleaned, cleaned.indexOf("{", cleaned.indexOf("server {"))).body : cleaned;
  return parseLocationsFromScope(scope);
}

function parseServerBlocks(rawText: string): ServerBlock[] {
  const expanded = expandIncludes(rawText);
  const servers: ServerBlock[] = [];
  for (const stmt of scanStatements(expanded)) {
    if (stmt.header !== "server" || stmt.blockBody === undefined) continue;
    const serverNames: string[] = [];
    const rewrites: ServerRewrite[] = [];
    const declaredVars = new Set<string>();
    for (const capture of stmt.blockBody.matchAll(/\(\?<([a-zA-Z_][a-zA-Z0-9_]*)>/g)) {
      if (capture[1]) declaredVars.add(capture[1]);
    }
    for (const setMatch of stmt.blockBody.matchAll(/\bset\s+\$([a-zA-Z_][a-zA-Z0-9_]*)\s+/g)) {
      if (setMatch[1]) declaredVars.add(setMatch[1]);
    }
    for (const inner of scanStatements(stmt.blockBody)) {
      if (inner.blockBody === undefined && /^server_name\s+/.test(inner.header)) {
        const names = inner.header.slice("server_name".length).trim().split(/\s+/).filter(Boolean);
        serverNames.push(...names);
        continue;
      }
      if (inner.blockBody !== undefined && /^if\s*\(/.test(inner.header)) {
        const condMatch = /^if\s*\(\s*(.+?)\s*\)$/.exec(inner.header);
        if (!condMatch?.[1]) {
          throw new Error(`Malformed server if header: ${inner.header}`);
        }
        for (const ifStmt of scanStatements(inner.blockBody)) {
          const retMatch = /^return\s+(\d{3})(?:\s+(.+))?$/.exec(ifStmt.header);
          if (retMatch?.[1]) {
            rewrites.push({
              condition: condMatch[1],
              status: Number(retMatch[1]),
              target: (retMatch[2] ?? "").trim(),
            });
          }
        }
      }
    }
    servers.push({
      serverNames,
      body: stmt.blockBody,
      locations: parseLocationsFromScope(stmt.blockBody),
      rewrites,
      declaredVars,
    });
  }
  return servers;
}

function findDuplicateNonRegexLocations(locations: readonly LocationBlock[]): string[] {
  const seen = new Map<string, LocationBlock>();
  const duplicates: string[] = [];
  for (const block of locations) {
    if (block.kind === "regex") continue;
    const treeNamespace = block.kind === "preferential" ? "prefix" : block.kind;
    const key = `${treeNamespace}:${block.pattern}`;
    if (seen.has(key)) {
      duplicates.push(`${block.kind} ${block.pattern}`);
    } else {
      seen.set(key, block);
    }
  }
  return duplicates;
}

function findUndeclaredVariables(server: ServerBlock): string[] {
  const undeclared = new Set<string>();
  for (const match of server.body.matchAll(/\$([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
    const name = match[1];
    if (!name) continue;
    if (BUILTIN_NGINX_VARS.has(name) || name.startsWith("http_") || server.declaredVars.has(name)) continue;
    undeclared.add(name);
  }
  return [...undeclared].sort();
}

function evaluateServerRequest(
  server: ServerBlock,
  request: { readonly host: string; readonly requestUri: string; readonly forwardedProto?: "http" | "https" },
): ServerEvaluation {
  const qIndex = request.requestUri.indexOf("?");
  const uri = qIndex === -1 ? request.requestUri : request.requestUri.slice(0, qIndex);
  const args = qIndex === -1 ? "" : request.requestUri.slice(qIndex + 1);
  const isArgs = qIndex === -1 ? "" : "?";
  const proto = request.forwardedProto ?? "https";
  const interpolate = (template: string): string =>
    template
      .replaceAll("$host", request.host)
      .replaceAll("$request_uri", request.requestUri)
      .replaceAll("$uri", uri)
      .replaceAll("$is_args", isArgs)
      .replaceAll("$args", args);

  for (const rw of server.rewrites) {
    const protoMatch = /^\$http_x_forwarded_proto\s*=\s*"([^"]*)"$/.exec(rw.condition);
    if (protoMatch) {
      if (proto === protoMatch[1]) {
        return { type: "return", status: rw.status, locationHeader: interpolate(rw.target) };
      }
      continue;
    }
    const uriRegexMatch = /^\$uri\s*~\s*(.+)$/.exec(rw.condition);
    if (uriRegexMatch?.[1]) {
      const pattern = unquoteNginxToken(uriRegexMatch[1].trim());
      if (new RegExp(pattern).test(uri)) {
        return { type: "return", status: rw.status, locationHeader: interpolate(rw.target) };
      }
      continue;
    }
    throw new Error(`Unsupported server-level if condition: ${rw.condition}`);
  }

  const matchedLocation = resolveLocation(server.locations, uri);
  if (matchedLocation) {
    for (const stmt of scanStatements(matchedLocation.body)) {
      if (stmt.blockBody !== undefined) continue;
      const retMatch = /^return\s+(\d{3})(?:\s+(.+))?$/.exec(stmt.header);
      if (retMatch?.[1] && Number(retMatch[1]) >= 300 && Number(retMatch[1]) < 400) {
        return {
          type: "return",
          status: Number(retMatch[1]),
          locationHeader: interpolate((retMatch[2] ?? "").trim()),
        };
      }
    }
  }
  return { type: "location", matchedLocation };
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
    if (uri.startsWith("/assets/plugins/")) {
      expect(route?.body, uri).toContain("root /srv/pol-plugins/store;");
      expect(route?.body, uri).toContain("try_files $uri @release_plugin_asset;");
      const releasePlugin = blocks.find((block) => block.pattern === "@release_plugin_asset");
      expect(releasePlugin?.body).toContain(path.endsWith(".inc") ? "try_files $uri @previous_asset;" : "try_files $uri @asset_missing;");
    } else {
      expect(route?.body, uri).toContain(path.endsWith(".inc") ? "try_files $uri @previous_asset;" : "try_files $uri @asset_missing;");
    }
  }
  const pluginIndex = resolveLocation(blocks, "/plugins/index.json");
  expect(pluginIndex?.kind, path).toBe("exact");
  expect(pluginIndex?.body, path).toContain("rewrite ^ /.well-known/pol-head/plugins? break;");
  expect(pluginIndex?.body, path).toContain("error_page 400 403 404 405 429 500 502 503 504 = @plugins_as_built;");
  const pluginsFallback = blocks.find((block) => block.pattern === "@plugins_as_built");
  expect(pluginsFallback?.body, path).toContain("try_files /plugins/index.json =404;");
});

test.each(CONFIGS)("%s serves event upload links without sending them through the city page fallback", (path) => {
  const blocks = parseLocations(readFileSync(join(ROOT, path), "utf8"));
  for (const uri of ["/events/sample-event_k1/upload", "/events/k1/upload/"]) {
    const route = resolveLocation(blocks, uri);
    expect(route?.body, uri).toContain("try_files /event-upload.html =503;");
    expect(route?.body, uri).not.toMatch(/proxy_pass|\/index\.html|@page_as_built/);
    expect(route?.body, uri).toContain('add_header Cache-Control "no-cache" always;');
    expect(route?.body, uri).toContain('add_header X-Robots-Tag "noindex" always;');
    expect(route?.body, uri).toContain("add_header Content-Security-Policy \"frame-ancestors 'none'\" always;");
    expect(route?.body, uri).toContain('add_header X-Frame-Options "DENY" always;');
  }
  for (const uri of ["/events/sample", "/events/sample/upload/extra", "/events/not.a.slug/upload", "/archive/sample/upload"]) {
    expect(resolveLocation(blocks, uri)?.pattern, uri).toBe("/");
  }
  expect(resolveLocation(blocks, "/.well-known/zu-svc/eventinbox/resolve")?.body).toContain("proxy_pass");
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

test("handles.conf retires test.__DOMAIN__ with 410 Gone and noindex instead of redirecting to /@test", () => {
  const conf = readFileSync(join(ROOT, "deploy/zuchiangmai.com/handles.conf"), "utf8");
  const retiredAt = conf.indexOf("server_name test.__DOMAIN__;");
  expect(retiredAt).toBeGreaterThan(0);
  const retired = conf.slice(retiredAt);
  expect(retired).toContain("return 410;");
  expect(retired).toContain('add_header X-Robots-Tag "noindex" always;');
  expect(retired).not.toMatch(/return\s+301/);
  expect(retired).not.toContain("/@test");
  expect(conf).toContain("server_name ~^(?<pol_name>[a-z0-9]([a-z0-9-]*[a-z0-9])?)\\.__DOMAIN_RE__$;");
});

test("top-level machine files and /.well-known/agent.json route to pol-head and fall back to @missing 404 across all nginx configs", () => {
  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const blocks = parseLocations(text);
    const expectedProxy = path.endsWith(".inc") ? "proxy_pass http://127.0.0.1:$pol_host_port;" : "proxy_pass http://127.0.0.1:4100;";

    const missing = blocks.find((b) => b.kind === "named" && b.pattern === "@missing");
    expect(missing?.body, path).toContain("return 404;");

    for (const uri of ["/robots.txt", "/llms.txt", "/llms-full.txt", "/feed.xml", "/feed.json"]) {
      const matched = resolveLocation(blocks, uri);
      expect(matched?.kind, `${path} ${uri}`).toBe("regex");
      expect(matched?.body, `${path} ${uri}`).toContain("rewrite ^/(.*)$ /.well-known/pol-head/$1? break;");
      expect(matched?.body, `${path} ${uri}`).toContain(expectedProxy);
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_intercept_errors on;");
      expect(matched?.body, `${path} ${uri}`).toContain("error_page 404 500 502 503 504 = @missing;");
      expect(matched?.body, `${path} ${uri}`).not.toContain("@page_as_built");
    }

    const sitemapUnavailable = blocks.find((b) => b.kind === "named" && b.pattern === "@sitemap_unavailable");
    expect(sitemapUnavailable?.body, path).toContain("return 503;");
    expect(sitemapUnavailable?.body, path).toContain("Retry-After 30");

    for (const uri of [
      "/sitemap.xml",
      "/sitemap-pages.xml",
      "/sitemap-events.xml",
      "/sitemap-archive.xml",
      "/sitemap-gardens.xml",
      "/sitemap-garden-posts.xml",
      "/sitemap-garden-posts-1.xml",
    ]) {
      const matched = resolveLocation(blocks, uri);
      expect(matched?.kind, `${path} ${uri}`).toBe("regex");
      expect(matched?.pattern, `${path} ${uri}`).toBe("^/sitemap(?:-[a-z0-9-]+)?\\.xml$");
      expect(matched?.body, `${path} ${uri}`).toContain("rewrite ^/(.*)$ /.well-known/pol-head/$1? break;");
      expect(matched?.body, `${path} ${uri}`).toContain(expectedProxy);
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_connect_timeout 1s;");
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_send_timeout 15s;");
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_read_timeout 15s;");
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_intercept_errors on;");
      expect(matched?.body, `${path} ${uri}`).toContain("error_page 404 = @missing;");
      expect(matched?.body, `${path} ${uri}`).toContain("error_page 500 502 503 504 = @sitemap_unavailable;");
      expect(matched?.body, `${path} ${uri}`).not.toContain("error_page 404 500 502 503 504 = @missing;");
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

test("personal /@* static sites proxy directly to pol-garden/site with @missing 404 while city Markdown twins and SPA routes stay intact", () => {
  const personalStaticRoutes = [
    "/@logan",
    "/@logan/walking-home",
    "/@logan/tag/essays",
    "/@logan/page/2",
    "/@logan.md",
    "/@logan/walking-home.md",
    "/@logan/llms.txt",
    "/@logan/llms-full.txt",
    "/@logan/feed.xml",
    "/@logan/feed.json",
    "/@logan/sitemap.xml",
    "/@logan/_og/home-0123456789abcdef.png",
    "/@logan/podcast/feed.xml",
  ];
  const cityMarkdownRoutes = [
    "/archive/b/gene-therapy-d81694b554.md",
    "/events/night-market-kxoqs5b.md",
    "/plaza/work/city-notes-123.md",
    "/events.md",
    "/archive.md",
    "/index.md",
  ];
  const spaRoutes = [
    "/archive/b/d81694b554",
    "/events/night-market-kxoqs5b",
    "/plaza/work/city-notes-123",
    "/passport/claim/@logan",
    "/settings",
    "/",
  ];

  for (const path of CONFIGS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const blocks = parseLocations(text);
    const expectedProxy = path.endsWith(".inc") ? "proxy_pass http://127.0.0.1:$pol_host_port;" : "proxy_pass http://127.0.0.1:4100;";

    for (const uri of personalStaticRoutes) {
      const matched = resolveLocation(blocks, uri);
      expect(matched?.kind, `${path} ${uri}`).toBe("preferential");
      expect(matched?.pattern, `${path} ${uri}`).toBe("/@");
      expect(matched?.body, `${path} ${uri}`).toContain("rewrite ^/@(.*)$ /.well-known/pol-garden/site/$1 break;");
      expect(matched?.body, `${path} ${uri}`).toContain(expectedProxy);
      expect(matched?.body, `${path} ${uri}`).toContain("proxy_intercept_errors on;");
      expect(matched?.body, `${path} ${uri}`).toContain("error_page 404 500 502 503 504 = @missing;");
      expect(matched?.body, `${path} ${uri}`).not.toContain("@page_as_built");
      expect(matched?.body, `${path} ${uri}`).not.toContain("return 503;");
    }

    for (const uri of cityMarkdownRoutes) {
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

test("every expanded server block across all deploy nginx configs has zero duplicate non-regex locations and zero undeclared variables", () => {
  for (const path of SERVER_CONFIGS) {
    const servers = parseServerBlocks(readFileSync(join(ROOT, path), "utf8"));
    expect(servers.length, path).toBeGreaterThan(0);
    servers.forEach((server, index) => {
      const label = `${path} server[${index}] (${server.serverNames.join(" ") || "default"})`;
      expect(findDuplicateNonRegexLocations(server.locations), label).toEqual([]);
      expect(findUndeclaredVariables(server), label).toEqual([]);
    });
  }
});

test("zuchiangmai.com primary and smoke servers proxy /@* to pol-garden while alias server (_) redirects /@* with 301", () => {
  const prodServers = parseServerBlocks(readFileSync(join(ROOT, "deploy/zuchiangmai.com/nginx.conf"), "utf8"));
  expect(prodServers).toHaveLength(2);
  const [primaryServer, aliasServer] = prodServers;
  expect(primaryServer?.serverNames).toEqual(["zuchiangmai.com", "127.0.0.1", "localhost"]);
  expect(aliasServer?.serverNames).toEqual(["_"]);

  const smokeServers = parseServerBlocks(readFileSync(join(ROOT, "deploy/zuchiangmai.com/nginx-smoke.conf"), "utf8"));
  expect(smokeServers).toHaveLength(1);
  const [smokeServer] = smokeServers;

  const gardenRequests = [
    "/@",
    "/@logan",
    "/@logan/walking-home",
    "/@logan/walking-home?lang=zh&ref=rss",
    "/@logan.md",
    "/@logan/llms.txt",
  ];

  for (const requestUri of gardenRequests) {
    for (const [label, server] of [
      ["primary", primaryServer],
      ["smoke", smokeServer],
    ] as const) {
      expect(server, label).toBeDefined();
      if (!server) continue;
      const res = evaluateServerRequest(server, { host: "zuchiangmai.com", requestUri });
      expect(res.type, `${label} ${requestUri}`).toBe("location");
      if (res.type === "location") {
        expect(res.matchedLocation?.kind, `${label} ${requestUri}`).toBe("preferential");
        expect(res.matchedLocation?.pattern, `${label} ${requestUri}`).toBe("/@");
        expect(res.matchedLocation?.body, `${label} ${requestUri}`).toContain("rewrite ^/@(.*)$ /.well-known/pol-garden/site/$1 break;");
        expect(res.matchedLocation?.body, `${label} ${requestUri}`).toContain("proxy_pass http://127.0.0.1:$pol_host_port;");
      }
    }

    expect(aliasServer).toBeDefined();
    if (aliasServer) {
      const aliasHttps = evaluateServerRequest(aliasServer, { host: "pol.4seas.xyz", requestUri });
      expect(aliasHttps, `alias https ${requestUri}`).toEqual({
        type: "return",
        status: 301,
        locationHeader: `https://zuchiangmai.com${requestUri}`,
      });
      const aliasHttp = evaluateServerRequest(aliasServer, { host: "sibian-os.exe.xyz", requestUri, forwardedProto: "http" });
      expect(aliasHttp, `alias http ${requestUri}`).toEqual({
        type: "return",
        status: 301,
        locationHeader: `https://zuchiangmai.com${requestUri}`,
      });
    }
  }

  for (const nonGardenUri of ["/", "/settings", "/passport/claim/@logan", "/.well-known/zu-svc"]) {
    expect(aliasServer).toBeDefined();
    if (!aliasServer) continue;
    const res = evaluateServerRequest(aliasServer, { host: "sibian-os.exe.xyz", requestUri: nonGardenUri });
    expect(res.type, `alias non-garden ${nonGardenUri}`).toBe("location");
    if (res.type === "location") {
      expect(res.matchedLocation?.pattern, `alias non-garden ${nonGardenUri}`).toBe(
        nonGardenUri.startsWith("/.well-known/") ? "/.well-known/" : "/",
      );
    }
  }
});
