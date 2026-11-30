// @vitest-environment happy-dom

import { CAPABILITIES_OFF } from "@pol/app-kit";
import { withFrom } from "@pol/contract/routes";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { CapabilityId, Ev, EvCity } from "../src/model.ts";
import { anchored, DEFAULT_APPS, type Drawn, draw, type Setting } from "./face.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const HOUR = 3_600_000;
const { ME, CITY, READING } = data;
const MANAGE = `/events/${READING}/manage`;
const SETTINGS = `${MANAGE}/settings`;
const city: EvCity = { id: CITY, name: data.CITY_NAME, loaded: true, members: new Set(data.RESIDENTS), member: true, reviewer: false };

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
  [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

const on = (...ids: CapabilityId[]): Ev["capabilities"] => {
  const caps = { ...CAPABILITIES_OFF };
  for (const id of ids) caps[id] = { enabled: true, source: "record" };
  return caps;
};
const before = (over: Partial<Ev> = {}): Ev => {
  const now = Date.now();
  return data.ev(READING, ME, "读书会", now + 2 * HOUR, { end: now + 4 * HOUR, place: "天台", ...over });
};
const after = (over: Partial<Ev> = {}): Ev => {
  const now = Date.now();
  return data.ev(READING, ME, "读书会", now - 4 * HOUR, { end: now - 2 * HOUR, place: "天台", ...over });
};
const empty = anchored(() => null);

async function open(e: Ev, over: Partial<Setting> = {}): Promise<HTMLElement> {
  drawn = await draw(`${READING}/manage`, { me: ME, events: [e], city, title: "events", names: data.NAMES, renderSlot: empty, ...over });
  await settle();
  return drawn.box;
}
async function promote(e: Ev, over: Partial<Setting> = {}): Promise<HTMLElement> {
  const box = await open(e, over);
  await press(button(box, "宣发与分享"));
  return document.querySelector('.ev-sheet[role="dialog"]') as HTMLElement;
}

const hintOf = (box: ParentNode): HTMLAnchorElement | null => box.querySelector<HTMLAnchorElement>(".ev-post-hint a");
const slotsEmpty = (box: ParentNode, name: string): boolean =>
  [...box.querySelectorAll(`[data-slot="${name}"]`)].every((s) => s.childElementCount === 0);

test("without 发布, the 宣发与分享 sheet offers the trip to install it and back, and its promote place stays empty", async () => {
  const sheet = await promote(before({ capabilities: on("post") }));
  const link = hintOf(sheet);
  expect(link?.textContent).toContain("发预热帖");
  expect(link?.getAttribute("href")).toBe(withFrom("/workshop/post", MANAGE));
  expect(slotsEmpty(sheet, "events.promote")).toBe(true);
});

test("with 发布 off for the event, the trip comes back to the settings where it is switched on", async () => {
  const sheet = await promote(before());
  expect(hintOf(sheet)?.getAttribute("href")).toBe(withFrom("/workshop/post", SETTINGS));
});

test("with 发布 here, neither the sheet nor the recap offers the install", async () => {
  const apps = [...DEFAULT_APPS, "post"];
  const sheet = await promote(before({ capabilities: on("post") }), { apps });
  expect(hintOf(sheet)).toBeNull();
  drawn?.unmount();
  document.body.replaceChildren();
  const box = await open(after({ capabilities: on("post") }), { apps });
  expect(hintOf(box)).toBeNull();
});

test("without 发布, the recap offers the install for the recap thread, and every app's place stays empty", async () => {
  const box = await open(after({ capabilities: on("post") }), { apps: [] });
  const link = hintOf(box);
  expect(link?.textContent).toContain("复盘连帖");
  expect(link?.getAttribute("href")).toBe(withFrom("/workshop/post", MANAGE));
  for (const name of ["events.next", "events.recap"]) expect(slotsEmpty(box, name), name).toBe(true);
});

test("a closed city or a cancelled event offers no install", async () => {
  const closed = hookOf({ did: CITY, name: data.CITY_NAME, loaded: true, resident: true, roles: [], closed: Date.now() - HOUR });
  const box = await open(after({ capabilities: on("post") }), { useCity: closed });
  expect(hintOf(box)).toBeNull();
  drawn?.unmount();
  document.body.replaceChildren();
  const gone = await open(before({ capabilities: on("post"), state: "cancelled" }));
  expect(hintOf(gone)).toBeNull();
});
