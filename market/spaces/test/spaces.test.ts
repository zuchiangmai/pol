import {
  checkUnit,
  claimCode,
  decodePathsSnapshot,
  encodePathsSnapshot,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  unwrapOutcome,
} from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, INVITE_TYPE, recordCid, sha256, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as eventsApp from "../../events/src/index.ts";
import type { EventsModel } from "../../events/src/model.ts";
import * as podcastApp from "../../podcast/src/index.ts";
import type { PodcastModel } from "../../podcast/src/model.ts";
import * as spacesApp from "../src/index.ts";
import type { SpacesModel } from "../src/model.ts";
import { spaceFormsUnit, spacesUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 10, 25, 6, 20);
const H = 3_600_000;

test("coordinators and curators manage spaces; unauthorized space/item records are ignored", async () => {
  const device = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["curator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  const model = device.model<SpacesModel>("spaces");

  device.seed("did:zu:mallory", {
    type: "space/item",
    key: "fake",
    to: "did:zu:city",
    at: NOW - 30_000,
    body: { name: "假空间", kind: "room", rule: "direct" },
  });
  await device.settle();
  expect(model.sources.board.getSnapshot().spaces).toEqual([]);

  const podcastId = (
    await unwrapOutcome(
      model.commands.saveSpace.run({
        name: "  播客室  ",
        place: "二楼内侧",
        kind: "room",
        cap: 4,
        hours: "09:00–22:00",
        rule: "review",
        about: "四支话筒、调音台、隔音间",
      }),
    )
  ).id;
  const boothId = (
    await unwrapOutcome(
      model.commands.saveSpace.run({
        name: "电话亭 1",
        place: "二楼走廊",
        kind: "room",
        cap: 1,
        rule: "direct",
      }),
    )
  ).id;

  const snap1 = model.sources.board.getSnapshot();
  expect(snap1.canManage).toBe(true);
  expect(snap1.spaces.map((s) => [s.id, s.name, s.rule, s.cap])).toEqual([
    [podcastId, "播客室", "review", 4],
    [boothId, "电话亭 1", "direct", 1],
  ]);

  await unwrapOutcome(model.commands.removeSpace.run({ id: boothId }));
  expect(model.sources.board.getSnapshot().spaces.map((s) => s.id)).toEqual([podcastId]);

  const resident = start(spacesApp, { me: "did:zu:bob", residents: ["did:zu:bob"], now: NOW });
  const residentModel = resident.model<SpacesModel>("spaces");
  await resident.settle();
  await expect(unwrapOutcome(residentModel.commands.saveSpace.run({ name: "私建房间", kind: "room", rule: "direct" }))).rejects.toThrow(
    "Only coordinators or curators can manage spaces.",
  );
});

test("direct booking, review request, conflict rejection, and deterministic concurrent tie-breaking", async () => {
  const resDevice = start(spacesApp, {
    me: "did:zu:bob",
    residents: ["did:zu:ada", "did:zu:bob", "did:zu:cal"],
    now: NOW,
  });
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

  await unwrapOutcome(
    resModel.commands.book.run({
      space: "booth",
      start: NOW + H,
      end: NOW + 2 * H,
      title: "远程周会",
    }),
  );
  expect(resModel.sources.board.getSnapshot().holds.map((h) => [h.space, h.title, h.standing])).toEqual([["booth", "远程周会", "ok"]]);
  await expect(
    unwrapOutcome(
      resModel.commands.book.run({
        space: "booth",
        start: NOW + H + 1_800_000,
        end: NOW + 2 * H + 1_800_000,
        title: "重叠电话",
      }),
    ),
  ).rejects.toThrow("This time slot is already booked.");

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

  expect(await curModel.commands.approve.run({ city: "did:zu:city", id: "did:zu:bob~req1" })).toMatchObject({
    ok: true,
    data: { id: "did:zu:bob~req1", decision: "approve" },
  });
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

  const roomId = (await unwrapOutcome(model.commands.saveSpace.run({ name: "讨论室", kind: "room", rule: "direct", cap: 6 }))).id;
  await unwrapOutcome(model.commands.book.run({ space: roomId, start: NOW + H, end: NOW + 2 * H, title: "离线排期" }));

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
    unwrapOutcome(
      evModel.commands.create.run({
        title: "撞车沙龙",
        place: "讨论室",
        space: "sp-meet",
        start: NOW + 2 * H,
        end: NOW + 3 * H,
        tz: "UTC",
        scope: "public",
      }),
    ),
  ).rejects.toThrow("This time is already taken (08:20–09:20).");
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

  let state = unit.init();
  for (const r of [
    mk("did:zu:ada", "space/item", "s1", NOW - 20_000, { name: "播客室", kind: "room", rule: "review", cap: 4 }),
    mk("did:zu:bob", "space/hold", "h1", NOW - 15_000, { space: "s1", start: NOW + H, end: NOW + 2 * H, title: "试录" }),
    mk("did:zu:ada", "space/review", "did:zu:bob~h1", NOW - 5_000, { ok: true }),
  ]) {
    state = unit.apply(state, r);
  }
  const encoded = encodePathsSnapshot(state);
  expect(encoded).toBeInstanceOf(Uint8Array);
  const decoded = decodePathsSnapshot(encoded as Uint8Array);
  expect(decoded).toBeDefined();
  const cityView = {
    did: city,
    label: "本城",
    me: "did:zu:ada",
    resident: true,
    roles: ["coordinator" as const],
    residents: ["did:zu:ada", "did:zu:bob"],
    holders: { coordinator: ["did:zu:ada"], curator: [], inviter: [] },
    loaded: true,
  };
  expect(unit.view(decoded as typeof state).fold(cityView)).toEqual(unit.view(state).fold(cityView));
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

  const podId = initial.spaces[1]?.id ?? "";
  const livingId = initial.spaces[0]?.id ?? "";
  await unwrapOutcome(model.commands.saveSpace.run({ id: podId, name: "播客室", kind: "room", rule: "review", cap: 4 }));
  await unwrapOutcome(model.commands.removeSpace.run({ id: livingId }));
  await dev.settle();

  expect(model.sources.board.getSnapshot().spaces.map((s) => [s.id, s.name, s.rule, s.cap])).toEqual([[podId, "播客室", "review", 4]]);
});

test("spaceFormsUnit is order-invariant and spaces reviewHold inspects screening forms, approves or rejects with reason, and releases slots", async () => {
  const city = "did:zu:city";
  const cityView = {
    did: city,
    label: "本城",
    me: "did:zu:ada",
    resident: true,
    roles: ["coordinator"] as const,
    residents: ["did:zu:ada", "did:zu:bob"],
    holders: { coordinator: ["did:zu:ada"], curator: [], inviter: [] },
    loaded: true,
  };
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

  const formSlice = checkUnit(
    spaceFormsUnit(city),
    [
      mk("did:zu:bob", "form/entry", "en-1", NOW - 10_000, {
        form: "space-screen:podcast",
        target: "did:zu:bob~h1",
        ref: "did:zu:bob~h1",
        at: NOW - 10_000,
        answers: { topic: "对谈一期" },
      }),
    ],
    [mk("did:zu:ada", "other/kind", "x", NOW, { ok: true })],
  );
  expect(formSlice.fold(cityView).entries).toHaveLength(1);

  const reviewer = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    hangHost: true,
    offline: true,
  });
  const model = reviewer.model<SpacesModel>("spaces");
  await reviewer.settle();

  const podId = (
    await unwrapOutcome(
      model.commands.saveSpace.run({
        name: "隔音播客室",
        kind: "room",
        rule: "direct",
        screenForm: "space-screen:podcast",
      }),
    )
  ).id;
  await reviewer.settle();
  expect(model.sources.board.getSnapshot().spaces[0]?.screenForm).toBe("space-screen:podcast");
  const screen = await unwrapOutcome(model.commands.show.run({ id: podId }));
  expect(screen.screening?.scope).toBe("space-screen");
  expect(screen.screening?.fields.map((f) => f.id)).toContain("topic");
  expect(screen.screening).not.toHaveProperty("answers");

  await expect(
    unwrapOutcome(
      model.commands.book.run({
        space: podId,
        start: NOW + H,
        end: NOW + 2 * H,
        title: "缺筛查表单",
      }),
    ),
  ).rejects.toThrow();

  await unwrapOutcome(
    model.commands.book.run({
      space: podId,
      start: NOW + H,
      end: NOW + 2 * H,
      title: "测试对谈",
      answers: { topic: "开源硬件", background: "主播与两位工程参与者" },
    }),
  );
  await reviewer.settle();
  expect(model.sources.board.getSnapshot().holds[0]).toMatchObject({ standing: "wait", screen: true });

  const bobHoldKey = "h-bob-pod";
  const bobHoldId = `did:zu:bob~${bobHoldKey}`;
  reviewer.seed("did:zu:bob", {
    type: "space/hold",
    key: bobHoldKey,
    to: city,
    at: NOW - 5_000,
    body: {
      space: podId,
      start: NOW + 3 * H,
      end: NOW + 4 * H,
      title: "Bob 的播客录制",
      from: "podcast",
      screen: true,
    },
  });
  reviewer.seed("did:zu:bob", {
    type: "form/entry",
    key: "en-bob-pod",
    to: city,
    at: NOW - 5_000,
    body: {
      form: "space-screen:podcast",
      target: bobHoldId,
      ref: bobHoldId,
      at: NOW - 5_000,
      answers: {
        topic: "田野录音实战",
        background: "两位驻地创作者",
        outline: "https://example.org/ep-outline",
      },
    },
  });
  await reviewer.settle();

  const boardBefore = model.sources.board.getSnapshot();
  expect(boardBefore.screenEntries?.get(bobHoldId)?.answers).toMatchObject({
    topic: "田野录音实战",
    outline: "https://example.org/ep-outline",
  });

  expect(await model.commands.approve.run({ city, id: bobHoldId })).toMatchObject({
    ok: true,
    data: { id: bobHoldId, decision: "approve" },
  });
  await reviewer.settle();
  let boardMid = model.sources.board.getSnapshot();
  expect(boardMid.holds.find((h) => h.id === bobHoldId)?.standing).toBe("ok");
  expect(boardMid.screenEntries?.get(bobHoldId)?.status).toBe("ok");

  await expect(
    unwrapOutcome(
      model.commands.book.run({
        space: podId,
        start: NOW + 3 * H,
        end: NOW + 4 * H,
        title: "冲突预订",
        answers: { topic: "X", background: "Y" },
      }),
    ),
  ).rejects.toThrow("This time slot is already booked.");

  expect(await model.commands.reject.run({ city, id: bobHoldId, reason: "补充嘉宾授权说明后再试" })).toMatchObject({
    ok: true,
    data: { id: bobHoldId, decision: "decline" },
  });
  await reviewer.settle();
  boardMid = model.sources.board.getSnapshot();
  expect(boardMid.holds.find((h) => h.id === bobHoldId)).toMatchObject({
    standing: "no",
    why: "补充嘉宾授权说明后再试",
  });
  expect(boardMid.screenEntries?.get(bobHoldId)).toMatchObject({
    status: "no",
    note: "补充嘉宾授权说明后再试",
  });

  const rebooked = (
    await unwrapOutcome(
      model.commands.book.run({
        space: podId,
        start: NOW + 3 * H,
        end: NOW + 4 * H,
        title: "释放后重新预约",
        answers: { topic: "新话题", background: "团队已确认" },
      }),
    )
  ).key;
  expect(rebooked).toBeTruthy();

  const member = start(spacesApp, {
    me: "did:zu:bob",
    residents: ["did:zu:bob"],
    now: NOW,
  });
  const memberModel = member.model<SpacesModel>("spaces");
  await member.settle();
  expect(await memberModel.commands.approve.run({ city, id: bobHoldId })).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
});

test("a space review that took hold is not reported as failed when the screening write fails, and the screening follows it", async () => {
  const city = "did:zu:city";
  const reviewer = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
  });
  const model = reviewer.model<SpacesModel>("spaces");
  await reviewer.settle();
  const podId = (
    await unwrapOutcome(
      model.commands.saveSpace.run({ name: "隔音播客室", kind: "room", rule: "review", screenForm: "space-screen:podcast" }),
    )
  ).id;
  const holdId = "did:zu:bob~h-pod";
  reviewer.seed("did:zu:bob", {
    type: "space/hold",
    key: "h-pod",
    to: city,
    at: NOW - 5_000,
    body: { space: podId, start: NOW + H, end: NOW + 2 * H, title: "对谈", from: "podcast", screen: true },
  });
  reviewer.seed("did:zu:bob", {
    type: "form/entry",
    key: "en-pod",
    to: city,
    at: NOW - 5_000,
    body: {
      form: "space-screen:podcast",
      target: holdId,
      ref: holdId,
      at: NOW - 5_000,
      answers: { topic: "田野录音", background: "两位" },
    },
  });
  await reviewer.settle();
  expect(model.sources.board.getSnapshot().screenEntries?.get(holdId)?.status).toBe("wait");

  const write = reviewer.ctx.store.write.bind(reviewer.ctx.store);
  vi.spyOn(reviewer.ctx.store, "write").mockImplementation(async (input) => {
    if (input.type === "form/review") throw new Error("screening write failed");
    return write(input);
  });
  expect(await model.commands.reject.run({ city, id: holdId, reason: "补充大纲" })).toMatchObject({
    ok: true,
    data: { id: holdId, decision: "decline" },
  });
  await reviewer.settle();
  const board = model.sources.board.getSnapshot();
  expect(reviewer.records("form/review")).toHaveLength(0);
  expect(board.holds.find((h) => h.id === holdId)).toMatchObject({ standing: "no", why: "补充大纲" });
  expect(board.screenEntries?.get(holdId)).toMatchObject({ status: "no", note: "补充大纲" });
  vi.restoreAllMocks();
});

test("cross-plugin podcast booking appears in spaces review queue, delegated steward approves it and uploads exhibition photos", async () => {
  const city = "did:zu:city";
  const coordDev = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:steward", "did:zu:bob"],
    now: NOW,
  });
  const coordSpaces = coordDev.model<SpacesModel>("spaces");
  await coordDev.settle();

  const stewardSlug = (
    await unwrapOutcome(
      coordSpaces.commands.saveBadge.run({
        slug: "podcast-steward",
        title: "播客主理",
        about: "负责播客录音室日常排期与展览陈列",
      }),
    )
  ).slug;
  expect(stewardSlug).toBe("podcast-steward");
  await unwrapOutcome(coordSpaces.commands.grantBadge.run({ badge: "podcast-steward", subject: "did:zu:steward", note: "驻地主理" }));

  const uploaded = await unwrapOutcome(
    coordSpaces.commands.uploadPhoto.run({
      bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]),
      type: "image/png",
      caption: "录音台实景",
    }),
  );
  expect(uploaded.cid).toBeTruthy();

  const studioId = (
    await unwrapOutcome(
      coordSpaces.commands.saveSpace.run({
        name: "光影录音室",
        place: "二楼西侧",
        kind: "room",
        category: "studio",
        cap: 4,
        rule: "review",
        exhibition: "清迈声音地景展",
        highlights: ["Shure SM7B × 4", "浮筑声学隔音"],
        photos: [
          { cid: uploaded.cid, mime: uploaded.mime, size: uploaded.size, ...(uploaded.caption ? { caption: uploaded.caption } : {}) },
        ],
        stewardBadge: "podcast-steward",
      }),
    )
  ).id;
  await coordDev.settle();

  const copyRecords = (from: typeof coordDev, to: typeof coordDev, types: readonly string[]): void => {
    for (const type of types) {
      for (const r of from.records(type)) {
        if (!r.body) continue;
        to.seed(r.header.by, { type: r.header.type, key: r.header.key, to: city, at: Number(r.header.at), body: r.body });
      }
    }
  };

  const podDev = start(podcastApp, {
    me: "did:zu:bob",
    residents: ["did:zu:ada", "did:zu:steward", "did:zu:bob"],
    now: NOW + 1_000,
  });
  podDev.office("coordinator", ["did:zu:ada"]);
  copyRecords(coordDev, podDev, ["space/item"]);
  const podModel = podDev.model<PodcastModel>("podcast");
  await podDev.settle();

  expect(podModel.sources.studio.getSnapshot().room?.spaces.map((s) => s.id)).toEqual([studioId]);
  const booked = await unwrapOutcome(
    podModel.commands.bookRoom.run({
      spaceId: studioId,
      start: NOW + 2 * H,
      end: NOW + 4 * H,
      title: "独立书店口述史录制",
      answers: {
        topic: "清迈旧城独立书店生态",
        background: "驻地作者林默与店主访谈",
        outline: "https://example.org/bookstore-ep",
        equipment: "需要双机位与四支话筒",
      },
    }),
  );
  await podDev.settle();
  expect(podModel.sources.studio.getSnapshot().room?.mine[0]?.hold.standing).toBe("wait");

  const stewardDev = start(spacesApp, {
    me: "did:zu:steward",
    residents: ["did:zu:ada", "did:zu:steward", "did:zu:bob"],
    now: NOW + 2_000,
  });
  stewardDev.office("coordinator", ["did:zu:ada"]);
  copyRecords(coordDev, stewardDev, ["id/badge", "id/grant", "space/item", "space/policy"]);
  copyRecords(podDev, stewardDev, ["space/hold", "form/entry"]);
  const stewardSpaces = stewardDev.model<SpacesModel>("spaces");
  await stewardDev.settle();

  const stewardSnap = stewardSpaces.sources.board.getSnapshot();
  expect(stewardSnap.canManage).toBe(true);
  expect(stewardSnap.canManageCity).toBe(false);
  expect(stewardSpaces.tile.getSnapshot()).toEqual({ waiting: 1 });
  expect(stewardSnap.spaces[0]?.exhibition).toBe("清迈声音地景展");
  expect(stewardSnap.spaces[0]?.photos).toHaveLength(1);

  const pendingHold = stewardSnap.holds.find((h) => h.id === booked.holdId);
  expect(pendingHold).toMatchObject({
    from: "podcast",
    standing: "wait",
    title: "独立书店口述史录制",
  });
  expect(stewardSnap.screenEntries?.get(booked.holdId)?.answers).toMatchObject({
    topic: "清迈旧城独立书店生态",
    outline: "https://example.org/bookstore-ep",
  });

  await unwrapOutcome(
    stewardSpaces.commands.saveSpace.run({
      id: studioId,
      name: "光影录音室",
      kind: "room",
      category: "studio",
      rule: "review",
      exhibition: "二期展出 · 雨季田野录音档案",
    }),
  );
  expect(await stewardSpaces.commands.approve.run({ city, id: booked.holdId })).toMatchObject({
    ok: true,
    data: { id: booked.holdId, decision: "approve" },
  });
  await stewardDev.settle();
  expect(stewardSpaces.sources.board.getSnapshot().spaces[0]?.exhibition).toBe("二期展出 · 雨季田野录音档案");

  copyRecords(coordDev, podDev, ["id/badge", "id/grant", "space/policy"]);
  copyRecords(stewardDev, podDev, ["space/review"]);
  await podDev.settle();
  expect(podModel.sources.studio.getSnapshot().room?.mine[0]?.hold.standing).toBe("ok");
});

test("badge credential unlocks instant booking, door QR verifies check-in proof, and missed check-in pauses instant access", async () => {
  const city = "did:zu:city";
  const adaDev = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:cal", "did:zu:dan"],
    now: NOW,
  });
  const adaModel = adaDev.model<SpacesModel>("spaces");
  await adaDev.settle();

  await unwrapOutcome(adaModel.commands.saveBadge.run({ slug: "audio-cert", title: "音频证" }));
  await unwrapOutcome(adaModel.commands.grantBadge.run({ badge: "audio-cert", subject: "did:zu:cal" }));

  const roomId = (
    await unwrapOutcome(
      adaModel.commands.saveSpace.run({
        name: "合成器工坊",
        kind: "room",
        category: "studio",
        rule: "review",
        graceMin: 15,
        cooldownDays: 7,
        access: {
          baseGroup: "resident",
          needAny: ["badge:audio-cert"],
          pauseCooldown: true,
        },
      }),
    )
  ).id;
  await adaDev.settle();
  const qrToken = (await unwrapOutcome(adaModel.commands.venueQr.run({ space: roomId }))).token;
  expect(qrToken.startsWith(`zsp1:${roomId}:`)).toBe(true);

  const calDev = start(spacesApp, {
    me: "did:zu:cal",
    residents: ["did:zu:ada", "did:zu:cal", "did:zu:dan"],
    now: NOW,
  });
  calDev.office("coordinator", ["did:zu:ada"]);
  for (const type of ["id/badge", "id/grant", "space/item", "space/policy"] as const) {
    for (const r of adaDev.records(type)) {
      if (!r.body) continue;
      calDev.seed(r.header.by, { type: r.header.type, key: r.header.key, to: city, at: Number(r.header.at), body: r.body });
    }
  }
  const calModel = calDev.model<SpacesModel>("spaces");
  await calDev.settle();

  expect(calModel.sources.board.getSnapshot().accessBySpace?.get(roomId)?.instant).toBe(true);
  const holdKey1 = (
    await unwrapOutcome(
      calModel.commands.book.run({
        space: roomId,
        start: NOW + H,
        end: NOW + 2 * H,
        title: "模块化合成排练",
      }),
    )
  ).key;
  await calDev.settle();
  const holdId1 = `did:zu:cal~${holdKey1}`;
  expect(calModel.sources.board.getSnapshot().holds.find((h) => h.id === holdId1)?.standing).toBe("ok");

  calDev.tick(H + 5 * 60_000);
  await expect(unwrapOutcome(calModel.commands.checkIn.run({ id: holdId1, qrToken: "zsp1:wrong:00" }))).rejects.toThrow(
    "Invalid check-in code.",
  );
  await unwrapOutcome(calModel.commands.checkIn.run({ id: holdId1, qrToken }));
  await calDev.settle();
  expect(calModel.sources.board.getSnapshot().holds.find((h) => h.id === holdId1)?.checkedIn).toBe(true);

  const holdKey2 = (
    await unwrapOutcome(
      calModel.commands.book.run({
        space: roomId,
        start: NOW + 3 * H,
        end: NOW + 4 * H,
        title: "午后混音",
      }),
    )
  ).key;
  await calDev.settle();
  expect(calModel.sources.board.getSnapshot().holds.find((h) => h.id === `did:zu:cal~${holdKey2}`)?.standing).toBe("ok");

  calDev.tick(2 * H + 15 * 60_000);
  const holdKey3 = (
    await unwrapOutcome(
      calModel.commands.book.run({
        space: roomId,
        start: NOW + 6 * H,
        end: NOW + 7 * H,
        title: "未签到后的新预约",
      }),
    )
  ).key;
  await calDev.settle();
  const afterMiss = calModel.sources.board.getSnapshot();
  expect(afterMiss.accessBySpace?.get(roomId)).toMatchObject({ instant: false, blockedByCooldown: true });
  expect(afterMiss.holds.find((h) => h.id === `did:zu:cal~${holdKey3}`)?.standing).toBe("wait");
});

test("open did:seat is selectable for space policy badge grants and transfers management and instant access on seat/claim", async () => {
  const secret = new Uint8Array(32).fill(6);
  const dev = start(spacesApp, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const model = dev.model<SpacesModel>("spaces");
  dev.office("coordinator", ["did:zu:ada"]);
  dev.seed("did:zu:ada", {
    type: INVITE_TYPE,
    key: seatInviteKey("bob"),
    to: "did:zu:city",
    at: NOW,
    body: { hash: sha256(secret), seat: seatLock(secret), until: NOW + 86_400_000 },
  });
  const invCid = String(dev.records(INVITE_TYPE)[0]?.cid);
  const standIn = seatDid(invCid);
  await dev.settle();

  expect(model.sources.board.getSnapshot().residents).toContain(standIn);
  const badgeSlug = (await unwrapOutcome(model.commands.saveBadge.run({ title: "Studio Steward", slug: "studio-steward" }))).slug;
  const spaceId = (
    await unwrapOutcome(
      model.commands.saveSpace.run({
        name: "Podcast Room",
        kind: "room",
        rule: "review",
        stewardBadge: badgeSlug,
        access: { baseGroup: "resident", needAny: [`badge:${badgeSlug}`], pauseCooldown: false },
      }),
    )
  ).id;
  await unwrapOutcome(model.commands.grantBadge.run({ badge: badgeSlug, subject: standIn }));
  await dev.settle();

  expect(
    model.sources.board
      .getSnapshot()
      .cohorts?.badges.find((b) => b.slug === badgeSlug)
      ?.holders.map((h) => h.subject),
  ).toEqual([standIn]);

  dev.seed("did:zu:bob", {
    type: SEAT_CLAIM_TYPE,
    key: invCid,
    to: "did:zu:city",
    at: NOW + 1_000,
    body: { code: claimCode(secret) },
  });
  dev.as("did:zu:bob");
  await dev.settle();

  const afterClaim = model.sources.board.getSnapshot();
  expect(afterClaim.accessBySpace?.get(spaceId)).toMatchObject({ canManage: true, instant: true });
  dev.dispose();
});
