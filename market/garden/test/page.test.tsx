// @vitest-environment happy-dom
//
// 园地's page, drawn as its registration draws it, over a model kept in
// memory (screens/draw.tsx): what the person types reaches the model, the
// publish sheet publishes (taking a name first when there is none), someone
// who does not live in the city is sent to get residency, and the editor's
// keys and menus change the draft.

import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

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
/** Types into a field React draws, as a person does. */
function type(input: HTMLInputElement, value: string): void {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("the editor draws the person's site: the contents, the home page's blocks, and the way to publish", async () => {
  const box = await page("edit");
  expect([...box.querySelectorAll(".dr-side a")].map((a) => a.textContent)).toEqual(expect.arrayContaining(["阿达", "关于"]));
  expect([...box.querySelectorAll(".dr-blocks [data-text]")].map((el) => el.textContent).slice(0, 2)).toEqual([
    "阿达",
    "种豆子，也写字。见我的博客和代码、斜体、划掉。第二行",
  ]);
  expect(box.querySelector(".dr-top .dr-btn.primary")?.textContent).toBe("发布");
  expect(box.querySelector(".dr-chip")?.textContent).toBe("未发布");
});

test("editing a page's title and a block's words reaches the model, and publishing goes through the sheet", async () => {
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
  // The page's draft changed (the page shows it in its crumbs).
  expect(box.querySelector(".dr-crumbs a[aria-current]")?.textContent).toBe("关于我");

  await click(box, ".dr-top .dr-btn.primary");
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("发布园地？");
  await click(sheet(), "[data-yes]");
  await vi.waitFor(() => expect(asked).toContainEqual(["publish"]));
  await vi.waitFor(() => expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("发布成功"));
  expect(sheet().querySelector(".dr-url")?.textContent).toBe("http://localhost:3000/@ada");
  expect(sheet().querySelector("a[href]")?.getAttribute("href")).toBe("/@ada");
});

test("with no name in the city, the publish sheet's address asks for one: 发布 waits for a free name, takes it, then publishes", async () => {
  const asked: unknown[][] = [];
  const box = await page("edit", { handle: "" }, undefined, asked);
  await click(box, ".dr-top .dr-btn.primary");
  const yes = sheet().querySelector("[data-yes]") as HTMLButtonElement;
  const input = sheet().querySelector(".id-addr input") as HTMLInputElement;
  // No name yet: 发布 is held until one is typed that the city can give.
  expect(yes.disabled).toBe(true);
  type(input, "A");
  await vi.waitFor(() => expect(sheet().querySelector(".id-addr-why")?.textContent).toBe("2 到 32 位：小写字母、数字和 -"));
  type(input, "Ada");
  expect(input.value).toBe("ada");
  await vi.waitFor(() => expect(yes.disabled).toBe(false));
  await act(async () => yes.click());
  await vi.waitFor(() => expect(asked).toContainEqual(["publish"]));
  // The name first, then the site.
  const names = asked.map((a) => a[0]);
  expect(names.indexOf("takeName")).toBeLessThan(names.indexOf("publish"));
  expect(asked).toContainEqual(["takeName", "ada"]);
});

test("someone who does not live in the city is sent to get residency first", async () => {
  const box = await page("", { hosted: false });
  expect(box.querySelector(".dr-blocks")).toBeNull();
  expect(sheet().querySelector("[data-gate] .big")?.textContent).toBe("先成为本城的居民，才能创建园地");
  expect(sheet().querySelector("[data-go]")?.textContent).toBe("前往护照");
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
