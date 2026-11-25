// The events the city keeps from V0.2 (kinds/v02.ts) in 活动: shown as V0.2
// listed them, with V0.2's sign-ups; anyone signs up for them, and only their
// host's tools wait until their host signs them again; then the host's own
// record takes their place.

import { standIn } from "@pol/app-kit";
import { reading, readingsAsked, start, type TestDevice } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";
import { arrive, modelOn, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const ME = "did:zu:me";
const HOST = "did:zu:host";
const A = "a".repeat(64);
const B = "b".repeat(64);
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const OLD = `${standIn(A)}~talk`;

const body = (title: string) => ({ title, start: NOW + 86_400_000, end: NOW + 90_000_000, place: "天台", about: "" });

/** A reading exactly as the contract says (zumind 0165: of the record's own type, its v02 naming the author), signed by the city. */
function archive(device: TestDevice, type: string, key: string, author: string, inner: object, id: string, listed?: boolean): void {
  device.seed(
    CITY,
    reading({
      type: type,
      key: `as-${id}`,
      to: CITY,
      as: key,
      author,
      body: { ...inner, v02: { id, at: NOW - 86_400_000 } },
      from: [id],
      ...(listed === undefined ? {} : { listed }),
    }),
  );
}

test("an archived event is on the calendar with V0.2's sign-ups; anyone signs up for it, and nobody reviews or manages it", async () => {
  const device = start(events, { me: ME, roles: ["coordinator"], residents: [ME], now: NOW });
  archive(device, "ev/event", "talk", A, body("旧版活动"), "e1", true);
  archive(device, "ev/event", "hidden", A, body("没上日历"), "e2", false);
  archive(device, "ev/join", OLD, B, {}, "j1");
  const api = await modelOn(device);
  expect([...snapOf(api).world.keys()]).toEqual([OLD]);
  const e = snapOf(api).world.get(OLD);
  expect(e).toMatchObject({ archived: true, host: standIn(A), review: "ok", everListed: true });
  expect([...(e?.going.keys() ?? [])]).toEqual([standIn(B)]);
  if (!e) return;
  await expect(api.review(e, false, "不行")).rejects.toThrow("旧版");
  await expect(api.setHosts(e, [ME])).rejects.toThrow("旧版");
  await expect(api.state(e, "cancelled")).rejects.toThrow("旧版");
  await expect(api.edit(e, { title: "改" })).rejects.toThrow("旧版");
  expect(device.records("ev/review")).toEqual([]);
  // A sign-up is the person's own (zumind 0165): to the event as the city keeps it, until its host signs it again.
  await api.join(e);
  expect(
    device
      .records("ev/join")
      .filter((r) => r.header.by === ME)
      .map((r) => r.header.key),
  ).toEqual([OLD]);
  expect([...(snapOf(api).world.get(OLD)?.going.keys() ?? [])].sort()).toEqual([ME, standIn(B)].sort());
  // Its ticket shows at the door, and the person may leave it again.
  const going = snapOf(api).world.get(OLD);
  if (!going) return;
  expect(await api.ticket(going)).toMatch(/^os:ticket:/);
  await api.leave(going);
  expect([...(snapOf(api).world.get(OLD)?.going.keys() ?? [])]).toEqual([standIn(B)]);
  // Of what the city keeps from V0.2, 活动 asks for the events' class alone: no recording's, item's or card's reading.
  expect(readingsAsked(device, CITY)).toEqual(["ev/*"]);
  // A curator/coordinator's ev/trash hides an archived V0.2 event from 活动, and restoring brings it back.
  device.seed(ME, { type: "ev/trash", key: OLD, to: CITY, body: { on: true } });
  await arrive(device);
  expect([...snapOf(api).world.keys()]).toEqual([]);
  device.seed(ME, { type: "ev/trash", key: OLD, to: CITY, body: { on: false } });
  await arrive(device);
  expect([...snapOf(api).world.keys()]).toEqual([OLD]);
});

test("once its host signs it again, the host's record takes its place and a real sign-up to it counts", async () => {
  const device = start(events, { me: ME, residents: [ME, HOST], now: NOW });
  archive(device, "ev/event", "talk", A, body("旧版活动"), "e1", true);
  archive(device, "ev/join", OLD, B, {}, "j1");
  device.seed(CITY, { type: "v02/link", key: A, to: CITY, body: { id: A, did: HOST } });
  device.seed(HOST, { type: "ev/event", key: "talk", to: CITY, body: { ...body("旧版活动"), v02: { id: "e1", at: NOW - 86_400_000 } } });
  const api = await modelOn(device);
  const id = `${HOST}~talk`;
  expect([...snapOf(api).world.keys()]).toEqual([id]);
  const e = snapOf(api).world.get(id);
  // V0.2 listed it: no review needed again; its host is the host now.
  expect(e).toMatchObject({ host: HOST, review: "ok" });
  expect(e?.archived).toBeUndefined();
  if (!e) return;
  await api.join(e);
  expect([...(snapOf(api).world.get(id)?.going.keys() ?? [])]).toEqual([standIn(B), ME]);
});

test("an event V0.2 took in from elsewhere is the city's own record once the city takes it in: V0.2's sign-ups and old links follow", async () => {
  const device = start(events, { me: ME, roles: ["coordinator"], residents: [ME], now: NOW });
  const src = { from: "Social Layer", id: "77", gid: "g1", url: "https://sola.day/event/detail/77" };
  const id7 = "7".repeat(64);
  const kept = `${standIn(A)}~sl-77`;
  archive(device, "ev/event", "sl-77", A, { ...body("收进来的"), src }, id7, true);
  archive(device, "ev/join", kept, B, {}, "j7");
  // Until the city takes it in, it is the event V0.2 left, and V0.2's id leads to it.
  const api = await modelOn(device);
  expect([...snapOf(api).world.keys()]).toEqual([kept]);
  expect(snapOf(api).world.get(kept)).toMatchObject({ archived: true, was: id7 });

  device.seed(ME, { type: "sola/auto", key: "g1", to: CITY, body: { on: true, key: CITY } });
  device.seed(CITY, { type: "ev/event", key: "sola-77", to: CITY, body: { ...body("收进来的"), src } });
  await arrive(device);
  const now = `${CITY}~sola-77`;
  expect([...snapOf(api).world.keys()]).toEqual([now]);
  const e = snapOf(api).world.get(now);
  expect(e).toMatchObject({ review: "ok", also: [kept, id7] });
  expect(e?.archived).toBeUndefined();
  expect([...(e?.going.keys() ?? [])]).toEqual([standIn(B)]);
  // It is nobody's read-only copy any more: a resident signs up to it.
  if (!e) return;
  await api.join(e);
  expect([...(snapOf(api).world.get(now)?.going.keys() ?? [])]).toEqual([standIn(B), ME]);
});
