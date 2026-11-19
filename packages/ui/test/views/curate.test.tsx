// @vitest-environment happy-dom
//
// 策展's view, V0.2's curate: the app's desk handed to it, the queue on the
// page, and the steps on an event reaching the desk.

import type { CurateCity, CurateDesk, CurateEvent, CurateLog } from "@pol/app-kit/views/curate";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { OsCityWindow, SheetMount, ViewOs } from "../../src/os.ts";
import type { ViewProps } from "../../src/views/types.ts";

// The words are V0.2's language packs; these tests read the source words.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

// The view is drawn as the shell draws an app's page: the component its folder names, given `os`, the app's `api` and
// `sub`. The shell's own side (an app showing its view through the slots, the view going when the app unloads) is
// ui.test.tsx's. This file stays clear of the kernel's modules, which packages/ui/tsconfig.json does not check.
let mounted: Root[] = [];

afterEach(() => {
  for (const r of mounted) r.unmount();
  mounted = [];
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const CITY = "did:zu:city";
const ME = "did:zu:curatorcurator";
const HOST = "did:zu:hosthosthosthost";
const DAY = 86_400_000;

function eventOf(title: string, start: number, review: CurateEvent["review"], over: Partial<CurateEvent> = {}): CurateEvent {
  return {
    id: `${HOST}~${title}`,
    host: HOST,
    by: HOST,
    at: start - DAY,
    title,
    about: "带上杯子。",
    place: "一楼客厅",
    start,
    end: start + 2 * 3_600_000,
    tz: "",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    agenda: [],
    steps: [],
    cover: "",
    coverType: "",
    image: "",
    tint: "",
    review,
    why: "",
    reviewBy: "",
    reviewAt: 0,
    everListed: review === "ok",
    trash: null,
    src: null,
    autoBy: "",
    hosts: [HOST],
    going: new Map(),
    pending: false,
    ...over,
  };
}

/** A desk as 策展 would hand it over, kept in memory; what it is asked to do is written down. */
function desk(extra: CurateEvent[] = [], log: CurateLog[] = []) {
  const listeners = new Set<() => void>();
  const did: string[] = [];
  const soon = Date.now() + 2 * DAY;
  let world = new Map<string, CurateEvent>(
    [eventOf("读书会", soon, "wait"), eventOf("夜跑", soon + DAY, "wait"), eventOf("晚餐", soon, "ok"), ...extra].map((e) => [e.id, e]),
  );
  const city: CurateCity = { id: CITY, name: "测试城", logo: "", places: ["屋顶"], members: new Set([ME, HOST]) };
  const say = (): void => {
    for (const listener of listeners) listener();
  };
  const set = (list: readonly CurateEvent[], patch: Partial<CurateEvent>): void => {
    world = new Map(world);
    for (const e of list) world.set(e.id, { ...e, ...patch });
    say();
  };
  const api: CurateDesk = {
    me: ME,
    load: () => {},
    settled: () => true,
    mine: () => [city],
    reviews: () => true,
    world: () => world,
    cityEvents: (_c, w = world) => [...w.values()].filter((e) => !e.trash),
    binned: (_c, w = world) => [...w.values()].filter((e) => e.trash),
    async pass(_c, list) {
      did.push(`pass:${list.map((e) => e.title).join(",")}`);
      set(list, { review: "ok", everListed: true });
      return true;
    },
    async decline(_c, list, why) {
      did.push(`decline:${list.map((e) => e.title).join(",")}:${why}`);
      set(list, { review: "no", why });
      return true;
    },
    async bin(_c, e, on) {
      did.push(`bin:${e.title}:${on}`);
      return true;
    },
    laterInSeries: () => [],
    async setHosts(_c, e, hosts) {
      did.push(`hosts:${e.title}:${hosts.length}`);
      return true;
    },
    async addPlace(_c, name) {
      did.push(`place:${name}`);
      return true;
    },
    async removePlace(_c, name) {
      did.push(`unplace:${name}`);
      return true;
    },
    logOf: () => log,
    online: () => true,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    pick: () => city,
    follow: () => {},
    coverOf: (e) => (e.coverType === "" ? null : { cid: e.cover, type: e.coverType }),
  };
  return { api, did };
}

/** The shell's side, as far as the view asks it: sheets open in the page, moves and toasts are written down. */
function shell(file: ViewOs["file"] = async () => undefined) {
  const went: string[] = [];
  const said: string[] = [];
  const city = {
    members: () => [ME, HOST],
    role: (who: string) => (who === ME ? "curator" : "member"),
    ready: () => true,
    on: () => () => {},
    watch: () => () => {},
  } as unknown as OsCityWindow;
  const os = {
    app: "curate",
    manifest: { id: "curate", name: "curate", reads: [], frame: "own" },
    me: () => ({ id: ME, name: "" }),
    name: (did: string) => did.slice(-6),
    who: (did: string) => did,
    seat: () => null,
    file,
    title: () => "策展",
    toast: (text: string) => void said.push(text),
    go: (path: string) => void went.push(path),
    sheet(html: string, onMount?: SheetMount) {
      const wrap = document.createElement("div");
      wrap.innerHTML = `<div class="sheet">${html}</div>`;
      document.body.append(wrap);
      const sheet = wrap.firstElementChild as HTMLElement;
      let stop: unknown;
      const close = (): void => {
        wrap.remove();
        if (typeof stop === "function") stop();
      };
      for (const el of sheet.querySelectorAll("[data-close]")) el.addEventListener("click", close);
      stop = onMount?.(sheet, close);
      return close;
    },
    onBatch: () => () => {},
    versionOf: () => 0,
    city,
    circle: { on: () => () => {} },
  } as unknown as ViewOs;
  return { os, went, said };
}

async function mount(api: CurateDesk, sub = "", file?: ViewOs["file"]) {
  const { views } = await import("../../src/views/curate/index.ts");
  const entry = views.curate;
  if (!entry) throw new Error("the curate folder names no curate view");
  const Page = (await entry.load()) as unknown as (props: ViewProps<CurateDesk>) => ReactNode;
  const { os, went, said } = shell(file);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  mounted.push(root);
  root.render(createElement(Page, { os, api, sub, renderSlot: () => null }));
  return { box, went, said };
}

test("V0.2's curate draws the city's queue from the desk", async () => {
  const { api } = desk();
  const { box } = await mount(api);
  await drawn(box, ".cu-rows");

  // The rail: the city and the person's office; the inbox first, with the two waiting.
  expect(box.querySelector(".cu-rail .cu-switch b")?.textContent).toBe("测试城");
  expect(box.querySelector(".cu-head h1")?.textContent).toBe("待审核");
  expect(box.querySelector(".cu-nav .cu-badge")?.textContent).toBe("2");
  expect([...box.querySelectorAll(".cu-rows .cu-what b")].map((b) => b.textContent)).toEqual(["读书会", "夜跑"]);
  // The count is the tab's; the head of the list only selects them all.
  expect(box.querySelector(".cu-seg .on")?.textContent).toBe("待审核2");
  // An approved event is 已发布, the word its hosts see on it in 活动; 已通过 is a sign-up's word there.
  expect([...box.querySelectorAll(".cu-seg a")].map((a) => a.textContent)).toEqual(["待审核2", "已发布1"]);
  expect(box.textContent).not.toContain("已通过");
  expect(box.querySelector(".cu-lhead span")?.textContent).toBe("全选");
  // Online, the rail says nothing about the link; offline it says 离线.
  expect(box.querySelector(".cu-net")).toBeNull();
});

test("before the app has read the city, the page waits instead of saying who may open it", async () => {
  const { api } = desk();
  let read = false;
  const listeners = new Set<() => void>();
  const before: CurateDesk = {
    ...api,
    settled: () => read,
    mine: () => [],
    pick: () => null,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const { box } = await mount(before, `${CITY}/inbox`);
  await drawn(box, ".cu-empty");
  expect(box.querySelector(".cu-empty")?.textContent).toBe("正在打开…");
  read = true;
  for (const listener of listeners) listener();
  await vi.waitFor(() => expect(box.querySelector(".cu-empty")?.textContent).toBe("仅协调者和策展人可访问"));
});

test("the calendar says each number once and marks no row with the state every row has; names and lines wrap", async () => {
  const { api } = desk();
  const { box } = await mount({ ...api, online: () => false }, `${CITY}/calendar`);
  await drawn(box, ".cu-day");
  expect([...box.querySelectorAll(".cu-seg button")].map((b) => b.textContent)).toEqual(["即将举行1", "往期0"]);
  expect(box.querySelector(".cu-lhead span")?.textContent).toBe("全选");
  // 晚餐 is on the calendar like every row here: no 已通过 on it; its 撤回 is in the drawer.
  expect(box.querySelector(".cu-day .cu-what b")?.textContent).toBe("晚餐");
  expect(box.querySelector(".cu-day .cu-st")).toBeNull();
  expect(box.querySelector(".cu-net")?.textContent).toBe("离线");
});

test("记录 says how many once: with one kind, by the title; with more, on the chips", async () => {
  const one: CurateLog = { kind: "place", id: "a", at: Date.now() - 60_000, by: ME, n: 1 };
  const { api } = desk([], [one]);
  const { box } = await mount(api, `${CITY}/log`);
  await drawn(box, ".cu-pad");
  expect(box.querySelector(".cu-head .cu-sub")?.textContent).toBe("1 条");
  expect(box.querySelector(".cu-chips")).toBeNull();
  expect(box.querySelector(".cu-pad .cu-tag")).toBeNull();

  const two: CurateLog = { kind: "review", id: "b", at: Date.now(), by: ME, ok: true, off: false, ev: `${HOST}~读书会`, title: "读书会", why: "" };
  const more = desk([], [two, one]);
  const { box: both } = await mount(more.api, `${CITY}/log`);
  await drawn(both, ".cu-chips");
  expect(both.querySelector(".cu-head .cu-sub")).toBeNull();
  expect([...both.querySelectorAll(".cu-chip")].map((b) => b.textContent)).toEqual(["全部2", "审核1", "地点1"]);
  expect([...both.querySelectorAll(".cu-pad .cu-tag")].map((t) => t.textContent)).toEqual(["审核", "地点"]);
});

test("approving and sending back in the drawer reach the desk", async () => {
  const { api, did } = desk();
  const { box, went } = await mount(api, `${CITY}/inbox/${HOST}~读书会`);
  await drawn(box, ".cu-drawer");
  expect(box.querySelector(".cu-dtitle")?.textContent).toBe("读书会");

  const steps = [...box.querySelectorAll(".cu-drawer .cu-actions button")];
  expect(steps.map((b) => b.textContent)).toEqual(["通过", "驳回", "删除"]);
  (steps[0] as HTMLElement).click();
  await settle();
  expect(did).toEqual(["pass:读书会"]);
  // Done with this one, the view moves on to the next in the list, without its first slash (os.go).
  expect(went).toEqual([`curate/${CITY}/inbox/${HOST}~夜跑`]);
  // Now on the calendar, its one step is 撤回: a sheet asks for a reason, then it is signed.
  await vi.waitFor(() => expect([...box.querySelectorAll(".cu-drawer .cu-actions button")].map((b) => b.textContent)).toEqual(["撤回", "删除"]));
  (box.querySelector(".cu-drawer .cu-actions button") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".sheet [data-why]")).not.toBeNull(), { timeout: 5000 });
  expect(document.querySelector(".sheet .cu-sheet-t")?.textContent).toBe("撤回「读书会」");
  (document.querySelector(".sheet [data-why]") as HTMLTextAreaElement).value = "和晚餐撞了";
  (document.querySelector(".sheet [data-yes]") as HTMLElement).click();
  await settle();
  expect(did).toEqual(["pass:读书会", "decline:读书会:和晚餐撞了"]);
});

test("the drawer ends with its actions, and an event kept from the old version says so in 活动's words", async () => {
  const soon = Date.now() + 2 * DAY;
  const { api } = desk([eventOf("旧茶会", soon, "ok", { archived: true })]);
  const { box } = await mount(api, `${CITY}/calendar/${HOST}~旧茶会`);
  await drawn(box, ".cu-drawer");
  const drawer = box.querySelector(".cu-drawer") as HTMLElement;
  // No line under the actions telling where a review goes.
  expect(drawer.textContent).not.toContain("发送至本城");
  expect(drawer.lastElementChild?.lastElementChild?.className).toBe("cu-actions");
  // 旧版 carries the same explanation as 活动's tag, and the drawer says what it means for the review.
  const tag = [...drawer.querySelectorAll(".cu-marks .cu-tag")].find((t) => t.textContent === "旧版");
  expect(tag?.getAttribute("title")).toBe("本城从旧版保留下来的活动，主办升级后由主办自己接管");
  expect(drawer.textContent).toContain("这场活动来自旧版，主办还没有升级，保持旧版的审核结果。");
});

test("the places section lists the usual places and adds one through the desk", async () => {
  const { api, did } = desk();
  const { box } = await mount(api, `${CITY}/places`);
  await drawn(box, ".cu-add");
  expect(box.querySelector(".cu-head h1")?.textContent).toBe("地点");
  expect(box.querySelector(".cu-pad b")?.textContent).toBe("屋顶");
  // Hosts wrote 一楼客厅 three times; it is offered, and 添加 adds it.
  const offered = box.querySelector(".cu-card:not(.cu-flush)") as HTMLElement;
  expect(offered.querySelector("h3")?.textContent).toBe("主办填写过的地点");
  expect(offered.querySelector("li b")?.textContent).toBe("一楼客厅");
  (offered.querySelector("li button:last-child") as HTMLElement).click();
  await settle();
  expect(did).toEqual(["place:一楼客厅"]);
});

test("an event's cover in the drawer is the file the desk names, shown by the address os.file gives", async () => {
  const soon = Date.now() + 2 * DAY;
  const { api } = desk([eventOf("茶会", soon, "wait", { cover: "bafkreicover", coverType: "image/png" })]);
  const asked: (string | undefined)[][] = [];
  const { box } = await mount(api, `${CITY}/inbox/${HOST}~茶会`, async (cid, type) => {
    asked.push([cid, type]);
    return { url: "blob:cover", release: () => {} };
  });
  await drawn(box, ".cu-drawer");
  await vi.waitFor(() => expect(box.querySelector("img.cu-cover")?.getAttribute("src")).toBe("blob:cover"), { timeout: 5000 });
  expect(asked).toEqual([["bafkreicover", "image/png"]]);
});

test("the tile counts the events waiting for review, said through os.waiting", async () => {
  const { views } = await import("../../src/views/curate/index.ts");
  const Tile = (await views["curate.tile"]?.load()) as unknown as (props: ViewProps<CurateDesk>) => ReactNode;
  const { api } = desk();
  const said: [number, string | undefined][] = [];
  const { os } = shell();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  mounted.push(root);
  root.render(createElement(Tile, { os: { ...os, waiting: (n, label) => void said.push([n, label]) }, api, sub: "", renderSlot: () => null }));
  await vi.waitFor(() => expect(said.at(-1)).toEqual([2, "2 场待审核"]));
  expect(box.textContent).toBe("");
});

test("on an event's page, those who may review its city get V0.2's line to 策展 (events.curate); 大使馆's today the count", async () => {
  const { views } = await import("../../src/views/curate/index.ts");
  const Links = (await views["curate.links"]?.load()) as unknown as (props: ViewProps<CurateDesk> & { sub: string }) => ReactNode;
  const Today = (await views["curate.today"]?.load()) as unknown as (props: ViewProps<CurateDesk> & { sub: string }) => ReactNode;
  expect(views["curate.links"]?.slot).toBe("events.curate");
  expect(views["curate.today"]?.slot).toBe("embassy.today");
  const { api } = desk();
  const { os } = shell();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  mounted.push(root);
  root.render(
    createElement("div", null, [
      createElement(Links, { key: "a", os, api, sub: `${HOST}~读书会`, renderSlot: () => null }),
      createElement(Links, { key: "b", os, api, sub: `${HOST}~晚餐`, renderSlot: () => null }),
      createElement(Today, { key: "c", os, api, sub: CITY, renderSlot: () => null }),
    ]),
  );
  await drawn(box, ".cu-today");
  expect([...box.querySelectorAll(".cu-evlinks a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["审核", `/curate/${CITY}/inbox/${HOST}~读书会`],
    ["在策展中查看", `/curate/${CITY}/calendar/${HOST}~晚餐`],
  ]);
  expect(box.querySelector(".cu-today b")?.textContent).toBe("2 场活动待审核");
});
