// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import type { Listing } from "@pol/device";
import { applyLanguages, domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { PanelInfo } from "@pol/ui-layout";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { KeyPress } from "../src/client/parts.tsx";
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
    keys: cell<KeyPress>({ n: 0, key: "" }),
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
      select={(path) => calls.push(`select ${path}`)}
      useKeys={hookOf(sources.keys)}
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

const rows = (box: HTMLElement): string[] => [...box.querySelectorAll(".ws-list .ws-row b")].map((b) => b.textContent ?? "");
const rowOf = (box: HTMLElement, title: string): Element | undefined =>
  [...box.querySelectorAll(".ws-list .ws-row")].find((r) => r.querySelector("b")?.textContent === title);
const detail = (box: HTMLElement): Element | null => box.querySelector(".ws-detail");

test("浏览 lists the apps in their categories' sections, in a fixed order; a row leads to its app's page, and its button installs, opens or cannot", async () => {
  const page = await draw();
  expect([...page.box.querySelectorAll(".ws-list .ws-section h5")].map((h) => h.textContent)).toEqual(["活动", "记录", "AI"]);
  expect(rows(page.box)).toEqual(["活动", "笔记", "会议纪要", "助手"]);
  expect([...page.box.querySelectorAll<HTMLAnchorElement>(".ws-list .ws-row > a:not(.btn)")].map((a) => a.getAttribute("href"))).toEqual([
    "/workshop/events",
    `/workshop/app/${data.NOTES.id}`,
    `/workshop/app/${data.MINUTES.id}`,
    `/workshop/app/${data.AIDE.id}`,
  ]);
  expect(rowOf(page.box, "会议纪要")?.querySelector(".err")?.textContent).toBe("本城未加载 llm");
  expect(rowOf(page.box, "会议纪要")?.querySelector<HTMLButtonElement>(":scope > button")?.disabled).toBe(true);
  expect(rowOf(page.box, "会议纪要")?.querySelector(":scope > button")?.textContent).toBe("无法安装");
  expect(rowOf(page.box, "助手")?.querySelector(":scope > a.btn")?.getAttribute("href")).toBe(`/app/${data.AIDE.id}`);
  expect(page.box.querySelector(".ws-list .mark")).toBeNull();
  await act(async () => rowOf(page.box, "笔记")?.querySelector<HTMLButtonElement>(":scope > button")?.click());
  expect(page.calls).toEqual([`install ${data.NOTES.id}`]);
  expect([...page.box.querySelectorAll<HTMLAnchorElement>(".seg a")].map((a) => a.getAttribute("href"))).toEqual([
    "/workshop",
    "/workshop/installed",
  ]);
});

test("at the list's own address the page beside it is the first row's app, and that row is selected", async () => {
  const page = await draw();
  expect(page.box.querySelector(".ws-split")?.classList.contains("listed")).toBe(true);
  expect(detail(page.box)?.querySelector(".hero h3")?.textContent).toBe("活动");
  expect(page.box.querySelector(".ws-list .ws-row.on b")?.textContent).toBe("活动");
  await act(async () => page.sources.at.set(at(`app/${data.NOTES.id}`)));
  expect(page.box.querySelector(".ws-split")?.classList.contains("paged")).toBe(true);
  expect(page.box.querySelector(".ws-list .ws-row.on b")?.textContent).toBe("笔记");
});

test("the page follows its sources: an app newly listed shows, and installed it opens", async () => {
  const page = await draw({ market: { ...MARKET, listings: [data.NOTES] } });
  expect(rows(page.box)).toEqual(["笔记"]);
  await act(async () => page.sources.market.set({ ...MARKET, listings: [data.NOTES, data.MEMO_APP] }));
  expect(rows(page.box)).toEqual(["笔记", "备忘"]);
  const memo = data.APPS.find((a) => a.id === data.AIDE_OLD.id);
  if (!memo) throw new Error("no app");
  await act(async () => page.sources.device.set({ ...DEVICE, apps: [{ ...memo, id: data.MEMO_APP.id, waiting: undefined }] }));
  expect(rowOf(page.box, "备忘")?.querySelector(":scope > .btn")?.textContent).toBe("打开");
});

test("a search finds an app by what it is called and by its publisher's name, keeps the sections, and stays while the person moves", async () => {
  const page = await draw();
  await page.type(".ws-list .search input", "阿明");
  expect(rows(page.box)).toEqual(["会议纪要", "助手"]);
  expect([...page.box.querySelectorAll(".ws-list .ws-section h5")].map((h) => h.textContent)).toEqual(["记录", "AI"]);
  await page.type(".ws-list .search input", "没有这个");
  expect(page.box.querySelector(".ws-list .empty")?.textContent).toBe("未找到");
  await act(async () => page.sources.at.set(at("installed")));
  await act(async () => page.sources.at.set(at("")));
  expect((page.box.querySelector(".ws-list .search input") as HTMLInputElement).value).toBe("没有这个");
});

test("an app's page steps back to the list it was opened from; 停用, 卸载 and 同意并更新 reach their actions", async () => {
  const waiting = data.APPS.find((a) => a.id === data.AIDE.id);
  const page = await draw({ path: `app/${data.AIDE.id}` });
  const app = detail(page.box);
  expect(waiting?.waiting).toBeDefined();
  expect(app?.querySelector(".hero h3")?.textContent).toBe("助手");
  expect(app?.querySelector(".confirm h4")?.textContent).toBe("新版本 0.1.2 多要了这些");
  expect([...(app?.querySelectorAll(".hero .acts > *") ?? [])].map((b) => b.textContent)).toEqual(["停用", "卸载", "打开"]);
  expect(app?.querySelector(".crumb")).toBeNull();
  await page.click(".ws-detail .hero .btn", "停用");
  await page.click(".ws-detail .hero .btn", "卸载");
  await page.click(".ws-detail .confirm .btn", "同意并更新");
  expect(page.calls).toEqual([`setEnabled ${data.AIDE.id} false`, `uninstall ${data.AIDE.id}`, `update ${data.AIDE.id}`]);
  expect(app?.querySelector<HTMLAnchorElement>(".hero a.accent")?.getAttribute("href")).toBe(`/app/${data.AIDE.id}`);
  expect([...(app?.querySelectorAll(".facts .fact") ?? [])].map((f) => f.textContent)).toEqual([
    "类别AI",
    `来源${data.LABEL} 工坊`,
    "版本0.1.2",
    "安装自行安装",
  ]);
});

test("an app's 权限 is said in up to four groups of plain words, the codes only in 明细", async () => {
  const market: Market = {
    ...MARKET,
    listings: [...MARKET.listings, data.MEMO_APP],
    optional: new Map([[data.MEMO_APP.cid, ["llm"]]]),
  };
  const page = await draw({ market, path: `app/${data.MEMO_APP.id}` });
  const app = detail(page.box);
  const groups = [...(app?.querySelectorAll(".ws-group") ?? [])];
  expect(groups.map((g) => g.querySelector(".h")?.textContent)).toEqual(["以你的身份签名", "本机数据", "文件", "本城的服务"]);
  expect(groups.map((g) => [...g.querySelectorAll(".line")].map((l) => l.textContent))).toEqual([
    ["写入应用自身的记录", "以你的身份发起活动、报名、签到"],
    ["读写 2 类数据只保存在本机。"],
    ["保存图片和数据先存本机，再送到本城主机。"],
    ["llm（可选）本城未加载。应用仍可使用，用到它的功能不可用。", "链接预览本城已加载。"],
  ]);
  expect(app?.querySelector(".ws-perm code")).toBeNull();
  expect(app?.querySelector(".ws-perm")?.textContent).not.toContain("敏感");
  expect([...(app?.querySelectorAll(".ws-details .dt") ?? [])].map((r) => [...r.children].map((c) => c.textContent))).toEqual([
    ["签名", "3 类记录", "memo/note ev/join memo/share"],
    ["本机数据", "读写 2 类数据", "memo/pref memo/note"],
    ["文件", "图片和数据", `image/* ${"application/vnd.openxmlformats-officedocument.presentationml.presentation"}`],
    ["同网", "发现同一网络或附近的设备，端到端加密传输", "memo/hello"],
    ["服务", "llm（可选）和链接预览", "llm link"],
  ]);
  expect(app?.querySelector(".facts .fact:last-child")?.textContent).toBe("本城的服务1 项未加载");
});

test("an app with no tile on the desktop says where it opens: in the page of the app it fills, else another app's", async () => {
  const market: Market = { ...MARKET, listings: [...MARKET.listings, data.MEMO_APP] };
  const page = await draw({ market, path: `app/${data.MEMO_APP.id}` });
  expect(detail(page.box)?.querySelector(".ws-desk")?.textContent).toBe("此应用在桌面上没有图标。安装后，在活动的页面中打开。");
  const alone: Listing = { ...data.MEMO_APP, fills: [] };
  await act(async () => page.sources.market.set({ ...market, listings: [...MARKET.listings, alone] }));
  expect(detail(page.box)?.querySelector(".ws-desk")?.textContent).toBe("此应用在桌面上没有图标，安装后从其他应用的页面中打开。");
  await act(async () => page.sources.market.set({ ...market, desk: new Set([...MARKET.desk, data.MEMO_APP.id]) }));
  expect(detail(page.box)?.querySelector(".ws-desk")).toBeNull();
  await act(async () => page.sources.at.set(at(`app/${data.NOTES.id}`)));
  expect(detail(page.box)?.querySelector(".ws-desk")).toBeNull();
});

test("已装 is one list with no switches: what waits is said in the row, and what came with pol is behind one line", async () => {
  const page = await draw({
    path: "installed",
    device: { ...DEVICE, apps: data.APPS.filter((a) => [data.AIDE.id, data.EVENTS.id, data.NOTES.id].includes(a.id)) },
  });
  expect(page.box.querySelector(".ws-list .ws-section h5")).toBeNull();
  expect(rows(page.box)).toEqual(["助手", "活动", "笔记"]);
  expect([...page.box.querySelectorAll(".ws-list .ws-row .sub")].map((s) => s.textContent)).toEqual([
    "新版本 0.1.2 多要了权限，等你同意",
    "1.0.0 · 本城默认",
    "1.0.0 · 已停用",
  ]);
  expect(rowOf(page.box, "助手")?.querySelector(":scope > a.btn")?.getAttribute("href")).toBe(`/workshop/app/${data.AIDE.id}`);
  expect(rowOf(page.box, "助手")?.querySelector(":scope > a.btn")?.textContent).toBe("查看");
  expect(rowOf(page.box, "活动")?.querySelector(":scope > a.btn")?.getAttribute("href")).toBe(`/app/${data.EVENTS.id}`);
  expect(page.box.querySelector(".ws-list [role=switch]")).toBeNull();
  const line = page.box.querySelector<HTMLAnchorElement>(".ws-list .ws-system");
  expect(line?.getAttribute("href")).toBe("/workshop/system");
  expect(line?.textContent).toBe(`随 pol 附带的系统组件 · ${data.SHIPPED.length} 个`);
  await act(async () => page.sources.at.set(at("system")));
  const parts = [...page.box.querySelectorAll<HTMLAnchorElement>(".ws-detail .item > a")].map((a) => a.getAttribute("href"));
  expect(parts).toContain("/workshop/installed/views");
  expect(page.box.querySelector(".seg a[aria-current=page]")?.getAttribute("href")).toBe("/workshop/installed");
});

test("the list's keys at the desktop's width: / goes to the search, ↑ ↓ move between the rows, Enter installs or opens", async () => {
  const page = await draw();
  const press = (key: KeyPress["key"]) => act(async () => page.sources.keys.set({ n: page.sources.keys.getSnapshot().n + 1, key }));
  await press("search");
  expect(document.activeElement).toBe(page.box.querySelector(".ws-list .search input"));
  await press("down");
  expect(page.calls).toEqual([`move app/${data.NOTES.id}`]);
  await act(async () => page.sources.at.set(at(`app/${data.NOTES.id}`)));
  await press("down");
  await press("up");
  expect(page.calls.slice(1)).toEqual([`select app/${data.MINUTES.id}`, "select events"]);
  await press("enter");
  expect(page.calls.at(-1)).toBe(`install ${data.NOTES.id}`);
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
  expect(document.body.querySelector(".ws-pop")).toBeNull();
});

test("an address that leads nowhere says so once the listings are read, and before that waits", async () => {
  const page = await draw({ path: "app/nothing", market: { ...MARKET, read: false, listings: [] } });
  expect(detail(page.box)?.querySelector(".empty")?.textContent).toBe("…");
  await act(async () => page.sources.market.set(MARKET));
  expect(detail(page.box)?.querySelector(".empty")?.textContent).toBe("工坊中没有此应用");
  await act(async () => page.sources.at.set(at("a/b/c")));
  expect(detail(page.box)?.querySelector(".empty")?.textContent).toBe("工坊中没有此应用");
});

test("new words come with a new t: the page says itself in them, and what was typed stays", async () => {
  const page = await draw();
  await page.type(".ws-list .search input", "助");
  await applyLanguages(["en"]);
  try {
    await page.words(domain("pol-workshop"));
    expect(page.box.querySelector(".seg a span")?.textContent).toBe("Browse");
    expect(page.box.querySelector(".ws-list .ws-section h5")?.textContent).toBe("AI");
    expect((page.box.querySelector(".ws-list .search input") as HTMLInputElement).value).toBe("助");
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
});

test("an app's listing that names whom it is for is offered only to them", async () => {
  const office: Listing = data.EMBASSY;
  const page = await draw({ market: { ...MARKET, listings: [office, data.NOTES] } });
  expect(rows(page.box)).toEqual(["笔记"]);
  await act(async () =>
    page.sources.market.set({ ...MARKET, listings: [office, data.NOTES], standing: { resident: true, roles: new Set(["coordinator"]) } }),
  );
  expect(rows(page.box)).toEqual(["笔记", "大使馆"]);
});

test("in a closed city the list offers no 发布应用 and an app's page no way to manage it, with one line why; this device's apps are still installed and removed; reopened, both are back", async () => {
  const closed: CityNow = { ...HOME, closed: Date.UTC(2026, 10, 1) };
  const page = await draw({ city: closed });
  expect(rows(page.box)).toEqual(["活动", "笔记", "会议纪要", "助手"]);
  expect(page.box.querySelector('.bar a[href="/push"]')).toBeNull();
  await act(async () => rowOf(page.box, "笔记")?.querySelector<HTMLButtonElement>(":scope > button")?.click());
  expect(page.calls).toEqual([`install ${data.NOTES.id}`]);
  await act(async () => page.sources.city.set(HOME));
  expect(page.box.querySelector('.bar a[href="/push"]')).not.toBeNull();

  const app = await draw({ city: closed, path: `app/${data.AIDE.id}`, market: { ...MARKET, coordinator: true } });
  const shown = () => detail(app.box);
  expect(shown()?.querySelector(".hero h3")?.textContent).toBe("助手");
  expect(shown()?.querySelector('.hero a[href^="/embassy/"]')).toBeNull();
  expect(shown()?.querySelector("p.muted")?.textContent).toBe("这座城已关闭，不能再更改本城的应用。");
  expect(shown()?.querySelector<HTMLAnchorElement>(".hero a.accent")?.getAttribute("href")).toBe(`/app/${data.AIDE.id}`);
  await app.click(".ws-detail .hero .btn", "卸载");
  expect(app.calls).toEqual([`uninstall ${data.AIDE.id}`]);
  await act(async () => app.sources.city.set(HOME));
  expect(shown()?.querySelector('.hero a[href^="/embassy/"]')).not.toBeNull();
  expect(shown()?.querySelector("p.muted")).toBeNull();
});

test("another city's workshop that is visited is not taken as closed with this device's city", async () => {
  const page = await draw({
    city: { ...HOME, closed: Date.UTC(2026, 10, 1) },
    path: `app/${data.AIDE.id}`,
    market: { ...MARKET, coordinator: true },
  });
  await act(async () => page.sources.cities.set({ ...CITIES, shown: data.OTHER, known: [data.CITY, data.OTHER] }));
  expect(detail(page.box)?.querySelector('.hero a[href^="/embassy/"]')).not.toBeNull();
});

test("a type of the app's own is said by the word it declares, the city's 回声 service by that app's name, and 明细 breaks between codes", async () => {
  const echoing: Listing = { ...data.AIDE, services: ["echo"] };
  const page = await draw({
    market: { ...MARKET, listings: [echoing], optional: new Map([[echoing.cid, ["echo"]]]) },
    path: `app/${data.AIDE.id}`,
  });
  const app = detail(page.box);
  expect(app?.querySelector(".ws-group.sign .line .t")?.textContent).toBe("写入助手的记录");
  expect(app?.querySelector(".ws-group.services .line .t")?.textContent).toBe("回声（可选）");
  expect([...(app?.querySelectorAll(".ws-details .dt code .code") ?? [])].map((c) => c.textContent)).toEqual([
    "aide/share",
    "aide/thread",
    "echo",
  ]);
});

test("install, disable, and uninstall buttons disable with pending labels while async actions are in flight", async () => {
  let finishInstall!: () => void;
  const installGate = new Promise<void>((resolve) => {
    finishInstall = resolve;
  });
  let installCalls = 0;
  const sources = {
    market: cell(MARKET),
    device: cell(DEVICE),
    cities: cell(CITIES),
    at: cell(at(`app/${data.NOTES.id}`)),
    keys: cell<KeyPress>({ n: 0, key: "" }),
    city: cell<CityNow>(HOME),
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () =>
    root.render(
      <WorkshopPage
        {...standardKit()}
        sub=""
        useCity={hookOf(sources.city)}
        useAt={hookOf(sources.at)}
        useCities={hookOf(sources.cities)}
        useMarket={hookOf(sources.market)}
        useDevice={hookOf(sources.device)}
        say={domain}
        t={domain("pol-workshop")}
        move={() => {}}
        select={() => {}}
        useKeys={hookOf(sources.keys)}
        visit={async () => {}}
        install={async () => {
          installCalls += 1;
          await installGate;
        }}
        uninstall={async () => {}}
        setEnabled={async () => {}}
        update={async () => {}}
      />,
    ),
  );

  const button = () => detail(box)?.querySelector<HTMLButtonElement>(".hero .acts button");
  expect(button()?.disabled).toBe(false);
  expect(button()?.textContent).toBe("安装");

  await act(async () => {
    button()?.click();
    button()?.click();
  });

  expect(installCalls).toBe(1);
  expect(button()?.disabled).toBe(true);
  expect(button()?.getAttribute("aria-busy")).toBe("true");
  expect(button()?.textContent).toBe("安装…");

  await act(async () => {
    finishInstall();
    await installGate;
  });

  expect(button()?.disabled).toBe(false);
  expect(button()?.getAttribute("aria-busy")).toBeNull();
  expect(button()?.textContent).toBe("安装");
});

test("a disabled app can download its files without offering Open", async () => {
  const entry = data.APPS.find((a) => a.id === data.EVENTS.id);
  if (!entry) throw new Error("Expected Events");
  const app = { ...entry, enabled: false, downloadable: true };
  const page = await draw({ path: "events", device: { ...DEVICE, apps: [app] } });
  const actions = ".ws-detail .hero .acts";
  expect(page.box.querySelector(`${actions} a.accent`)).toBeNull();
  await page.click(`${actions} button`, domain("pol-workshop")("Download"));
  expect(page.calls).toEqual([`install ${entry.id} true`]);
  await act(async () => page.sources.device.set({ ...DEVICE, apps: [{ ...app, enabled: true }] }));
  expect(page.box.querySelector(`${actions} a.accent`)?.getAttribute("href")).toBe(`/app/${entry.id}`);
});
