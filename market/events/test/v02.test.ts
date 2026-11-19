// The events the city keeps from V0.2 (kinds/v02.ts) in 活动: shown as V0.2
// listed them, with V0.2's sign-ups, and nobody acts on them until their host
// signs them again; then the host's own record takes their place.

import { standIn } from "@pol/app-kit";
import { start, type TestDevice } from "@pol/app-kit/testing";
import type { EventsApi } from "@pol/app-kit/views/events";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";

const CITY = "did:zu:city";
const ME = "did:zu:me";
const HOST = "did:zu:host";
const A = "a".repeat(64);
const B = "b".repeat(64);
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const OLD = `${standIn(A)}~talk`;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};
const body = (title: string) => ({ title, start: NOW + 86_400_000, end: NOW + 90_000_000, place: "天台", about: "" });

/** A v02/as entry exactly as the contract says, signed by the city. */
function archive(device: TestDevice, type: string, key: string, author: string, inner: object, id: string, listed?: boolean): void {
  device.seed(CITY, {
    type: "v02/as",
    key: `as-${id}`,
    to: CITY,
    body: {
      type,
      key,
      author,
      at: NOW - 86_400_000,
      body: { ...inner, v02: { id, at: NOW - 86_400_000 } },
      from: [id],
      ...(listed === undefined ? {} : { listed }),
    },
  });
}

async function apiOn(device: TestDevice): Promise<EventsApi> {
  const api = device.shown()?.api as EventsApi;
  api.load();
  await settle();
  return api;
}

test("an archived event is on the calendar with V0.2's sign-ups, and nobody joins, reviews or manages it", async () => {
  const device = start(events, { me: ME, roles: ["coordinator"], residents: [ME], now: NOW });
  archive(device, "ev/event", "talk", A, body("旧版活动"), "e1", true);
  archive(device, "ev/event", "hidden", A, body("没上日历"), "e2", false);
  archive(device, "ev/join", OLD, B, {}, "j1");
  const api = await apiOn(device);
  expect([...api.world().keys()]).toEqual([OLD]);
  const e = api.world().get(OLD);
  expect(e).toMatchObject({ archived: true, host: standIn(A), review: "ok", everListed: true });
  expect([...(e?.going.keys() ?? [])]).toEqual([standIn(B)]);
  if (!e) return;
  await expect(api.join(e)).rejects.toThrow("旧版");
  await expect(api.review(e, false, "不行")).rejects.toThrow("旧版");
  await expect(api.setHosts(e, [ME])).rejects.toThrow("旧版");
  await expect(api.state(e, "cancelled")).rejects.toThrow("旧版");
  await expect(api.edit(e, { title: "改" })).rejects.toThrow("旧版");
  expect(device.records("ev/join")).toEqual([]);
  expect(device.records("ev/review")).toEqual([]);
});

test("once its host signs it again, the host's record takes its place and a real sign-up to it counts", async () => {
  const device = start(events, { me: ME, residents: [ME, HOST], now: NOW });
  archive(device, "ev/event", "talk", A, body("旧版活动"), "e1", true);
  archive(device, "ev/join", OLD, B, {}, "j1");
  device.seed(HOST, { type: "v02/from", key: A, to: CITY, body: { id: A, statement: new Uint8Array(1) } });
  device.seed(HOST, { type: "ev/event", key: "talk", to: CITY, body: { ...body("旧版活动"), v02: { id: "e1", at: NOW - 86_400_000 } } });
  const api = await apiOn(device);
  const id = `${HOST}~talk`;
  expect([...api.world().keys()]).toEqual([id]);
  const e = api.world().get(id);
  // V0.2 listed it: no review needed again; its host is the host now.
  expect(e).toMatchObject({ host: HOST, review: "ok" });
  expect(e?.archived).toBeUndefined();
  if (!e) return;
  await api.join(e);
  expect([...(api.world().get(id)?.going.keys() ?? [])]).toEqual([standIn(B), ME]);
});
