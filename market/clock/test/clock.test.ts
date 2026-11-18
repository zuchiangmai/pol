import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as clock from "../src/index.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);
const DAY = 86_400_000;

test("perDay counts opens by the zone's days, today first", () => {
  const days = clock.perDay([NOW, NOW - 1, NOW - DAY, NOW - 20 * DAY], NOW, 0, 14);
  expect(days).toHaveLength(14);
  expect(days.map((d) => d.opens).slice(0, 3)).toEqual([2, 1, 0]);
  // 23:00 UTC yesterday is today eight hours ahead of UTC.
  expect(clock.perDay([NOW - 13 * 3_600_000], NOW, 480, 2).map((d) => d.opens)).toEqual([1, 0]);
});

test("opening the page keeps one item on the device and counts it", async () => {
  const device = start(clock, { now: NOW });
  device.kept.set("clock/open\u0000a", { at: NOW - DAY });
  device.kept.set("clock/open\u0000b", { at: NOW - DAY - 60_000 });
  device.kept.set("clock/open\u0000c", { at: NOW - 30 * DAY });
  device.kept.set("clock/open\u0000bad", { at: "yesterday" });
  await device.open();
  const text = await device.text();
  expect(device.kept.size).toBe(5);
  expect([...device.kept.values()].filter((v) => v.at === NOW)).toHaveLength(1);
  expect(text).toContain("1 今天 3 近 7 天 4 总计");
  expect(text).toContain("11月18日 周三 1 次");
  expect(text).toContain("11月17日 周二 2 次");
  expect(text).toContain("11月5日 周四 0 次");
  expect(text).not.toContain("11月4日");
  expect(text).toContain("启动耗时和加载量要等内核提供测量接口。");
  expect(device.records()).toHaveLength(0);

  // Drawing again does not count again.
  await device.open();
  expect(device.kept.size).toBe(5);
});

test("a first open on an empty device shows one", async () => {
  const device = start(clock, { now: NOW });
  await device.open();
  expect(await device.text()).toContain("1 今天 1 近 7 天 1 总计");
});
