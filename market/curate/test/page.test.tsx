// @vitest-environment happy-dom

import { cell, recordCodeMap, recordSlug } from "@pol/app-kit";
import { readSafeFrom } from "@pol/contract/routes";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CurateEvent } from "../src/model.ts";
import { type Drawn, draw, fill, type Setting } from "./face.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: data.AT });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};
const at = (...parts: string[]): string => parts.join("/");
const allCodes = recordCodeMap(data.EVENTS.map((e) => e.id));
const slug = (e: CurateEvent): string => recordSlug(e.id, e.title, allCodes);
const texts = (box: ParentNode, selector: string): string[] => [...box.querySelectorAll(selector)].map((x) => x.textContent ?? "");
const $ = <E extends Element = HTMLElement>(box: ParentNode, selector: string): E => {
  const found = box.querySelector<E>(selector);
  if (!found) throw new Error(`nothing is ${selector}`);
  return found;
};
const sheet = (): HTMLElement => $(document, ".ui-sheet");
const press = async (where: ParentNode, text: string): Promise<void> => {
  const found = [...where.querySelectorAll("button, a")].find((b) => b.textContent?.trim() === text);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing says ${text}`);
  await act(async () => found.click());
  await settle();
};

async function page(sub: string, over: Partial<Setting> = {}): Promise<Drawn> {
  const drawn = await draw(sub, {
    me: data.ME,
    events: data.EVENTS,
    city: data.CITY_OF,
    office: "curator",
    log: data.LOG,
    names: data.NAMES,
    now: data.AT,
    ...over,
  });
  await settle();
  return drawn;
}

test("the inbox draws the city's queue: the city and the office in the rail, 4 phone tabs, the waiting first, each number once", async () => {
  const { box } = await page("");
  expect($(box, ".cu-rail .cu-standing b").textContent).toBe(data.CITY_NAME);
  expect($(box, ".cu-rail .cu-standing span span").textContent).toBe("策展人");
  expect(texts(box, ".cu-tabs .cu-tl")).toEqual(["待审核", "日历", "地点", "更多"]);
  expect($(box, ".cu-head h2").textContent).toBe("待审核");
  expect($(box, ".cu-nav .cu-badge").textContent).toBe("3");
  expect(texts(box, ".cu-rows .cu-what b")).toEqual(["读书会", "夜跑", "旧茶会"]);
  expect(texts(box, ".cu-seg a")).toEqual(["待审核3", "已驳回2", "已发布7"]);
  expect(box.textContent).not.toContain("已通过");
  expect($(box, ".cu-lhead span").textContent).toBe("全选");
});

test("a coordinator is named as one; a person in no office reads one line, once the city has been read", async () => {
  const { box } = await page(at("inbox"), { office: "coordinator" });
  expect($(box, ".cu-rail .cu-standing span span").textContent).toBe("协调者");

  const before = await page(at("inbox"), { loaded: false, office: "", city: null });
  expect(before.box.querySelector(".cu .cu-rail")).not.toBeNull();
  expect(before.box.querySelector(".cu .cu-tabs")).not.toBeNull();
  expect($(before.box, ".cu-head h2").textContent).toBe("待审核");
  expect(before.box.querySelector(".cu-body .ui-sec-skel")).not.toBeNull();
  act(() => before.snap.set({ ...before.snap.getSnapshot(), loaded: true, city: data.CITY_OF }));
  expect($(before.box, ".ui-empty-title").textContent).toBe("仅协调者和策展人可访问");
  expect(before.box.textContent).not.toContain("读书会");

  const catching = await page("places", {
    loaded: true,
    office: "",
    city: null,
    useCity: hookOf({ did: data.CITY, name: data.CITY_NAME, loaded: true, resident: true, roles: ["curator"] }),
  });
  expect(catching.box.querySelector(".cu .cu-rail")).not.toBeNull();
  expect($(catching.box, ".cu-head h2").textContent).toBe("地点");
  expect(catching.box.querySelector(".cu-body .ui-sec-skel")).not.toBeNull();

  const direct = await page("places");
  expect($(direct.box, ".cu-head h2").textContent).toBe("地点");
});

test("the calendar says each number once, exposes the visitor policy switch, and marks no row with the state every row has; 更多 lists secondary sections", async () => {
  const { box, asked } = await page(at("calendar"), { actions: { setAllowVisitors: async () => true } });
  expect(texts(box, ".cu-seg button")).toEqual(["即将举行6", "往期2"]);
  const policySwitch = $<HTMLButtonElement>(box, '.cu-policy [role="switch"]');
  expect(policySwitch.getAttribute("aria-checked")).toBe("true");
  await act(async () => policySwitch.click());
  await settle();
  expect(asked).toEqual([["setAllowVisitors", false]]);
  expect($(box, ".cu-lhead span").textContent).toBe("全选");
  expect(texts(box, ".cu-day .cu-what b")).toEqual(["开放日", "晚餐", "聚会", "Demo day", "市集", "旧版活动"]);
  expect(box.querySelector(".cu-day .cu-st")).toBeNull();
  await press(box, "往期2");
  expect(texts(box, ".cu-month")).toEqual(["2026年11月", "2026年10月"]);

  const more = await page(at("more"));
  expect(texts(more.box, ".cu-more-list a .grow")).toEqual(["发起人", "反馈", "记录", "已删除"]);
  expect($(more.box, ".cu-more-list .cu-cnt").textContent).toBe("1");
});

test("记录 says how many once, groups entries by day with clock times, and filters by search", async () => {
  const one = data.LOG.filter((x) => x.kind === "place");
  const { box } = await page(at("log"), { log: one });
  expect($(box, ".cu-head .cu-sub").textContent).toBe("1 条");
  expect(box.querySelector(".cu-chips")).toBeNull();
  expect(box.querySelector(".cu-pad .cu-tag")).toBeNull();

  const { box: both } = await page(at("log"));
  expect(both.querySelector(".cu-head .cu-sub")).toBeNull();
  expect(texts(both, ".cu-chip")).toEqual(["全部5", "审核3", "地点1", "删除与恢复1"]);
  expect(texts(both, ".cu-logday")).toEqual(["今天", "昨天", "2026年10月29日"]);
  expect(both.querySelectorAll(".cu-logtime").length).toBe(5);
  await press(both, "地点1");
  expect(texts(both, ".cu-pad .cu-wrap")).toEqual(["修改常用地点，现有 2 个"]);
  await press(both, "全部5");
  const field = $<HTMLInputElement>(both, ".cu-head .cu-find input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "市集");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(texts(both, ".cu-pad .cu-wrap")).toEqual(["通过「市集」"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "不存在的记录");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect($(both, ".cu-empty").textContent).toBe("未找到相关的记录");
});

test("approving in the drawer reaches the model and moves on to the next; 撤回 asks for a reason in a sheet, then signs", async () => {
  let world = new Map(data.EVENTS.map((e) => [e.id, e]));
  const drawn = await page(at("inbox", slug(data.READING)), {
    actions: {
      pass: async (list) => {
        world = new Map(world);
        for (const e of list) world.set(e.id, { ...e, review: "ok", everListed: true });
        act(() => drawn.snap.set({ ...drawn.snap.getSnapshot(), world }));
        return true;
      },
      decline: async () => true,
    },
  });
  const { box, asked, went } = drawn;
  expect($(box, ".cu-dtitle").textContent).toBe("读书会");
  expect(texts(box, ".cu-drawer .cu-actions button")).toEqual(["通过", "驳回", "删除"]);
  await press($(box, ".cu-drawer .cu-actions"), "通过");
  expect(asked).toEqual([["pass", ["读书会"]]]);
  expect(went).toEqual([`/curate/${at("inbox", slug(data.RUN))}`]);

  await drawn.at(at("calendar", data.READING.id));
  await settle();
  expect(texts(box, ".cu-drawer .cu-actions button")).toEqual(["关闭活动", "删除"]);
  await press($(box, ".cu-drawer .cu-actions"), "关闭活动");
  expect($(sheet(), ".ui-sheet-title").textContent).toBe("关闭「读书会」");
  const why = $<HTMLTextAreaElement>(sheet(), "textarea");
  expect(document.activeElement).toBe(why);
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    set?.call(why, "和晚餐撞了");
    why.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(sheet(), "关闭活动");
  expect(asked.at(-1)).toEqual(["decline", ["读书会"], "和晚餐撞了"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(went.at(-1)).toBe(`/curate/${at("calendar", slug(data.DINNER))}`);
});

test("a sheet closed without signing signs nothing and does not move on", async () => {
  const { box, asked, went } = await page(at("inbox", slug(data.READING)));
  await press($(box, ".cu-drawer .cu-actions"), "驳回");
  expect($(sheet(), ".ui-sheet-title").textContent).toBe("驳回「读书会」");
  await press(sheet(), "取消");
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(asked).toEqual([]);
  expect(went).toEqual([]);
});

test("what an action throws is said at the foot of the page, and a sheet keeps it", async () => {
  const no = async (): Promise<never> => {
    throw new Error("仅协调者和策展人可访问");
  };
  const { box, said } = await page(at("inbox", slug(data.READING)), { actions: { pass: no, decline: no } });
  await press($(box, ".cu-drawer .cu-actions"), "通过");
  expect(said).toEqual(["!仅协调者和策展人可访问"]);
  await press($(box, ".cu-drawer .cu-actions"), "驳回");
  await press(sheet(), "驳回");
  expect($(sheet(), ".ui-sheet-error").textContent).toBe("仅协调者和策展人可访问");
});

test("picking all on the page and acting on them reaches the model once for all", async () => {
  const { box, asked } = await page(at("inbox"), { actions: { pass: async () => true } });
  await act(async () => $(box, ".cu-lhead input").click());
  expect($(box, ".ui-bulk-label").textContent).toBe("已选 3 场");
  await press($(box, ".ui-bulk"), "通过");
  expect(asked).toEqual([["pass", ["读书会", "夜跑", "旧茶会"]]]);
  expect(box.querySelector(".ui-bulk")).toBeNull();
});

test("an event taken off is put back from 已删除; deleting asks first and advances the drawer", async () => {
  const { box, asked } = await page(at("trash", data.GONE.id), { actions: { bin: async () => true } });
  expect(texts(box, ".cu-drawer .cu-actions button")).toEqual(["恢复"]);
  await press($(box, ".cu-drawer .cu-actions"), "恢复");
  expect(asked).toEqual([["bin", "删掉的", false]]);

  const inbox = await page(at("inbox", slug(data.READING)), { actions: { bin: async () => true } });
  await press($(inbox.box, ".cu-drawer .cu-actions"), "删除");
  expect($(sheet(), ".ui-sheet-title").textContent).toBe("删除「读书会」？");
  await press(sheet(), "删除");
  expect(inbox.asked).toEqual([["bin", "读书会", true]]);
  expect(inbox.went.at(-1)).toBe(`/curate/${at("inbox", slug(data.RUN))}`);
});

test("calendar rows expose a subtle more-actions menu, bulk bar deletes multiple events (including archived), and archived events in 已删除 can be restored", async () => {
  const { box, asked } = await page(at("calendar"), { actions: { bin: async () => true } });
  expect(box.querySelector(".cu-day .cu-st")).toBeNull();
  expect(box.querySelectorAll(".cu-day .cu-row-more").length).toBe(6);

  const checks = [...box.querySelectorAll<HTMLInputElement>('.cu-day li input[type="checkbox"]')];
  await act(async () => {
    checks[0]?.click();
    checks[5]?.click();
  });
  await settle();
  expect($(box, ".ui-bulk-label").textContent).toBe("已选 2 场");
  await press($(box, ".ui-bulk"), "删除");
  expect($(sheet(), ".ui-sheet-title").textContent).toBe("删除 2 场活动？");
  await press(sheet(), "删除");
  expect(asked).toEqual([
    ["bin", "开放日", true],
    ["bin", "旧版活动", true],
  ]);
  expect(box.querySelector(".ui-bulk")).toBeNull();

  const archivedTrashed: CurateEvent = { ...data.ARCHIVED, trash: { by: data.ME, at: data.AT - 1000 } };
  const trashView = await page(at("trash", archivedTrashed.id), {
    events: [archivedTrashed],
    actions: { bin: async () => true },
  });
  expect(texts(trashView.box, ".cu-drawer .cu-actions button")).toEqual(["恢复"]);
  await press($(trashView.box, ".cu-drawer .cu-actions"), "恢复");
  expect(trashView.asked).toEqual([["bin", "旧版活动", false]]);
});

test("the drawer ends with its actions, and an event kept from the old version shows as any, unmarked, with 删除 only (zumind 0165)", async () => {
  const { box } = await page(at("calendar", data.ARCHIVED.id));
  const drawer = $(box, ".cu-drawer");
  expect(drawer.textContent).not.toContain("发送至本城");
  expect(drawer.lastElementChild?.lastElementChild?.className).toBe("cu-actions");
  expect(texts(drawer, ".cu-actions button")).toEqual(["删除"]);
  expect(box.textContent?.replaceAll(data.ARCHIVED.title, "")).not.toContain("旧版");
});

test("in a closed city the queue, an event and the places are shown and nothing signs: no step, no pick, no host or place changed; reopened, they are back", async () => {
  const open: CityNow = { did: data.CITY, name: data.CITY_NAME, loaded: true, resident: true, roles: ["curator"] };
  const city = cell<CityNow>({ ...open, closed: data.AT });
  const { box } = await page(at("inbox", slug(data.READING)), { useCity: hookOf(city) });
  expect(texts(box, ".cu-rows .cu-what b")).toEqual(["读书会", "夜跑", "旧茶会"]);
  expect(box.querySelector(".cu-rows input[type=checkbox], .cu-lhead input")).toBeNull();
  expect(box.querySelector(".cu-rows .cu-pill, .cu-rows .cu-row-more")).toBeNull();
  const drawer = $(box, ".cu-drawer");
  expect($(drawer, ".cu-dtitle").textContent).toBe("读书会");
  expect(drawer.querySelector(".cu-actions button")).toBeNull();
  expect($(drawer, ".cu-closed").textContent).toBe("这座城已关闭，不能再审核活动。");
  expect(drawer.querySelector(".cu-hosts button")).toBeNull();
  expect($(drawer, ".cu-hosts").textContent).toContain("安");

  const places = await page(at("places"), { useCity: hookOf(city) });
  expect(texts(places.box, ".cu-pad b")).toEqual(["一楼客厅", "屋顶"]);
  expect(places.box.querySelector(".cu-add")).toBeNull();
  expect(places.box.querySelector('[aria-label^="移除"]')).toBeNull();
  expect(texts(places.box, ".cu-card button")).not.toContain("添加");

  act(() => city.set(open));
  expect(texts($(box, ".cu-drawer"), ".cu-actions button")).toEqual(["通过", "驳回", "删除"]);
  expect(box.querySelector(".cu-closed")).toBeNull();
  expect(box.querySelector(".cu-rows input[type=checkbox]")).not.toBeNull();
  expect(places.box.querySelector(".cu-add")).not.toBeNull();
});

test("hosts: accounts and custom plain names are added without role clutter, handles link out, and hosts are removed", async () => {
  const { box, asked } = await page(at("inbox", slug(data.READING)), {
    handles: { [data.ANN]: "anna", [data.BEN]: "ben" },
    actions: { setHosts: async () => true },
  });
  expect($(box, ".cu-hosts a")?.getAttribute("href")).toBe("/@anna");
  expect($(box, ".cu-hosts").textContent).not.toContain("首位主办");
  await press($(box, ".cu-hosts"), "添加发起人");
  expect(texts(sheet(), ".cu-person-body b")).toEqual(["本", "林一", "路人", "顾客"]);
  await act(async () => $(sheet(), '[aria-label="添加 本"]').click());
  await settle();
  expect(asked).toEqual([["setHosts", "读书会", [data.ANN, data.BEN]]]);
  expect(document.querySelector(".ui-sheet")).toBeNull();

  await press($(box, ".cu-hosts"), "添加发起人");
  const searchIn = $<HTMLInputElement>(sheet(), 'input[type="search"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(searchIn, "清迈老城茶馆");
    searchIn.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  await act(async () => $(sheet(), '[aria-label="添加 清迈老城茶馆"]').click());
  await settle();
  expect(asked.at(-1)).toEqual(["setHosts", "读书会", [data.ANN, "清迈老城茶馆"]]);

  await press($(box, ".cu-hosts"), "把自己加为发起人");
  expect(asked.at(-1)).toEqual(["setHosts", "读书会", [data.ANN, data.ME]]);

  const two = await page(at("inbox", data.RUN.id), { actions: { setHosts: async () => true } });
  await act(async () => $(two.box, '[aria-label="移除 路人"]').click());
  await settle();
  expect(two.asked).toEqual([["setHosts", "夜跑", [data.GUEST]]]);
});

test("the places: the usual ones with how often used, those hosts wrote offered, each found on a map or copied", async () => {
  const copied: string[] = [];
  const { box, asked, said } = await page(at("places"), {
    actions: { addPlace: async () => true, removePlace: async () => true },
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
    },
  });
  expect(texts(box, ".cu-pad b")).toEqual(["一楼客厅", "屋顶"]);
  expect(texts(box, ".cu-pad .m")).toEqual(["已使用 3 次", "已使用 3 次"]);
  const offered = $(box, ".cu-card:not(.cu-flush)");
  expect($(offered, "h3").textContent).toBe("发起人填写过的地点");
  expect(texts(offered, "li b")).toEqual(["咖啡馆", "https://meet.example/talk", "广场"]);
  expect(texts(offered, "li:nth-child(2) button")).toEqual(["添加"]);
  await act(async () => $(offered, "li:first-child button:last-child").click());
  await settle();
  expect(asked).toEqual([["addPlace", "咖啡馆"]]);
  await act(async () => $(box, '[aria-label="移除「屋顶」"]').click());
  await settle();
  expect(asked.at(-1)).toEqual(["removePlace", "屋顶"]);

  await press($(box, ".cu-pad li:first-child"), "地图");
  expect($(sheet(), ".ui-sheet-title").textContent).toBe("一楼客厅");
  expect([...sheet().querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
    "https://www.openstreetmap.org/search?query=%E4%B8%80%E6%A5%BC%E5%AE%A2%E5%8E%85",
    "https://www.google.com/maps/search/?api=1&query=%E4%B8%80%E6%A5%BC%E5%AE%A2%E5%8E%85",
  ]);
  await press(sheet(), "复制地点");
  expect(copied).toEqual(["一楼客厅"]);
  expect(said).toEqual(["已复制"]);
});

test("a place is added from the field", async () => {
  const { box, asked } = await page(at("places"), { actions: { addPlace: async () => true } });
  const field = $<HTMLInputElement>(box, ".cu-add input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "  天台 ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => $(box, ".cu-add button").click());
  await settle();
  expect(asked).toEqual([["addPlace", "天台"]]);
});

test("the drawer copies the event's public address, and its cover is the file the city keeps, shown by the address useFile gives", async () => {
  const copied: string[] = [];
  const asked: string[][] = [];
  const { box, said } = await page(at("calendar", data.MARKET.id), {
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      publicUrl: (path) => `https://city.example${path}`,
    },
    useFile: (cid, type) => {
      asked.push([cid, type]);
      return "blob:cover";
    },
  });
  expect($(box, "img.cu-cover").getAttribute("src")).toBe("blob:cover");
  expect(asked[0]).toEqual(["bafkreicover", "image/jpeg"]);
  await press($(box, ".cu-dbar"), "复制链接");
  expect(copied).toEqual([`https://city.example/events/${slug(data.MARKET)}`]);
  expect(said).toEqual(["已复制"]);
  const href = $(box, ".cu-dbar a.cu-b").getAttribute("href") ?? "";
  expect(href.slice(0, href.indexOf("?"))).toBe(`/events/${slug(data.MARKET)}`);
  expect(readSafeFrom(href.slice(href.indexOf("?")), "/events")).toBe(`/curate/${at("calendar", slug(data.MARKET))}`);
});

test("the search finds by title, place and host's name, across the inbox's pages", async () => {
  const { box } = await page(at("inbox"));
  const field = $<HTMLInputElement>(box, ".cu-find input");
  const type = async (q: string): Promise<void> => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, q);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await type("咖啡");
  expect(texts(box, ".cu-rows .cu-what b")).toEqual(["夜跑", "旧茶会"]);
  await type("安娜");
  expect(texts(box, ".cu-rows .cu-what b")).toEqual(["读书会"]);
  await type("没有这种");
  expect($(box, ".cu-empty").textContent).toBe("未找到相关的活动");
});

test("the fills: on an event's role bar its review in place for a reviewer only, on the events home how many wait, on 大使馆's today how many wait", async () => {
  const base = { me: data.ME, events: data.EVENTS, city: data.CITY_OF, office: "curator" as const, now: data.AT };
  const banner = (e: CurateEvent, over: Partial<Setting> = {}) => fill("banner", e.id, { ...base, ...over });
  const from = (e: CurateEvent): string => new URLSearchParams({ from: `/events/${e.id}` }).toString();
  const wait = await banner(data.READING);
  expect($(wait.box, ".cu-ban-v").textContent).toBe("待策展审核");
  expect([...wait.box.querySelectorAll(".cu-ban-acts :is(a, button)")].map((x) => [x.textContent, x.getAttribute("href")])).toEqual([
    ["驳回", null],
    ["通过", null],
    ["在策展中打开", `/curate/${at("inbox", slug(data.READING))}?${from(data.READING)}`],
  ]);
  const back = await banner(data.JOG);
  expect([$(back.box, ".cu-ban-v").textContent, $(back.box, ".cu-ban-why").textContent]).toEqual(["已驳回", "和晚餐撞了"]);
  expect(back.box.querySelectorAll("button")).toHaveLength(0);
  expect($(back.box, ".cu-ban-open").getAttribute("href")).toBe(`/curate/${at("returned", slug(data.JOG))}?${from(data.JOG)}`);
  expect($((await banner(data.MARKET)).box, ".cu-ban-v").textContent).toBe("已通过");
  expect((await banner(data.DINNER)).box.innerHTML).toBe("");
  expect((await banner(data.READING, { office: "" })).box.innerHTML).toBe("");
  expect((await banner(data.GONE)).box.innerHTML).toBe("");
  expect((await banner(data.SECRET)).box.innerHTML).toBe("");
  const cancelled = await fill("banner", data.READING.id, base, { phase: "cancelled" });
  expect(cancelled.box.querySelectorAll("button")).toHaveLength(0);
  const drawer = await fill("banner", data.READING.id, base, { surface: "drawer" });
  expect($(drawer.box, ".cu-ban").hasAttribute("data-compact")).toBe(true);

  const duty = await fill("duty", data.CITY, base);
  expect($(duty.box, "a.cu-duty").textContent).toBe("3 场活动待审核");
  expect($(duty.box, "a.cu-duty").getAttribute("href")).toBe("/curate/inbox?from=%2Fevents");
  expect((await fill("duty", data.CITY, { ...base, office: "" })).box.innerHTML).toBe("");

  const today = await fill("today", data.CITY, base);
  expect($(today.box, ".cu-today b").textContent).toBe("3 场活动待审核");
  expect($(today.box, ".cu-today a").getAttribute("href")).toBe("/curate/inbox");
  expect((await fill("today", "did:zu:elsewhere", base)).box.innerHTML).toBe("");
});

test("on the role bar a reviewer approves in place, and declines only with a reason written in a sheet that Escape closes", async () => {
  const outcomes: { ok: true; data: undefined }[] = [];
  const base: Setting = {
    me: data.ME,
    events: data.EVENTS,
    city: data.CITY_OF,
    office: "curator",
    now: data.AT,
    actions: {
      reviewEvent: async () => {
        const out = { ok: true as const, data: undefined };
        outcomes.push(out);
        return out;
      },
    },
  };
  const key = { city: data.CITY, event: data.READING.id };
  const shown = await fill("banner", data.READING.id, base);
  const button = (text: string): HTMLElement => {
    const found = [...document.querySelectorAll("button")].find((b) => b.textContent === text);
    if (!found) throw new Error(`no button says ${text}`);
    return found;
  };
  await act(async () => button("通过").click());
  expect(shown.asked).toEqual([["reviewEvent", { key, decision: "approve" }]]);
  expect(shown.said).toEqual(["已通过"]);

  await act(async () => button("驳回").click());
  const area = $<HTMLTextAreaElement>(document, ".ui-sheet .ui-field textarea");
  expect(area.required).toBe(true);
  expect(area.labels?.[0]?.textContent).toBe("驳回理由");
  expect($(document, ".ui-sheet").classList.contains("cu-sheet")).toBe(true);
  expect(button("确认驳回").hasAttribute("disabled")).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "和市集撞了");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("确认驳回").click());
  expect(shown.asked.at(-1)).toEqual(["reviewEvent", { key, decision: "decline", reason: "和市集撞了" }]);
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());

  await act(async () => button("驳回").click());
  await act(async () => {
    document.querySelector(".ui-sheet")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());
  expect(outcomes).toHaveLength(2);
});

test("on the role bar a write that fails says so, gives the buttons back and keeps the reason written in the sheet", async () => {
  const shown = await fill("banner", data.READING.id, {
    me: data.ME,
    events: data.EVENTS,
    city: data.CITY_OF,
    office: "curator",
    now: data.AT,
    actions: {
      reviewEvent: async () => {
        throw new Error("store down");
      },
    },
  });
  const button = (text: string): HTMLButtonElement => {
    const found = [...document.querySelectorAll("button")].find((b) => b.textContent === text);
    if (!found) throw new Error(`no button says ${text}`);
    return found;
  };
  await act(async () => button("通过").click());
  expect(shown.said).toEqual(["!没有保存，请再试一次"]);
  expect(button("通过").disabled).toBe(false);
  expect(button("驳回").disabled).toBe(false);

  await act(async () => button("驳回").click());
  const area = $<HTMLTextAreaElement>(document, ".ui-sheet textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "和市集撞了");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("确认驳回").click());
  expect(shown.asked).toHaveLength(2);
  expect($(document, ".ui-sheet").textContent).toContain("没有保存，请再试一次");
  expect($<HTMLTextAreaElement>(document, ".ui-sheet textarea").value).toBe("和市集撞了");
  expect(button("确认驳回").disabled).toBe(false);
});
