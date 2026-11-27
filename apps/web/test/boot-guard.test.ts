// @vitest-environment happy-dom
//
// The start's guard (index.html, <script id="boot-guard">): what the page does when its modules do not run. On
// 2026-11-26 the page was opened with one file of the entry lost on the way, for each of six files in turn: every
// time the sky stayed up for good, with no word and no reload, because the script that reloads once for a lost file
// is part of that entry. The real script from index.html runs here, against the page as index.html has it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { hashId } from "../../../packages/locale/src/locale/i18n.ts";

const PAGE = readFileSync(join(import.meta.dirname, "../index.html"), "utf8");
const SOURCE = /<script id="boot-guard">([\s\S]*?)<\/script>/.exec(PAGE)?.[1] ?? "";

const root = document.documentElement;
const app = (): HTMLElement => document.getElementById("app") as HTMLElement;
const landing = (): HTMLElement => document.getElementById("landing") as HTMLElement;

// The listeners and the observer one run of the guard leaves, taken away after each test.
let undo: (() => void)[] = [];
let reload = vi.fn<() => void>();

/** Runs the guard as the page does: once, before the page's modules. */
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

/** The entry's script, as the built page carries it; an error on it is a file of the entry that did not arrive. */
function entry(): HTMLScriptElement {
  const script = document.createElement("script");
  script.type = "module";
  document.body.append(script);
  return script;
}

/** A script of the page stopping with an error, as the browser reports it. */
const stopped = (message: string, filename: string): boolean => window.dispatchEvent(new ErrorEvent("error", { message, filename }));

/** The observer's turn, which comes once the script that set the mark is done. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A browser older than the page is built for, or not. */
const browser = (old: boolean): void => {
  vi.stubGlobal("CSS", { supports: () => !old });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root.removeAttribute("data-pol-boot");
  root.removeAttribute("data-pol-ready");
  document.body.innerHTML = '<main id="app"></main><div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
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

test("a file of the entry that did not arrive: the page loads again by itself, once", () => {
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(reload).not.toHaveBeenCalled();
  vi.advanceTimersByTime(600);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem("pol.boot-retry")).toBe("1");
  expect(app().textContent).toBe("");
  expect(root.hasAttribute("data-pol-boot")).toBe(false);
});

test("the file did not arrive the second time either: the page says so, with a way to try again", () => {
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  vi.advanceTimersByTime(5_000);
  expect(reload).not.toHaveBeenCalled();
  expect(root.getAttribute("data-pol-boot")).toBe("failed");
  expect(landing().classList.contains("gone")).toBe(true);
  expect(app().firstChild?.textContent).toBe("pol 没有启动起来：页面文件没有下载完整");
  const again = app().querySelector("button");
  expect(again?.textContent).toBe("重试");
  expect(app().querySelectorAll("p")).toHaveLength(1);
  again?.click();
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
  expect(app().firstChild?.textContent).toBe("pol 没有启动起来：页面文件没有下载完整");
});

test("a script of the page the browser cannot read, before pol's start: the page says what the browser said", () => {
  guard();
  stopped("Uncaught SyntaxError: Unexpected token '{'", `${location.origin}/assets/context-D0wWfQnb.js`);
  expect(root.getAttribute("data-pol-boot")).toBe("failed");
  expect(app().firstChild?.textContent).toBe("pol 没有启动起来：SyntaxError: Unexpected token '{'");
  expect(app().querySelector("button")?.textContent).toBe("重试");
  expect(app().textContent).not.toContain("过旧");
});

test("in a browser older than the page is built for, the page says that as well", () => {
  browser(true);
  guard();
  stopped("Uncaught SyntaxError: Unexpected token '{'", `${location.origin}/assets/context-D0wWfQnb.js`);
  const lines = [...app().querySelectorAll("p")].map((p) => p.textContent);
  expect(lines).toEqual(["这个浏览器的版本过旧，请更新浏览器后再打开。", "重试"]);
});

test("a browser with color-mix() but no import maps (Safari 16.2 and 16.3) is told it is too old as well", () => {
  vi.spyOn(HTMLScriptElement, "supports").mockImplementation((type) => type !== "importmap");
  guard();
  stopped("Uncaught TypeError: Failed to resolve module specifier", `${location.origin}/assets/index-DsLh6XAi.js`);
  const lines = [...app().querySelectorAll("p")].map((p) => p.textContent);
  expect(lines).toEqual(["这个浏览器的版本过旧，请更新浏览器后再打开。", "重试"]);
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
  // A script written into the page reports the page's own address as its file.
  stopped("Uncaught TypeError: Cannot read properties of null (reading 'style')", location.href);
  stopped("Uncaught ReferenceError: nightMode is not defined", `${location.origin}${location.pathname}?from=reader#top`);
  const theirs = entry();
  // Given as a property of this one element: setting `src` would have the test's DOM go and fetch it.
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
  expect(app().textContent).toContain("pol 没有启动起来");
  expect(landing().classList.contains("gone")).toBe(true);
  root.setAttribute("data-pol-boot", "0.1");
  await vi.waitFor(() => expect(app().textContent).toBe(""));
  expect(landing().classList.contains("gone")).toBe(false);
  // From here the start reports its own failures, and an old browser is still told it is old.
  browser(true);
  root.setAttribute("data-pol-boot", "failed");
  app().textContent = "pol 没有启动起来：structuredClone is not defined";
  await vi.waitFor(() => expect(app().querySelector("p")?.textContent).toBe("这个浏览器的版本过旧，请更新浏览器后再打开。"));
  expect(app().querySelector("button")).toBeNull();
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

test("pol's own start failed in a browser older than the page is built for: the page adds that under what pol wrote", async () => {
  browser(true);
  guard();
  root.setAttribute("data-pol-boot", "failed");
  app().textContent = "pol 没有启动起来：structuredClone is not defined";
  await vi.waitFor(() => expect(app().querySelector("p")).not.toBeNull());
  expect(app().firstChild?.textContent).toBe("pol 没有启动起来：structuredClone is not defined");
  expect([...app().querySelectorAll("p")].map((p) => p.textContent)).toEqual(["这个浏览器的版本过旧，请更新浏览器后再打开。"]);
  expect(app().querySelector("button")).toBeNull();
});

test("pol's own start failed in a browser the page is built for: nothing is added", async () => {
  guard();
  root.setAttribute("data-pol-boot", "failed");
  app().textContent = "pol 没有启动起来：4 required row(s) did not activate";
  await turn();
  await turn();
  expect(app().childNodes).toHaveLength(1);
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
  // The property has to be absent, as in a browser from before modules.
  delete (HTMLScriptElement.prototype as { noModule?: boolean }).noModule;
  try {
    expect("noModule" in HTMLScriptElement.prototype).toBe(false);
    guard();
    expect(app().firstChild?.textContent).toBe("pol 没有启动起来：这个浏览器的版本过旧，请更新浏览器后再打开。");
    expect(app().querySelectorAll("p")).toHaveLength(1);
  } finally {
    if (had) Object.defineProperty(HTMLScriptElement.prototype, "noModule", had);
  }
});

/** The browser's languages, as the guard reads them. */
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
  expect(app().firstChild?.textContent).toBe("pol couldn’t start: some of the page’s files didn’t load");
  expect(app().querySelector("button")?.textContent).toBe("Try Again");
});

test("with no language kept the words follow the browser's", () => {
  localStorage.removeItem("pol.langs");
  browserSays(["zh-CN", "zh"]);
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(app().firstChild?.textContent).toBe("pol 没有启动起来：页面文件没有下载完整");
});

test("following the browser, kept as an empty list, reads the browser's languages", () => {
  localStorage.setItem("pol.langs", JSON.stringify([]));
  browserSays(["zh-CN", "zh"]);
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(app().firstChild?.textContent).toBe("pol 没有启动起来：页面文件没有下载完整");
});

test("Traditional Chinese is written in its own characters", () => {
  localStorage.setItem("pol.langs", JSON.stringify(["zh-Hant-TW"]));
  sessionStorage.setItem("pol.boot-retry", "1");
  guard();
  entry().dispatchEvent(new Event("error"));
  expect(app().firstChild?.textContent).toBe("pol 沒有啟動起來：頁面文件沒有下載完整");
  expect(app().querySelector("button")?.textContent).toBe("重試");
});

test("the sentences pol also says are said in pol's own words, in each language the guard writes", () => {
  // The guard cannot read the packs, so it carries these three sentences itself: they must stay the packs' words.
  const pack = (name: string): Record<string, Record<string, string>> =>
    JSON.parse(readFileSync(join(import.meta.dirname, `../../../packages/locale/src/locale/l10n/packs/${name}.json`), "utf8"));
  const shared: [domain: string, source: string][] = [
    ["pol-shell", "pol 没有启动起来：{why}"],
    ["os", "网络较慢，请稍候"],
    ["kernel", "重试"],
  ];
  for (const [domain, source] of shared) {
    expect(SOURCE).toContain(JSON.stringify(source));
    for (const name of ["en", "zh-Hant"]) {
      const said = pack(name)[domain]?.[hashId(source)];
      expect(said, `${name} ${domain} ${source}`).toBeTypeOf("string");
      expect(SOURCE).toContain(JSON.stringify(said));
    }
  }
});
