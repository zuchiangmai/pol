import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

const SOURCE = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

function worker(names: string[], open: string[] = []) {
  const listeners = new Map<string, (event: unknown) => void>();
  const deleted: string[] = [];
  const navigated: string[] = [];
  let claimed = false;
  const held = new Set(names);
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    clients: {
      claim: async () => {
        claimed = true;
      },
      matchAll: async () => open.map((url) => ({ url, navigate: async (to: string) => void navigated.push(to) })),
    },
    location: { origin: "https://zuchiangmai.com" },
  };
  const caches = {
    keys: async () => [...held],
    delete: async (name: string) => {
      deleted.push(name);
      return held.delete(name);
    },
  };
  const context = runInNewContext(`${SOURCE}\n;({ V02_CACHE })`, { self, caches, URL, Promise, setTimeout, clearTimeout });
  return {
    listeners,
    deleted,
    held,
    navigated,
    claimed: () => claimed,
    rule: (context as { V02_CACHE: (name: string) => boolean }).V02_CACHE,
  };
}

test("V0.2's release caches and their list are V0.2's; its pictures and pol's own are not", () => {
  const { rule } = worker([]);
  expect(rule("sibian-0.2.181")).toBe(true);
  expect(rule("sibian-os-l10n")).toBe(true);
  expect(rule("versions-v1")).toBe(true);
  expect(rule("media-v1")).toBe(false);
  expect(rule("pol-page-v1")).toBe(false);
  expect(rule("versions-v2")).toBe(false);
});

test("on taking over, the worker drops V0.2's release caches, then claims the open pages", async () => {
  const sw = worker(["sibian-0.2.180", "sibian-0.2.181", "versions-v1", "media-v1", "pol-page-v1"]);
  let done: Promise<unknown> = Promise.resolve();
  sw.listeners.get("activate")?.({ waitUntil: (work: Promise<unknown>) => (done = work) });
  await done;
  expect(sw.deleted).toEqual(["sibian-0.2.180", "sibian-0.2.181", "versions-v1"]);
  expect([...sw.held]).toEqual(["media-v1", "pol-page-v1"]);
  expect(sw.claimed()).toBe(true);
});

test("taking over from V0.2, the worker loads the pages open then again at once; a later release of pol does not", async () => {
  const pages = ["https://zuchiangmai.com/", "https://zuchiangmai.com/events"];
  const first = worker(["sibian-0.2.181", "media-v1"], pages);
  let done: Promise<unknown> = Promise.resolve();
  first.listeners.get("activate")?.({ waitUntil: (work: Promise<unknown>) => (done = work) });
  await done;
  expect(first.navigated).toEqual(pages);
  const later = worker(["media-v1", "pol-page-v1"], pages);
  later.listeners.get("activate")?.({ waitUntil: (work: Promise<unknown>) => (done = work) });
  await done;
  expect(later.navigated).toEqual([]);
  expect(later.claimed()).toBe(true);
});

test("on install, the worker keeps the release's files, but not 同网's script and wasm: those wait until 在地传输 opens", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const added: string[] = [];
  const cache = {
    add: async (request: { url: string }) => void added.push(new URL(request.url).pathname),
    put: async (key: { url: string } | string) => void added.push(typeof key === "string" ? key : new URL(key.url).pathname),
    keys: async () => added.map((path) => ({ url: `${origin}${path}` })),
    delete: async () => true,
  };
  const listed = ["/assets/index-AbCd1234.js", "/near/README.md", "/near/near.js", "/near/near_bg.wasm", "/icon-192.png"];
  class Request {
    readonly url: string;
    constructor(url: string) {
      this.url = new URL(url, origin).href;
    }
  }
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => {},
    location: { origin },
  };
  const shell = {
    ok: true,
    body: '<!doctype html><main id="app"></main>',
    headers: { get: () => "text/html; charset=utf-8" },
    clone() {
      return shell;
    },
  };
  const fetch = async (input: string | { url: string }) => {
    const path = typeof input === "string" ? input : new URL(input.url).pathname;
    if (path === "/precache.json") return { ok: true, json: async () => listed };
    if (path === "/") return shell;
    return { ok: false };
  };
  runInNewContext(SOURCE, { self, caches: { open: async () => cache }, fetch, Request, URL, Promise, Math, setTimeout, clearTimeout });
  let done: Promise<unknown> = Promise.resolve();
  listeners.get("install")?.({
    waitUntil: (work: Promise<unknown>) => {
      done = work;
    },
  });
  await done;
  expect(added.sort()).toEqual(["/", "/assets/index-AbCd1234.js", "/icon-192.png"]);
});

test("navigating an app route never caches non-HTML into '/' and retries when a proxy returns raw CSS", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const stored = new Map<string, { body: string; type: string }>();
  let precacheCalls = 0;

  const cache = {
    add: async () => {},
    put: async (key: string, res: { body: string; type: string }) => {
      stored.set(key, res);
    },
    match: async (key: string) => stored.get(key),
    keys: async () => [],
    delete: async () => true,
  };

  class Request {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    constructor(url: string, init?: { mode?: string; cache?: string }) {
      this.url = new URL(url, origin).href;
      this.mode = init?.mode ?? "cors";
    }
  }

  let podcastCalls = 0;
  const makeRes = (body: string, type: string) => ({
    ok: true,
    body,
    type,
    headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? type : null) },
    clone() {
      return makeRes(body, type);
    },
    json: async () => [],
  });

  const fetch = async (req: Request | string) => {
    const url = typeof req === "string" ? req : req.url;
    if (url.endsWith("/precache.json")) {
      precacheCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return makeRes("[]", "application/json");
    }
    if (url.endsWith("/podcast")) {
      podcastCalls += 1;
      if (podcastCalls === 1) return makeRes(".ui-menu{box-sizing:border-box}", "text/css");
      return makeRes('<!doctype html><title>Pol</title><main id="app"></main>', "text/html; charset=utf-8");
    }
    return makeRes('<!doctype html><main id="app"></main>', "text/html");
  };

  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => {},
    location: { origin },
  };

  runInNewContext(SOURCE, {
    self,
    caches: { open: async () => cache },
    fetch,
    Request,
    Response: { error: () => ({ ok: false }) },
    URL,
    Promise,
    setTimeout,
    clearTimeout,
  });

  const waits: Promise<unknown>[] = [];
  let answered: Promise<{ body: string; type: string }> = Promise.resolve({ body: "", type: "" });
  const navReq = new Request("https://zuchiangmai.com/podcast", { mode: "navigate" });
  listeners.get("fetch")?.({
    request: navReq,
    respondWith: (p: Promise<{ body: string; type: string }>) => {
      answered = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });
  listeners.get("fetch")?.({
    request: new Request("https://zuchiangmai.com/podcast", { mode: "navigate" }),
    respondWith: () => {},
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });

  const res = await answered;
  await Promise.all(waits);
  expect(podcastCalls).toBe(3);
  expect(res.type).toContain("text/html");
  expect(res.body).toContain("<!doctype html>");
  expect(stored.get("/")?.type).toContain("text/html");
  expect(precacheCalls).toBe(1);
});

test("on install, apps' heavy parts wait until asked, concurrency stays bounded, and hashed assets reuse HTTP cache", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const added: { path: string; cache: string | undefined }[] = [];
  let inFlight = 0;
  let peakInFlight = 0;
  const cache = {
    add: async (request: { url: string; cache?: string }) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      added.push({ path: new URL(request.url).pathname, cache: request.cache });
    },
    put: async (key: { url: string } | string) => {
      added.push({ path: typeof key === "string" ? key : new URL(key.url).pathname, cache: "reload" });
    },
    keys: async () => added.map((x) => ({ url: `${origin}${x.path}` })),
    delete: async () => true,
  };
  const listed = [
    "/assets/index-AbCd1234.js",
    "/assets/ui-EfGh5678.js",
    "/assets/store-IjKl9012.js",
    "/assets/sync-MnOp3456.js",
    "/assets/city-QrSt7890.js",
    "/assets/desk-UvWx1234.js",
    "/assets/tokens-YzAb5678.css",
    "/manifest.webmanifest",
    "/assets/ondemand/pdf-D6J7PVQ0.js",
    "/assets/ondemand/zxing_reader-B14VOGw5.wasm",
    "/assets/l10n/en-DEt_PoTN.js",
    "/assets/record-db.worker-Bf20Wd90.js",
    "/assets/sqlite3-CsziU1lZ.wasm",
    "/assets/ondemand/ocr.worker-CL1X5RCc.js",
    "/assets/ondemand/ort-wasm-simd-threaded-qh98TCA_.wasm",
    "/assets/ondemand/noise.worker-BB_Y6kwX.js",
    "/assets/ondemand/df_bg-DnsUDD-k.wasm",
  ];
  class Request {
    readonly url: string;
    readonly cache: string | undefined;
    constructor(url: string, init?: { cache?: string }) {
      this.url = new URL(url, origin).href;
      this.cache = init?.cache;
    }
  }
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => {},
    location: { origin },
  };
  const shell = {
    ok: true,
    body: '<!doctype html><main id="app"></main>',
    headers: { get: () => "text/html; charset=utf-8" },
    clone() {
      return shell;
    },
  };
  const fetch = async (input: string | { url: string }) => {
    const path = typeof input === "string" ? input : new URL(input.url).pathname;
    if (path === "/precache.json") return { ok: true, json: async () => listed };
    if (path === "/") return shell;
    return { ok: false };
  };
  runInNewContext(SOURCE, { self, caches: { open: async () => cache }, fetch, Request, URL, Promise, Math, setTimeout, clearTimeout });
  let done: Promise<unknown> = Promise.resolve();
  listeners.get("install")?.({
    waitUntil: (work: Promise<unknown>) => {
      done = work;
    },
  });
  await done;
  expect(peakInFlight).toBeLessThanOrEqual(4);
  const paths = added.map((x) => x.path).sort();
  expect(paths).toContain("/manifest.webmanifest");
  expect(paths).not.toContain("/assets/ondemand/pdf-D6J7PVQ0.js");
  expect(paths).not.toContain("/assets/ondemand/zxing_reader-B14VOGw5.wasm");
  expect(paths).not.toContain("/assets/l10n/en-DEt_PoTN.js");
  expect(paths).toContain("/assets/record-db.worker-Bf20Wd90.js");
  expect(paths).toContain("/assets/sqlite3-CsziU1lZ.wasm");
  expect(paths).not.toContain("/assets/ondemand/ocr.worker-CL1X5RCc.js");
  expect(paths).not.toContain("/assets/ondemand/ort-wasm-simd-threaded-qh98TCA_.wasm");
  expect(paths).not.toContain("/assets/ondemand/noise.worker-BB_Y6kwX.js");
  expect(paths).not.toContain("/assets/ondemand/df_bg-DnsUDD-k.wasm");
  expect(added.find((x) => x.path === "/assets/index-AbCd1234.js")?.cache).toBeUndefined();
  expect(added.find((x) => x.path === "/manifest.webmanifest")?.cache).toBe("reload");
});

test("the version document is left to the network: the worker answers other files from what it kept, never this one", async () => {
  const origin = "https://polis.exe.xyz";
  const listeners = new Map<string, (event: unknown) => void>();
  const kept = { ok: true, clone: () => kept };
  const cache = { match: async () => kept, put: async () => {} };
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    location: { origin },
  };
  runInNewContext(SOURCE, { self, caches: { open: async () => cache }, fetch: async () => kept, URL, Promise, setTimeout, clearTimeout });
  const answeredFor = (path: string): boolean => {
    let answered = false;
    listeners.get("fetch")?.({
      request: { url: `${origin}${path}`, method: "GET", mode: "cors" },
      respondWith: (answer: Promise<unknown>) => {
        answered = true;
        answer.catch(() => undefined);
      },
      waitUntil: () => {},
    });
    return answered;
  };
  expect(answeredFor("/icon-192.png")).toBe(true);
  expect(answeredFor("/version.json")).toBe(false);
});

test("the PhysiMind WHOOP hand-off page is left to the network: it is never answered from, or kept as, the page", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const page = {
    ok: true,
    body: '<!doctype html><main id="app"></main>',
    headers: { get: () => "text/html" },
    clone: () => page,
    json: async () => ({ files: [] }),
  };
  const cache = { match: async () => page, put: async () => {} };
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    location: { origin },
  };
  runInNewContext(SOURCE, { self, caches: { open: async () => cache }, fetch: async () => page, URL, Promise, setTimeout, clearTimeout });
  const answeredFor = (path: string): boolean => {
    let answered = false;
    listeners.get("fetch")?.({
      request: { url: `${origin}${path}`, method: "GET", mode: "navigate" },
      respondWith: (answer: Promise<unknown>) => {
        answered = true;
        answer.catch(() => undefined);
      },
      waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined),
    });
    return answered;
  };
  expect(answeredFor("/health/whoop?code=c&state=s")).toBe(true);
  expect(answeredFor("/health/whoop/app?code=c&state=s")).toBe(false);
});

test("the legal pages are left to the network: an installed page never answers them with, or keeps them as, the app", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const page = {
    ok: true,
    body: '<!doctype html><main id="app"></main>',
    headers: { get: () => "text/html" },
    clone: () => page,
    json: async () => ({ files: [] }),
  };
  const cache = { match: async () => page, put: async () => {} };
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    location: { origin },
  };
  runInNewContext(SOURCE, { self, caches: { open: async () => cache }, fetch: async () => page, URL, Promise, setTimeout, clearTimeout });
  const answeredFor = (path: string): boolean => {
    let answered = false;
    listeners.get("fetch")?.({
      request: { url: `${origin}${path}`, method: "GET", mode: "navigate" },
      respondWith: (answer: Promise<unknown>) => {
        answered = true;
        answer.catch(() => undefined);
      },
      waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined),
    });
    return answered;
  };
  expect(answeredFor("/legal/privacy.html")).toBe(false);
  expect(answeredFor("/legal/data-deletion.html")).toBe(false);
  expect(answeredFor("/settings")).toBe(true);
});

test("navigating to /garden or /plaza falls back to the cached shell when the host or proxy returns 502", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const cachedHome = {
    ok: true,
    status: 200,
    body: '<!doctype html><title>Pol Cached</title><main id="app"></main>',
    headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? "text/html; charset=utf-8" : null) },
  };
  const cache = {
    add: async () => {},
    put: async () => {},
    match: async (key: string) => (key === "/" ? cachedHome : undefined),
    keys: async () => [],
    delete: async () => true,
  };
  class Request {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    constructor(url: string, init?: { mode?: string }) {
      this.url = new URL(url, origin).href;
      this.mode = init?.mode ?? "cors";
    }
  }
  const fetch = async () => ({
    ok: false,
    status: 502,
    body: "<html><body>502 Bad Gateway</body></html>",
    headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? "text/html" : null) },
  });
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => {},
    location: { origin },
  };
  runInNewContext(SOURCE, {
    self,
    caches: { open: async () => cache },
    fetch,
    Request,
    Response: { error: () => ({ ok: false }) },
    URL,
    Promise,
    setTimeout,
    clearTimeout,
  });

  let answered: Promise<{ status: number; body: string }> = Promise.resolve({ status: 0, body: "" });
  listeners.get("fetch")?.({
    request: new Request("https://zuchiangmai.com/garden", { mode: "navigate" }),
    respondWith: (p: Promise<{ status: number; body: string }>) => {
      answered = p;
    },
    waitUntil: () => {},
  });
  const res = await answered;
  expect(res.status).toBe(200);
  expect(res.body).toContain("Pol Cached");
});

test("deferred route chunks wait until post-boot pol:idle message while ondemand viewer/CMap chunks remain strictly on-demand", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const added: string[] = [];
  let inFlight = 0;
  let peakIdleInFlight = 0;
  let trackingIdle = false;

  const cache = {
    add: async (request: { url: string }) => {
      if (trackingIdle) {
        inFlight += 1;
        if (inFlight > peakIdleInFlight) peakIdleInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
      }
      added.push(new URL(request.url).pathname);
    },
    put: async (key: { url: string } | string) => {
      added.push(typeof key === "string" ? key : new URL(key.url).pathname);
    },
    keys: async () => added.map((path) => ({ url: `${origin}${path}` })),
    delete: async () => true,
  };

  const listed = [
    "/assets/index-AbCd1234.js",
    "/assets/boot-vendor-EfGh5678.js",
    "/assets/boot-kernel-IjKl9012.js",
    "/assets/boot-ui-MnOp3456.js",
    "/assets/routes/hall-QrSt7890.js",
    "/assets/routes/vault-UvWx1234.js",
    "/assets/routes/passport-YzAb5678.js",
    "/assets/routes/workshop-CdEf9012.js",
    "/assets/ondemand/Adobe-CNS1-0-GhIj3456.js",
    "/assets/ondemand/pdf-KlMn7890.js",
  ];

  class Request {
    readonly url: string;
    constructor(url: string) {
      this.url = new URL(url, origin).href;
    }
  }

  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => {},
    location: { origin },
  };
  const shell = {
    ok: true,
    body: '<!doctype html><main id="app"></main>',
    headers: { get: () => "text/html; charset=utf-8" },
    clone() {
      return shell;
    },
  };
  const fetch = async (input: string | { url: string }) => {
    const path = typeof input === "string" ? input : new URL(input.url).pathname;
    if (path === "/precache.json") return { ok: true, json: async () => listed };
    if (path === "/") return shell;
    return { ok: false };
  };
  runInNewContext(SOURCE, { self, caches: { open: async () => cache }, fetch, Request, URL, Promise, Math, setTimeout, clearTimeout });

  let installDone: Promise<unknown> = Promise.resolve();
  listeners.get("install")?.({
    waitUntil: (work: Promise<unknown>) => {
      installDone = work;
    },
  });
  await installDone;

  expect(added.sort()).toEqual([
    "/",
    "/assets/boot-kernel-IjKl9012.js",
    "/assets/boot-ui-MnOp3456.js",
    "/assets/boot-vendor-EfGh5678.js",
    "/assets/index-AbCd1234.js",
  ]);

  trackingIdle = true;
  let idleDone: Promise<unknown> = Promise.resolve();
  listeners.get("message")?.({
    data: { type: "pol:idle" },
    waitUntil: (work: Promise<unknown>) => {
      idleDone = work;
    },
  });
  await idleDone;

  expect(peakIdleInFlight).toBeLessThanOrEqual(2);
  expect(added).toContain("/assets/routes/hall-QrSt7890.js");
  expect(added).toContain("/assets/routes/vault-UvWx1234.js");
  expect(added).toContain("/assets/routes/passport-YzAb5678.js");
  expect(added).toContain("/assets/routes/workshop-CdEf9012.js");
  expect(added).not.toContain("/assets/ondemand/Adobe-CNS1-0-GhIj3456.js");
  expect(added).not.toContain("/assets/ondemand/pdf-KlMn7890.js");
});

test("cached shell HTML returns immediately on slow network while revalidating in background", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const makeRes = (body: string, type: string) => ({
    ok: true,
    status: 200,
    body,
    type,
    headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? type : null) },
    clone() {
      return makeRes(body, type);
    },
    json: async () => [],
  });
  const stored = new Map<string, ReturnType<typeof makeRes>>([
    ["/", makeRes('<!doctype html><title>Cached Shell</title><main id="app"></main>', "text/html; charset=utf-8")],
  ]);
  const cache = {
    add: async () => {},
    put: async (key: string | { url: string }, res: ReturnType<typeof makeRes>) => {
      stored.set(typeof key === "string" ? key : key.url, res);
    },
    match: async (key: string | { url: string }) => stored.get(typeof key === "string" ? key : key.url),
    keys: async () => [],
    delete: async () => true,
  };
  class Request {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    constructor(url: string, init?: { mode?: string; cache?: string }) {
      this.url = new URL(url, origin).href;
      this.mode = init?.mode ?? "cors";
    }
  }
  const fetched: string[] = [];
  const resolvers = new Map<string, (res: ReturnType<typeof makeRes>) => void>();
  const fetch = (req: Request | string) => {
    const url = typeof req === "string" ? req : req.url;
    fetched.push(url);
    if (url.endsWith("/precache.json")) {
      return Promise.resolve(makeRes("[]", "application/json"));
    }
    return new Promise<ReturnType<typeof makeRes>>((resolve) => {
      resolvers.set(url, resolve);
    });
  };
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => {},
    location: { origin },
  };
  runInNewContext(SOURCE, {
    self,
    caches: { open: async () => cache },
    fetch,
    Request,
    Response: { error: () => ({ ok: false }) },
    URL,
    Promise,
    setTimeout,
    clearTimeout,
  });

  const waits: Promise<unknown>[] = [];
  let pageAnswer: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes("", ""));
  listeners.get("fetch")?.({
    request: new Request(`${origin}/events`, { mode: "navigate" }),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      pageAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });

  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("sw stalled on slow network")), 250));
  const pageRes = await Promise.race([pageAnswer, timeout]);

  expect(pageRes.body).toContain("Cached Shell");
  expect(fetched).toContain(`${origin}/events`);

  resolvers.get(`${origin}/events`)?.(
    makeRes('<!doctype html><title>Fresh Shell</title><main id="app"></main>', "text/html; charset=utf-8"),
  );
  await Promise.all(waits);

  expect(stored.get("/")?.body).toContain("Fresh Shell");
});

test("navigation holds off precache refresh until pol:idle and deduplicates in-flight hashed asset fetches", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const stored = new Map<string, { ok: boolean; body: string; type: string; clone: () => unknown }>();
  const networkHits = new Map<string, number>();

  const makeRes = (body: string, type: string) => {
    const res = {
      ok: true,
      body,
      type,
      headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? type : null) },
      clone: () => makeRes(body, type),
      json: async () => JSON.parse(body),
    };
    return res;
  };

  const listed = ["/assets/boot-shell-AbCd1234.js", "/assets/sqlite3-CsziU1lZ.wasm"];

  const fetch = async (req: { url?: string } | string) => {
    const href = new URL(typeof req === "string" ? req : (req.url ?? "/"), origin).href;
    const pathname = new URL(href).pathname;
    networkHits.set(pathname, (networkHits.get(pathname) ?? 0) + 1);
    await new Promise((r) => setTimeout(r, 15));
    if (pathname === "/precache.json") return makeRes(JSON.stringify(listed), "application/json");
    if (pathname === "/") return makeRes('<!doctype html><title>Pol</title><main id="app"></main>', "text/html; charset=utf-8");
    return makeRes("export default 1;", "application/javascript");
  };

  const cache = {
    add: async (request: { url: string }) => {
      const res = await fetch(request);
      stored.set(request.url, res);
    },
    put: async (key: { url?: string } | string, res: { ok: boolean; body: string; type: string; clone: () => unknown }) => {
      const href = typeof key === "string" ? new URL(key, origin).href : (key.url ?? "");
      stored.set(href, res);
    },
    match: async (key: { url?: string } | string) => {
      const href = typeof key === "string" ? new URL(key, origin).href : (key.url ?? "");
      return stored.get(href);
    },
    keys: async () => [...stored.keys()].map((url) => ({ url })),
    delete: async (req: { url: string }) => stored.delete(req.url),
  };

  class Request {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    constructor(url: string, init?: { mode?: string; cache?: string }) {
      this.url = new URL(url, origin).href;
      this.mode = init?.mode ?? "cors";
    }
  }

  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => {},
    location: { origin },
  };

  runInNewContext(SOURCE, {
    self,
    caches: { open: async () => cache },
    fetch,
    Request,
    Response: { error: () => ({ ok: false }) },
    URL,
    Promise,
    Math,
    setTimeout,
    clearTimeout,
  });

  const navWaits: Promise<unknown>[] = [];
  let navAnswer: Promise<{ body: string }> = Promise.resolve({ body: "" });
  listeners.get("fetch")?.({
    request: new Request("https://zuchiangmai.com/", { mode: "navigate" }),
    respondWith: (p: Promise<{ body: string }>) => {
      navAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => navWaits.push(w),
  });

  const html = await navAnswer;
  expect(html.body).toContain("<!doctype html>");
  await new Promise((r) => setTimeout(r, 40));
  expect(networkHits.get("/precache.json") ?? 0).toBe(0);
  expect(networkHits.get("/assets/sqlite3-CsziU1lZ.wasm") ?? 0).toBe(0);

  let firstAsset: Promise<{ body: string }> = Promise.resolve({ body: "" });
  let secondAsset: Promise<{ body: string }> = Promise.resolve({ body: "" });
  listeners.get("fetch")?.({
    request: new Request("https://zuchiangmai.com/assets/boot-shell-AbCd1234.js"),
    respondWith: (p: Promise<{ body: string }>) => {
      firstAsset = p;
    },
    waitUntil: () => {},
  });
  listeners.get("fetch")?.({
    request: new Request("https://zuchiangmai.com/assets/boot-shell-AbCd1234.js"),
    respondWith: (p: Promise<{ body: string }>) => {
      secondAsset = p;
    },
    waitUntil: () => {},
  });

  await Promise.all([firstAsset, secondAsset]);
  expect(networkHits.get("/assets/boot-shell-AbCd1234.js")).toBe(1);

  let idleDone: Promise<unknown> = Promise.resolve();
  listeners.get("message")?.({
    data: { type: "pol:idle" },
    waitUntil: (w: Promise<unknown>) => {
      idleDone = w;
    },
  });
  await Promise.all([idleDone, ...navWaits]);

  expect(networkHits.get("/precache.json")).toBe(1);
  expect(networkHits.get("/assets/boot-shell-AbCd1234.js")).toBe(1);
  expect(networkHits.get("/assets/sqlite3-CsziU1lZ.wasm")).toBe(1);
});

test("reload navigation fetches fresh HTML on first reload while background refresh keeps active hashed chunks and notifies clients", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const posted: unknown[] = [];
  const makeRes = (body: string, type = "application/javascript") => ({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => (name.toLowerCase() === "content-type" ? type : null),
    },
    clone() {
      return makeRes(body, type);
    },
    body,
    json: async () => JSON.parse(body),
  });
  const stored = new Map<string, ReturnType<typeof makeRes>>([
    ["/", makeRes('<!doctype html><title>Old Shell</title><main id="app"></main>', "text/html; charset=utf-8")],
    [`${origin}/favicon.ico`, makeRes("city", "image/x-icon")],
    [`${origin}/assets/routes/old-route-AbCd1234.js`, makeRes("export const oldRoute = 1;")],
  ]);
  const cache = {
    add: async (req: SwRequest | string) => {
      const request = typeof req === "string" ? new SwRequest(`${origin}${req}`) : req;
      const pathname = new URL(request.url, origin).pathname;
      if (pathname === "/precache.json") return;
      stored.set(`${origin}${pathname}`, makeRes(`fresh-${pathname}`));
    },
    put: async (key: SwRequest | string, res: ReturnType<typeof makeRes>) => {
      const url = typeof key === "string" ? key : key.url;
      stored.set(url, res);
    },
    delete: async (key: SwRequest | string) => {
      const url = typeof key === "string" ? key : key.url;
      return stored.delete(url);
    },
    keys: async () => [...stored.keys()].map((url) => ({ url: url.startsWith("http") ? url : `${origin}${url}` })),
    match: async (req: SwRequest | string) => {
      const raw = typeof req === "string" ? req : req.url;
      return stored.get(raw);
    },
  };
  class SwRequest {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    readonly cache: RequestCache;
    constructor(input: string, init?: { mode?: string; cache?: RequestCache }) {
      this.url = new URL(input, origin).href;
      this.mode = init?.mode ?? "cors";
      this.cache = init?.cache ?? "default";
    }
  }
  let shellDelayMs = 3_400;
  let online = true;
  let timers: { ms: number; fn: () => void; real?: ReturnType<typeof setTimeout> }[] = [];
  const fakeSetTimeout = (fn: () => void, ms = 0) => {
    const entry: { ms: number; fn: () => void; real?: ReturnType<typeof setTimeout> } = { ms, fn };
    if (ms < 3_000) {
      entry.real = setTimeout(() => {
        timers = timers.filter((t) => t !== entry);
        fn();
      }, 5);
    }
    timers.push(entry);
    return entry;
  };
  const fakeClearTimeout = (handle: unknown) => {
    const found = timers.find((t) => t === handle);
    if (found?.real !== undefined) clearTimeout(found.real);
    timers = timers.filter((t) => t !== handle);
  };
  runInNewContext(SOURCE, {
    self: {
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: async () => {},
      clients: {
        claim: async () => {},
        matchAll: async () => [{ url: `${origin}/`, postMessage: (msg: unknown) => void posted.push(msg) }],
      },
      location: { origin },
    },
    caches: {
      keys: async () => ["pol-page-v1"],
      open: async () => cache,
      delete: async () => false,
    },
    fetch: async (input: SwRequest | string) => {
      if (!online) throw new TypeError("offline");
      const url = typeof input === "string" ? input : input.url;
      const u = new URL(url, origin);
      if (u.pathname === "/precache.json") {
        return makeRes(JSON.stringify(["/assets/boot-NewHash99.js", "/assets/routes/new-route-EfGh5678.js"]), "application/json");
      }
      if (u.pathname === "/") {
        await Promise.resolve();
        for (const t of [...timers]) if (t.ms > 0 && t.ms <= shellDelayMs) t.fn();
        return makeRes('<!doctype html><title>New Shell</title><main id="app"></main>', "text/html; charset=utf-8");
      }
      return makeRes(`fresh-${u.pathname}`);
    },
    Request: SwRequest,
    Response: { error: () => ({ ok: false }) },
    URL,
    Promise,
    Set,
    Map,
    Math,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });

  const bgWaits: Promise<unknown>[] = [];
  let coldAnswer: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes(""));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/`, { mode: "navigate", cache: "default" }),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      coldAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => bgWaits.push(w),
  });
  expect((await coldAnswer).body).toContain("Old Shell");
  await new Promise<void>((r) => queueMicrotask(() => queueMicrotask(r)));
  for (const t of [...timers]) if (t.ms === 1200) t.fn();
  await Promise.all(bgWaits.splice(0));

  expect(stored.get("/")?.body).toContain("New Shell");
  expect(stored.has(`${origin}/assets/routes/old-route-AbCd1234.js`)).toBe(true);
  expect(stored.get(`${origin}/favicon.ico`)?.body).toBe("city");
  expect(posted).toContainEqual({ type: "pol:stale" });

  stored.set("/", makeRes('<!doctype html><title>Stale Again</title><main id="app"></main>', "text/html; charset=utf-8"));
  shellDelayMs = 100;
  let reloadAnswer: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes(""));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/`, { mode: "navigate", cache: "reload" }),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      reloadAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => bgWaits.push(w),
  });
  expect((await reloadAnswer).body).toContain("New Shell");

  online = false;
  let offlineReload: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes(""));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/`, { mode: "navigate", cache: "reload" }),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      offlineReload = p;
    },
    waitUntil: () => {},
  });
  expect((await offlineReload).body).toContain("New Shell");
});

test("standalone web manifests declare stable app ids, English metadata, and navigate-existing launch_handler so captured links reuse the PWA window", () => {
  const han = /[\u3400-\u9fff\uf900-\ufaff]/;
  const mainManifest = JSON.parse(readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8")) as {
    name?: string;
    short_name?: string;
    description?: string;
    lang?: string;
    id?: string;
    launch_handler?: { client_mode?: string | string[] };
  };
  const healthManifest = JSON.parse(readFileSync(new URL("../public/health.webmanifest", import.meta.url), "utf8")) as {
    name?: string;
    short_name?: string;
    description?: string;
    lang?: string;
    id?: string;
    launch_handler?: { client_mode?: string | string[] };
  };
  expect(mainManifest.id).toBe("/");
  expect(mainManifest.lang).toBe("en");
  expect(mainManifest.name).toBe("Polis");
  expect(mainManifest.short_name).toBe("Polis");
  expect(mainManifest.description).toBeTruthy();
  expect(han.test(`${mainManifest.name} ${mainManifest.short_name} ${mainManifest.description}`)).toBe(false);
  expect(mainManifest.launch_handler).toEqual({ client_mode: ["navigate-existing", "auto"] });
  expect(healthManifest.id).toBe("/health");
  expect(healthManifest.lang).toBe("en");
  expect(healthManifest.name).toBe("Polis Health");
  expect(healthManifest.short_name).toBe("Polis Health");
  expect(healthManifest.description).toBeTruthy();
  expect(han.test(`${healthManifest.name} ${healthManifest.short_name} ${healthManifest.description}`)).toBe(false);
  expect(healthManifest.launch_handler).toEqual({ client_mode: ["navigate-existing", "auto"] });
});

test("captive-portal HTML and cross-origin login redirects never poison '/' and serve the cached shell when available while returning the portal uncached on a cold first visit", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  type MockRes = {
    ok: boolean;
    status: number;
    url: string;
    body: string;
    headers: { get: (name: string) => string | null };
    text: () => Promise<string>;
    json: () => Promise<unknown>;
    clone: () => MockRes;
  };
  const makeRes = (body: string, type: string, url = `${origin}/`, status = 200): MockRes => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    body,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? type : null) },
    text: async () => body,
    json: async () => JSON.parse(body),
    clone: () => makeRes(body, type, url, status),
  });
  const stored = new Map<string, MockRes>();
  const cache = {
    add: async (req: { url: string } | string) => {
      const target = typeof req === "string" ? new URL(req, origin).href : req.url;
      const res = await fetch(target);
      if (res.ok) stored.set(new URL(target).pathname === "/" ? "/" : target, res);
    },
    put: async (key: { url: string } | string, res: MockRes) => {
      const k = typeof key === "string" ? key : new URL(key.url).pathname === "/" ? "/" : key.url;
      stored.set(k, res);
    },
    match: async (key: { url: string } | string) => {
      const k = typeof key === "string" ? key : new URL(key.url).pathname === "/" ? "/" : key.url;
      return stored.get(k);
    },
    keys: async () => [...stored.keys()].map((k) => ({ url: k.startsWith("http") ? k : `${origin}${k}` })),
    delete: async (key: { url: string } | string) => {
      const k = typeof key === "string" ? key : new URL(key.url).pathname === "/" ? "/" : key.url;
      return stored.delete(k);
    },
  };
  class SwRequest {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    readonly cache: RequestCache;
    constructor(input: string, init?: { mode?: string; cache?: RequestCache }) {
      this.url = new URL(input, origin).href;
      this.mode = init?.mode ?? "cors";
      this.cache = init?.cache ?? "default";
    }
  }
  let mode: "portal" | "redirect" | "valid" = "portal";
  const portalHtml = "<html><body>Venue Wi-Fi Login</body></html>";
  const validHtml = '<!doctype html><title>Pol Shell</title><main id="app"></main>';
  const fetch = async (input: SwRequest | string): Promise<MockRes> => {
    const href = typeof input === "string" ? new URL(input, origin).href : input.url;
    const pathname = new URL(href).pathname;
    if (mode === "portal") {
      return makeRes(portalHtml, "text/html; charset=utf-8", href);
    }
    if (mode === "redirect") {
      return makeRes('<html><body><main id="app"></main></body></html>', "text/html; charset=utf-8", "http://10.0.0.1/login");
    }
    if (pathname === "/precache.json") return makeRes("[]", "application/json", href);
    return makeRes(validHtml, "text/html; charset=utf-8", href);
  };
  runInNewContext(SOURCE, {
    self: {
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: async () => {},
      location: { origin },
    },
    caches: { open: async () => cache },
    fetch,
    Request: SwRequest,
    Response: { error: () => makeRes("", "text/plain", `${origin}/`, 504) },
    URL,
    Promise,
    Set,
    Map,
    Math,
    setTimeout,
    clearTimeout,
  });

  let installWork: Promise<unknown> = Promise.resolve();
  listeners.get("install")?.({ waitUntil: (w: Promise<unknown>) => (installWork = w) });
  await installWork;
  expect(stored.get("/")).toBeUndefined();

  const navigate = async (path: string, reqCache: RequestCache = "default"): Promise<MockRes> => {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<MockRes> = Promise.resolve(makeRes("", "text/plain"));
    listeners.get("fetch")?.({
      request: new SwRequest(`${origin}${path}`, { mode: "navigate", cache: reqCache }),
      respondWith: (p: Promise<MockRes>) => {
        answer = p;
      },
      waitUntil: (w: Promise<unknown>) => waits.push(w),
    });
    const out = await answer;
    await Promise.all(waits);
    return out;
  };

  const coldPortal = await navigate("/");
  expect(coldPortal.body).toBe(portalHtml);
  expect(stored.get("/")).toBeUndefined();

  mode = "redirect";
  const coldRedirect = await navigate("/events");
  expect(coldRedirect.url).toBe("http://10.0.0.1/login");
  expect(stored.get("/")).toBeUndefined();

  mode = "valid";
  const seeded = await navigate("/");
  expect(seeded.body).toBe(validHtml);
  expect(stored.get("/")?.body).toBe(validHtml);

  for (const hostile of ["portal", "redirect"] as const) {
    mode = hostile;
    const bgRes = await navigate("/events", "default");
    expect(bgRes.body).toBe(validHtml);
    expect(stored.get("/")?.body).toBe(validHtml);

    const reloadRes = await navigate("/events", "reload");
    expect(reloadRes.body).toBe(validHtml);
    expect(stored.get("/")?.body).toBe(validHtml);

    let refreshWork: Promise<unknown> = Promise.resolve();
    listeners.get("message")?.({
      data: { type: "pol:refresh" },
      waitUntil: (w: Promise<unknown>) => (refreshWork = w),
    });
    await refreshWork;
    expect(stored.get("/")?.body).toBe(validHtml);
  }
});

test("host 502 and 503 during pol:refresh and reload preserve and serve the cached shell and non-hashed files", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  type MockRes = {
    ok: boolean;
    status: number;
    url: string;
    body: string;
    headers: { get: (name: string) => string | null };
    text: () => Promise<string>;
    json: () => Promise<unknown>;
    clone: () => MockRes;
  };
  const makeRes = (body: string, type: string, status = 200, url = `${origin}/`): MockRes => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    body,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? type : null) },
    text: async () => body,
    json: async () => JSON.parse(body),
    clone: () => makeRes(body, type, status, url),
  });
  const validHtml = '<!doctype html><title>Kept Shell</title><main id="app"></main>';
  const keptManifest = '{"name":"Polis"}';
  const stored = new Map<string, MockRes>([
    ["/", makeRes(validHtml, "text/html; charset=utf-8")],
    [`${origin}/manifest.webmanifest`, makeRes(keptManifest, "application/manifest+json", 200, `${origin}/manifest.webmanifest`)],
  ]);
  const cache = {
    add: async () => {},
    put: async (key: { url: string } | string, res: MockRes) => {
      const k = typeof key === "string" ? key : new URL(key.url).pathname === "/" ? "/" : key.url;
      stored.set(k, res);
    },
    match: async (key: { url: string } | string) => {
      const k = typeof key === "string" ? key : new URL(key.url).pathname === "/" ? "/" : key.url;
      return stored.get(k);
    },
    keys: async () => [...stored.keys()].map((k) => ({ url: k.startsWith("http") ? k : `${origin}${k}` })),
    delete: async (key: { url: string } | string) => {
      const k = typeof key === "string" ? key : new URL(key.url).pathname === "/" ? "/" : key.url;
      return stored.delete(k);
    },
  };
  class SwRequest {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    readonly cache: RequestCache;
    constructor(input: string, init?: { mode?: string; cache?: RequestCache }) {
      this.url = new URL(input, origin).href;
      this.mode = init?.mode ?? "cors";
      this.cache = init?.cache ?? "default";
    }
  }
  let status = 502;
  let throwNetwork = false;
  const fetch = async (input: SwRequest | string): Promise<MockRes> => {
    if (throwNetwork) throw new TypeError("network down");
    const href = typeof input === "string" ? new URL(input, origin).href : input.url;
    return makeRes("<html><body>Bad Gateway</body></html>", "text/html; charset=utf-8", status, href);
  };
  runInNewContext(SOURCE, {
    self: {
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: async () => {},
      location: { origin },
    },
    caches: { open: async () => cache },
    fetch,
    Request: SwRequest,
    Response: { error: () => makeRes("", "text/plain", 504) },
    URL,
    Promise,
    Set,
    Map,
    Math,
    setTimeout,
    clearTimeout,
  });

  let refreshWork: Promise<unknown> = Promise.resolve();
  listeners.get("message")?.({
    data: { type: "pol:refresh" },
    waitUntil: (w: Promise<unknown>) => (refreshWork = w),
  });
  await refreshWork;
  expect(stored.get("/")?.body).toBe(validHtml);

  status = 503;
  const waits: Promise<unknown>[] = [];
  let reloadNav: Promise<MockRes> = Promise.resolve(makeRes("", "text/plain"));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/plaza`, { mode: "navigate", cache: "reload" }),
    respondWith: (p: Promise<MockRes>) => {
      reloadNav = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });
  expect((await reloadNav).body).toBe(validHtml);
  await Promise.all(waits);
  expect(stored.get("/")?.body).toBe(validHtml);

  let reloadFile502: Promise<MockRes> = Promise.resolve(makeRes("", "text/plain"));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/manifest.webmanifest`, { mode: "cors", cache: "reload" }),
    respondWith: (p: Promise<MockRes>) => {
      reloadFile502 = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });
  expect((await reloadFile502).body).toBe(keptManifest);

  throwNetwork = true;
  let reloadFileOffline: Promise<MockRes> = Promise.resolve(makeRes("", "text/plain"));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/manifest.webmanifest`, { mode: "cors", cache: "reload" }),
    respondWith: (p: Promise<MockRes>) => {
      reloadFileOffline = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });
  expect((await reloadFileOffline).body).toBe(keptManifest);
});

test("site icons and the install manifest refresh immediately, including direct navigations, and keep the last good copy offline", async () => {
  const origin = "https://city.test";
  const listeners = new Map<string, (event: unknown) => void>();
  const response = (body: string, type: string) => new Response(body, { headers: { "content-type": type } });
  const shell = response('<main id="app"></main>', "text/html");
  const stored = new Map([[`${origin}/`, shell]]);
  const href = (key: Request | string) => new URL(typeof key === "string" ? key : key.url, origin).href;
  const cache = {
    match: async (key: Request | string) => stored.get(href(key))?.clone(),
    put: async (key: Request | string, value: Response) => void stored.set(href(key), value),
  };
  let mode: "online" | "offline" | "portal" | "stalled" = "online";
  runInNewContext(SOURCE, {
    self: { location: { origin }, addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) },
    caches: { open: async () => cache },
    fetch: async (req: Request) => {
      if (mode === "offline") throw new TypeError("offline");
      if (mode === "portal") return shell.clone();
      if (mode === "stalled") return new Promise(() => {});
      return response(new URL(req.url).search || "updated", req.url.includes("webmanifest") ? "application/manifest+json" : "image/png");
    },
    Response,
    URL,
    Promise,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, mode === "stalled" ? 0 : ms),
    clearTimeout,
  });
  const read = async (path: string, navigation = false) => {
    const waits: Promise<unknown>[] = [];
    let result: Promise<Response> = Promise.resolve(Response.error());
    listeners.get("fetch")?.({
      request: { url: origin + path, method: "GET", mode: navigation ? "navigate" : "cors" },
      respondWith: (value: Promise<Response>) => (result = value),
      waitUntil: (work: Promise<unknown>) => waits.push(work),
    });
    const res = await result;
    await Promise.all(waits);
    return res;
  };
  const paths = [
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/apple-touch-icon-precomposed.png",
    "/icon-180.png",
    "/icon-192.png",
    "/icon-512.png",
    "/manifest.webmanifest",
  ];
  for (const path of paths) {
    stored.set(origin + path, response("previous", path.includes("webmanifest") ? "application/manifest+json" : "image/png"));
    mode = "online";
    expect(await (await read(path, true)).text(), path).toBe("updated");
    expect(await (await read(`${path}?v=new`)).text(), path).toBe("?v=new");
    expect(stored.has(`${origin + path}?v=new`)).toBe(false);
    for (const failure of ["offline", "portal", "stalled"] as const) {
      mode = failure;
      expect(await (await read(`${path}?v=next`, true)).text(), path).toBe("?v=new");
    }
  }
  expect(stored.get(`${origin}/`)).toBe(shell);
  mode = "offline";
  expect(await (await read("/apple-touch-icon.png")).text()).toBe("?v=new");
  stored.set(`${origin}/health-icon-192.png`, response("health", "image/png"));
  mode = "online";
  expect(await (await read("/health-icon-192.png")).text()).toBe("health");
  mode = "portal";
  stored.clear();
  expect((await read("/favicon.ico", true)).ok).toBe(false);
});

test("personal /@handle and route preview pages keep their own head, never poison '/', and evict a poisoned '/' cache", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const htmlRes = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
  const cityShell =
    '<!doctype html><head><title>ZuChiangMai</title><meta property="og:site_name" content="ZuChiangMai"><link rel="canonical" href="https://zuchiangmai.com/"></head><body><main id="app"></main></body>';
  const kitHtml =
    '<!doctype html><head><title>Kit Mah</title><meta name="author" content="Kit Mah"><meta property="og:site_name" content="Kit Mah"><meta property="og:url" content="https://zuchiangmai.com/@kitmah"><link rel="canonical" href="https://zuchiangmai.com/@kitmah"></head><body><main id="app"></main></body>';
  const ivanHtml =
    '<!doctype html><head><title>Ivan Morgunov</title><meta name="author" content="Ivan Morgunov"><meta property="og:site_name" content="Ivan Morgunov"><meta property="og:url" content="https://zuchiangmai.com/@ivanmorgunov"><link rel="canonical" href="https://zuchiangmai.com/@ivanmorgunov"></head><body><main id="app"></main></body>';
  const eventPreviewHtml =
    '<!doctype html><head><title>Longevity Talk · ZuChiangMai</title><meta property="og:site_name" content="ZuChiangMai"><meta property="og:title" content="Longevity Talk"><link rel="canonical" href="https://zuchiangmai.com/events/longevity-talk"></head><body><main id="app"></main></body>';

  class SwRequest {
    readonly url: string;
    readonly method = "GET";
    readonly mode: string;
    readonly cache: RequestCache;
    constructor(input: string, init?: { mode?: string; cache?: RequestCache }) {
      this.url = new URL(input, origin).href;
      this.mode = init?.mode ?? "cors";
      this.cache = init?.cache ?? "default";
    }
  }
  const stored = new Map<string, Response>([[`${origin}/`, htmlRes(kitHtml)]]);
  const href = (key: SwRequest | string) => new URL(typeof key === "string" ? key : key.url, origin).href;
  const cache = {
    add: async () => {},
    match: async (key: SwRequest | string) => stored.get(href(key))?.clone(),
    put: async (key: SwRequest | string, value: Response) => void stored.set(href(key), value),
    keys: async () => [...stored.keys()].map((url) => ({ url })),
    delete: async (key: SwRequest | string) => stored.delete(href(key)),
  };
  let offline = false;
  runInNewContext(SOURCE, {
    self: { location: { origin }, addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) },
    caches: { open: async () => cache },
    fetch: async (input: SwRequest | string) => {
      if (offline) throw new TypeError("offline");
      const url = new URL(typeof input === "string" ? input : input.url, origin);
      if (url.pathname === "/precache.json") return new Response("[]", { headers: { "content-type": "application/json" } });
      if (url.pathname === "/@kitmah") return htmlRes(kitHtml);
      if (url.pathname === "/@ivanmorgunov") return htmlRes(ivanHtml);
      if (url.pathname === "/events/longevity-talk") return htmlRes(eventPreviewHtml);
      return htmlRes(cityShell);
    },
    Request: SwRequest,
    Response,
    URL,
    Promise,
    Set,
    Map,
    Math,
    setTimeout,
    clearTimeout,
  });

  const navigate = async (path: string, reqCache: RequestCache = "default") => {
    const waits: Promise<unknown>[] = [];
    let result: Promise<Response> = Promise.resolve(Response.error());
    listeners.get("fetch")?.({
      request: new SwRequest(`${origin}${path}`, { mode: "navigate", cache: reqCache }),
      respondWith: (value: Promise<Response>) => (result = value),
      waitUntil: (work: Promise<unknown>) => waits.push(work),
    });
    const res = await result;
    await Promise.all(waits);
    return res.text();
  };

  expect(await navigate("/@ivanmorgunov")).toBe(ivanHtml);
  expect(await stored.get(`${origin}/`)?.clone().text()).toBe(cityShell);

  expect(await navigate("/@kitmah")).toBe(kitHtml);
  expect(await stored.get(`${origin}/`)?.clone().text()).toBe(cityShell);

  expect(await navigate("/")).toBe(cityShell);
  const ssrPoisonedHome =
    '<!doctype html><head><title>ZuChiangMai</title><link rel="canonical" href="https://zuchiangmai.com/"></head><body><main id="app"><article data-pol-ssr="1"><h1>ZuChiangMai</h1></article></main></body>';
  stored.set(`${origin}/`, htmlRes(ssrPoisonedHome));
  expect(await navigate("/")).toBe(cityShell);
  expect(await stored.get(`${origin}/`)?.clone().text()).toBe(cityShell);
  expect(await navigate("/events/longevity-talk", "reload")).toBe(eventPreviewHtml);
  expect(await stored.get(`${origin}/`)?.clone().text()).toBe(cityShell);

  offline = true;
  expect(await navigate("/@ivanmorgunov")).toBe(cityShell);
}, 15_000);

const bootScript = "/assets/city-shell-B7fNR51Y.js";
const bootStyle = "/assets/boot-shell-ZZzz1234.css";
const goodScript = "export const ready = true;";
const scriptHash = `sha256-${createHash("sha256").update(goodScript).digest("base64")}`;

const routeScript = "/assets/routes/tag-input-B2brpFN0.js";
const routeStyle = "/assets/routes/tag-input-DCe0B-x9.css";
const goodStyle = ".tag { display: block; }";
const styleHash = `sha256-${createHash("sha256").update(goodStyle).digest("base64")}`;

function bootWorker(openPages: readonly string[] = []) {
  const origin = "https://test.invalid";
  const listeners = new Map<string, (event: unknown) => void>();
  const assets = { [bootScript]: scriptHash, [bootStyle]: "sha256-style" };
  const routeAssets = { [routeScript]: scriptHash, [routeStyle]: styleHash };
  const negative = new Set<string>();
  const stored = new Map<string, Response>();
  const fetched: { path: string; integrity: string; cache: RequestCache }[] = [];
  const network = new Map<string, Response | string>();
  class LocalRequest extends Request {
    constructor(url: string, init?: RequestInit) {
      super(new URL(url, origin), init);
    }
  }
  const pathOf = (req: Request | string) => new URL(typeof req === "string" ? req : req.url, origin).pathname;
  const fetch = async (input: Request | string, init?: RequestInit) => {
    const path = pathOf(input);
    if (path === "/precache.json") return Response.json([...Object.keys(assets), ...Object.keys(routeAssets)]);
    if (path === "/") return Response.error();
    const req = new Request(typeof input === "string" ? new URL(input, origin) : input, init);
    fetched.push({ path, integrity: req.integrity, cache: req.cache });
    if (negative.has(path) && req.cache !== "reload") return new Response("missing", { status: 404 });
    const res = network.get(path);
    if (typeof res === "string") return globalThis.fetch(`data:text/javascript,${encodeURIComponent(res)}`, { integrity: req.integrity });
    if (!res) throw new Error("offline");
    return res.clone();
  };
  const cache = {
    add: async (req: Request) => stored.set(pathOf(req), await fetch(req)),
    match: async (req: Request) => stored.get(pathOf(req))?.clone(),
    put: async (req: Request, res: Response) => stored.set(pathOf(req), res),
    keys: async () => [...stored.keys()].map((path) => new LocalRequest(path)),
    delete: async (req: Request) => stored.delete(pathOf(req)),
  };
  const self = {
    __POL_BOOT_ASSETS__: assets,
    __POL_MODULE_ASSETS__: routeAssets,
    clients: { matchAll: async () => openPages.map((url) => ({ url })) },
    location: { origin },
    skipWaiting: async () => {},
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
  };
  const caches = {
    open: async (name: string) => {
      expect(name).toBe("pol-page-v1");
      return cache;
    },
  };
  runInNewContext(SOURCE, { self, caches, fetch, Request: LocalRequest, Response, URL, setTimeout, clearTimeout, crypto, btoa });
  const install = () => {
    let done: Promise<unknown> | undefined;
    listeners.get("install")?.({ waitUntil: (p: Promise<unknown>) => (done = p) });
    return done;
  };
  const load = (path: string) => {
    let response: Promise<Response> | undefined;
    listeners.get("fetch")?.({
      request: new LocalRequest(path),
      respondWith: (p: Promise<Response>) => (response = p),
      waitUntil: () => {},
    });
    return response;
  };
  const idle = () => {
    let done: Promise<unknown> | undefined;
    listeners.get("message")?.({ data: { type: "pol:idle" }, waitUntil: (p: Promise<unknown>) => (done = p) });
    return done;
  };
  return { fetched, stored, network, install, load, negative, idle };
}

const bootJs = (body: string) => new Response(body, { headers: { "Content-Type": "application/javascript; charset=utf-8" } });

test("a damaged cached city script is replaced without touching any other file and works offline thereafter", async () => {
  const { stored, network, load, fetched } = bootWorker();
  const media = new Response("test data");
  stored.set("/media/picture", media);
  stored.set(bootScript, bootJs(""));
  network.set(bootScript, goodScript);
  expect(await (await load(bootScript))?.text()).toBe(goodScript);
  expect(fetched).toEqual([{ path: bootScript, integrity: scriptHash, cache: "reload" }]);
  network.clear();
  expect(await (await load(bootScript))?.text()).toBe(goodScript);
  expect(fetched).toHaveLength(1);
  expect(stored.get("/media/picture")).toBe(media);
});

test("boot precache checks integrity, rejects empty scripts and keeps good styles offline", async () => {
  const { stored, network, load, install, fetched } = bootWorker();
  network.set(bootScript, bootJs(""));
  network.set(bootStyle, new Response("body{}", { headers: { "Content-Type": "text/css" } }));
  await install();
  expect(stored.has(bootScript)).toBe(false);
  expect(fetched).toContainEqual({ path: bootStyle, integrity: "sha256-style", cache: "default" });
  network.clear();
  expect(await (await load(bootStyle))?.text()).toBe("body{}");
});

test.each([
  ["empty", bootJs("")],
  ["portal", new Response("<html>", { headers: { "Content-Type": "text/html" } })],
  ["partial", new Response("export", { status: 206, headers: { "Content-Type": "text/javascript" } })],
  ["no content", new Response(null, { status: 204 })],
  [
    "compressed empty",
    new Response("", { headers: { "Content-Type": "text/javascript", "Content-Encoding": "gzip", "Content-Length": "20" } }),
  ],
] as const)("boot response (%s) is not served as working JavaScript or saved", async (_, invalid) => {
  const { stored, network, load, fetched } = bootWorker();
  network.set(bootScript, invalid);
  expect((await load(bootScript))?.ok).toBe(false);
  expect(stored.has(bootScript)).toBe(false);
  expect(fetched).toEqual([{ path: bootScript, integrity: scriptHash, cache: "default" }]);
});

test("a repair probe reaches the network without going through the worker cache", () => {
  const { stored, load } = bootWorker();
  stored.set(bootScript, bootJs("export const stale = true;"));
  expect(load(`${bootScript}?pol-boot-repair=1`)).toBeUndefined();
});

test("a nonempty wrong build fails native integrity checking and the next load can succeed", async () => {
  const { stored, network, load } = bootWorker();
  network.set(bootScript, "export const wrongBuild = true;");
  await expect(load(bootScript)).rejects.toThrow();
  expect(stored.has(bootScript)).toBe(false);
  network.set(bootScript, goodScript);
  const [a, b] = await Promise.all([load(bootScript), load(bootScript)]);
  expect(await a?.text()).toBe(goodScript);
  expect(await b?.text()).toBe(goodScript);
});

test("offline or failed repair leaves the cache untouched", async () => {
  const { stored, network, load } = bootWorker();
  const bad = new Response("<html>", { headers: { "Content-Type": "text/html" } });
  stored.set(bootScript, bad);
  await expect(load(bootScript)).rejects.toThrow("offline");
  network.set(bootScript, bootJs(""));
  expect((await load(bootScript))?.ok).toBe(false);
  expect(stored.get(bootScript)).toBe(bad);
});

test("a cached negative response for the Demos script and CSS is retried once before the browser rejects the import", async () => {
  const { fetched, network, load, negative } = bootWorker();
  for (const path of [routeScript, routeStyle]) negative.add(path);
  network.set(routeScript, goodScript);
  network.set(routeStyle, new Response(goodStyle, { headers: { "Content-Type": "text/css" } }));
  const [first, second] = await Promise.all([load(routeScript), load(routeScript)]);
  expect(await first?.text()).toBe(goodScript);
  expect(await second?.text()).toBe(goodScript);
  expect(await (await load(routeStyle))?.text()).toBe(goodStyle);
  expect(fetched).toEqual([
    { path: routeScript, integrity: scriptHash, cache: "default" },
    { path: routeScript, integrity: scriptHash, cache: "reload" },
    { path: routeStyle, integrity: styleHash, cache: "default" },
    { path: routeStyle, integrity: styleHash, cache: "reload" },
  ]);
  network.clear();
  expect(await (await load(routeStyle))?.text()).toBe(goodStyle);
  expect(await (await load(routeScript))?.text()).toBe(goodScript);
  expect(fetched).toHaveLength(4);
});

test("corrupt cached JavaScript with a valid MIME type is repaired using this release's bytes", async () => {
  const { stored, network, load, fetched } = bootWorker();
  stored.set(routeScript, bootJs("export const wrongVersion = 1"));
  network.set(routeScript, goodScript);
  expect(await (await load(routeScript))?.text()).toBe(goodScript);
  expect(fetched).toEqual([{ path: routeScript, integrity: scriptHash, cache: "reload" }]);
});

test("an unavailable route never poisons the cache or causes an unbounded repair", async () => {
  const { stored, network, load, fetched } = bootWorker();
  network.set(routeStyle, new Response("<html/>", { headers: { "Content-Type": "text/html" } }));
  expect((await load(routeStyle))?.ok).toBe(false);
  expect(stored.has(routeStyle)).toBe(false);
  expect(fetched).toHaveLength(2);
  expect(load("/release-assets.json")).toBeUndefined();
});

test("idle route installation verifies scripts before keeping them and preserves a working copy offline", async () => {
  const { stored, network, install, idle, load, fetched } = bootWorker();
  network.set(routeScript, "export const wrongVersion = true");
  network.set(routeStyle, new Response(goodStyle, { headers: { "Content-Type": "text/css" } }));
  await install();
  expect(fetched.some((x) => x.path === routeScript)).toBe(false);
  await idle();
  expect(stored.has(routeScript)).toBe(false);
  expect(fetched.some((x) => x.path === routeStyle && x.integrity === styleHash)).toBe(true);
  network.clear();
  expect(await (await load(routeStyle))?.text()).toBe(goodStyle);
});

test("install keeps old hashed routes while an existing page can still open them offline", async () => {
  const pages = ["/demos"];
  const { stored, install, load } = bootWorker(pages);
  const old = "/assets/routes/old-client-AbCd1234.js";
  stored.set(old, bootJs(goodScript));
  await install();
  expect(await (await load(old))?.text()).toBe(goodScript);
  pages.pop();
  await install();
  expect(stored.has(old)).toBe(false);
});
