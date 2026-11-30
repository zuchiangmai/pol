// @vitest-environment happy-dom

import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { EvCity, EventSlotOwner } from "../src/model.ts";
import { anchored, type Drawn, draw, type Setting } from "./face.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const DAY = 86_400_000;
const { ME, ANN, CITY, TEA } = data;
const WAITING = data.ev(TEA, ANN, "访客茶席", data.AT + 2 * DAY, { place: "院子", review: "wait", everListed: false });

const curator: EvCity = {
  id: CITY,
  name: data.CITY_NAME,
  loaded: true,
  members: new Set(data.RESIDENTS),
  member: true,
  reviewer: true,
  curators: new Set([ME]),
};

let drawn: Drawn | undefined;
afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};

async function open(sub: string, over: Partial<Setting>): Promise<Drawn> {
  drawn = await draw(sub, { me: ME, events: [WAITING], city: curator, title: "events", names: data.NAMES, now: data.AT, ...over });
  await settle();
  return drawn;
}

const blank = (el: Element | null): boolean =>
  el !== null && [...el.children].every((c) => c.matches("[data-slot]") && c.childElementCount === 0);

test("with 空间 and 策展 gone, a curator's event page keeps no empty role bar and the home no empty duties box", async () => {
  const seen: [string, unknown][] = [];
  const renderSlot = anchored((name, owner) => {
    seen.push([name, owner]);
    return null;
  });
  const page = await open(TEA, { renderSlot });
  const bar = page.box.querySelector(".ev-banner");
  expect(bar?.getAttribute("data-role")).toBe("curator");
  expect(blank(bar)).toBe(true);
  const owner = seen.findLast(([n]) => n === "events.banner")?.[1] as EventSlotOwner | undefined;
  expect(owner).toMatchObject({ key: { city: CITY, event: TEA }, sub: TEA, surface: "public", role: "curator", from: `/events/${TEA}` });
  expect(seen.some(([n]) => n === "events.curate")).toBe(false);
  expect(page.box.querySelector(".ev-foot [data-slot='events.curate']")).toBeNull();

  drawn?.unmount();
  const home = await open("", { renderSlot });
  const duties = home.box.querySelector(".ev-duties");
  expect(blank(duties)).toBe(true);
  expect(seen.findLast(([n]) => n === "events.duties")?.[1]).toEqual({ city: CITY, role: "curator" });
});

test("an attendee's event page draws no role bar at all, so nothing from 空间 or 策展 can show there", async () => {
  const seen: string[] = [];
  const renderSlot = anchored((name) => {
    seen.push(name);
    return null;
  });
  const page = await open(TEA, { renderSlot, city: { ...curator, reviewer: false, curators: new Set() } });
  expect(page.box.querySelector(".ev-banner")).toBeNull();
  expect(seen).not.toContain("events.banner");
});
