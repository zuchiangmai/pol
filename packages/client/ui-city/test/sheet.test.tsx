// @vitest-environment happy-dom
//
// The city's sheet (client/sheet.tsx), given the model's sources over a
// made-up device and pressed as a person would: this city first with how the
// person stands in it and what it says it is, the other cities (a dot where
// something is new; × only for one merely visited), a visitor's 申请加入
// (signed at once and pressed once, why it could not be signed, then 待准入's
// sentence in its place; with no way to the city it says 要联网 and cannot be
// pressed), a city found by its name as it is typed (this one marked as the
// current one), 前往 by an address or a name, and 确定.

import { cell } from "@pol/app-kit";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CitySheetView } from "../src/client/sheet.tsx";
import type { CitySheetUi } from "../src/model.ts";
import type { CityState } from "../src/state.ts";
import { type Device, device, draw, modelOf, sheetProps } from "./rig.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const offs: Array<() => void> = [];
afterEach(() => {
  for (const off of offs.splice(0)) off();
  document.body.replaceChildren();
});

async function open(
  over: Partial<Device> = {},
  link: "up" | "down" = "up",
): Promise<{ m: CityState; d: Device; typed: ReturnType<typeof cell<CitySheetUi>> }> {
  const d = device(over);
  const m = modelOf(d);
  const typed = cell<CitySheetUi>({ typed: "" });
  const { off } = await draw(<CitySheetView {...sheetProps(m, typed, link)} />);
  offs.push(() => {
    off();
    m.dispose();
  });
  await act(async () => m.open());
  return { m, d, typed };
}

const sheet = (): HTMLElement => document.querySelector(".ui-sheet") as HTMLElement;
const buttons = (): HTMLButtonElement[] => [...sheet().querySelectorAll<HTMLButtonElement>(".city-sheet-ok")];
const join = (): HTMLButtonElement | undefined => buttons().find((b) => b.textContent?.startsWith("申请加入"));
const rows = (): string[] => [...sheet().querySelectorAll(".city-sheet-cities > .city-list > li")].map((li) => li.textContent ?? "");
const press = (el: Element | null | undefined): Promise<void> => act(async () => (el as HTMLElement).click());

/** Types `text` in the sheet's field as a person would. */
async function type(text: string): Promise<void> {
  const field = sheet().querySelector(".city-add input") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = (): Promise<void> =>
  act(
    async () =>
      void (sheet().querySelector(".city-add") as HTMLFormElement).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
const wrong = (): HTMLElement => sheet().querySelector(".city-add-wrong") as HTMLElement;

test("the sheet lists this city with how the person stands in it and what it says it is, the others, and a visitor's 申请加入", async () => {
  const { d } = await open();
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("城");
  // With the city in reach and nothing waiting, the sheet says nothing about the link.
  expect(sheet().querySelector(".city-sheet-note")).toBeNull();
  expect(rows()).toEqual(["测试城参观✓", "清迈居民", "大理参观×"]);
  // Something new in 清迈: a dot. One the person lives in has no ×.
  expect(
    [...sheet().querySelectorAll(".city-list > li")].map((li) => [
      li.querySelector(".city-fresh") !== null,
      li.querySelector(".city-drop") !== null,
    ]),
  ).toEqual([
    [false, false],
    [true, false],
    [false, true],
  ]);
  // A visitor's one main action is asking to join; 确定 is then the plain one.
  expect(buttons().map((b) => [b.textContent, b.classList.contains("plain")])).toEqual([
    ["申请加入", false],
    ["确定", true],
  ]);
  await press(join());
  await press(sheet().querySelectorAll("button.city-pick")[1]);
  await press(sheet().querySelector(".city-drop"));
  expect(d.did).toEqual(["apply", "show did:zu:chiangmaichiangmaichiang", "forget did:zu:dalidalidalidalidalidalida"]);
});

test("a closed city is the last row: its mark grey, the day it closed, 已关闭, no dot, and no × where the person lived (zumind 0184)", async () => {
  const { d } = await open({ places: [...data.PLACES, { ...data.CLOSED_PLACE, fresh: true }] });
  expect(rows()).toEqual(["测试城参观✓", "清迈居民", "大理参观×", "海边村2026年11月20日关闭已关闭"]);
  const row = sheet().querySelectorAll(".city-list > li")[3] as HTMLElement;
  expect(row.querySelector(".city-pick")?.classList.contains("city-closed")).toBe(true);
  expect(row.querySelector(".city-role-closed")?.textContent).toBe("已关闭");
  expect(row.querySelector(".city-fresh")).toBeNull();
  expect(row.querySelector(".city-drop")).toBeNull();
  // It is still opened, to be viewed.
  await press(row.querySelector("button.city-pick"));
  expect(d.did).toEqual(["show did:zu:seasideseasideseasidesea"]);
});

test("pressing the current city closes the sheet, and submitting an empty search focuses the field without asking the index", async () => {
  const { m, d } = await open();
  const field = sheet().querySelector(".city-add input") as HTMLInputElement;
  await submit();
  expect(document.activeElement).toBe(field);
  expect(d.did).toEqual([]);
  await press(sheet().querySelector("button.city-pick.on"));
  expect(m.sources.sheet.getSnapshot().open).toBe(false);
});

test("a coordinator here has no 申请加入, and 确定 closes the sheet", async () => {
  const { m } = await open({ view: { me: data.ME, loaded: true, resident: true, roles: ["coordinator"] } });
  expect(buttons().map((b) => b.textContent)).toEqual(["确定"]);
  expect(rows()[0]).toBe("测试城协调者✓");
  await press(buttons()[0]);
  expect(m.sources.sheet.getSnapshot().open).toBe(false);
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());
});

test("a visitor's 申请加入 is pressed once while it is signed; one that cannot be signed says why; then the join waits, in place of the button", async () => {
  let settle: { done(): void; fail(err: Error): void } | undefined;
  const { d, m } = await open({
    apply: () =>
      new Promise<void>((resolve, reject) => {
        settle = { done: resolve, fail: reject };
      }),
  });
  await press(join());
  expect(join()?.disabled).toBe(true);
  await act(async () => settle?.fail(new Error("无法连接到本城。这一步需要联网。")));
  await vi.waitFor(() => expect(sheet().querySelector(".ui-sheet-error")?.textContent).toBe("无法连接到本城。这一步需要联网。"));
  expect(join()?.disabled).toBe(false);
  await press(join());
  d.waits = true;
  await act(async () => settle?.done());
  await vi.waitFor(() => expect(join()).toBeUndefined());
  expect(sheet().textContent).toContain("申请已发送，等待协调者准入");
  expect(sheet().querySelector(".ui-sheet-error")).toBeNull();
  expect(rows()[0]).toBe("测试城待准入✓");
  expect(buttons().map((b) => b.textContent)).toEqual(["确定"]);
  // Opened again later: the same.
  await act(async () => m.close());
  await act(async () => m.open());
  expect(join()).toBeUndefined();
  expect(d.did).toEqual(["apply", "apply"]);
});

test("with no way to the city, 申请加入 says it needs a connection and cannot be pressed; the sheet says how old what is here is", async () => {
  const { d } = await open({ status: { ...data.DOWN, pending: 2 } }, "down");
  expect(sheet().querySelector(".city-sheet-note")?.textContent).toMatch(/^离线 · 更新于 .+ · 2 项未发送$/);
  expect([join()?.textContent, join()?.disabled]).toEqual(["申请加入 · 要联网", true]);
  await press(join());
  expect(d.did).toEqual([]);
});

test("a city is found by its name as it is typed, this city marked as the current one, and 前往 goes to the first other", async () => {
  let reachable = true;
  const { d, typed } = await open({
    view: { me: data.ME, loaded: true, resident: true, roles: [] },
    search: async (q) => (!reachable ? undefined : "zutest zuzalu 测试城".includes(q.toLowerCase()) ? data.FOUND : []),
    add: async () => true,
  });
  const field = sheet().querySelector(".city-add input") as HTMLInputElement;
  expect([field.type, field.placeholder, field.getAttribute("aria-label")]).toEqual(["search", "城的名字或网址", "城的名字或网址"]);
  const found = (): HTMLElement => sheet().querySelector(".city-found") as HTMLElement;
  expect(found().hidden).toBe(true);
  await type("zu");
  expect(typed.getSnapshot().typed).toBe("zu");
  await vi.waitFor(() => expect(found().querySelectorAll(".city-pick")).toHaveLength(2));
  expect([...found().querySelectorAll(".city-pick")].map((r) => [r.tagName, r.textContent, r.getAttribute("aria-current")])).toEqual([
    ["DIV", "测试城polis.exe.xyz✓", "true"],
    ["BUTTON", "Zuzalu ChiangMaizuchiangmai.com", null],
  ]);
  await press(found().querySelector("button.city-pick"));
  // 前往 at once, before the index was asked for what is typed: it is asked then.
  await type("zuzalu");
  await submit();
  await vi.waitFor(() => expect(d.did.filter((x) => x.startsWith("pick"))).toHaveLength(2));
  // A name no city has: no list, and 前往 says so.
  await type("nowhere");
  await vi.waitFor(() => expect(found().hidden).toBe(true));
  await submit();
  await vi.waitFor(() => expect(wrong().hidden).toBe(false));
  expect(wrong().textContent).toBe("未找到此城");
  // Typing again takes it away.
  await type("zu");
  expect(wrong().hidden).toBe(true);
  // With no way to the index (offline): no list and no word, and an address still goes to its city.
  await vi.waitFor(() => expect(found().querySelectorAll(".city-pick")).toHaveLength(2));
  reachable = false;
  await type("zut");
  await vi.waitFor(() => expect(found().hidden).toBe(true));
  expect(wrong().hidden).toBe(true);
  await type("zuchiangmai.com");
  await submit();
  await vi.waitFor(() => expect(d.did.at(-1)).toBe("add zuchiangmai.com"));
  expect(d.did).toEqual([
    "search zu",
    "pick https://zuchiangmai.com",
    "search zuzalu",
    "pick https://zuchiangmai.com",
    "search nowhere",
    "search zu",
    "search zut",
    "add zuchiangmai.com",
  ]);
});

test("an address that is no city's site says so and keeps what was typed", async () => {
  const { typed } = await open({ add: async () => false });
  await type("example.com");
  await submit();
  await vi.waitFor(() => expect(wrong().hidden).toBe(false));
  expect(wrong().textContent).toBe("这个网址不是一座城");
  expect((sheet().querySelector(".city-add input") as HTMLInputElement).value).toBe("example.com");
  expect(typed.getSnapshot().typed).toBe("example.com");
});

test("while only the person can register their identity again, 申请加入 and the note that says so ask them for the key instead", async () => {
  const { d, m } = await open({ status: data.UNREGISTERED });
  const note = sheet().querySelector("button.city-sheet-note.held") as HTMLButtonElement;
  expect(note.textContent).toBe("身份未注册 · 2 项未发送");
  await press(join());
  expect(d.did).toEqual(["need"]);
  expect(m.sources.sheet.getSnapshot().open).toBe(false);
  await act(async () => m.open());
  await press(sheet().querySelector("button.city-sheet-note.held"));
  expect(d.did).toEqual(["need", "need"]);
});

test("a signed-out visitor gets 登录 / 注册 in the city sheet, and a manual-admission city passes the optional self-introduction note (disabled offline)", async () => {
  const signedOut = await open({ view: undefined, canSignIn: true });
  const signInBtn = buttons().find((b) => b.textContent === "登录 / 注册");
  expect(signInBtn).toBeDefined();
  await press(signInBtn);
  expect(signedOut.d.did).toEqual(["signIn"]);
  expect(signedOut.m.sources.sheet.getSnapshot().open).toBe(false);

  const manual = await open({ admit: "manual" });
  const noteInput = sheet().querySelector<HTMLInputElement>("input.city-join-note") as HTMLInputElement;
  expect(noteInput.placeholder).toBe("自我介绍（选填，供协调者参考）");
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    set?.call(noteInput, "来自清迈的开发者");
    noteInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(join());
  expect(manual.d.did).toEqual(["apply 来自清迈的开发者"]);
  await act(async () => manual.m.close());

  // Offline: manual join stays disabled with · 要联网 while preserving what was typed.
  const offlineManual = await open({ admit: "manual", status: data.DOWN }, "down");
  expect([join()?.textContent, join()?.disabled]).toEqual(["申请加入 · 要联网", true]);
  await press(join());
  expect(offlineManual.d.did).toEqual([]);
});
