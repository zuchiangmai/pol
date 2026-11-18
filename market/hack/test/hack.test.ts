import { ref } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as hack from "../src/index.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada"; // the host, a coordinator
const BOB = "did:zu:bob"; // a judge
const CAROL = "did:zu:carol"; // a judge
const DAN = "did:zu:dan"; // joined the event
const MALLORY = "did:zu:mallory";
const EVENT = ref(ADA, "hk");
const NOW = Date.UTC(2026, 10, 18, 12, 0);

// The test device puts only the current person in office, so everyone who
// looks is a curator who approved the event: it is on for each of them.
function city() {
  const device = start(hack, { me: ADA, roles: ["coordinator"], now: NOW });
  const body = { title: "周末黑客松", start: NOW, end: NOW + 48 * 3_600_000, place: "工坊", about: "" };
  device.seed(ADA, { type: "ev/event", key: "hk", to: CITY, body });
  for (const who of [BOB, CAROL, DAN, MALLORY]) device.seed(who, { type: "ev/review", key: EVENT, to: CITY, body: { ok: true } });
  device.seed(DAN, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  return device;
}

test("a host opens a hackathon, a participant submits, judges score, the host publishes the ranking", async () => {
  const device = city();
  await device.open();
  expect(await device.text()).toContain("还没有黑客松。");
  await device.click("开设");
  expect(device.path()).toBe(`setup/${EVENT}`);
  await device.fill("评分项 1", "创意");
  await device.click("添加评分项");
  await device.fill("评分项 2", "完成度");
  await device.click("添加评分项");
  await device.click("移除");
  await device.fill("评委", `${BOB}\n${CAROL}\n`);
  await device.click("保存");
  expect(device.records("hack/setup")[0]?.header.key).toBe(EVENT);
  expect(device.records("hack/setup")[0]?.body).toEqual({ criteria: ["创意", "完成度"], judges: [BOB, CAROL], open: true });
  expect(device.path()).toBe(`h/${EVENT}`);
  expect(await device.text()).toContain("还没有项目。");

  device.as(DAN, ["curator"]);
  await device.open();
  await device.click("提交项目");
  expect(device.path()).toBe(`new/${EVENT}`);
  await device.fill("项目名", "共享厨房排班");
  await device.fill("介绍", "谁做饭，一眼看清。");
  await device.fill("链接", "javascript:alert(1)");
  expect(await device.text()).toContain("要以 http:// 或 https:// 开头");
  await device.fill("链接", "https://example.org/kitchen");
  await device.fill("其他成员", "did:zu:erin");
  await device.click("提交");
  const [project] = device.records("hack/project");
  expect(project?.body).toEqual({
    event: EVENT,
    title: "共享厨房排班",
    about: "谁做饭，一眼看清。",
    link: "https://example.org/kitchen",
    members: [DAN, "did:zu:erin"],
  });
  const projectRef = ref(DAN, project?.header.key ?? "");
  expect(await device.text()).toContain("共享厨房排班");
  await device.click("评分");
  expect(await device.text()).toContain("只有评委评分。");
  await device.click("结果");
  expect(await device.text()).toContain("尚未公布。");

  // The page reads again when Bob saves, so these are there before he does.
  device.seed(CAROL, { type: "hack/score", key: projectRef, to: CITY, body: { scores: [6, 4] } });
  // Not a judge: this score must not move the average.
  device.seed(MALLORY, { type: "hack/score", key: projectRef, to: CITY, body: { scores: [10, 10] } });
  device.as(BOB, ["curator"]);
  await device.open();
  await device.click("评分");
  await device.fill("创意", "8");
  await device.fill("完成度", "11");
  await expect(device.click("保存")).rejects.toThrow();
  await device.fill("完成度", "6");
  await device.click("保存");
  const mine = device.records("hack/score").find((r) => r.header.by === BOB);
  expect(mine?.header.key).toBe(projectRef);
  expect(mine?.body).toEqual({ scores: [8, 6] });
  expect(await device.text()).toContain("已评");

  device.as(ADA, ["coordinator"]);
  await device.open();
  await device.click("结果");
  expect(await device.text()).toContain("12.0 分");
  await device.click("公布名次");
  expect(device.records("hack/rank")[0]?.body).toEqual({ order: [projectRef] });

  device.as(DAN, ["curator"]);
  await device.open();
  const text = await device.text();
  expect(text).toContain("已公布");
  expect(text).toContain("第 1 名");
  expect(text).toContain("12.0 分");
  expect(text).not.toContain("公布名次");
});

test("a setup signed by someone other than the host opens nothing", async () => {
  const device = city();
  device.seed(MALLORY, { type: "hack/setup", key: EVENT, to: CITY, body: { criteria: ["创意"], judges: [MALLORY], open: true } });
  device.as(DAN, ["curator"]);
  await device.open();
  const text = await device.text();
  expect(text).toContain("还没有黑客松。");
  expect(text).not.toContain("开设");
  await device.open(`setup/${EVENT}`);
  expect(await device.text()).toContain("只有主办能设置。");
});

test("a project by someone who did not join and a ranking by a non-host are not honoured", async () => {
  const device = city();
  device.seed(ADA, { type: "hack/setup", key: EVENT, to: CITY, body: { criteria: ["创意"], judges: [BOB], open: false } });
  device.seed(DAN, { type: "hack/project", key: "p1", to: CITY, body: { event: EVENT, title: "真项目", about: "", members: [DAN] } });
  device.seed(MALLORY, {
    type: "hack/project",
    key: "p2",
    to: CITY,
    body: { event: EVENT, title: "没报名的项目", about: "", members: [] },
  });
  device.seed(MALLORY, { type: "hack/rank", key: EVENT, to: CITY, body: { order: [ref(MALLORY, "p2")] } });
  device.as(MALLORY, ["curator"]);
  await device.open(`h/${EVENT}`);
  const text = await device.text();
  expect(text).toContain("真项目");
  expect(text).not.toContain("没报名的项目");
  expect(text).toContain("提交已关闭。");
  expect(text).not.toContain("提交项目");
  await device.click("结果");
  expect(await device.text()).toContain("尚未公布。");
});
