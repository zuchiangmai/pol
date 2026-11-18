import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as archive from "../src/index.ts";

const CITY = "did:zu:city";
const residents = ["did:zu:ada", "did:zu:bob", "did:zu:mallory"];
const event = { title: "开幕夜", start: 1, end: 2, place: "广场", about: "" };

test("a curator adds a link to an event, finds it, comments, hides and restores it, then removes it", async () => {
  const device = start(archive, { me: "did:zu:ada", roles: ["curator"], residents });
  device.seed("did:zu:ada", { type: "ev/event", key: "e1", to: CITY, body: event });
  await device.open();
  expect(await device.text()).toContain("还没有素材。");

  await device.click("添加素材");
  expect(device.path()).toBe("new");
  expect(await device.text()).toContain("需要本城提供「文件」服务。");
  await device.fill("标题", "开幕回顾");
  await device.fill("链接", "https://example.org/a");
  await device.fill("活动", "did:zu:ada~e1");
  await device.fill("标签", "回顾， 照片");
  await device.click("添加");
  expect(device.path()).toBe("");
  const [item] = device.records("arc/item");
  expect(item?.header.to).toBe(CITY);
  expect(item?.body).toEqual({
    kind: "link",
    title: "开幕回顾",
    url: "https://example.org/a",
    event: "did:zu:ada~e1",
    tags: ["回顾", "照片"],
  });

  await device.click("笔记");
  expect(await device.text()).toContain("没有找到。");
  await device.click("全部");
  await device.fill("搜索标题或标签", "照片");
  expect(await device.text()).toContain("开幕回顾");

  await device.click("开幕回顾");
  const id = `did:zu:ada~${item?.header.key}`;
  expect(device.path()).toBe(`i/${id}`);
  const page = await device.text();
  expect(page).toContain("开幕夜");
  expect(page).toContain("需要本城提供「AI」服务。");
  await device.fill("写评论", "拍得好");
  await device.click("发表");
  expect(device.records("arc/comment")[0]?.body).toEqual({ item: id, text: "拍得好" });
  expect(await device.text()).toContain("拍得好");

  await device.click("隐藏");
  expect(device.records("arc/hide")[0]?.header.key).toBe(id);
  expect(await device.text()).toContain("已隐藏");
  await device.click("恢复");
  expect(device.records("arc/hide")).toHaveLength(0);
  expect(await device.text()).not.toContain("已隐藏");

  await device.click("撤下");
  expect(device.records("arc/item")).toHaveLength(0);
  expect(await device.text()).toContain("还没有素材。");
});

test("a hide or a comment from someone without the standing is not honoured, and a resident gets no office buttons", async () => {
  const device = start(archive, { me: "did:zu:bob", residents });
  device.seed("did:zu:ada", { type: "arc/item", key: "n1", to: CITY, body: { kind: "note", title: "会议笔记", text: "第一段\n\n第二段" } });
  device.seed("did:zu:mallory", { type: "arc/hide", key: "did:zu:ada~n1", to: CITY, body: {} });
  device.seed("did:zu:eve", { type: "arc/comment", key: "c1", to: CITY, body: { item: "did:zu:ada~n1", text: "外人的话" } });
  device.seed("did:zu:ada", { type: "arc/item", key: "l1", to: CITY, body: { kind: "link", title: "坏链接", url: "javascript:alert(1)" } });
  await device.open();
  expect(await device.text()).toContain("会议笔记");

  await device.click("会议笔记");
  const page = await device.text();
  expect(page).toContain("第二段");
  expect(page).toContain("还没有评论。");
  expect(page).not.toContain("外人的话");
  expect(page).not.toContain("隐藏");
  expect(page).not.toContain("撤下");

  const view = JSON.stringify(await device.open("i/did:zu:ada~l1"));
  expect(view).toContain("这个链接打不开。");
  expect(view).not.toContain("javascript:");
});

test("someone who is not a resident reads but cannot add or comment", async () => {
  const device = start(archive, { me: "did:zu:guest", resident: false, residents });
  device.seed("did:zu:ada", { type: "arc/item", key: "n1", to: CITY, body: { kind: "note", title: "会议笔记", text: "正文" } });
  await device.open();
  expect(await device.text()).not.toContain("添加素材");
  await device.click("会议笔记");
  expect(await device.text()).not.toContain("发表");
});
