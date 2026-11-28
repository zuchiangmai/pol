// Social Layer through the city's sola service (svc.sola): the city's login,
// sending an approved event and following it as it changes, what failed and a
// send by hand, and reading a group's events. The host signs nothing: the
// curator or coordinator whose device sent an event signs sola/sent.

import { type FakeService, failure, start, type TestDevice } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as sola from "../src/index.ts";
import type { SolaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ADA = "did:zu:ada"; // a coordinator
const CY = "did:zu:cy"; // a curator
const BOB = "did:zu:bob"; // a resident
const DAY = 86_400_000;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/** A Social Layer service in memory: what was pushed, under which id; `fail` makes the next push fail. */
function service() {
  const pushed: ValueMap[] = [];
  const cancelled: string[] = [];
  let fail: Error | undefined;
  let state: ValueMap = { on: true, broken: false, account: { id: "9", name: "city-account" } };
  const fake: FakeService = async (call, input) => {
    if (call === "state") return state;
    if (call === "code") return {};
    if (call === "login") {
      state = { on: true, broken: false, account: { id: "9", name: "city-account" } };
      return { account: { id: "9", name: "city-account" } };
    }
    if (call === "logout") {
      state = { on: false, broken: false };
      return {};
    }
    if (call === "push") {
      if (fail) {
        const err = fail;
        fail = undefined;
        throw err;
      }
      pushed.push(input);
      const id = typeof input.id === "string" ? input.id : String(pushed.length + 4);
      return { id, url: `https://sola.day/event/detail/${id}`, status: "published" };
    }
    if (call === "cancel") {
      cancelled.push(String(input.id));
      return {};
    }
    return {
      events: [
        {
          id: "301",
          title: "Demo",
          about: "",
          start: NOW + DAY,
          tz: "UTC",
          place: "Hall",
          url: "https://sola.day/event/detail/301",
          image: "",
        },
        { id: "bad id", title: "x", start: NOW },
      ],
    };
  };
  const failNext = (err: Error): void => {
    fail = err;
  };
  return { fake, pushed, cancelled, failNext };
}

function city(me: string, roles: ("coordinator" | "curator")[], svc?: FakeService): TestDevice {
  const device = start(sola, { me, roles, residents: [ADA, CY, BOB], now: NOW, ...(svc ? { services: { sola: svc } } : {}) });
  device.office("coordinator", [ADA]);
  device.office("curator", [CY]);
  device.seed(ADA, {
    type: "sola/bind",
    key: "bind",
    to: CITY,
    at: NOW - DAY,
    body: { group: "42", on: true, name: "our-city", nickname: "Our City" },
  });
  device.seed(CY, {
    type: "sola/rule",
    key: "rule",
    to: CITY,
    at: NOW - DAY,
    body: { policy: "auto", kind: "meetup", venues: [{ place: "hall a", id: "v7", name: "Hall A" }] },
  });
  return device;
}

const talk = (title: string, extra: object = {}) => ({
  type: "ev/event",
  key: "talk",
  to: CITY,
  body: { title, start: NOW + DAY, end: NOW + DAY + 3_600_000, place: "Hall A", about: "", tz: "Asia/Bangkok", ...extra },
});

const layerOn = async (device: TestDevice): Promise<SolaModel> => {
  const model = device.model<SolaModel>("sola");
  await model.refresh();
  await settle();
  return model;
};
/** What the model's parts read now. */
const now = (model: SolaModel) => model.sources.layer.getSnapshot();
const pushes = (device: TestDevice) => device.calls.filter((c) => c.call === "push" || c.call === "cancel");

test("a coordinator signs the city in and out through the service; a curator may not; the status says the login", async () => {
  const { fake } = service();
  const device = city(ADA, ["coordinator"], fake);
  const api = await layerOn(device);
  expect(now(api).served).toBe(true);
  expect(now(api).status).toMatchObject({ on: true, here: true, broken: false, account: { id: "9", name: "city-account" } });

  await api.requestCode({ id: CITY }, " city@example.org ");
  expect(await api.login({ id: CITY }, "city@example.org", "123456")).toEqual({ account: { id: "9", name: "city-account" } });
  await api.logout({ id: CITY });
  expect(now(api).status?.broken).toBe(true);
  expect(device.calls.map((c) => [c.call, c.input])).toEqual([
    ["state", {}],
    ["code", { email: "city@example.org" }],
    ["login", { email: "city@example.org", code: "123456" }],
    ["state", {}],
    ["logout", {}],
    ["state", {}],
  ]);

  device.as(CY, ["curator"]);
  await expect(api.requestCode({ id: CITY }, "city@example.org")).rejects.toThrow("仅协调者可连接 Social Layer");
});

test("an approved event goes out from the device of the curator who approved it, once; it follows changes and cancelling", async () => {
  const sl = service();
  const device = city(CY, ["curator"], sl.fake);
  device.seed(BOB, { ...talk("夜谈"), at: NOW - 3000 });
  device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 2000, body: { ok: true } });
  const api = await layerOn(device);

  expect(sl.pushed).toEqual([
    {
      group: "42",
      event: { title: "夜谈", about: "", start: NOW + DAY, end: NOW + DAY + 3_600_000, tz: "Asia/Bangkok", kind: "meetup", venue: "v7" },
    },
  ]);
  const sent = device.records("sola/sent");
  expect(sent.map((r) => [r.header.by, r.header.key])).toEqual([[CY, `${BOB}~talk`]]);
  expect(now(api).status?.events[`${BOB}~talk`]).toMatchObject({ state: "sent", id: "5", url: "https://sola.day/event/detail/5" });

  // Read again: nothing new to send.
  await api.refresh();
  await settle();
  expect(pushes(device)).toHaveLength(1);

  // The host changes it: the change goes to the same event there.
  device.tick(1000);
  device.seed(BOB, { ...talk("夜谈 · 改期"), at: NOW + 1000 });
  await api.refresh();
  await settle();
  expect(sl.pushed.at(-1)).toMatchObject({ group: "42", id: "5", event: { title: "夜谈 · 改期" } });

  // Cancelled: it is cancelled there.
  device.seed(BOB, { ...talk("夜谈 · 改期", { cancelled: true, state: "cancelled" }), at: NOW + 2000 });
  await api.refresh();
  await settle();
  expect(sl.cancelled).toEqual(["5"]);
  expect(now(api).status?.events[`${BOB}~talk`]).toMatchObject({ state: "cancelled", id: "5" });
});

test("another reviewer's device leaves the event to its sender, and may send it by hand; a resident's sola/sent is not honoured", async () => {
  const sl = service();
  const device = city(ADA, ["coordinator"], sl.fake);
  device.seed(BOB, { ...talk("夜谈"), at: NOW - 3000 });
  device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 2000, body: { ok: true } });
  device.seed(BOB, { type: "sola/sent", key: `${BOB}~talk`, to: CITY, at: NOW - 1000, body: { state: "sent", id: "666" } });
  const api = await layerOn(device);
  expect(pushes(device)).toEqual([]);
  expect(now(api).status?.events[`${BOB}~talk`]).toBeUndefined();

  const e = now(api).events.get(`${BOB}~talk`);
  if (!e) throw new Error("no event");
  await api.retry(e);
  expect(sl.pushed).toHaveLength(1);
  expect(device.records("sola/sent").find((r) => r.header.by === ADA)?.body).toMatchObject({ state: "sent", id: "5" });

  // A resident cannot send.
  device.as(BOB);
  await expect(api.retry(e)).rejects.toThrow("仅协调者和策展人可执行此操作");
});

test("an event that came from V0.2 is not sent on a device's own account, since V0.2 sent it or kept it back; by hand it goes, and is then followed", async () => {
  const sl = service();
  const device = city(CY, ["curator"], sl.fake);
  // The host signed it again on upgrading: the record says which V0.2 record it was.
  device.seed(BOB, { ...talk("旧版里办的", { v02: { id: "a".repeat(64), at: NOW - 9 * DAY } }), at: NOW - 3000 });
  device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 2000, body: { ok: true } });
  const api = await layerOn(device);
  expect(pushes(device)).toEqual([]);
  expect(device.records("sola/sent")).toEqual([]);

  const e = now(api).events.get(`${BOB}~talk`);
  if (!e) throw new Error("no event");
  await api.retry(e);
  expect(sl.pushed).toHaveLength(1);

  // Sent from here once, it is this city's on Social Layer like any other: a change follows on its own.
  device.tick(1000);
  device.seed(BOB, { ...talk("旧版里办的 · 改期", { v02: { id: "a".repeat(64), at: NOW - 9 * DAY } }), at: NOW + 1000 });
  await api.refresh();
  await settle();
  expect(sl.pushed.at(-1)).toMatchObject({ id: "5", event: { title: "旧版里办的 · 改期" } });
});

test("a send Social Layer refused is signed as failed with its reason and waits for a hand; 不带场地发送 leaves the venue out", async () => {
  const sl = service();
  sl.failNext(failure("refused", "Social Layer did not take it: venue is closed", "sola", "push"));
  const device = city(CY, ["curator"], sl.fake);
  device.seed(BOB, { ...talk("夜谈"), at: NOW - 3000 });
  device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 2000, body: { ok: true } });
  const api = await layerOn(device);
  expect(now(api).status?.events[`${BOB}~talk`]).toMatchObject({ state: "failed", said: "Social Layer did not take it: venue is closed" });

  await api.refresh();
  await settle();
  expect(sl.pushed).toEqual([]);

  const e = now(api).events.get(`${BOB}~talk`);
  if (!e) throw new Error("no event");
  await api.retry(e, true);
  expect(sl.pushed).toHaveLength(1);
  expect((sl.pushed[0]?.event as ValueMap | undefined)?.venue).toBeUndefined();
  expect(now(api).status?.events[`${BOB}~talk`]?.state).toBe("sent");
});

test("with no network nothing is signed, and the next reading sends it", async () => {
  const sl = service();
  const device = city(CY, ["curator"], sl.fake);
  device.seed(BOB, { ...talk("夜谈"), at: NOW - 3000 });
  device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 2000, body: { ok: true } });
  device.online(false);
  const api = await layerOn(device);
  expect(device.records("sola/sent")).toEqual([]);
  const e = now(api).events.get(`${BOB}~talk`);
  if (!e) throw new Error("no event");
  await expect(api.retry(e)).rejects.toThrow("没有联网。");
  device.online(true);
  await api.refresh();
  await settle();
  expect(sl.pushed).toHaveLength(1);
});

test("an event not to go stays here: waiting for review, kept to residents, or the host said no", async () => {
  const sl = service();
  const device = city(CY, ["curator"], sl.fake);
  device.seed(CY, { ...talk("自己的", { scope: "polis" }), at: NOW - 3000 });
  device.seed(BOB, { type: "ev/event", key: "wait", to: CITY, at: NOW - 3000, body: { ...talk("待审").body } });
  device.seed(CY, { type: "ev/review", key: `${BOB}~wait`, to: CITY, at: NOW - 2500, body: { ok: false } });
  device.seed(BOB, { type: "ev/event", key: "no", to: CITY, at: NOW - 3000, body: { ...talk("不发").body } });
  device.seed(CY, { type: "ev/review", key: `${BOB}~no`, to: CITY, at: NOW - 2000, body: { ok: true } });
  device.seed(BOB, { type: "sola/pick", key: `${BOB}~no`, to: CITY, at: NOW - 1000, body: { send: false } });
  await layerOn(device);
  expect(pushes(device)).toEqual([]);
});

test("a group's events read through the service, in V0.2's shape", async () => {
  const { fake } = service();
  const device = city(CY, ["curator"], fake);
  const api = await layerOn(device);
  const got = await api.pull({ id: CITY }, "42", { from: NOW, to: NOW + 7 * DAY });
  expect(device.calls.at(-1)).toEqual({ service: "sola", call: "pull", input: { group: "42", from: NOW, to: NOW + 7 * DAY } });
  expect(got).toEqual([
    expect.objectContaining({
      id: "301",
      title: "Demo",
      start: NOW + DAY,
      end: null,
      url: "https://sola.day/event/detail/301",
      group: { id: "42", name: "42", nickname: "42" },
    }),
  ]);
  await expect(api.pull({ id: CITY }, "not a group!")).rejects.toThrow("Social Layer 群组链接不正确");
});

test("an event a curator took off every app is cancelled on Social Layer by the one who took it off", async () => {
  const sl = service();
  const device = city(CY, ["curator"], sl.fake);
  device.seed(BOB, { ...talk("夜谈"), at: NOW - 3000 });
  device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 2000, body: { ok: true } });
  const api = await layerOn(device);
  expect(sl.pushed).toHaveLength(1);
  device.seed(CY, { type: "ev/trash", key: `${BOB}~talk`, to: CITY, at: NOW + 1000, body: { on: true } });
  await api.refresh();
  await settle();
  expect(now(api).events.has(`${BOB}~talk`)).toBe(false);
  expect(sl.cancelled).toEqual(["5"]);
  expect(device.records("sola/sent").at(-1)?.body).toMatchObject({ state: "cancelled", id: "5" });
});
