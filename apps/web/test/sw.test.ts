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
  const fetch = async (path: string) => ({ ok: path === "/precache.json", json: async () => listed });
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
      return makeRes("<!doctype html><title>Pol</title>", "text/html; charset=utf-8");
    }
    return makeRes("<!doctype html>", "text/html");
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

test("on install, apps' heavy parts and workshop app code wait until asked, concurrency stays bounded, and hashed assets reuse HTTP cache", async () => {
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
    "/market/index.json",
    "/market/events.js",
    "/market/garden.js",
    "/assets/ondemand/pdf-D6J7PVQ0.js",
    "/assets/ondemand/jsQR-B14VOGw5.js",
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
  const fetch = async (path: string) => ({ ok: path === "/precache.json", json: async () => listed });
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
  expect(paths).toContain("/market/index.json");
  expect(paths).not.toContain("/market/events.js");
  expect(paths).not.toContain("/assets/ondemand/pdf-D6J7PVQ0.js");
  expect(paths).not.toContain("/assets/ondemand/jsQR-B14VOGw5.js");
  expect(paths).not.toContain("/assets/l10n/en-DEt_PoTN.js");
  expect(paths).toContain("/assets/record-db.worker-Bf20Wd90.js");
  expect(paths).toContain("/assets/sqlite3-CsziU1lZ.wasm");
  expect(paths).not.toContain("/assets/ondemand/ocr.worker-CL1X5RCc.js");
  expect(paths).not.toContain("/assets/ondemand/ort-wasm-simd-threaded-qh98TCA_.wasm");
  expect(paths).not.toContain("/assets/ondemand/noise.worker-BB_Y6kwX.js");
  expect(paths).not.toContain("/assets/ondemand/df_bg-DnsUDD-k.wasm");
  expect(added.find((x) => x.path === "/assets/index-AbCd1234.js")?.cache).toBeUndefined();
  expect(added.find((x) => x.path === "/market/index.json")?.cache).toBe("reload");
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
  const page = { ok: true, headers: { get: () => "text/html" }, clone: () => page, json: async () => ({ files: [] }) };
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

test("navigating to /garden or /plaza falls back to the cached shell when the host or proxy returns 502", async () => {
  const origin = "https://zuchiangmai.com";
  const listeners = new Map<string, (event: unknown) => void>();
  const cachedHome = {
    ok: true,
    status: 200,
    body: "<!doctype html><title>Pol Cached</title>",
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
  const fetch = async (path: string) => ({ ok: path === "/precache.json", json: async () => listed });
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

test("cached shell HTML and /market/ JSON return immediately on slow network while revalidating in background", async () => {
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
    ["/", makeRes("<!doctype html><title>Cached Shell</title>", "text/html; charset=utf-8")],
    [`${origin}/market/index.json`, makeRes('{"apps":["cached"]}', "application/json")],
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
  let marketAnswer: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes("", ""));
  listeners.get("fetch")?.({
    request: new Request(`${origin}/market/index.json`, { mode: "cors" }),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      marketAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });

  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("sw stalled on slow network")), 250));
  const [pageRes, marketRes] = await Promise.race([Promise.all([pageAnswer, marketAnswer]), timeout]);

  expect(pageRes.body).toContain("Cached Shell");
  expect(marketRes.body).toContain("cached");
  expect(fetched).toContain(`${origin}/events`);
  expect(fetched).toContain(`${origin}/market/index.json`);

  resolvers.get(`${origin}/events`)?.(makeRes("<!doctype html><title>Fresh Shell</title>", "text/html; charset=utf-8"));
  resolvers.get(`${origin}/market/index.json`)?.(makeRes('{"apps":["fresh"]}', "application/json"));
  await Promise.all(waits);

  expect(stored.get("/")?.body).toContain("Fresh Shell");
  expect(stored.get(`${origin}/market/index.json`)?.body).toContain("fresh");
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
    if (pathname === "/") return makeRes("<!doctype html><title>Pol</title>", "text/html; charset=utf-8");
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

test("fresh() bypasses cached /market/ files on ?cid= or no-store/reload and runKeepRelease drops cached /market/*.js across releases", async () => {
  const origin = "https://polis.exe.xyz";
  const listeners = new Map<string, (event: unknown) => void>();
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
    ["/", makeRes("<html>shell</html>", "text/html")],
    [`${origin}/market/index.json`, makeRes(JSON.stringify([{ name: "events", version: "old" }]), "application/json")],
    [`${origin}/market/events.js`, makeRes("stale-events-bundle")],
  ]);
  const addedPaths: { path: string; cache: string | undefined }[] = [];
  const cache = {
    add: async (req: Request | string) => {
      const request = typeof req === "string" ? new Request(`${origin}${req}`) : req;
      const pathname = new URL(request.url, origin).pathname;
      addedPaths.push({ path: pathname, cache: request.cache });
      if (pathname === "/precache.json") return;
      stored.set(`${origin}${pathname}`, makeRes(`fresh-${pathname}`));
    },
    put: async (key: Request | string, res: ReturnType<typeof makeRes>) => {
      const url = typeof key === "string" ? key : key.url;
      stored.set(url.split("?")[0] ?? url, res);
    },
    delete: async (key: Request | string) => {
      const url = typeof key === "string" ? key : key.url;
      return stored.delete(url);
    },
    keys: async () => [...stored.keys()].map((url) => ({ url: url.startsWith("http") ? url : `${origin}${url}` })),
    match: async (req: Request | string, opts?: { ignoreSearch?: boolean }) => {
      const raw = typeof req === "string" ? req : req.url;
      const u = new URL(raw, origin);
      if (opts?.ignoreSearch) return stored.get(`${origin}${u.pathname}`) ?? stored.get(u.pathname);
      return stored.get(raw) ?? stored.get(u.pathname);
    },
  };
  let online = true;
  const waits: Promise<unknown>[] = [];
  class SwRequest {
    readonly url: string;
    readonly method = "GET";
    readonly cache: RequestCache;
    constructor(input: string, init?: RequestInit) {
      this.url = new URL(input, origin).href;
      this.cache = init?.cache ?? "default";
    }
  }
  const context = {
    self: {
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [] },
      location: { origin },
    },
    caches: {
      keys: async () => ["pol-page-v1"],
      open: async () => cache,
      delete: async () => false,
    },
    fetch: async (input: SwRequest | Request | string) => {
      const url = typeof input === "string" ? input : input.url;
      const u = new URL(url, origin);
      if (!online) throw new TypeError("offline");
      if (u.pathname === "/precache.json") {
        return makeRes(JSON.stringify(["/assets/index-NewHash1.js", "/market/index.json", "/market/events.js"]), "application/json");
      }
      if (u.pathname === "/market/events.js") return makeRes("fresh-events-bundle");
      if (u.pathname === "/market/index.json") {
        return makeRes(JSON.stringify([{ name: "events", version: "new" }]), "application/json");
      }
      return makeRes(`fresh-${u.pathname}`);
    },
    Request: SwRequest,
    Response,
    Headers,
    URL,
    Promise,
    Set,
    Map,
    setTimeout,
    clearTimeout,
  };
  runInNewContext(SOURCE, context);

  let cidAnswer: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes(""));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/market/events.js?cid=bafkreinew`),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      cidAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });
  const cidRes = await cidAnswer;
  await Promise.all(waits.splice(0));
  expect(cidRes.body).toBe("fresh-events-bundle");
  expect(stored.get(`${origin}/market/events.js`)?.body).toBe("fresh-events-bundle");

  let noStoreAnswer: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes(""));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/market/index.json`, { cache: "no-store" }),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      noStoreAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });
  const freshIndex = await noStoreAnswer;
  await Promise.all(waits.splice(0));
  expect(freshIndex.body).toContain('"new"');

  online = false;
  let offlineAnswer: Promise<ReturnType<typeof makeRes>> = Promise.resolve(makeRes(""));
  listeners.get("fetch")?.({
    request: new SwRequest(`${origin}/market/index.json`, { cache: "no-store" }),
    respondWith: (p: Promise<ReturnType<typeof makeRes>>) => {
      offlineAnswer = p;
    },
    waitUntil: (w: Promise<unknown>) => waits.push(w),
  });
  expect((await offlineAnswer).body).toContain('"new"');

  online = true;
  stored.set(`${origin}/market/events.js`, makeRes("stale-before-upgrade"));
  let installDone: Promise<unknown> = Promise.resolve();
  listeners.get("install")?.({ waitUntil: (w: Promise<unknown>) => (installDone = w) });
  await installDone;
  expect(stored.has(`${origin}/market/events.js`)).toBe(false);
  expect(addedPaths).toContainEqual({ path: "/market/index.json", cache: "reload" });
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
    ["/", makeRes("<!doctype html><title>Old Shell</title>", "text/html; charset=utf-8")],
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
        return makeRes("<!doctype html><title>New Shell</title>", "text/html; charset=utf-8");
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
  expect(posted).toContainEqual({ type: "pol:stale" });

  stored.set("/", makeRes("<!doctype html><title>Stale Again</title>", "text/html; charset=utf-8"));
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

test("standalone web manifests declare stable app ids and navigate-existing launch_handler so captured links reuse the PWA window", () => {
  const mainManifest = JSON.parse(readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8")) as {
    id?: string;
    launch_handler?: { client_mode?: string | string[] };
  };
  const healthManifest = JSON.parse(readFileSync(new URL("../public/health.webmanifest", import.meta.url), "utf8")) as {
    id?: string;
    launch_handler?: { client_mode?: string | string[] };
  };
  expect(mainManifest.id).toBe("/");
  expect(mainManifest.launch_handler).toEqual({ client_mode: ["navigate-existing", "auto"] });
  expect(healthManifest.id).toBe("/health");
  expect(healthManifest.launch_handler).toEqual({ client_mode: ["navigate-existing", "auto"] });
});
