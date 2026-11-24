// @vitest-environment happy-dom
//
// 花园's exhibition hall and stationery editor, drawn as its registration draws
// them, over a model kept in memory (screens/draw.tsx): masthead & page tabs,
// block edits reaching the model, calling-card publish sheet taking a name first
// when none exists, exhibition hall search/filtering, and block slash/turn menus.

import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Published } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { click, page, press, settle, unmount } = await import("./screens/draw.tsx");

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const sheet = (): HTMLElement => {
  const all = document.querySelectorAll<HTMLElement>(".ui-sheet");
  const last = all[all.length - 1];
  if (!last) throw new Error("no sheet");
  return last;
};

function type(input: HTMLInputElement, value: string): void {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("the stationery editor draws the masthead, horizontal page tabs, blocks, and minimal top bar", async () => {
  const box = await page("edit");
  expect([...box.querySelectorAll(".dr-tabs .dr-tab")].map((a) => a.textContent)).toEqual(["首页", "关于", "田"]);
  expect((box.querySelector(".dr-mh-name") as HTMLInputElement)?.value).toBe("阿达");
  expect([...box.querySelectorAll(".dr-blocks [data-text]")].map((el) => el.textContent).slice(0, 2)).toEqual([
    "阿达",
    "种豆子，也写字。见我的博客和代码、斜体、划掉。第二行",
  ]);
  expect(box.querySelector(".dr-bar-pub")?.textContent).toBe("发布");
});

test("editing a page's title reaches the model, and publishing goes through the calling-card sheet", async () => {
  const asked: unknown[][] = [];
  const box = await page(
    "p/about",
    {},
    async (b) => {
      const title = b.querySelector(".dr-title") as HTMLElement;
      expect(title.textContent).toBe("关于");
      title.textContent = "关于我";
      title.dispatchEvent(new Event("input", { bubbles: true }));
    },
    asked,
  );
  expect(asked).toContainEqual(["change"]);
  expect(box.querySelector('.dr-tabs .dr-tab[aria-current="page"]')?.textContent).toBe("关于我");

  await click(box, ".dr-bar-pub");
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("发布花园");
  await click(sheet(), ".dr-pub-btn");
  await vi.waitFor(() => expect(asked).toContainEqual(["publish"]));
  await vi.waitFor(() => expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("已发布"));
  expect(sheet().querySelector(".dr-url-text")?.textContent).toBe("localhost:3000/@ada");
  expect(sheet().querySelector('a[href="/@ada"]')).not.toBeNull();
});

test("with no name in the city, the calling-card sheet waits for a valid free @name, claims it, then publishes", async () => {
  const asked: unknown[][] = [];
  const box = await page("edit", { handle: "" }, undefined, asked);
  await click(box, ".dr-bar-pub");
  const pubBtn = sheet().querySelector(".dr-pub-btn") as HTMLButtonElement;
  const input = sheet().querySelector(".id-addr input") as HTMLInputElement;
  expect(pubBtn.disabled).toBe(true);
  type(input, "A");
  await vi.waitFor(() => expect(sheet().querySelector(".id-addr-why")?.textContent).toBe("2 到 32 位：小写字母、数字和 -"));
  type(input, "Ada");
  expect(input.value).toBe("ada");
  await vi.waitFor(() => expect(pubBtn.disabled).toBe(false));
  await act(async () => pubBtn.click());
  await vi.waitFor(() => expect(asked).toContainEqual(["publish"]));
  const names = asked.map((a) => a[0]);
  expect(names.indexOf("takeName")).toBeLessThan(names.indexOf("publish"));
  expect(asked).toContainEqual(["takeName", "ada"]);
});

test("the exhibition hall pins My Garden in slot #1 (+ when empty, draft when edited, pinned when published) and filters by search", async () => {
  const SITE = data.SITE as unknown as Published;
  const eve = {
    owner: "did:zu:eve",
    handle: "eve",
    name: "伊芙",
    bio: "静态作品",
    kind: "static" as const,
    at: data.AT - 1000,
    site: null,
    uploadSrc: "/.well-known/pol-garden/site/eve/",
    resident: false,
  };

  const emptyBox = await page("", {
    draft: { ...data.DRAFT, rev: 0 } as never,
    exhibits: [eve],
  });
  expect(emptyBox.querySelectorAll(".gh-card")).toHaveLength(2);
  expect(emptyBox.querySelector(".gh-card-mine .gh-vitrine-add")).not.toBeNull();
  expect(emptyBox.querySelector(".gh-add-label")?.textContent).toBe("创建我的花园");

  await unmount();

  const draftBox = await page("", { exhibits: [eve] });
  expect(draftBox.querySelector(".gh-card-mine .gh-vitrine-draft")).not.toBeNull();
  expect(draftBox.querySelector(".gh-draft-pill")?.textContent).toBe("未发布草稿");

  await unmount();

  const box = await page("", {
    exhibits: [
      { owner: data.ME, handle: "ada", name: "阿达", bio: "种豆子", kind: "garden", at: data.AT, site: SITE, resident: true },
      eve,
    ],
  });
  expect(box.querySelectorAll(".gh-card")).toHaveLength(2);
  expect(box.querySelector(".gh-card-mine .gh-name")?.textContent).toBe("我的花园");
  expect(box.querySelector(".gh-card-mine .gh-visit-btn")?.getAttribute("href")).toBe("/@ada");
  expect(box.querySelector(".gh-count")?.textContent).toBe("2");
  const search = box.querySelector(".gh-search input") as HTMLInputElement;
  type(search, "eve");
  expect(box.querySelectorAll(".gh-card")).toHaveLength(1);
  expect(box.querySelector(".gh-handle")?.textContent).toBe("@eve");
});

test("unified studio topbar switches between Write and Webpage modes and upload shows elevated AI builder", async () => {
  const box = await page("upload");
  expect([...box.querySelectorAll(".dr-mode-tab")].map((el) => el.textContent)).toEqual(["写作", "网页"]);
  expect(box.querySelector(".dr-mode-tab.active")?.textContent).toBe("网页");
  expect(box.querySelector(".dr-ai-card .dr-ai-title")?.textContent).toContain("用 AI 协作做一个专属网页");
  expect(box.querySelector(".dr-ai-prompt")).toBeNull();
  await press(box, "查看提示词");
  expect(box.querySelector(".dr-ai-prompt")?.textContent).toContain(".zip");
});

test("a block's menu turns a paragraph into a heading, and the slash menu puts a divider in", async () => {
  const box = await page("edit", {}, async (b) => {
    await click(b, '[data-block="p1a"] .dr-grip');
    await press(b, "转换为文本");
  });
  await press(box, "标题 2##");
  await settle();
  expect(box.querySelector('[data-block="p1a"]')?.className).toContain("dr-h2");
  await click(box, '[data-block="e1a"] .dr-plus');
  await click(box, '.dr-menu [aria-label="分隔线"]');
  expect(box.querySelectorAll(".dr-blocks .dr-divider").length).toBe(2);
});
