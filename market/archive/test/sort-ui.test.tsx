// @vitest-environment happy-dom

import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { page, settle, unmount } = await import("./screens/draw.tsx");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const idsOf = (box: HTMLElement): string[] =>
  [...box.querySelectorAll<HTMLElement>(".ar-wall > [data-block]")].map((x) => x.dataset.block ?? "");
const key = async (box: HTMLElement, id: string, k: string): Promise<void> => {
  const a = box.querySelector<HTMLElement>(`[data-block="${id}"] .ar-pick`);
  if (!a) throw new Error(`no cell ${id}`);
  await act(async () => {
    a.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
  await settle();
};

test("the topic's creator lifts an item with Space, moves it with an arrow key and puts it down with Space: it is moved before the item it now stands before", async () => {
  const asked: unknown[][] = [];
  const box = await page(`c/${data.TOPIC}`, {}, undefined, asked);
  const wall = box.querySelector(".ar-wall");
  expect(wall?.classList.contains("sortable")).toBe(true);
  const ids = idsOf(box);
  expect(ids.length).toBeGreaterThan(1);
  const [first = "", second = "", third] = ids;

  await key(box, first, " ");
  expect(box.querySelector(`[data-block="${first}"]`)?.classList.contains("lifted")).toBe(true);
  expect(box.querySelector(".ar-sort-say")?.textContent).toMatch(/^正在移动 .+。用方向键移动，按空格键放下，按 Esc 取消。$/);
  await key(box, first, "ArrowRight");
  expect(idsOf(box).slice(0, 2)).toEqual([second, first]);
  expect(box.querySelector(".ar-sort-say")?.textContent).toBe(`第 2 个，共 ${ids.length} 个`);
  await key(box, first, " ");
  expect(asked.filter((x) => x[0] === "reorder")).toEqual([["reorder", data.TOPIC, first, third ?? null]]);
  expect(box.querySelector(".lifted")).toBeNull();
});

test("Escape puts a lifted item back and nothing is written", async () => {
  const asked: unknown[][] = [];
  const box = await page(`c/${data.TOPIC}`, {}, undefined, asked);
  const ids = idsOf(box);
  const [first = ""] = ids;
  await key(box, first, " ");
  await key(box, first, "ArrowRight");
  await key(box, first, "Escape");
  expect(idsOf(box)).toEqual(ids);
  expect(box.querySelector(".ar-sort-say")?.textContent).toBe("已取消移动");
  expect(asked.some((x) => x[0] === "reorder")).toBe(false);
});

test("someone who does not lead the topic sees no way to move its items", async () => {
  const asked: unknown[][] = [];
  const box = await page(`c/${data.TOPIC}`, { me: data.ADA }, undefined, asked);
  expect(box.querySelector(".ar-wall")?.classList.contains("sortable")).toBe(false);
  expect(box.querySelector(".ar-sort-say")).toBeNull();
  const [first = ""] = idsOf(box);
  await key(box, first, " ");
  expect(box.querySelector(".lifted")).toBeNull();
  expect(asked.some((x) => x[0] === "reorder")).toBe(false);
});
