import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";
import type { EventsModel } from "../src/model.ts";
import { eventKeyOf, eventPhase } from "../src/select.ts";
import { modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);
const body = (title: string, extra: object = {}) => ({ title, start: at(20, 19), end: at(20, 21), place: "天台", about: "", ...extra });

test("the calendar and one event read as V0.2's fold gave them, at once and from memory", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW });
  const api = device.model<EventsModel>("events");
  expect(snapOf(api).world.size).toBe(0);
  device.seed(HOST, {
    type: "ev/event",
    key: "k1",
    to: CITY,
    at: NOW - 60_000,
    body: body("读书会", {
      tz: "Asia/Shanghai",
      scope: "public",
      tags: ["读书"],
      plan: 20,
      agenda: [{ at: at(20, 20), title: "分享", who: "主讲" }],
    }),
  });
  device.seed(GUEST, { type: "ev/event", key: "k2", to: CITY, at: NOW - 30_000, body: body("夜跑") });
  let changes = 0;
  api.sources.events.subscribe(() => changes++);
  await device.settle();
  expect(changes).toBeGreaterThan(0);

  const e = one(api, `${HOST}~k1`);
  expect(e).toMatchObject({
    id: `${HOST}~k1`,
    host: HOST,
    title: "读书会",
    place: "天台",
    start: at(20, 19),
    end: at(20, 21),
    tz: "Asia/Shanghai",
    scope: "public",
    polis: CITY,
    state: "",
    review: "ok",
    everListed: true,
    hosts: [HOST],
    plan: 20,
    tags: ["读书"],
    agenda: [{ at: at(20, 20), title: "分享", who: "主讲" }],
    pending: false,
  });
  expect(e.going.size).toBe(0);
  expect(e.people.size).toBe(0);
  expect(one(api, `${GUEST}~k2`).review).toBe("ok");
  expect(snapOf(api).world).toBe(snapOf(api).world);
  expect(snapOf(api).me).toBe(HOST);
  expect(snapOf(api).city?.reviewer).toBe(true);
});

test("signing up: going at once, or waiting for a host when it asks; a host's no carries its reason; leaving takes it back", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;

  device.as(GUEST);
  await api.join(one(api, id));
  expect(device.records("ev/join").map((r) => [r.header.by, r.header.key])).toEqual([[GUEST, id]]);
  let p = one(api, id).people.get(GUEST);
  expect(p).toMatchObject({ status: "going", signup: "going", joinAt: NOW });
  expect(one(api, id).going.has(GUEST)).toBe(true);
  await api.join(one(api, id));
  expect(device.records("ev/join")).toHaveLength(1);

  await api.leave(one(api, id));
  expect(one(api, id).people.has(GUEST)).toBe(false);

  device.as(HOST, ["coordinator"]);
  await api.edit(one(api, id), { approve: true });
  expect(one(api, id).approve).toBe(true);
  device.tick(1000);
  device.as(GUEST);
  await api.join(one(api, id));
  expect(one(api, id).people.get(GUEST)?.status).toBe("pending");
  expect(await api.decide({ key: eventKeyOf(one(api, id)), whos: [GUEST], decision: "approve" })).toEqual({
    items: [{ who: GUEST, status: "failed", error: { code: "forbidden", retryable: false, messageKey: "Only hosts can do this." } }],
  });

  device.as(HOST, ["coordinator"]);
  device.tick(1000);
  await api.decide({ key: eventKeyOf(one(api, id)), whos: [GUEST], decision: "decline", reason: "  名额给了早报名的人  " });
  p = one(api, id).people.get(GUEST);
  expect(p).toMatchObject({ status: "rejected", why: "名额给了早报名的人", noBy: HOST });
  device.tick(1000);
  await api.decide({ key: eventKeyOf(one(api, id)), whos: [GUEST], decision: "approve" });
  expect(one(api, id).people.get(GUEST)).toMatchObject({ status: "going", okBy: HOST, why: "" });
  expect(
    one(api, id)
      .people.get(GUEST)
      ?.log.map((x) => x.k),
  ).toEqual(["join", "ok"]);

  device.as(GUEST);
  expect(snapOf(api).joinSeen.ids[id]).toBeUndefined();
  await api.look(id);
  expect(snapOf(api).joinSeen.ids[id]).toBe(`ok:${NOW + 3000}`);
  expect(device.kept.size).toBeGreaterThan(0);
});

test("a sign-up while live counts, after it ended does not, a full event takes no more, a cancelled one none", async () => {
  const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  device.office("coordinator", [HOST]);
  device.seed(HOST, { type: "ev/event", key: "full", to: CITY, at: NOW - 60_000, body: body("茶会", { cap: 1 }) });
  device.seed("did:zu:early", { type: "ev/join", key: `${HOST}~full`, to: CITY, at: NOW - 30_000, body: {} });
  device.seed(HOST, {
    type: "ev/event",
    key: "begun",
    to: CITY,
    at: NOW - 60_000,
    body: body("早操", { start: NOW - HOUR, end: NOW + HOUR }),
  });
  device.seed("did:zu:late", { type: "ev/join", key: `${HOST}~begun`, to: CITY, at: NOW - 1000, body: {} });
  device.seed(HOST, {
    type: "ev/event",
    key: "done",
    to: CITY,
    at: NOW - 3 * HOUR,
    body: body("昨晚", { start: NOW - 2 * HOUR, end: NOW - HOUR }),
  });
  device.seed("did:zu:after", { type: "ev/join", key: `${HOST}~done`, to: CITY, at: NOW - 1000, body: {} });
  device.seed(HOST, {
    type: "ev/event",
    key: "off",
    to: CITY,
    at: NOW - 60_000,
    body: body("取消了", { state: "cancelled", cancelled: true }),
  });
  device.seed("did:zu:third", { type: "ev/join", key: `${HOST}~full`, to: CITY, at: NOW - 20_000, body: {} });
  const api = await modelOn(device);

  const full = one(api, `${HOST}~full`);
  expect([...full.going.keys()]).toEqual(["did:zu:early"]);
  await expect(api.join(full)).rejects.toThrow("List full");
  expect([...one(api, `${HOST}~begun`).going.keys()]).toEqual(["did:zu:late"]);
  await api.join(one(api, `${HOST}~begun`));
  expect(one(api, `${HOST}~begun`).going.has(GUEST)).toBe(true);
  expect(one(api, `${HOST}~done`).people.size).toBe(0);
  await expect(api.join(one(api, `${HOST}~done`))).rejects.toThrow("Event ended");
  expect(one(api, `${HOST}~off`).state).toBe("cancelled");
  await expect(api.join(one(api, `${HOST}~off`))).rejects.toThrow("This event was canceled.");
  expect(device.records("ev/join").filter((r) => r.header.by === GUEST)).toHaveLength(1);
});

test("self check-in by venue QR works offline without host confirmation and rejects wrong codes or unapproved guests", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST], now: NOW });
  const api = await modelOn(device);
  const { id } = await api.create({
    title: "开放分享",
    place: "大厅",
    about: "",
    start: NOW - HOUR,
    end: NOW + HOUR,
    checkin: "self",
  });
  const created = one(api, id);
  expect(created.checkin).toBe("self");
  expect(created.checkinCode).not.toBe("");

  device.as(GUEST);
  device.online(false);
  await expect(api.selfCheckIn(one(api, id), "wrong-code")).rejects.toThrow("Invalid check-in QR code.");
  await api.selfCheckIn(one(api, id), created.checkinCode);
  const checked = one(api, id).people.get(GUEST);
  expect(checked).toMatchObject({ status: "checked", kind: "self" });
  expect(one(api, id).here.get(GUEST)?.pending).toBe(true);
  device.online(true);
  await device.settle();
  expect(one(api, id).here.get(GUEST)?.pending).toBe(false);

  device.as(HOST, ["coordinator"]);
  const { id: gatedId } = await api.create({
    title: "闭门讨论",
    place: "小厅",
    about: "",
    start: NOW - HOUR,
    end: NOW + HOUR,
    approve: true,
    checkin: "self",
  });
  const gated = one(api, gatedId);
  device.as(GUEST);
  await expect(api.selfCheckIn(gated, gated.checkinCode)).rejects.toThrow("Host approval is required before checking in.");
});

test("a sign-up written with no way to the city counts at once and says it waits", async () => {
  const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW, offline: true });
  device.office("coordinator", [HOST]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await modelOn(device);
  await api.join(one(api, `${HOST}~k1`));
  const e = one(api, `${HOST}~k1`);
  expect(e.people.get(GUEST)?.status).toBe("going");
  expect(e.going.get(GUEST)?.pending).toBe(true);

  device.online(true);
  await device.settle();
  expect(one(api, `${HOST}~k1`).going.get(GUEST)?.pending).toBe(false);
});

test("what waits for the kernel or has no service says so, and signs nothing", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await modelOn(device);
  const e = one(api, `${HOST}~k1`);
  await expect(api.checkIn(e, GUEST, { ticketCode: "not-a-ticket" })).rejects.toThrow(
    "This isn’t a ticket, or the ticket has been altered.",
  );
  expect(device.records("ev/seen")).toHaveLength(0);
  await expect(api.importFrom("luma", "https://lu.ma/x")).rejects.toThrow("Luma is not carried");
  expect(device.records("ev/event")).toHaveLength(1);
  expect(e.cover).toBe("");
});

test("making, editing and copying an event; resident and visitor events are listed by default", async () => {
  const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  const api = await modelOn(device);
  const { id } = await api.create({
    title: "  读书会  ",
    place: "天台",
    about: "带一本书。",
    start: at(20, 19),
    end: at(20, 21),
    tz: "Asia/Bangkok",
    scope: "public",
    tags: ["读书", "读书", "夜聊"],
    plan: 12,
    tint: "teal",
    motif: "dots",
  });
  const [made] = device.records("ev/event");
  expect(made?.header.to).toBe(CITY);
  expect(made?.body).toMatchObject({ title: "读书会", tz: "Asia/Bangkok", tags: ["读书", "夜聊"], plan: 12, tint: "teal", motif: "dots" });
  expect(id).toBe(`${GUEST}~${made?.header.key}`);
  expect(one(api, id)).toMatchObject({ host: GUEST, review: "ok", hosts: [GUEST], everListed: true });
  await expect(api.create({ title: "  ", start: at(20, 19) })).rejects.toMatchObject({ code: "invalid", field: "title" });
  await expect(api.create({ title: "倒着", start: at(20, 19), end: at(20, 18) })).rejects.toThrow(
    "Choose an end time after the start time.",
  );

  device.tick(1000);
  await api.edit(one(api, id), { place: "图书室", agenda: [{ at: at(20, 20), title: "分享", who: "主讲" }] });
  expect(device.records("ev/event")).toHaveLength(1);
  expect(one(api, id)).toMatchObject({ place: "图书室", tags: ["读书", "夜聊"], tz: "Asia/Bangkok", agenda: [{ title: "分享" }] });
  device.as(HOST);
  await expect(api.edit(one(api, id), { place: "别处" })).rejects.toThrow("Only hosts can do this.");

  device.as(GUEST);
  device.tick(1000);
  const { id: copy } = await api.copy(one(api, id), { title: "读书会", start: at(27, 19), end: at(27, 21), place: "图书室" });
  expect(copy).not.toBe(id);
  expect(one(api, copy)).toMatchObject({
    start: at(27, 19),
    agenda: [{ at: at(27, 20), title: "分享" }],
    tint: "teal",
    motif: "dots",
    plan: 12,
  });
});

test("creating an event with meeting link, all-day flag, series id, and co-hosts works offline and folds cleanly", async () => {
  const COHOST = "did:zu:cohost";
  const device = start(events, { me: GUEST, residents: [HOST, GUEST, COHOST], now: NOW, offline: true });
  const api = await modelOn(device);
  const { id } = await api.create({
    title: "线上圆桌",
    place: "主厅",
    link: "https://meeting.tencent.com/dm/xyz",
    allDay: true,
    series: "s-weekly-1",
    start: at(22, 0),
    end: at(22, 23),
    tz: "Asia/Bangkok",
    hosts: [GUEST, COHOST],
  });
  const e = one(api, id);
  expect(e).toMatchObject({
    title: "线上圆桌",
    place: "主厅",
    link: "https://meeting.tencent.com/dm/xyz",
    allDay: true,
    series: "s-weekly-1",
    hosts: [GUEST, COHOST],
    pending: true,
  });
});

test("hosts: any current account host can update hosts (including custom names), edit, close, and check people in", async () => {
  const COHOST = "did:zu:cohost";
  const device = start(events, { me: HOST, residents: [HOST, GUEST, COHOST], now: NOW });
  device.office("curator", ["did:zu:curator"]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  device.seed(COHOST, { type: "ev/edit", key: `${HOST}~k1`, to: CITY, at: NOW - 50_000, body: body("抢先改的") });
  device.seed("did:zu:stranger", { type: "ev/hosts", key: `${HOST}~k1`, to: CITY, at: NOW - 40_000, body: { hosts: ["did:zu:stranger"] } });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;
  expect(one(api, id).hosts).toEqual([HOST]);

  await api.setHosts(one(api, id), [HOST, COHOST, "清迈老城茶馆"]);
  expect(one(api, id).hosts).toEqual([HOST, COHOST, "清迈老城茶馆"]);
  expect(one(api, id).title).toBe("读书会");

  device.as("did:zu:stranger");
  await expect(api.setHosts(one(api, id), ["did:zu:stranger"])).rejects.toThrow(
    "Only hosts and this city’s curators and coordinators can change the hosts.",
  );

  device.as(COHOST);
  device.tick(1000);
  await api.edit(one(api, id), { title: "读书夜", place: "图书室", hosts: [HOST, COHOST, "独立书店"] });
  expect(device.records("ev/edit").filter((r) => r.header.by === COHOST)).toHaveLength(1);
  expect(one(api, id)).toMatchObject({ title: "读书夜", place: "图书室", host: HOST, hosts: [HOST, COHOST, "独立书店"] });
  expect(await api.hostNow(one(api, id))).toBe(true);

  device.tick(1000);
  await api.state(one(api, id), "cancelled");
  expect(one(api, id).state).toBe("cancelled");
  device.tick(1000);
  await api.state(one(api, id), "upcoming");
  expect(one(api, id).state).toBe("");

  device.tick(1000);
  await api.setHosts(one(api, id), [HOST, COHOST]);
  expect(one(api, id).hosts).toEqual([HOST, COHOST]);

  device.seed(GUEST, { type: "ev/join", key: id, to: CITY, at: NOW - 30_000, body: {} });
  await device.settle();
  await api.checkIn(one(api, id), GUEST);
  expect(one(api, id).people.get(GUEST)).toMatchObject({ status: "checked", checkBy: COHOST, kind: "manual" });
  const { readCalendar } = await import("@pol/app-kit");
  const [seen] = await readCalendar(device.ctx.store, device.ctx.city.now());
  expect(seen).toMatchObject({ ref: id, hosts: [HOST, COHOST], seen: [GUEST] });
  expect(seen?.body.title).toBe("读书夜");

  device.as("did:zu:curator", ["curator"]);
  device.tick(1000);
  await api.setHosts(one(api, id), [COHOST]);
  expect(one(api, id).hosts).toEqual([COHOST]);
  device.as(HOST);
  expect(await api.hostNow(one(api, id))).toBe(false);
  await expect(api.edit(one(api, id), { place: "别处" })).rejects.toThrow("Only hosts can do this.");
});

test("review: a curator or coordinator can veto a listed event or restore it; visitor policy gates unreviewed visitor events", async () => {
  const VISITOR = "did:zu:visitor";
  const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  device.office("curator", ["did:zu:curator"]);
  device.seed(GUEST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("夜跑") });
  device.seed("did:zu:stranger", { type: "ev/review", key: `${GUEST}~k1`, to: CITY, at: NOW - 50_000, body: { ok: false, why: "冒充" } });
  const api = await modelOn(device);
  const id = `${GUEST}~k1`;
  expect(one(api, id).review).toBe("ok");

  device.seed("did:zu:curator", { type: "ev/review", key: id, to: CITY, at: NOW, body: { ok: false, why: "地点不清楚" } });
  await device.settle();
  expect(one(api, id)).toMatchObject({ review: "no", why: "地点不清楚", reviewBy: "did:zu:curator", everListed: true });
  expect(snapOf(api).reviewSeen.ids[id]).toBeUndefined();
  await api.look(id);
  expect(snapOf(api).reviewSeen.ids[id]).toBe(one(api, id).reviewRec);

  device.seed("did:zu:curator", { type: "ev/review", key: id, to: CITY, at: NOW + 1000, body: { ok: true } });
  await device.settle();
  expect(one(api, id)).toMatchObject({ review: "ok", why: "", everListed: true });

  device.as(VISITOR);
  device.online(false);
  const { id: visitorId } = await api.create({
    title: "访客茶席",
    place: "院子",
    start: at(21, 15),
    end: at(21, 17),
    scope: "public",
    hosts: [VISITOR, HOST, "清迈茶社"],
  });
  expect(one(api, visitorId)).toMatchObject({
    host: VISITOR,
    review: "wait",
    everListed: false,
    hosts: [VISITOR, HOST, "清迈茶社"],
    pending: true,
  });

  device.seed("did:zu:curator", { type: "ev/review", key: visitorId, to: CITY, at: NOW + 2000, body: { ok: true } });
  await device.settle();
  expect(one(api, visitorId)).toMatchObject({ review: "ok", everListed: true });

  device.as(VISITOR);
  device.tick(3000);
  const { id: verifiedNextId } = await api.create({
    title: "访客二场",
    place: "院子",
    start: at(22, 15),
    end: at(22, 17),
    scope: "public",
  });
  expect(one(api, verifiedNextId)).toMatchObject({ host: VISITOR, review: "ok", everListed: true });

  device.seed("did:zu:curator", {
    type: "ev/places",
    key: "policy",
    to: CITY,
    at: NOW + 5000,
    body: { allowVisitors: false },
  });
  device.online(true);
  await device.settle();
  expect(snapOf(api).city?.allowVisitors).toBe(false);
  expect(one(api, verifiedNextId)).toMatchObject({ review: "wait", everListed: false });
  expect(one(api, visitorId).review).toBe("ok");
  expect(one(api, id).review).toBe("ok");
});

test("check-in: a host checks in those going, lets in and checks in, puts someone on the list at the door, and takes it back", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST, "did:zu:walk"], now: NOW });
  device.seed(HOST, {
    type: "ev/event",
    key: "k1",
    to: CITY,
    at: NOW - 60_000,
    body: body("读书会", { approve: true, approveSince: NOW - 40_000 }),
  });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~k1`, to: CITY, at: NOW - 50_000, body: {} });
  device.seed("did:zu:waits", { type: "ev/join", key: `${HOST}~k1`, to: CITY, at: NOW - 30_000, body: {} });
  device.seed("did:zu:stranger", {
    type: "ev/seen",
    key: `k1~${GUEST}`,
    to: CITY,
    at: NOW - 20_000,
    body: { who: GUEST, event: `${HOST}~k1` },
  });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;
  expect(one(api, id).people.get(GUEST)?.status).toBe("going");
  expect(one(api, id).people.get("did:zu:waits")?.status).toBe("pending");

  device.tick(60_000);
  await api.checkIn(one(api, id), GUEST);
  await api.checkIn(one(api, id), "did:zu:waits", { ok: true });
  await api.checkIn(one(api, id), "did:zu:walk", { add: true });
  const e = one(api, id);
  expect([...e.people.values()].map((p) => [p.who, p.status, p.kind])).toEqual([
    [GUEST, "checked", "manual"],
    ["did:zu:waits", "checked", "manual"],
    ["did:zu:walk", "checked", "manual"],
  ]);
  expect(e.guests).toEqual(["did:zu:walk"]);
  expect([...e.here.keys()]).toEqual([GUEST, "did:zu:waits", "did:zu:walk"]);
  expect(e.people.get("did:zu:walk")?.log.map((x) => x.k)).toEqual(["add", "check"]);

  device.tick(1000);
  await api.undoCheck(one(api, id), GUEST);
  expect(one(api, id).people.get(GUEST)).toMatchObject({ status: "going", checkAt: null });
  expect(
    one(api, id)
      .people.get(GUEST)
      ?.log.map((x) => x.k),
  ).toEqual(["join"]);
  await api.uncheckMany({ key: eventKeyOf(one(api, id)), whos: ["did:zu:waits", "did:zu:walk"] });
  expect(one(api, id).checked.size).toBe(0);
  device.tick(1000);
  await api.checkInMany({ key: eventKeyOf(one(api, id)), whos: [GUEST, "did:zu:walk"] });
  expect([...one(api, id).checked.keys()]).toEqual([GUEST, "did:zu:walk"]);

  device.as(GUEST);
  await expect(api.checkIn(one(api, id), GUEST)).rejects.toThrow("Only hosts can do this.");
});

test("cancelling, restoring and taking an event away", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;
  await api.state(one(api, id), "cancelled");
  expect(device.records("ev/event")[0]?.body).toMatchObject({ state: "cancelled", cancelled: true });
  expect(one(api, id).state).toBe("cancelled");
  await api.state(one(api, id), "upcoming");
  expect(one(api, id).state).toBe("");
  expect(device.records("ev/event")[0]?.body).not.toHaveProperty("cancelled");
  await api.state(one(api, id), "removed");
  expect(snapOf(api).world.has(id)).toBe(false);
  expect(snapOf(api).gone.has(id)).toBe(true);
});

test("cancelling and restoring show at once from the record this device wrote, though the host never answers", async () => {
  const silent = {
    ...events,
    apply: (ctx: Parameters<typeof events.apply>[0]) =>
      events.apply({ ...ctx, city: { ...ctx.city, refresh: () => new Promise<never>(() => {}) } }),
  };
  const device = start(silent, { me: HOST, roles: ["coordinator"], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;
  expect(one(api, id).state).toBe("");
  await api.state(one(api, id), "cancelled");
  expect(one(api, id).state).toBe("cancelled");
  await api.state(one(api, id), "upcoming");
  expect(one(api, id).state).toBe("");
});

test("an action that loads while a reading is under way is answered by a reading that has its record", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;
  device.seed(HOST, { type: "ev/event", key: "k2", to: CITY, at: NOW - 30_000, body: body("夜跑") });
  await api.state(one(api, id), "cancelled");
  expect(one(api, id).state).toBe("cancelled");
});

test("queries events in a start-time range offline via EventsTable on ctx.pod and updates incrementally on edits", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW, offline: true });
  device.seed(HOST, {
    type: "ev/event",
    key: "early",
    to: CITY,
    at: NOW - 60_000,
    body: body("晨跑", { start: at(19, 8), end: at(19, 10) }),
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "mid2",
    to: CITY,
    at: NOW - 50_000,
    body: body("晚间讨论", { start: at(21, 19), end: at(21, 21) }),
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "mid1",
    to: CITY,
    at: NOW - 40_000,
    body: body("午后工坊", { start: at(20, 14), end: at(20, 16) }),
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "late",
    to: CITY,
    at: NOW - 30_000,
    body: body("周末市集", { start: at(25, 10), end: at(25, 17) }),
  });

  const api = await modelOn(device);
  const windowEvents = await api.inRange(at(20, 0), at(22, 0));
  expect(windowEvents.map((e) => e.title)).toEqual(["午后工坊", "晚间讨论"]);

  const limited = await api.inRange(at(20, 0), at(22, 0), 1);
  expect(limited.map((e) => e.title)).toEqual(["午后工坊"]);

  const { id: createdId } = await api.create({
    title: "加场茶叙",
    place: "中庭",
    start: at(20, 10),
    end: at(20, 12),
  });
  await api.edit(one(api, `${HOST}~mid2`), { start: at(26, 19), end: at(26, 21) });
  expect((await api.inRange(at(20, 0), at(22, 0))).map((e) => [e.id, e.title])).toEqual([
    [createdId, "加场茶叙"],
    [`${HOST}~mid1`, "午后工坊"],
  ]);

  await api.setPref("view", "compact");
  expect(snapOf(api).pref.view).toBe("compact");
});

test("space conflict guard: 60m fallback when end omitted, auto-binds matching space name, excludes self/cancelled/trashed/rejected, allows head-to-tail, and throws structured conflict", async () => {
  const CURATOR = "did:zu:curator";
  const device = start(events, { me: GUEST, residents: [HOST, GUEST, CURATOR], now: NOW, offline: true, hangHost: true });
  device.office("coordinator", [HOST]);
  device.office("curator", [CURATOR]);
  device.seed(HOST, {
    type: "space/item",
    key: "sp-meet",
    to: CITY,
    at: NOW - 90_000,
    body: { name: "讨论室", kind: "room", rule: "direct", cap: 8 },
  });
  device.seed(HOST, {
    type: "space/item",
    key: "sp-off",
    to: CITY,
    at: NOW - 90_000,
    body: { name: "旧房间", kind: "room", rule: "direct", off: true },
  });
  device.seed(HOST, {
    type: "space/hold",
    key: "h-existing",
    to: CITY,
    at: NOW - 60_000,
    body: { space: "sp-meet", start: at(20, 14), end: at(20, 16), tz: "UTC", title: "设计评审" },
  });
  device.seed(HOST, {
    type: "space/hold",
    key: "h-rejected",
    to: CITY,
    at: NOW - 55_000,
    body: { space: "sp-meet", start: at(20, 16), end: at(20, 18), tz: "UTC", title: "被驳回预订" },
  });
  device.seed(CURATOR, {
    type: "space/review",
    key: `${HOST}~h-rejected`,
    to: CITY,
    at: NOW - 50_000,
    body: { ok: false, why: "改期" },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-cancelled",
    to: CITY,
    at: NOW - 45_000,
    body: body("已取消沙龙", {
      place: "讨论室",
      space: "sp-meet",
      start: at(20, 16),
      end: at(20, 17),
      state: "cancelled",
      cancelled: true,
    }),
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "ev-trashed",
    to: CITY,
    at: NOW - 40_000,
    body: body("被删除沙龙", { place: "讨论室", space: "sp-meet", start: at(20, 17), end: at(20, 18) }),
  });
  device.seed(CURATOR, {
    type: "ev/trash",
    key: `${HOST}~ev-trashed`,
    to: CITY,
    at: NOW - 35_000,
    body: { on: true },
  });

  const api = await modelOn(device);

  let caught: (Error & { conflict?: { start: number; end: number; space: string } }) | undefined;
  try {
    await api.create({
      title: "自由输入绕过测试",
      place: "  讨论室 ",
      start: at(20, 15),
      end: at(20, 17),
      tz: "UTC",
    });
  } catch (err) {
    caught = err as Error & { conflict?: { start: number; end: number; space: string } };
  }
  expect(caught?.message).toBe("This time is already taken (14:00–16:00).");
  expect(caught?.message).not.toContain("设计评审");
  expect(caught?.conflict).not.toHaveProperty("title");
  expect(caught?.conflict).toMatchObject({
    start: at(20, 14),
    end: at(20, 16),
    space: "sp-meet",
  });

  await expect(
    api.create({
      title: "无结束时间撞车",
      place: "讨论室",
      start: at(20, 13) + 30 * 60_000,
      tz: "UTC",
    }),
  ).rejects.toThrow("This time is already taken (14:00–16:00).");

  const { id: morningId } = await api.create({
    title: "头尾相接无结束时间",
    place: "讨论室",
    start: at(20, 13),
    tz: "UTC",
  });
  expect(one(api, morningId)).toMatchObject({ space: "sp-meet", start: at(20, 13), end: at(20, 14), pending: true });

  const { id: afternoonId } = await api.create({
    title: "接档沙龙",
    place: "讨论室",
    start: at(20, 16),
    end: at(20, 18),
    tz: "UTC",
  });
  expect(one(api, afternoonId)).toMatchObject({ space: "sp-meet", start: at(20, 16), end: at(20, 18) });

  await api.edit(one(api, afternoonId), { title: "接档沙龙修订版", start: at(20, 16) + 30 * 60_000, end: at(20, 18) });
  expect(one(api, afternoonId).title).toBe("接档沙龙修订版");

  await expect(api.edit(one(api, afternoonId), { start: at(20, 15), end: at(20, 17) })).rejects.toThrow(
    "This time is already taken (14:00–16:00).",
  );

  await api.edit(one(api, afternoonId), { place: "外部咖啡馆", start: at(20, 15), end: at(20, 17) });
  expect(one(api, afternoonId)).toMatchObject({ place: "外部咖啡馆" });
  expect(one(api, afternoonId).space).toBeUndefined();

  await expect(api.edit(one(api, afternoonId), { place: "讨论室", start: at(20, 15), end: at(20, 17) })).rejects.toThrow(
    "This time is already taken (14:00–16:00).",
  );

  const { id: offSpaceId } = await api.create({
    title: "已停用空间同名地点",
    place: "旧房间",
    start: at(20, 14),
    end: at(20, 16),
    tz: "UTC",
  });
  expect(one(api, offSpaceId).space).toBeUndefined();
});

test("a host starts an event before its day and ends it early, offline: the phase follows at once and the ended event takes no more sign-ups", async () => {
  const device = start(events, { me: HOST, residents: [HOST, GUEST], now: NOW, offline: true });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;
  expect(eventPhase(one(api, id), NOW)).toBe("before");

  device.tick(1000);
  await api.state(one(api, id), "live");
  expect(one(api, id).state).toBe("live");
  expect(eventPhase(one(api, id), NOW + 1000)).toBe("day");
  expect(eventPhase(one(api, id), at(20, 20))).toBe("day");

  device.tick(1000);
  await api.state(one(api, id), "ended");
  expect(one(api, id).state).toBe("ended");
  expect(eventPhase(one(api, id), NOW + 2000)).toBe("after");

  device.as(GUEST);
  await expect(api.join(one(api, id))).rejects.toThrow("Event ended");
});

test("a coordinator runs an event they are not a host of: edits, sign-ups, check-ins, the live switch and its state; a curator does not", async () => {
  const COORD = "did:zu:coord";
  const CURATOR = "did:zu:curator";
  const device = start(events, { me: HOST, residents: [HOST, GUEST, COORD, CURATOR], now: NOW });
  device.office("coordinator", [COORD]);
  device.office("curator", [CURATOR]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会", { approve: true, approveSince: 0 }) });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~k1`, to: CITY, at: NOW - 50_000, body: {} });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;
  const key = () => eventKeyOf(one(api, id));

  device.as(CURATOR, ["curator"]);
  await expect(api.edit(one(api, id), { place: "别处" })).rejects.toThrow("Only hosts can do this.");
  await expect(api.state(one(api, id), "cancelled")).rejects.toThrow("Only hosts can do this.");
  await expect(api.checkIn(one(api, id), GUEST)).rejects.toThrow("Only hosts can do this.");
  expect(await api.decide({ key: key(), whos: [GUEST], decision: "approve" })).toMatchObject({ items: [{ who: GUEST, status: "failed" }] });
  expect(await api.setCapability({ key: key(), capability: "live", enabled: true })).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });

  device.as(COORD, ["coordinator"]);
  device.tick(1000);
  await api.edit(one(api, id), { place: "图书室" });
  expect(device.records("ev/edit").filter((r) => r.header.by === COORD)).toHaveLength(1);
  expect(one(api, id)).toMatchObject({ place: "图书室", host: HOST, hosts: [HOST] });
  expect(await api.hostNow(one(api, id))).toBe(false);

  device.tick(1000);
  expect(await api.decide({ key: key(), whos: [GUEST], decision: "approve" })).toMatchObject({ items: [{ who: GUEST, status: "ok" }] });
  expect(one(api, id).people.get(GUEST)).toMatchObject({ status: "going", okBy: COORD });

  device.tick(1000);
  await api.checkIn(one(api, id), GUEST);
  expect(one(api, id).people.get(GUEST)).toMatchObject({ status: "checked", checkBy: COORD });

  expect(await api.setCapability({ key: key(), capability: "live", enabled: true })).toEqual({ ok: true, data: undefined });
  expect(one(api, id).capabilities.live).toMatchObject({ enabled: true, by: COORD });

  device.tick(1000);
  await api.state(one(api, id), "cancelled");
  expect(one(api, id).state).toBe("cancelled");
  device.tick(1000);
  await api.state(one(api, id), "upcoming");
  expect(one(api, id).state).toBe("");

  const { readCalendar } = await import("@pol/app-kit");
  const [seen] = await readCalendar(device.ctx.store, device.ctx.city.now());
  expect(seen).toMatchObject({ ref: id, hosts: [HOST], seen: [GUEST], approved: [GUEST] });
  expect(seen?.body.place).toBe("图书室");
});

test("what a coordinator did to an event stays after they leave the office, and they can do no more", async () => {
  const COORD = "did:zu:coord";
  const device = start(events, { me: HOST, residents: [HOST, GUEST, COORD], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~k1`, to: CITY, at: NOW - 50_000, body: {} });
  const api = await modelOn(device);
  const id = `${HOST}~k1`;

  device.as(COORD, ["coordinator"]);
  device.terms([{ who: COORD, role: "coordinator", from: NOW - 100_000 }]);
  device.tick(1000);
  await api.edit(one(api, id), { place: "图书室" });
  device.tick(1000);
  await api.checkIn(one(api, id), GUEST);

  device.tick(1000);
  device.as(COORD);
  device.terms([{ who: COORD, role: "coordinator", from: NOW - 100_000, until: NOW + 2500 }]);
  await device.settle();
  expect(one(api, id)).toMatchObject({ place: "图书室" });
  expect(one(api, id).people.get(GUEST)).toMatchObject({ status: "checked", checkBy: COORD });
  await expect(api.state(one(api, id), "cancelled")).rejects.toThrow("Only hosts can do this.");
  await expect(api.undoCheck(one(api, id), GUEST)).rejects.toThrow("Only hosts can do this.");
});

test("covers includes archive photos as well as cover images from arc/deck, arc/article, and publication.figures", async () => {
  const { Cid, RAW } = await import("@pol/zu");
  const figBytes = new Uint8Array([1, 2, 3, 4]);
  const figCid = Cid.of(RAW, figBytes);
  const device = start(events, { me: HOST, residents: [HOST, GUEST], now: NOW });
  const id = `${HOST}~k1`;
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  device.seed(GUEST, {
    type: "arc/file",
    key: "photo-1",
    to: CITY,
    at: NOW - 50_000,
    body: { kind: "image", title: "Room Photo", event: id, file: { cid: "cid-photo-1", type: "image/jpeg", size: 120 } },
  });
  device.seed(GUEST, {
    type: "arc/deck",
    key: "deck-1",
    to: CITY,
    at: NOW - 40_000,
    body: {
      title: "Talk Replay",
      pages: 4,
      files: [{ cid: "cid-pdf", type: "application/pdf", size: 200 }],
      event: id,
      cover: { cid: "cid-deck-cover", type: "image/png", size: 80, w: 1200, h: 675 },
    },
  });
  device.seed(GUEST, {
    type: "arc/article",
    key: "recap-1",
    to: CITY,
    at: NOW - 30_000,
    body: {
      kind: "recap",
      title: "Talk Recap",
      event: id,
      lang: "en",
      file: "cid-recap-json",
      size: 64,
      cover: { cid: "cid-recap-cover", type: "image/webp", size: 90, w: 1200, h: 800 },
    },
  });
  device.seed(GUEST, {
    type: "arc/item",
    key: "pub-1",
    to: CITY,
    at: NOW - 20_000,
    body: {
      kind: "text",
      title: "Legacy Illustrated Recap",
      event: id,
      text: "Body",
      publication: {
        figures: [
          {
            slide: 1,
            cid: figCid.toString(),
            type: "image/jpeg",
            size: figBytes.length,
            w: 800,
            h: 600,
            blob: { $type: "blob", ref: figCid, mime: "image/jpeg", size: figBytes.length },
          },
        ],
      },
    },
  });

  const api = await modelOn(device);
  const covers = await api.covers(one(api, id));
  expect(covers.map((c) => [c.id, c.type, c.title])).toEqual([
    ["cid-photo-1", "image/jpeg", "Room Photo"],
    ["cid-deck-cover", "image/png", "Talk Replay"],
    ["cid-recap-cover", "image/webp", "Talk Recap"],
    [figCid.toString(), "image/jpeg", "Legacy Illustrated Recap"],
  ]);
});
