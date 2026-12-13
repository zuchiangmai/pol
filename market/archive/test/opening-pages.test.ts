// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import type { Deck } from "../src/client/lib/deck.ts";
import { openingPages } from "../src/client/lib/opening-pages.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ncfoAAAAASUVORK5CYII=";
const page = { src: `data:image/png;base64,${png}`, w: 1280, h: 720 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture() {
  const stored = new Map<string, Response>();
  const cache = {
    match: async (key: string) => stored.get(key)?.clone(),
    put: async (key: string, value: Response) => stored.set(key, value),
    keys: async () => [...stored.keys()].map((key) => new Request(key)),
    delete: async (key: Request) => stored.delete(key.url),
  };
  vi.stubGlobal("caches", { open: async () => cache });
  vi.stubGlobal("fetch", vi.fn());
  const deck: Deck = {
    kind: "pptx",
    count: 79,
    ratio: () => 9 / 16,
    cover: vi.fn(async () => new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: "image/png" })),
    draw: vi.fn(),
    text: vi.fn(),
    close: vi.fn(),
  };
  return { deck, stored };
}

test("reopening a file by CID returns only three local raster pages with no file or network reads", async () => {
  const { deck, stored } = fixture();
  await openingPages().save("bafy-slides", deck);
  expect(vi.mocked(deck.cover).mock.calls).toEqual([
    [1280, 0],
    [1280, 1],
    [1280, 2],
  ]);
  expect(await openingPages().read("bafy-slides")).toEqual([page, page, page]);
  expect(await openingPages().read("bafy-other")).toEqual([]);
  expect(new URL([...stored.keys()][0] ?? "").origin).toBe(location.origin);
  expect(deck.text).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("a blocked cache cannot delay the original beyond 120 ms or fail a save", async () => {
  vi.useFakeTimers();
  const { deck } = fixture();
  vi.stubGlobal("caches", { open: () => new Promise(() => {}) });
  const pending = openingPages().read("bafy-slides");
  await vi.advanceTimersByTimeAsync(120);
  expect(await pending).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  vi.stubGlobal("caches", {
    open: async () => {
      throw new Error("blocked");
    },
  });
  await openingPages().save("bafy-slides", deck);
  expect(await openingPages().read("bafy-slides")).toEqual([]);
  expect(deck.cover).not.toHaveBeenCalled();
});

test("malformed or poisoned cache entries are discarded in full", async () => {
  const { deck, stored } = fixture();
  const cache = openingPages();
  await cache.save("bafy-slides", deck);
  const key = [...stored.keys()][0];
  if (!key) throw new Error("Missing cache entry");
  for (const bad of [
    { ...page, src: "https://example.org/slide.webp" },
    { ...page, src: "data:image/svg+xml;base64,PHN2Zy8+" },
    { ...page, src: "data:image/png;base64,PHN2Zy8+" },
    { ...page, src: `${page.src}" onerror="x` },
    { ...page, w: 0 },
    { ...page, h: 90000 },
    { ...page, notes: "hidden" },
  ]) {
    stored.set(key, new Response(JSON.stringify([page, bad])));
    expect(await cache.read("bafy-slides")).toEqual([]);
  }
  stored.set(key, new Response(JSON.stringify([page, page, page, page])));
  expect(await cache.read("bafy-slides")).toEqual([]);
  stored.set(key, new Response("{"));
  expect(await cache.read("bafy-slides")).toEqual([]);
});

test("the budget applies to all encoded pages, and a failed second cover preserves page one", async () => {
  const { deck, stored } = fixture();
  const cache = openingPages();
  const webp = new Blob(["RIFF0000WEBP", new Uint8Array(600000)], { type: "image/webp" });
  vi.mocked(deck.cover).mockResolvedValue(webp);
  await cache.save("large", deck);
  expect(deck.cover).toHaveBeenCalledTimes(2);
  expect(await cache.read("large")).toHaveLength(1);
  const body = await [...stored.values()][0]?.clone().blob();
  expect(body?.size).toBeLessThanOrEqual(1_500_000);
  vi.mocked(deck.cover).mockResolvedValueOnce(webp).mockRejectedValueOnce(new Error("missing"));
  await cache.save("partial", deck);
  expect(await cache.read("partial")).toHaveLength(1);
});

test("oversized files are skipped and only the latest sixteen decks are kept", async () => {
  const { deck, stored } = fixture();
  const cache = openingPages();
  vi.mocked(deck.cover).mockResolvedValueOnce(new Blob([new Uint8Array(1600000)], { type: "image/webp" }));
  await cache.save("too-large", deck);
  expect(stored.size).toBe(0);
  for (let i = 0; i < 17; i++) await cache.save(`file-${i}`, { ...deck, count: 1, ratio: () => 2 });
  expect(stored.size).toBe(16);
  expect(await cache.read("file-0")).toEqual([]);
  expect(await cache.read("file-16")).toEqual([{ ...page, w: 640, h: 1280 }]);
});
