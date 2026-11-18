import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as tape from "../src/index.ts";

const CITY = "did:zu:city";
const residents = ["did:zu:ada", "did:zu:bob", "did:zu:mallory"];
const event = { title: "开幕夜", start: 1, end: 2, place: "广场", about: "" };

test("a resident starts a take, marks a moment, ends it and puts it into the archive", async () => {
  const device = start(tape, { me: "did:zu:ada", roles: ["curator"], residents });
  device.seed("did:zu:ada", { type: "ev/event", key: "e1", to: CITY, body: event });
  await device.open();
  expect(await device.text()).toContain("还没有录制。");

  await device.click("新录制");
  await device.fill("标题", "开幕录制");
  await device.click("开始");
  const [take] = device.records("tape/take");
  expect(take?.body).toMatchObject({ event: "did:zu:ada~e1", title: "开幕录制" });
  const id = `did:zu:ada~${take?.header.key}`;
  expect(device.path()).toBe(`t/${id}`);
  const running = await device.text();
  expect(running).toContain("进行中");
  expect(running).toContain("需要本城提供「录音与文件」服务。");
  expect(running).toContain("需要本城提供「转写」服务。");

  device.tick(65_000);
  expect(await device.text()).toContain("01:05");
  await device.fill("此刻的重点", "主持人开场");
  await device.click("标记");
  expect(device.records("tape/mark")[0]?.body).toEqual({ take: id, at: 65_000, text: "主持人开场" });
  expect(await device.text()).toContain("01:05 主持人开场");

  device.tick(60_000);
  await device.click("结束");
  const ended = device.records("tape/take")[0]?.body as { start: number; end: number };
  expect(ended.end - ended.start).toBe(125_000);
  const done = await device.text();
  expect(done).toContain("02:05 时长");
  expect(done).not.toContain("此刻的重点");

  await device.click("收入档案馆");
  const [note] = device.records("arc/item");
  expect(note?.body).toMatchObject({ kind: "note", title: "开幕录制", event: "did:zu:ada~e1" });
  expect(String(note?.body?.text)).toContain("01:05 主持人开场");
  expect(await device.text()).toContain("已收入档案馆。");

  await device.open("");
  const home = await device.text();
  expect(home).toContain("我的");
  expect(home).toContain("02:05");
});

test("a mark from someone other than the recorder, and a take from a non-resident, do not count", async () => {
  const device = start(tape, { me: "did:zu:bob", residents });
  device.seed("did:zu:ada", { type: "tape/take", key: "t1", to: CITY, body: { event: "did:zu:ada~e1", title: "开幕录制", start: 0 } });
  device.seed("did:zu:ada", { type: "tape/mark", key: "m1", to: CITY, body: { take: "did:zu:ada~t1", at: 5000, text: "真标记" } });
  device.seed("did:zu:mallory", { type: "tape/mark", key: "m2", to: CITY, body: { take: "did:zu:ada~t1", at: 6000, text: "乱写的" } });
  device.seed("did:zu:eve", { type: "tape/take", key: "t2", to: CITY, body: { event: "did:zu:ada~e1", title: "外人的录制", start: 0 } });
  await device.open();
  const home = await device.text();
  expect(home).toContain("其他人的");
  expect(home).not.toContain("外人的录制");

  await device.click("开幕录制");
  const page = await device.text();
  expect(page).toContain("00:05 真标记");
  expect(page).not.toContain("乱写的");
  expect(page).not.toContain("结束");
  expect(page).not.toContain("此刻的重点");

  await device.open("new");
  expect(await device.text()).toContain("日历上没有可录的活动。");
});
