// What 黑客松 hands to its views: one hackathon folded from the records by
// V0.2's rules, read at once, and actions that are refused here when the
// person may not take them.

import { ref } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { HackEvent, HackProjectInput } from "@pol/app-kit/views/hack";
import { expect, test } from "vitest";
import type { Desk } from "../src/desk.ts";
import * as hack from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host"; // the event's host, a coordinator
const TEAM_A = "did:zu:team-a"; // coming; hands in a project
const TEAM_B = "did:zu:team-b"; // coming; invited into it
const TEAM_C = "did:zu:team-c"; // coming; hands in another
const JUDGE_1 = "did:zu:judge-1";
const JUDGE_2 = "did:zu:judge-2";
const STRANGER = "did:zu:stranger";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const EVENT = ref(HOST, "hk");

function city(options: { offline?: boolean } = {}) {
  const device = start(hack, { me: HOST, roles: ["coordinator"], now: NOW, ...options });
  device.office("coordinator", [HOST]);
  device.seed(HOST, {
    type: "ev/event",
    key: "hk",
    to: CITY,
    at: NOW - HOUR,
    body: { title: "周末黑客松", start: NOW, end: NOW + 48 * HOUR, place: "工坊", about: "" },
  });
  for (const who of [TEAM_A, TEAM_B, TEAM_C, JUDGE_1])
    device.seed(who, { type: "ev/join", key: EVENT, to: CITY, at: NOW - HOUR, body: {} });
  const api = device.shown()?.api as Desk;
  expect(device.shown()?.view).toBe("hack");
  return { device, api };
}

const eventOf = (api: Desk): HackEvent => {
  const e = api.world().get(EVENT);
  if (!e) throw new Error("the event was not read");
  return e;
};
const project = (title: string, team: string[] = []): HackProjectInput => ({ title, line: "", about: "", team, links: [], files: [] });
const criteria = [
  { name: "创意", w: 2 },
  { name: "完成度", w: 1 },
];

test("a host sets up, teams hand in, judges mark, and the ranking is the judges' weighted means", async () => {
  const { device, api } = city();
  await api.refresh();
  const e = eventOf(api);
  expect(api.state(e).on).toBe(false);
  expect(api.runs(e)).toBe(true);
  await api.setup(e, { on: true, mode: "score", criteria, judges: [JUDGE_1, JUDGE_2], due: NOW + 24 * HOUR, team: 3 });
  expect(device.records("hack/setup")[0]?.body).toEqual({
    criteria: ["创意", "完成度"],
    weights: [2, 1],
    judges: [JUDGE_1, JUDGE_2],
    open: true,
    on: true,
    mode: "score",
    due: NOW + 24 * HOUR,
    team: 3,
  });
  const x0 = api.state(eventOf(api));
  expect(x0.on).toBe(true);
  expect(x0.criteria).toEqual(criteria);
  expect(x0.publishers).toEqual([HOST]);

  device.as(TEAM_A);
  await api.refresh();
  expect(api.canSubmit(eventOf(api))).toBe(true);
  const kitchen = await api.submit(eventOf(api), {
    ...project("共享厨房", [TEAM_B]),
    line: "谁做饭，一眼看清",
    links: [
      { url: "https://example.org/kitchen", name: "" },
      { url: "javascript:alert(1)", name: "" },
    ],
  });
  expect(kitchen.startsWith(`${TEAM_A}~`)).toBe(true);
  expect(device.records("hack/project")[0]?.body).toMatchObject({
    event: EVENT,
    title: "共享厨房",
    line: "谁做饭，一眼看清",
    members: [TEAM_A, TEAM_B],
    links: [{ url: "https://example.org/kitchen", name: "" }],
    link: "https://example.org/kitchen",
  });
  // In a project already: no second one.
  expect(api.canSubmit(eventOf(api))).toBe(false);
  await expect(api.submit(eventOf(api), project("另一个"))).rejects.toThrow("你已在一个项目中");

  // Invited, not in it until they join.
  device.as(TEAM_B);
  await api.refresh();
  let x = api.state(eventOf(api));
  expect([...(x.byId.get(kitchen)?.members ?? [])]).toEqual([TEAM_A]);
  await api.join(eventOf(api), kitchen);
  x = api.state(eventOf(api));
  expect([...(x.byId.get(kitchen)?.members ?? [])]).toEqual([TEAM_A, TEAM_B]);

  device.as(TEAM_C);
  device.tick(60_000);
  const garden = await api.submit(eventOf(api), project("社区菜园"));

  // Someone who is not a judge may not mark.
  await expect(api.score(eventOf(api), garden, [5, 5])).rejects.toThrow("仅评委可评分");

  device.as(JUDGE_1);
  await api.refresh();
  await api.score(eventOf(api), kitchen, [5, 3]);
  await api.score(eventOf(api), garden, [3, 3]);
  await expect(api.score(eventOf(api), garden, [6, 3])).rejects.toThrow();
  device.as(JUDGE_2);
  await api.score(eventOf(api), kitchen, [4, 4]);

  device.as(HOST, ["coordinator"]);
  await api.refresh();
  x = api.state(eventOf(api));
  // 共享厨房: (5·2+3)/3 = 13/3 and (4·2+4)/3 = 4, averaged; 社区菜园: 3 from one judge.
  const rows = x.results();
  expect(rows.map((r) => [r.title, r.place, r.judges])).toEqual([
    ["共享厨房", 1, 2],
    ["社区菜园", 2, 1],
  ]);
  expect(rows[0]?.score).toBeCloseTo((13 / 3 + 4) / 2, 9);
  expect(rows[1]?.score).toBe(3);

  // A team member cannot publish; the host can, once.
  device.as(TEAM_A);
  await expect(api.publish(eventOf(api))).rejects.toThrow();
  device.as(HOST, ["coordinator"]);
  await api.publish(eventOf(api));
  expect(device.records("hack/open")[0]?.body).toEqual({ ids: [...x.scores.values()].map((s) => s.id) });
  x = api.state(eventOf(api));
  expect(x.open?.by).toBe(HOST);
  await expect(api.publish(eventOf(api))).rejects.toThrow("已公布结果");

  // A mark signed after publishing changes nothing, even when the judge's device lets it through.
  device.seed(JUDGE_2, { type: "hack/score", key: garden, to: CITY, at: NOW + 2 * HOUR, body: { scores: [5, 5] } });
  await api.refresh();
  expect(
    api
      .state(eventOf(api))
      .results()
      .map((r) => r.judges),
  ).toEqual([2, 1]);
});

test("in rank mode the judges' orders are Borda points; equal points share a place, and nobody ranks their own project", async () => {
  const { device, api } = city();
  device.seed(HOST, {
    type: "hack/setup",
    key: EVENT,
    to: CITY,
    at: NOW,
    body: { criteria: [], judges: [JUDGE_1, JUDGE_2, TEAM_C], open: true, mode: "rank" },
  });
  device.seed(TEAM_A, {
    type: "hack/project",
    key: "a",
    to: CITY,
    at: NOW + 1,
    body: { event: EVENT, title: "甲", about: "", members: [TEAM_A] },
  });
  device.seed(TEAM_B, {
    type: "hack/project",
    key: "b",
    to: CITY,
    at: NOW + 2,
    body: { event: EVENT, title: "乙", about: "", members: [TEAM_B] },
  });
  device.seed(TEAM_C, {
    type: "hack/project",
    key: "c",
    to: CITY,
    at: NOW + 3,
    body: { event: EVENT, title: "丙", about: "", members: [TEAM_C] },
  });
  const [a, b, c] = [ref(TEAM_A, "a"), ref(TEAM_B, "b"), ref(TEAM_C, "c")];
  device.seed(JUDGE_1, { type: "hack/rank", key: EVENT, to: CITY, at: NOW + 10, body: { order: [a, b, c] } });
  device.seed(JUDGE_2, { type: "hack/rank", key: EVENT, to: CITY, at: NOW + 10, body: { order: [b, a, c] } });
  // A judge who is in 丙: their own project is left out of their order.
  device.seed(TEAM_C, { type: "hack/rank", key: EVENT, to: CITY, at: NOW + 10, body: { order: [c, a, b] } });
  await api.refresh();
  const x = api.state(eventOf(api));
  expect(x.mode).toBe("rank");
  expect(x.criteria).toEqual([{ name: "", w: 1 }]);
  const rows = x.results();
  // 甲: 2+1+1 = 4; 乙: 1+2+0 = 3; 丙: 0+0 = 0, from two judges.
  expect(rows.map((r) => [r.title, r.score, r.place, r.judges])).toEqual([
    ["甲", 4, 1, 3],
    ["乙", 3, 2, 3],
    ["丙", 0, 3, 2],
  ]);
  expect(rows[0]?.by).toEqual([
    { judge: JUDGE_1, rank: 1, points: 2 },
    { judge: JUDGE_2, rank: 2, points: 1 },
    { judge: TEAM_C, rank: 1, points: 1 },
  ]);

  // The judge in 丙 now ranks only 丙, which leaves them nothing. Equal points share a place; the tie goes to more judges, then to who handed in first.
  device.seed(TEAM_C, { type: "hack/rank", key: EVENT, to: CITY, at: NOW + 20, body: { order: [c] } });
  await api.refresh();
  expect(
    api
      .state(eventOf(api))
      .results()
      .map((r) => [r.title, r.score, r.place]),
  ).toEqual([
    ["甲", 3, 1],
    ["乙", 3, 1],
    ["丙", 0, 3],
  ]);
});

test("only what the rules honour counts: setups by others, late hand-ins, marks from non-judges, out of range or on one's own project", async () => {
  const { device, api } = city();
  // Not the host, not a coordinator: opens nothing.
  device.seed(STRANGER, {
    type: "hack/setup",
    key: EVENT,
    to: CITY,
    at: NOW,
    body: { criteria: ["创意"], judges: [STRANGER], open: true },
  });
  await api.refresh();
  expect(api.state(eventOf(api)).on).toBe(false);
  device.as(STRANGER);
  await expect(api.setup(eventOf(api), { on: true, mode: "score", criteria, judges: [], due: NOW + HOUR, team: 5 })).rejects.toThrow(
    "仅主办和本城协调者可设置",
  );

  // pol's first setup (no `on`, no `due`): on, closing when the event ends.
  device.seed(HOST, {
    type: "hack/setup",
    key: EVENT,
    to: CITY,
    at: NOW + 1,
    body: { criteria: ["创意"], judges: [JUDGE_1, TEAM_A], open: true },
  });
  device.seed(TEAM_A, {
    type: "hack/project",
    key: "a",
    to: CITY,
    at: NOW + 2,
    body: { event: EVENT, title: "甲", about: "", members: [TEAM_A] },
  });
  // Not coming to the event: not a project.
  device.seed(STRANGER, {
    type: "hack/project",
    key: "s",
    to: CITY,
    at: NOW + 2,
    body: { event: EVENT, title: "外", about: "", members: [STRANGER] },
  });
  // After the deadline: not a project.
  device.seed(TEAM_B, {
    type: "hack/project",
    key: "late",
    to: CITY,
    at: NOW + 49 * HOUR,
    body: { event: EVENT, title: "迟", about: "", members: [TEAM_B] },
  });
  const a = ref(TEAM_A, "a");
  device.seed(STRANGER, { type: "hack/score", key: a, to: CITY, at: NOW + 3, body: { scores: [5] } });
  device.seed(TEAM_A, { type: "hack/score", key: a, to: CITY, at: NOW + 3, body: { scores: [5] } });
  device.seed(JUDGE_1, { type: "hack/score", key: a, to: CITY, at: NOW + 3, body: { scores: [8] } });
  await api.refresh();
  let x = api.state(eventOf(api));
  expect(x.on).toBe(true);
  expect(x.due).toBe(NOW + 48 * HOUR);
  expect(x.projects.map((p) => p.title)).toEqual(["甲"]);
  expect(x.scores.size).toBe(0);
  expect(x.results()[0]?.score).toBeNull();

  device.seed(JUDGE_1, { type: "hack/score", key: a, to: CITY, at: NOW + 4, body: { scores: [4] } });
  await api.refresh();
  x = api.state(eventOf(api));
  expect([...x.scores.keys()]).toEqual([`${JUDGE_1} ${a}`]);
  expect(x.closed()).toBe(false);
  device.tick(49 * HOUR);
  expect(api.state(eventOf(api)).closed()).toBe(true);
});

test("each person is in one project: joining another moves them; leaving and withdrawing take effect", async () => {
  const { device, api } = city();
  device.seed(HOST, { type: "hack/setup", key: EVENT, to: CITY, at: NOW, body: { criteria: ["创意"], judges: [JUDGE_1], open: true } });
  device.seed(TEAM_A, {
    type: "hack/project",
    key: "a",
    to: CITY,
    at: NOW - 20,
    body: { event: EVENT, title: "甲", about: "", members: [TEAM_A, TEAM_C] },
  });
  device.seed(TEAM_B, {
    type: "hack/project",
    key: "b",
    to: CITY,
    at: NOW - 10,
    body: { event: EVENT, title: "乙", about: "", members: [TEAM_B, TEAM_C] },
  });
  const [a, b] = [ref(TEAM_A, "a"), ref(TEAM_B, "b")];
  device.as(TEAM_C);
  await api.refresh();
  await api.join(eventOf(api), a);
  device.tick(1000);
  await api.join(eventOf(api), b);
  let x = api.state(eventOf(api));
  expect(x.memberOf.get(TEAM_C)).toBe(b);
  expect([...(x.byId.get(a)?.members ?? [])]).toEqual([TEAM_A]);
  device.tick(1000);
  await api.leave(eventOf(api), b);
  expect(device.records("hack/join").map((r) => [r.header.key, r.body])).toEqual([[EVENT, { project: b, off: true }]]);
  x = api.state(eventOf(api));
  expect(x.memberOf.has(TEAM_C)).toBe(false);

  // A member rewrites the whole project; the creator withdraws it.
  device.as(TEAM_B);
  await api.edit(eventOf(api), b, { ...project("乙二"), about: "改过" });
  expect(api.state(eventOf(api)).byId.get(b)).toMatchObject({ title: "乙二", about: "改过", team: [] });
  device.tick(1000);
  await api.withdraw(eventOf(api), b);
  expect(api.state(eventOf(api)).projects.map((p) => p.title)).toEqual(["甲"]);
  await expect(api.edit(eventOf(api), b, project("再来"))).rejects.toThrow("未找到项目");
});

test("with no way to the city a project and its deck are kept on this device and say so", async () => {
  const { device, api } = city({ offline: true });
  device.seed(HOST, { type: "hack/setup", key: EVENT, to: CITY, at: NOW, body: { criteria: ["创意"], judges: [JUDGE_1], open: true } });
  device.as(TEAM_A);
  await api.refresh();
  const id = await api.submit(eventOf(api), project("离线项目"));
  expect(api.state(eventOf(api)).byId.get(id)?.pending).toBe(true);
  device.online(true);
  await api.refresh();
  expect(api.state(eventOf(api)).byId.get(id)?.pending).toBe(false);

  // A deck kept while away waits on this device; its record carries the blob reference, so the host takes it later.
  device.online(false);
  const deck = await api.keepDeck(new Uint8Array([37, 80, 68, 70, 1]), "application/pdf");
  expect(device.files.get(deck.file)).toMatchObject({ type: "application/pdf", state: "pending" });
  const p = api.state(eventOf(api)).byId.get(id);
  if (!p) throw new Error("no project");
  await api.edit(eventOf(api), id, { title: p.title, line: "", about: "", team: [], links: [], files: [{ ...deck, name: "演示.pdf" }] });
  const edit = device.records("hack/edit")[0]?.body as { files: Record<string, unknown>[] };
  expect(edit.files[0]).toMatchObject({ file: deck.file, size: 5, type: "application/pdf", name: "演示.pdf", blob: { $type: "blob" } });
  expect(api.state(eventOf(api)).byId.get(id)?.files).toEqual([{ ...deck, name: "演示.pdf" }]);
  // Read back from this device, as the deck's view does.
  expect([...(await api.deckBytes({ ...deck, name: "演示.pdf" }))]).toEqual([37, 80, 68, 70, 1]);
  device.online(true);
  expect(device.files.get(deck.file)?.state).toBe("sent");
  // Only PDF and PPTX; and a file no one has cannot be read.
  await expect(api.keepDeck(new Uint8Array([1]), "image/png")).rejects.toThrow("仅支持 PDF 和 PPTX");
  await expect(api.deckBytes({ file: "0".repeat(64), size: 4, type: "application/pdf", name: "a.pdf" })).rejects.toThrow("无法读取此文件");
  // The city runs no link service here: there is no card, and nothing is asked.
  expect(api.linksOn()).toBe(false);
  expect(await api.linkCard("https://example.org")).toBeNull();
  expect(api.kind("application/pdf")).toBe("pdf");
});

test("link cards come from the city's link service; a co-host on the event's host list runs the hackathon too", async () => {
  const device = start(hack, {
    me: HOST,
    roles: [],
    now: NOW,
    services: {
      link: async (_call, input) => ({ url: input.url ?? "", kind: "page", title: " 项目主页 ", desc: "说明", site: "GitHub", image: "" }),
    },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "hk",
    to: CITY,
    at: NOW - HOUR,
    body: { title: "周末黑客松", start: NOW, end: NOW + 48 * HOUR, place: "", about: "" },
  });
  device.seed(HOST, { type: "ev/hosts", key: EVENT, to: CITY, at: NOW - HOUR + 1, body: { hosts: [HOST, TEAM_C] } });
  const api = device.shown()?.api as Desk;
  await api.refresh();
  expect(api.linksOn()).toBe(true);
  expect(await api.linkCard("https://example.org/p")).toEqual({ title: "项目主页", desc: "说明", site: "GitHub" });
  expect(device.calls).toEqual([{ service: "link", call: "card", input: { url: "https://example.org/p" } }]);

  const e = eventOf(api);
  expect(e.hosts).toEqual([HOST, TEAM_C]);
  device.as(TEAM_C);
  expect(api.runs(e)).toBe(true);
  await api.setup(e, { on: true, mode: "score", criteria, judges: [JUDGE_1], due: NOW + 24 * HOUR, team: 3 });
  await api.refresh();
  expect(api.state(eventOf(api)).on).toBe(true);
  // Someone not on the list does not.
  device.as(STRANGER);
  expect(api.runs(eventOf(api))).toBe(false);
});

test("the app's own page, where no views are drawn, lists the hackathons and their projects", async () => {
  const { device } = city();
  await device.open();
  expect(await device.text()).toContain("暂无黑客松");

  const { device: later } = city();
  later.seed(HOST, { type: "hack/setup", key: EVENT, to: CITY, at: NOW, body: { criteria: ["创意"], judges: [JUDGE_1], open: true } });
  later.seed(TEAM_A, {
    type: "hack/project",
    key: "a",
    to: CITY,
    at: NOW + 1,
    body: { event: EVENT, title: "甲", about: "", members: [TEAM_A] },
  });
  await later.open();
  expect(await later.text()).toContain("1 个项目");
  await later.click("周末黑客松");
  expect(later.path()).toBe(`h/${EVENT}`);
  await later.open();
  expect(await later.text()).toContain("甲");
});
