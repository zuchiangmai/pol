import { start } from "@pol/app-kit/testing";
import type { View, ViewElement } from "@pol/device";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";

const CITY = "did:zu:city";

/** Every link the page draws, as the addresses they point to. */
function hrefs(root: View): string[] {
  if (root === null || typeof root !== "object") return [];
  if (Array.isArray(root)) return root.flatMap(hrefs);
  const element = root as ViewElement;
  return [...(element.tag === "a" && element.props.href ? [element.props.href] : []), ...element.children.flatMap(hrefs)];
}

test("a person writes their card and a page, rewrites the page at its address, and takes it down", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  await device.open();
  expect(await device.text()).toContain("还没有名片。");
  expect(await device.text()).toContain("名字与空间");

  await device.click("编辑名片");
  await device.fill("名字", "阿达的园地");
  await device.fill("简介", "种豆子。");
  await device.fill("链接", "博客 https://example.org/blog\n坏的 ftp://example.org");
  await expect(device.click("保存")).rejects.toThrow();
  await device.fill("链接", "博客 https://example.org/blog");
  await device.click("保存");
  expect(device.path()).toBe("");
  const [card] = device.records("site/card");
  expect(card?.header).toMatchObject({ by: "did:zu:ada", key: "card", to: CITY });
  expect(card?.body).toEqual({ name: "阿达的园地", bio: "种豆子。", links: [{ label: "博客", url: "https://example.org/blog" }] });
  expect(hrefs(await device.open())).toEqual(["https://example.org/blog"]);

  await device.click("写一页");
  expect(await device.text()).toContain("需要本城提供「文件」服务。");
  await device.fill("标题", "关于");
  await device.fill("地址", "About Me");
  await expect(device.click("发布")).rejects.toThrow();
  await device.fill("地址", "about");
  await device.fill("正文", "第一段。\n\n第二段。");
  await device.click("发布");
  expect(device.records("site/page")[0]?.header).toMatchObject({ key: "about", to: CITY });

  await device.click("关于");
  expect(device.path()).toBe("edit/about");
  await device.fill("标题", "关于我");
  await device.click("发布");
  expect(device.records("site/page")).toHaveLength(1);
  expect(device.records("site/page")[0]?.body).toMatchObject({ title: "关于我", text: "第一段。\n\n第二段。" });

  await device.click("关于我");
  await device.click("撤下");
  expect(device.records("site/page")).toHaveLength(0);
  expect(await device.text()).toContain("还没有页面。");
});

test("a neighbour's site is read from what they signed, and nobody else's records join it", async () => {
  const device = start(garden, { me: "did:zu:bob", residents: ["did:zu:bob", "did:zu:ada"] });
  device.seed("did:zu:ada", { type: "site/card", key: "card", to: CITY, body: { name: "阿达", bio: "", links: [] } });
  device.seed("did:zu:ada", { type: "site/page", key: "beans", to: CITY, body: { title: "豆子", text: "春天种。" } });
  device.seed("did:zu:ada", { type: "site/page", key: "Bad Slug", to: CITY, body: { title: "坏地址", text: "" } });
  device.seed("did:zu:mallory", { type: "site/page", key: "fake", to: CITY, body: { title: "冒名的一页", text: "" } });
  await device.open();
  const home = await device.text();
  expect(home).toContain("阿达");
  expect(home).not.toContain("冒名的一页");

  await device.click("阿达");
  expect(device.path()).toBe("u/did:zu:ada");
  const site = await device.text();
  expect(site).toContain("豆子");
  expect(site).not.toContain("坏地址");
  expect(site).not.toContain("冒名的一页");
  expect(site).not.toContain("撤下");

  await device.click("豆子");
  expect(device.path()).toBe("u/did:zu:ada/beans");
  expect(await device.text()).toContain("春天种。");
  expect(device.records()).toHaveLength(4);
});

test("a link that is not http(s) is not drawn as a link", async () => {
  const device = start(garden, { me: "did:zu:bob" });
  device.seed("did:zu:ada", {
    type: "site/card",
    key: "card",
    to: CITY,
    body: {
      name: "阿达",
      bio: "",
      links: [
        { label: "脚本", url: "javascript:alert(1)" },
        { label: "主页", url: "https://example.org/" },
      ],
    },
  });
  const view = await device.open("u/did:zu:ada");
  expect(hrefs(view)).toEqual(["https://example.org/"]);
  expect(await device.text()).toContain("脚本");
});

test("a resident takes a name and sees their address and how much of their space is used", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  await device.open();
  await device.fill("名字", "Ada");
  await device.click("取名");
  expect(device.records("garden/name").map((r) => r.header.key)).toEqual(["ada"]);
  const text = await device.text();
  expect(text).toContain("/@ada");
  expect(text).toContain("12 KB / 200.0 MB");
});
