// Tests for `@pol-market/spaces` model, `spacesUnit` order-invariance, offline
// local-first writes, and cross-plugin coordination with `@pol-market/events`.

import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as eventsApp from "../../events/src/index.ts";
import type { EventsModel } from "../../events/src/model.ts";
import * as spacesApp from "../src/index.ts";
import type { SpacesModel } from "../src/model.ts";
import { spacesUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 10, 25, 6, 20); // 14:20 in UTC+8
const H = 3_600_000;

test("coordinators and curators manage spaces; unauthorized space/item records are ignored", async () => {
  const device = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["curator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  const model = device.model<SpacesModel>("spaces");

  // Unauthorized record from someone without office does not count.
  device.seed("did:zu:mallory", {
    type: "space/item",
    key: "fake",
    to: "did:zu:city",
    at: NOW - 30_000,
    body: { name: "假空间", kind: "room", rule: "direct" },
  });
  await device.settle();
  expect(model.sources.board.getSnapshot().spaces).toEqual([]);

  const podcastId = await model.saveSpace({
    name: "  播客室  ",
    place: "二楼内侧",
    kind: "room",
    cap: 4,
    hours: "09:00–22:00",
    rule: "review",
    about: "四支话筒、调音台、隔音间",
  });
  const boothId = await model.saveSpace({
    name: "电话亭 1",
    place: "二楼走廊",
    kind: "room",
    cap: 1,
    rule: "direct",
  });

  const snap1 = model.sources.board.getSnapshot();
  expect(snap1.canManage).toBe(true);
  expect(snap1.spaces.map((s) => [s.id, s.name, s.rule, s.cap])).toEqual([
    [podcastId, "播客室", "review", 4],
    [boothId, "电话亭 1", "direct", 1],
  ]);

  // Removing a space writes `off: true` so it disappears from the active list.
  await model.removeSpace(boothId);
  expect(model.sources.board.getSnapshot().spaces.map((s) => s.id)).toEqual([podcastId]);

  // A regular resident cannot create or remove spaces.
  const resident = start(spacesApp, { me: "did:zu:bob", residents: ["did:zu:bob"], now: NOW });
  const residentModel = resident.model<SpacesModel>("spaces");
  await resident.settle();
  await expect(residentModel.saveSpace({ name: "私建房间", kind: "room", rule: "direct" })).rejects.toThrow("仅协调者或策展人可管理空间");
});

test("direct booking, review request, conflict rejection, and deterministic concurrent tie-breaking", async () => {
  const resDevice = start(spacesApp, {
    me: "did:zu:bob",
    residents: ["did:zu:ada", "did:zu:bob", "did:zu:cal"],
    now: NOW,
  });
  // Appoint ada as coordinator on bob's device.
  resDevice.office("coordinator", ["did:zu:ada"]);
  resDevice.seed("did:zu:ada", {
    type: "space/item",
    key: "booth",
    to: "did:zu:city",
    at: NOW - 90_000,
    body: { name: "电话亭 1", kind: "room", rule: "direct", cap: 1 },
  });
  resDevice.seed("did:zu:ada", {
    type: "space/item",
    key: "podcast",
    to: "did:zu:city",
    at: NOW - 80_000,
    body: { name: "播客室", kind: "room", rule: "review", cap: 4 },
  });
  const resModel = resDevice.model<SpacesModel>("spaces");
  await resDevice.settle();

  // 1. Direct space booking immediately becomes "ok" and blocks overlapping slots.
  await resModel.book({
    space: "booth",
    start: NOW + H,
    end: NOW + 2 * H,
    title: "远程周会",
  });
  expect(resModel.sources.board.getSnapshot().holds.map((h) => [h.space, h.title, h.standing])).toEqual([["booth", "远程周会", "ok"]]);
  await expect(
    resModel.book({
      space: "booth",
      start: NOW + H + 1_800_000,
      end: NOW + 2 * H + 1_800_000,
      title: "重叠电话",
    }),
  ).rejects.toThrow("该时段已有安排");

  // 2. Concurrent direct hold arriving from another device with a later timestamp loses deterministically.
  resDevice.seed("did:zu:cal", {
    type: "space/hold",
    key: "late",
    to: "did:zu:city",
    at: NOW + 5_000,
    body: { space: "booth", start: NOW + H, end: NOW + 2 * H, title: "并发晚到预订" },
  });
  await resDevice.settle();
  const boothHolds = resModel.sources.board.getSnapshot().holds.filter((h) => h.space === "booth");
  expect(boothHolds.map((h) => [h.title, h.standing])).toEqual([
    ["远程周会", "ok"],
    ["并发晚到预订", "no"],
  ]);

  // 3. Review space request starts as "wait"; coordinator approves on coordinator device.
  const curDevice = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  curDevice.seed("did:zu:ada", {
    type: "space/item",
    key: "podcast",
    to: "did:zu:city",
    at: NOW - 80_000,
    body: { name: "播客室", kind: "room", rule: "review", cap: 4 },
  });
  curDevice.seed("did:zu:bob", {
    type: "space/hold",
    key: "req1",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: { space: "podcast", start: NOW + 3 * H, end: NOW + 4 * H, title: "夜间对谈录制", from: "podcast" },
  });
  const curModel = curDevice.model<SpacesModel>("spaces");
  await curDevice.settle();
  expect(curModel.tile.getSnapshot()).toEqual({ waiting: 1 });

  await curModel.reviewHold("did:zu:bob~req1", true);
  expect(curModel.tile.getSnapshot()).toEqual({});
  expect(curModel.sources.board.getSnapshot().holds.map((h) => [h.id, h.standing])).toEqual([["did:zu:bob~req1", "ok"]]);
});

test("offline local-first writes mark pending until online sync settles, without extra city.refresh calls", async () => {
  const device = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    now: NOW,
    offline: true,
  });
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const model = device.model<SpacesModel>("spaces");
  await device.settle();

  const roomId = await model.saveSpace({ name: "讨论室", kind: "room", rule: "direct", cap: 6 });
  await model.book({ space: roomId, start: NOW + H, end: NOW + 2 * H, title: "离线排期" });

  const offlineSnap = model.sources.board.getSnapshot();
  expect(offlineSnap.spaces[0]?.pending).toBe(true);
  expect(offlineSnap.holds[0]?.pending).toBe(true);

  device.online(true);
  await device.settle();
  const onlineSnap = model.sources.board.getSnapshot();
  expect(onlineSnap.spaces[0]?.pending).toBe(false);
  expect(onlineSnap.holds[0]?.pending).toBe(false);
  expect(refresh).not.toHaveBeenCalled();
});

test("cross-plugin coordination: events read spaces/conflicts and appear on the spaces schedule", async () => {
  // 1. In spacesApp, an ev/event naming a space appears on the schedule automatically.
  const spDev = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  spDev.seed("did:zu:ada", {
    type: "space/item",
    key: "sp-hall",
    to: "did:zu:city",
    at: NOW - 50_000,
    body: { name: "主讲堂", kind: "public", rule: "review", cap: 80 },
  });
  spDev.seed("did:zu:ada", {
    type: "ev/event",
    key: "ev1",
    to: "did:zu:city",
    at: NOW - 20_000,
    body: {
      title: "协议设计研讨",
      start: NOW + 2 * H,
      end: NOW + 4 * H,
      place: "主讲堂",
      space: "sp-hall",
      about: "",
    },
  });
  const spModel = spDev.model<SpacesModel>("spaces");
  await spDev.settle();
  expect(spModel.sources.board.getSnapshot().holds.map((h) => [h.title, h.from, h.standing, h.eventHold])).toEqual([
    ["协议设计研讨", "events", "ok", true],
  ]);

  // 2. In eventsApp, city.spaces exposes the space and rejects creating a conflicting event in that space.
  const evDev = start(eventsApp, {
    me: "did:zu:bob",
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  evDev.office("coordinator", ["did:zu:ada"]);
  evDev.seed("did:zu:ada", {
    type: "space/item",
    key: "sp-meet",
    to: "did:zu:city",
    at: NOW - 60_000,
    body: { name: "讨论室", kind: "room", rule: "direct", cap: 8 },
  });
  evDev.seed("did:zu:ada", {
    type: "space/hold",
    key: "h1",
    to: "did:zu:city",
    at: NOW - 30_000,
    body: { space: "sp-meet", start: NOW + 2 * H, end: NOW + 3 * H, title: "已有预订" },
  });
  const evModel = evDev.model<EventsModel>("events");
  await evDev.settle();

  expect(evModel.sources.events.getSnapshot().city?.spaces?.map((s) => s.name)).toEqual(["讨论室"]);
  await expect(
    evModel.create({
      title: "撞车沙龙",
      place: "讨论室",
      space: "sp-meet",
      start: NOW + 2 * H,
      end: NOW + 3 * H,
      tz: "UTC",
      scope: "public",
      polis: "did:zu:city",
    }),
  ).rejects.toThrow("该时段已有安排");
});

test("spacesUnit is order-invariant and ignores unrelated records", () => {
  const city = "did:zu:city";
  const mk = (by: string, type: string, key: string, at: number, body?: ValueMap) => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      to: city,
      type,
      key,
      at,
      prev: [],
      body: body === undefined ? null : bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body };
  };
  const unit = spacesUnit(city);
  const slice = checkUnit(
    unit,
    [
      mk("did:zu:ada", "space/item", "s1", NOW - 30_000, { name: "旧播客室", kind: "room", rule: "review" }),
      mk("did:zu:ada", "space/item", "s1", NOW - 20_000, { name: "播客室", kind: "room", rule: "review", cap: 4 }),
      mk("did:zu:bob", "space/hold", "h1", NOW - 15_000, { space: "s1", start: NOW + H, end: NOW + 2 * H, title: "试录" }),
      mk("did:zu:ada", "space/review", "did:zu:bob~h1", NOW - 5_000, { ok: true }),
    ],
    [mk("did:zu:ada", "note/other", "n1", NOW, { text: "unrelated" })],
  );
  const folded = slice.fold({
    did: city,
    label: "本城",
    me: "did:zu:ada",
    resident: true,
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    holders: { coordinator: ["did:zu:ada"], curator: [], inviter: [] },
    loaded: true,
  });
  expect(folded.spaces.map((s) => s.name)).toEqual(["播客室"]);
  expect(folded.holds.map((h) => [h.title, h.standing])).toEqual([["试录", "ok"]]);
});

test("city usual places (ev/places) lift into spaces and upgrade or hide cleanly when edited", async () => {
  const dev = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  dev.seed("did:zu:ada", {
    type: "ev/places",
    key: "list",
    to: "did:zu:city",
    at: NOW - 40_000,
    body: { places: ["一楼客厅", "播客室"] },
  });
  dev.seed("did:zu:ada", {
    type: "ev/event",
    key: "ev-living",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: {
      title: "夜话",
      start: NOW + H,
      end: NOW + 2 * H,
      place: "一楼客厅",
      about: "",
    },
  });
  const model = dev.model<SpacesModel>("spaces");
  await dev.settle();

  const initial = model.sources.board.getSnapshot();
  expect(initial.spaces.map((s) => [s.name, s.kind, s.rule])).toEqual([
    ["一楼客厅", "public", "direct"],
    ["播客室", "room", "direct"],
  ]);
  expect(initial.holds.map((h) => [h.title, h.space])).toEqual([["夜话", initial.spaces[0]?.id]]);

  // Upgrading "播客室" to a review-required room keeps its key; removing "一楼客厅" hides it.
  const podId = initial.spaces[1]?.id ?? "";
  const livingId = initial.spaces[0]?.id ?? "";
  await model.saveSpace({ id: podId, name: "播客室", kind: "room", rule: "review", cap: 4 });
  await model.removeSpace(livingId);
  await dev.settle();

  expect(model.sources.board.getSnapshot().spaces.map((s) => [s.id, s.name, s.rule, s.cap])).toEqual([[podId, "播客室", "review", 4]]);
});
