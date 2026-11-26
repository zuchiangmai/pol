// @vitest-environment happy-dom
//
// 大使馆's 本城的应用 as the workshop puts it into embassy.apps: each app in the
// city's workshop on one row with two switches, 默认安装 and 下架, those taken
// down included. Only a coordinator turns them; a taken-down app cannot be a
// default install; what an action throws is said on the list. In a closed
// city they stand locked, as the city left them, and one line says why.

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Market } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { CityApps } = await import("../src/client/city-apps.tsx");

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const market = (coordinator: boolean): Market => ({
  city: data.CITY,
  read: true,
  loading: false,
  error: undefined,
  unreachable: false,
  listings: [data.EVENTS],
  defaults: new Set([data.EVENTS.id]),
  desk: new Set([data.EVENTS.id]),
  takenDown: new Set([data.CAST.id]),
  down: [data.CAST],
  optional: new Map(),
  standing: { resident: true, roles: new Set(coordinator ? ["coordinator"] : []) },
  coordinator,
  names: new Map(),
});

const OPEN: CityNow = { did: data.CITY, name: data.LABEL, loaded: true, resident: true, roles: ["coordinator"] };

async function draw(coordinator: boolean, refuse = false, city = cell<CityNow>(OPEN)) {
  const source = cell(market(coordinator));
  const calls: string[] = [];
  const flip = (what: "default" | "desk" | "down") => async (id: string, on: boolean) => {
    calls.push(`${what} ${id} ${on}`);
    if (refuse) throw new Error("要先登录。");
    const was = source.getSnapshot();
    const set = (s: ReadonlySet<string>) => new Set(on ? [...s, id] : [...s].filter((x) => x !== id));
    source.set(
      what === "default"
        ? { ...was, defaults: set(was.defaults) }
        : what === "desk"
          ? { ...was, desk: set(was.desk) }
          : { ...was, takenDown: set(was.takenDown) },
    );
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () =>
    root.render(
      <CityApps
        sub="apps"
        useCity={hookOf(city)}
        useMarket={hookOf(source)}
        say={domain}
        setDefault={flip("default")}
        setDesk={flip("desk")}
        setDown={flip("down")}
        t={domain("pol-embassy")}
      />,
    ),
  );
  return { box, calls };
}

const switches = (box: HTMLElement) =>
  [...box.querySelectorAll("li")].map((li) => [
    li.querySelector("b")?.textContent,
    ...[...li.querySelectorAll<HTMLButtonElement>("[role=switch]")].map(
      (s) => `${s.getAttribute("aria-checked") === "true" ? "on" : "off"}${s.disabled ? " locked" : ""}`,
    ),
  ]);

test("each app with its three switches; a taken-down app cannot be shown on home or installed by default", async () => {
  const { box } = await draw(true);
  expect(switches(box)).toEqual([
    ["活动", "on", "on", "off"],
    ["播客", "off locked", "off locked", "on"],
  ]);
});

test("a coordinator turns them: hides 活动 from home, stops installing it by default, and puts 播客 back", async () => {
  const { box, calls } = await draw(true);
  const toggles = (i: number) => [...(box.querySelectorAll("li")[i]?.querySelectorAll("[role=switch]") ?? [])] as HTMLButtonElement[];
  await act(async () => toggles(0)[0]?.click());
  await act(async () => toggles(0)[1]?.click());
  await act(async () => toggles(1)[2]?.click());
  expect(calls).toEqual([`desk ${data.EVENTS.id} false`, `default ${data.EVENTS.id} false`, `down ${data.CAST.id} false`]);
  expect(switches(box)).toEqual([
    ["活动", "off", "off", "off"],
    ["播客", "off", "off", "off"],
  ]);
});

test("someone who holds no coordinator's office sees the switches and cannot turn them", async () => {
  const { box } = await draw(false);
  expect(switches(box)).toEqual([
    ["活动", "on locked", "on locked", "off locked"],
    ["播客", "off locked", "off locked", "on locked"],
  ]);
});

test("what a refused action throws is said on the list", async () => {
  const { box } = await draw(true, true);
  await act(async () => (box.querySelector("li [role=switch]") as HTMLButtonElement).click());
  expect(box.querySelector("[role=alert]")?.textContent).toBe("要先登录。");
});

test("in a closed city the switches stand as the city left them and no one turns them; one line says why; reopened, they turn again", async () => {
  const city = cell<CityNow>({ ...OPEN, closed: Date.UTC(2026, 10, 1) });
  const { box, calls } = await draw(true, false, city);
  expect(switches(box)).toEqual([
    ["活动", "on locked", "on locked", "off locked"],
    ["播客", "off locked", "off locked", "on locked"],
  ]);
  expect(box.querySelector(".em-quiet")?.textContent).toBe("这座城已关闭，不能再更改本城的应用。");
  await act(async () => (box.querySelector("li [role=switch]") as HTMLButtonElement).click());
  expect(calls).toEqual([]);
  await act(async () => city.set(OPEN));
  expect(box.querySelector(".em-quiet")).toBeNull();
  expect(switches(box)[0]).toEqual(["活动", "on", "on", "off"]);
});
