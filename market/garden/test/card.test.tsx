// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Exhibit, Garden, Published } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { gardenOf } from "./screens/draw.tsx";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"])));

const { FEATURED, GardenCard, pageOptions, pageTitle, RESIDENTS, recentPages, shownPages, stripColor, WHOLE_CITY } = await import(
  "../src/client/card.tsx"
);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
const NOW = data.AT + 2 * HOUR;
const SITE = data.SITE as unknown as Published;
const MARK = { icon: "p-garden", ground: "p-garden" };

const exhibit = (handle: string, at: number, over: Partial<Exhibit> = {}): Exhibit => ({
  owner: `did:zu:${handle}`,
  handle,
  name: handle.toUpperCase(),
  bio: "",
  kind: "garden",
  at,
  site: SITE,
  resident: true,
  ...over,
});

const ada = exhibit("ada", NOW - HOUR, { name: "阿达" });
const bo = exhibit("bo", NOW - 3 * HOUR, {
  site: { ...SITE, pages: { home: { title: "公共厨房菜单", blocks: [] } }, style: {} },
});
const cy = exhibit("cy", NOW - 30 * HOUR, { site: { ...SITE, pages: { home: { title: "", blocks: [] } }, style: {} }, bio: "画速写" });
const di = exhibit("di", NOW - 50 * HOUR, {
  kind: "static",
  site: null,
  coverSnap: { bg: "#123456", ink: "#ffffff", headline: "城里的猫" },
});
const ed = exhibit("ed", NOW - 90 * HOUR, { featured: true });

beforeAll(async () => {
  await applyLanguages(["en"]);
});

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function draw(garden: Garden, choice?: string): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const kit = standardKit({ useFile: (cid: string) => (cid ? `blob:${cid}` : undefined) });
  act(() =>
    root?.render(
      <GardenCard
        {...kit}
        size="large"
        {...(choice !== undefined ? { choice } : {})}
        mark={MARK}
        name="Everyone's Pages"
        useGarden={hookOf(cell(garden))}
        useNow={hookOf(cell(NOW))}
        t={domain("garden")}
      />,
    ),
  );
  return box;
}

const texts = (box: ParentNode, selector: string): (string | null)[] => [...box.querySelectorAll(selector)].map((x) => x.textContent);

test("the widget picks the four pages updated most recently, the latest first, featured or not", () => {
  expect(recentPages([ed, cy, ada, di, bo]).map((x) => x.handle)).toEqual(["ada", "bo", "cy", "di"]);
  expect(recentPages([ed, bo]).map((x) => x.handle)).toEqual(["bo", "ed"]);
  expect(recentPages([])).toEqual([]);
});

test("a tile says its page's title, else its first heading, else what its owner says; its strip takes the page's own colour", () => {
  expect(pageTitle(bo)).toBe("公共厨房菜单");
  expect(pageTitle(ada)).toBe("阿达");
  expect(pageTitle(cy)).toBe("画速写");
  expect(pageTitle(di)).toBe("城里的猫");
  expect(stripColor(ada)).toBe("#2e6fa6");
  expect(stripColor(di)).toBe("#123456");
  expect(stripColor(bo)).toMatch(/^hsl\(\d+ 38% 36%\)$/);
  expect(stripColor(bo)).toBe(stripColor({ ...cy, owner: bo.owner }));
});

test("the widget draws its head, four tiles linking to each person's page, and the way to everyone's pages", () => {
  const box = draw(gardenOf({ exhibits: [ed, cy, ada, di, bo] }));
  expect(box.querySelector(".dc-head-title")?.textContent).toBe("Everyone's Pages");
  expect(box.querySelector(".dc-head-name")?.getAttribute("href")).toBe("/garden");
  expect(box.querySelector(".dc-head-aside")?.textContent).toBe("Whole city · Recently updated");
  expect([...box.querySelectorAll(".gd-w-tile")].map((a) => a.getAttribute("href"))).toEqual(["/@ada", "/@bo", "/@cy", "/@di"]);
  expect(texts(box, ".gd-w-title")).toEqual(["阿达", "公共厨房菜单", "画速写", "城里的猫"]);
  expect(texts(box, ".gd-w-name")).toEqual(["阿达", "BO", "CY", "DI"]);
  expect(texts(box, ".gd-w-handle")).toEqual(["/@ada", "/@bo", "/@cy", "/@di"]);
  expect(texts(box, ".gd-w-when")[0]).toBe("Updated 1 hour ago");
  expect(box.querySelector(".gd-w-tile .gd-w-cover")?.getAttribute("src")).toBe(`blob:${data.COVER}`);
  expect(box.querySelectorAll(".gd-w-cover")).toHaveLength(1);
  expect(box.querySelectorAll(".gd-w-av > *")).toHaveLength(4);
  expect(box.querySelector(".dc-more")?.getAttribute("href")).toBe("/garden");
  expect(box.querySelector(".dc-more")?.textContent).toBe("All 5 people");
});

test("with no page published the widget says so, and offers no way to everyone's", () => {
  const box = draw(gardenOf({ exhibits: [] }));
  expect(box.querySelector(".gd-w-none")?.textContent).toBe("No pages yet");
  expect(box.querySelector(".gd-w-tile")).toBeNull();
  expect(box.querySelector(".dc-more")).toBeNull();
});

test("set by 编辑小组件, the widget shows the residents' pages or the featured and says which in its head; 编辑小组件 says how many people each has", () => {
  const visitor = exhibit("vi", NOW - 2 * HOUR, { resident: false });
  const all = [ed, cy, ada, di, bo, visitor];
  expect(shownPages(all, RESIDENTS).map((x) => x.handle)).toEqual(["ed", "cy", "ada", "di", "bo"]);
  expect(shownPages(all, FEATURED).map((x) => x.handle)).toEqual(["ed"]);
  expect(shownPages(all, "gone")).toBe(all);
  expect(pageOptions(all, (s, values) => s.replace("{n, plural, one {# person} other {# people}}", `${values?.n} people`))).toEqual([
    { value: WHOLE_CITY, label: "Whole City", note: "6 people" },
    { value: RESIDENTS, label: "Residents", note: "5 people" },
    { value: FEATURED, label: "Featured", note: "1 people" },
  ]);

  const box = draw(gardenOf({ exhibits: all }), FEATURED);
  expect(box.querySelector(".dc-head-aside")?.textContent).toBe("Featured · Recently updated");
  expect([...box.querySelectorAll(".gd-w-tile")].map((a) => a.getAttribute("href"))).toEqual(["/@ed"]);
  act(() => root?.unmount());
  const residents = draw(gardenOf({ exhibits: all }), RESIDENTS);
  expect(residents.querySelector(".dc-head-aside")?.textContent).toBe("Residents · Recently updated");
  expect([...residents.querySelectorAll(".gd-w-tile")].map((a) => a.getAttribute("href"))).toEqual(["/@ada", "/@bo", "/@cy", "/@di"]);
});
