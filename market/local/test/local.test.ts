import type { AppServices } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { LocalApi } from "@pol/app-kit/views/local";
import { expect, test } from "vitest";
import * as local from "../src/index.ts";

/** A device with 同网, which the page below never opens. */
const near: AppServices["near"] = {
  open: async () => {
    throw new Error("the page below does not open 同网");
  },
};

test("without 同网, the page shows its three parts and says what it waits for", async () => {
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
  expect(local.grants).toEqual({ data: { read: ["local/history"], write: ["local/history"] }, near: { topics: ["local"] } });
  expect(local.inject).toEqual({ required: ["views", "store", "city", "clock", "data", "random"], optional: ["near"] });
});

test("with 同网, the page no longer says sending waits: it lists what this device sent and received", async () => {
  const device = start(local, { me: "did:zu:ada", near });
  await device.open();
  let text = await device.text();
  expect(text).not.toContain("设备直连");
  expect(text).not.toContain("现在还不能收发");
  expect(text).toContain("还没有收到东西。");
  expect(text).toContain("还没有发出东西。");
  const api = device.shown()?.api as LocalApi;
  await api.note({ dir: "in", who: "did:zu:bob", name: "Bob", kind: "text", file: "", type: "", size: 6, text: "你好", via: "direct" });
  await api.note({
    dir: "out",
    who: "did:zu:bob",
    name: "Bob",
    kind: "file",
    file: "a.png",
    type: "image/png",
    size: 2048,
    text: "",
    via: "relay",
  });
  text = await device.text();
  expect(text).toContain("你好");
  expect(text).toContain("a.png · 2 KB");
  expect(text).not.toContain("还没有收到东西。");
});
