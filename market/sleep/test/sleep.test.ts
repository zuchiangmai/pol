import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as sleep from "../src/index.ts";

const HOUR = 3_600_000;
const NIGHT = "sleep/night\u00002026-11-18";

test("the index weighs the night's length against 8 hours and its quality", () => {
  expect(sleep.sleepIndex(0, 8 * HOUR, 5)).toBe(100);
  expect(sleep.sleepIndex(0, 10 * HOUR, 5)).toBe(100);
  expect(sleep.sleepIndex(0, 4 * HOUR, 5)).toBe(65);
  expect(sleep.sleepIndex(0, 8 * HOUR, 1)).toBe(76);
  expect(sleep.sleepIndex(0, 6 * HOUR, 3)).toBe(71);
  expect(sleep.sleepIndex(8 * HOUR, 0, 9)).toBe(30);
});

test("a night is kept on this device; sharing signs only its index, and it can be taken back", async () => {
  const device = start(sleep, { me: "did:zu:ada" });
  await device.open();
  expect(await device.text()).toContain("还没有记录。");

  await device.click("记录一晚");
  expect(device.path()).toBe("n/2026-11-18");
  expect(await device.text()).not.toContain("分享指数");
  await device.fill("入睡", "2026-11-17T23:30");
  await device.fill("醒来", "2026-11-18T06:30");
  await device.click("4");
  await device.fill("备注", "半夜醒了一次");
  await device.click("保存");

  expect(device.path()).toBe("");
  expect(device.kept.get(NIGHT)).toEqual({
    bed: Date.UTC(2026, 10, 17, 23, 30),
    wake: Date.UTC(2026, 10, 18, 6, 30),
    quality: 4,
    note: "半夜醒了一次",
  });
  expect(device.records()).toHaveLength(0);
  const text = await device.text();
  expect(text).toContain("11月18日 周三");
  // A night's length is written as the view that came with pol writes it: no 「0 分」.
  expect(text).toContain("7 小时 · 23:30–06:30");
  expect(text).toContain("85");
  expect(text).not.toContain("已分享");

  await device.click("11月18日 周三");
  expect(device.path()).toBe("n/2026-11-18");
  await device.click("分享指数");
  const shared = device.records();
  expect(shared).toHaveLength(1);
  expect(shared[0]?.header).toMatchObject({ type: "sleep/share", key: "2026-11-18", to: "did:zu:city", by: "did:zu:ada" });
  expect(shared[0]?.body).toEqual({ index: 85 });
  expect(await device.text()).toContain("已分享");

  // Saving the night again moves the shared index with it, and still nothing else.
  await device.click("5");
  await device.click("保存");
  expect(device.records().map((r) => r.body)).toEqual([{ index: 91 }]);
  await device.click("本城");
  expect(await device.text()).toContain("did:zu:ada");

  await device.click("我的");
  await device.click("11月18日 周三");
  await device.click("取消分享");
  expect(device.records()).toHaveLength(0);
  expect(device.kept.has(NIGHT)).toBe(true);
});

test("a night that ends before it starts cannot be saved", async () => {
  const device = start(sleep);
  await device.open("n/2026-11-18");
  await device.fill("醒来", "2026-11-17T06:30");
  await expect(device.click("保存")).rejects.toThrow();
  expect(device.kept.size).toBe(0);
});

test("the city tab averages what residents shared in the last 7 days, highest first", async () => {
  const device = start(sleep, { me: "did:zu:ada", residents: ["did:zu:ada", "did:zu:bob", "did:zu:cy"] });
  const share = (by: string, key: string, index: number): void =>
    device.seed(by, { type: "sleep/share", key, to: "did:zu:city", body: { index } });
  share("did:zu:bob", "2026-11-18", 60);
  share("did:zu:bob", "2026-11-17", 70);
  share("did:zu:cy", "2026-11-16", 90);
  // Too old, not a resident, and not an index.
  share("did:zu:cy", "2026-11-01", 10);
  share("did:zu:eve", "2026-11-18", 99);
  share("did:zu:bob", "2026-11-15", 4000);

  await device.open();
  await device.click("本城");
  const text = await device.text();
  expect(text).toContain("did:zu:cy 1 晚 90");
  expect(text).toContain("did:zu:bob 2 晚 65");
  expect(text.indexOf("did:zu:cy")).toBeLessThan(text.indexOf("did:zu:bob"));
  expect(text).not.toContain("did:zu:eve");
  expect(text).not.toContain("99");
});
