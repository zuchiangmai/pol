// What 活动 hands to the view that came with pol (V0.2's events): the events
// folded as V0.2's views read them, and V0.2's rules judged in each action.

import { start, type TestDevice } from "@pol/app-kit/testing";
import type { Ev, EventsApi } from "@pol/app-kit/views/events";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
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
