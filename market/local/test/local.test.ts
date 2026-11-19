import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as local from "../src/index.ts";

test("the page shows its three parts and says what it waits for", async () => {
  const device = start(local, { me: "did:zu:ada" });
  await device.open();
  const text = await device.text();
  expect(text).toContain("设备直连");
  expect(text).toContain("没有发现附近的设备。");
  expect(text).toContain("发送");
  expect(text).toContain("还没有收到东西。");
});

test("text can be typed but not sent, and nothing is signed or kept", async () => {
  const device = start(local, { me: "did:zu:ada" });
  await device.open();
  await device.fill("文字", "你好");
  expect(await device.text()).toContain("你好");
  await expect(device.click("发送")).rejects.toThrow("nothing to press");
  expect(device.records()).toHaveLength(0);
  expect(device.kept.size).toBe(0);
  expect(local.grants).toEqual({ data: { read: ["local/history"], write: ["local/history"] } });
});
