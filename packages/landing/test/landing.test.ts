// @vitest-environment happy-dom
//
// The landing's own parts: where its words, sky and ground come from, and how a
// device that ran V0.2 keeps its saved choices (zumind 0170).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { createLandingLocale, hashId, L10N_EVENT, readPreferredLanguages } from "../src/l10n.ts";
import { DAWN, DAY, DUSK, NIGHT, PERSON_GROUND, paletteFor, routeSegment, splashGroundFor } from "../src/palette.ts";
import { startLanding } from "../src/runner.ts";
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
  // pol's key wins once it is there.
  storage.setItem(KEYS.langs, JSON.stringify(["ja"]));
  expect(readPreferredLanguages(storage, ["th"])).toEqual(["ja"]);
});

test("the words come from the device's cached os domain, V0.2's copy as a fallback, and are read again on pol:l10n", () => {
  const id = hashId("正在打开");
  const storage = memory({ [LEGACY_KEYS.l10nOs]: JSON.stringify({ [id]: ["Opening", "en"] }) });
  const locale = createLandingLocale({ storage });
  expect(locale.t("正在打开")).toBe("Opening");
  const target = new EventTarget();
  const off = locale.listen(target);
  storage.setItem(KEYS.l10nOs, JSON.stringify({ [id]: ["Ouverture", "fr"] }));
  target.dispatchEvent(new Event(L10N_EVENT));
  expect(locale.t("正在打开")).toBe("Ouverture");
  off();
  expect(L10N_EVENT).toBe("pol:l10n");
});

test("with no translation the source is said, spaced between Han and Latin", () => {
  const locale = createLandingLocale({ storage: memory(), languages: ["zh-Hans"] });
  expect(locale.t("我下到{city}", { city: "4Seas" })).toBe("我下到 4Seas");
});

test("every sentence the landing says is in V0.2's catalogue under os, with the same context", () => {
  const catalog = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../locale/src/locale/l10n/catalog.json"), "utf8"),
  ) as Record<string, Record<string, { s: string }>>;
  const said: [string, string][] = [
    ["城", "这个应用的名字：网页标题、加到手机主屏时的名字；别的语言用 Polis"],
    ["正在打开", ""],
    ["正在切换城", ""],
    ["网络较慢，请稍候", ""],
    ["我下到{city}", ""],
    ["昨天，我下到比雷埃夫斯港", ""],
    ["下到{city}去", ""],
    ["回到自己的城", ""],
  ];
  const lost = said.filter(([src, ctx]) => catalog.os?.[hashId(src, ctx)]?.s !== src).map(([src]) => src);
  expect(lost).toEqual([]);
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
  // V0.2's door and city addresses are gone: they are not grounds.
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
    // Frame 1 arms the scene; frame 2 builds it while the page is already ready well before minShow (1600ms).
    frames.shift()?.(16);
    document.documentElement.dataset.polReady = "1";
    frames.shift()?.(120);
    expect(host.style.pointerEvents).toBe("none");
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});
