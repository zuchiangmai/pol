// 门票 at the door: the guest's device signs a ticket for the event, the host's
// device reads it and checks the guest in with it (ev/seen how: "scan"). A
// ticket for another event, one older than a minute, and one shown for someone
// else do not let anyone in.

import { start, type TestDevice } from "@pol/app-kit/testing";
import { TICKET_CODE } from "@pol/app-kit/ticket";
import type { Ev, EventsApi } from "@pol/app-kit/views/events";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const OTHER = "did:zu:other";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);
const body = (title: string) => ({ title, start: at(20, 19), end: at(20, 21), place: "天台", about: "" });

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/** A host's event k1 (and k2) that the guest and another person signed up for, read by the page's api. */
async function door(): Promise<{ device: TestDevice; api: EventsApi; one: (key: string) => Ev }> {
  const device = start(events, { me: GUEST, residents: [HOST, GUEST, OTHER], now: NOW });
  device.office("coordinator", [HOST]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  device.seed(HOST, { type: "ev/event", key: "k2", to: CITY, at: NOW - 60_000, body: body("夜跑") });
  for (const who of [GUEST, OTHER]) device.seed(who, { type: "ev/join", key: `${HOST}~k1`, to: CITY, at: NOW - 50_000, body: {} });
  const api = device.shown()?.api as EventsApi;
  api.load();
  await settle();
  const one = (key: string): Ev => {
    const e = api.world().get(`${HOST}~${key}`);
    if (!e) throw new Error(`no event ${key}`);
    return e;
  };
  return { device, api, one };
}

test("a ticket the guest shows is read by the host and checks them in as a scan, and is never written", async () => {
  const { device, api, one } = await door();
  const code = await api.ticket(one("k1"));
  expect(code.startsWith(TICKET_CODE)).toBe(true);
  expect(device.records("ev/ticket")).toHaveLength(0);

  device.as(HOST, ["coordinator"]);
  device.tick(20_000);
  const read = await api.readTicket(one("k1"), code);
  expect(read).toMatchObject({ who: GUEST, why: "" });
  expect(await api.checkIn(one("k1"), read.who, { ticket: read.ticket })).toBe(true);
  const seen = device.records("ev/seen");
  expect(seen.map((r) => [r.header.by, r.header.key, r.body])).toEqual([
    [HOST, `k1~${GUEST}`, { who: GUEST, event: `${HOST}~k1`, how: "scan" }],
  ]);
  expect(one("k1").people.get(GUEST)?.status).toBe("checked");
});

test("another event's ticket does not count, read or handed to checkIn", async () => {
  const { device, api, one } = await door();
  const code = await api.ticket(one("k1"));
  device.as(HOST, ["coordinator"]);
  const read = await api.readTicket(one("k2"), code);
  expect(read).toMatchObject({ who: GUEST, why: "event" });
  await expect(api.checkIn(one("k2"), GUEST, { ticket: read.ticket })).rejects.toThrow("这是别场活动的门票");
  expect(device.records("ev/seen")).toHaveLength(0);
});

test("a ticket older than a minute is stale: checkIn says so and signs nothing, a manual check-in still works", async () => {
  const { device, api, one } = await door();
  const code = await api.ticket(one("k1"));
  device.as(HOST, ["coordinator"]);
  const read = await api.readTicket(one("k1"), code);
  expect(read.why).toBe("");
  // The host waits before pressing: the ticket is now older than a minute.
  device.tick(61_000);
  expect((await api.readTicket(one("k1"), code)).why).toBe("old");
  const err = await api.checkIn(one("k1"), GUEST, { ticket: read.ticket }).catch((x: unknown) => x);
  expect(err).toBeInstanceOf(Error);
  expect((err as { stale?: boolean }).stale).toBe(true);
  expect(device.records("ev/seen")).toHaveLength(0);
  await api.checkIn(one("k1"), GUEST, {});
  expect(device.records("ev/seen").map((r) => r.body)).toEqual([{ who: GUEST, event: `${HOST}~k1`, how: "manual" }]);
});

test("someone else's ticket does not check this person in", async () => {
  const { device, api, one } = await door();
  const code = await api.ticket(one("k1"));
  device.as(HOST, ["coordinator"]);
  const read = await api.readTicket(one("k1"), code);
  const err = await api.checkIn(one("k1"), OTHER, { ticket: read.ticket }).catch((x: unknown) => x);
  expect((err as Error).message).toBe("门票与出示的人不符");
  expect((err as { stale?: boolean }).stale).toBeUndefined();
  // A ticket whose fields were changed after it was read is read again from its signed header.
  const posed = { ...(read.ticket as object), who: OTHER };
  await expect(api.checkIn(one("k1"), OTHER, { ticket: posed })).rejects.toThrow("门票与出示的人不符");
  expect(device.records("ev/seen")).toHaveLength(0);
});

test("a ticket is signed only by someone with an identity; text that is not a ticket reads as bad", async () => {
  const { device, api, one } = await door();
  device.as("");
  await expect(api.ticket(one("k1"))).rejects.toThrow("请先登录");
  expect((await api.readTicket(one("k1"), "not a ticket")).why).toBe("bad");
});
