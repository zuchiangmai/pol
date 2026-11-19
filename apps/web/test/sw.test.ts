// The page's service worker taking over from V0.2's: it drops V0.2's release
// caches, keeps its pictures and its own, and claims the open pages. The real
// public/sw.js runs here against a stand-in for the worker's globals.

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

const SOURCE = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

function worker(names: string[]) {
  const listeners = new Map<string, (event: unknown) => void>();
  const deleted: string[] = [];
  let claimed = false;
  const held = new Set(names);
  const self = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    clients: {
      claim: async () => {
        claimed = true;
      },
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
  return { listeners, deleted, held, claimed: () => claimed, rule: (context as { V02_CACHE: (name: string) => boolean }).V02_CACHE };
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
