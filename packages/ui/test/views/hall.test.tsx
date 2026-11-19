// @vitest-environment happy-dom
//
// 设置's 语言 and 数据 as the device draws them: V0.2's 市政厅, its two
// sections. 语言 lists the built-in languages, keeps the choice the way
// V0.2's i18n.js does, and gives the text still to translate; 数据 shows what
// packages/app-hall counts and reads again from the city's host through it.

import type { HallApi } from "@pol/app-kit/views/hall";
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

function fakeApi(): HallApi & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    me: () => "did:zu:me",
    host: () => "https://city.example",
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

async function draw(api: HallApi, sub: string, os = standInOs()): Promise<HTMLElement> {
  const Page = await views.hall?.load();
  if (!Page) throw new Error("no hall view");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<Page os={os} api={api as never} sub={sub} renderSlot={(() => null) as never} />));
  await settle();
  return box;
}

test("the side lists 语言 and 数据, each with what is in it", async () => {
  const box = await draw(fakeApi(), "");
  expect([...box.querySelectorAll(".hl-item")].map((a) => a.getAttribute("href"))).toEqual(["/settings/hall/lang", "/settings/hall/data"]);
  expect([...box.querySelectorAll(".hl-item .grow")].map((n) => n.textContent)).toEqual(["语言", "数据"]);
  expect(box.querySelectorAll(".hl-peek")[1]?.textContent).toBe("12 条");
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

test("数据 shows what the device keeps, and 找回 reads again through the api", async () => {
  const said: string[] = [];
  const sheets: HTMLElement[] = [];
  const api = fakeApi();
  const box = await draw(api, "data", sheetOs(said, sheets));
  const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
  expect(rows.slice(0, 5)).toEqual(["记录12 条 ›", "本人签名5 条", "未送出1 条", "没收下2 条", "文件3 个 · 1 个未送出"]);
  expect(box.querySelector('.hl-rows a[href="/settings/log"]')).not.toBeNull();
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
