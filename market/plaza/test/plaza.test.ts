import type { ui } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as plaza from "../src/index.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const DAY = 86_400_000;
const event = (title: string, start: number) => ({
  type: "ev/event",
  key: title,
  to: CITY,
  body: { title, start, end: start + 7_200_000, place: "屋顶", about: "" },
});
const item = (key: string, body: Record<string, string>) => ({ type: "arc/item", key, to: CITY, body });

/** Every href drawn on the page. */
const hrefs = (root: ui.View): string[] => {
  if (root === null || typeof root !== "object") return [];
  if (!("props" in root)) return root.flatMap(hrefs);
  return [...(root.props.href === undefined ? [] : [root.props.href]), ...root.children.flatMap(hrefs)];
};

/** The device of Ada, a curator who hosted four events; Bob added material to three of them. */
function seeded() {
  const device = start(plaza, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  device.seed("did:zu:ada", event("读书会", NOW - 3 * DAY));
  device.seed("did:zu:ada", event("观星夜", NOW - DAY));
  device.seed("did:zu:ada", event("没素材的", NOW - 2 * DAY));
  device.seed("did:zu:ada", event("还没开始的", NOW + DAY));
  device.seed("did:zu:bob", item("n1", { kind: "note", title: "读书笔记", text: "第三章讲公地。", event: "did:zu:ada~读书会" }));
  device.seed("did:zu:bob", item("l1", { kind: "link", title: "星图", url: "https://example.org/sky", event: "did:zu:ada~观星夜" }));
  device.seed("did:zu:bob", item("l2", { kind: "link", title: "坏链接", url: "javascript:alert(1)", event: "did:zu:ada~观星夜" }));
  device.seed("did:zu:bob", item("n2", { kind: "note", title: "预习", text: "x", event: "did:zu:ada~还没开始的" }));
  return device;
}

test("events with material are presented, newest first; a curator narrows them to the ones shown", async () => {
  const device = seeded();
  const view = await device.open();
  let text = await device.text();
  expect(text.indexOf("观星夜")).toBeLessThan(text.indexOf("没素材的"));
  expect(text.indexOf("没素材的")).toBeLessThan(text.indexOf("读书会"));
  expect(text).toContain("11月15日 周日 · 屋顶");
  expect(text).toContain("第三章讲公地。");
  expect(text).toContain("还没有选定");
  expect(text).not.toContain("还没开始的");
  expect(hrefs(view)).toEqual(["https://example.org/sky"]);

  // The same page as someone without the office reads it.
  device.as("did:zu:bob");
  text = await device.text();
  expect(text).toContain("观星夜");
  expect(text).toContain("读书会");
  expect(text).not.toContain("没素材的");
  expect(text).not.toContain("呈现");

  // The last 呈现 on the page belongs to the oldest event.
  device.as("did:zu:ada", ["curator"]);
  await device.click("呈现");
  expect(device.records("plaza/show").map((r) => [r.header.key, r.header.to, r.body])).toEqual([["did:zu:ada~读书会", CITY, {}]]);
  text = await device.text();
  expect(text.match(/未呈现/g)).toHaveLength(2);
  expect(text).not.toContain("还没有选定");

  device.as("did:zu:bob");
  text = await device.text();
  expect(text).toContain("读书会");
  expect(text).not.toContain("观星夜");

  device.as("did:zu:ada", ["curator"]);
  await device.click("不呈现");
  expect(device.records("plaza/show")).toHaveLength(0);
  expect(await device.text()).toContain("还没有选定");
});

test("a show signed by someone without the office is not honoured", async () => {
  const device = seeded();
  device.seed("did:zu:mallory", { type: "plaza/show", key: "did:zu:ada~没素材的", to: CITY, body: {} });
  await device.open();
  const text = await device.text();
  expect(text).toContain("还没有选定");
  expect(text.match(/呈现中/g)).toHaveLength(2);
  device.as("did:zu:bob");
  expect(await device.text()).not.toContain("没素材的");
});

test("with nothing left behind, the page says so", async () => {
  const device = start(plaza, { me: "did:zu:bob", now: NOW });
  await device.open();
  expect(await device.text()).toContain("还没有活动留下素材。");
});
