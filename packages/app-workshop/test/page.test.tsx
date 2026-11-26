// @vitest-environment happy-dom
//
// 工坊's page, given made-up sources and actions as its registration would
// give them: it follows the sources without being told; a card leads to its
// app's page at the app's address and its 安装 reaches `install` there; the
// way back steps back to the list it was opened from; a search finds an app
// by its publisher's name; the switcher reaches `visit`; 已装's switch,
// 卸载 and 同意并更新 reach their actions; new words come with a new `t`; and
// in a closed city nothing that writes to the city is offered, while the
// person still installs, opens and removes apps on this device.

import { cell } from "@pol/app-kit";
import type { Listing } from "@pol/device";
import { applyLanguages, domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { PanelInfo } from "@pol/ui-layout";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Cities, Device, Market } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { WorkshopPage } = await import("../src/client/page.tsx");

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const MARKET: Market = {
  city: data.CITY,
  read: true,
  loading: false,
  error: undefined,
  unreachable: false,
  listings: [data.AIDE, data.NOTES, data.MINUTES, data.EVENTS],
  defaults: new Set([data.EVENTS.id]),
  desk: new Set([data.AIDE.id, data.NOTES.id, data.MINUTES.id, data.EVENTS.id]),
  takenDown: new Set(),
  down: [],
  optional: new Map([[data.NOTES.cid, ["llm"]]]),
  standing: { resident: true, roles: new Set() },
  coordinator: false,
  names: new Map([[data.AUTHOR, "阿明"]]),
};
const DEVICE: Device = {
  apps: data.APPS.filter((a) => a.id === data.AIDE.id),
  shipped: data.SHIPPED,
  services: new Set(["link"]),
};
const CITIES: Cities = { home: data.CITY, label: data.LABEL, shown: data.CITY, known: [data.CITY] };

const at = (path: string, from?: string): PanelInfo => ({
  activePanelId: "workshop",
  app: null,
  rest: path,
  missing: null,
  path: path === "" ? "/workshop" : `/workshop/${path}`,
  search: "",
  hash: "",
  from,
  move: 1,
  moved: false,
  y: 0,
});

const HOME: CityNow = { did: data.CITY, name: data.LABEL, loaded: true, resident: true, roles: [] };

async function draw(over: { market?: Market; device?: Device; path?: string; city?: CityNow } = {}) {
  const sources = {
    market: cell(over.market ?? MARKET),
    device: cell(over.device ?? DEVICE),
    cities: cell(CITIES),
    at: cell(at(over.path ?? "")),
    city: cell<CityNow>(over.city ?? HOME),
  };
  const calls: string[] = [];
  const said =
    (name: string) =>
    async (...args: unknown[]): Promise<void> => {
      calls.push([name, ...args].join(" "));
    };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const props = (t = domain("pol-workshop")) => (
    <WorkshopPage
      {...standardKit()}
      sub=""
      useCity={hookOf(sources.city)}
      useAt={hookOf(sources.at)}
      useCities={hookOf(sources.cities)}
      useMarket={hookOf(sources.market)}
      useDevice={hookOf(sources.device)}
      say={domain}
      t={t}
      move={(path) => calls.push(`move ${path}`)}
      back={(lists) => calls.push(`back ${lists.join("|")}`)}
      visit={said("visit")}
      install={said("install")}
      uninstall={said("uninstall")}
      setEnabled={said("setEnabled")}
      update={said("update")}
    />
  );
  await act(async () => root.render(props()));
  const page = {
    box,
    sources,
    calls,
    async click(selector: string, has = ""): Promise<void> {
      const el = [...document.body.querySelectorAll<HTMLElement>(selector)].find((e) => (e.textContent ?? "").includes(has));
      if (!el) throw new Error(`nothing at ${selector} with ${has}`);
      await act(async () => el.click());
    },
    async type(selector: string, text: string): Promise<void> {
      const el = document.body.querySelector<HTMLInputElement>(selector) as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, text);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    async words(t: ReturnType<typeof domain>): Promise<void> {
      await act(async () => root.render(props(t)));
    },
  };
  return page;
}

const cards = (box: HTMLElement): string[] => [...box.querySelectorAll(".card h4")].map((h) => h.textContent ?? "");

test("a card leads to its app's page at the app's address, and its 安装 installs it where it is", async () => {
  const page = await draw();
  const links = [...page.box.querySelectorAll<HTMLAnchorElement>(".card h4 a")].map((a) => a.getAttribute("href"));
  expect(links).toEqual([
    `/workshop/app/${data.AIDE.id}`,
    `/workshop/app/${data.NOTES.id}`,
    `/workshop/app/${data.MINUTES.id}`,
    // One that came with pol is at its name, where V0.2's /kiln/<name> leads.
    "/workshop/events",
  ]);
  // 笔记 can do without the service the city has not loaded; 会议纪要 cannot, and says which.
  const card = (title: string) => [...page.box.querySelectorAll(".card")].find((c) => c.querySelector("h4")?.textContent === title);
  expect(card("会议纪要")?.querySelector(".mark.block")?.textContent).toBe("本城未加载 llm");
  expect(card("会议纪要")?.querySelector<HTMLButtonElement>(".foot button")?.disabled).toBe(true);
  await page.click(".card .btn.accent", "安装");
  expect(page.calls).toEqual([`install ${data.NOTES.id}`]);
  // The tabs are the two addresses.
  expect([...page.box.querySelectorAll<HTMLAnchorElement>(".seg a")].map((a) => a.getAttribute("href"))).toEqual([
    "/workshop",
    "/workshop/installed",
  ]);
});

test("the page follows its sources: an app newly listed shows, and installed it says so", async () => {
  const page = await draw({ market: { ...MARKET, listings: [data.NOTES] } });
  expect(cards(page.box)).toEqual(["笔记"]);
  await act(async () => page.sources.market.set({ ...MARKET, listings: [data.NOTES, data.MEMO_APP] }));
  expect(cards(page.box)).toEqual(["笔记", "备忘"]);
  const memo = data.APPS.find((a) => a.id === data.AIDE_OLD.id);
  if (!memo) throw new Error("no app");
  await act(async () => page.sources.device.set({ ...DEVICE, apps: [{ ...memo, id: data.MEMO_APP.id }] }));
  const card = [...page.box.querySelectorAll(".card")].find((c) => c.querySelector("h4")?.textContent === "备忘");
  expect(card?.querySelector(".foot button")?.textContent).toBe("已安装");
});

test("a search finds an app by what it is called and by its publisher's name, and stays while the person moves", async () => {
  const page = await draw();
  await page.type(".search input", "阿明");
  expect(cards(page.box)).toEqual(["助手", "会议纪要"]);
  await page.type(".search input", "没有这个");
  expect(page.box.querySelector(".empty")?.textContent).toBe("未找到");
  await act(async () => page.sources.at.set(at("installed")));
  await act(async () => page.sources.at.set(at("")));
  expect((page.box.querySelector(".search input") as HTMLInputElement).value).toBe("没有这个");
});

test("an app's page steps back to the list it was opened from; 卸载 and 同意并更新 reach their actions", async () => {
  const waiting = data.APPS.find((a) => a.id === data.AIDE.id);
  const page = await draw({ path: `app/${data.AIDE.id}` });
  expect(waiting?.waiting).toBeDefined();
  expect(page.box.querySelector(".hero h3")?.textContent).toBe("助手");
  expect(page.box.querySelector(".confirm h4")?.textContent).toBe("新版本 0.1.2 多要了这些");
  await page.click(".crumb");
  await page.click(".hero .btn", "卸载");
  await page.click(".confirm .btn", "同意并更新");
  expect(page.calls).toEqual(["back |installed", `uninstall ${data.AIDE.id}`, `update ${data.AIDE.id}`]);
  // Installed, its main button opens it at the address its tile leads to.
  expect(page.box.querySelector<HTMLAnchorElement>(".hero a.accent")?.getAttribute("href")).toBe(`/app/${data.AIDE.id}`);
});

test("已装 lists the apps here, turns one off, and lists what came with pol, each leading to its page", async () => {
  const page = await draw({ path: "installed" });
  const rows = [...page.box.querySelectorAll<HTMLAnchorElement>(".item > a")].map((a) => a.getAttribute("href"));
  expect(rows).toContain(`/workshop/app/${data.AIDE.id}`);
  expect(rows).toContain("/workshop/installed/views");
  // The attention line leads to the page where the newer version is agreed to.
  await page.click(".att .btn", "查看");
  await page.click(".item .switch");
  expect(page.calls).toEqual([`move app/${data.AIDE.id}`, `setEnabled ${data.AIDE.id} false`]);
  expect(page.box.querySelector(".item .switch")?.getAttribute("aria-checked")).toBe("true");
});

test("the switcher offers the cities known and goes to one by its address", async () => {
  const page = await draw();
  await page.click(".bar .acts .btn", data.LABEL);
  expect(document.body.querySelector(".ws-pop .o.on")?.textContent).toBe(`${data.LABEL}所在的城`);
  await page.type(".ws-pop .field input", "not a city");
  await page.click(".ws-pop > .btn", "前往");
  expect(page.calls).toEqual([]);
  await page.type(".ws-pop .field input", data.OTHER);
  await page.click(".ws-pop > .btn", "前往");
  expect(page.calls).toEqual([`visit ${data.OTHER}`]);
  // It closes once a city is picked.
  expect(document.body.querySelector(".ws-pop")).toBeNull();
});

test("an address that leads nowhere says so once the listings are read, and before that waits", async () => {
  const page = await draw({ path: "app/nothing", market: { ...MARKET, read: false, listings: [] } });
  expect(page.box.querySelector(".empty")?.textContent).toBe("…");
  await act(async () => page.sources.market.set(MARKET));
  expect(page.box.querySelector(".empty")?.textContent).toBe("工坊中没有此应用");
  await act(async () => page.sources.at.set(at("a/b/c")));
  expect(page.box.querySelector(".empty")?.textContent).toBe("工坊中没有此应用");
});

test("new words come with a new t: the page says itself in them, and what was typed stays", async () => {
  const page = await draw();
  await page.type(".search input", "助");
  await applyLanguages(["en"]);
  try {
    await page.words(domain("pol-workshop"));
    expect(page.box.querySelector(".seg a span")?.textContent).not.toBe("浏览");
    expect((page.box.querySelector(".search input") as HTMLInputElement).value).toBe("助");
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
});

test("an app's listing that names whom it is for is offered only to them", async () => {
  const office: Listing = data.EMBASSY;
  const page = await draw({ market: { ...MARKET, listings: [office, data.NOTES] } });
  expect(cards(page.box)).toEqual(["笔记"]);
  await act(async () =>
    page.sources.market.set({ ...MARKET, listings: [office, data.NOTES], standing: { resident: true, roles: new Set(["coordinator"]) } }),
  );
  expect(cards(page.box)).toEqual(["大使馆", "笔记"]);
});

test("in a closed city the list offers no 发布应用 and an app's page no way to manage it, with one line why; this device's apps are still installed and removed; reopened, both are back", async () => {
  const closed: CityNow = { ...HOME, closed: Date.UTC(2026, 10, 1) };
  const page = await draw({ city: closed });
  expect(cards(page.box)).toEqual(["助手", "笔记", "会议纪要", "活动"]);
  expect(page.box.querySelector('.bar a[href="/push"]')).toBeNull();
  // Installing writes to this device and the person's own sealed record, not to the city.
  await page.click(".card .btn.accent", "安装");
  expect(page.calls).toEqual([`install ${data.NOTES.id}`]);
  await act(async () => page.sources.city.set(HOME));
  expect(page.box.querySelector('.bar a[href="/push"]')).not.toBeNull();

  const app = await draw({ city: closed, path: `app/${data.AIDE.id}`, market: { ...MARKET, coordinator: true } });
  expect(app.box.querySelector(".hero h3")?.textContent).toBe("助手");
  expect(app.box.querySelector('.hero a[href^="/embassy/"]')).toBeNull();
  expect(app.box.querySelector("p.muted")?.textContent).toBe("这座城已关闭，不能再更改本城的应用。");
  expect(app.box.querySelector<HTMLAnchorElement>(".hero a.accent")?.getAttribute("href")).toBe(`/app/${data.AIDE.id}`);
  await app.click(".hero .btn", "卸载");
  expect(app.calls).toEqual([`uninstall ${data.AIDE.id}`]);
  await act(async () => app.sources.city.set(HOME));
  expect(app.box.querySelector('.hero a[href^="/embassy/"]')).not.toBeNull();
  expect(app.box.querySelector("p.muted")).toBeNull();
});

test("another city's workshop that is visited is not taken as closed with this device's city", async () => {
  const page = await draw({
    city: { ...HOME, closed: Date.UTC(2026, 10, 1) },
    path: `app/${data.AIDE.id}`,
    market: { ...MARKET, coordinator: true },
  });
  await act(async () => page.sources.cities.set({ ...CITIES, shown: data.OTHER, known: [data.CITY, data.OTHER] }));
  expect(page.box.querySelector('.hero a[href^="/embassy/"]')).not.toBeNull();
});
