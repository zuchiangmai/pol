import type { Happening } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as aide from "../src/index.ts";

const CITY = "did:zu:city";
// A Wednesday, noon.
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const happening = (title: string, start: number, standing: Happening["standing"] = "on"): Happening => ({
  ref: `did:zu:ada~${title}`,
  host: "did:zu:ada",
  key: title,
  at: NOW,
  body: { title, start, end: start + HOUR, place: "", about: "" },
  standing,
  why: undefined,
  joined: [],
  seen: [],
});

test("match picks events by the day or week an ask names", () => {
  const events = [
    happening("早课", NOW - 4 * HOUR),
    happening("夜谈", NOW + 7 * HOUR),
    happening("晨跑", NOW + 20 * HOUR),
    happening("周日市集", NOW + 4 * DAY),
    happening("下周一例会", NOW + 5 * DAY),
    happening("未审", NOW + 6 * HOUR, "pending"),
  ];
  const titles = (text: string, zone = 0) => aide.match(text, events, NOW, zone)?.events.map((e) => e.body.title);
  expect(titles("今天有什么？")).toEqual(["夜谈"]);
  expect(titles("明天呢")).toEqual(["晨跑"]);
  expect(titles("本周安排")).toEqual(["夜谈", "晨跑", "周日市集"]);
  expect(titles("有哪些活动")).toEqual(["夜谈", "晨跑", "周日市集", "下周一例会"]);
  expect(titles("你好")).toBeUndefined();
  // Eight hours ahead of UTC, 08:00 UTC tomorrow is still tomorrow, and 19:00 UTC today is already tomorrow there.
  expect(titles("明天", 480)).toEqual(["夜谈", "晨跑"]);
});

test("a person asks about today, then something it cannot answer", async () => {
  const device = start(aide, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "夜谈", start: NOW + 7 * HOUR, end: NOW + 8 * HOUR, place: "大厅", about: "" },
  });
  device.seed("did:zu:mallory", {
    type: "ev/event",
    key: "fake",
    to: CITY,
    body: { title: "未审活动", start: NOW + 7 * HOUR, end: NOW + 8 * HOUR, place: "", about: "" },
  });
  await device.open();
  const first = await device.text();
  expect(first).toContain("需要本城提供「AI」服务。");
  expect(first).toContain("问一句");

  await device.fill("问活动", "今天有什么活动？");
  await device.click("发送");
  const text = await device.text();
  expect(text).toContain("今天有什么活动？");
  expect(text).toContain("今天有 1 场活动。");
  expect(text).toContain("夜谈");
  expect(text).toContain("19:00–20:00 · 大厅");
  expect(text).not.toContain("未审活动");

  await device.fill("问活动", "明天呢");
  await device.click("发送");
  expect(await device.text()).toContain("明天没有活动。");

  await device.fill("问活动", "讲个笑话");
  await device.click("发送");
  expect(await device.text()).toContain("现在只能查活动");
  expect(device.records()).toHaveLength(2);
});
