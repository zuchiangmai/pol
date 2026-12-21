// @vitest-environment happy-dom

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BootModuleError, requireBootModule } from "@pol/ui/fresh";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import words from "../boot-words.json" with { type: "json" };

const PAGE = readFileSync(join(import.meta.dirname, "../index.html"), "utf8");
const SOURCE = /<script id="boot-guard">([\s\S]*?)<\/script>/.exec(PAGE)?.[1] ?? "";

const root = document.documentElement;
const app = (): HTMLElement => document.getElementById("app") as HTMLElement;
const landing = (): HTMLElement => document.getElementById("landing") as HTMLElement;

let undo: (() => void)[] = [];
let reload = vi.fn<() => void>();

function guard(): void {
  const add = window.addEventListener.bind(window);
  const listen = vi.spyOn(window, "addEventListener").mockImplementation((...args: Parameters<typeof window.addEventListener>) => {
    add(...args);
    undo.push(() => window.removeEventListener(args[0], args[1], args[2]));
  });
  const Observer = MutationObserver;
  vi.stubGlobal(
    "MutationObserver",
    class extends Observer {
      constructor(seen: MutationCallback) {
        super(seen);
        undo.push(() => this.disconnect());
      }
    },
  );
  new Function(SOURCE)();
  listen.mockRestore();
  vi.stubGlobal("MutationObserver", Observer);
}

function entry(): HTMLScriptElement {
  const script = document.createElement("script");
  script.type = "module";
  document.body.append(script);
  return script;
}

const stopped = (message: string, filename: string): boolean => window.dispatchEvent(new ErrorEvent("error", { message, filename }));

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const browser = (old: boolean): void => {
  vi.stubGlobal("CSS", { supports: () => !old });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root.removeAttribute("data-pol-boot");
  root.removeAttribute("data-pol-ready");
  document.body.innerHTML = '<main id="app"></main><div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
  const dict = document.createElement("script");
  dict.id = "boot-words";
  dict.type = "application/json";
  dict.textContent = JSON.stringify(words);
  document.body.append(dict);
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("pol.langs", JSON.stringify(["zh-CN"]));
  reload = vi.fn<() => void>();
  vi.spyOn(location, "reload").mockImplementation(reload);
  browser(false);
});

afterEach(() => {
  for (const off of undo) off();
  undo = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("index.html carries the guard, ahead of the page's modules", () => {
  expect(SOURCE.length).toBeGreaterThan(500);
  expect(PAGE.indexOf('<script id="boot-guard">')).toBeLessThan(PAGE.indexOf('<script type="module"'));
});

test("a file of the entry that did not arrive: the page loads again by itself, once", async () => {
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(reload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(600);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem("pol.boot-retry")).toBe("1");
  expect(app().textContent).toContain(words["zh-Hans"].repair);
  expect(reload).toHaveBeenCalledTimes(1);
});

test("the file did not arrive the second time either: the page says so, with a way to try again", async () => {
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  vi.advanceTimersByTime(5_000);
  expect(reload).not.toHaveBeenCalled();
  expect(root.getAttribute("data-pol-boot")).toBe("failed");
  expect(landing().classList.contains("gone")).toBe(true);
  expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].files);
  const again = app().querySelector("button");
  expect(again?.textContent).toBe("重试");
  expect(app().querySelectorAll("p")).toHaveLength(1);
  again?.click();
  await turn();
  expect(reload).toHaveBeenCalledTimes(1);
});

test("with no storage for the tab, the page does not load again by itself", () => {
  const denied = (): never => {
    throw new DOMException("denied", "SecurityError");
  };
  vi.stubGlobal("sessionStorage", { getItem: denied, setItem: denied });
  guard();
  entry().dispatchEvent(new Event("error"));
  vi.advanceTimersByTime(5_000);
  expect(reload).not.toHaveBeenCalled();
  expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].files);
});

test("a script of the page the browser cannot read, before pol's start: the page hides engine text", () => {
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  stopped("Uncaught SyntaxError: Unexpected token '{'", `${location.origin}/assets/context-D0wWfQnb.js`);
  expect(root.getAttribute("data-pol-boot")).toBe("failed");
  expect(app().textContent).not.toContain("SyntaxError");
  expect(app().textContent).toContain(words["zh-Hans"].files);
  expect(app().querySelector("button")?.textContent).toBe("重试");
  expect(app().textContent).not.toContain("过旧");
});

test("in a browser older than the page is built for, the page says that as well", () => {
  browser(true);
  guard();
  stopped("Uncaught SyntaxError: Unexpected token '{'", `${location.origin}/assets/context-D0wWfQnb.js`);
  const lines = [...app().querySelectorAll("p")].map((p) => p.textContent);
  expect(lines).toEqual([words["zh-Hans"].old]);
});

test("a browser with color-mix() but no import maps (Safari 16.2 and 16.3) is told it is too old as well", () => {
  vi.spyOn(HTMLScriptElement, "supports").mockImplementation((type) => type !== "importmap");
  guard();
  stopped("Uncaught TypeError: Failed to resolve module specifier", `${location.origin}/assets/index-DsLh6XAi.js`);
  const lines = [...app().querySelectorAll("p")].map((p) => p.textContent);
  expect(lines).toEqual([words["zh-Hans"].old]);
});

test("an error from somewhere else, or one with no file, is not the page's", () => {
  guard();
  stopped("Script error.", "");
  stopped("Uncaught TypeError: x is not a function", "https://injected.example/night-mode.js");
  const picture = document.createElement("img");
  document.body.append(picture);
  picture.dispatchEvent(new Event("error"));
  expect(root.hasAttribute("data-pol-boot")).toBe(false);
  expect(app().textContent).toBe("");
});

test("a script a browser or an extension put into the page is not the page's either", () => {
  guard();
  stopped("Uncaught TypeError: Cannot read properties of null (reading 'style')", location.href);
  stopped("Uncaught ReferenceError: nightMode is not defined", `${location.origin}${location.pathname}?from=reader#top`);
  const theirs = entry();
  Object.defineProperty(theirs, "src", { value: "https://injected.example/reader.mjs" });
  theirs.dispatchEvent(new Event("error"));
  vi.advanceTimersByTime(5_000);
  expect(reload).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("pol.boot-retry")).toBeNull();
  expect(root.hasAttribute("data-pol-boot")).toBe(false);
  expect(app().textContent).toBe("");
});

test("pol's start begins after the guard spoke: the guard takes its words back, and the loading page is up again", async () => {
  guard();
  stopped("Uncaught SyntaxError: Unexpected token '{'", `${location.origin}/assets/context-D0wWfQnb.js`);
  expect(app().textContent).toContain(words["zh-Hans"].repair);
  expect(landing().classList.contains("gone")).toBe(true);
  root.setAttribute("data-pol-boot", "0.1");
  await vi.waitFor(() => expect(app().textContent).toBe(""));
  expect(landing().classList.contains("gone")).toBe(false);
  browser(true);
  root.setAttribute("data-pol-boot", "failed");
  await vi.waitFor(() => expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].old));
  expect(app().querySelector("button")?.textContent).toBe("重试");
  expect(reload).not.toHaveBeenCalled();
});

test("once pol's start has begun, its errors are its own to report", () => {
  guard();
  root.setAttribute("data-pol-boot", "0.1");
  stopped("Uncaught TypeError: x is not a function", `${location.origin}/assets/index-DsLh6XAi.js`);
  entry().dispatchEvent(new Event("error"));
  vi.advanceTimersByTime(10_000);
  expect(root.getAttribute("data-pol-boot")).toBe("0.1");
  expect(app().textContent).toBe("");
  expect(reload).not.toHaveBeenCalled();
});

test("the app can signal a failure without a reason and never print the raw exception", async () => {
  guard();
  root.setAttribute("data-pol-boot", "failed");
  app().textContent = "4 required row(s) did not activate";
  await turn();
  expect(app().textContent).not.toContain("required");
  expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].unknown);
  expect(app().querySelectorAll("button")).toHaveLength(2);
});

test("while the entry is still on its way after seven seconds, the loading page says the network is slow", () => {
  guard();
  vi.advanceTimersByTime(6_900);
  expect(landing().querySelector(".landing-line")?.textContent).toBe("");
  vi.advanceTimersByTime(200);
  expect(landing().querySelector(".landing-line")?.textContent).toBe("网络较慢，请稍候");
});

test("once pol's start has begun, the loading page's own script says its lines", () => {
  guard();
  root.setAttribute("data-pol-boot", "0.3");
  vi.advanceTimersByTime(8_000);
  expect(landing().querySelector(".landing-line")?.textContent).toBe("");
});

test("a browser with no modules is told it is too old, at once", () => {
  const had = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, "noModule");
  delete (HTMLScriptElement.prototype as { noModule?: boolean }).noModule;
  try {
    expect("noModule" in HTMLScriptElement.prototype).toBe(false);
    guard();
    expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].old);
    expect(app().querySelectorAll("p")).toHaveLength(1);
  } finally {
    if (had) Object.defineProperty(HTMLScriptElement.prototype, "noModule", had);
  }
});

const browserSays = (languages: string[]): void => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
  vi.spyOn(navigator, "language", "get").mockReturnValue(languages[0] ?? "");
};

test("the words follow the person's language as pol keeps it", () => {
  localStorage.setItem("pol.langs", JSON.stringify(["en"]));
  browserSays(["zh-CN"]);
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(app().querySelector("p")?.textContent).toBe(words.en.files);
  expect(app().querySelector("button")?.textContent).toBe("Try Again");
});

test("with no language kept the words follow the browser's", () => {
  localStorage.removeItem("pol.langs");
  browserSays(["zh-CN", "zh"]);
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].files);
});

test("following the browser, kept as an empty list, reads the browser's languages", () => {
  localStorage.setItem("pol.langs", JSON.stringify([]));
  browserSays(["zh-CN", "zh"]);
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].files);
});

test("Traditional Chinese is written in its own characters", () => {
  localStorage.setItem("pol.langs", JSON.stringify(["zh-Hant-TW"]));
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(app().querySelector("p")?.textContent).toBe(words["zh-Hant"].files);
  expect(app().querySelector("button")?.textContent).toBe(words["zh-Hant"].retry);
});

test.each(Object.entries(words))("the guard renders %s even before the locale bundle loads", (locale, text) => {
  localStorage.setItem("pol.langs", JSON.stringify([locale]));
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  bootError();
  expect(app().querySelector("h1")?.textContent).toBe(text.title);
  expect(app().querySelector("p")?.textContent).toBe(text.files);
  expect([...app().querySelectorAll("button")].map((b) => b.textContent)).toEqual([text.retry, text.copy]);
});

test("a missing module or required export is classified before destructuring", async () => {
  for (const mod of [null, undefined, {}, { CITY_KEPT: undefined }]) {
    await expect(requireBootModule<{ CITY_KEPT?: string | undefined }>(Promise.resolve(mod), "city-shell", "CITY_KEPT")).rejects.toThrow(
      BootModuleError,
    );
  }
  const valid = { CITY_KEPT: "pol.city" };
  await expect(requireBootModule(Promise.resolve(valid), "city-shell", "CITY_KEPT")).resolves.toBe(valid);
  const cause = new SyntaxError("truncated");
  await expect(requireBootModule(Promise.reject(cause), "city-shell")).rejects.toMatchObject({
    name: "BootModuleError",
    stage: "city-shell",
    cause,
  });
});

const cityAsset = "/assets/city-shell-ABCDEFGH.js";
function bootError() {
  root.setAttribute("data-pol-boot", "0.1");
  window.dispatchEvent(
    new CustomEvent("pol:boot-error", {
      detail: {
        kind: "files",
        stage: "city-shell",
        name: "TypeError",
        message: "Cannot destructure property 'CITY_KEPT' from null or undefined value",
      },
    }),
  );
  root.setAttribute("data-pol-boot", "failed");
}

test("a missing city module gives a localised recovery action without exposing the exception", async () => {
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  bootError();
  await turn();
  expect(app().textContent).toContain("部分页面文件未能正确加载，请重试。");
  expect(app().textContent).not.toContain("CITY_KEPT");
  expect(app().querySelectorAll("button")).toHaveLength(2);
});

function setupRepair(fresh: string, cached = "", type = "text/javascript") {
  const good = "export const ok = 1";
  const hash = `sha256-${createHash("sha256").update(good).digest("base64")}`;
  const manifest = document.createElement("script");
  manifest.type = "application/json";
  manifest.id = "boot-assets";
  manifest.textContent = JSON.stringify({ files: { [cityAsset]: hash }, build: "a".repeat(40) });
  document.body.append(manifest);
  localStorage.setItem("pol.city", "saved");
  localStorage.setItem("draft", "unsent");
  sessionStorage.setItem("unrelated", "keep");
  const cache = {
    match: vi.fn(async () => new Response(cached, { headers: { "content-type": "text/javascript" } })),
    put: vi.fn(async () => undefined),
  };
  const open = vi.fn(async () => cache);
  vi.stubGlobal("caches", { open });
  const request = vi.fn(async () => new Response(fresh, { headers: { "content-type": type } }));
  vi.stubGlobal("fetch", request);
  guard();
  bootError();
  return { open, cache, request };
}

test("a bad city module is replaced once before reload, leaving data and other assets alone", async () => {
  const { cache, open } = setupRepair("export const ok = 1");
  bootError();
  await vi.waitFor(() => expect(cache.put).toHaveBeenCalledWith(cityAsset, expect.anything()));
  vi.advanceTimersByTime(5000);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith("pol-page-v2");
  expect(cache.put).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem("draft")).toBe("unsent");
  expect(localStorage.getItem("pol.city")).toBe("saved");
  expect(sessionStorage.getItem("unrelated")).toBe("keep");
});

test.each([
  ["", "text/javascript"],
  ["export const wrong = 1", "text/javascript"],
  ["export const ok = 1", "text/html"],
])("a damaged replacement %s (%s) is never installed", async (body, mime) => {
  const { cache } = setupRepair(body, "bad", mime);
  await vi.waitFor(() => expect(app().querySelector("button")).not.toBeNull());
  expect(cache.put).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(app().textContent).toContain(words["zh-Hans"].files);
});

test("a verified file is kept without a second download", async () => {
  const { cache, request } = setupRepair("bad", "export const ok = 1");
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(cache.put).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(1);
});

test("an offline start keeps the cache and reports a connection problem", () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const open = vi.fn();
  vi.stubGlobal("caches", { open });
  guard();
  bootError();
  vi.advanceTimersByTime(9000);
  expect(open).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].offline);
});

test("a terminal failure copies only allowlisted diagnostics", async () => {
  const writeText = vi.fn(async (_text: string) => undefined);
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue({ ...navigator.clipboard, writeText });
  sessionStorage.setItem("pol.boot-retry", "1");
  localStorage.setItem("draft", "private");
  guard();
  bootError();
  app().querySelectorAll("button")[1]?.click();
  await turn();
  const text = writeText.mock.calls[0]?.[0] ?? "";
  expect(JSON.parse(text)).toMatchObject({ stage: "city-shell", error: "TypeError", reason: "files", retry: "used" });
  expect(text).not.toMatch(/CITY_KEPT|private|https?:|did:zu|draft/);
  expect(app().textContent).toContain(words["zh-Hans"].copied);
});
test("when clipboard permission is denied a selectable report is shown", async () => {
  vi.spyOn(navigator, "clipboard", "get").mockImplementation(() => {
    throw new Error("denied");
  });
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  bootError();
  app().querySelectorAll("button")[1]?.click();
  await turn();
  expect(app().querySelector("textarea")?.value).toContain("city-shell");
});

test("a controlled tab reads the verified replacement at the original URL before WebKit reloads", async () => {
  vi.stubGlobal("navigator", { languages: ["zh-CN"], serviceWorker: { controller: {} } });
  const { request, cache } = setupRepair("export const ok = 1");
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledWith(
    expect.stringContaining(`${cityAsset}?pol-boot-repair=`),
    expect.objectContaining({ cache: "reload" }),
  );
  expect(request).toHaveBeenCalledWith(cityAsset, expect.objectContaining({ cache: "reload" }));
  expect(request.mock.invocationCallOrder.at(-1)).toBeGreaterThan(cache.put.mock.invocationCallOrder[0] ?? 0);
  expect(reload.mock.invocationCallOrder[0]).toBeGreaterThan(request.mock.invocationCallOrder.at(-1) ?? 0);
});

test("a newer confirmed release after the one allowed retry offers a manual reload", async () => {
  sessionStorage.setItem("pol.boot-retry", "1");
  sessionStorage.setItem("pol.boot-repair", "1");
  const marker = document.createElement("script");
  marker.type = "application/json";
  marker.id = "boot-assets";
  marker.textContent = JSON.stringify({ build: "a".repeat(40) });
  document.body.append(marker);
  vi.stubGlobal("fetch", async () => Response.json({ commit: "b".repeat(40) }));
  guard();
  bootError();
  await vi.waitFor(() => expect(app().querySelector("p")?.textContent).toBe(words["zh-Hans"].update));
  expect(reload).not.toHaveBeenCalled();
  expect(app().querySelector("button")?.textContent).toBe(words["zh-Hans"].reload);
  app().querySelector("button")?.click();
  expect(reload).toHaveBeenCalledTimes(1);
});

test("a hung download offers controls without another automatic navigation", async () => {
  const { cache } = setupRepair("bad");
  cache.match.mockImplementationOnce(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(8500);
  expect(app().querySelectorAll("button")).toHaveLength(2);
  expect(reload).not.toHaveBeenCalled();
  expect(cache.put).not.toHaveBeenCalled();
});

test("failed pages never take over a successfully mounted app", () => {
  guard();
  root.setAttribute("data-pol-ready", "1");
  app().textContent = "Unsent notes";
  window.dispatchEvent(new CustomEvent("pol:boot-error", { detail: { stage: "city-shell", kind: "files" } }));
  expect(app().textContent).toBe("Unsent notes");
  expect(sessionStorage.getItem("pol.boot-retry")).toBeNull();
});

test("a tab stuck after the legacy reload gets one repair with the new guard", async () => {
  sessionStorage.setItem("pol.boot-retry", "1");
  const { cache } = setupRepair("export const ok = 1");
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(cache.put).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem("pol.boot-repair")).toBe("1");
  root.setAttribute("data-pol-boot", "1");
  root.setAttribute("data-pol-ready", "1");
  await turn();
  expect(sessionStorage.getItem("pol.boot-repair")).toBeNull();
  expect(sessionStorage.getItem("unrelated")).toBe("keep");
});

test("a repeated module failure stops without an automatic repair loop", async () => {
  sessionStorage.setItem("pol.boot-retry", "1");
  sessionStorage.setItem("pol.boot-repair", "1");
  const { cache } = setupRepair("export const ok = 1");
  await vi.advanceTimersByTimeAsync(15000);
  expect(cache.put).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(app().querySelectorAll("button")).toHaveLength(2);
  app().querySelector("button")?.click();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(cache.put).toHaveBeenCalledTimes(1);
});
