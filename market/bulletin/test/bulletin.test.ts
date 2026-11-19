import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as bulletin from "../src/index.ts";

test("a coordinator posts a notice, everyone reads it, and its writer takes it down", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"] });
  await device.open();
  expect(await device.text()).toContain("还没有告示。");

  await device.click("写告示");
  expect(device.path()).toBe("new");
  await device.fill("标题", "周五停水");
  await device.fill("正文", "上午九点到十二点。");
  await device.click("发布");
  expect(device.path()).toBe("");
  expect(device.records("notice/post")).toHaveLength(1);
  expect(await device.text()).toContain("周五停水");

  await device.click("撤下");
  expect(device.records("notice/post")).toHaveLength(0);
  expect(await device.text()).toContain("还没有告示。");
});

test("a notice signed by someone who holds no office is not shown, and a resident cannot write one", async () => {
  const device = start(bulletin, { me: "did:zu:bob" });
  device.seed("did:zu:mallory", { type: "notice/post", key: "x", to: "did:zu:city", body: { title: "假告示", text: "" } });
  await device.open();
  const text = await device.text();
  expect(text).not.toContain("假告示");
  expect(text).not.toContain("写告示");
});

test("a notice written with no way to the city is on the board at once and says it waits; once the city has it, it says nothing", async () => {
  const device = start(bulletin, { me: "did:zu:ada", roles: ["coordinator"], offline: true });
  await device.open();
  await device.click("写告示");
  await device.fill("标题", "周五停水");
  await device.click("发布");
  expect(device.records("notice/post")[0]?.pending).toBe(true);
  // Both words are in the page; the shell shows the one that is true now (未发送 with no way to the city).
  const waiting = await device.text();
  expect(waiting).toContain("周五停水");
  expect(waiting).toContain("未发送");

  device.online(true);
  // The page hears that its records changed and reads again by itself, a moment later.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const delivered = await device.text();
  expect(delivered).toContain("周五停水");
  expect(delivered).not.toContain("未发送");
  expect(delivered).not.toContain("正在发送");
});
