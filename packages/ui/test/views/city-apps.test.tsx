// @vitest-environment happy-dom
//
// 大使馆's 本城的应用 as the device draws it into embassy.apps: each app in the
// city's workshop on one row with two switches, 默认安装 and 下架. Only a
// coordinator turns them; a taken-down app cannot be a default install.

import type { CityApp, CityAppsApi } from "@pol/app-kit/views/city-apps";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { views } from "../../src/views/city-apps/index.ts";
import { views as embassyViews } from "../../src/views/embassy/index.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

function fakeApi(coordinator: boolean): CityAppsApi & { readonly calls: string[] } {
  const calls: string[] = [];
  let apps: CityApp[] = [
    { id: "ev", title: "活动", summary: "城里的活动", byDefault: true, down: false },
    { id: "ck", title: "水钟", summary: "", byDefault: false, down: true },
  ];
  const listeners = new Set<() => void>();
  const change = (id: string, f: (a: CityApp) => CityApp) => {
    apps = apps.map((a) => (a.id === id ? f(a) : a));
    for (const l of listeners) l();
  };
  return {
    calls,
    apps: () => apps,
    coordinator: () => coordinator,
    async setDefault(id, on) {
      calls.push(`default ${id} ${on}`);
      change(id, (a) => ({ ...a, byDefault: on }));
    },
    async setDown(id, on) {
      calls.push(`down ${id} ${on}`);
      change(id, (a) => ({ ...a, down: on }));
    },
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

async function draw(api: CityAppsApi): Promise<HTMLElement> {
  const View = (await views["city-apps.list"]?.load()) as unknown as FunctionComponent<{ api: CityAppsApi }>;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(createElement(View, { api })));
  return box;
}

const switches = (box: HTMLElement) =>
  [...box.querySelectorAll("li")].map((li) => [
    li.querySelector("b")?.textContent,
    ...[...li.querySelectorAll<HTMLInputElement>("input[role=switch]")].map((s) => `${s.checked ? "on" : "off"}${s.disabled ? " locked" : ""}`),
  ]);

test("each app with its two switches; a taken-down app cannot be a default install", async () => {
  const api = fakeApi(true);
  const box = await draw(api);
  expect(switches(box)).toEqual([
    ["活动", "on", "off"],
    ["水钟", "off locked", "on"],
  ]);
  // It goes where 大使馆 leaves a place for it; a place not declared there would not be drawn.
  expect(views["city-apps.list"]?.slot).toBe("embassy.apps");
  expect(embassyViews.embassy?.places).toContain("embassy.apps");
});

test("a coordinator turns them: the city stops installing 活动 for everyone, and puts 水钟 back", async () => {
  const api = fakeApi(true);
  const box = await draw(api);
  const inputs = (i: number) => [...(box.querySelectorAll("li")[i]?.querySelectorAll("input") ?? [])] as HTMLInputElement[];
  await act(async () => inputs(0)[0]?.click());
  await act(async () => inputs(1)[1]?.click());
  expect(api.calls).toEqual(["default ev false", "down ck false"]);
  expect(switches(box)).toEqual([
    ["活动", "off", "off"],
    ["水钟", "off", "off"],
  ]);
});

test("someone who holds no coordinator's office sees the switches and cannot turn them", async () => {
  const box = await draw(fakeApi(false));
  expect(switches(box)).toEqual([
    ["活动", "on locked", "off locked"],
    ["水钟", "off locked", "on locked"],
  ]);
});
