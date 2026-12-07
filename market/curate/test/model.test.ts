import { defaultHostApplyDef, formDefKey, readCalendar, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { cleanPlaces } from "../src/desk.ts";
import * as curate from "../src/index.ts";
import type { CurateEvent, CurateModel, CurateSnap } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const CURATOR = "did:zu:curator";
const HOST = "did:zu:host";
const event = (title: string, start: number, place = "一楼客厅") => ({
  type: "ev/event",
  key: title,
  to: CITY,
  body: { title, start, end: start + 2 * HOUR, place, about: "带上杯子。" },
});

type Device = ReturnType<typeof start>;
const modelOf = (device: Device): CurateModel => device.model<CurateModel>("curate");
const snapOf = (device: Device): CurateSnap => modelOf(device).sources.curate.getSnapshot();
const listed = (device: Device): CurateEvent[] => [...snapOf(device).world.values()].filter((e) => e.trash === null);
const arrive = async (device: Device): Promise<void> => {
  device.online(true);
  await device.settle();
};
const first = (device: Device): CurateEvent => {
  const e = listed(device)[0];
  if (!e) throw new Error("no event");
  return e;
};

test("before anything is read nothing is known; then the city, the office and the queue", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  const model = modelOf(device);
  expect(model.sources.curate.getSnapshot()).toMatchObject({ loaded: false, city: null, office: "" });

  const VISITOR = "did:zu:visitor";
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  device.seed(VISITOR, event("访客茶席", NOW + 36 * HOUR));
  device.seed(CURATOR, event("晚餐", NOW + 48 * HOUR));
  let changes = 0;
  model.sources.curate.subscribe(() => changes++);
  await device.settle();
  expect(changes).toBe(1);

  const snap = snapOf(device);
  expect(snap).toMatchObject({ loaded: true, me: CURATOR, office: "curator", online: true });
  expect(snap.city).toMatchObject({ id: CITY, name: "本城", places: [], allowVisitors: true });
  expect([...(snap.city?.members ?? [])]).toEqual([CURATOR, HOST]);
  expect(listed(device).map((e) => [e.title, e.review, e.everListed])).toEqual([
    ["读书会", "ok", true],
    ["访客茶席", "wait", false],
    ["晚餐", "ok", true],
  ]);
  expect(first(device)).toMatchObject({ id: `${HOST}~读书会`, host: HOST, hosts: [HOST], place: "一楼客厅", trash: null, src: null });
  expect(modelOf(device).tile.getSnapshot()).toEqual({ waiting: 1, label: "{n} to review" });

  expect((await model.commands.setAllowVisitors.run({ on: false })).ok).toBe(true);
  expect(snapOf(device).city?.allowVisitors).toBe(false);
  expect(listed(device).map((e) => [e.title, e.review, e.everListed])).toEqual([
    ["读书会", "ok", true],
    ["访客茶席", "wait", false],
    ["晚餐", "ok", true],
  ]);
  expect(modelOf(device).tile.getSnapshot()).toEqual({ waiting: 1, label: "{n} to review" });
});

test("approving a visitor event marks any linked host-apply entry verified without duplicating pending queues, and declining closes it", async () => {
  const VISITOR = "did:zu:visitor";
  const VISITOR_2 = "did:zu:visitor2";
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(VISITOR, event("访客首场", NOW + 24 * HOUR));
  const applyDef = defaultHostApplyDef(CITY);
  device.seed(VISITOR, {
    type: "form/entry",
    key: "app-v1",
    to: CITY,
    at: NOW - 1000,
    body: {
      form: applyDef.id,
      target: CITY,
      ref: `${VISITOR}~访客首场`,
      at: NOW - 1000,
      answers: {
        name: "小远",
        contact: { channel: "WhatsApp", value: "+66810002222" },
        background: "办过读书会",
        topic: "访客首场",
      },
    },
  });
  await device.settle();

  const model = modelOf(device);
  const ev1 = listed(device)[0];
  expect(ev1?.review).toBe("wait");
  if (!ev1) throw new Error("missing ev1");
  expect(model.sources.forms?.getSnapshot().applications).toEqual([]);
  expect(model.sources.forms?.getSnapshot().vetting?.[0]?.status).toBe("wait");

  expect((await model.commands.approve.run({ ids: [ev1.id], note: "WhatsApp 已确认" })).ok).toBe(true);
  expect(listed(device)[0]?.review).toBe("ok");
  expect(model.sources.forms?.getSnapshot().applications).toHaveLength(1);
  expect(model.sources.forms?.getSnapshot().applications[0]).toMatchObject({
    by: VISITOR,
    status: "ok",
    note: "WhatsApp 已确认",
  });

  device.seed(VISITOR, event("访客二场", NOW + 48 * HOUR));
  await device.settle();
  expect(listed(device).find((e) => e.title === "访客二场")?.review).toBe("ok");

  await unwrapOutcome(model.commands.setAllowVisitors.run({ on: false }));
  expect(listed(device).find((e) => e.title === "访客二场")?.review).toBe("wait");
  const ev2 = listed(device).find((e) => e.title === "访客二场");
  if (!ev2) throw new Error("missing ev2");
  await unwrapOutcome(model.commands.reject.run({ ids: [ev2.id], reason: "场地维修" }));
  expect(model.sources.forms?.getSnapshot().applications[0]?.status).toBe("ok");

  device.seed(VISITOR_2, event("新人被拒场", NOW + 72 * HOUR));
  device.seed(VISITOR_2, {
    type: "form/entry",
    key: "app-v2",
    to: CITY,
    at: NOW - 500,
    body: {
      form: applyDef.id,
      target: CITY,
      ref: `${VISITOR_2}~新人被拒场`,
      at: NOW - 500,
      answers: {
        name: "阿哲",
        contact: { channel: "Telegram", value: "@azhe" },
        background: "测试",
        topic: "新人被拒场",
      },
    },
  });
  await device.settle();
  expect(model.sources.forms?.getSnapshot().applications.filter((a) => a.status === "wait")).toEqual([]);
  const evDecline = listed(device).find((e) => e.title === "新人被拒场");
  if (!evDecline) throw new Error("missing evDecline");
  expect((await model.commands.reject.run({ ids: [evDecline.id], reason: "主题不符", note: "已私聊说明" })).ok).toBe(true);
  expect(model.sources.forms?.getSnapshot().applications.filter((a) => a.status === "wait")).toEqual([]);
  expect(model.sources.forms?.getSnapshot().applications.find((a) => a.by === VISITOR_2)).toMatchObject({
    status: "no",
    note: "已私聊说明",
  });
  expect(formDefKey("host-apply", CITY)).toBe(applyDef.id);
});

test("a coordinator reviews as a coordinator; someone with no office reviews nothing and the tile says nothing", async () => {
  const device = start(curate, { me: CURATOR, roles: ["coordinator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await device.settle();
  expect(snapOf(device).office).toBe("coordinator");

  const resident = start(curate, { me: HOST, residents: [CURATOR, HOST], now: NOW });
  resident.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await resident.settle();
  expect(snapOf(resident)).toMatchObject({ loaded: true, office: "" });
  expect(modelOf(resident).tile.getSnapshot()).toEqual({});
});

test("reading again reads this device alone, and a snapshot that did not change is the same snapshot; an event that did not change is the same event", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  device.seed(HOST, event("夜跑", NOW + 48 * HOUR));
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  await device.settle();
  const before = snapOf(device);
  const run = before.world.get(`${HOST}~夜跑`);

  device.seed("did:zu:stranger", { type: "ev/review", key: `${HOST}~读书会`, to: CITY, body: { ok: true } });
  await arrive(device);
  expect(snapOf(device)).toBe(before);

  await unwrapOutcome(modelOf(device).commands.approve.run({ ids: [first(device).id] }));
  const after = snapOf(device);
  expect(after).not.toBe(before);
  expect(after.world.get(`${HOST}~读书会`)?.review).toBe("ok");
  expect(after.world.get(`${HOST}~夜跑`)).toBe(run);
  expect(after.city).toBe(before.city);
  expect(refresh).not.toHaveBeenCalled();
});

test("a curator approves, sends back with a reason, and lets back in", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await device.settle();
  const model = modelOf(device);

  expect((await model.commands.approve.run({ ids: [first(device).id] })).ok).toBe(true);
  expect(device.records("ev/review").map((r) => [r.header.key, r.header.to, r.body])).toEqual([[`${HOST}~读书会`, CITY, { ok: true }]]);
  expect(first(device)).toMatchObject({ review: "ok", reviewBy: CURATOR, reviewAt: NOW, everListed: true });
  expect(model.tile.getSnapshot()).toEqual({});

  device.tick(1000);
  expect((await model.commands.reject.run({ ids: [first(device).id], reason: "  和晚餐撞了  " })).ok).toBe(true);
  expect(device.records("ev/review").map((r) => r.body)).toEqual([{ ok: false, why: "和晚餐撞了" }]);
  expect(first(device)).toMatchObject({ review: "no", why: "和晚餐撞了", everListed: true });
  expect(snapOf(device).log.map((x) => (x.kind === "review" ? [x.ok, x.off, x.why] : x.kind))).toEqual([
    [false, true, "和晚餐撞了"],
    [true, false, ""],
  ]);

  device.tick(1000);
  await unwrapOutcome(model.commands.reject.run({ ids: [first(device).id], reason: "" }));
  expect(device.records("ev/review").map((r) => r.body)).toEqual([{ ok: false }]);
  await unwrapOutcome(model.commands.approve.run({ ids: [first(device).id] }));
  expect(first(device).review).toBe("ok");
  expect((await model.commands.approve.run({ ids: [] })).ok).toBe(false);
  expect((await model.commands.reject.run({ ids: [], reason: "" })).ok).toBe(false);
});

test("someone without the office signs nothing", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await device.settle();
  const e = first(device);
  const model = modelOf(device);

  device.as(HOST);
  await arrive(device);
  expect(snapOf(device).office).toBe("");
  await expect(unwrapOutcome(model.commands.approve.run({ ids: [e.id] }))).rejects.toThrow("Only coordinators and curators can open this.");
  await expect(unwrapOutcome(model.commands.reject.run({ ids: [e.id], reason: "" }))).rejects.toThrow(
    "Only coordinators and curators can open this.",
  );
  await expect(unwrapOutcome(model.commands.addPlace.run({ name: "屋顶" }))).rejects.toThrow(
    "Only coordinators and curators can open this.",
  );
  await expect(unwrapOutcome(model.commands.bin.run({ id: e.id, on: true }))).rejects.toThrow(
    "Only coordinators and curators can open this.",
  );
  await expect(unwrapOutcome(model.commands.setHosts.run({ id: e.id, hosts: [HOST] }))).rejects.toThrow(
    "Only coordinators and curators can open this.",
  );
  expect(device.records("ev/review")).toHaveLength(0);
});

test("a review, a host list, a taking-off and places signed without the office are not honoured", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  const ref = `${HOST}~读书会`;
  device.seed("did:zu:stranger", { type: "ev/review", key: ref, to: CITY, body: { ok: false, why: "冒充" } });
  device.seed("did:zu:stranger", { type: "ev/trash", key: ref, to: CITY, body: { on: true } });
  device.seed("did:zu:stranger", { type: "ev/hosts", key: ref, to: CITY, body: { hosts: ["did:zu:stranger"] } });
  device.seed("did:zu:stranger", { type: "ev/places", key: "list", to: CITY, body: { places: ["假地点"] } });
  device.seed("did:zu:stranger", { type: "ev/places", key: "policy", to: CITY, body: { allowVisitors: false } });
  await device.settle();
  const snap = snapOf(device);
  expect(snap.city?.places).toEqual([]);
  expect(snap.city?.allowVisitors).toBe(true);
  expect([...snap.world.values()].map((e) => [e.review, e.trash, e.hosts])).toEqual([["ok", null, [HOST]]]);
  expect(snap.log).toEqual([]);
});

test("a curator takes an event off every app and puts it back", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await device.settle();
  const model = modelOf(device);
  const e = first(device);

  expect((await model.commands.bin.run({ id: e.id, on: true })).ok).toBe(true);
  expect(listed(device)).toEqual([]);
  expect([...snapOf(device).world.values()].map((x) => [x.title, x.trash])).toEqual([["读书会", { by: CURATOR, at: NOW }]]);
  expect(model.tile.getSnapshot()).toEqual({});
  device.tick(1000);
  await unwrapOutcome(model.commands.bin.run({ id: e.id, on: false }));
  expect(listed(device).map((x) => x.title)).toEqual(["读书会"]);
  expect(device.records("ev/trash").map((r) => [r.header.key, r.body])).toEqual([[`${HOST}~读书会`, { on: false }]]);
  expect(snapOf(device).log.map((x) => (x.kind === "trash" ? x.on : x.kind))).toEqual([false, true]);
});

test("a curator and any current account host can update hosts (including custom names) while on the list", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST, "did:zu:helper"], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await device.settle();
  const model = modelOf(device);
  const e = first(device);

  await unwrapOutcome(model.commands.setHosts.run({ id: e.id, hosts: [HOST, CURATOR] }));
  expect(first(device).hosts).toEqual([HOST, CURATOR]);
  device.tick(1000);
  device.seed(HOST, {
    type: "ev/hosts",
    key: e.id,
    to: CITY,
    at: NOW + 1000,
    body: { hosts: [HOST, "did:zu:helper", "清迈老城茶馆"] },
  });
  await arrive(device);
  expect(first(device).hosts).toEqual([HOST, "did:zu:helper", "清迈老城茶馆"]);
  device.tick(1000);
  device.seed("did:zu:helper", {
    type: "ev/hosts",
    key: e.id,
    to: CITY,
    at: NOW + 2000,
    body: { hosts: ["did:zu:helper", "清迈老城茶馆"] },
  });
  await arrive(device);
  expect(first(device).hosts).toEqual(["did:zu:helper", "清迈老城茶馆"]);
  device.tick(1000);
  await unwrapOutcome(model.commands.setHosts.run({ id: e.id, hosts: [CURATOR] }));
  device.seed(HOST, { type: "ev/hosts", key: e.id, to: CITY, at: NOW + 4000, body: { hosts: [HOST] } });
  await arrive(device);
  expect(first(device).hosts).toEqual([CURATOR]);
  expect((await model.commands.setHosts.run({ id: e.id, hosts: [] })).ok).toBe(false);
});

test("a curator keeps the usual places, as V0.2 cleans them", async () => {
  const device = start(curate, { me: CURATOR, roles: ["coordinator"], now: NOW });
  await device.settle();
  const model = modelOf(device);
  expect((await model.commands.addPlace.run({ name: "  屋顶  " })).ok).toBe(true);
  expect(snapOf(device).city?.places).toEqual(["屋顶"]);
  await unwrapOutcome(model.commands.addPlace.run({ name: "屋顶" }));
  expect(snapOf(device).city?.places).toEqual(["屋顶"]);
  expect((await model.commands.addPlace.run({ name: "   " })).ok).toBe(false);
  await unwrapOutcome(model.commands.addPlace.run({ name: "一楼客厅" }));
  expect(device.records("ev/places").map((r) => [r.header.key, r.body])).toEqual([["list", { places: ["屋顶", "一楼客厅"] }]]);
  await unwrapOutcome(model.commands.removePlace.run({ name: "屋顶" }));
  expect(snapOf(device).city?.places).toEqual(["一楼客厅"]);
  expect(snapOf(device).log.map((x) => (x.kind === "place" ? x.n : x.kind))).toEqual([1]);

  for (let i = 0; i < 29; i++) await unwrapOutcome(model.commands.addPlace.run({ name: `地点${i}` }));
  expect(snapOf(device).city?.places).toHaveLength(30);
  await expect(unwrapOutcome(model.commands.addPlace.run({ name: "再一个" }))).rejects.toThrow("You can add up to 30 usual places.");
  expect(cleanPlaces([" a ", "a", "", "x".repeat(90)])).toEqual(["a", "x".repeat(80)]);
});

test("offline, the page opens on what this device holds, a review is kept here, and the snapshot says it has not reached the city", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW, offline: true });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await device.settle();
  expect(snapOf(device)).toMatchObject({ loaded: true, office: "curator", online: true });
  const e = first(device);
  expect((await modelOf(device).commands.approve.run({ ids: [e.id] })).ok).toBe(true);
  expect(first(device).review).toBe("ok");
  expect(snapOf(device).online).toBe(false);
  device.online(true);
  await device.settle();
  expect(snapOf(device).online).toBe(true);
});

test("an event's zone, scope, colour and cover are read from the shared kinds; the cover is a file to show", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  const cover = { $type: "blob", ref: { toString: () => "bafkreicover" }, mime: "image/jpeg", size: 3 };
  const base = event("读书会", NOW + 24 * HOUR);
  device.seed(HOST, {
    ...base,
    body: { ...base.body, tz: "Asia/Bangkok", scope: "polis", tint: "teal", coverFile: cover },
  } as never);
  await device.settle();
  expect(first(device)).toMatchObject({
    tz: "Asia/Bangkok",
    scope: "polis",
    tint: "teal",
    cover: "bafkreicover",
    coverType: "image/jpeg",
    src: null,
  });
});

test("an event brought in from Social Layer says where it came from, and its picture there is its own", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  const base = event("Demo day", NOW + 24 * HOUR);
  const src = { from: "Social Layer", id: "101", url: "https://sola.day/event/detail/101", group: "zuzalu", seen: NOW };
  device.seed(CURATOR, { ...base, body: { ...base.body, src, image: "https://datastore.sola.day/x.png" } } as never);
  await device.settle();
  expect(first(device).src).toEqual({
    from: "Social Layer",
    id: "101",
    url: "https://sola.day/event/detail/101",
    group: "zuzalu",
    host: "",
    series: "",
  });
  expect(first(device).image).toBe("https://datastore.sola.day/x.png");
});

test("taking an event off is the shared ev/trash: the calendar every app reads leaves it out; someone not in office cannot", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  device.seed(HOST, { type: "ev/trash", key: `${HOST}~读书会`, to: CITY, at: NOW - 1000, body: { on: true } });
  await device.settle();
  const model = modelOf(device);
  const e = first(device);
  expect(e.trash).toBeNull();
  expect((await readCalendar(device.ctx.store as never, device.ctx.city?.now() as never)).map((h) => h.ref)).toEqual([e.id]);

  expect((await model.commands.bin.run({ id: e.id, on: true })).ok).toBe(true);
  expect(device.records("ev/trash").find((r) => r.header.by === CURATOR)?.body).toEqual({ on: true });
  expect(listed(device)).toEqual([]);
  expect(await readCalendar(device.ctx.store as never, device.ctx.city?.now() as never)).toEqual([]);

  await unwrapOutcome(model.commands.bin.run({ id: e.id, on: false }));
  expect(listed(device).map((x) => x.id)).toEqual([e.id]);
});

test("unsigned write commands are refused as forbidden; dead-host offline opens immediately", async () => {
  const anon = start(curate, { me: "", residents: [CURATOR, HOST], now: NOW });
  anon.office("curator", [CURATOR]);
  anon.seed(HOST, event("读书会", NOW + 24 * HOUR));
  await anon.settle();
  const anonModel = modelOf(anon);
  expect(await anonModel.commands.addPlace.run({ name: "屋顶" })).toMatchObject({ ok: false, error: { code: "forbidden" } });

  const deadHost = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW, offline: true, hangHost: true });
  deadHost.seed(HOST, event("断网沙龙", NOW + 24 * HOUR));
  await deadHost.settle();
  expect(snapOf(deadHost)).toMatchObject({ loaded: true, office: "curator", online: true });
  expect((await modelOf(deadHost).commands.addPlace.run({ name: "露台" })).ok).toBe(true);
  expect(snapOf(deadHost).city?.places).toEqual(["露台"]);
  expect(snapOf(deadHost).online).toBe(false);
});
