// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act, type FunctionComponent } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SolaBoardRead, SolaStatus } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const { answered, draw, faceOf, settle, unmount } = await import("./screens/draw.tsx");
const { EmbassyChannels } = await import("../src/client/embassy.tsx");
const { SolaPage } = await import("../src/client/page.tsx");
const { PlaceVenue, ReviewRows, RowTag, TodayRows } = await import("../src/client/parts.tsx");
const { EventOut, EventPromote } = await import("../src/client/promote.tsx");
const { Section } = await import("../src/client/section.tsx");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  vi.stubGlobal("fetch", vi.fn(answered));
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const C = <P,>(c: FunctionComponent<P>): FunctionComponent<never> => c as unknown as FunctionComponent<never>;
const press = async (box: ParentNode, selector: string, text: string): Promise<void> => {
  const hit = [...box.querySelectorAll<HTMLElement>(selector)].find((x) => x.textContent === text);
  if (!hit) throw new Error(`nothing ${selector} says ${text}`);
  await act(async () => hit.click());
  await settle();
};
const texts = (box: ParentNode, selector: string): string[] => [...box.querySelectorAll(selector)].map((x) => x.textContent ?? "");
const SENT: SolaStatus = {
  ...data.STATUS,
  events: { [data.TALK]: { state: "sent", id: "6", url: "https://sola.day/event/detail/6", at: data.NOW - 60_000 } },
};
const WALLET_STATUS: SolaStatus = {
  ...data.STATUS,
  account: { id: "9", name: "pol-7e5f4552", address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf" },
};

test("大使馆 manages machine account and group binding while 策展 manages posting rules, venues, subscriptions, host accounts, and event operations", async () => {
  const asked: unknown[][] = [];
  const row = await draw(C(RowTag), faceOf(), { sub: data.PAST });
  expect(row.querySelector(".sl-tag")?.textContent).toBe("已发送");
  await unmount();

  const curatePane = await draw(C(Section), faceOf({ spaces: [{ id: "sp-1", name: "Hall A" }] }, undefined, asked), {
    sub: "sola",
    place: "pane",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
    item: "",
  });
  expect(curatePane.querySelector(".cu-head h2")?.textContent).toBe("Social Layer");
  expect(curatePane.querySelector(".sl-head a")?.getAttribute("href")).toBe("/embassy/channels");
  await press(curatePane, ".sl-policy button", "逐场选择");
  expect(asked).toContainEqual(["setRule", data.CITY, { policy: "pick" }]);
  expect(texts(curatePane, ".cu-rows b")).toContain("Hall A");
  expect(texts(curatePane, ".cu-rows .sl-st")).toEqual(["发送失败", "排队中", "已发送"]);
  await unmount();

  const embassy = await draw(
    C(EmbassyChannels),
    faceOf({ status: WALLET_STATUS, spaces: [{ id: "sp-1", name: "Hall A" }] }, undefined, asked),
    {
      sub: data.CITY.id,
      city: data.CITY.id,
      base: "/embassy",
    },
  );
  expect(embassy.querySelector('[data-sola-embassy="account"] .sl-em-link')?.textContent).toBe("@pol-7e5f4552");
  expect(embassy.querySelector('[data-sola-embassy="account"] .cu-tag.ok')?.textContent).toBe("自动续签中");
  expect(embassy.querySelector(".sl-policy, [data-sola-embassy='rules'], [data-sola-embassy='follows']")).toBeNull();
});

test("not connected: 大使馆 generates a dedicated SIWE machine account in one click and opens the group picker", async () => {
  const asked: unknown[][] = [];
  const curateUnbound = await draw(C(Section), faceOf({ bound: false, follows: [], status: null }, undefined, asked), {
    sub: "sola",
    place: "pane",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
    item: "",
  });
  expect(curateUnbound.querySelector(".sl-empty .cu-quiet")?.textContent).toBe("尚未连接 Social Layer");
  expect(curateUnbound.querySelector(".sl-empty a")?.getAttribute("href")).toBe("/embassy/channels");
  await unmount();

  const embassy = await draw(C(EmbassyChannels), faceOf({ bound: false, status: null }, undefined, asked), {
    sub: data.CITY.id,
    city: data.CITY.id,
    base: "/embassy",
  });
  await press(embassy, "[data-sola-wallet]", "生成机器账号");
  expect(asked).toEqual([["connectWallet", data.CITY]]);
  expect(document.querySelector(".ui-sheet-title")?.textContent).toBe("发送至的组");
});

test("the nav entry of 策展's section counts what failed; 大使馆's today links broken sign-in to /embassy/channels", async () => {
  const broken: SolaStatus = { ...data.STATUS, broken: true, events: { a: { state: "failed" }, b: { state: "failed" } } };
  const nav = await draw(C(Section), faceOf({ status: broken }), {
    sub: "",
    place: "nav",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
  });
  expect(nav.querySelector("a")?.getAttribute("href")).toBe(`/curate/${data.CITY.id}/sola`);
  expect(nav.querySelector(".cu-badge")?.textContent).toBe("3");
  expect(nav.querySelectorAll("svg").length).toBe(1);
  await unmount();
  const more = await draw(C(Section), faceOf({ status: broken }), {
    sub: "more",
    place: "nav",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
  });
  expect(more.querySelectorAll("svg").length).toBe(2);
  await unmount();
  const today = await draw(C(TodayRows), faceOf({ status: broken }), { sub: data.CITY.id });
  expect(today.querySelector(".cu-today b")?.textContent).toBe("Social Layer 连接已断开");
  expect(today.querySelector(".cu-today a")?.getAttribute("href")).toBe("/embassy/channels");
});

test("a part given a city the app did not read draws nothing", async () => {
  const today = await draw(C(TodayRows), faceOf(), { sub: "did:zu:elsewhere" });
  expect(today.innerHTML).toBe("");
});

const BOARD: SolaBoardRead = {
  group: "our-city",
  on: true,
  events: [{ id: data.TALK, title: "夜谈", start: Date.UTC(2026, 10, 19, 11), tz: "Pacific/Kiritimati", send: true }],
};

test("the app's own page: the group and its switch, each event's time in its own zone, sent by its switch alone", async () => {
  const asked: unknown[][] = [];
  let barTitle = "";
  const box = await draw(C(SolaPage), faceOf({}, { may: true, served: false, read: BOARD }, asked), {
    renderFactorySlot: (name: string, owner: { readonly title?: string }) => {
      if (name === "city.bar") barTitle = owner.title ?? "";
      return null;
    },
  });
  expect(barTitle).toBe("Social Layer");
  expect(box.querySelector(".sl-top h1")).toBeNull();
  expect(box.querySelector(".sl-city")?.textContent).toBe("测试城");
  expect((box.querySelector(".sl-field input") as HTMLInputElement).value).toBe("our-city");
  expect(box.querySelector('.sl-line [role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  expect(texts(box, ".sl-ev-t span")[0]).toMatch(/ 1:00 \(GMT\+14:00\)$/);
  expect(box.querySelector(".sl-events .sl-quiet")?.textContent).toBe("此服务器未启用 Social Layer 发件箱");
  await act(async () => (box.querySelector('.sl-ev [role="switch"]') as HTMLElement).click());
  await settle();
  expect(asked).toContainEqual(["choose", data.TALK, false]);
});

test("the page saves the group and says a refusal; someone out of office reads one line", async () => {
  const face = faceOf({}, { may: true, served: true, read: BOARD });
  const tried: unknown[] = [];
  const refusing = {
    ...face,
    save: async (group: string, on: boolean) => {
      tried.push([group, on]);
      throw new Error("仅协调者和策展人可设置发送");
    },
  };
  const box = await draw(C(SolaPage), refusing, {});
  await act(async () => box.querySelector(".sl-bind")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await settle();
  expect(tried).toEqual([["our-city", true]]);
  expect(box.querySelector(".sl-bind .say.bad")?.textContent).toBe("仅协调者和策展人可设置发送");
  await unmount();
  const out = await draw(C(SolaPage), faceOf({}, { may: false, served: true, read: null }), {});
  expect(out.querySelector(".sl-main .ui-empty-title")?.textContent).toBe("仅协调者和策展人可设置发送");
  expect(out.querySelector(".sl-main .ui-empty-acts button")?.textContent).toBe("返回桌面");
  expect(out.querySelector("form")).toBeNull();
});

test("the page's words wrap: no style cuts an event's title with an ellipsis", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/sola.css"), "utf8");
  const page = css.slice(css.indexOf(".sl-frame"));
  expect(page.slice(0, page.indexOf(".sl-cu-head"))).not.toMatch(/text-overflow:\s*ellipsis|line-clamp|nowrap/);
});

test("in a closed city the page, 策展, and 大使馆 show standing state and nothing that changes settings; reopened, controls return", async () => {
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: data.NOW });
  const useCity = hookOf(city);
  const failed: SolaStatus = { ...data.STATUS, broken: true, events: { [data.WALK]: { state: "failed", at: data.NOW } } };

  const page = await draw(C(SolaPage), faceOf({}, { may: true, served: true, read: BOARD }), { useCity });
  expect(page.querySelector('.sl-bind input, .sl-bind button, [role="switch"]')).toBeNull();
  expect(page.querySelector(".sl-group-name")?.textContent).toBe("our-city");
  expect(page.querySelector(".sl-closed")?.textContent).toBe("这座城已关闭，不能再更改发送设置。");
  expect(texts(page, ".sl-ev-t b")).toEqual(["夜谈"]);

  const out = await draw(C(EventOut), faceOf({ status: SENT }), { sub: data.TALK, useCity });
  expect(out.querySelector(".sl-also")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
  const row = await draw(C(EventPromote), faceOf({ status: failed }), { sub: data.WALK, surface: "prepare", useCity });
  expect(row.querySelector(".sl-state .sl-tag")?.textContent).toBe("发送失败");
  expect(row.querySelector(".sl-acts button")).toBeNull();
  const own = await draw(C(EventPromote), faceOf(), { sub: data.TALK, surface: "prepare", useCity });
  expect(own.querySelector('[role="switch"]')?.hasAttribute("disabled")).toBe(true);
  const review = await draw(C(ReviewRows), faceOf({ picks: { venue: "v8", kind: "talk" } }), {
    sub: data.TALK,
    city: data.CITY.id,
    useCity,
  });
  expect(review.querySelector('[role="switch"], select, button')).toBeNull();
  expect(review.querySelector(".sl-dl dd")?.textContent).toContain("Social Layer · Our City");
  expect(review.querySelector(".cu-to")?.textContent).toBe("这座城已关闭，不能再更改发送设置。");
  const place = await draw(C(PlaceVenue), faceOf(), { sub: "Hall A", city: data.CITY.id, useCity });
  expect(place.querySelector("select")).toBeNull();

  const pane = await draw(C(Section), faceOf({ status: failed }), {
    sub: "sola",
    place: "pane",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
    item: "",
    useCity,
  });
  expect(pane.querySelector(".sl-head button, .sl-head select")).toBeNull();
  expect(texts(pane, ".cu-rows .sl-st")).toContain("发送失败");
  expect(texts(pane, ".cu-rows button")).not.toContain("重试");
  await press(pane, '[role="tab"]', "收入");
  expect(texts(pane, ".sl-pull h3 button")).toEqual([]);
  expect(pane.querySelector(".sl-from")?.textContent).toBe("这座城已关闭，不能再收入活动。");
  await press(pane, '[role="tab"]', "发起人账号");
  expect(pane.querySelector(".sl-accts button")).toBeNull();

  const embassy = await draw(C(EmbassyChannels), faceOf({ status: failed }), {
    sub: data.CITY.id,
    city: data.CITY.id,
    base: "/embassy",
    useCity,
  });
  expect(embassy.querySelector("[data-sola-wallet], [data-sola-regroup], [data-sola-unbind]")).toBeNull();

  const today = await draw(C(TodayRows), faceOf({ status: failed }), { sub: data.CITY.id, useCity });
  expect(texts(today, ".cu-today b")).toEqual(["1 场未发送至 Social Layer"]);

  act(() => city.set(open));
  await settle();
  expect(page.querySelector(".sl-bind input")).not.toBeNull();
  expect(review.querySelector('[role="switch"]')).not.toBeNull();
  expect(row.querySelector(".sl-acts button")?.textContent).toBe("立即重试");
  expect(own.querySelector('[role="switch"]')?.hasAttribute("disabled")).toBe(false);
  expect(pane.querySelector(".sl-head .sl-policy")).not.toBeNull();
  expect(pane.querySelector(".sl-accts button")).not.toBeNull();
  expect(embassy.querySelector("[data-sola-regroup]")).not.toBeNull();
  expect(texts(today, ".cu-today b")).toEqual(["Social Layer 连接已断开"]);
});

test("the public link to Social Layer is drawn only for an https address, whatever a reviewer wrote", async () => {
  for (const url of ["not a URL", "javascript:alert(1)", "http://sola.day/event/detail/6", "//evil.example/x"]) {
    const status: SolaStatus = { ...SENT, events: { [data.TALK]: { state: "sent", id: "6", url, at: data.NOW - 60_000 } } };
    const out = await draw(C(EventOut), faceOf({ status }), { sub: data.TALK });
    expect(out.querySelector(".sl-also")).toBeNull();
    await unmount();
  }
  const out = await draw(C(EventOut), faceOf({ status: SENT }), { sub: data.TALK });
  expect(out.querySelector(".sl-also")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
});
