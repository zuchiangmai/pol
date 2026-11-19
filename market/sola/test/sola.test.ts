import { start } from "@pol/app-kit/testing";
import { NOT_IN_OFFICE, type SolaBoard } from "@pol/app-kit/views/sola";
import type { View, ViewElement } from "@pol/device";
import { expect, test } from "vitest";
import * as sola from "../src/index.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
type Device = ReturnType<typeof start>;

const event = (key: string, title: string, start: number) => ({
  type: "ev/event",
  key,
  to: CITY,
  body: { title, start, end: start + 3_600_000, place: "", about: "" },
});

// The test device presses and types but cannot flip a checkbox: find the n-th toggle that says `label` in the drawn page.
async function flip(device: Device, label: string, checked: boolean, nth = 0): Promise<void> {
  const walk = (view: View): ViewElement[] => {
    if (view === null || typeof view !== "object") return [];
    if (Array.isArray(view)) return view.flatMap(walk);
    const element = view as ViewElement;
    return [element, ...element.children.flatMap(walk)];
  };
  const toggles = walk(await device.open()).filter(
    (e) => e.props.class === "k-toggle" && e.children.some((c) => walk(c).some((x) => x.children.includes(label))),
  );
  const box = toggles[nth]?.children.flatMap(walk).find((e) => e.props.onToggle);
  if (!box) throw new Error(`no toggle says "${label}"`);
  box.props.onToggle?.(checked);
  await device.text();
}

// Whether each row's 发送 switch is on, in the drawn page.
async function sent(device: Device): Promise<boolean[]> {
  const walk = (view: View): ViewElement[] => {
    if (view === null || typeof view !== "object") return [];
    if (Array.isArray(view)) return view.flatMap(walk);
    const element = view as ViewElement;
    return [element, ...element.children.flatMap(walk)];
  };
  return walk(await device.open())
    .filter((e) => e.props.class?.split(" ").includes("k-row"))
    .flatMap((row) => row.children.flatMap(walk).filter((e) => e.props.onToggle))
    .map((box) => box.props.checked === true);
}

test("a coordinator saves the connection and picks an upcoming event to send", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("past", "上周的课", NOW - 7 * 86_400_000));
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  device.seed("did:zu:mallory", event("fake", "未审活动", NOW + 86_400_000));
  await device.open();
  const first = await device.text();
  expect(first).toContain("需要本城提供「Social Layer」服务。");
  expect(first).toContain("夜谈");
  // Whether it is sent is said once, by its switch: no 不发送 tag beside it.
  expect(first).not.toContain("不发送");
  expect(first).not.toContain("上周的课");
  expect(first).not.toContain("未审活动");

  await device.fill("群组", "our-city");
  await flip(device, "开启", true);
  await device.click("保存");
  const bind = device.records("sola/bind");
  expect(bind).toHaveLength(1);
  expect(bind[0]?.header).toMatchObject({ key: "bind", to: CITY, by: "did:zu:ada" });
  expect(bind[0]?.body).toEqual({ group: "our-city", on: true });
  expect(await device.text()).toContain("已保存。");

  await flip(device, "发送", true);
  const picks = device.records("sola/pick");
  expect(picks).toHaveLength(1);
  expect(picks[0]?.header.key).toBe("did:zu:ada~talk");
  expect(picks[0]?.body).toEqual({ send: true });
  expect(await sent(device)).toEqual([true]);

  await flip(device, "发送", false);
  expect(device.records("sola/pick")[0]?.body).toEqual({ send: false });
  expect(await sent(device)).toEqual([false]);
});

test("a bind and a pick signed by a plain resident are not honoured", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  device.seed("did:zu:mallory", { type: "sola/bind", key: "bind", to: CITY, body: { group: "mallory-group", on: true } });
  device.seed("did:zu:mallory", { type: "sola/pick", key: "did:zu:ada~talk", to: CITY, body: { send: true } });
  await device.open();
  const text = await device.text();
  expect(text).not.toContain("mallory-group");
  expect(await sent(device)).toEqual([false]);
});

test("a plain resident sees one line; with no events the list says so", async () => {
  const device = start(sola, { me: "did:zu:bob", now: NOW });
  await device.open();
  const text = await device.text();
  expect(text).toContain("只有协调者和策展人能设置发送。");
  expect(text).not.toContain("保存");

  device.as("did:zu:ada", ["coordinator"]);
  expect(await device.text()).toContain("没有将要举行的活动。");
});

const boardOn = async (device: Device): Promise<SolaBoard> => {
  const board = device.allShown().find((x) => x.view === "sola")?.api as SolaBoard;
  board.load();
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return board;
};

test("the app's own page is handed a board: the group, the coming events with their zones, and the picks", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  device.seed("did:zu:ada", {
    ...event("talk", "夜谈", NOW + 86_400_000),
    body: { ...event("talk", "夜谈", NOW + 86_400_000).body, tz: "Asia/Bangkok" },
  });
  device.seed("did:zu:ada", event("walk", "散步", NOW + 2 * 86_400_000));
  const board = await boardOn(device);
  expect(board.may()).toBe(true);
  expect(board.served()).toBe(false);
  expect(board.read()).toEqual({
    group: "",
    on: false,
    events: [
      { id: "did:zu:ada~talk", title: "夜谈", start: NOW + 86_400_000, tz: "Asia/Bangkok", send: false },
      { id: "did:zu:ada~walk", title: "散步", start: NOW + 2 * 86_400_000, tz: "", send: false },
    ],
  });

  await board.save("  our-city ", true);
  await board.pick("did:zu:ada~talk", true);
  expect(device.records("sola/bind")[0]?.body).toEqual({ group: "our-city", on: true });
  expect(board.read()?.group).toBe("our-city");
  expect(board.read()?.on).toBe(true);
  expect(board.read()?.events.map((e) => e.send)).toEqual([true, false]);

  // Out of office: nothing to read, and a change is refused where it is made.
  device.as("did:zu:bob");
  expect(board.may()).toBe(false);
  expect(board.read()).toBeNull();
  await expect(board.save("theirs", true)).rejects.toThrow(NOT_IN_OFFICE);
  await expect(board.pick("did:zu:ada~talk", false)).rejects.toThrow(NOT_IN_OFFICE);
  expect(device.records("sola/bind")).toHaveLength(1);
});
