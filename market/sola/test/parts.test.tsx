// @vitest-environment happy-dom
//
// Social Layer's page and parts, given their sources and actions as the
// plugin hands them: they say where an event stands on Social Layer, their
// buttons reach the model's actions, a sheet opens on its button, and the
// app's own page saves the group and says a refusal.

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
const { SolaPage } = await import("../src/client/page.tsx");
const { EventOut, PlaceVenue, ReviewRows, RowTag, TodayRows } = await import("../src/client/parts.tsx");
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

test("an event not sent yet: its host sees it queued for the city's group, and 不发送 reaches the model", async () => {
  const asked: unknown[][] = [];
  const box = await draw(C(EventOut), faceOf({}, undefined, asked), { sub: data.TALK });
  expect(box.querySelector(".sl-out .ev-sec")?.textContent).toBe("同时发布于");
  expect(box.querySelector(".sl-name span")?.textContent).toBe("Our City");
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("排队中");
  expect(box.querySelector(".sl-open")).toBeNull();
  await press(box, ".sl-acts button", "不发送");
  expect(asked).toEqual([["pick", data.EVENTS[0], false]]);
});

test("an event the city sent: 已发送 with its link there; a resident who is not its host sees only the link", async () => {
  const box = await draw(C(EventOut), faceOf({ status: SENT }), { sub: data.TALK });
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("已发送");
  expect(box.querySelector(".sl-state .ev-small")?.textContent).toBe("1 分钟前");
  expect(box.querySelector(".sl-open")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
  expect(texts(box, ".sl-acts button")).toEqual(["从 Social Layer 撤回"]);
  await unmount();
  const other = await draw(C(EventOut), faceOf({ me: data.BOB, status: SENT }), { sub: data.TALK });
  expect(other.querySelector(".sl-out")).toBeNull();
  expect(other.querySelector(".sl-also")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
});

test("a send that failed says why, and 立即重试 asks the model to send it again and says so", async () => {
  const asked: unknown[][] = [];
  const said: string[] = [];
  const failed: SolaStatus = {
    ...data.STATUS,
    events: { [data.TALK]: { state: "failed", at: data.NOW - 60_000, said: "venue is closed" } },
  };
  const box = await draw(C(EventOut), faceOf({ status: failed }, undefined, asked), { sub: data.TALK }, (text) => said.push(text));
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("发送失败");
  expect(box.querySelector(".sl-state .ev-small")?.textContent).toBe("venue is closed");
  await press(box, ".sl-acts button", "立即重试");
  expect(asked).toContainEqual(["retry", data.EVENTS[0]]);
  expect(said).toEqual(["已重新提交"]);
});

test("策展's row tag and the section's list of sent events say where each stands; the policy goes to the model as a rule", async () => {
  const asked: unknown[][] = [];
  const row = await draw(C(RowTag), faceOf(), { sub: data.PAST });
  expect(row.querySelector(".sl-tag")?.textContent).toBe("已发送");
  await unmount();
  const box = await draw(C(Section), faceOf({}, undefined, asked), {
    sub: "sola",
    place: "pane",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
    item: "",
  });
  expect(box.querySelector(".cu-head h1")?.textContent).toBe("Social Layer");
  expect(box.querySelector(".sl-head b")?.textContent).toBe("Our City");
  expect(box.querySelector(".sl-head .cu-tag")?.textContent).toBe("已连接");
  // Those not over yet first, the one that failed on top; then those over.
  expect(texts(box, ".cu-rows b")).toEqual(["城墙散步", "夜谈", "上周的课"]);
  expect(texts(box, ".cu-rows .sl-st")).toEqual(["发送失败", "排队中", "已发送"]);
  await press(box, ".sl-policy button", "逐场选择");
  expect(asked).toEqual([["setRule", data.CITY, { policy: "pick" }]]);
});

test("not connected: a coordinator is offered 连接, whose sheet asks for an email and then the code", async () => {
  const asked: unknown[][] = [];
  const box = await draw(C(Section), faceOf({ bound: false, status: null }, undefined, asked), {
    sub: "sola",
    place: "pane",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
    item: "",
  });
  expect(box.querySelector(".sl-empty .cu-quiet")?.textContent).toBe("尚未连接 Social Layer");
  await press(box, ".sl-coord button", "连接");
  expect(document.querySelector(".ui-sheet-title")?.textContent).toBe("连接 Social Layer");
  // An address that is not one is said so in the sheet, and nothing is asked.
  await press(document, ".ui-sheet button", "发送验证码");
  expect(document.querySelector(".ui-sheet-error")?.textContent).toBe("邮箱格式不正确");
  expect(asked).toEqual([]);
  const input = document.querySelector(".ui-sheet input[type=email]") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, " city@example.org ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(document, ".ui-sheet button", "发送验证码");
  expect(asked).toEqual([["requestCode", data.CITY, "city@example.org"]]);
  expect(document.querySelector(".ui-sheet-title")?.textContent).toBe("验证码");
});

test("the nav entry of 策展's section counts what failed; 大使馆's today says the login broke", async () => {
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
  expect(today.querySelector(".cu-today a")?.getAttribute("href")).toBe(`/curate/${data.CITY.id}/sola`);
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
  const box = await draw(C(SolaPage), faceOf({}, { may: true, served: false, read: BOARD }, asked), {});
  expect(box.querySelector(".sl-top h1")?.textContent).toBe("Social Layer");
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
  expect(out.querySelector(".sl-main")?.textContent).toBe("仅协调者和策展人可设置发送");
  expect(out.querySelector("form")).toBeNull();
});

test("the page's words wrap: no style cuts an event's title with an ellipsis", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/sola.css"), "utf8");
  const page = css.slice(css.indexOf("Social Layer's own page"));
  expect(page).not.toMatch(/text-overflow:\s*ellipsis|line-clamp|nowrap/);
});

test("in a closed city the page and the parts show the group, the rule and where each event stands, and nothing that changes them; reopened, it is back", async () => {
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: data.NOW });
  const useCity = hookOf(city);
  const failed: SolaStatus = { ...data.STATUS, broken: true, events: { [data.WALK]: { state: "failed", at: data.NOW } } };

  // The app's own page: the group as words, the events without their switches, a sentence where the form stood.
  const page = await draw(C(SolaPage), faceOf({}, { may: true, served: true, read: BOARD }), { useCity });
  expect(page.querySelector('.sl-bind input, .sl-bind button, [role="switch"]')).toBeNull();
  expect(page.querySelector(".sl-group-name")?.textContent).toBe("our-city");
  expect(page.querySelector(".sl-closed")?.textContent).toBe("这座城已关闭，不能再更改发送设置。");
  expect(texts(page, ".sl-ev-t b")).toEqual(["夜谈"]);

  // 活动's side column: its host has no 不发送; 策展's opened event: no switch, no choosing, and the sentence.
  const out = await draw(C(EventOut), faceOf({ status: SENT }), { sub: data.TALK, useCity });
  expect(out.querySelector(".sl-acts")).toBeNull();
  expect(out.querySelector(".sl-also")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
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

  // 策展's section: the group and the rule as words, nothing to connect, change, send again or match.
  const pane = await draw(C(Section), faceOf({ status: failed }), {
    sub: "sola",
    place: "pane",
    city: data.CITY.id,
    base: `/curate/${data.CITY.id}`,
    item: "",
    useCity,
  });
  expect(pane.querySelector(".sl-head b")?.textContent).toBe("Our City");
  expect(pane.querySelector(".sl-head button, .sl-policy")).toBeNull();
  expect(texts(pane, ".sl-head .cu-to")).toEqual(["这座城已关闭，不能再更改发送设置。"]);
  expect(texts(pane, ".cu-rows .sl-st")).toContain("发送失败");
  expect(texts(pane, ".cu-rows button")).not.toContain("重试");
  await press(pane, '[role="tab"]', "收入");
  expect(texts(pane, ".cu-card h3 button")).toEqual([]);
  expect(pane.querySelector(".sl-from")?.textContent).toBe("这座城已关闭，不能再收入活动。");

  // 大使馆's today: no asking to connect again; what was not sent is still said.
  const today = await draw(C(TodayRows), faceOf({ status: failed }), { sub: data.CITY.id, useCity });
  expect(texts(today, ".cu-today b")).toEqual(["1 场未发送至 Social Layer"]);

  // Opened again: the same parts, not drawn anew, have them back.
  act(() => city.set(open));
  await settle();
  expect(page.querySelector(".sl-bind input")).not.toBeNull();
  expect(review.querySelector('[role="switch"]')).not.toBeNull();
  expect(texts(pane, ".cu-card h3 button")).toEqual(["订阅"]);
  expect(texts(today, ".cu-today b")).toEqual(["Social Layer 连接已断开"]);
});
