import { start, typesAsked } from "@pol/app-kit/testing";
import type { View, ViewElement } from "@pol/device";
import { expect, test } from "vitest";
import * as podcast from "../src/index.ts";

const CITY = "did:zu:city";
const SHOW = "did:zu:ada~night-talk";

/** Every link the page draws, as the addresses they point to. */
function hrefs(root: View): string[] {
  if (root === null || typeof root !== "object") return [];
  if (Array.isArray(root)) return root.flatMap(hrefs);
  const element = root as ViewElement;
  return [...(element.tag === "a" && element.props.href ? [element.props.href] : []), ...element.children.flatMap(hrefs)];
}

test("a maker starts a show, puts out an episode, others listen, and the maker takes it down", async () => {
  const device = start(podcast, { me: "did:zu:ada" });
  await device.open();
  expect(await device.text()).toContain("还没有节目。");

  await device.click("新建节目");
  await device.fill("标题", "夜谈");
  await device.fill("地址", "Night Talk");
  await expect(device.click("新建")).rejects.toThrow();
  await device.fill("地址", "night-talk");
  await device.fill("介绍", "睡前聊半小时。");
  await device.click("新建");
  expect(device.path()).toBe(`s/${SHOW}`);
  expect(device.records("pod/show")[0]?.header).toMatchObject({ by: "did:zu:ada", key: "night-talk", to: CITY });
  const show = await device.text();
  expect(show).toContain("还没有单集。");
  expect(show).toContain("需要本城提供「网站托管」服务。");

  await device.click("发布一集");
  expect(device.path()).toBe(`ep/${SHOW}`);
  expect(await device.text()).toContain("需要本城提供「文件」服务。");
  await device.fill("标题", "第一夜");
  await device.fill("介绍", "开场。");
  await device.fill("音频地址", "javascript:alert(1)");
  await expect(device.click("发布")).rejects.toThrow();
  await device.fill("音频地址", "https://example.org/1.mp3");
  await device.click("发布");
  expect(device.path()).toBe(`s/${SHOW}`);
  const [episode] = device.records("pod/episode");
  expect(episode?.header).toMatchObject({ by: "did:zu:ada", to: CITY });
  expect(episode?.body).toMatchObject({ show: SHOW, title: "第一夜", about: "开场。", audio: "https://example.org/1.mp3" });

  device.as("did:zu:bob");
  await device.open("");
  expect(await device.text()).toContain("1 集");
  await device.click("我的");
  expect(await device.text()).toContain("你还没有节目。");
  await device.click("全部");
  await device.click("夜谈");
  const heard = await device.text();
  expect(heard).toContain("第一夜");
  expect(heard).not.toContain("撤下");
  expect(heard).not.toContain("发布一集");
  expect(hrefs(await device.open())).toEqual(["https://example.org/1.mp3"]);
  await device.open(`ep/${SHOW}`);
  expect(await device.text()).toContain("只有节目的作者能发布单集。");

  device.as("did:zu:ada");
  await device.open(`s/${SHOW}`);
  await device.click("撤下");
  expect(device.records("pod/episode")).toHaveLength(0);
  expect(await device.text()).toContain("还没有单集。");
});

test("an episode signed by someone other than the show's maker is not shown", async () => {
  const device = start(podcast, { me: "did:zu:bob" });
  device.seed("did:zu:ada", { type: "pod/show", key: "night-talk", to: CITY, body: { title: "夜谈", about: "" } });
  device.seed("did:zu:mallory", {
    type: "pod/episode",
    key: "x",
    to: CITY,
    body: { show: SHOW, title: "冒名的一集", about: "", at: 1 },
  });
  await device.open();
  expect(await device.text()).toContain("0 集");
  await device.open(`s/${SHOW}`);
  const text = await device.text();
  expect(text).toContain("夜谈");
  expect(text).not.toContain("冒名的一集");
});

test("an audio address that is not http(s) is not drawn as a link", async () => {
  const device = start(podcast, { me: "did:zu:bob" });
  device.seed("did:zu:ada", { type: "pod/show", key: "night-talk", to: CITY, body: { title: "夜谈", about: "" } });
  device.seed("did:zu:ada", {
    type: "pod/episode",
    key: "a",
    to: CITY,
    body: { show: SHOW, title: "坏地址的一集", about: "", audio: "javascript:alert(1)", at: 1 },
  });
  const view = await device.open(`s/${SHOW}`);
  expect(await device.text()).toContain("坏地址的一集");
  expect(hrefs(view)).toEqual([]);
});

test("a show the city keeps from V0.2 is listed from the city's readings of the podcast's records, and of no other class", async () => {
  const device = start(podcast, { me: "did:zu:bob" });
  const old = "a".repeat(64);
  const show = `did:v02:${old}~podcast`;
  // As the city keeps them for a maker who has not upgraded (kinds/v02.ts): one reading for each record, of the
  // record's type with v02- before the class, by the city, to the city.
  const kept = (type: string, key: string, body: object, id: string): void =>
    device.seed(CITY, {
      type: `v02-${type}`,
      key: `as-${id}`,
      to: CITY,
      body: { type, key, author: old, at: 1000, body: { ...body, v02: { id, at: 1000 } }, from: [id] },
    });
  kept("pod/show", "podcast", { title: "旧节目", about: "V0.2 的播客。" }, "s1");
  kept("pod/episode", "v02-e1", { show, title: "旧的一集", about: "", audio: "https://example.org/old.mp3", at: 1000 }, "e1");
  // One whose header says another type than its body is not read.
  device.seed(CITY, {
    type: "v02-pod/episode",
    key: "as-x",
    to: CITY,
    body: {
      type: "pod/show",
      key: "crossed",
      author: old,
      at: 1000,
      body: { title: "错位", about: "", v02: { id: "x", at: 1000 } },
      from: ["x"],
    },
  });
  await device.open();
  const home = await device.text();
  expect(home).toContain("旧节目");
  expect(home).toContain("1 集");
  expect(home).not.toContain("错位");
  // 播客 asks for the readings of the podcast's class in one query: no event's, no recording's.
  expect(typesAsked(device, "v02-")).toEqual(["v02-pod/*"]);
});
