// What 活动 does with files and the city's services: covers kept with
// ctx.files and pointed at by the event, the archive's pictures offered as
// covers, link cards (svc.link), place suggestions (svc.geo), a Social Layer
// group's events taken in (svc.sola), and events a curator took off every app.

import { failure, start, type TestDevice } from "@pol/app-kit/testing";
import type { Ev, EventsApi } from "@pol/app-kit/views/events";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const CURATOR = "did:zu:curator";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);
const body = (title: string, extra: object = {}) => ({ title, start: at(20, 19), end: at(20, 21), place: "天台", about: "", ...extra });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

async function apiOn(device: TestDevice): Promise<EventsApi> {
  const api = device.allShown().find((s) => s.view === "events")?.api as EventsApi;
  api.load();
  await settle();
  return api;
}

const one = (api: EventsApi, id: string): Ev => {
  const e = api.world().get(id);
  if (!e) throw new Error(`no event ${id}`);
  return e;
};

/** The event record as it is now at `key`, as the host signed it. */
const record = (device: TestDevice, key: string) => device.records("ev/event").find((r) => r.header.key === key);
const coverCid = (device: TestDevice, key: string): string => {
  const file = (record(device, key)?.body as { coverFile?: { $type: string; ref: unknown; mime: string } } | undefined)?.coverFile;
  expect(file?.$type).toBe("blob");
  return String(file?.ref);
};

function hostDevice(options: Parameters<typeof start>[1] = {}): TestDevice {
  const device = start(events, { me: HOST, residents: [HOST, GUEST], now: NOW, ...options });
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body("读书会") });
  return device;
}

test("a cover picked for an event is kept on this device and the event points at it; the view is told its CID", async () => {
  const device = hostDevice();
  const api = await apiOn(device);
  const e = one(api, `${HOST}~k1`);
  expect(api.coverOf(e)).toBeNull();

  const cid = await api.uploadCover(e, { name: "封面.jpg", type: "image/jpeg", bytes: JPEG });
  expect(device.files.get(cid)).toMatchObject({ type: "image/jpeg", state: "sent" });
  expect(coverCid(device, "k1")).toBe(cid);
  const after = one(api, `${HOST}~k1`);
  expect(after.cover).toBe(cid);
  expect(api.coverOf(after)).toEqual({ cid, type: "image/jpeg" });

  // Taking the cover off leaves no file named in the event.
  await api.edit(after, { cover: "" });
  expect((record(device, "k1")?.body as { coverFile?: unknown } | undefined)?.coverFile).toBeUndefined();
  expect(api.coverOf(one(api, `${HOST}~k1`))).toBeNull();

  // Only pictures; only a host.
  await expect(api.uploadCover(after, { name: "a.pdf", type: "application/pdf", bytes: JPEG })).rejects.toThrow("仅支持图片");
  device.as(GUEST);
  await expect(api.uploadCover(after, { name: "b.jpg", type: "image/jpeg", bytes: JPEG })).rejects.toThrow("仅主办可执行此操作");
});

test("with no network the cover is kept and waits with the event; both go once the device is back", async () => {
  const device = hostDevice();
  const api = await apiOn(device);
  device.online(false);
  const cid = await api.uploadCover(one(api, `${HOST}~k1`), { name: "c.jpg", type: "image/jpeg", bytes: JPEG });
  expect(device.files.get(cid)?.state).toBe("pending");
  expect(one(api, `${HOST}~k1`).pending).toBe(true);
  device.online(true);
  await settle();
  expect(device.files.get(cid)?.state).toBe("sent");
  expect(one(api, `${HOST}~k1`).pending).toBe(false);
});

test("a new event made with a cover picked on the form points at it, and a copy keeps it", async () => {
  const device = start(events, { me: HOST, residents: [HOST], now: NOW });
  const api = await apiOn(device);
  const cid = await api.uploadCover(null, { name: "n.jpg", type: "image/jpeg", bytes: JPEG });
  const id = await api.create({ ...body("新活动"), cover: cid });
  const made = one(api, id);
  expect(api.coverOf(made)).toEqual({ cid, type: "image/jpeg" });
  const copy = await api.copy(made, { title: made.title, start: at(27, 19), end: at(27, 21), tz: "UTC", cover: made.cover });
  expect(api.coverOf(one(api, copy))).toEqual({ cid, type: "image/jpeg" });
});

test("the archive's pictures of an event are offered as covers; picking one keeps it here and points the event at it", async () => {
  const device = hostDevice({ roles: [] });
  device.office("curator", [CURATOR]);
  const api = await apiOn(device);
  const e = one(api, `${HOST}~k1`);
  // Bytes that are on the host: the test puts them on this device as if fetched.
  const picture = new Uint8Array([0xff, 0xd8, 9, 9, 9]);
  const shared = { kind: "image", title: "合影", w: 10, h: 10, event: e.id };
  device.seed(GUEST, {
    type: "arc/file",
    key: "p1",
    to: CITY,
    body: { ...shared, file: { cid: "bafkreiaaa", type: "image/jpeg", size: 5 } },
  });
  device.seed(GUEST, {
    type: "arc/file",
    key: "p2",
    to: CITY,
    body: { ...shared, title: "私藏", private: true, file: { cid: "bafkreibbb", type: "image/jpeg", size: 5 } },
  });
  device.seed(GUEST, {
    type: "arc/file",
    key: "p3",
    to: CITY,
    body: { ...shared, title: "藏起", file: { cid: "bafkreiccc", type: "image/jpeg", size: 5 } },
  });
  device.seed(CURATOR, { type: "arc/hide", key: `${GUEST}~p3`, to: CITY, body: {} });
  device.seed(GUEST, {
    type: "arc/file",
    key: "p4",
    to: CITY,
    body: { ...shared, event: "did:zu:x~other", file: { cid: "bafkreiddd", type: "image/jpeg", size: 5 } },
  });
  device.files.set("bafkreiaaa", { bytes: picture, type: "image/jpeg", state: "sent" });

  const offered = await api.covers(e);
  expect(offered).toEqual([{ id: "bafkreiaaa", type: "image/jpeg", title: "合影" }]);

  await api.edit(e, { cover: "bafkreiaaa" });
  const cid = coverCid(device, "k1");
  // The same bytes kept again under the kernel's reference.
  expect(device.files.get(cid)?.bytes).toEqual(picture);
  expect(api.coverOf(one(api, e.id))).toMatchObject({ cid, type: "image/jpeg" });
});

test("link cards come from the city's link service; a city without it says so", async () => {
  const device = hostDevice({
    services: {
      link: async (call, input) => {
        expect(call).toBe("card");
        return { url: String(input.url), kind: "page", title: "Zuzalu", desc: "", site: "zuzalu.city", image: "https://zuzalu.city/a.png" };
      },
    },
  });
  const api = await apiOn(device);
  expect(api.serves("link")).toBe(true);
  expect(await api.linkCard("https://zuzalu.city")).toEqual({ title: "Zuzalu", image: "https://zuzalu.city/a.png", site: "zuzalu.city" });
  expect(device.calls).toContainEqual({ service: "link", call: "card", input: { url: "https://zuzalu.city" } });

  device.serve("link", undefined);
  expect(api.serves("link")).toBe(false);
  await expect(api.linkCard("https://zuzalu.city")).rejects.toThrow("本城尚未启用链接卡片");

  // The host says no: its sentence is the person's.
  device.serve("link", async () => {
    throw failure("full");
  });
  await expect(api.linkCard("https://zuzalu.city")).rejects.toThrow("你在本城的空间用完了。");
});

test("place suggestions come from the city's geo service, in its languages; without it the form keeps its own", async () => {
  const device = hostDevice({
    services: { geo: async () => ({ items: [{ label: "天台", place: "天台, 清迈, 泰国" }, { bad: 1 }] }) },
  });
  const api = await apiOn(device);
  expect(await api.places("天台", "zh-Hans")).toEqual([{ label: "天台", place: "天台, 清迈, 泰国" }]);
  await api.places("  Old   Town ", "de");
  expect(device.calls.map((c) => c.input)).toEqual([{ q: "天台" }, { q: "Old Town", lang: "de" }]);
  // Too short to ask.
  expect(await api.places("天", "en")).toEqual([]);
  expect(device.calls).toHaveLength(2);

  device.serve("geo", undefined);
  expect(api.serves("geo")).toBe(false);
  await expect(api.places("天台", "en")).rejects.toThrow("本城尚未启用地点提示");
  // Offline: the device's word.
  device.serve("geo", async () => ({ items: [] }));
  device.online(false);
  await expect(api.places("天台", "en")).rejects.toThrow("没有联网。");
});

test("a Social Layer group's coming events are taken in once, signed by the person, with where they came from", async () => {
  const remote = [
    {
      id: "101",
      title: "Demo day",
      about: "",
      start: at(22, 10),
      end: at(22, 12),
      tz: "Asia/Bangkok",
      place: "Hall",
      url: "https://sola.day/event/detail/101",
      image: "https://datastore.sola.day/x.png",
    },
    { id: "102", title: "", about: "", start: at(23, 10), tz: "UTC", place: "", url: "https://sola.day/event/detail/102", image: "" },
  ];
  const device = hostDevice({ services: { sola: async () => ({ events: remote }) } });
  const api = await apiOn(device);
  const taken = await api.importFrom("sola", "https://app.sola.day/group/zuzalu");
  expect(taken).toEqual([`${HOST}~sola-101`, `${HOST}~sola-102`]);
  expect(device.calls).toEqual([{ service: "sola", call: "pull", input: { group: "zuzalu" } }]);
  const demo = one(api, `${HOST}~sola-101`);
  expect(demo).toMatchObject({
    title: "Demo day",
    tz: "Asia/Bangkok",
    image: "https://datastore.sola.day/x.png",
    src: { from: "Social Layer", id: "101", url: "https://sola.day/event/detail/101", group: "zuzalu" },
  });
  expect(api.coverOf(demo)).toEqual({ url: "https://datastore.sola.day/x.png" });
  expect(one(api, `${HOST}~sola-102`)).toMatchObject({ title: "Social Layer", end: at(23, 13) });

  // Again: nothing new.
  expect(await api.importFrom("sola", "zuzalu")).toEqual([]);
  // A single event's page is not a group; Luma has no service; a city without sola says so.
  await expect(api.importFrom("sola", "https://sola.day/event/detail/101")).rejects.toThrow("群组");
  await expect(api.importFrom("luma", "https://lu.ma/x")).rejects.toThrow("Luma");
  device.serve("sola", undefined);
  await expect(api.importFrom("sola", "zuzalu")).rejects.toThrow("本城尚未启用 Social Layer");
});

test("an event a curator took off every app is gone from the calendar; one taken off by someone else is not; putting it back brings it", async () => {
  const device = hostDevice();
  device.office("curator", [CURATOR]);
  device.seed(GUEST, { type: "ev/trash", key: `${HOST}~k1`, to: CITY, at: NOW - 1000, body: { on: true } });
  const api = await apiOn(device);
  expect(api.world().has(`${HOST}~k1`)).toBe(true);

  device.seed(CURATOR, { type: "ev/trash", key: `${HOST}~k1`, to: CITY, at: NOW - 500, body: { on: true } });
  api.load();
  await settle();
  expect(api.world().has(`${HOST}~k1`)).toBe(false);
  expect(api.gone(`${HOST}~k1`)).toBe(true);

  device.seed(CURATOR, { type: "ev/trash", key: `${HOST}~k1`, to: CITY, at: NOW - 100, body: { on: false } });
  api.load();
  await settle();
  expect(api.world().has(`${HOST}~k1`)).toBe(true);
});

test("the tile counts the sign-ups waiting for a host to let them in, in events not over", async () => {
  const device = hostDevice();
  device.seed(HOST, { type: "ev/event", key: "k2", to: CITY, at: NOW - 60_000, body: body("小组", { approve: true, approveSince: 0 }) });
  device.seed(HOST, {
    type: "ev/event",
    key: "k3",
    to: CITY,
    at: NOW - 60_000,
    body: body("旧的", { approve: true, approveSince: 0, start: at(1, 10), end: at(1, 12) }),
  });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~k2`, to: CITY, at: NOW - 1000, body: {} });
  device.seed(CURATOR, { type: "ev/join", key: `${HOST}~k2`, to: CITY, at: NOW - 900, body: {} });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~k3`, to: CITY, at: at(1, 9), body: {} });
  device.seed(GUEST, { type: "ev/join", key: `${HOST}~k1`, to: CITY, at: NOW - 1000, body: {} });
  const api = await apiOn(device);
  expect(api.waiting()).toBe(2);
  device.as(GUEST);
  expect(api.waiting()).toBe(0);
});
