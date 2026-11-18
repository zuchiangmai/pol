import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";

const CITY = "did:zu:city";
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);
const body = (title: string, extra: object = {}) => ({ title, start: at(20, 19), end: at(20, 21), place: "天台", about: "", ...extra });

test("a host makes an event, signs up, checks people in, edits and cancels it", async () => {
  const device = start(events, { me: "did:zu:ada", roles: ["coordinator"] });
  await device.open();
  expect(await device.text()).toContain("近期没有活动。");

  await device.click("新建活动");
  expect(device.path()).toBe("new");
  await device.fill("标题", "读书会");
  await device.fill("开始", "2026-11-20T19:00");
  await device.fill("结束", "2026-11-20T18:00");
  await device.fill("地点", "天台");
  await device.fill("介绍", "带一本书。");
  expect(await device.text()).toContain("结束要晚于开始。");
  await expect(device.click("发布")).rejects.toThrow();
  await device.fill("结束", "2026-11-20T21:00");
  await device.click("发布");

  const [event] = device.records("ev/event");
  expect(event?.body).toEqual({ title: "读书会", start: at(20, 19), end: at(20, 21), place: "天台", about: "带一本书。" });
  const id = `did:zu:ada~${event?.header.key}`;
  expect(device.path()).toBe(`e/${id}`);
  expect(await device.text()).toContain("11月20日 周五 19:00–21:00");
  expect(await device.text()).toContain("还没有人报名。");

  // Someone else is coming, and a stranger claims to have seen them there.
  device.seed("did:zu:bob", { type: "ev/join", key: id, to: CITY, body: {} });
  device.seed("did:zu:mallory", { type: "ev/seen", key: `${event?.header.key}~did:zu:bob`, to: CITY, body: { who: "did:zu:bob" } });
  device.tick(1000);
  await device.click("报名");
  expect(device.records("ev/join").map((r) => [r.header.by, r.header.key])).toContainEqual(["did:zu:ada", id]);
  expect(await device.text()).toContain("取消报名");
  expect(await device.text()).not.toContain("已到场");
  await device.open("");
  expect(await device.text()).toContain("已报名");
  await device.click("我的");
  expect(await device.text()).toContain("天台 · 11月20日 周五 19:00–21:00");

  await device.open(`e/${id}`);
  await device.click("取消报名");
  expect(device.records("ev/join")).toHaveLength(1);

  await device.click("签到");
  const mine = device.records("ev/seen").filter((r) => r.header.by === "did:zu:ada");
  expect(mine.map((r) => [r.header.key, r.body])).toEqual([[`${event?.header.key}~did:zu:bob`, { who: "did:zu:bob" }]]);
  expect(await device.text()).toContain("已到场");
  await device.click("撤销");
  expect(device.records("ev/seen").filter((r) => r.header.by === "did:zu:ada")).toHaveLength(0);
  expect(await device.text()).not.toContain("已到场");

  await device.click("编辑");
  expect(device.path()).toBe(`edit/${id}`);
  await device.fill("地点", "图书室");
  await device.fill("人数上限", "12");
  await device.click("保存");
  expect(device.records("ev/event")).toHaveLength(1);
  expect(device.records("ev/event")[0]?.body).toMatchObject({ title: "读书会", place: "图书室", cap: 12 });
  expect(await device.text()).toContain("1/12");

  await device.click("取消活动");
  await device.click("确认取消");
  expect(device.records("ev/event")[0]?.body).toMatchObject({ cancelled: true });
  const text = await device.text();
  expect(text).toContain("活动已取消。");
  expect(text).not.toContain("编辑");
  await expect(device.click("签到")).rejects.toThrow();
});

test("an event by someone not in office waits for review, seen only by its host and the reviewers", async () => {
  const device = start(events, { me: "did:zu:bob" });
  await device.open("new");
  await device.fill("标题", "夜跑");
  await device.fill("开始", "2026-11-21T20:00");
  await device.fill("结束", "2026-11-21T21:00");
  await device.click("发布");
  expect(await device.text()).toContain("等待审核");
  await expect(device.click("报名")).rejects.toThrow();
  await device.open("");
  expect(await device.text()).toContain("待审");

  device.as("did:zu:cy");
  expect(await device.text()).not.toContain("夜跑");
  await device.open(device.path());
  device.as("did:zu:dee", ["curator"]);
  expect(await device.text()).toContain("夜跑");
});

test("someone who is not a resident only reads", async () => {
  const device = start(events, { me: "did:zu:eve", roles: ["curator"], resident: false });
  device.seed("did:zu:ada", { type: "ev/event", key: "k1", to: CITY, body: body("茶会") });
  device.seed("did:zu:eve", { type: "ev/review", key: "did:zu:ada~k1", to: CITY, body: { ok: true } });
  await device.open();
  const text = await device.text();
  expect(text).toContain("茶会");
  expect(text).not.toContain("新建活动");
  await device.click("茶会");
  expect(device.path()).toBe("e/did:zu:ada~k1");
  expect(await device.text()).toContain("居民才能报名。");
  await expect(device.click("报名")).rejects.toThrow();
  await device.open("new");
  expect(await device.text()).toContain("居民才能新建活动。");
});

test("a full event takes no more, a declined one says why, an ended one is under 已结束", async () => {
  const device = start(events, { me: "did:zu:bob", roles: ["curator"] });
  device.seed("did:zu:ada", { type: "ev/event", key: "full", to: CITY, body: body("茶会", { cap: 1 }) });
  device.seed("did:zu:bob", { type: "ev/review", key: "did:zu:ada~full", to: CITY, body: { ok: true } });
  device.seed("did:zu:cy", { type: "ev/join", key: "did:zu:ada~full", to: CITY, body: {} });
  device.seed("did:zu:ada", { type: "ev/event", key: "loud", to: CITY, body: body("通宵派对") });
  device.seed("did:zu:bob", { type: "ev/review", key: "did:zu:ada~loud", to: CITY, body: { ok: false, why: "太吵" } });
  device.seed("did:zu:bob", { type: "ev/event", key: "old", to: CITY, body: body("早操", { start: at(17, 7), end: at(17, 8) }) });
  await device.open();
  const text = await device.text();
  expect(text).toContain("已满");
  expect(text).toContain("已退回");
  expect(text).not.toContain("早操");

  await device.click("茶会");
  expect(await device.text()).toContain("人数已满。");
  expect(await device.text()).toContain("1/1");
  await expect(device.click("报名")).rejects.toThrow();
  // The host's check-in list is the host's alone.
  await expect(device.click("签到")).rejects.toThrow();

  await device.open("e/did:zu:ada~loud");
  expect(await device.text()).toContain("已退回：太吵");

  await device.open("");
  await device.click("已结束");
  expect(await device.text()).toContain("早操");
  await device.click("早操");
  expect(await device.text()).toContain("活动已结束。");
  await expect(device.click("取消活动")).rejects.toThrow();
});
