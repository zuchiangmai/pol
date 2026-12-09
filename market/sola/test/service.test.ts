import { unwrapOutcome } from "@pol/app-kit";
import { type FakeService, failure, start, type TestDevice } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as sola from "../src/index.ts";
import type { SolaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ADA = "did:zu:ada";
const CY = "did:zu:cy";
const BOB = "did:zu:bob";
const DAY = 86_400_000;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function service() {
  const pushed: ValueMap[] = [];
  const cancelled: string[] = [];
  let fail: Error | undefined;
  let state: ValueMap = { on: true, broken: false, account: { id: "9", name: "city-account" } };
  const fake: FakeService = async (call, input) => {
    if (call === "state") return state;
    if (call === "connect") {
      const account = { id: "bot-9", name: "pol-7e5f4552", address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf" };
      state = { on: true, broken: false, account };
      return { account };
    }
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
  for (const host of [ADA, CY, BOB]) {
    const event = `${host}~talk`;
    device.seed(host, {
      type: "ev/capability",
      key: `${event}~sola`,
      to: CITY,
      at: NOW - DAY,
      body: { event, capability: "sola", enabled: true },
    });
  }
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
const now = (model: SolaModel) => model.sources.layer.getSnapshot();
const pushes = (device: TestDevice) => device.calls.filter((c) => c.call === "push" || c.call === "cancel");

test("a coordinator signs the city in and out through the service; a curator may not; the status says the login", async () => {
  const { fake } = service();
  const device = city(ADA, ["coordinator"], fake);
  const api = await layerOn(device);
  expect(now(api).served).toBe(true);
  expect(now(api).status).toMatchObject({ on: true, here: true, broken: false, account: { id: "9", name: "city-account" } });

  await unwrapOutcome(api.commands.requestCode.run({ email: " city@example.org " }));
  expect(await unwrapOutcome(api.commands.login.run({ email: "city@example.org", code: "123456" }))).toEqual({
    account: { id: "9", name: "city-account" },
  });
  await unwrapOutcome(api.commands.logout.run({}));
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
  await expect(unwrapOutcome(api.commands.requestCode.run({ email: "city@example.org" }))).rejects.toThrow(
    "Only coordinators can connect Social Layer.",
  );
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
      event: {
        title: "夜谈",
        about: "",
        start: NOW + DAY,
        end: NOW + DAY + 3_600_000,
        tz: "Asia/Bangkok",
        kind: "meetup",
        place: "Hall A",
        venue: "v7",
      },
    },
  ]);
  const sent = device.records("sola/sent");
  expect(sent.map((r) => [r.header.by, r.header.key])).toEqual([[CY, `${BOB}~talk`]]);
  expect(now(api).status?.events[`${BOB}~talk`]).toMatchObject({ state: "sent", id: "5", url: "https://sola.day/event/detail/5" });

  await api.refresh();
  await settle();
  expect(pushes(device)).toHaveLength(1);

  device.tick(1000);
  device.seed(BOB, { ...talk("夜谈 · 改期"), at: NOW + 1000 });
  await api.refresh();
  await settle();
  expect(sl.pushed.at(-1)).toMatchObject({ group: "42", id: "5", event: { title: "夜谈 · 改期" } });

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
  await unwrapOutcome(api.commands.retry.run({ event: e.id }));
  expect(sl.pushed).toHaveLength(1);
  expect(device.records("sola/sent").find((r) => r.header.by === ADA)?.body).toMatchObject({ state: "sent", id: "5" });

  device.as(BOB);
  await expect(unwrapOutcome(api.commands.retry.run({ event: e.id }))).rejects.toThrow("Only coordinators and curators can do this.");
});

test("an event that came from V0.2 is not sent on a device's own account, since V0.2 sent it or kept it back; by hand it goes, and is then followed", async () => {
  const sl = service();
  const device = city(CY, ["curator"], sl.fake);
  device.seed(BOB, { ...talk("旧版里办的", { v02: { id: "a".repeat(64), at: NOW - 9 * DAY } }), at: NOW - 3000 });
  device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 2000, body: { ok: true } });
  const api = await layerOn(device);
  expect(pushes(device)).toEqual([]);
  expect(device.records("sola/sent")).toEqual([]);

  const e = now(api).events.get(`${BOB}~talk`);
  if (!e) throw new Error("no event");
  await unwrapOutcome(api.commands.retry.run({ event: e.id }));
  expect(sl.pushed).toHaveLength(1);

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
  await unwrapOutcome(api.commands.retry.run({ event: e.id, noVenue: true }));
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
  await expect(unwrapOutcome(api.commands.retry.run({ event: e.id }))).rejects.toThrow("You’re offline.");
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
  const got = (await unwrapOutcome(api.commands.remoteEvents.run({ group: "42", from: NOW, to: NOW + 7 * DAY }))).events;
  expect(device.calls.at(-1)).toEqual({ service: "sola", call: "pull", input: { group: "42", from: NOW, to: NOW + 7 * DAY } });
  expect(got).toEqual([
    expect.objectContaining({
      id: "301",
      title: "Demo",
      start: NOW + DAY,
      url: "https://sola.day/event/detail/301",
      groupId: "42",
      groupName: "42",
      groupNickname: "42",
    }),
  ]);
  await expect(unwrapOutcome(api.commands.remoteEvents.run({ group: "not a group!" }))).rejects.toThrow(
    "Check the Social Layer group link and enter it again.",
  );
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

test("outgoing push preserves unmapped place, agenda, meeting link, backlink, and resolves venue via city space", async () => {
  const sl = service();
  const device = city(CY, ["curator"], sl.fake);
  device.seed(ADA, {
    type: "sola/bind",
    key: "bind",
    to: CITY,
    at: NOW - 5000,
    body: { group: "42", on: true, name: "4seas", nickname: "4Seas", via: "https://zuchiangmai.com" },
  });
  device.seed(ADA, {
    type: "space/item",
    key: "lounge",
    to: CITY,
    at: NOW - 4500,
    body: { name: "一楼客厅", kind: "public", rule: "direct", order: 0 },
  });
  device.seed(CY, {
    type: "sola/rule",
    key: "rule",
    to: CITY,
    at: NOW - 4000,
    body: { policy: "auto", kind: "meetup", venues: [{ place: "一楼客厅", id: "v9", name: "4Seas Lounge" }] },
  });
  device.seed(BOB, {
    type: "ev/event",
    key: "cafe",
    to: CITY,
    at: NOW - 3000,
    body: {
      title: "咖啡共学",
      start: NOW + DAY,
      end: NOW + DAY + 3_600_000,
      place: "Nimman Cafe",
      about: "一起写代码",
      tz: "Asia/Bangkok",
      link: "https://meet.example/room",
      agenda: [{ at: NOW + DAY + 1_800_000, title: "Demo", who: "Bob" }],
    },
  });
  device.seed(CY, { type: "ev/review", key: `${BOB}~cafe`, to: CITY, at: NOW - 2000, body: { ok: true } });
  device.seed(BOB, {
    type: "ev/event",
    key: "lounge-talk",
    to: CITY,
    at: NOW - 2500,
    body: {
      title: "客厅夜话",
      start: NOW + 2 * DAY,
      end: NOW + 2 * DAY + 3_600_000,
      place: "旧名字",
      space: "lounge",
      about: "",
      tz: "Asia/Bangkok",
    },
  });
  device.seed(CY, { type: "ev/review", key: `${BOB}~lounge-talk`, to: CITY, at: NOW - 1500, body: { ok: true } });
  for (const event of [`${BOB}~cafe`, `${BOB}~lounge-talk`]) {
    device.seed(BOB, {
      type: "ev/capability",
      key: `${event}~sola`,
      to: CITY,
      at: NOW - 1000,
      body: { event, capability: "sola", enabled: true },
    });
  }

  const api = await layerOn(device);
  const cafePush = sl.pushed.find((p) => (p.event as ValueMap).title === "咖啡共学")?.event as ValueMap;
  expect(cafePush).toMatchObject({
    title: "咖啡共学",
    place: "Nimman Cafe",
    url: "https://zuchiangmai.com/events/cafe",
  });
  expect(cafePush.venue).toBeUndefined();
  expect(String(cafePush.about)).toContain("一起写代码");
  expect(String(cafePush.about)).toContain("Demo · Bob");
  expect(String(cafePush.about)).toContain("https://meet.example/room");
  expect(String(cafePush.about)).toContain("https://zuchiangmai.com/events/cafe");

  const loungePush = sl.pushed.find((p) => (p.event as ValueMap).title === "客厅夜话")?.event as ValueMap;
  expect(loungePush).toMatchObject({ title: "客厅夜话", venue: "v9", place: "旧名字" });

  await unwrapOutcome(
    api.commands.take.run({
      events: [
        {
          id: "888",
          title: "4Seas Sync",
          about: "From SoLa",
          start: NOW + 3 * DAY,
          end: NOW + 3 * DAY + 3_600_000,
          tz: "Asia/Bangkok",
          place: "4Seas Lounge",
          venueId: "v9",
          url: "https://sola.day/event/detail/888",
          external: "",
          host: "Alice",
          groupId: "42",
          groupName: "4seas",
          groupNickname: "4Seas",
          series: "",
          cancelled: false,
          image: "",
          hosts: [],
          full: true,
        },
      ],
    }),
  );
  const taken = device.records("ev/event").find((r) => r.header.key === "sola-888")?.body as ValueMap;
  expect(taken).toMatchObject({ space: "lounge", place: "一楼客厅", src: { venueId: "v9" } });
});

test("connectWallet switches a bound city onto a dedicated SIWE machine account, updates sola/bind, and reacts to services/changed", async () => {
  const sl = service();
  const device = city(ADA, ["coordinator"]);
  const api = await layerOn(device);
  expect(now(api).served).toBe(false);

  device.serve("sola", sl.fake);
  await settle();
  expect(now(api).served).toBe(true);
  expect(now(api).status).toMatchObject({ on: true, broken: false, account: { id: "9", name: "city-account" } });

  const got = await unwrapOutcome(api.commands.connectWallet.run({}));
  expect(got).toEqual({
    account: { id: "bot-9", name: "pol-7e5f4552", address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf" },
  });
  expect(now(api).status?.account).toEqual({
    id: "bot-9",
    name: "pol-7e5f4552",
    address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf",
  });
  expect(now(api).bind?.account).toEqual({ id: "bot-9", name: "pol-7e5f4552" });

  device.as(CY, ["curator"]);
  await expect(unwrapOutcome(api.commands.connectWallet.run({}))).rejects.toThrow("Only coordinators can connect Social Layer.");
});

test("outgoing events auto-infer kind from tags or title, omit kind instead of stamping other, forward tags, and import remote tags", async () => {
  const sl = service();
  const device = start(sola, { me: CY, roles: ["curator"], residents: [ADA, CY, BOB], now: NOW, services: { sola: sl.fake } });
  device.office("coordinator", [ADA]);
  device.office("curator", [CY]);
  device.seed(ADA, {
    type: "sola/bind",
    key: "bind",
    to: CITY,
    at: NOW - DAY,
    body: { group: "42", on: true, name: "4seas", nickname: "4Seas Community" },
  });
  for (const key of ["ws", "zen", "mystery"]) {
    const evRef = `${BOB}~${key}`;
    device.seed(BOB, {
      type: "ev/capability",
      key: `${evRef}~sola`,
      to: CITY,
      at: NOW - DAY,
      body: { event: evRef, capability: "sola", enabled: true },
    });
  }
  device.seed(BOB, {
    type: "ev/event",
    key: "ws",
    to: CITY,
    at: NOW - 3000,
    body: {
      title: "Build with Agents 工作坊",
      start: NOW + DAY,
      end: NOW + DAY + 3_600_000,
      place: "Hall A",
      about: "",
      tz: "Asia/Bangkok",
      tags: ["AI", "Builders"],
    },
  });
  device.seed(BOB, {
    type: "ev/event",
    key: "zen",
    to: CITY,
    at: NOW - 3000,
    body: {
      title: "Morning Zen Meditation",
      start: NOW + 2 * DAY,
      end: NOW + 2 * DAY + 3_600_000,
      place: "Garden",
      about: "",
      tz: "Asia/Bangkok",
      tags: ["Longevity"],
    },
  });
  device.seed(BOB, {
    type: "ev/event",
    key: "mystery",
    to: CITY,
    at: NOW - 3000,
    body: {
      title: "Nomad Market vol.2",
      start: NOW + 3 * DAY,
      end: NOW + 3 * DAY + 3_600_000,
      place: "Courtyard",
      about: "",
      tz: "Asia/Bangkok",
    },
  });
  for (const key of ["ws", "zen", "mystery"]) {
    device.seed(CY, { type: "ev/review", key: `${BOB}~${key}`, to: CITY, at: NOW - 2000, body: { ok: true } });
  }

  const api = await layerOn(device);

  const byTitle = new Map(sl.pushed.map((p) => [String((p.event as ValueMap).title), p.event as ValueMap]));
  expect(byTitle.get("Build with Agents 工作坊")).toMatchObject({ kind: "workshop", tags: ["AI", "Builders"] });
  expect(byTitle.get("Morning Zen Meditation")).toMatchObject({ kind: "wellness", tags: ["Longevity"] });
  expect(byTitle.get("Nomad Market vol.2")?.kind).toBeUndefined();
  expect(byTitle.get("Nomad Market vol.2")?.tags).toBeUndefined();

  await unwrapOutcome(api.commands.pick.run({ event: `${BOB}~mystery`, send: true, kind: "exhibition" }));
  await settle();
  expect((sl.pushed.at(-1)?.event as ValueMap)?.kind).toBe("exhibition");

  await unwrapOutcome(
    api.commands.take.run({
      events: [
        {
          id: "909",
          title: "Sleep Science Talk",
          about: "Deep sleep",
          start: NOW + 4 * DAY,
          end: NOW + 4 * DAY + 3_600_000,
          tz: "Asia/Bangkok",
          place: "Library",
          url: "https://sola.day/event/detail/909",
          external: "",
          host: "Alice",
          groupId: "42",
          groupName: "4seas",
          groupNickname: "4Seas",
          series: "",
          cancelled: false,
          image: "",
          hosts: [],
          tags: ["Longevity", "Sleep", "Wellness", "Extra"],
          full: true,
        },
      ],
    }),
  );
  const taken = device.records("ev/event").find((r) => r.header.key === "sola-909")?.body as ValueMap;
  expect(taken.tags).toEqual(["Longevity", "Sleep", "Wellness"]);
});
