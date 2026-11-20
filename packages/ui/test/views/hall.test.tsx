// @vitest-environment happy-dom
//
// 设置 as the device draws it: V0.2's 市政厅, with the name card leading to
// 身份 and the place hall.section where 身份 and 服务 come in. 语言 lists the
// built-in languages, keeps the choice the way V0.2's i18n.js does, and gives
// the text still to translate; 数据 shows the space the city gives, whether
// everything reached the city, and the newest signed records; 应用 leads to
// the workshop.

import type { HallApi, HallCity } from "@pol/app-kit/views/hall";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { standInOs } from "../../src/testing.ts";
import { applyPrefs } from "../../src/v02/lib/i18n.js";
import { views } from "../../src/views/hall/index.ts";

// The tests read V0.2's source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

const T = 1794528000000;

const KEPT: HallCity[] = [
  { did: "did:zu:zutest", name: "zutest", standing: "coordinator", own: true, shown: true, quiet: false, records: 40, lastCoordinator: false },
  {
    did: "did:zu:chiangmai",
    name: "清迈",
    about: "Zuzalu 在清迈的城",
    host: "https://zuchiangmai.com",
    standing: "resident",
    own: false,
    shown: false,
    quiet: false,
    records: 4210,
    lastCoordinator: false,
  },
  { did: "did:zu:dali", name: "大理", standing: "visitor", own: false, shown: false, quiet: true, records: 0, lastCoordinator: false },
];

function fakeApi(cities: HallCity[] = KEPT): HallApi & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    cities: () => cities,
    quiet: (did, on) => void calls.push(`quiet ${did} ${on}`),
    forgetCity: (did) => {
      calls.push(`forget ${did}`);
      return true;
    },
    leave: async (did) => {
      calls.push(`leave ${did}`);
    },
    me: () => "did:zu:me",
    city: () => "zutest",
    space: async () => ({ used: 88_000, quota: 200_000_000 }),
    signed: (n) =>
      [
        { type: "ev/join", at: T },
        { type: "id/card", at: T - 1 },
        { type: "city/role", at: T - 2 },
      ].slice(0, n),
    apps: () => 7,
    host: () => "https://city.example",
    settled: () => true,
    data: () => ({ records: 12, mine: 5, pending: 1, refused: 2 }),
    files: async () => ({ kept: 3, pending: 1 }),
    recover: async () => {
      calls.push("recover");
      return { before: 12, after: 15 };
    },
    watch: () => () => {},
  };
}

function sheetOs(said: string[], sheets: HTMLElement[]) {
  return standInOs({
    toast: (text) => void said.push(text),
    sheet: (html, onMount) => {
      const el = document.createElement("div");
      el.innerHTML = html;
      document.body.append(el);
      sheets.push(el);
      onMount?.(el, () => el.remove());
      return () => el.remove();
    },
  });
}

type Owner = Readonly<Record<string, unknown>>;

async function draw(api: HallApi, sub: string, os = standInOs(), places: [string, Owner][] = []): Promise<HTMLElement> {
  const Page = await views.hall?.load();
  if (!Page) throw new Error("no hall view");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const renderSlot = (name: string, owner: Owner) => {
    places.push([name, owner]);
    return null;
  };
  act(() => root.render(<Page os={os} api={api as never} sub={sub} renderSlot={renderSlot as never} />));
  await settle();
  return box;
}

test("the side has the name card, then 语言, 数据 and 应用 with what is in each; 身份 and 服务 come in through hall.section", async () => {
  const places: [string, Owner][] = [];
  const box = await draw(fakeApi(), "", standInOs(), places);
  expect(box.querySelector(".hl-me")?.getAttribute("href")).toBe("/settings/hall/me");
  expect(box.querySelector(".hl-me")?.textContent).toContain("找回方式、设备");
  expect([...box.querySelectorAll(".hl-item")].map((a) => a.getAttribute("href"))).toEqual([
    "/settings/hall/cities",
    "/settings/hall/lang",
    "/settings/hall/data",
    "/settings/hall/apps",
  ]);
  expect([...box.querySelectorAll(".hl-item .grow")].map((n) => n.textContent)).toEqual(["城", "语言", "数据", "应用"]);
  const peeks = [...box.querySelectorAll(".hl-peek")].map((n) => n.textContent);
  expect([peeks[0], ...peeks.slice(2)]).toEqual(["3 座", "12 条", "7 个"]);
  // With nothing chosen the pane is 身份, which the shell's view draws into the place.
  expect(box.querySelector(".hl-head h2")?.textContent).toBe("身份");
  expect(places).toContainEqual(["hall.section", { section: "me", place: "pane", sub: "", home: "/settings/hall" }]);
  expect(places).toContainEqual(["hall.section", { section: "me", place: "nav", home: "/settings/hall" }]);
});

test("a section's own pages are handed on: /settings/hall/me/key gives 身份 the sub key", async () => {
  const places: [string, Owner][] = [];
  const key = await draw(fakeApi(), "me/key", standInOs(), places);
  // Inside a section the header leads back to it.
  expect(key.querySelector(".hl-head.deep .home")?.getAttribute("href")).toBe("/settings/hall/me");
  expect(places).toContainEqual(["hall.section", { section: "me", place: "pane", sub: "key", home: "/settings/hall" }]);
  const services: [string, Owner][] = [];
  const box = await draw(fakeApi(), "services", standInOs(), services);
  expect(box.querySelector(".hl-head h2")?.textContent).toBe("服务");
  expect(services).toContainEqual(["hall.section", { section: "services", place: "pane", sub: "", home: "/settings/hall" }]);
});

test("语言 lists the languages that came with pol, and a choice is kept as V0.2 keeps it", async () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...globalThis.location, reload });
  try {
    const box = await draw(fakeApi(), "lang");
    expect(box.querySelector(".hl-head h2")?.textContent).toBe("语言");
    const select = box.querySelector("select.lang-pick") as HTMLSelectElement;
    const tags = [...select.options].map((o) => o.value);
    expect(tags).toContain("en");
    expect(tags).toContain("zh-Hant");
    expect(tags).toContain("ja");
    // The order the words are looked for in: the chosen language first, the source language last.
    expect(box.querySelector(".hl-rows li:nth-child(2) .meta")?.textContent).toMatch(/简体中文/);
    await vi.waitFor(() => expect(box.querySelectorAll(".hl-langs > li").length).toBeGreaterThan(10), { timeout: 5000 });
    act(() => {
      select.value = "en";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(globalThis.localStorage?.getItem("sibian-os:langs")).toBe('["en"]');
    // The language applies with no reload (pol: i18n.js applyPrefs): the page's language follows.
    await vi.waitFor(() => expect(document.documentElement.lang).toBe("en"));
    expect(reload).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    await applyPrefs(["zh-Hans"]);
  }
});

test("下载待译文本 gives every source sentence; 上传语言包 says why it cannot be done yet", async () => {
  const said: string[] = [];
  const blobs: Blob[] = [];
  globalThis.URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return "blob:x";
  };
  globalThis.URL.revokeObjectURL = () => {};
  const box = await draw(fakeApi(), "lang", sheetOs(said, []));
  await vi.waitFor(() => expect(box.querySelector(".hl-langs")).not.toBeNull(), { timeout: 5000 });
  const ja = [...box.querySelectorAll(".hl-lang")].find((b) => b.querySelector("b")?.getAttribute("lang") === "ja") as HTMLElement;
  act(() => ja.click());
  const links = [...box.querySelectorAll(".hl-more .links button")] as HTMLElement[];
  expect(links.map((b) => b.textContent)).toEqual(["下载待译文本", "上传语言包"]);
  await act(async () => links[0]?.click());
  await vi.waitFor(() => expect(blobs).toHaveLength(1), { timeout: 5000 });
  const file = JSON.parse(await (blobs[0] as Blob).text()) as { locale: string; entries: { domain: string; s: string }[] };
  expect(file.locale).toBe("ja");
  expect(file.entries.some((e) => e.domain === "log" && e.s === "重新逐条验证")).toBe(true);
  act(() => links[1]?.click());
  expect(said.at(-1)).toMatch(/^上传语言包要把译文签成记录/);
});

test("数据 shows the space the city gives, whether everything reached it, and the newest signed records", async () => {
  const box = await draw(fakeApi(), "data");
  // Counted in 1000s, as the units MB and kB are: a 200_000_000-byte quota is 200 MB, not 190.7.
  const space = box.querySelector(".hl-space p");
  expect(space?.textContent?.replace(/\s+/g, " ")).toMatch(/^已用 88 ?kB，共 200 ?MB$/);
  expect(space?.querySelector("b")?.textContent).toMatch(/^88 ?kB$/);
  expect(box.textContent).toMatch(/zutest 为每位居民提供 200 ?MB。/);
  const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
  expect(rows.slice(0, 4)).toEqual(["记录12 条 ›", "同步1 条未发送 · 1 个文件未发送 · 2 条被拒绝", "从城的服务器找回找回 ›", "防止浏览器清除"]);
  expect(box.querySelector('.hl-rows a[href="/settings/log"]')).not.toBeNull();
  expect(box.querySelector('[role="switch"]')?.getAttribute("aria-label")).toBe("防止浏览器清除");
  // pol's city/* is V0.2's polis/*: said as 城.
  expect(rows.slice(4)).toEqual([expect.stringMatching(/^活动/), expect.stringMatching(/^资料/), expect.stringMatching(/^城\d/), "全部签名记录…"]);
});

test("数据 waits for the first count: … where the count goes, not 0 条 or 已是最新", async () => {
  const api = { ...fakeApi(), settled: () => false, data: () => ({ records: 0, mine: 0, pending: 0, refused: 0 }) };
  const box = await draw(api, "data");
  expect(box.querySelector('.hl-item[href="/settings/hall/data"] .hl-peek')?.textContent).toBe("");
  const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
  expect(rows.slice(0, 2)).toEqual(["记录… ›", "同步…"]);
});

test("最近签过的 names the app that signs each kind, never a record type's prefix", async () => {
  const signed = [
    { type: "hack/project", at: T, app: "黑客松" },
    { type: "ev/join", at: T - 1 },
    { type: "pod/show", at: T - 2 },
  ];
  const box = await draw({ ...fakeApi(), signed: (n: number) => signed.slice(0, n) }, "data");
  const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
  expect(rows.slice(4)).toEqual([expect.stringMatching(/^黑客松/), expect.stringMatching(/^活动/), expect.stringMatching(/^播客\d/), "全部签名记录…"]);
});

test("最近签过的 says the app's name in the person's language, as the workshop does; a resident's app as they wrote it", async () => {
  const signed = [
    { type: "ev/join", at: T, app: "活动", appName: "events" },
    { type: "memo/note", at: T - 1, app: "备忘录" },
  ];
  await applyPrefs(["zh-Hant"]);
  try {
    const box = await draw({ ...fakeApi(), signed: (n: number) => signed.slice(0, n) }, "data");
    const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
    expect(rows.slice(4, 6)).toEqual([expect.stringMatching(/^活動/), expect.stringMatching(/^备忘录/)]);
  } finally {
    await applyPrefs(["zh-Hans"]);
  }
});

test("找回 reads again from the city's host through the api, and says how many records came back", async () => {
  const said: string[] = [];
  const sheets: HTMLElement[] = [];
  const api = fakeApi();
  const box = await draw(api, "data", sheetOs(said, sheets));
  const find = [...box.querySelectorAll(".hl-rows button")].find((b) => b.textContent === "找回 ›") as HTMLElement;
  act(() => find.click());
  const sheet = sheets.at(-1) as HTMLElement;
  expect(sheet.textContent).toContain("https://city.example");
  expect(sheet.textContent).toContain("不删除这台设备上的任何东西");
  await act(async () => (sheet.querySelector("[data-yes]") as HTMLElement).click());
  await settle();
  expect(api.calls).toEqual(["recover"]);
  expect(said.at(-1)).toBe("已找回 3 条记录");
});

test("数据 says everything reached the city when nothing waits", async () => {
  const api = { ...fakeApi(), data: () => ({ records: 3, mine: 3, pending: 0, refused: 0 }), files: async () => ({ kept: 3, pending: 0 }) };
  const box = await draw(api, "data");
  expect([...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent)[1]).toBe("同步已是最新");
});

test("应用 says how many are installed and leads to the workshop", async () => {
  const box = await draw(fakeApi(), "apps");
  expect(box.querySelector(".hl-rows li")?.textContent).toBe("已装 7 个应用打开工坊 ›");
  expect(box.querySelector('.hl-rows a[href="/workshop"]')).not.toBeNull();
});

test("城 lists the page's cities as the city's sheet does, with how the person stands in each (zumind 0157)", async () => {
  const box = await draw(fakeApi(), "cities");
  expect(box.querySelector(".hl-head h2")?.textContent).toBe("城");
  expect([...box.querySelectorAll(".hl-city")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["zutest协调者›", "/settings/hall/cities/did%3Azu%3Azutest"],
    ["清迈居民›", "/settings/hall/cities/did%3Azu%3Achiangmai"],
    ["大理参观›", "/settings/hall/cities/did%3Azu%3Adali"],
  ]);
});

test("a city the person lives in: its dot can be turned off, and leaving it is pressed twice", async () => {
  const api = fakeApi();
  const box = await draw(api, "cities/did%3Azu%3Achiangmai");
  expect(box.querySelector(".hl-cityhead")?.textContent).toBe("清迈Zuzalu 在清迈的城zuchiangmai.com ↗");
  const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
  expect(rows).toEqual(["新动静提示", "本机数据4210 条 ›", "离开这座城…"]);
  act(() => (box.querySelector('[role="switch"]') as HTMLButtonElement).click());
  const leave = () => [...box.querySelectorAll("button.bad")].at(-1) as HTMLButtonElement;
  act(() => leave().click());
  expect(leave().textContent).toBe("再点一次：离开清迈");
  expect(api.calls).toEqual(["quiet did:zu:chiangmai true"]);
  await act(async () => leave().click());
  expect(api.calls).toEqual(["quiet did:zu:chiangmai true", "leave did:zu:chiangmai"]);
});

test("the last coordinator is told the city will have none; a city only visited is taken off the list instead", async () => {
  const last: HallCity = { ...(KEPT[1] as HallCity), standing: "coordinator", lastCoordinator: true };
  const box = await draw(fakeApi([last]), "cities/did%3Azu%3Achiangmai");
  const leave = () => [...box.querySelectorAll("button.bad")].at(-1) as HTMLButtonElement;
  act(() => leave().click());
  expect(leave().textContent).toBe("再点一次：离开清迈，这座城将没有协调者");
  const api = fakeApi();
  const visited = await draw(api, "cities/did%3Azu%3Adali");
  const drop = [...visited.querySelectorAll("button.bad")].at(-1) as HTMLButtonElement;
  expect(drop.textContent).toBe("从列表中移除 大理");
  act(() => drop.click());
  expect(api.calls).toEqual(["forget did:zu:dali"]);
  // The page's own city is neither left from here nor taken off: it is where the page comes from.
  const own = await draw(fakeApi(), "cities/did%3Azu%3Azutest");
  expect(own.querySelector("button.bad")?.textContent).toBe("离开这座城…");
});
