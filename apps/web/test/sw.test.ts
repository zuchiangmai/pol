import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";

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
  expect(precacheCalls).toBe(0);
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

test("cached shell HTML returns immediately without an extra trip to the host", async () => {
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
  const fetch = async (req: Request | string) => {
    fetched.push(typeof req === "string" ? req : req.url);
    throw new Error("offline");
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
  await Promise.all(waits);
  expect(fetched).toEqual([]);
  expect(stored.get("/")?.body).toContain("Cached Shell");
});

test("navigation deduplicates in-flight hashed assets without fetching unrelated files", async () => {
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

  expect(networkHits.get("/precache.json")).toBeUndefined();
  expect(networkHits.get("/assets/boot-shell-AbCd1234.js")).toBe(1);
  expect(networkHits.get("/assets/sqlite3-CsziU1lZ.wasm")).toBeUndefined();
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
  await expect(installWork).rejects.toThrow("Mismatched release shell");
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

  const isIntercepted = (path: string, mode = "navigate"): boolean => {
    let intercepted = false;
    listeners.get("fetch")?.({
      request: new SwRequest(`${origin}${path}`, { mode }),
      respondWith: (value: Promise<Response>) => {
        intercepted = true;
        value.catch(() => undefined);
      },
      waitUntil: () => {},
    });
    return intercepted;
  };

  expect(isIntercepted("/@ivanmorgunov", "navigate")).toBe(false);
  expect(isIntercepted("/@kitmah", "navigate")).toBe(false);
  expect(isIntercepted("/@kitmah/walking-home", "navigate")).toBe(false);
  expect(isIntercepted("/@kitmah/styles.css", "cors")).toBe(false);

  expect(await navigate("/")).toBe(cityShell);
  const ssrPoisonedHome =
    '<!doctype html><head><title>ZuChiangMai</title><link rel="canonical" href="https://zuchiangmai.com/"></head><body><main id="app"><article data-pol-ssr="1"><h1>ZuChiangMai</h1></article></main></body>';
  stored.set(`${origin}/`, htmlRes(ssrPoisonedHome));
  expect(await navigate("/")).toBe(cityShell);
  expect(await stored.get(`${origin}/`)?.clone().text()).toBe(cityShell);
  expect(await navigate("/events/longevity-talk", "reload")).toBe(eventPreviewHtml);
  expect(await stored.get(`${origin}/`)?.clone().text()).toBe(cityShell);

  offline = true;
  expect(await navigate("/events/longevity-talk")).toBe(cityShell);
  expect(isIntercepted("/@ivanmorgunov", "navigate")).toBe(false);
}, 15_000);

test("top-level navigate passes .xml, .md, .txt, and feed.json straight through and preserves 404/410 HTML responses while offline and 5xx fall back to keptShell", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const makeRes = (body: string, contentType: string, status = 200) => {
    const res = new Response(body, { status, headers: { "content-type": contentType } });
    Object.defineProperty(res, "url", { value: `${origin}/`, configurable: true });
    return res;
  };
  const cityShell =
    '<!doctype html><head><title>ZuChiangMai</title><meta property="og:site_name" content="ZuChiangMai"><link rel="canonical" href="https://zuchiangmai.com/"></head><body><main id="app"></main></body>';
  const missingHtml =
    '<!doctype html><head><title>ZuChiangMai</title><meta name="robots" content="noindex"><meta property="og:site_name" content="ZuChiangMai"></head><body><main id="app"></main></body>';
  const goneHtml =
    '<!doctype html><head><title>Gone</title><meta name="robots" content="noindex"></head><body><main id="app"></main></body>';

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
  const stored = new Map<string, Response>([[`${origin}/`, makeRes(cityShell, "text/html; charset=utf-8")]]);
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
      const withUrl = (res: Response) => {
        Object.defineProperty(res, "url", { value: url.href, configurable: true });
        return res;
      };
      if (url.pathname === "/precache.json") return withUrl(new Response("[]", { headers: { "content-type": "application/json" } }));
      if (url.pathname === "/feed.xml") {
        return withUrl(
          makeRes('<feed xmlns="http://www.w3.org/2005/Atom"><title>City</title></feed>', "application/atom+xml; charset=utf-8"),
        );
      }
      if (url.pathname === "/feed.json") {
        return withUrl(makeRes('{"version":"https://jsonfeed.org/version/1.1"}', "application/feed+json; charset=utf-8"));
      }
      if (url.pathname === "/sitemap.xml") {
        return withUrl(makeRes("<sitemapindex></sitemapindex>", "application/xml; charset=utf-8"));
      }
      if (url.pathname === "/archive/b/walking-home-7a3c812fd0.md") {
        return withUrl(makeRes("# Walking Home\n", "text/markdown; charset=utf-8"));
      }
      if (url.pathname === "/llms.txt") {
        return withUrl(makeRes("# ZuChiangMai\n", "text/plain; charset=utf-8"));
      }
      if (url.pathname === "/events/missing-talk") {
        return withUrl(makeRes(missingHtml, "text/html; charset=utf-8", 404));
      }
      if (url.pathname === "/archive/b/gone-slug") {
        return withUrl(makeRes(goneHtml, "text/html; charset=utf-8", 410));
      }
      if (url.pathname === "/archive/b/ready" || url.pathname === "/archive/b/pending") {
        const res = makeRes("<article>Read</article>", "text/html", url.pathname.endsWith("/ready") ? 200 : 503);
        res.headers.set("x-pol-article", "1");
        return withUrl(res);
      }
      if (url.pathname === "/archive/b/upstream-down") {
        return withUrl(makeRes("<html>503</html>", "text/html; charset=utf-8", 503));
      }
      return withUrl(makeRes(cityShell, "text/html; charset=utf-8"));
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

  const navigateRes = async (path: string, reqCache: RequestCache = "default") => {
    const waits: Promise<unknown>[] = [];
    let result: Promise<Response> = Promise.resolve(Response.error());
    listeners.get("fetch")?.({
      request: new SwRequest(`${origin}${path}`, { mode: "navigate", cache: reqCache }),
      respondWith: (value: Promise<Response>) => (result = value),
      waitUntil: (work: Promise<unknown>) => waits.push(work),
    });
    const res = await result;
    await Promise.all(waits);
    return {
      status: res.status,
      contentType: res.headers.get("content-type"),
      body: await res.text(),
    };
  };

  expect(await navigateRes("/feed.xml")).toEqual({
    status: 200,
    contentType: "application/atom+xml; charset=utf-8",
    body: '<feed xmlns="http://www.w3.org/2005/Atom"><title>City</title></feed>',
  });
  expect(await navigateRes("/feed.json")).toEqual({
    status: 200,
    contentType: "application/feed+json; charset=utf-8",
    body: '{"version":"https://jsonfeed.org/version/1.1"}',
  });
  expect(await navigateRes("/sitemap.xml")).toEqual({
    status: 200,
    contentType: "application/xml; charset=utf-8",
    body: "<sitemapindex></sitemapindex>",
  });
  expect(await navigateRes("/archive/b/walking-home-7a3c812fd0.md")).toEqual({
    status: 200,
    contentType: "text/markdown; charset=utf-8",
    body: "# Walking Home\n",
  });
  expect(await navigateRes("/llms.txt")).toEqual({
    status: 200,
    contentType: "text/plain; charset=utf-8",
    body: "# ZuChiangMai\n",
  });

  const missingEventReload = await navigateRes("/events/missing-talk", "reload");
  expect(missingEventReload.status).toBe(404);
  expect(missingEventReload.body).toBe(missingHtml);

  const goneArchive = await navigateRes("/archive/b/gone-slug", "reload");
  expect(goneArchive.status).toBe(410);
  expect(goneArchive.body).toBe(goneHtml);

  expect((await navigateRes("/archive/b/ready")).body).toBe("<article>Read</article>");
  expect((await navigateRes("/archive/b/pending")).status).toBe(503);
  const upstreamError = await navigateRes("/archive/b/upstream-down", "reload");
  expect(upstreamError.status).toBe(200);
  expect(upstreamError.body).toBe(cityShell);

  offline = true;
  const offlineArchive = await navigateRes("/archive/b/walking-home-7a3c812fd0", "reload");
  expect(offlineArchive.status).toBe(200);
  expect(offlineArchive.body).toBe(cityShell);

  const isInterceptedRequest = (path: string, mode = "cors"): boolean => {
    let intercepted = false;
    listeners.get("fetch")?.({
      request: new SwRequest(`${origin}${path}`, { mode }),
      respondWith: (value: Promise<Response>) => {
        intercepted = true;
        value.catch(() => undefined);
      },
      waitUntil: () => {},
    });
    return intercepted;
  };

  expect(isInterceptedRequest("/@lin", "navigate")).toBe(false);
  expect(isInterceptedRequest("/@lin/walking-home", "navigate")).toBe(false);
  expect(isInterceptedRequest("/@lin/feed.xml", "navigate")).toBe(false);
  expect(isInterceptedRequest("/@lin/feed.xml", "cors")).toBe(false);
  expect(isInterceptedRequest("/@lin/feed.json?scope=articles", "cors")).toBe(false);
  expect(isInterceptedRequest("/@lin/walking-home.md?article=zh-Hans", "cors")).toBe(false);
  expect(isInterceptedRequest("/feed.xml", "cors")).toBe(false);
  expect(isInterceptedRequest("/archive/b/walking-home-7a3c812fd0.md", "cors")).toBe(false);
  expect(isInterceptedRequest("/.well-known/agent.json", "cors")).toBe(false);
});

const bootScript = "/assets/city-shell-B7fNR51Y.js";
const bootStyle = "/assets/boot-shell-ZZzz1234.css";
const goodScript = "export const ready = true;";
const scriptHash = `sha256-${createHash("sha256").update(goodScript).digest("base64")}`;

const routeScript = "/assets/routes/tag-input-B2brpFN0.js";
const routeStyle = "/assets/routes/tag-input-DCe0B-x9.css";
const goodStyle = ".tag { display: block; }";
const styleHash = `sha256-${createHash("sha256").update(goodStyle).digest("base64")}`;

function bootWorker() {
  const origin = "https://test.invalid";
  const listeners = new Map<string, (event: unknown) => void>();
  const assets = { [bootScript]: scriptHash, [bootStyle]: eventHash("body{}") };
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
    if (path === "/")
      return new Response('<main id="app"></main><script id="boot-assets">{"release":"test"}</script>', {
        headers: { "content-type": "text/html" },
      });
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
    __POL_RELEASE__: "test",
    __POL_BOOT_ASSETS__: assets,
    __POL_MODULE_ASSETS__: routeAssets,

    location: { origin },
    skipWaiting: async () => {},
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
  };
  const caches = {
    open: async (name: string) => {
      expect(name).toBe("pol-page-v2");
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
  return { fetched, stored, network, install, load, negative };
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
  await expect(install()).rejects.toThrow();
  expect(stored.has(bootScript)).toBe(false);
  expect(fetched).toContainEqual({ path: bootStyle, integrity: eventHash("body{}"), cache: "default" });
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

const eventIds = ["@pol-market/events", "@pol-view/events"];
const eventHash = (value: string) => `sha256-${createHash("sha256").update(value).digest("base64")}`;

function city() {
  const legacy = new Set(["pol-page-v1"]);
  const stored = new Map<string, Response>();
  const network = new Map<string, Response>();
  const tabs = new Set<string>();
  const fetched: string[] = [];
  const origin = "https://test.invalid";
  const pathOf = (input: Request | string) => new URL(typeof input === "string" ? input : input.url, origin).pathname;
  class LocalRequest extends Request {
    constructor(path: string, init?: RequestInit) {
      super(new URL(path, origin), init);
    }
  }
  const cache = {
    match: async (key: Request | string) => stored.get(pathOf(key))?.clone(),
    put: async (key: Request | string, res: Response) => stored.set(pathOf(key), res),
    keys: async () => Array.from(stored.keys(), (path) => new LocalRequest(path)),
    delete: async (key: Request | string) => stored.delete(pathOf(key)),
  };
  let active = "";
  let pending = 0;
  let peak = 0;
  let delay = 0;

  function version(release: string, retired = false) {
    const listeners = new Map<string, (event: unknown) => void>();
    const file = (name: string) => `/assets/${name}-${release.padEnd(8, "0")}.js`;
    const entry = file("index");
    const core = [entry, file("boot"), file("kernel"), file("worker"), file("storage")];
    const shared = file("shared");
    const model = file("events");
    const view = file("events-ui");
    const late = file("demos");
    const manage = `/assets/plugins/${release}/@pol-view/events/client.manage.js`;
    const health = [file("health-page"), file("health-db")];
    const css = file("events-style").replace(/js$/, "css");
    const modules = {
      "@pol-market/events": [model, shared],
      "@pol-view/events": [view, shared, css, manage],
      ...(retired ? {} : { "@pol-market/demos": [late, shared] }),
    };
    const stamp = (files: string[]) => Object.fromEntries(files.map((path) => [path, eventHash(path)]));
    const html = `<main id="app"></main><script type="application/json" id="boot-assets">${JSON.stringify({ release })}</script>`;
    let updates = 0;
    const publish = (keepPrevious = false) => {
      if (!keepPrevious) network.clear();
      for (const path of [
        "/",
        "/health",
        "/health/",
        "/health/more",
        "/@alice",
        "/events/day-k1a2b3/upload",
        "/events/k1a2b3/upload/",
        "/archive/e/day-aabbccddee",
        "/archive/e/aabbccddee/",
      ]) {
        network.set(path, new Response(html, { headers: { "Content-Type": "text/html" } }));
      }
      for (const path of [...core, ...health, ...Object.values(modules).flat()]) {
        network.set(path, path.endsWith(".css") ? new Response(path, { headers: { "Content-Type": "text/css" } }) : bootJs(path));
      }
    };
    const fetch = async (input: Request | string, init?: RequestInit) => {
      const path = pathOf(input);
      fetched.push(path);
      pending++;
      peak = Math.max(peak, pending);
      await Promise.resolve();
      pending--;
      if (delay) await new Promise((done) => setTimeout(done, delay));
      const res = network.get(path)?.clone();
      if (!res) throw new Error(`offline ${path}`);
      if (init?.integrity && init.integrity !== eventHash(await res.clone().text())) throw new Error("wrong integrity");
      return res;
    };
    const self = {
      __POL_RELEASE__: release,
      __POL_BOOT_ASSETS__: stamp(core),
      __POL_MODULE_ASSETS__: stamp(Object.values(modules).flat()),
      __POL_MODULES__: modules,
      __POL_LAZY__: [manage],
      __POL_HEALTH_ASSETS__: stamp(health),
      location: { origin },
      registration: {
        update: async () => {
          updates += 1;
        },
      },
      clients: { claim: async () => {}, matchAll: async () => Array.from(tabs, (id) => ({ id })) },
      skipWaiting: async () => {
        active = release;
      },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    };
    const caches = {
      open: async (name: string) => {
        if (legacy.has(name)) throw new Error("the old worker prunes its own cache during updates");
        return cache;
      },
      keys: async () => [...legacy, "pol-page-v2"],
      delete: async (name: string) => legacy.delete(name),
    };
    runInNewContext(SOURCE, { self, caches, fetch, Request: LocalRequest, Response, URL, setTimeout, clearTimeout, crypto, btoa, Date });
    const dispatch = async (name: string, args = {}) => {
      const waits: Promise<unknown>[] = [];
      listeners.get(name)?.({ ...args, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    };
    const message = async (type: string, ids: string[] = eventIds, rev = release) => {
      let answer: { ok: boolean } | undefined;
      await dispatch("message", {
        data: { type: `pol:${type}`, release: rev, ...(ids.length ? { ids } : {}) },
        source: { id: `tab-${rev}` },
        ports: [{ postMessage: (data: { ok: boolean }) => (answer = data) }],
      });
      return answer?.ok;
    };
    const rawMessage = async (data: unknown) => {
      let answer: { ok: boolean; error?: string } | undefined;
      await dispatch("message", {
        data,
        source: { id: `tab-${release}` },
        ports: [{ postMessage: (reply: { ok: boolean; error?: string }) => (answer = reply) }],
      });
      return answer;
    };
    const load = async (path: string, navigate: boolean | { cache?: RequestCache; isReloadNavigation?: boolean } = false) => {
      let result: Promise<Response> | undefined;
      const navOpts = typeof navigate === "object" ? navigate : undefined;
      await dispatch("fetch", {
        request: navigate
          ? {
              method: "GET",
              url: origin + path,
              mode: "navigate",
              cache: navOpts?.cache ?? "default",
              ...(navOpts?.isReloadNavigation !== undefined ? { isReloadNavigation: navOpts.isReloadNavigation } : {}),
            }
          : new LocalRequest(path),
        respondWith: (response: Promise<Response>) => (result = response),
      });
      return (await result)?.text();
    };
    const install = async () => {
      await dispatch("install");
      await dispatch("activate");
    };
    return {
      entry,
      core,
      health,
      model,
      view,
      shared,
      css,
      manage,
      late,
      publish,
      html,
      install,
      load,
      navigate: () => load("/events/id", true),
      message,
      rawMessage,
      updates: () => updates,
    };
  }
  return { version, network, stored, tabs, fetched, legacy, active: () => active, peak: () => peak, slow: (ms: number) => (delay = ms) };
}

test("a legacy worker cannot sweep the new release index and its own cache survives until its last tab leaves", async () => {
  const c = city();
  c.tabs.add("legacy");
  c.tabs.add("tab-a");
  const a = c.version("a");
  a.publish();
  await a.install();
  expect(await a.message("ready")).toBe(true);
  expect(c.legacy.has("pol-page-v1")).toBe(true);
  c.tabs.delete("legacy");
  expect(await a.message("ready")).toBe(true);
  expect(c.legacy.size).toBe(0);
});

test("only the boot closure is installed eagerly, even when idle, and each plugin is verified as a unit", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("idle");
  expect(c.fetched.sort()).toEqual(["/", ...a.core].sort());
  expect(c.peak()).toBeLessThanOrEqual(4);
  expect(await a.message("ready")).toBe(true);
  expect(await a.message("install", ["unknown"])).toBe(false);
  expect(await a.message("install", eventIds, "other")).toBe(false);
  c.network.set(a.css, bootJs("wrong version"));
  expect(await a.message("install")).toBe(false);
  expect(c.stored.has(a.css)).toBe(false);
  a.publish();
  expect(await a.message("install")).toBe(true);
  expect(c.fetched).not.toContain(a.late);
  expect(c.fetched).toContain(a.manage);
  c.network.clear();
  const restart = c.version("a");
  expect(await restart.navigate()).toBe(a.html);
  expect(await restart.load(a.view)).toBe(a.view);
  expect(await restart.load(a.css)).toBe(a.css);
});

const HEALTH = ["@pol-view/health"];

test("Health, once opened, is kept whole and comes with an update, so it still opens offline", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  expect(c.fetched).not.toContain(a.health[0]);
  expect(await a.message("install", HEALTH)).toBe(true);
  const b = c.version("b");
  b.publish();
  await b.install();
  c.network.clear();
  expect(await b.load("/health", true)).toBe(b.html);
  for (const path of b.health) expect(await b.load(path)).toBe(path);
  await b.message("ready");
  for (const path of a.health) expect(await a.load(path)).toBe(path);
});

test("a Health file that can't be fetched never holds an update back; offline, the last complete Health opens until it is in", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await a.message("install", HEALTH);
  const b = c.version("b");
  b.publish();
  const late = b.health[1] ?? "";
  const file = c.network.get(late) as Response;
  c.network.delete(late);
  await b.install();
  expect(c.active()).toBe("b");
  expect(await b.load("/health", true)).toBe(b.html);
  expect(await b.load("/health", { isReloadNavigation: true })).toBe(b.html);
  expect(await b.message("ready")).toBe(true);
  expect(await b.message("install", HEALTH)).toBe(false);
  const online = new Map(c.network);
  c.network.clear();
  expect(await b.load("/health", true)).toBe(a.html);
  for (const path of a.health) expect(await b.load(path)).toBe(path);
  for (const [path, res] of online) c.network.set(path, res);
  c.network.set(late, file);
  expect(await b.message("install", HEALTH)).toBe(true);
  c.network.clear();
  expect(await b.load("/health", true)).toBe(b.html);
});

test("a release that failed to start once is offered again after a while and then stays", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  const b = c.version("b");
  b.publish(true);
  await b.install();
  expect(await b.load("/health", true)).toBe(b.html);
  expect(await b.message("failed", [])).toBe(true);
  expect(await b.load("/health", { isReloadNavigation: true })).toBe(a.html);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
  try {
    expect(await b.load("/health", { isReloadNavigation: true })).toBe(b.html);
    expect(await b.message("ready")).toBe(true);
  } finally {
    clock.mockRestore();
  }
  c.network.clear();
  expect(await b.load("/health", true)).toBe(b.html);
  expect(await b.navigate()).toBe(b.html);
});

test("a trial nobody confirmed is given again a minute later, without needing a reload the worker can recognise", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  const b = c.version("b");
  b.publish(true);
  await b.install();
  expect(await b.load("/health", true)).toBe(b.html);
  expect(await b.load("/health", true)).toBe(a.html);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
  try {
    expect(await b.load("/health", true)).toBe(b.html);
  } finally {
    clock.mockRestore();
  }
});

test("a reload waits longer for the newest page than an ordinary visit does", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  const b = c.version("b");
  b.publish(true);
  c.slow(2500);
  expect(await a.load("/health", true)).toBe(a.html);
  expect(await a.load("/health", { isReloadNavigation: true })).toBe(b.html);
}, 10_000);

test("someone who never opened Health does not download it with an update", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  const b = c.version("b");
  b.publish();
  await b.install();
  expect(c.fetched.filter((path) => [...a.health, ...b.health].includes(path))).toEqual([]);
});

test("a partial upgrade or a shell from a different release cannot replace an offline install", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await a.message("install");
  const b = c.version("b");
  await expect(b.install()).rejects.toThrow();
  b.publish();
  c.network.delete(b.view);
  await expect(b.install()).rejects.toThrow();
  expect(c.active()).toBe("a");
  c.network.clear();
  expect(await a.navigate()).toBe(a.html);
  expect(await a.load(a.view)).toBe(a.view);
});

test("a new release gets one trial before confirmation and a failed start restores the verified shell", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  expect(await a.message("failed")).toBe(false);
  await a.message("install");
  const b = c.version("b");
  b.publish();
  await b.install();
  c.network.clear();
  expect(await b.navigate()).toBe(b.html);
  expect(await b.load(b.css)).toBe(b.css);
  expect(await b.message("failed")).toBe(true);
  expect(await b.message("ready")).toBe(false);
  expect(await c.version("b").navigate()).toBe(a.html);
  expect(await b.load(a.view)).toBe(a.view);
});

test("a crashed candidate never loops and a later working release keeps old open tabs and retired modules offline", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  c.tabs.add("tab-a");
  await a.install();
  await a.message("ready");
  await a.message("install");
  const b = c.version("b");
  b.publish();
  await b.install();
  expect(await b.navigate()).toBe(b.html);
  expect(await c.version("b").navigate()).toBe(a.html);
  for (const release of ["c", "d"]) {
    const next = c.version(release);
    next.publish();
    await next.install();
    expect(await next.navigate()).toBe(next.html);
    expect(await next.message("ready")).toBe(true);
    expect(c.fetched).not.toContain(next.late);
  }
  c.network.clear();
  const current = c.version("d");
  expect(await current.navigate()).toBe(current.html);
  expect(await current.message("install", eventIds, "a")).toBe(true);
  expect(await current.load(a.model)).toBe(a.model);
  c.tabs.clear();
  await current.message("ready");
  expect(c.stored.has(a.model)).toBe(false);
  expect(await current.load(current.view)).toBe(current.view);
});

test("reinstall repairs a missing or corrupt file and uninstall keeps shared bytes and data", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await Promise.all([a.message("install"), a.message("install", ["@pol-market/demos"])]);
  c.stored.set("/data", new Response("personal"));
  c.stored.delete(a.view);
  c.stored.set(a.model, bootJs("wrong version"));
  expect(await a.message("install")).toBe(true);
  expect(await c.stored.get(a.view)?.clone().text()).toBe(a.view);
  expect(await c.stored.get(a.model)?.clone().text()).toBe(a.model);
  expect(await a.message("uninstall")).toBe(true);
  for (const path of [a.view, a.model, a.css, a.manage]) expect(c.stored.has(path)).toBe(false);
  expect(c.stored.has(a.shared)).toBe(true);
  expect(c.stored.has("/data")).toBe(true);
  await a.message("uninstall", ["@pol-market/demos"]);
  expect(c.stored.has(a.shared)).toBe(false);
});

test("a direct link prepares just the requested entry and its eager dependencies, including across updates", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  expect(await a.message("open")).toBe(true);
  expect(c.fetched).not.toContain(a.manage);
  expect(c.fetched).not.toContain(a.late);
  const b = c.version("b");
  b.publish();
  await b.install();
  expect(c.fetched).not.toContain(b.manage);
  expect(c.fetched).not.toContain(b.late);
  expect(c.stored.has(b.view)).toBe(true);
  expect(await b.load(b.manage)).toBe(b.manage);
  c.network.clear();
  expect(await c.version("b").load(b.manage)).toBe(b.manage);
});

test("a confirmed upgrade can still recover from a missing file without losing an older tab", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await a.message("install");
  const b = c.version("b");
  b.publish();
  await b.install();
  await b.navigate();
  await b.message("ready");
  c.network.clear();
  c.stored.delete(b.model);
  expect(await b.message("install")).toBe(false);
  expect(await b.message("failed")).toBe(true);
  expect(await b.navigate()).toBe(a.html);
  expect(await b.load(a.model)).toBe(a.model);
  expect(await b.message("failed")).toBe(false);
});

test("a direct file navigation does not spend a candidate's single trial", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  const b = c.version("b");
  b.publish();
  await b.install();
  expect(await b.load(b.entry, true)).toBe(b.entry);
  expect(await b.navigate()).toBe(b.html);
});

test("a lost boot entry recovers offline even when main never runs", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  const b = c.version("b");
  b.publish();
  await b.install();
  await b.navigate();
  await b.message("ready");
  c.stored.delete(b.entry);
  c.network.clear();
  expect(await b.navigate()).toBe(a.html);
  expect(await b.message("ready", eventIds, "a")).toBe(true);
  expect(await b.navigate()).toBe(a.html);
});

test("a trial reconciles installs and removals made on the active version after staging", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await a.message("install", ["@pol-market/demos"]);
  const b = c.version("b");
  b.publish(true);
  await b.install();
  expect(await b.message("install", eventIds, "a")).toBe(true);
  expect(await b.message("uninstall", ["@pol-market/demos"], "a")).toBe(true);
  c.network.delete(b.manage);
  expect(await b.navigate()).toBe(a.html);
  b.publish();
  expect(await b.navigate()).toBe(b.html);
  expect(c.stored.has(b.late)).toBe(false);
  c.network.clear();
  expect(await b.load(b.manage)).toBe(b.manage);
});

test("a retired module stays available on the old page without blocking new releases", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await a.message("install", ["@pol-market/demos"]);
  const b = c.version("b", true);
  b.publish();
  await b.install();
  expect(await b.navigate()).toBe(b.html);
  c.network.clear();
  expect(await b.load(a.late)).toBe(a.late);
});

test("parallel navigations cannot both replace the working release before the first trial succeeds", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  const b = c.version("b");
  b.publish();
  await b.install();
  expect((await Promise.all([b.navigate(), b.navigate()])).sort()).toEqual([a.html, b.html]);
  expect(await b.message("ready")).toBe(true);
  expect(await b.navigate()).toBe(b.html);
});

test("replacing the worker for the same release never makes it its own fallback", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await a.install();
  expect(await a.message("ready")).toBe(true);
  expect(await a.message("failed")).toBe(false);
});

test("an unprepared plugin cannot roll a confirmed page back to a release without it", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");
  await a.message("install");
  const b = c.version("b");
  b.publish();
  await b.install();
  await b.navigate();
  await b.message("ready");
  c.network.clear();
  expect(await b.message("failed", ["@pol-market/demos"])).toBe(false);
  expect(await b.navigate()).toBe(b.html);
  expect(await b.message("failed", eventIds)).toBe(true);
  expect(await b.navigate()).toBe(a.html);
});

test("browser reload, event uploads, /health and /@handle routes serve a newly deployed release immediately without overwriting cached '/' before pol:ready", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");

  const b = c.version("b");
  b.publish(true);
  c.fetched.length = 0;

  expect(await a.navigate()).toBe(a.html);
  expect(c.fetched).toEqual([]);

  expect(await a.load("/", { cache: "no-cache" })).toBe(b.html);
  expect(a.updates()).toBe(1);
  expect(await c.stored.get("/")?.clone().text()).toBe(a.html);

  expect(await a.load("/", { isReloadNavigation: true })).toBe(b.html);
  expect(a.updates()).toBe(2);

  for (const livePath of [
    "/health",
    "/health/",
    "/health/more",
    "/events/day-k1a2b3/upload",
    "/events/k1a2b3/upload/",
    "/archive/e/day-aabbccddee",
    "/archive/e/aabbccddee/",
  ]) {
    expect(await a.load(livePath, true)).toBe(b.html);
  }
  expect(await a.load("/@alice", true)).toBeUndefined();
  expect(await a.load("/archive/e/offline", true)).toBe(a.html);
  expect(await c.stored.get("/")?.clone().text()).toBe(a.html);

  await b.install();
  expect(await b.load("/health/", true)).toBe(b.html);
  expect(await b.load("/health/", true)).toBe(a.html);
  expect(await b.load("/", { cache: "no-cache" })).toBe(b.html);
  expect(await b.message("ready")).toBe(true);
  expect(await c.stored.get("/")?.clone().text()).toBe(b.html);
  expect(await b.load("/health/", true)).toBe(b.html);
});

test("pol:failed records a broken live release even before its worker stages it and blocks reload and /health from serving it again", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");

  const b = c.version("b");
  b.publish(true);

  expect(await a.load("/", { cache: "no-cache" })).toBe(b.html);
  expect(await a.message("failed", [], "b")).toBe(true);
  expect(await a.load("/", { cache: "no-cache" })).toBe(a.html);
  expect(await a.load("/health/", true)).toBe(a.html);

  await b.install();
  expect(await b.navigate()).toBe(a.html);
  expect(await b.load("/", { cache: "no-cache" })).toBe(a.html);
  expect(await b.load("/health/", true)).toBe(a.html);

  const next = c.version("c");
  next.publish(true);
  expect(await b.load("/", { cache: "no-cache" })).toBe(next.html);
  expect(await b.message("failed", [], "c")).toBe(true);
  expect(await b.load("/", { cache: "no-cache" })).toBe(a.html);
  await next.install();
  expect(await next.load("/", { cache: "no-cache" })).toBe(a.html);
  expect(await next.message("ready")).toBe(true);
  expect(await next.navigate()).toBe(next.html);
  expect(await next.load("/", { cache: "no-cache" })).toBe(next.html);
  expect(await next.load("/health/", true)).toBe(next.html);
});

test("pol:plugin-update verifies SHA-256, serves overridden plugins offline without touching shell state, and prunes superseded plugin revisions", async () => {
  const c = city();
  const a = c.version("a");
  a.publish();
  await a.install();
  await a.message("ready");

  const rev2 = "222222222222222222222222";
  const rev3 = "333333333333333333333333";
  const model2 = `/assets/plugins/${rev2}/@pol-market/events/client.js`;
  const view2 = `/assets/plugins/${rev2}/@pol-view/events/client.js`;
  const model3 = `/assets/plugins/${rev3}/@pol-market/events/client.js`;
  const view3 = `/assets/plugins/${rev3}/@pol-view/events/client.js`;

  c.network.set(model2, bootJs("events-model-v2"));
  c.network.set(view2, bootJs("events-view-v2"));

  const badAck = await a.rawMessage({
    type: "pol:plugin-update",
    name: "events",
    rev: rev2,
    modules: { "@pol-market/events": [model2], "@pol-view/events": [view2] },
    files: { [model2]: eventHash("wrong-bytes"), [view2]: eventHash("events-view-v2") },
    lazy: [],
  });
  expect(badAck?.ok).toBe(false);
  expect(c.stored.has(model2)).toBe(false);

  const okAck = await a.rawMessage({
    type: "pol:plugin-update",
    name: "events",
    rev: rev2,
    modules: { "@pol-market/events": [model2], "@pol-view/events": [view2] },
    files: { [model2]: eventHash("events-model-v2"), [view2]: eventHash("events-view-v2") },
    lazy: [],
  });
  expect(okAck?.ok).toBe(true);

  const indexBefore = await c.stored.get("/.pol-software/index")?.clone().json();
  expect(indexBefore.current).toBe("a");
  expect(indexBefore.candidate).toBeUndefined();

  c.network.clear();
  expect(await a.navigate()).toBe(a.html);
  expect(await a.load(model2)).toBe("events-model-v2");
  expect(await a.load(view2)).toBe("events-view-v2");

  c.network.set("/plugins/index.json", new Response('{"abi":1,"plugins":[]}', { headers: { "Content-Type": "application/json" } }));
  expect(await a.load("/plugins/index.json")).toBe('{"abi":1,"plugins":[]}');

  c.network.set(model3, bootJs("events-model-v3"));
  c.network.set(view3, bootJs("events-view-v3"));
  const v3Ack = await a.rawMessage({
    type: "pol:plugin-update",
    name: "events",
    rev: rev3,
    modules: { "@pol-market/events": [model3], "@pol-view/events": [view3] },
    files: { [model3]: eventHash("events-model-v3"), [view3]: eventHash("events-view-v3") },
    lazy: [],
    descriptor: { abi: 1, name: "events", rev: rev3 },
  });
  expect(v3Ack?.ok).toBe(true);
  expect(c.stored.has(model2)).toBe(false);
  expect(c.stored.has(view2)).toBe(false);
  expect(c.stored.has(model3)).toBe(true);
  expect(c.stored.has(view3)).toBe(true);

  const revPoll = "444444444444444444444444";
  const pollModel = `/assets/plugins/${revPoll}/@pol-market/poll/client.js`;
  const pollView = `/assets/plugins/${revPoll}/@pol-view/poll/client.js`;
  c.network.set(pollModel, bootJs("poll-model-v1"));
  c.network.set(pollView, bootJs("poll-view-v1"));
  const pollAck = await a.rawMessage({
    type: "pol:plugin-update",
    name: "poll",
    rev: revPoll,
    modules: { "@pol-market/poll": [pollModel], "@pol-view/poll": [pollView] },
    files: { [pollModel]: eventHash("poll-model-v1"), [pollView]: eventHash("poll-view-v1") },
    lazy: [],
    descriptor: { abi: 1, name: "poll", rev: revPoll },
  });
  expect(pollAck?.ok).toBe(true);

  c.network.clear();
  expect(await a.message("open", eventIds)).toBe(true);
  expect(await a.message("install", eventIds)).toBe(true);
  expect(await a.message("open", ["@pol-market/poll", "@pol-view/poll"])).toBe(true);
  expect(await a.load(pollModel)).toBe("poll-model-v1");
  expect(JSON.parse((await a.load("/plugins/index.json")) ?? "{}")).toEqual({
    abi: 1,
    plugins: [
      { abi: 1, name: "events", rev: rev3 },
      { abi: 1, name: "poll", rev: revPoll },
    ],
  });
  expect(await a.load("/plugins/entries/events.json")).toBeUndefined();
});
