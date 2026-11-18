import { start } from "@pol/app-kit/testing";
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

test("a coordinator saves the connection and picks an upcoming event to send", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("past", "上周的课", NOW - 7 * 86_400_000));
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  device.seed("did:zu:mallory", event("fake", "未审活动", NOW + 86_400_000));
  await device.open();
  const first = await device.text();
  expect(first).toContain("需要本城提供「Social Layer」服务。");
  expect(first).toContain("夜谈");
  expect(first).toContain("不发送");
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
  const picked = await device.text();
  expect(picked).toContain("等待发送");
  expect(picked).not.toContain("已发送");

  await flip(device, "发送", false);
  expect(device.records("sola/pick")[0]?.body).toEqual({ send: false });
  expect(await device.text()).not.toContain("等待发送");
});

test("a bind and a pick signed by a plain resident are not honoured", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  device.seed("did:zu:mallory", { type: "sola/bind", key: "bind", to: CITY, body: { group: "mallory-group", on: true } });
  device.seed("did:zu:mallory", { type: "sola/pick", key: "did:zu:ada~talk", to: CITY, body: { send: true } });
  await device.open();
  const text = await device.text();
  expect(text).not.toContain("mallory-group");
  expect(text).toContain("不发送");
  expect(text).not.toContain("等待发送");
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
