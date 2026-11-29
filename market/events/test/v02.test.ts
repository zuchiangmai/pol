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
  await api.join(e);
  expect(
    device
      .records("ev/join")
      .filter((r) => r.header.by === ME)
      .map((r) => r.header.key),
  ).toEqual([OLD]);
  expect([...(snapOf(api).world.get(OLD)?.going.keys() ?? [])].sort()).toEqual([ME, standIn(B)].sort());
  const going = snapOf(api).world.get(OLD);
  if (!going) return;
  expect(await api.ticket(going)).toMatch(/^os:ticket:/);
  await api.leave(going);
  expect([...(snapOf(api).world.get(OLD)?.going.keys() ?? [])]).toEqual([standIn(B)]);
  expect(readingsAsked(device, CITY)).toEqual(["ev/*"]);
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
  if (!e) return;
  await api.join(e);
  expect([...(snapOf(api).world.get(now)?.going.keys() ?? [])]).toEqual([standIn(B), ME]);
});
