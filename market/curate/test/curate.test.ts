import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as curate from "../src/index.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const event = (title: string, start: number) => ({
  type: "ev/event",
  key: title,
  to: CITY,
  body: { title, start, end: start + 2 * HOUR, place: "一楼客厅", about: "带上杯子。" },
});

test("a curator declines an event with a reason, then lets it through", async () => {
  const device = start(curate, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  device.seed("did:zu:bob", event("读书会", NOW + 24 * HOUR));
  await device.open();
  const pending = await device.text();
  expect(pending).toContain("读书会");
  expect(pending).toContain("11月19日 周四 12:00–14:00 · 一楼客厅");

  await device.click("退回");
  await device.fill("理由", "和晚餐撞了");
  await device.click("确认退回");
  expect(device.records("ev/review").map((r) => [r.header.key, r.header.to, r.body])).toEqual([
    ["did:zu:bob~读书会", CITY, { ok: false, why: "和晚餐撞了" }],
  ]);
  expect(await device.text()).toContain("没有待审的活动。");

  await device.click("已退回");
  expect(await device.text()).toContain("退回理由：和晚餐撞了");
  await device.click("通过");
  expect(device.records("ev/review").map((r) => r.body)).toEqual([{ ok: true }]);
  expect(await device.text()).toContain("没有退回的活动。");

  await device.click("日历");
  expect(await device.text()).toContain("读书会");
  await device.click("退回");
  await device.click("确认退回");
  expect(device.records("ev/review").map((r) => r.body)).toEqual([{ ok: false }]);
});

test("the calendar lists upcoming events first", async () => {
  const device = start(curate, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("昨天的", NOW - 24 * HOUR));
  device.seed("did:zu:ada", event("后天的", NOW + 48 * HOUR));
  device.seed("did:zu:ada", event("明天的", NOW + 24 * HOUR));
  await device.open();
  await device.click("日历");
  const text = await device.text();
  expect(text.indexOf("明天的")).toBeLessThan(text.indexOf("后天的"));
  expect(text.indexOf("后天的")).toBeLessThan(text.indexOf("昨天的"));
});

test("a curator adds and removes usual places", async () => {
  const device = start(curate, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  await device.open();
  await device.click("地点");
  expect(device.path()).toBe("places");
  expect(await device.text()).toContain("还没有常用地点。");
  await device.fill("新地点", "屋顶");
  await device.click("添加");
  device.tick(1000);
  await device.fill("新地点", "一楼客厅");
  await device.click("添加");
  const kept = device.records("ev/places");
  expect(kept).toHaveLength(1);
  expect(kept[0]?.header.key).toBe("list");
  expect(kept[0]?.body).toEqual({ places: ["屋顶", "一楼客厅"] });

  device.tick(1000);
  await device.click("移除");
  expect(device.records("ev/places")[0]?.body).toEqual({ places: ["屋顶"] });
  expect(await device.text()).not.toContain("一楼客厅");
});

test("a review and a place list signed without the office are not honoured", async () => {
  const device = start(curate, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  device.seed("did:zu:bob", event("读书会", NOW + 24 * HOUR));
  device.seed("did:zu:mallory", { type: "ev/review", key: "did:zu:bob~读书会", to: CITY, body: { ok: true } });
  device.seed("did:zu:mallory", { type: "ev/places", key: "list", to: CITY, body: { places: ["假地点"] } });
  await device.open();
  expect(await device.text()).toContain("读书会");
  await device.click("日历");
  expect(await device.text()).toContain("日历上还没有活动。");
  await device.open("places");
  expect(await device.text()).not.toContain("假地点");
});

test("someone without the office sees one line", async () => {
  const device = start(curate, { me: "did:zu:bob", now: NOW });
  device.seed("did:zu:carol", event("读书会", NOW + 24 * HOUR));
  await device.open();
  const text = await device.text();
  expect(text).toContain("只有策展人和协调者能用。");
  expect(text).not.toContain("读书会");
  expect(text).not.toContain("通过");
});
