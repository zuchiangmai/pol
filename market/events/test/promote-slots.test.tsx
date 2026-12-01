// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { EvCity } from "../src/model.ts";
import { anchored, type Drawn, draw, type Setting } from "./face.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const HOUR = 3_600_000;
const { ME, CITY, READING } = data;
const city: EvCity = { id: CITY, name: data.CITY_NAME, loaded: true, members: new Set(data.RESIDENTS), member: true, reviewer: false };
const EMPTY_SLOT =
  ".ev-promote-slot:not(:has(> :not([data-slot]), > [data-slot] > :not([data-slot-error]):is(:not(:empty), img, svg, video, audio, canvas, iframe, input, select, textarea, button))) { display: none; }";

let drawn: Drawn | undefined;
afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};
const press = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement | null | undefined)?.click());
  await settle();
};
const button = (box: ParentNode, text: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll("button")].find((b) => b.textContent === text);

async function sheet(over: Partial<Setting>): Promise<{ readonly box: HTMLElement; readonly said: string[] }> {
  const now = Date.now();
  const e = data.ev(READING, ME, "读书会", now + 2 * HOUR, { end: now + 4 * HOUR, place: "天台" });
  drawn = await draw(`${READING}/manage`, { me: ME, events: [e], city, title: "events", names: data.NAMES, ...over });
  await settle();
  await press(button(drawn.box, "宣发与分享"));
  return { box: document.querySelector('.ev-sheet[role="dialog"]') as HTMLElement, said: drawn.said };
}

test("with Social Layer and 广场 gone, the 宣发与分享 sheet keeps its poster QR and copy link without printing the address, and no empty rows", async () => {
  const asked: string[] = [];
  const renderSlot = anchored((name) => {
    asked.push(name);
    return null;
  });
  const copied: string[] = [];
  const copyText = async (text: string): Promise<boolean> => {
    copied.push(text);
    return true;
  };
  const { box, said } = await sheet({ renderSlot, device: { copyText } });
  expect(asked).toContain("events.promote");
  expect(box.querySelector(".ev-qr")).not.toBeNull();
  expect(box.textContent).not.toContain(`/events/${READING}`);
  await press(button(box, "复制链接"));
  expect(said).toContain("已复制");
  expect(copied).toEqual([`http://localhost:3000/events/${READING}`]);
  const slot = box.querySelector(".ev-promote-slot");
  expect(slot && [...slot.children].every((c) => c.matches("[data-slot]") && c.childElementCount === 0)).toBe(true);
  expect(box.querySelector(".sl-promote, .pz-promote")).toBeNull();
  const css = readFileSync(join(import.meta.dirname, "../src/client/events.css"), "utf8");
  expect(css).toContain(EMPTY_SLOT);
});

test("with them there, each app's line sits in the sheet's promote place under the copy link", async () => {
  const renderSlot = anchored((name) =>
    name === "events.promote" ? (
      <>
        <div className="sl-promote">Social Layer</div>
        <div className="pz-promote">广场</div>
      </>
    ) : null,
  );
  const { box } = await sheet({ renderSlot });
  expect([...(box.querySelector(".ev-promote-slot [data-slot]")?.children ?? [])].map((c) => c.className)).toEqual([
    "sl-promote",
    "pz-promote",
  ]);
  expect(box.querySelector(".ev-promote-slot")?.matches(":has(> [data-slot] > *)")).toBe(true);
});
