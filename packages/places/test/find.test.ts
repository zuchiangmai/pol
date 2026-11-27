// When the page looks a kept city up in the directory again (zumind 0157): not at every start nor every few minutes,
// but once what was found of it is findMs old, or when the link to its host goes down; through the store's resolver,
// which the device shares.

import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import { MemoryDirectory } from "@pol/devdir";
import { createGenesis, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";

const DIR = "http://dir.test";
const KEY = "pol.places:test";

let device: App | undefined;
afterEach(async () => {
  await device?.dispose();
  device = undefined;
  vi.unstubAllGlobals();
});

async function city(directory: MemoryDirectory, host: string): Promise<string> {
  const { did, op } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [secretKeySigner(randomSecretKey()).pub],
    services: { pol: { type: "city", endpoint: host } },
  });
  expect(directory.submit(did, op)).toBeUndefined();
  return did;
}

async function start(kept: object[], config: Record<string, unknown> = {}) {
  const directory = new MemoryDirectory();
  const home = await city(directory, "http://home.test");
  const known = await city(directory, "http://known.test");
  const fresh = await city(directory, "http://fresh.test");
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(DIR)) {
      asked.push(url.endsWith("/log/last") ? "last" : url.endsWith("/log/audit") ? "audit" : url);
      return directory.handler(new Request(url, init));
    }
    if (url.endsWith("/.well-known/pol-city")) {
      const origin = new URL(url).origin;
      const did = { "http://home.test": home, "http://known.test": known, "http://fresh.test": fresh }[origin];
      return Response.json({ did, name: origin });
    }
    throw new TypeError(`no network here: ${url}`);
  });
  const rows = new Map<string, string>([
    [KEY, JSON.stringify(kept.map((c) => ({ ...c, did: { home, known, fresh }[(c as { did: string }).did] })))],
  ]);
  vi.stubGlobal("localStorage", { getItem: (k: string) => rows.get(k) ?? null, setItem: (k: string, v: string) => rows.set(k, v) });
  const layer: Layer = {
    source: "test-places-find",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "config", id: "link", config: { origin: "http://127.0.0.1:1" } },
      { op: "config", id: "host", config: { origin: "http://127.0.0.1:1" } },
      { op: "config", id: "garden", config: { origin: "http://127.0.0.1:1" } },
      { op: "config", id: "store", config: { directory: DIR, dev: true, keep: "memory" } },
      { op: "config", id: "city", config: { city: home, label: "本城" } },
      { op: "config", id: "sync", config: { city: home, firstReadMs: 0 } },
      {
        op: "config",
        id: "places",
        config: { home, current: home, key: KEY, directory: DIR, dev: true, background: false, ...config },
      },
    ],
  };
  device = await boot(profiles.device, [layer], { modules: deviceModules });
  const places = device.ctx.places;
  const ctx = device.ctx;
  return { home, known, fresh, asked, places, ctx, rows };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test("at the start, only the kept cities not found within findMs are looked up", async () => {
  const now = Date.now();
  const w = await start([
    { did: "home", host: "http://home.test", since: 1, found: now - 60_000 },
    { did: "known", host: "http://known.test", since: 1, found: now - 60_000 },
    { did: "fresh", since: 1 },
  ]);
  await settle();
  // One city looked up: the one never found. Its found time is kept for the next start.
  expect(w.asked).toEqual(["audit"]);
  expect(w.places.get(w.fresh)?.host).toBe("http://fresh.test");
  expect(w.places.get(w.fresh)?.found).toBeGreaterThanOrEqual(now);
  expect(JSON.parse(w.rows.get(KEY) ?? "[]").find((c: { did: string }) => c.did === w.fresh)?.found).toBeGreaterThanOrEqual(now);
});

test("a city whose link goes down is looked up at once, and not again within lostMs", async () => {
  const now = Date.now();
  const w = await start([
    { did: "home", host: "http://home.test", since: 1, found: now },
    { did: "known", host: "http://known.test", since: 1, found: now },
  ]);
  await settle();
  expect(w.asked).toEqual([]);
  w.ctx.emit("link/state", "down", "retrying", "http://known.test");
  await settle();
  expect(w.asked).toEqual(["audit"]);
  w.ctx.emit("link/state", "down", "up", "http://known.test");
  w.ctx.emit("link/state", "retrying", "up", "http://home.test");
  await settle();
  expect(w.asked).toEqual(["audit"]);
});

test("what was found is looked up again once it is findMs old, give or take a quarter", async () => {
  // Found 150 ms ago: not due at the start; due at the first look, 150 to 250 ms later.
  const w = await start([{ did: "home", host: "http://home.test", since: 1, found: Date.now() - 150 }], { findMs: 200 });
  await settle();
  expect(w.asked).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 400));
  // Looked up at the first look; a later look within the wait checks the log only (/log/last).
  expect(w.asked[0]).toBe("audit");
  expect(w.asked.slice(1).every((a) => a === "last")).toBe(true);
});
