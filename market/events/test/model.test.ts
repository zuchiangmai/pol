// 活动's model as its interface plugin reads it: one source whose snapshot
// keeps every part that did not change, read again from this device alone,
// and the tile's count and dot.

import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as events from "../src/index.ts";
import type { EventsModel } from "../src/model.ts";
import { arrive, modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);
const body = (title: string, extra: object = {}) => ({ title, start: at(20, 19), end: at(20, 21), place: "天台", about: "", ...extra });

test("reading again reads this device alone; a snapshot that did not change is the same, and an event that did not change is the same object", async () => {
  const device = start(events, { me: HOST, residents: [HOST, GUEST], now: NOW, offline: true });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  device.seed(HOST, { type: "ev/event", key: "k2", to: CITY, at: NOW - 60_000, body: body("夜跑") });
  // The first reading, as the app came up, read the city this device holds; from here on nothing asks the host.
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const settled = vi.spyOn(device.ctx.city, "settled");
  const model = await modelOn(device);
  const first = snapOf(model);
  expect(first.loaded).toBe(true);
  expect([...first.world.keys()].sort()).toEqual([`${HOST}~k1`, `${HOST}~k2`]);

  // The records changed (what waited was delivered): read again, from here, and nothing the page shows changed.
  device.online(true);
  await device.settle();
  expect(snapOf(model)).toBe(first);
  expect(settled).toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();

  // One event changes: the world is a new map, the other event the same object, and the rest of the snapshot as it was.
  await model.join(one(model, `${HOST}~k1`));
  const next = snapOf(model);
  expect(next).not.toBe(first);
  expect(next.world).not.toBe(first.world);
  expect(next.world.get(`${HOST}~k1`)).not.toBe(first.world.get(`${HOST}~k1`));
  expect(next.world.get(`${HOST}~k2`)).toBe(first.world.get(`${HOST}~k2`));
  expect(next.city).toBe(first.city);
  expect(next.pref).toBe(first.pref);
  expect(next.gone).toBe(first.gone);
  expect(refresh).not.toHaveBeenCalled();
});

test("the snapshot carries the city as 活动 reads it, and the page's choices, kept on this device at once", async () => {
  const device = start(events, { me: HOST, roles: ["curator"], residents: [HOST, GUEST], now: NOW });
  const model = await modelOn(device);
  expect(snapOf(model)).toMatchObject({ me: HOST, city: { id: CITY, name: "本城", member: true, reviewer: true } });
  expect([...(snapOf(model).city?.members ?? [])]).toEqual([HOST, GUEST]);
  expect(snapOf(model).pref).toEqual({ when: "up", view: "list", f: "all" });

  await model.setPref("tab", "mine");
  expect(snapOf(model).pref).toEqual({ when: "up", view: "list", f: "all", tab: "mine" });
  expect(device.kept.get("events/pref\u0000pref")).toMatchObject({ tab: "mine" });

  // Another start on this device reads the choice back.
  const again = start(events, { me: HOST, residents: [HOST], now: NOW });
  for (const [k, v] of device.kept) again.kept.set(k, v);
  const later = await modelOn(again);
  expect(snapOf(later).pref.tab).toBe("mine");
});

test("the tile counts the sign-ups waiting in the person's events that are not over, says so on its line, and has a dot for a review not seen", async () => {
  const device = start(events, { me: HOST, residents: [HOST, GUEST], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("小组", { approve: true, approveSince: 0 }) });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~k1`, to: CITY, at: NOW - 1000, body: {} });
  const model: EventsModel = await modelOn(device);
  expect(model.tile.getSnapshot()).toEqual({ waiting: 1, label: "1 人待审批", unread: false });

  // A curator lets it onto the calendar, after this device began keeping what the person saw: a dot until they look.
  device.office("curator", ["did:zu:curator"]);
  device.seed("did:zu:curator", { type: "ev/review", key: `${HOST}~k1`, to: CITY, at: NOW + 1000, body: { ok: true } });
  await arrive(device);
  expect(model.tile.getSnapshot()).toMatchObject({ waiting: 1, unread: true });
  await model.look(`${HOST}~k1`);
  expect(model.tile.getSnapshot()).toMatchObject({ waiting: 1, unread: false });

  // Someone else sees nothing waiting for them.
  device.as(GUEST);
  await arrive(device);
  expect(model.tile.getSnapshot()).toEqual({ waiting: 0, unread: false });
});

test("with no way to the city, the page opens on what this device holds, and a sign-up and a new event are written, marked unsent (zumind 0143)", async () => {
  const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW, offline: true });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const model = await modelOn(device);
  expect(snapOf(model).loaded).toBe(true);
  expect(one(model, `${HOST}~k1`)).toMatchObject({ title: "读书会", pending: false });

  await model.join(one(model, `${HOST}~k1`));
  expect(one(model, `${HOST}~k1`).going.get(GUEST)?.pending).toBe(true);
  const id = await model.create({ title: "夜跑", start: at(21, 19), end: at(21, 21) });
  expect(one(model, id)).toMatchObject({ title: "夜跑", pending: true });
});
