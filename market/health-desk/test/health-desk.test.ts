import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as desk from "../src/index.ts";

test("the staff take a customer in by their code and keep a note, on this device only", async () => {
  const device = start(desk, { me: "did:zu:staff" });
  await device.open();
  expect(await device.text()).toContain("还没有来访。");

  await device.fill("身份码", " did:zu:ada ");
  await device.click("受理");
  expect(device.path()).toMatch(/^v\//);
  expect([...device.kept.values()]).toEqual([{ who: "did:zu:ada", at: Date.UTC(2026, 10, 18, 12, 0) }]);
  expect([...device.kept.keys()][0]?.startsWith("desk/visit\u0000")).toBe(true);
  expect(await device.text()).toContain("did:zu:ada");

  await device.fill("备注", "空腹，抽血两管");
  await device.click("保存");
  expect([...device.kept.values()]).toEqual([{ who: "did:zu:ada", at: Date.UTC(2026, 10, 18, 12, 0), note: "空腹，抽血两管" }]);
  expect(device.records()).toHaveLength(0);

  await device.open("");
  expect(device.path()).toBe("");
  const text = await device.text();
  expect(text).toContain("11月18日 周三 12:00 · 空腹，抽血两管");
  await device.click("did:zu:ada");
  expect(device.path()).toMatch(/^v\//);
});

test("text that is not an identity code is not taken in", async () => {
  const device = start(desk);
  await device.open();
  await device.fill("身份码", "ada");
  expect(await device.text()).toContain("身份码以 did: 开头");
  await expect(device.click("受理")).rejects.toThrow();
  expect(device.kept.size).toBe(0);
});

test("a result cannot be sent until the city provides the lab service", async () => {
  const device = start(desk);
  await device.open();
  await device.fill("身份码", "did:zu:ada");
  await device.click("受理");
  await device.fill("项目", "血红蛋白");
  await device.fill("数值", "132 g/L");
  expect(await device.text()).toContain("需要本城提供「检测室」服务。");
  await expect(device.click("发送结果")).rejects.toThrow();
  expect(device.records()).toHaveLength(0);
  expect(JSON.stringify([...device.kept.values()])).not.toContain("132");
});
