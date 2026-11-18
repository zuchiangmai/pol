import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as friends from "../src/index.ts";

const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const CITY = "did:zu:city";

test("one signs, which is not yet a friendship; the other confirms, and both are friends", async () => {
  const device = start(friends, { me: ADA, residents: [ADA, BOB] });
  await device.open();
  expect(await device.text()).toContain("还没有友人。");

  await device.click("认识");
  expect(device.path()).toBe("add");
  // My own DID is there to scan or copy, and the camera is said to be waited for.
  expect(await device.text()).toContain(ADA);
  expect(await device.text()).toContain("相机");
  await device.fill("粘贴对方的 DID", BOB);
  await device.click("认识");
  expect(device.path()).toBe("");
  const [mine] = device.records("link/know");
  expect(mine?.header).toMatchObject({ by: ADA, key: BOB, to: CITY });
  expect(mine?.body).toEqual({});

  // One half only: waiting, not a friend.
  expect(await device.text()).toContain("0 位友人");
  expect(await device.text()).toContain("同城");
  await device.click("友人");
  expect(await device.text()).toContain("还没有友人。");

  device.as(BOB);
  await device.open("");
  expect(await device.text()).toContain("0 位友人");
  await device.click("想认识你");
  await device.click("确认");
  expect(device.records("link/know")).toHaveLength(2);
  await device.click("友人");
  expect(await device.text()).toContain("1 位友人");
  expect(await device.text()).not.toContain("还没有友人。");

  device.as(ADA);
  await device.open("");
  expect(await device.text()).toContain("1 位友人");

  // Forgetting removes my half only, and the friendship with it.
  await device.open(`p/${BOB}`);
  expect(await device.text()).toContain("友人");
  await device.click("忘记");
  expect(device.records("link/know").map((r) => r.header.by)).toEqual([BOB]);
  expect(await device.text()).toContain("想认识你");
});

test("nobody becomes a friend by signing alone, and a third person cannot sign for two others", async () => {
  const device = start(friends, { me: ADA });
  device.seed("did:zu:mallory", { type: "link/know", key: ADA, to: CITY, body: {} });
  device.seed("did:zu:mallory", { type: "link/know", key: BOB, to: CITY, body: {} });
  device.seed(BOB, { type: "link/know", key: "did:zu:mallory", to: CITY, body: {} });
  await device.open();
  expect(await device.text()).toContain("0 位友人");
  expect(await device.text()).toContain("还没有友人。");
  await device.click("等对方确认");
  expect(await device.text()).toContain("没有在等确认的人。");
  await device.click("想认识你");
  expect(await device.text()).toContain("llory");
  expect(await device.text()).not.toContain(":zu:bob");
});

test("only a DID that is not my own can be added", async () => {
  const device = start(friends, { me: ADA });
  await device.open("add");
  await device.fill("粘贴对方的 DID", "bob");
  await expect(device.click("认识")).rejects.toThrow("nothing to press");
  await device.fill("粘贴对方的 DID", ADA);
  expect(await device.text()).toContain("这是你自己。");
  await expect(device.click("认识")).rejects.toThrow("nothing to press");
  expect(device.records()).toHaveLength(0);
});

test("the name I give a friend is kept on this device and is in no record", async () => {
  const device = start(friends, { me: ADA });
  device.seed(ADA, { type: "link/know", key: BOB, to: CITY, body: {} });
  device.seed(BOB, { type: "link/know", key: ADA, to: CITY, body: {} });
  await device.open(`p/${BOB}`);
  await device.fill("我给的名字", "老猫");
  await device.click("保存");
  expect(device.kept.get(`name/pet\u0000${BOB}`)).toEqual({ name: "老猫" });
  expect(device.records()).toHaveLength(2);
  expect(JSON.stringify(device.records().map((r) => [r.header, r.body]))).not.toContain("老猫");

  await device.open("");
  expect(await device.text()).toContain("老猫");
});
