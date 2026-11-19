// What 活动 hands to the view that came with pol (V0.2's events): the events
// folded as V0.2's views read them, and V0.2's rules judged in each action.

import { start, type TestDevice } from "@pol/app-kit/testing";
import type { Ev, EventsApi } from "@pol/app-kit/views/events";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);
const body = (title: string, extra: object = {}) => ({ title, start: at(20, 19), end: at(20, 21), place: "天台", about: "", ...extra });

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

async function apiOn(device: TestDevice): Promise<EventsApi> {
  const shown = device.shown();
  expect(shown?.view).toBe("events");
  const api = shown?.api as EventsApi;
  api.load();
  await settle();
  return api;
}

const one = (api: EventsApi, id: string): Ev => {
  const e = api.world().get(id);
  if (!e) throw new Error(`no event ${id}`);
  return e;
};

test("the calendar and one event read as V0.2's fold gave them, at once and from memory", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW });
  const api = device.shown()?.api as EventsApi;
  // Before anything is read: an empty world, and no waiting.
  expect(api.world().size).toBe(0);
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
  api.onChange(() => changes++);
  api.load();
  await settle();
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
  // Someone who may not review the city's events waits for review; the world is the same map until something changes.
  expect(one(api, `${GUEST}~k2`).review).toBe("wait");
  expect(api.world()).toBe(api.world());
  expect(api.me).toBe(HOST);
  expect(api.curates(CITY)).toBe(true);
});

test("signing up: going at once, or waiting for a host when it asks; a host's no carries its reason; leaving takes it back", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await apiOn(device);
  const id = `${HOST}~k1`;

  device.as(GUEST);
  await api.join(one(api, id));
  expect(device.records("ev/join").map((r) => [r.header.by, r.header.key])).toEqual([[GUEST, id]]);
  let p = one(api, id).people.get(GUEST);
  expect(p).toMatchObject({ status: "going", signup: "going", joinAt: NOW });
  expect(one(api, id).going.has(GUEST)).toBe(true);
  // Signing up twice changes nothing.
  await api.join(one(api, id));
  expect(device.records("ev/join")).toHaveLength(1);

  await api.leave(one(api, id));
  expect(one(api, id).people.has(GUEST)).toBe(false);

  // The host turns approval on: a new sign-up waits; those let in before stay in.
  device.as(HOST, ["coordinator"]);
  await api.edit(one(api, id), { approve: true });
  expect(one(api, id).approve).toBe(true);
  device.tick(1000);
  device.as(GUEST);
  await api.join(one(api, id));
  expect(one(api, id).people.get(GUEST)?.status).toBe("pending");
  await expect(api.decide(one(api, id), [GUEST], true)).rejects.toThrow("只有主办能这样做");

  device.as(HOST, ["coordinator"]);
  device.tick(1000);
  await api.decide(one(api, id), [GUEST], false, "  名额给了早报名的人  ");
  p = one(api, id).people.get(GUEST);
  expect(p).toMatchObject({ status: "rejected", why: "名额给了早报名的人", noBy: HOST });
  device.tick(1000);
  await api.decide(one(api, id), [GUEST], true);
  expect(one(api, id).people.get(GUEST)).toMatchObject({ status: "going", okBy: HOST, why: "" });
  expect(
    one(api, id)
      .people.get(GUEST)
      ?.log.map((x) => x.k),
  ).toEqual(["join", "ok"]);

  // The person sees the host's word once on this device: looking at the event marks it seen.
  device.as(GUEST);
  expect(api.joinSeen().ids[id]).toBeUndefined();
  api.look(id);
  expect(api.joinSeen().ids[id]).toBe(`ok:${NOW + 3000}`);
  expect(device.kept.size).toBeGreaterThan(0);
});

test("a sign-up after it began does not count, a full event takes no more, a cancelled one none", async () => {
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
    key: "off",
    to: CITY,
    at: NOW - 60_000,
    body: body("取消了", { state: "cancelled", cancelled: true }),
  });
  // A sign-up past the cap, signed somewhere that did not check, is not taken either.
  device.seed("did:zu:third", { type: "ev/join", key: `${HOST}~full`, to: CITY, at: NOW - 20_000, body: {} });
  const api = await apiOn(device);

  const full = one(api, `${HOST}~full`);
  expect([...full.going.keys()]).toEqual(["did:zu:early"]);
  await expect(api.join(full)).rejects.toThrow("人数已满");
  expect(one(api, `${HOST}~begun`).people.size).toBe(0);
  await expect(api.join(one(api, `${HOST}~begun`))).rejects.toThrow("报名已截止");
  expect(one(api, `${HOST}~off`).state).toBe("cancelled");
  await expect(api.join(one(api, `${HOST}~off`))).rejects.toThrow("活动已取消");
  expect(device.records("ev/join").filter((r) => r.header.by === GUEST)).toHaveLength(0);
});

test("a sign-up written with no way to the city counts at once and says it waits", async () => {
  const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW, offline: true });
  device.office("coordinator", [HOST]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await apiOn(device);
  await api.join(one(api, `${HOST}~k1`));
  const e = one(api, `${HOST}~k1`);
  expect(e.people.get(GUEST)?.status).toBe("going");
  expect(e.going.get(GUEST)?.pending).toBe(true);

  device.online(true);
  await settle();
  expect(one(api, `${HOST}~k1`).going.get(GUEST)?.pending).toBe(false);
});

test("what waits for the kernel or the city's host says so, and signs nothing", async () => {
  const device = start(events, { me: HOST, roles: ["coordinator"], now: NOW });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  const api = await apiOn(device);
  const e = one(api, `${HOST}~k1`);
  await expect(api.ticket(e)).rejects.toThrow("tickets are not signed yet");
  await expect(api.readTicket(e, "os:ticket:x")).rejects.toThrow("tickets are not signed yet");
  await expect(api.checkIn(e, GUEST, { ticket: {} })).rejects.toThrow("tickets are not signed yet");
  await expect(api.uploadCover(e, { name: "a.png", type: "image/png", bytes: new Uint8Array(1) })).rejects.toThrow(
    "files are not carried yet",
  );
  await expect(api.covers(e)).rejects.toThrow("files are not carried yet");
  await expect(api.medals(e, "灯塔")).rejects.toThrow("the city's AI is not carried yet");
  await expect(api.badge(e)).rejects.toThrow("Open Badges credentials are not signed yet");
  await expect(api.linkCard("https://example.org")).rejects.toThrow("link cards are not carried yet");
  await expect(api.places("天台", "zh-Hans")).rejects.toThrow("maps are not carried yet");
  await expect(api.importFrom("luma", "https://lu.ma/x")).rejects.toThrow("external calendars are not carried yet");
  await expect(api.pushTo(e, ["did:zu:other"])).rejects.toThrow("cities do not talk to one another yet");
  expect(device.records("ev/event")).toHaveLength(1);
  expect(api.coverOf(e)).toBe("");
});
