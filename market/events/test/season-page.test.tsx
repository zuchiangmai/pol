// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import { type Drawn, draw } from "./face.tsx";
import { CITY, CITY_NAME, ev, ME, NAMES, RESIDENTS } from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 5, 12, 0);
const SEASON = `${ME}~season`;
const city = { id: CITY, name: CITY_NAME, loaded: true, members: new Set(RESIDENTS), member: true, reviewer: true };
const season = ev(SEASON, ME, "Longevity", Date.UTC(2026, 11, 1), { kind: "season", allDay: true, end: Date.UTC(2026, 12, 1) });
const talk = ev(`${ME}~talk`, ME, "Sleep Talk", NOW + 2 * DAY, { season: SEASON, place: "Weave" });
const other = ev(`${ME}~other`, ME, "Book Club", NOW + 3 * DAY);
const events = [season, talk, other];

let page: Drawn | undefined;
afterEach(() => page?.unmount());

test("the calendar names the Season on its head and leaves it out of the timeline", async () => {
  page = await draw("", { me: ME, events, city, now: NOW, names: NAMES });
  const text = page.box.textContent ?? "";
  expect(text).toContain("Longevity");
  expect(page.box.querySelectorAll(".ev-seasons a")).toHaveLength(1);
  expect(text).toContain("Sleep Talk");
  expect(text).toContain("Book Club");
});

test("a Season's page lists the events in it, and an event in one links back", async () => {
  page = await draw(SEASON, { me: ME, events, city, now: NOW, names: NAMES });
  const text = page.box.querySelector(".ev-onecol")?.textContent ?? "";
  expect(text).toContain("Sleep Talk");
  expect(text).not.toContain("Book Club");
  await page.at(talk.id);
  expect(page.box.querySelector(".ev-season a")?.textContent).toContain("Longevity");
});
