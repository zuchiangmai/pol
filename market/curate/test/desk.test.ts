// What 策展 hands to the view that came with pol (V0.2's curate): the city's
// events with their reviews, read from the records, answered at once, and
// changed only by a curator or a coordinator.

import { readCalendar } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { CurateDesk } from "@pol/app-kit/views/curate";
import { expect, test } from "vitest";
import { cleanPlaces } from "../src/desk.ts";
import * as curate from "../src/index.ts";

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

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const deskOn = async (device: ReturnType<typeof start>): Promise<CurateDesk> => {
  const shown = device.shown();
  expect(shown?.view).toBe("curate");
  const desk = shown?.api as CurateDesk;
  desk.load();
  await settle();
  return desk;
};

test("the desk answers at once: nothing before it has read, then the city's queue", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  const desk = device.shown()?.api as CurateDesk;
  expect(desk.mine()).toEqual([]);
  expect(desk.world().size).toBe(0);
  // Nothing read yet: the view waits instead of saying the person holds no office.
  expect(desk.settled()).toBe(false);

  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  device.seed(CURATOR, event("晚餐", NOW + 48 * HOUR));
  let changes = 0;
  desk.onChange(() => changes++);
  desk.load();
  await settle();
  expect(changes).toBeGreaterThan(0);
  expect(desk.settled()).toBe(true);

  const c = desk.pick();
  expect(c).toMatchObject({ id: CITY, name: "本城", places: [] });
  if (!c) return;
  expect(desk.reviews(c)).toBe(true);
  const evs = desk.cityEvents(c);
  // A curator's own event needs no review; a resident's waits.
  expect(evs.map((e) => [e.title, e.review, e.everListed])).toEqual([
    ["读书会", "wait", false],
    ["晚餐", "ok", true],
  ]);
  expect(evs[0]).toMatchObject({ id: `${HOST}~读书会`, host: HOST, hosts: [HOST], place: "一楼客厅", trash: null, src: null });
  expect(desk.online()).toBe(true);
});

test("a curator approves, sends back with a reason, and lets back in", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  const one = (): ReturnType<CurateDesk["cityEvents"]>[number] => desk.cityEvents(c)[0] as never;

  expect(await desk.pass(c, [one()])).toBe(true);
  expect(device.records("ev/review").map((r) => [r.header.key, r.header.to, r.body])).toEqual([[`${HOST}~读书会`, CITY, { ok: true }]]);
  expect(one()).toMatchObject({ review: "ok", reviewBy: CURATOR, reviewAt: NOW, everListed: true });

  device.tick(1000);
  expect(await desk.decline(c, [one()], "  和晚餐撞了  ")).toBe(true);
  expect(device.records("ev/review").map((r) => r.body)).toEqual([{ ok: false, why: "和晚餐撞了" }]);
  expect(one()).toMatchObject({ review: "no", why: "和晚餐撞了", everListed: true });
  // It had been on the calendar: in the log, sending it back is 撤回.
  expect(desk.logOf(c).map((x) => (x.kind === "review" ? [x.ok, x.off, x.why] : x.kind))).toEqual([
    [false, true, "和晚餐撞了"],
    [true, false, ""],
  ]);

  device.tick(1000);
  await desk.decline(c, [one()], "");
  expect(device.records("ev/review").map((r) => r.body)).toEqual([{ ok: false }]);
  await desk.pass(c, [one()]);
  expect(one().review).toBe("ok");
});

test("someone without the office reads nothing as theirs and signs nothing", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  const e = desk.cityEvents(c)[0];
  if (!e) throw new Error("no event");

  device.as(HOST);
  desk.load();
  await settle();
  expect(desk.mine()).toEqual([]);
  expect(desk.pick()).toBeNull();
  expect(desk.reviews(c)).toBe(false);
  await expect(desk.pass(c, [e])).rejects.toThrow("仅协调者和策展人可访问");
  await expect(desk.decline(c, [e], "")).rejects.toThrow("仅协调者和策展人可访问");
  await expect(desk.addPlace(c, "屋顶")).rejects.toThrow("仅协调者和策展人可访问");
  await expect(desk.bin(c, e, true)).rejects.toThrow("仅协调者和策展人可访问");
  expect(device.records("ev/review")).toHaveLength(0);
});

test("a review, a host list, a taking-off and places signed without the office are not honoured", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  const ref = `${HOST}~读书会`;
  device.seed("did:zu:stranger", { type: "ev/review", key: ref, to: CITY, body: { ok: true } });
  device.seed("did:zu:stranger", { type: "ev/trash", key: ref, to: CITY, body: { on: true } });
  device.seed("did:zu:stranger", { type: "ev/hosts", key: ref, to: CITY, body: { hosts: ["did:zu:stranger"] } });
  device.seed("did:zu:stranger", { type: "ev/places", key: "list", to: CITY, body: { places: ["假地点"] } });
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  expect(c.places).toEqual([]);
  expect(desk.cityEvents(c).map((e) => [e.review, e.trash, e.hosts])).toEqual([["wait", null, [HOST]]]);
  expect(desk.binned(c)).toEqual([]);
  expect(desk.logOf(c)).toEqual([]);
});

test("a curator takes an event off every app and puts it back", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  const e = desk.cityEvents(c)[0];
  if (!e) throw new Error("no event");

  expect(await desk.bin(c, e, true)).toBe(true);
  expect(desk.cityEvents(c)).toEqual([]);
  expect(desk.binned(c).map((x) => [x.title, x.trash])).toEqual([["读书会", { by: CURATOR, at: NOW }]]);
  device.tick(1000);
  await desk.bin(c, e, false);
  expect(desk.binned(c)).toEqual([]);
  expect(desk.cityEvents(c).map((x) => x.title)).toEqual(["读书会"]);
  expect(device.records("ev/trash").map((r) => [r.header.key, r.body])).toEqual([[`${HOST}~读书会`, { on: false }]]);
  expect(desk.logOf(c).map((x) => (x.kind === "trash" ? x.on : x.kind))).toEqual([false, true]);
});

test("a curator names the hosts; the first host adds to the list only while on it", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST, "did:zu:helper"], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  const e = desk.cityEvents(c)[0];
  if (!e) throw new Error("no event");

  await desk.setHosts(c, e, [HOST, CURATOR]);
  expect(desk.cityEvents(c)[0]?.hosts).toEqual([HOST, CURATOR]);
  device.tick(1000);
  // The first host signs a list without the curator: the host is on it, so the host's list adds to theirs.
  device.seed(HOST, { type: "ev/hosts", key: e.id, to: CITY, at: NOW + 1000, body: { hosts: ["did:zu:helper"] } });
  desk.load();
  await settle();
  expect(desk.cityEvents(c)[0]?.hosts).toEqual([HOST, "did:zu:helper"]);
  // The curator takes the first host off; after that the host's own list no longer counts.
  device.tick(1000);
  await desk.setHosts(c, e, [CURATOR]);
  device.seed(HOST, { type: "ev/hosts", key: e.id, to: CITY, at: NOW + 3000, body: { hosts: [HOST] } });
  desk.load();
  await settle();
  expect(desk.cityEvents(c)[0]?.hosts).toEqual([CURATOR]);
  expect(await desk.setHosts(c, e, [])).toBe(false);
});

test("a curator keeps the usual places, as V0.2 cleans them", async () => {
  const device = start(curate, { me: CURATOR, roles: ["coordinator"], now: NOW });
  const desk = await deskOn(device);
  let c = desk.pick();
  if (!c) throw new Error("no city");
  expect(await desk.addPlace(c, "  屋顶  ")).toBe(true);
  c = desk.pick();
  if (!c) throw new Error("no city");
  expect(c.places).toEqual(["屋顶"]);
  expect(await desk.addPlace(c, "屋顶")).toBe(false);
  expect(await desk.addPlace(c, "   ")).toBe(false);
  await desk.addPlace(c, "一楼客厅");
  c = desk.pick();
  if (!c) throw new Error("no city");
  expect(device.records("ev/places").map((r) => [r.header.key, r.body])).toEqual([["list", { places: ["屋顶", "一楼客厅"] }]]);
  await desk.removePlace(c, "屋顶");
  expect(desk.pick()?.places).toEqual(["一楼客厅"]);
  expect(desk.logOf(c).map((x) => (x.kind === "place" ? x.n : x.kind))).toEqual([1]);

  const full = { ...c, places: Array.from({ length: 30 }, (_, i) => `地点${i}`) };
  await expect(desk.addPlace(full, "再一个")).rejects.toThrow("常用地点最多 30 个");
  expect(cleanPlaces([" a ", "a", "", "x".repeat(90)])).toEqual(["a", "x".repeat(80)]);
});

test("offline, a review is kept on the device and the desk says it has not reached the city", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW, offline: true });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  const e = desk.cityEvents(c)[0];
  if (!e) throw new Error("no event");
  expect(await desk.pass(c, [e])).toBe(true);
  expect(desk.cityEvents(c)[0]?.review).toBe("ok");
  expect(desk.online()).toBe(false);
  device.online(true);
  await settle();
  expect(desk.online()).toBe(true);
});

test("an event's zone, scope, run sheet, colour and cover are read from the shared kinds; the cover is a file to show", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  const cover = { $type: "blob", ref: { toString: () => "bafkreicover" }, mime: "image/jpeg", size: 3 };
  const base = event("读书会", NOW + 24 * HOUR);
  device.seed(HOST, {
    ...base,
    body: {
      ...base.body,
      tz: "Asia/Bangkok",
      scope: "polis",
      tint: "teal",
      agenda: [{ at: NOW + 25 * HOUR, title: "分享", who: "主讲" }],
      coverFile: cover,
    },
  } as never);
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  const e = desk.cityEvents(c)[0];
  if (!e) throw new Error("no event");
  expect(e).toMatchObject({ tz: "Asia/Bangkok", scope: "polis", tint: "teal", cover: "bafkreicover", coverType: "image/jpeg", src: null });
  expect(e.agenda).toHaveLength(1);
  expect(desk.coverOf(e)).toEqual({ cid: "bafkreicover", type: "image/jpeg" });
});

test("an event brought in from Social Layer says where it came from, and its picture there is its cover", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  const base = event("Demo day", NOW + 24 * HOUR);
  const src = { from: "Social Layer", id: "101", url: "https://sola.day/event/detail/101", group: "zuzalu", seen: NOW };
  device.seed(CURATOR, { ...base, body: { ...base.body, src, image: "https://datastore.sola.day/x.png" } } as never);
  const desk = await deskOn(device);
  const c = desk.pick();
  const e = c ? desk.cityEvents(c)[0] : undefined;
  expect(e?.src).toEqual({
    from: "Social Layer",
    id: "101",
    url: "https://sola.day/event/detail/101",
    group: "zuzalu",
    host: "",
    series: "",
  });
  expect(e && desk.coverOf(e)).toEqual({ url: "https://datastore.sola.day/x.png" });
});

test("taking an event off is the shared ev/trash: the calendar every app reads leaves it out; someone not in office cannot", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  device.seed(HOST, event("读书会", NOW + 24 * HOUR));
  // Signed by someone who holds no office: not honoured.
  device.seed(HOST, { type: "ev/trash", key: `${HOST}~读书会`, to: CITY, at: NOW - 1000, body: { on: true } });
  const desk = await deskOn(device);
  const c = desk.pick();
  if (!c) throw new Error("no city");
  const e = desk.cityEvents(c)[0];
  if (!e) throw new Error("no event");
  expect(e.trash).toBeNull();
  expect((await readCalendar(device.ctx.store as never, device.ctx.city?.now() as never)).map((h) => h.ref)).toEqual([e.id]);

  expect(await desk.bin(c, e, true)).toBe(true);
  expect(device.records("ev/trash").find((r) => r.header.by === CURATOR)?.body).toEqual({ on: true });
  expect(desk.cityEvents(c)).toEqual([]);
  expect(desk.binned(c)[0]?.trash).toMatchObject({ by: CURATOR });
  expect(await readCalendar(device.ctx.store as never, device.ctx.city?.now() as never)).toEqual([]);

  const binned = desk.binned(c)[0];
  if (!binned) throw new Error("not binned");
  await desk.bin(c, binned, false);
  expect(desk.cityEvents(c).map((x) => x.id)).toEqual([e.id]);
});
