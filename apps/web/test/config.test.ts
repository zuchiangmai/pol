// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, test, vi } from "vitest";
import {
  cityIndexFor,
  DEV_CITY,
  DEV_CITY_INDEX,
  DEV_DIRECTORY,
  DIRECTORY_KEPT,
  DIRECTORY_RELOAD_KEY,
  isLocalHostname,
  readCachedDirectory,
  readRuntimeConfig,
  readSessionDirectory,
  rememberDirectory,
  resolveConfig,
  resolveDirectory,
  shouldReloadForDirectory,
  validDirectoryUrl,
} from "../src/config.ts";

const SW_SOURCE = readFileSync(join(import.meta.dirname, "../public/sw.js"), "utf8");

afterEach(() => {
  document.head.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

test("readRuntimeConfig parses #pol-config synchronously, trims values, and ignores malformed or non-http URLs", () => {
  expect(readRuntimeConfig(document)).toEqual({});

  const script = document.createElement("script");
  script.type = "application/json";
  script.id = "pol-config";
  script.textContent = JSON.stringify({
    did: "  did:zu:city12345678901234567890  ",
    directory: "https://plc.zuzalu.ink/",
    cityIndex: "https://plc.zuzalu.ink/cities/",
  });
  document.head.append(script);

  expect(readRuntimeConfig(document)).toEqual({
    did: "did:zu:city12345678901234567890",
    directory: "https://plc.zuzalu.ink",
    cityIndex: "https://plc.zuzalu.ink/cities",
  });

  script.textContent = JSON.stringify({ did: "", directory: "javascript:alert(1)", cityIndex: "ftp://bad.test" });
  expect(readRuntimeConfig(document)).toEqual({});

  script.textContent = "{not json";
  expect(readRuntimeConfig(document)).toEqual({});
});

test("resolveConfig follows runtime #pol-config > VITE_* > localStorage > dev-only localhost fallback", () => {
  const storage = new Map<string, string>([[DIRECTORY_KEPT, "https://cached.example"]]);
  const store = { getItem: (k: string) => storage.get(k) ?? null };

  const fromRuntime = resolveConfig({
    runtime: { did: "did:zu:runtimecity", directory: "https://plc.zuzalu.ink" },
    env: { VITE_CITY: "did:zu:envcity", VITE_DIRECTORY: "https://devplc.zuzalu.ink", DEV: false },
    storage: store,
    hostname: "zuchiangmai.com",
  });
  expect(fromRuntime).toMatchObject({
    city: "did:zu:runtimecity",
    directory: "https://plc.zuzalu.ink",
    cityIndex: "https://plc.zuzalu.ink/cities",
    usedLocalDefault: false,
    hasExplicitEnvDirectory: false,
  });

  const fromEnv = resolveConfig({
    runtime: {},
    env: { VITE_CITY: "did:zu:envcity", VITE_DIRECTORY: "https://devplc.zuzalu.ink", DEV: false },
    storage: store,
    hostname: "polis.exe.xyz",
  });
  expect(fromEnv).toMatchObject({
    city: "did:zu:envcity",
    directory: "https://devplc.zuzalu.ink",
    cityIndex: "https://devplc.zuzalu.ink/cities",
    usedLocalDefault: false,
    hasExplicitEnvDirectory: true,
  });

  const fromCache = resolveConfig({
    runtime: {},
    env: { DEV: false },
    storage: store,
    hostname: "zuchiangmai.com",
  });
  expect(fromCache).toMatchObject({
    city: undefined,
    directory: "https://cached.example",
    cityIndex: "https://cached.example/cities",
    usedLocalDefault: false,
    hasExplicitEnvDirectory: false,
  });

  const prodColdFallback = resolveConfig({
    runtime: {},
    env: { DEV: false },
    storage: { getItem: () => null },
    hostname: "zuchiangmai.com",
  });
  expect(prodColdFallback).toMatchObject({
    city: undefined,
    directory: undefined,
    cityIndex: undefined,
    local: false,
    usedLocalDefault: false,
  });

  const devDefault = resolveConfig({
    runtime: {},
    env: { DEV: true },
    storage: store,
    hostname: "localhost",
  });
  expect(devDefault).toMatchObject({
    city: DEV_CITY,
    directory: DEV_DIRECTORY,
    cityIndex: DEV_CITY_INDEX,
    dev: true,
    local: true,
    usedLocalDefault: true,
  });
});

test("readCachedDirectory reads pol.directory and falls back to pol.city.directory", () => {
  expect(readCachedDirectory(localStorage)).toBeUndefined();
  localStorage.setItem("pol.city", JSON.stringify({ did: "did:zu:abc", directory: "https://devplc.zuzalu.ink/" }));
  expect(readCachedDirectory(localStorage)).toBe("https://devplc.zuzalu.ink");
  rememberDirectory(localStorage, "https://plc.zuzalu.ink/");
  expect(readCachedDirectory(localStorage)).toBe("https://plc.zuzalu.ink");
  expect(validDirectoryUrl("http://127.0.0.1:4101/")).toBe("http://127.0.0.1:4101");
  expect(cityIndexFor(DEV_DIRECTORY, undefined, true)).toBe(DEV_CITY_INDEX);
  expect(cityIndexFor("https://plc.zuzalu.ink", undefined, false)).toBe("https://plc.zuzalu.ink/cities");
  expect(cityIndexFor("https://plc.zuzalu.ink", "https://custom.example/cities", false)).toBe("https://custom.example/cities");
  expect(isLocalHostname("127.0.0.1")).toBe(true);
  expect(isLocalHostname("localhost")).toBe(true);
  expect(isLocalHostname("app.localhost")).toBe(true);
  expect(isLocalHostname("zuchiangmai.com")).toBe(false);
});

test("resolveDirectory never falls back to 127.0.0.1 in production and retries pol-city until discovered", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const prod = await resolveDirectory({
    initial: undefined,
    fetchCity: async () => {
      calls += 1;
      if (calls === 1) return undefined;
      if (calls === 2) return { directory: "" };
      return { directory: "https://plc.zuzalu.ink" };
    },
    allowLocalFallback: false,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  expect(prod).toEqual({ directory: "https://plc.zuzalu.ink", usedLocalDefault: false });
  expect(calls).toBe(3);
  expect(sleeps).toEqual([1000, 2000]);

  const localFallback = await resolveDirectory({
    initial: undefined,
    fetchCity: async () => undefined,
    allowLocalFallback: true,
    sleep: async () => {
      throw new Error("should not sleep on local fallback");
    },
  });
  expect(localFallback).toEqual({ directory: DEV_DIRECTORY, usedLocalDefault: true });

  const fromInFlight = await resolveDirectory({
    initial: undefined,
    inFlight: Promise.resolve({ directory: "https://devplc.zuzalu.ink" }),
    fetchCity: async () => {
      throw new Error("should reuse inFlight fetch");
    },
    allowLocalFallback: false,
    sleep: async () => {},
  });
  expect(fromInFlight).toEqual({ directory: "https://devplc.zuzalu.ink", usedLocalDefault: false });
});

test("sw.js isSharedShell accepts index.html with injected #pol-config without affecting release matching", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const context = runInNewContext(`${SW_SOURCE}\n;({ isSharedShell, releaseOf })`, {
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      location: { origin: "https://zuchiangmai.com" },
    },
    caches: {},
    URL,
    Promise,
    setTimeout,
    clearTimeout,
  }) as {
    isSharedShell: (res: unknown, release?: string) => Promise<boolean>;
    releaseOf: (html: string) => string | undefined;
  };

  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    "    <title>ZuChiangMai</title>",
    '    <link rel="canonical" href="https://zuchiangmai.com/">',
    '    <script type="application/json" id="pol-config">{"did":"did:zu:city1","directory":"https://plc.zuzalu.ink"}</script>',
    '    <script type="application/json" id="boot-assets">{"build":"abc","release":"0123456789abcdef","files":{}}</script>',
    "  </head>",
    '  <body><main id="app"></main></body>',
    "</html>",
  ].join("\n");

  const res = {
    ok: true,
    url: "https://zuchiangmai.com/",
    body: html,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "text/html; charset=utf-8" : null) },
  };
  expect(context.releaseOf(html)).toBe("0123456789abcdef");
  expect(await context.isSharedShell(res, "0123456789abcdef")).toBe(true);
  expect(await context.isSharedShell(res, "fedcba9876543210")).toBe(false);
});

test("dev mode dynamic pol dev port reloads at most once via sessionStorage and never loops", () => {
  localStorage.setItem(DIRECTORY_KEPT, "https://stale-from-yesterday.example");

  const first = resolveConfig({
    runtime: {},
    env: { DEV: true },
    storage: localStorage,
    session: sessionStorage,
    hostname: "127.0.0.1",
  });
  expect(first).toMatchObject({
    directory: DEV_DIRECTORY,
    cityIndex: DEV_CITY_INDEX,
    usedLocalDefault: true,
    hasExplicitEnvDirectory: false,
  });

  expect(
    shouldReloadForDirectory({
      askedDirectory: "http://127.0.0.1:15101/",
      activeDirectory: first.directory,
      hasExplicitEnvDirectory: first.hasExplicitEnvDirectory,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(true);
  expect(sessionStorage.getItem(DIRECTORY_RELOAD_KEY)).toBe("http://127.0.0.1:15101");
  expect(readSessionDirectory(sessionStorage)).toBe("http://127.0.0.1:15101");

  const second = resolveConfig({
    runtime: {},
    env: { DEV: true },
    storage: localStorage,
    session: sessionStorage,
    hostname: "127.0.0.1",
  });
  expect(second).toMatchObject({
    directory: "http://127.0.0.1:15101",
    cityIndex: "http://127.0.0.1:15101/cities",
    usedLocalDefault: false,
    hasExplicitEnvDirectory: false,
  });
  expect(
    shouldReloadForDirectory({
      askedDirectory: "http://127.0.0.1:15101",
      activeDirectory: second.directory,
      hasExplicitEnvDirectory: second.hasExplicitEnvDirectory,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(false);

  expect(
    shouldReloadForDirectory({
      askedDirectory: "http://127.0.0.1:15201",
      activeDirectory: second.directory,
      hasExplicitEnvDirectory: second.hasExplicitEnvDirectory,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(true);
  const third = resolveConfig({
    runtime: {},
    env: { DEV: true },
    storage: localStorage,
    session: sessionStorage,
    hostname: "127.0.0.1",
  });
  expect(third.directory).toBe("http://127.0.0.1:15201");
  expect(
    shouldReloadForDirectory({
      askedDirectory: "http://127.0.0.1:15201",
      activeDirectory: third.directory,
      hasExplicitEnvDirectory: third.hasExplicitEnvDirectory,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(false);

  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://devplc.zuzalu.ink",
      activeDirectory: DEV_DIRECTORY,
      hasExplicitEnvDirectory: false,
      storage: localStorage,
      session: undefined,
    }),
  ).toBe(false);
});

test("production stale #pol-config and read-only storage guard reload-once per target directory", () => {
  const staleRuntime = { did: "did:zu:city1", directory: "https://old-plc.example" };
  const load1 = resolveConfig({
    runtime: staleRuntime,
    env: { DEV: false },
    storage: localStorage,
    session: sessionStorage,
    hostname: "zuchiangmai.com",
  });
  expect(load1.directory).toBe("https://old-plc.example");

  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://new-plc.example",
      activeDirectory: load1.directory,
      hasExplicitEnvDirectory: load1.hasExplicitEnvDirectory,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(true);
  expect(localStorage.getItem(DIRECTORY_KEPT)).toBe("https://new-plc.example");

  const load2 = resolveConfig({
    runtime: staleRuntime,
    env: { DEV: false },
    storage: localStorage,
    session: sessionStorage,
    hostname: "zuchiangmai.com",
  });
  expect(load2.directory).toBe("https://old-plc.example");
  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://new-plc.example",
      activeDirectory: load2.directory,
      hasExplicitEnvDirectory: load2.hasExplicitEnvDirectory,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(false);

  sessionStorage.clear();
  const readOnlyLocal: Pick<Storage, "getItem" | "setItem"> = {
    getItem: (key) => (key === DIRECTORY_KEPT ? "https://old-plc.example" : null),
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  expect(rememberDirectory(readOnlyLocal, "https://new-plc.example")).toBe(false);

  const staticLoad1 = resolveConfig({
    runtime: {},
    env: { DEV: false },
    storage: readOnlyLocal,
    session: sessionStorage,
    hostname: "zuchiangmai.com",
  });
  expect(staticLoad1.directory).toBe("https://old-plc.example");
  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://new-plc.example",
      activeDirectory: staticLoad1.directory,
      hasExplicitEnvDirectory: false,
      storage: readOnlyLocal,
      session: sessionStorage,
    }),
  ).toBe(true);

  const staticLoad2 = resolveConfig({
    runtime: {},
    env: { DEV: false },
    storage: readOnlyLocal,
    session: sessionStorage,
    hostname: "zuchiangmai.com",
  });
  expect(staticLoad2.directory).toBe("https://new-plc.example");
  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://new-plc.example",
      activeDirectory: staticLoad2.directory,
      hasExplicitEnvDirectory: false,
      storage: readOnlyLocal,
      session: sessionStorage,
    }),
  ).toBe(false);

  const brokenSession: Pick<Storage, "getItem" | "setItem"> = {
    getItem: () => null,
    setItem: () => {
      throw new Error("SecurityError");
    },
  };
  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://new-plc.example",
      activeDirectory: "https://old-plc.example",
      hasExplicitEnvDirectory: false,
      storage: readOnlyLocal,
      session: brokenSession,
    }),
  ).toBe(false);

  const droppingSession: Pick<Storage, "getItem" | "setItem"> = {
    getItem: () => null,
    setItem: () => {},
  };
  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://new-plc.example",
      activeDirectory: "https://old-plc.example",
      hasExplicitEnvDirectory: false,
      storage: readOnlyLocal,
      session: droppingSession,
    }),
  ).toBe(false);

  sessionStorage.clear();
  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://new-plc.example",
      activeDirectory: "https://old-plc.example",
      hasExplicitEnvDirectory: true,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(false);
  expect(sessionStorage.getItem(DIRECTORY_RELOAD_KEY)).toBeNull();

  expect(
    shouldReloadForDirectory({
      askedDirectory: "https://cold-plc.example",
      activeDirectory: undefined,
      hasExplicitEnvDirectory: false,
      storage: localStorage,
      session: sessionStorage,
    }),
  ).toBe(false);
  expect(localStorage.getItem(DIRECTORY_KEPT)).toBe("https://cold-plc.example");
});
