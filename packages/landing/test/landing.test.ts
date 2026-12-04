// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { BOOT_DICTS, createLandingLocale, hashId, L10N_EVENT, readPreferredLanguages, siteNameOf } from "../src/l10n.ts";
import { DAWN, DAY, DUSK, NIGHT, PERSON_GROUND, paletteFor, routeSegment, splashGroundFor } from "../src/palette.ts";
import { flyLanding, startLanding } from "../src/runner.ts";
import { KEYS, LEGACY_KEYS, readVisitState, resolveWhere, type StorageLike } from "../src/storage.ts";

const memory = (seed: Record<string, string> = {}): StorageLike & { data: Map<string, string> } => {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
};

test("a language chosen under V0.2's key is read once and kept under pol's", () => {
  const storage = memory({ [LEGACY_KEYS.langs]: JSON.stringify(["en"]) });
  expect(readPreferredLanguages(storage, ["th"])).toEqual(["en"]);
  expect(storage.data.get(KEYS.langs)).toBe(JSON.stringify(["en"]));
  storage.setItem(KEYS.langs, JSON.stringify(["ja"]));
  expect(readPreferredLanguages(storage, ["th"])).toEqual(["ja"]);
});

test("the words come from the device's cached os domain, V0.2's copy as a fallback, and are read again on pol:l10n", () => {
  const id = hashId("Opening");
  const storage = memory({ [LEGACY_KEYS.l10nOs]: JSON.stringify({ [id]: ["正在打开", "zh-Hans"] }) });
  const locale = createLandingLocale({ storage });
  expect(locale.t("Opening")).toBe("正在打开");
  const target = new EventTarget();
  const off = locale.listen(target);
  storage.setItem(KEYS.l10nOs, JSON.stringify({ [id]: ["Ouverture", "fr"] }));
  target.dispatchEvent(new Event(L10N_EVENT));
  expect(locale.t("Opening")).toBe("Ouverture");
  off();
  expect(L10N_EVENT).toBe("pol:l10n");
});

function pageWith(siteName?: string): Document {
  const doc = document.implementation.createHTMLDocument();
  const title = doc.createElement("title");
  title.textContent = siteName ?? "城";
  doc.head.append(title);
  const meta = (attr: string, key: string, content: string): void => {
    const el = doc.createElement("meta");
    el.setAttribute(attr, key);
    el.setAttribute("content", content);
    doc.head.append(el);
  };
  meta("name", "apple-mobile-web-app-title", "城");
  if (siteName !== undefined) meta("property", "og:site_name", siteName);
  return doc;
}

const APP_NAME = hashId("Polis", "App name: web page title and the name when added to a phone home screen; other languages use Polis");
const homeScreen = (doc: Document): string | null =>
  doc.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content") ?? null;

test("a head the host filled names the city (og:site_name): the tab keeps its title, the home screen is still the app's", () => {
  const storage = memory({ [KEYS.l10nOs]: JSON.stringify({ [APP_NAME]: ["Polis", "en"] }) });
  const locale = createLandingLocale({ storage });
  const doc = pageWith("测试城邦");
  expect(siteNameOf(doc)).toBe("测试城邦");
  locale.syncTitle(doc);
  expect(doc.title).toBe("测试城邦");
  expect(homeScreen(doc)).toBe("Polis");
  const target = new EventTarget();
  const off = locale.listen(target);
  storage.setItem(KEYS.l10nOs, JSON.stringify({ [APP_NAME]: ["Polis!", "en"] }));
  target.dispatchEvent(new Event(L10N_EVENT));
  expect(doc.title).toBe("测试城邦");
  expect(homeScreen(doc)).toBe("Polis!");
  off();
  expect(siteNameOf(pageWith(" "))).toBeUndefined();
});

test("a head not filled: the tab is the app's name, again on pol:l10n, until the layout names it; then it stays", () => {
  const storage = memory({ [KEYS.l10nOs]: JSON.stringify({ [APP_NAME]: ["Polis", "en"] }) });
  const locale = createLandingLocale({ storage });
  const doc = pageWith();
  expect(siteNameOf(doc)).toBeUndefined();
  locale.syncTitle(doc);
  expect(doc.title).toBe("Polis");
  const target = new EventTarget();
  const off = locale.listen(target);
  storage.setItem(KEYS.l10nOs, JSON.stringify({ [APP_NAME]: ["Polis!", "en"] }));
  target.dispatchEvent(new Event(L10N_EVENT));
  expect(doc.title).toBe("Polis!");
  doc.title = "This city";
  storage.setItem(KEYS.l10nOs, JSON.stringify({ [APP_NAME]: ["Polis", "en"] }));
  target.dispatchEvent(new Event(L10N_EVENT));
  expect(doc.title).toBe("This city");
  expect(homeScreen(doc)).toBe("Polis");
  off();
  document.title = "测试城邦";
  const later = createLandingLocale({ storage });
  const off2 = later.listen(target);
  target.dispatchEvent(new Event(L10N_EVENT));
  expect(document.title).toBe("测试城邦");
  off2();
});

test("Chinese the landing carries is spaced between Han and Latin; with no translation the English source is said", () => {
  const locale = createLandingLocale({ storage: memory({ [KEYS.langs]: JSON.stringify(["zh-Hans"]) }) });
  expect(locale.t("I went down to {city}", { city: "4Seas" })).toBe("我下到 4Seas");
  expect(locale.t("A sentence the landing does not carry")).toBe("A sentence the landing does not carry");
});

test("a person who never picked a language lands in the browser's, from the first visit", () => {
  const storage = memory();
  expect(readPreferredLanguages(storage, ["zh-CN", "zh"])).toEqual(["zh-CN", "zh"]);
  expect(createLandingLocale({ storage, languages: ["zh-CN"] }).t("Opening")).toBe("正在打开");
  expect(createLandingLocale({ storage, languages: ["zh-TW"] }).t("Opening")).toBe("正在打開");
  expect(createLandingLocale({ storage, languages: ["zh-HK"] }).t("Opening")).toBe("正在打開");
  const locale = createLandingLocale({ storage, languages: ["en-US"] });
  expect(locale.t("Opening")).toBe("Opening");
  expect(locale.t("I went down to {city}", { city: "4Seas" })).toBe("I went down to 4Seas");
  const doc = pageWith();
  locale.syncTitle(doc);
  expect(doc.title).toBe("Polis");
  expect(homeScreen(doc)).toBe("Polis");
});

test("a language picked is kept: Chinese is carried, V0.2's old zh is Chinese, another language falls back to English", () => {
  const zh = createLandingLocale({ storage: memory({ [KEYS.langs]: JSON.stringify(["zh-Hans"]) }), languages: ["en-US"] });
  expect(zh.t("Opening")).toBe("正在打开");
  const old = memory({ [LEGACY_KEYS.lang]: "zh" });
  expect(readPreferredLanguages(old, ["en-US"])).toEqual(["zh-Hans"]);
  expect(createLandingLocale({ storage: old }).t("Opening")).toBe("正在打开");
  expect(createLandingLocale({ storage: memory({ [KEYS.langs]: JSON.stringify(["fr"]) }) }).t("Opening")).toBe("Opening");
});

test("following the browser is a choice kept as an empty list: the browser's languages are read then", () => {
  const storage = memory({ [KEYS.langs]: JSON.stringify([]) });
  expect(readPreferredLanguages(storage, ["zh-CN"])).toEqual(["zh-CN"]);
  expect(createLandingLocale({ storage, languages: ["zh-CN"] }).t("Opening")).toBe("正在打开");
  expect(createLandingLocale({ storage, languages: ["en-GB"] }).t("Opening")).toBe("Opening");
});

const SAID: readonly [src: string, ctx: string][] = [
  ["Polis", "App name: web page title and the name when added to a phone home screen; other languages use Polis"],
  ["Opening", ""],
  ["Switching cities…", ""],
  ["The connection is slow. This may take a moment.", ""],
  ["I went down to {city}", ""],
  ["I went down yesterday to the Piraeus", ""],
  ["Going down to {city}", ""],
  ["Heading back to your city", ""],
];

const locales = join(dirname(fileURLToPath(import.meta.url)), "../../locale/src/locale/l10n");

test("every sentence the landing says is in V0.2's catalogue under os, with the same context", () => {
  const catalog = JSON.parse(readFileSync(join(locales, "catalog.json"), "utf8")) as Record<string, Record<string, { s: string }>>;
  const lost = SAID.filter(([src, ctx]) => catalog.os?.[hashId(src, ctx)]?.s !== src).map(([src]) => src);
  expect(lost).toEqual([]);
});

test("the landing says its English sources as they are, and carries each Chinese pack's words for every sentence it says", () => {
  const packOf = (lang: string) =>
    JSON.parse(readFileSync(join(locales, `packs/${lang}.json`), "utf8")) as Record<string, Record<string, string>>;
  expect(BOOT_DICTS.en).toBeUndefined();
  for (const [src, ctx] of SAID) expect(packOf("en").os?.[hashId(src, ctx)] ?? src, src).toBe(src);
  for (const lang of ["zh-Hans", "zh-Hant", "zh-Hant-HK"]) {
    const pack = packOf(lang);
    const own = BOOT_DICTS[lang] ?? {};
    const said = SAID.map(([src, ctx]) => hashId(src, ctx)).filter((id) => pack.os?.[id] !== undefined);
    expect(Object.keys(own).sort(), lang).toEqual(said.sort());
    for (const id of said) expect(own[id], `${lang} ${id}`).toEqual([pack.os?.[id], lang]);
  }
  expect(Object.keys(BOOT_DICTS["zh-Hans"] ?? {})).toHaveLength(SAID.length);
});

test("the sky follows local time, and dark mode is night", () => {
  const at = (h: number, m = 0): Date => new Date(2026, 10, 24, h, m);
  expect(paletteFor({ dark: false, now: at(4, 59) })).toBe(NIGHT);
  expect(paletteFor({ dark: false, now: at(6) })).toBe(DAWN);
  expect(paletteFor({ dark: false, now: at(12) })).toBe(DAY);
  expect(paletteFor({ dark: false, now: at(18) })).toBe(DUSK);
  expect(paletteFor({ dark: false, now: at(19, 30) })).toBe(NIGHT);
  expect(paletteFor({ dark: true, now: at(12) })).toBe(NIGHT);
});

test("a person's site is paper, an app's address its ground, the city's own address the descent", () => {
  expect(splashGroundFor("/@alice")).toBe(PERSON_GROUND);
  expect(splashGroundFor("/events/x")).toBe("#4E1F2B");
  expect(splashGroundFor("/", "#/workshop")).toBe("#C8643C");
  expect(splashGroundFor("/")).toBeUndefined();
  expect(splashGroundFor("/visit/0123456789abcdef")).toBeUndefined();
  expect(routeSegment("/join/did:zu:abc")).toBe("join");
  expect(routeSegment("/polis2.exe.xyz/join/did:zu:abc")).toBe("join");
  expect(routeSegment("/polis2.exe.xyz/")).toBe("");
});

test("visits count up under pol's keys, continuing V0.2's count, and a city pol kept is the one landed on", () => {
  const storage = memory({ [LEGACY_KEYS.visits]: "4", [LEGACY_KEYS.citySeed]: "77" });
  const day = new Date(2026, 10, 24, 12);
  const first = readVisitState(storage, day);
  expect(first).toEqual({ seed: 77, visits: 5, firstToday: true });
  expect(readVisitState(storage, day)).toEqual({ seed: 77, visits: 6, firstToday: false });
  expect(resolveWhere(storage, first)).toEqual({ seed: 77, grow: 5, name: "", device: true });
  storage.setItem(KEYS.city, JSON.stringify({ did: "did:zu:abc", name: "4Seas" }));
  expect(resolveWhere(storage, first)).toMatchObject({ name: "4Seas", grow: 20, device: false });
});

test("once the underlying page signals ready, the descent overlay disables pointer events immediately so clicks pass through", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  history.replaceState(null, "", "/");
  delete document.documentElement.dataset.polReady;
  document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';
  const host = document.getElementById("landing") as HTMLElement;

  const stop = startLanding({ storage: memory(), session: memory() });
  try {
    frames.shift()?.(16);
    document.documentElement.dataset.polReady = "1";
    frames.shift()?.(120);
    expect(host.style.pointerEvents).toBe("none");
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});

test("cached devices dismiss #landing at 0 ms across days without a boot bar; uncached deep links show #boot-bar until ready", async () => {
  const day = new Date(2026, 10, 24, 12);
  const yesterday = new Date(2026, 10, 23, 12).toDateString();
  const cachedCity = JSON.stringify({ did: "did:zu:city1", name: "4Seas" });
  for (const scenario of [
    {
      url: "/health",
      storage: memory({ [KEYS.langs]: JSON.stringify(["en"]) }),
      session: memory({ [KEYS.bootRetry]: "1" }),
      expectBar: true,
    },
    { url: "/events", storage: memory(), session: memory({ [KEYS.bootRetry]: "1" }), expectBar: true },
    { url: "/@alice", storage: memory(), session: memory({ [KEYS.bootRetry]: "1" }), expectBar: true },
    { url: "/new", storage: memory(), session: memory({ [KEYS.bootRetry]: "1" }), expectBar: true },
    { url: "/app/abc/s/1", storage: memory(), session: memory({ [KEYS.bootRetry]: "1" }), expectBar: true },
    {
      url: "/",
      storage: memory({ [KEYS.city]: cachedCity, [KEYS.visits]: "3", [KEYS.landedDay]: yesterday }),
      session: memory({ [KEYS.bootRetry]: "1" }),
      expectBar: false,
    },
    {
      url: "/events",
      storage: memory({ [KEYS.city]: cachedCity }),
      session: memory({ [KEYS.bootRetry]: "1" }),
      expectBar: false,
    },
    {
      url: "/",
      storage: memory({ [KEYS.visits]: "2", [KEYS.landedDay]: day.toDateString() }),
      session: memory({ [KEYS.bootRetry]: "1" }),
      expectBar: true,
    },
    {
      url: "/",
      storage: memory(),
      session: memory({ [KEYS.bootRetry]: "1", "pol:quiet-boot": "1" }),
      expectBar: false,
    },
  ]) {
    history.replaceState(null, "", scenario.url);
    delete document.documentElement.dataset.polReady;
    delete document.documentElement.dataset.polBoot;
    document.body.innerHTML = '<div id="landing" role="status"><canvas></canvas><p class="landing-line"></p></div>';

    const stop = startLanding({ storage: scenario.storage, session: scenario.session, now: () => day });
    try {
      expect(document.getElementById("landing")).toBeNull();
      expect(document.getElementById("boot-bar") !== null, scenario.url).toBe(scenario.expectBar);
      expect(scenario.session.getItem("pol:quiet-boot")).toBeNull();
      expect(scenario.session.getItem(KEYS.bootRetry)).toBe("1");
      document.documentElement.dataset.polReady = "1";
      await vi.waitFor(() => expect(scenario.session.getItem(KEYS.bootRetry)).toBeNull());
      expect(document.getElementById("boot-bar")).toBeNull();
    } finally {
      stop();
    }
  }
});

test("flyLanding mounts and animates the city-switch descent overlay even on repeat visits", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  document.body.innerHTML = "";
  const stop = flyLanding({ storage: memory({ [KEYS.visits]: "5", [KEYS.landedDay]: new Date().toDateString() }), session: memory() });
  try {
    expect(document.getElementById("landing")).not.toBeNull();
    expect(document.querySelector("#landing canvas")).not.toBeNull();
    expect(frames.length).toBeGreaterThan(0);
  } finally {
    stop();
    expect(document.getElementById("landing")).toBeNull();
    vi.unstubAllGlobals();
  }
});
