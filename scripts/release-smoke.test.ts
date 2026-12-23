import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type Card, fillPage, headOf, isKnownSpaShellRoute, type Logo, robotsTxt, sitemapXml } from "../packages/city-head/src/head.ts";
import { getSettled, verifyUpgradeReport, verifyWorkerCacheHeader } from "./release-smoke.ts";

const ROOT = join(import.meta.dirname, "..");
const FILES = ["scripts/release-smoke.ts", "scripts/version.ts", "packages/contract/src/logo.ts"];

const PAGE = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>城</title>
    <link rel="icon" href="/icon-192.png" />
  </head>
  <body><main id="app"></main><script src="/assets/app.js"></script></body>
</html>
`;

const SQUARE_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 8, 0, 0, 0, 8, 8, 6, 0, 0, 0,
]);
const VERSION = "0123456789abcdef";

let dir = "";
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

test("the side host cannot restart Agent work copied from the live data directory", () => {
  dir = mkdtempSync(join(tmpdir(), "pol-smoke-layer-"));
  const values = join(dir, "values.env");
  writeFileSync(
    values,
    "SITE=https://example.org\nDID_DIRECTORY=https://directory.example.org\nCITY_NAME=Example\nFIRST_COORDINATOR_DID=did:zu:aaaaaaaaaaaaaaaaaaaaaaaa\n",
  );
  const render = (...flags: string[]) => {
    const args = ["scripts/render-layer.ts", "deploy/zuchiangmai.com/layer.json", values, ...flags];
    const layer = JSON.parse(execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" }));
    return ["agent", "venue", "workflow"].map(
      (id) => layer.patches.find((p: { id: string; op: string }) => p.id === id && p.op === "disabled")?.disabled,
    );
  };
  expect(render()).toEqual([false, false, false]);
  expect(render("--port", "4190", "--data", join(dir, "copy"), "--origin", "http://127.0.0.1:8090")).toEqual([true, true, true]);
});

async function host(card: Card & { readonly tagline?: string }, logo: boolean): Promise<string> {
  const at: Logo | undefined = logo ? { path: `/.well-known/pol-head/logo?v=${VERSION}`, icon: "image/png" } : undefined;
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const site = `http://${req.headers.host}`;
    const send = (status: number, type: string, body: string | Uint8Array, extra: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": type, ...extra });
      res.end(body);
    };
    if (path === "/.well-known/pol-city")
      return send(200, "application/json", JSON.stringify({ did: "did:zu:smoke", ...card, listed: card.listed !== false }));
    if (path === "/.well-known/pol-head/logo")
      return logo ? send(200, "image/png", SQUARE_PNG, { etag: `"${VERSION}"` }) : send(404, "text/plain", "no logo\n");
    if (path === "/robots.txt") return send(200, "text/plain; charset=utf-8", robotsTxt(site, true));
    if (path === "/sitemap.xml") return send(200, "application/xml; charset=utf-8", sitemapXml(site, true));
    if (path === "/sw.js") return send(200, "text/javascript", "");
    if (path === "/precache.json") return send(200, "application/json", '["/sw.js"]');
    if (path === "/.well-known/zu-svc") return send(200, "application/json", "{}");
    if (path === "/did:zu:smoke") return send(200, "application/json", JSON.stringify({ id: "did:zu:smoke", service: [{ type: "city" }] }));
    const known = isKnownSpaShellRoute(path);
    send(known ? 200 : 404, "text/html; charset=utf-8", fillPage(PAGE, headOf(card, { site, path, logo: at, noindex: path !== "/" })));
  });
  const listening = server;
  await new Promise<void>((done) => listening.listen(0, "127.0.0.1", done));
  const address = listening.address();
  if (typeof address !== "object" || address === null) throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

async function smoke(
  origin: string,
  command: "head" | "check" = "head",
  extraArgs: readonly string[] = [],
  env: Readonly<Record<string, string>> = {},
): Promise<{ readonly code: number; readonly out: string }> {
  dir = mkdtempSync(join(tmpdir(), "pol-smoke-"));
  for (const file of FILES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(dir, file));
  }
  return new Promise((done) => {
    const args = command === "head" ? ["head", origin, ...extraArgs] : ["check", origin, "--directory", origin, "--head", ...extraArgs];
    execFile(
      process.execPath,
      [join(dir, "scripts/release-smoke.ts"), ...args],
      { cwd: dir, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        done({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` });
      },
    );
  });
}

test.each([false, true])(
  "check waits for a cold static fallback but rejects a rendered soft 404 (soft=%s)",
  async (soft) => {
    const origin = await host({ name: "Test" }, false);
    const ready = server?.listeners("request")[0] as (req: unknown, res: unknown) => void;
    server?.removeAllListeners("request");
    let probes = 0;
    server?.on("request", (req, res) => {
      if (req.url === "/@smoke-check" && ++probes <= 2) {
        if (soft) req.url = "/";
        else {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(PAGE.replace("<title>城</title>", "<title>Polis</title>"));
          return;
        }
      }
      ready(req, res);
    });
    const { code, out } = await smoke(origin, "check");
    if (soft) {
      expect(out).toContain("/@smoke-check: 200, expected 404");
      expect(code).not.toBe(0);
      expect(probes).toBe(1);
    } else {
      expect(out).toContain("a missing path answers 404");
      expect(code).toBe(0);
      expect(probes).toBe(4);
    }
  },
  30_000,
);

test("with nothing installed, head passes on a city with a tagline and no logo", async () => {
  const { code, out } = await smoke(await host({ name: "测试城", tagline: "A lasting Zuzalu hub" }, false));
  expect(out).not.toContain("Cannot find package");
  expect(out).toContain(`ok   the page's head is the city's card: "测试城" with the tagline "A lasting Zuzalu hub" on the home page`);
  expect(out).toContain("no logo, the icon is pol's");
  expect(code).toBe(0);
}, 30_000);

test("with nothing installed, head passes on a city whose logo is the site's icon", async () => {
  const { code, out } = await smoke(await host({ name: "测试城" }, true));
  expect(out).not.toContain("Cannot find package");
  expect(out).toContain("the icon is the city's logo (image/png)");
  expect(code).toBe(0);
}, 30_000);

test("head waits for a freshly started host to answer sitemap.xml instead of failing on its first cold 404", async () => {
  const origin = await host({ name: "测试城" }, false);
  const ready = server?.listeners("request")[0] as ((req: unknown, res: unknown) => void) | undefined;
  let cold = 3;
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/sitemap.xml" && cold > 0) {
      cold -= 1;
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not yet\n");
      return;
    }
    ready?.(req, res);
  });
  const { code, out } = await smoke(origin);
  expect(cold).toBe(0);
  expect(out).toContain("robots.txt and sitemap.xml are the host's");
  expect(code).toBe(0);
}, 30_000);

test("head still fails a page whose title is not the host's", async () => {
  const origin = await host({ name: "测试城", tagline: "A lasting Zuzalu hub" }, false);
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/.well-known/pol-city") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ did: "did:zu:smoke", name: "测试城", tagline: "Another line", listed: true }));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      fillPage(PAGE, headOf({ name: "测试城", tagline: "A lasting Zuzalu hub" }, { site: origin, path, logo: undefined, noindex: false })),
    );
  });
  const { code, out } = await smoke(origin);
  expect(out).toContain("FAIL ");
  expect(out).toContain("测试城 — Another line");
  expect(code).not.toBe(0);
}, 30_000);

test("head fails when a missing handle route returns a soft-404 200 instead of 404", async () => {
  const origin = await host({ name: "测试城", tagline: "A lasting Zuzalu hub" }, false);
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/.well-known/pol-city") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ did: "did:zu:smoke", name: "测试城", tagline: "A lasting Zuzalu hub", listed: true }));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      fillPage(PAGE, headOf({ name: "测试城", tagline: "A lasting Zuzalu hub" }, { site: origin, path, logo: undefined, noindex: false })),
    );
  });
  const { code, out } = await smoke(origin);
  expect(out).toContain("FAIL ");
  expect(out).toContain("/@smoke-check: 200, expected 404");
  expect(code).not.toBe(0);
}, 30_000);

test("head retries transient 502 responses across the wait window and fails when 502 persists", async () => {
  const origin = await host({ name: "测试城" }, false);
  const ready = server?.listeners("request")[0] as ((req: unknown, res: unknown) => void) | undefined;
  let transient = 5;
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/" && transient > 0) {
      transient -= 1;
      res.writeHead(502, { "content-type": "text/plain" });
      res.end("Bad Gateway\n");
      return;
    }
    ready?.(req, res);
  });
  const passed = await smoke(origin, "head", [], { POL_SMOKE_WAIT_MS: "5000", POL_SMOKE_TRANSIENT_MS: "5000", POL_SMOKE_POLL_MS: "30" });
  rmSync(dir, { recursive: true, force: true });
  dir = "";
  expect(transient).toBe(0);
  expect(passed.code).toBe(0);

  let persistent = 0;
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/") {
      persistent += 1;
      res.writeHead(502, { "content-type": "text/plain" });
      res.end("Bad Gateway\n");
      return;
    }
    ready?.(req, res);
  });
  const failed = await smoke(origin, "head", [], { POL_SMOKE_WAIT_MS: "400", POL_SMOKE_TRANSIENT_MS: "400", POL_SMOKE_POLL_MS: "30" });
  expect(persistent).toBeGreaterThanOrEqual(4);
  expect(failed.code).not.toBe(0);
  expect(failed.out).toContain("502, expected 200");
}, 30_000);

test("head waits for cold static fallbacks on /, /settings, and /@smoke-check before validating the rendered head", async () => {
  const origin = await host({ name: "测试城" }, false);
  const ready = server?.listeners("request")[0] as ((req: unknown, res: unknown) => void) | undefined;
  let coldHome = 2;
  let coldSettings = 2;
  let coldMissing = 2;
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/" && coldHome > 0) {
      coldHome -= 1;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(PAGE.replace("<title>城</title>", "<title>Polis</title>"));
      return;
    }
    if (path === "/settings" && coldSettings > 0) {
      coldSettings -= 1;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(PAGE.replace("<title>城</title>", "<title>Polis</title>"));
      return;
    }
    if (path === "/@smoke-check" && coldMissing > 0) {
      coldMissing -= 1;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(PAGE.replace("<title>城</title>", "<title>Polis</title>"));
      return;
    }
    ready?.(req, res);
  });
  const { code, out } = await smoke(origin);
  expect(coldHome).toBe(0);
  expect(coldSettings).toBe(0);
  expect(coldMissing).toBe(0);
  expect(out).toContain(`ok   the page's head is the city's card: "测试城"`);
  expect(code).toBe(0);
}, 30_000);

test("head fails immediately when a rendered page with og:type carries the fallback title Polis for another city", async () => {
  const origin = await host({ name: "测试城" }, false);
  const ready = server?.listeners("request")[0] as ((req: unknown, res: unknown) => void) | undefined;
  let probes = 0;
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/") {
      probes += 1;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(fillPage(PAGE, headOf({ name: "Polis" }, { site: origin, path, logo: undefined, noindex: false })));
      return;
    }
    ready?.(req, res);
  });
  const { code, out } = await smoke(origin);
  expect(probes).toBe(1);
  expect(code).not.toBe(0);
  expect(out).toContain('the title is "Polis", not "测试城"');
}, 30_000);

test("verifyWorkerCacheHeader accepts no-cache/no-store and rejects Cloudflare max-age=14400 rewrites", () => {
  expect(() => verifyWorkerCacheHeader("/sw.js", "no-cache, no-store, must-revalidate")).not.toThrow();
  expect(() => verifyWorkerCacheHeader("/sw.js", "no-store")).not.toThrow();
  expect(() => verifyWorkerCacheHeader("/sw.js", "public, max-age=14400")).toThrow("without max-age");
  expect(() => verifyWorkerCacheHeader("/sw.js", "no-cache, max-age=14400")).toThrow("without max-age");
  expect(() => verifyWorkerCacheHeader("/sw.js", "")).toThrow("expected no-cache or no-store");
});

test("getSettled retries across 502/503/504 until recovery or wait window expiry", async () => {
  const origin = await host({ name: "ZuChiangMai" }, false);
  const statuses = [502, 503, 504, 502, 503] as const;
  let calls = 0;
  server?.removeAllListeners("request");
  server?.on("request", (_req, res) => {
    const status = statuses[calls++];
    if (status !== undefined) {
      res.writeHead(status, { "content-type": "text/plain" });
      res.end("transient\n");
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok\n");
  });
  const recovered = await getSettled(`${origin}/probe`, true, 2_000, 15);
  expect(recovered.status).toBe(200);
  expect(calls).toBe(statuses.length + 1);

  let stuckCalls = 0;
  server?.removeAllListeners("request");
  server?.on("request", (_req, res) => {
    stuckCalls += 1;
    res.writeHead(503, { "content-type": "text/plain" });
    res.end("unavailable\n");
  });
  const stuck = await getSettled(`${origin}/probe`, true, 120, 15);
  expect(stuck.status).toBe(503);
  expect(stuckCalls).toBeGreaterThanOrEqual(3);
});

test("verifyUpgradeReport requires zero failed counts across archived, files, and as", () => {
  const okReport = {
    records: 10,
    refused: [],
    archived: { signed: 8, same: 2, failed: 0 },
    files: { stored: 4, held: 0, failed: 0, missing: 0 },
    as: { signed: 6, same: 1, failed: 0 },
  };
  expect(() => verifyUpgradeReport("http://x/report", okReport)).not.toThrow();
  expect(() => verifyUpgradeReport("http://x/report", { ...okReport, files: { ...okReport.files, failed: 1 } })).toThrow(
    "the import failed",
  );
  expect(() => verifyUpgradeReport("http://x/report", { ...okReport, as: { ...okReport.as, failed: 2 } })).toThrow("the import failed");
  expect(() => verifyUpgradeReport("http://x/report", { ...okReport, archived: { ...okReport.archived, failed: 1 } })).toThrow(
    "the import failed",
  );
  expect(() => verifyUpgradeReport("http://x/report", { records: 10, refused: [], archived: { signed: 10, same: 0, failed: 0 } })).toThrow(
    "the import failed",
  );
});

test("head waits for /.well-known/pol-ready 503->200 and survives 503->404->502->Polis->ZuChiangMai cold boot plus transient logo 502", async () => {
  const origin = await host({ name: "ZuChiangMai" }, true);
  const ready = server?.listeners("request")[0] as ((req: unknown, res: unknown) => void) | undefined;
  let readyPending = 2;
  const homeSequence = [503, 404, 502, "polis"] as const;
  let homeStep = 0;
  let logoTransient = 2;
  let sawHeadBeforeReady = false;
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/.well-known/pol-ready") {
      if (readyPending > 0) {
        readyPending -= 1;
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ready: false, pending: ["head", "garden"] }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ready: true }));
      return;
    }
    if (readyPending > 0) sawHeadBeforeReady = true;
    if (path === "/" && homeStep < homeSequence.length) {
      const next = homeSequence[homeStep++];
      if (next === "polis") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(PAGE.replace("<title>城</title>", "<title>Polis</title>"));
        return;
      }
      if (typeof next === "number") {
        res.writeHead(next, { "content-type": "text/plain" });
        res.end(`transient ${next}\n`);
        return;
      }
    }
    if (path === "/.well-known/pol-head/logo" && logoTransient > 0) {
      logoTransient -= 1;
      res.writeHead(502, { "content-type": "text/plain" });
      res.end("Bad Gateway\n");
      return;
    }
    ready?.(req, res);
  });
  const { code, out } = await smoke(origin, "head", [], {
    POL_SMOKE_WAIT_MS: "5000",
    POL_SMOKE_TRANSIENT_MS: "5000",
    POL_SMOKE_POLL_MS: "25",
  });
  expect(sawHeadBeforeReady).toBe(false);
  expect(readyPending).toBe(0);
  expect(homeStep).toBe(homeSequence.length);
  expect(logoTransient).toBe(0);
  expect(out).toContain("ok   pol-ready 200");
  expect(out).toContain(`ok   the page's head is the city's card: "ZuChiangMai"`);
  expect(code).toBe(0);
}, 30_000);

test("head falls back to /.well-known/zu-svc when /.well-known/pol-ready returns 404 on older releases", async () => {
  const origin = await host({ name: "ZuChiangMai" }, false);
  const ready = server?.listeners("request")[0] as ((req: unknown, res: unknown) => void) | undefined;
  let polReadyHits = 0;
  let zuSvcTransient = 1;
  server?.removeAllListeners("request");
  server?.on("request", (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/.well-known/pol-ready") {
      polReadyHits += 1;
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found\n");
      return;
    }
    if (path === "/.well-known/zu-svc" && zuSvcTransient > 0) {
      zuSvcTransient -= 1;
      res.writeHead(502, { "content-type": "text/plain" });
      res.end("Bad Gateway\n");
      return;
    }
    ready?.(req, res);
  });
  const { code, out } = await smoke(origin, "head", [], {
    POL_SMOKE_WAIT_MS: "5000",
    POL_SMOKE_TRANSIENT_MS: "5000",
    POL_SMOKE_POLL_MS: "25",
  });
  expect(polReadyHits).toBe(1);
  expect(zuSvcTransient).toBe(0);
  expect(code).toBe(0);
  expect(out).toContain(`ok   the page's head is the city's card: "ZuChiangMai"`);
}, 30_000);

test.each([
  {
    label: "archived.failed > 0",
    report: {
      records: 5,
      refused: [],
      archived: { signed: 4, same: 0, failed: 1 },
      files: { stored: 2, held: 0, failed: 0, missing: 0 },
      as: { signed: 3, same: 0, failed: 0 },
    },
    ok: false,
  },
  {
    label: "files.failed > 0",
    report: {
      records: 5,
      refused: [],
      archived: { signed: 5, same: 0, failed: 0 },
      files: { stored: 1, held: 0, failed: 1, missing: 0 },
      as: { signed: 3, same: 0, failed: 0 },
    },
    ok: false,
  },
  {
    label: "as.failed > 0",
    report: {
      records: 5,
      refused: [],
      archived: { signed: 5, same: 0, failed: 0 },
      files: { stored: 2, held: 0, failed: 0, missing: 0 },
      as: { signed: 2, same: 0, failed: 1 },
    },
    ok: false,
  },
  {
    label: "all failed counts zero",
    report: {
      records: 5,
      refused: [],
      archived: { signed: 5, same: 0, failed: 0 },
      files: { stored: 2, held: 0, failed: 0, missing: 0 },
      as: { signed: 3, same: 0, failed: 0 },
    },
    ok: true,
  },
])(
  "check --upgrade enforces archived.failed, files.failed, and as.failed ($label)",
  async ({ report, ok: shouldPass }) => {
    const origin = await host({ name: "ZuChiangMai" }, false);
    const ready = server?.listeners("request")[0] as ((req: unknown, res: unknown) => void) | undefined;
    server?.removeAllListeners("request");
    server?.on("request", (req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path === "/.well-known/pol-ready") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ready: true }));
        return;
      }
      if (path === "/.well-known/pol-upgrade/report") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(report));
        return;
      }
      ready?.(req, res);
    });
    const { code, out } = await smoke(origin, "check", ["--upgrade"], {
      POL_SMOKE_WAIT_MS: "5000",
      POL_SMOKE_TRANSIENT_MS: "5000",
      POL_SMOKE_POLL_MS: "25",
    });
    if (shouldPass) {
      expect(code).toBe(0);
      expect(out).toContain("the import of V0.2's data ran");
    } else {
      expect(code).not.toBe(0);
      expect(out).toContain("the import failed:");
    }
  },
  30_000,
);
