// The page's service worker taking over from V0.2's: it drops V0.2's release
// caches, keeps its pictures and its own, and claims the open pages. The real
// public/sw.js runs here against a stand-in for the worker's globals.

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
  runInNewContext(SOURCE, { self, caches: { open: async () => cache }, fetch, Request, URL, Promise, setTimeout, clearTimeout });
  let done: Promise<unknown> = Promise.resolve();
  listeners.get("install")?.({ waitUntil: (work: Promise<unknown>) => (done = work) });
  await done;
  expect(added.sort()).toEqual(["/", "/assets/index-AbCd1234.js", "/icon-192.png"]);
});
