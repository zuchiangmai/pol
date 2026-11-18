import { ref } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as live from "../src/index.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const EVENT = ref(ADA, "talk");

// Ada hosts; she is a coordinator, so her event needs no review when she looks.
// Bob is a curator who approved it, so it is on when he looks too.
function room() {
  const device = start(live, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB], now: NOW });
  const event = (key: string, title: string, start: number, end: number) =>
    device.seed(ADA, { type: "ev/event", key, to: CITY, body: { title, start, end, place: "大厅", about: "" } });
  event("talk", "圆桌", NOW - HOUR, NOW + HOUR);
  event("later", "夜谈", NOW + 5 * HOUR, NOW + 6 * HOUR);
  event("past", "早课", NOW - 5 * HOUR, NOW - 4 * HOUR);
  for (const key of ["talk", "later", "past"]) device.seed(BOB, { type: "ev/review", key: ref(ADA, key), to: CITY, body: { ok: true } });
  return device;
}

test("people write thoughts in a running event, lean on them, sort them, and take their own down", async () => {
  const device = room();
  await device.open();
  const list = await device.text();
  expect(list).toContain("进行中");
  expect(list.indexOf("圆桌")).toBeLessThan(list.indexOf("夜谈"));
  expect(list).not.toContain("早课");

  await device.click("圆桌");
  expect(device.path()).toBe(`e/${EVENT}`);
  expect(await device.text()).toContain("需要本城提供「AI」服务。");
  expect(await device.text()).toContain("还没有人发表。");
  await device.fill("想法", "先讲问题，再讲方案");
  await device.click("发表");
  const [said] = device.records("live/say");
  expect(said?.header.to).toBe(CITY);
  expect(said?.body).toEqual({ event: EVENT, text: "先讲问题，再讲方案" });

  device.tick(60_000);
  device.as(BOB, ["curator"]);
  await device.open();
  await device.fill("想法", "同意，后半场留给提问");
  await device.click("发表");
  expect((await device.text()).indexOf("同意")).toBeLessThan((await device.text()).indexOf("先讲问题"));
  await device.click("赞同 0"); // the last card: Ada's thought
  expect(device.records("live/lean").map((r) => r.header.key)).toEqual([ref(ADA, said?.header.key ?? "")]);
  expect(await device.text()).toContain("已赞同 1");
  await device.click("最多赞同");
  expect((await device.text()).indexOf("先讲问题")).toBeLessThan((await device.text()).indexOf("同意"));
  await device.click("已赞同 1");
  expect(device.records("live/lean")).toHaveLength(0);

  await device.click("撤下");
  expect(device.records("live/say")).toHaveLength(1);
  expect(await device.text()).not.toContain("后半场");
});

test("the host hides and restores; a hide by a plain resident and a thought by a non-resident are not honoured", async () => {
  const device = room();
  device.seed(BOB, { type: "live/say", key: "s1", to: CITY, body: { event: EVENT, text: "这段可以更短" } });
  device.seed("did:zu:eve", { type: "live/say", key: "s2", to: CITY, body: { event: EVENT, text: "路过的广告" } });
  device.seed("did:zu:mallory", { type: "live/hide", key: ref(BOB, "s1"), to: CITY, body: {} });

  await device.open(`e/${EVENT}`);
  let text = await device.text();
  expect(text).toContain("这段可以更短");
  expect(text).not.toContain("已隐藏");
  expect(text).not.toContain("路过的广告");

  await device.click("隐藏");
  expect(device.records("live/hide").filter((r) => r.header.by === ADA)).toHaveLength(1);
  expect(await device.text()).toContain("已隐藏");

  // Its writer still sees it, marked; he cannot restore what the host hid.
  device.as(BOB, ["curator"]);
  await device.open();
  text = await device.text();
  expect(text).toContain("已隐藏");
  expect(text).not.toContain("恢复");

  device.as(ADA, ["coordinator"]);
  await device.open();
  await device.click("恢复");
  expect(await device.text()).not.toContain("已隐藏");

  device.as(ADA, ["coordinator"], false);
  await device.open();
  text = await device.text();
  expect(text).toContain("本城居民才能发表。");
  expect(text).not.toContain("发表 ");
});
