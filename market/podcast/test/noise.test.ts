import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import {
  ATTENUATION,
  aligned,
  createNoise,
  NOISE_DELAY,
  NOISE_MODEL_CACHE_KEY,
  NOISE_MODEL_SHA256,
  NOISE_MODEL_URLS,
  noiseKey,
} from "../src/client/noise.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function memoryCaches(): {
  readonly open: (name: string) => Promise<Cache>;
  readonly stored: Map<string, Response>;
} {
  const stored = new Map<string, Response>();
  const cache = {
    match: async (key: RequestInfo | URL) => stored.get(String(key))?.clone(),
    put: async (key: RequestInfo | URL, res: Response) => {
      stored.set(String(key), res.clone());
    },
  } as unknown as Cache;
  return { open: async () => cache, stored };
}

test("a cleaned track is moved back by the model's delay and keeps its length", () => {
  const out = new Float32Array(NOISE_DELAY + 10).map((_, i) => (i >= NOISE_DELAY ? i - NOISE_DELAY + 1 : 0));
  const moved = aligned(out);
  expect(moved.length).toBe(out.length);
  expect([...moved.subarray(0, 3)]).toEqual([1, 2, 3]);
  expect([...moved.subarray(10)].every((v) => v === 0)).toBe(true);
  expect(NOISE_DELAY).toBe(1440);
});

test("each level has its own cleaned copy and its own limit", () => {
  expect(noiseKey("bafy", "light")).not.toBe(noiseKey("bafy", "standard"));
  expect(ATTENUATION).toEqual({ light: 12, standard: 100 });
  expect(NOISE_MODEL_URLS.length).toBeGreaterThanOrEqual(2);
  expect(NOISE_MODEL_SHA256).toMatch(/^[0-9a-f]{64}$/);
});

test("fetchModel verifies SHA-256, stores the model in Cache API, and reuses it offline without network", async () => {
  const payload = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const expectedSha = createHash("sha256").update(payload).digest("hex");
  const mockCaches = memoryCaches();
  vi.stubGlobal("caches", mockCaches);

  let fetches = 0;
  vi.stubGlobal("fetch", async () => {
    fetches += 1;
    return new Response(payload, { status: 200, headers: { "content-length": String(payload.byteLength) } });
  });

  const noise = createNoise(async () => undefined, {
    modelUrls: ["https://mirror-a.example/df_bg.wasm"],
    modelSha256: expectedSha,
  });

  expect(await noise.fetchModel()).toBe(true);
  expect(fetches).toBe(1);
  expect(noise.state.getSnapshot().model).toEqual({ state: "ready", share: 1 });
  expect(mockCaches.stored.has(NOISE_MODEL_CACHE_KEY)).toBe(true);

  const offlineNoise = createNoise(async () => undefined, {
    modelUrls: ["https://mirror-a.example/df_bg.wasm"],
    modelSha256: expectedSha,
  });
  vi.stubGlobal("fetch", async () => {
    fetches += 1;
    throw new TypeError("offline");
  });

  expect(await offlineNoise.fetchModel()).toBe(true);
  expect(fetches).toBe(1);
  expect(offlineNoise.state.getSnapshot().model).toEqual({ state: "ready", share: 1 });
});

test("fetchModel rejects a corrupted mirror by SHA-256 and falls back to the secondary mirror", async () => {
  const good = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 42]);
  const bad = new Uint8Array([1, 2, 3, 4]);
  const expectedSha = createHash("sha256").update(good).digest("hex");
  const mockCaches = memoryCaches();
  vi.stubGlobal("caches", mockCaches);

  const tried: string[] = [];
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const href = String(url);
    tried.push(href);
    return new Response(href.includes("mirror-a") ? bad : good, { status: 200 });
  });

  const noise = createNoise(async () => undefined, {
    modelUrls: ["https://mirror-a.example/df_bg.wasm", "https://mirror-b.example/df_bg.wasm"],
    modelSha256: expectedSha,
  });

  expect(await noise.fetchModel()).toBe(true);
  expect(tried).toEqual(["https://mirror-a.example/df_bg.wasm", "https://mirror-b.example/df_bg.wasm"]);
  expect(noise.state.getSnapshot().model).toEqual({ state: "ready", share: 1 });
});

test("fetchModel reports failed state when every mirror fails or mismatches", async () => {
  vi.stubGlobal("caches", memoryCaches());
  vi.stubGlobal("fetch", async () => new Response("bad", { status: 500 }));

  const noise = createNoise(async () => undefined, {
    modelUrls: ["https://mirror-a.example/df_bg.wasm", "https://mirror-b.example/df_bg.wasm"],
    modelSha256: "0".repeat(64),
  });

  expect(await noise.fetchModel()).toBe(false);
  expect(noise.state.getSnapshot().model).toEqual({ state: "failed", share: 0 });
});
