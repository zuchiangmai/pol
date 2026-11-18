import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as echo from "../src/index.ts";

const CITY = "did:zu:city";
const START = Date.UTC(2026, 10, 17, 19, 0);

function plant(device: ReturnType<typeof start>): void {
  const event = (key: string, title: string) => ({
    type: "ev/event",
    key,
    to: CITY,
    body: { title, start: START, end: START + 3_600_000, place: "大厅", about: "" },
  });
  device.seed("did:zu:ada", event("talk", "夜谈"));
  // Hosted by someone out of office and never reviewed: pending, so not counted.
  device.seed("did:zu:mallory", event("fake", "未审活动"));
  for (const who of ["did:zu:bob", "did:zu:cyd", "did:zu:dee", "did:zu:eve"]) {
    device.seed(who, { type: "ev/join", key: "did:zu:ada~talk", to: CITY, body: {} });
  }
  device.seed("did:zu:ada", { type: "ev/seen", key: "talk~did:zu:bob", to: CITY, body: { who: "did:zu:bob" } });
  device.seed("did:zu:ada", { type: "ev/seen", key: "talk~did:zu:cyd", to: CITY, body: { who: "did:zu:cyd" } });
  // A check-in signed by someone who is not the host does not count.
  device.seed("did:zu:mallory", { type: "ev/seen", key: "talk~did:zu:dee", to: CITY, body: { who: "did:zu:dee" } });
  device.seed("did:zu:bob", {
    type: "arc/item",
    key: "n1",
    to: CITY,
    body: { kind: "note", title: "笔记", text: "记了几句", event: "did:zu:ada~talk" },
  });
}

test("a coordinator sees the totals, each event's attendance, and who came", async () => {
  const device = start(echo, { me: "did:zu:ada", roles: ["coordinator"] });
  plant(device);
  await device.open();
  const text = await device.text();
  expect(text).toContain("1 活动 4 报名 2 到场 1 素材");
  expect(text).toContain("到场 2 / 报名 4");
  expect(text).not.toContain("未审活动");

  await device.click("夜谈");
  expect(device.path()).toBe("e/did:zu:ada~talk");
  const detail = await device.text();
  expect(detail).toContain("4 报名 2 到场 50% 到场率 1 素材");
  expect(detail).toContain("did:zu:bob");
  expect(detail).toContain("did:zu:cyd");
  expect(detail).not.toContain("did:zu:dee");
  expect(detail).toContain("需要本城提供「传播追踪」服务。");
  expect(device.records()).toHaveLength(10);
});

test("with no events the page says so, and an unknown event has its own line", async () => {
  const device = start(echo, { me: "did:zu:ada", roles: ["coordinator"] });
  await device.open();
  expect(await device.text()).toContain("还没有通过的活动。");
  await device.open("e/did:zu:ada~none");
  expect(await device.text()).toContain("没有这场活动。");
});

test("a plain resident sees one line and no numbers", async () => {
  const device = start(echo, { me: "did:zu:bob" });
  plant(device);
  await device.open();
  const text = await device.text();
  expect(text).toContain("只有协调者能看活动统计。");
  expect(text).not.toContain("夜谈");
  expect(text).not.toContain("报名");
});
