import { readFileSync } from "node:fs";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as health from "../src/index.ts";

test("the workshop's summary is one short line about what works on pol's host, with no lab-report photos", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { pol: { summary: string } };
  // market/README.md: a summary is at most 40 characters.
  expect([...pkg.pol.summary].length).toBeLessThanOrEqual(40);
  expect(pkg.pol.summary).not.toMatch(/拍照|识别|化验单/);
});

test("a reading is kept on this device, shown with its unit, and no record carries it", async () => {
  const device = start(health, { me: "did:zu:ada" });
  await device.open();
  const before = await device.text();
  expect(before).toContain("— 体重");
  expect(before).toContain("需要本城提供「检测室」服务。");

  await device.click("体重");
  expect(device.path()).toBe("k/weight");
  expect(await device.text()).toContain("还没有记录。");
  await device.click("记一次");
  expect(device.path()).toBe("k/weight/new");
  // The time starts at now.
  expect(await device.text()).toContain("2026-11-18T12:00");
  await device.fill("数值", "62.5");
  await device.fill("备注", "早饭前");
  await device.click("保存");

  expect(device.path()).toBe("k/weight");
  expect([...device.kept.values()]).toEqual([{ kind: "weight", a: 62.5, at: Date.UTC(2026, 10, 18, 12, 0), note: "早饭前" }]);
  expect([...device.kept.keys()][0]?.startsWith("health/reading\u0000")).toBe(true);
  expect(device.records()).toHaveLength(0);
  expect(await device.text()).toContain("62.5 kg 11月18日 周三 12:00 · 早饭前");

  await device.open("");
  expect(await device.text()).toContain("62.5 kg 体重");
});

test("blood pressure takes two numbers, and the overview shows the latest", async () => {
  const device = start(health);
  await device.open("k/pressure/new");
  await device.fill("收缩压", "120");
  // Without the second number there is nothing to save.
  await expect(device.click("保存")).rejects.toThrow();
  await device.fill("舒张压", "80");
  await device.fill("时间", "2026-11-17T08:00");
  await device.click("保存");

  device.tick(60_000);
  await device.click("记一次");
  await device.fill("收缩压", "118");
  await device.fill("舒张压", "76");
  await device.click("保存");

  expect(device.kept.size).toBe(2);
  expect(device.records()).toHaveLength(0);
  const history = await device.text();
  expect(history.indexOf("118/76 mmHg")).toBeLessThan(history.indexOf("120/80 mmHg"));
  await device.open("");
  const overview = await device.text();
  expect(overview).toContain("118/76 mmHg 血压");
  expect(overview).not.toContain("120/80");
});

test("the identity code is my DID as a QR code, and nothing else", async () => {
  const device = start(health, { me: "did:zu:ada" });
  await device.open();
  await device.click("身份码");
  expect(device.path()).toBe("code");
  const view = JSON.stringify(await device.open());
  expect(view).toContain('{"tag":"qr","props":{"value":"did:zu:ada"},"children":[]}');
  expect(device.records()).toHaveLength(0);
});
