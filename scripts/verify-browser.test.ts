import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { compose } from "@pol/boot";
import { profiles } from "@pol/profiles";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildChromeArgs,
  buildVerifyDevPatchLayer,
  type CdpAxNode,
  type CdpMessage,
  CdpPipe,
  findChromeBinary,
  formatAriaSnapshot,
  handlePwaRequest,
  matchesAriaLines,
  mimeTypeForPath,
  missingFirstVisitFiles,
  parseVerifyBrowserArgs,
} from "./verify-browser.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("verify-browser CLI options and dev patch composition", () => {
  it("parses default PWA mode options and mode-dependent offline reload defaults", () => {
    expect(parseVerifyBrowserArgs([])).toEqual({
      mode: "pwa",
      url: undefined,
      chrome: undefined,
      offlineReload: true,
      screenshotDir: undefined,
      ariaOut: undefined,
      ariaExpect: undefined,
      timeoutMs: 30_000,
    });

    expect(parseVerifyBrowserArgs(["--mode", "dev"])).toEqual({
      mode: "dev",
      url: undefined,
      chrome: undefined,
      offlineReload: false,
      screenshotDir: undefined,
      ariaOut: undefined,
      ariaExpect: undefined,
      timeoutMs: 30_000,
    });

    expect(parseVerifyBrowserArgs(["--offline-reload", "--mode", "dev"])).toMatchObject({
      mode: "dev",
      offlineReload: true,
    });

    expect(
      parseVerifyBrowserArgs([
        "--mode",
        "pwa",
        "--no-offline-reload",
        "--url",
        "http://127.0.0.1:4102",
        "--chrome",
        "/opt/chromium/chrome",
        "--screenshot-dir",
        "/tmp/pol-shots",
        "--aria-out",
        "/tmp/pol-aria.yaml",
        "--aria-expect",
        "/tmp/pol-expect.yaml",
        "--timeout-ms",
        "45000",
      ]),
    ).toEqual({
      mode: "pwa",
      url: "http://127.0.0.1:4102",
      chrome: "/opt/chromium/chrome",
      offlineReload: false,
      screenshotDir: "/tmp/pol-shots",
      ariaOut: "/tmp/pol-aria.yaml",
      ariaExpect: "/tmp/pol-expect.yaml",
      timeoutMs: 45_000,
    });
  });

  it("rejects invalid CLI flags and malformed values", () => {
    expect(() => parseVerifyBrowserArgs(["--mode", "invalid"])).toThrow(/Invalid --mode/);
    expect(() => parseVerifyBrowserArgs(["--url", "ftp://127.0.0.1"])).toThrow(/Invalid --url/);
    expect(() => parseVerifyBrowserArgs(["--timeout-ms", "0"])).toThrow(/Invalid --timeout-ms/);
    expect(() => parseVerifyBrowserArgs(["--chrome"])).toThrow(/Missing value for --chrome/);
    expect(() => parseVerifyBrowserArgs(["--bogus"])).toThrow(/Unknown argument "--bogus"/);
  });

  it("composes dev profile patches on 127.0.0.1 Secure Context origin with zero warnings", () => {
    const patch = buildVerifyDevPatchLayer("/tmp/pol-verify-data", {
      hostPort: 15100,
      dirPort: 15101,
      webPort: 15102,
    });
    const composed = compose([...profiles.dev.layers, patch]);
    expect(composed.warnings).toEqual([]);

    const byId = new Map(composed.rows.map((row) => [row.id, row.config]));
    expect(byId.get("http")).toMatchObject({ port: 15100, hostname: "127.0.0.1" });
    expect(byId.get("devdir")).toMatchObject({
      port: 15101,
      hostname: "127.0.0.1",
      file: "/tmp/pol-verify-data/directory.jsonl",
    });
    expect(byId.get("did")).toMatchObject({
      data: "/tmp/pol-verify-data",
      directory: "http://127.0.0.1:15101",
      dev: true,
    });
    expect(byId.get("records")).toMatchObject({ data: "/tmp/pol-verify-data" });
    expect(byId.get("auth")).toMatchObject({ loginPage: "http://127.0.0.1:15102/login" });
    expect(byId.get("cities")).toMatchObject({
      keyFile: "/tmp/pol-verify-data/city.json",
      endpoint: "http://127.0.0.1:15102",
      admit: "open",
    });
  });

  it("locates Chrome binary from explicit argument, POL_CHROME_BIN, and PATH", () => {
    const binDir = makeTempDir("pol-chrome-bin-");
    const fakeChrome = join(binDir, "chromium");
    writeFileSync(fakeChrome, "#!/bin/sh\nexit 0\n", "utf8");
    chmodSync(fakeChrome, 0o755);

    expect(findChromeBinary(fakeChrome, { PATH: "" })).toBe(fakeChrome);
    expect(findChromeBinary(undefined, { POL_CHROME_BIN: fakeChrome, PATH: "" })).toBe(fakeChrome);
    expect(() => findChromeBinary(join(binDir, "missing-chrome"), { PATH: "" })).toThrow(/not found/);

    const args = buildChromeArgs("/tmp/pol-profile", { noSandbox: true });
    expect(args).toContain("--headless");
    expect(args).toContain("--remote-debugging-pipe");
    expect(args).toContain("--user-data-dir=/tmp/pol-profile");
    expect(args).toContain("--no-sandbox");
    expect(args.at(-1)).toBe("about:blank");
  });
});

describe("CdpPipe framing, session routing, and close handling", () => {
  it("frames NUL-delimited messages across fragmented chunks and correlates out-of-order responses", async () => {
    const clientOut = new PassThrough();
    const browserOut = new PassThrough();
    const pipe = new CdpPipe(clientOut, browserOut);

    const sentFrames: Record<string, unknown>[] = [];
    let outBuf = "";
    clientOut.setEncoding("utf8");
    clientOut.on("data", (chunk: string) => {
      outBuf += chunk;
      for (let idx = outBuf.indexOf("\0"); idx >= 0; idx = outBuf.indexOf("\0")) {
        const raw = outBuf.slice(0, idx);
        outBuf = outBuf.slice(idx + 1);
        sentFrames.push(JSON.parse(raw));
      }
    });

    const p1 = pipe.send("Target.createTarget", { url: "about:blank" });
    const p2 = pipe.send("Page.navigate", { url: "http://127.0.0.1:4102/" }, "sess-1");

    await new Promise<void>((resolveTick) => setImmediate(resolveTick));
    expect(sentFrames).toEqual([
      { id: 1, method: "Target.createTarget", params: { url: "about:blank" } },
      { id: 2, method: "Page.navigate", params: { url: "http://127.0.0.1:4102/" }, sessionId: "sess-1" },
    ]);

    const events: CdpMessage[] = [];
    const off = pipe.on((msg) => events.push(msg));
    const loadOnce = pipe.once((msg) => msg.sessionId === "sess-1" && msg.method === "Page.loadEventFired");

    const rawEventOther = JSON.stringify({ method: "Page.loadEventFired", sessionId: "sess-other", params: { timestamp: 1 } });
    const rawResp2 = JSON.stringify({ id: 2, sessionId: "sess-1", result: { frameId: "frame-main" } });
    const rawEventTarget = JSON.stringify({ method: "Page.loadEventFired", sessionId: "sess-1", params: { timestamp: 2 } });
    const rawResp1 = JSON.stringify({ id: 1, result: { targetId: "target-abc" } });

    const combined = `${rawEventOther}\0${rawResp2}\0${rawEventTarget}\0${rawResp1}\0`;
    browserOut.write(combined.slice(0, 17));
    browserOut.write(combined.slice(17, 63));
    browserOut.write(combined.slice(63));

    await expect(p2).resolves.toEqual({ frameId: "frame-main" });
    await expect(p1).resolves.toEqual({ targetId: "target-abc" });
    await expect(loadOnce).resolves.toMatchObject({
      method: "Page.loadEventFired",
      sessionId: "sess-1",
      params: { timestamp: 2 },
    });
    expect(events).toHaveLength(2);
    off();
  });

  it("rejects protocol errors and fails pending requests and waiters when closed", async () => {
    const clientOut = new PassThrough();
    const browserOut = new PassThrough();
    const pipe = new CdpPipe(clientOut, browserOut);

    const badCall = pipe.send("Bogus.method");
    browserOut.write(`${JSON.stringify({ id: 1, error: { code: -32601, message: "Bogus.method wasn't found" } })}\0`);
    await expect(badCall).rejects.toThrow(/Bogus\.method wasn't found/);

    const inflight = pipe.send("Page.reload");
    const waitingEvent = pipe.once((m) => m.method === "Page.loadEventFired");
    browserOut.end();

    await expect(inflight).rejects.toThrow(/closed/);
    await expect(waitingEvent).rejects.toThrow(/closed/);
    await expect(pipe.send("Runtime.enable")).rejects.toThrow(/closed/);
  });
});

describe("ARIA semantic snapshot formatting and matching", () => {
  const sampleTree: readonly CdpAxNode[] = [
    {
      nodeId: "ax-1",
      role: { type: "role", value: "RootWebArea" },
      name: { type: "computedString", value: "Polis" },
      childIds: ["ax-html"],
    },
    {
      nodeId: "ax-html",
      ignored: true,
      role: { type: "internalRole", value: "none" },
      childIds: ["ax-banner", "ax-generic-wrap", "ax-hidden-overlay"],
    },
    {
      nodeId: "ax-banner",
      role: { type: "role", value: "banner" },
      childIds: ["ax-nav"],
    },
    {
      nodeId: "ax-nav",
      role: { type: "role", value: "navigation" },
      name: { type: "computedString", value: "City" },
      childIds: ["ax-home-link"],
    },
    {
      nodeId: "ax-home-link",
      role: { type: "role", value: "link" },
      name: { type: "computedString", value: "ZuChiangMai" },
      childIds: ["ax-home-text"],
    },
    {
      nodeId: "ax-home-text",
      role: { type: "internalRole", value: "StaticText" },
      name: { type: "computedString", value: "ZuChiangMai" },
      childIds: ["ax-home-inline"],
    },
    {
      nodeId: "ax-home-inline",
      role: { type: "internalRole", value: "InlineTextBox" },
      name: { type: "computedString", value: "ZuChiangMai" },
    },
    {
      nodeId: "ax-generic-wrap",
      role: { type: "role", value: "generic" },
      childIds: ["ax-empty-generic", "ax-main"],
    },
    {
      nodeId: "ax-empty-generic",
      role: { type: "role", value: "generic" },
      childIds: [],
    },
    {
      nodeId: "ax-main",
      role: { type: "role", value: "main" },
      childIds: ["ax-h1", "ax-handle-input", "ax-remember", "ax-signin-btn", "ax-note"],
    },
    {
      nodeId: "ax-h1",
      role: { type: "role", value: "heading" },
      name: { type: "computedString", value: "Welcome to Polis" },
      properties: [{ name: "level", value: { type: "integer", value: 1 } }],
      childIds: ["ax-h1-text"],
    },
    {
      nodeId: "ax-h1-text",
      role: { type: "internalRole", value: "StaticText" },
      name: { type: "computedString", value: "Welcome to Polis" },
    },
    {
      nodeId: "ax-handle-input",
      role: { type: "role", value: "textbox" },
      name: { type: "computedString", value: "Handle" },
      value: { type: "string", value: "resident" },
      properties: [{ name: "required", value: { type: "booleanOrUndefined", value: true } }],
    },
    {
      nodeId: "ax-remember",
      role: { type: "role", value: "checkbox" },
      name: { type: "computedString", value: "Keep key on device" },
      properties: [{ name: "checked", value: { type: "tristate", value: "true" } }],
    },
    {
      nodeId: "ax-signin-btn",
      role: { type: "role", value: "button" },
      name: { type: "computedString", value: "Sign In" },
      properties: [{ name: "disabled", value: { type: "boolean", value: true } }],
      childIds: ["ax-signin-text"],
    },
    {
      nodeId: "ax-signin-text",
      role: { type: "internalRole", value: "StaticText" },
      name: { type: "computedString", value: "Sign In" },
    },
    {
      nodeId: "ax-note",
      role: { type: "internalRole", value: "StaticText" },
      name: { type: "computedString", value: "Offline ready" },
    },
    {
      nodeId: "ax-hidden-overlay",
      ignored: true,
      ignoredReasons: [{ name: "ariaHiddenElement", value: { type: "boolean", value: true } }],
      role: { type: "role", value: "generic" },
      childIds: ["ax-leaked-btn"],
    },
    {
      nodeId: "ax-leaked-btn",
      ignored: true,
      role: { type: "role", value: "button" },
      name: { type: "computedString", value: "Hidden Action" },
    },
  ];

  it("formats CDP AXNodes into a deterministic Playwright-style YAML tree without volatile IDs", () => {
    const yaml = formatAriaSnapshot(sampleTree);
    expect(yaml).toBe(
      [
        "- banner:",
        '  - navigation "City":',
        '    - link "ZuChiangMai"',
        "- main:",
        '  - heading "Welcome to Polis" [level=1]',
        '  - textbox "Handle" [required]: "resident"',
        '  - checkbox "Keep key on device" [checked]',
        '  - button "Sign In" [disabled]',
        '  - text "Offline ready"',
      ].join("\n"),
    );
    expect(yaml).not.toContain("ax-");
    expect(yaml).not.toContain("Hidden Action");
    expect(yaml).not.toContain("generic");
  });

  it("matches exact trees, partial nested landmarks, and regex tokens while rejecting wrong nesting", () => {
    const yaml = formatAriaSnapshot(sampleTree);

    expect(matchesAriaLines(yaml, ["- main:", "  - heading /Welcome to .*/ [level=1]", '  - button "Sign In" [disabled]'])).toBe(true);

    expect(matchesAriaLines(yaml, ['- navigation "City":', '  - link "ZuChiangMai"'])).toBe(true);

    expect(matchesAriaLines(yaml, ["- banner:", '  - button "Sign In" [disabled]'])).toBe(false);

    expect(matchesAriaLines(yaml, ["- main:", '  - button "Sign In" [disabled]', '  - heading "Welcome to Polis" [level=1]'])).toBe(false);
  });
});

describe("handlePwaRequest static serving, caching, proxy, and offline blackout", () => {
  it("rejects a boot-only cache when a first visit used language, route and plugin files", () => {
    const origin = "https://city.invalid";
    const boot = `${origin}/assets/boot-core-12345678.js`;
    const dynamic = [
      "/assets/l10n/zh-Hans-a1B2c3D4.js",
      "/assets/routes/booklet-abcd1234.css",
      "/assets/routes/section-abcde123.js",
      "/assets/ondemand/decoder-abcd1234.wasm",
      "/assets/plugins/b156e4c327/@pol-view/events/client.js",
    ].map((path) => origin + path);
    const used = [boot, ...dynamic, `${origin}/.well-known/pol-city`, "https://elsewhere.invalid/assets/index-abcde123.js"];
    expect(missingFirstVisitFiles(origin, used, [boot])).toEqual(dynamic);
    expect(missingFirstVisitFiles(origin, used, [boot, ...dynamic])).toEqual([]);
  });

  it("resolves exact MIME types for all PWA bundle asset extensions", () => {
    expect(mimeTypeForPath("index.html")).toBe("text/html; charset=utf-8");
    expect(mimeTypeForPath("sw.js")).toBe("text/javascript; charset=utf-8");
    expect(mimeTypeForPath("worker.mjs")).toBe("text/javascript; charset=utf-8");
    expect(mimeTypeForPath("boot.css")).toBe("text/css; charset=utf-8");
    expect(mimeTypeForPath("precache.json")).toBe("application/json; charset=utf-8");
    expect(mimeTypeForPath("sqlite3.wasm")).toBe("application/wasm");
    expect(mimeTypeForPath("logo.svg")).toBe("image/svg+xml");
    expect(mimeTypeForPath("icon-192.png")).toBe("image/png");
    expect(mimeTypeForPath("favicon.ico")).toBe("image/x-icon");
    expect(mimeTypeForPath("manifest.webmanifest")).toBe("application/manifest+json; charset=utf-8");
    expect(mimeTypeForPath("font.ttf")).toBe("font/ttf");
    expect(mimeTypeForPath("cjk.bcmap")).toBe("application/octet-stream");
  });

  it("serves static files, immutable hashed assets, SPA HTML fallback, 404 assets, upstream proxy, and 503 offline blackout", async () => {
    const distDir = makeTempDir("pol-pwa-dist-");
    mkdirSync(join(distDir, "assets"), { recursive: true });
    const indexHtml = '<!doctype html><html><body><main id="app"></main></body></html>\n';
    writeFileSync(join(distDir, "index.html"), indexHtml, "utf8");
    writeFileSync(join(distDir, "sw.js"), 'self.__POL_RELEASE__ = "abc";\n', "utf8");
    writeFileSync(join(distDir, "precache.json"), '["/assets/boot-1234abcd.js"]\n', "utf8");
    writeFileSync(join(distDir, "version.json"), '{"commit":"deadbeef","dirty":false}\n', "utf8");
    writeFileSync(join(distDir, "manifest.webmanifest"), '{"name":"Polis"}\n', "utf8");
    writeFileSync(join(distDir, "assets", "boot-1234abcd.js"), "export const boot = 1;\n", "utf8");

    let offline = false;
    const proxiedUrls: string[] = [];
    const fakeProxyFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      proxiedUrls.push(url);
      return new Response(JSON.stringify({ did: "did:zu:testcity" }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    };

    const options = {
      distDir,
      hostOrigin: "http://127.0.0.1:14100",
      isOffline: () => offline,
      proxyFetch: fakeProxyFetch,
    };

    const swRes = await handlePwaRequest({ method: "GET", url: "/sw.js" }, options);
    expect(swRes.status).toBe(200);
    expect(swRes.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(swRes.headers["cache-control"]).toBe("no-cache");

    const assetRes = await handlePwaRequest({ method: "GET", url: "/assets/boot-1234abcd.js" }, options);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(assetRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(assetRes.body.toString("utf8")).toBe("export const boot = 1;\n");

    const spaRes = await handlePwaRequest(
      {
        method: "GET",
        url: "/settings/vault",
        headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
      },
      options,
    );
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(spaRes.headers["cache-control"]).toBe("no-cache");
    expect(spaRes.body.toString("utf8")).toBe(indexHtml);

    for (const url of ["/assets/missing-00000000.js", "/assets/routes/tag-input-DCe0B-x9.css", "/release-assets.json"]) {
      const missing = await handlePwaRequest({ method: "GET", url, headers: { accept: "text/html" } }, options);
      expect(missing.status).toBe(404);
      expect(missing.headers["cache-control"]).toBe("no-store");
      expect(missing.headers["content-type"]).toContain("text/plain");
    }
    writeFileSync(join(distDir, "release-assets.json"), '{"version":"B"}\n', "utf8");
    const manifest = await handlePwaRequest({ method: "GET", url: "/release-assets.json" }, options);
    expect(manifest.status).toBe(200);
    expect(manifest.headers["cache-control"]).toBe("no-store");
    expect(manifest.headers["content-type"]).toContain("application/json");

    const traversal = await handlePwaRequest({ method: "GET", url: "/..%2Fpackage.json" }, options);
    expect(traversal.status).toBe(404);

    const wellKnown = await handlePwaRequest({ method: "GET", url: "/.well-known/pol-city?ping=1" }, options);
    expect(wellKnown.status).toBe(200);
    expect(proxiedUrls).toEqual(["http://127.0.0.1:14100/.well-known/pol-city?ping=1"]);
    expect(JSON.parse(wellKnown.body.toString("utf8"))).toEqual({ did: "did:zu:testcity" });

    offline = true;
    const blackoutRoot = await handlePwaRequest({ method: "GET", url: "/" }, options);
    expect(blackoutRoot.status).toBe(503);
    const blackoutAsset = await handlePwaRequest({ method: "GET", url: "/assets/boot-1234abcd.js" }, options);
    expect(blackoutAsset.status).toBe(503);
    const blackoutProxy = await handlePwaRequest({ method: "GET", url: "/.well-known/pol-city" }, options);
    expect(blackoutProxy.status).toBe(503);
    expect(proxiedUrls).toHaveLength(1);
  });
});
