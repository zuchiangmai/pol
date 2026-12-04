import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as sola from "../src/index.ts";
import { SERVICE_MISSING, type SolaEvent, type SolaModel, type SolaRemote } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
type Device = ReturnType<typeof start>;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const layerOn = async (device: Device): Promise<SolaModel> => {
  const model = device.model<SolaModel>("sola");
  await model.refresh();
  await settle();
  return model;
};
const now = (model: SolaModel) => model.sources.layer.getSnapshot();
const covers = (model: SolaModel, e: SolaEvent): boolean => now(model).autos.get(e.src?.gid ?? "")?.auto?.key === CITY;

const event = (key: string, title: string, at: number) => ({
  type: "ev/event",
  key,
  to: CITY,
  body: { title, start: at, end: at + 3_600_000, place: "Hall A", about: "" },
});

const remote = (id: string, title: string): SolaRemote => ({
  id,
  title,
  about: "about it",
  start: NOW + 86_400_000,
  end: null,
  tz: "Asia/Bangkok",
  place: "Main Hall",
  url: `https://sola.day/event/detail/${id}`,
  external: "",
  host: "Builder",
  group: { id: "77", name: "builders", nickname: "Builders" },
  series: "",
  cancelled: false,
  image: "",
  plan: 40,
  hosts: [{ id: "u1", name: "Builder", image: "", url: "https://sola.day/profile/u1", own: true }],
  full: true,
});

test("the views read the calendar and the honoured records at once", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.office("curator", ["did:zu:cy"]);
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  device.seed("did:zu:mallory", { type: "sola/bind", key: "bind", to: CITY, at: NOW, body: { group: "evil", on: true } });
  device.seed("did:zu:ada", {
    type: "sola/bind",
    key: "bind",
    to: CITY,
    at: NOW - 1000,
    body: { group: "42", on: true, name: "our-city", nickname: "Our City", account: { id: "9", name: "city-account" } },
  });
  device.seed("did:zu:cy", {
    type: "sola/rule",
    key: "rule",
    to: CITY,
    body: { policy: "pick", kind: "talk", venues: [{ place: "hall a", id: "v1", name: "Hall A" }] },
  });
  device.seed("did:zu:ada", { type: "sola/pick", key: "did:zu:ada~talk", to: CITY, at: NOW - 2000, body: { send: false } });
  device.seed("did:zu:cy", { type: "sola/pick", key: "did:zu:ada~talk", to: CITY, body: { send: true, venue: "v1" } });
  device.seed(CITY, {
    type: "sola/sent",
    key: "did:zu:ada~talk",
    to: CITY,
    body: { state: "sent", url: "https://sola.day/event/detail/5" },
  });
  device.seed("did:zu:mallory", { type: "sola/sent", key: "did:zu:ada~talk", to: CITY, at: NOW + 1, body: { state: "failed" } });
  const api = await layerOn(device);

  const e = now(api).events.get("did:zu:ada~talk");
  expect(e).toMatchObject({ polis: CITY, title: "夜谈", review: "ok", state: "upcoming", scope: "public", src: null });
  if (!e) return;
  expect(now(api).bind).toMatchObject({ group: { id: "42", nickname: "Our City" }, account: { id: "9", name: "city-account" } });
  expect(now(api).rule).toMatchObject({ policy: "pick", kind: "talk", venues: { "hall a": "v1" }, names: { v1: "Hall A" } });
  expect(now(api).picks.get(e.id) ?? { host: null, city: null, venue: null, kind: null }).toEqual({
    host: false,
    city: true,
    venue: "v1",
    kind: null,
    pending: false,
  });
  expect(now(api).status?.events[e.id]).toEqual({ state: "sent", url: "https://sola.day/event/detail/5" });
  expect(now(api).reviewer).toBe(true);
  expect(now(api).reviewers.has("did:zu:cy")).toBe(true);
  expect(now(api).coordinator).toBe(true);
  expect(now(api).city).toEqual({ id: CITY, name: "本城" });
});

test("a coordinator connects a group and disconnects it; a curator may not", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  const api = await layerOn(device);
  const city = { id: CITY, name: "本城" };
  let told = 0;
  api.sources.layer.subscribe(() => told++);

  await api.bindGroup(city, { id: "42", name: "our-city", nickname: "Our City" }, { id: "9", name: "acct" }, "https://polis.example");
  expect(device.records("sola/bind").map((r) => r.body)).toEqual([
    { group: "42", on: true, name: "our-city", nickname: "Our City", account: { id: "9", name: "acct" }, via: "https://polis.example" },
  ]);
  expect(now(api).bind?.via).toBe("https://polis.example");
  expect(told).toBeGreaterThan(0);

  await api.unbindGroup(city);
  expect(now(api).bind).toBeNull();

  device.as("did:zu:cy", ["curator"]);
  await api.refresh();
  await settle();
  await expect(api.bindGroup(city, { id: "1", name: "x", nickname: "x" }, null, "")).rejects.toThrow(
    "Only coordinators can connect Social Layer.",
  );
});

test("a reviewer sets the rule, picks an event with its venue, follows a group and skips one of its events", async () => {
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW });
  device.seed("did:zu:bob", event("walk", "城墙散步", NOW + 86_400_000));
  const api = await layerOn(device);
  const city = { id: CITY };

  await api.setRule(city, { policy: "pick" });
  await api.setRule(city, { venues: { "hall a": "v1" }, names: { v1: "Hall A" } });
  expect(now(api).rule).toMatchObject({ policy: "pick", kind: "other", venues: { "hall a": "v1" }, names: { v1: "Hall A" } });

  const e = now(api).events.get("did:zu:bob~walk");
  if (!e) throw new Error("the event was not read");
  expect(await api.pick(e, true, { venue: "v1", kind: "talk" })).toBe(true);
  expect(now(api).picks.get(e.id) ?? { host: null, city: null, venue: null, kind: null }).toEqual({
    host: null,
    city: true,
    venue: "v1",
    kind: "talk",
    pending: false,
  });

  const group = { id: "77", name: "builders", nickname: "Builders" };
  await api.follow(city, group, true);
  expect(now(api).follows.map((f) => f.group)).toEqual([group]);
  await api.skip(city, ["s1", "not an id"]);
  expect([...now(api).skips]).toEqual(["s1"]);
  device.seed(CITY, { type: "sola/skip", key: "s0", to: CITY, body: { series: "9" } });
  device.seed("did:zu:bob", { type: "sola/skip", key: "s9", to: CITY, body: {} });
  await api.refresh();
  await settle();
  expect([...now(api).skips].sort()).toEqual(["s0", "s1"]);

  const [f] = now(api).follows;
  if (!f) throw new Error("not followed");
  await api.unfollow(city, f);
  expect(now(api).follows).toEqual([]);

  device.as("did:zu:bob");
  await api.refresh();
  await settle();
  await expect(api.setRule(city, { policy: "off" })).rejects.toThrow("Only coordinators and curators can do this.");
  await expect(api.skip(city, ["s2"])).rejects.toThrow("Only coordinators and curators can do this.");
});

test("an event taken in carries its source; its account is matched to a resident; with no network it waits", async () => {
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW, offline: true });
  const api = await layerOn(device);
  const city = { id: CITY };

  expect(await api.take(city, [remote("s1", "Builders night")])).toBe(true);
  const [held] = device.records("ev/event");
  expect(held?.header).toMatchObject({ key: "sola-s1", to: CITY, by: "did:zu:cy" });
  expect(held?.body).toMatchObject({
    title: "Builders night",
    end: NOW + 86_400_000 + 3 * 3_600_000,
    tz: "Asia/Bangkok",
    plan: 40,
    src: { from: "Social Layer", id: "s1", gid: "77", group: "Builders", seen: NOW },
  });
  const e = now(api).events.get("did:zu:cy~sola-s1");
  expect(e).toMatchObject({ review: "ok", pending: true, src: { id: "s1", gid: "77" }, tz: "Asia/Bangkok", plan: 40 });

  expect(now(api).accounts).toEqual([{ id: "u1", name: "Builder", image: "", url: "https://sola.day/profile/u1", n: 1, who: "" }]);
  const [account] = now(api).accounts;
  if (!account) return;
  await api.linkAccount(city, account, "did:zu:bob");
  expect(now(api).accounts[0]?.who).toBe("did:zu:bob");
  await api.unlinkAccount(city, account);
  expect(now(api).accounts[0]?.who).toBe("");

  if (!e) return;
  await api.follow2(city, [[e, { title: "Builders night, moved", start: NOW + 2 * 86_400_000 }]]);
  expect(now(api).events.get(e.id)).toMatchObject({ title: "Builders night, moved", start: NOW + 2 * 86_400_000 });
  await api.follow2(city, [[e, { cancelled: true }]]);
  expect(now(api).events.get(e.id)).toMatchObject({ state: "cancelled", stateFrom: "Social Layer" });

  device.online(true);
  await settle();
  expect(now(api).events.get(e.id)?.pending).toBe(false);
});

test("a grant and the follow it rests on count by their signer's office when signing them, after they leave it too", async () => {
  const ADA = "did:zu:ada";
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW });
  device.terms([
    { who: ADA, role: "coordinator", from: 0, until: NOW - 500 },
    { who: "did:zu:cy", role: "curator", from: 0 },
    { who: "did:zu:bob", role: "curator", from: NOW - 500 },
  ]);
  device.office("curator", ["did:zu:bob"]);
  const taken = (sid: string, gid: string) => ({
    type: "ev/event",
    key: `sola-${sid}`,
    to: CITY,
    body: {
      title: `Taken ${sid}`,
      start: NOW + 86_400_000,
      end: NOW + 90_000_000,
      place: "Main Hall",
      about: "",
      src: { from: "Social Layer", id: sid, gid },
    },
  });
  const grant = { on: true, key: CITY, since: "2026-11-01", weekly: true };
  device.seed(CITY, taken("1", "77"));
  device.seed(CITY, taken("2", "88"));
  device.seed(ADA, { type: "sola/follow", key: "77", to: CITY, at: NOW - 2000, body: { on: true } });
  device.seed(ADA, { type: "sola/auto", key: "77", to: CITY, at: NOW - 1000, body: grant });
  device.seed("did:zu:bob", { type: "sola/auto", key: "88", to: CITY, at: NOW - 1000, body: grant });
  const api = await layerOn(device);
  expect(now(api).follows.map((f) => f.group.id)).toEqual(["77"]);
  expect([...now(api).autos.keys()]).toEqual(["77"]);
  const one = now(api).events.get(`${CITY}~sola-1`);
  const two = now(api).events.get(`${CITY}~sola-2`);
  if (!one || !two) throw new Error("not read");
  expect([one.review, two.review]).toEqual(["ok", ""]);
  expect(covers(api, one)).toBe(true);
  expect(covers(api, two)).toBe(false);

  device.tick(1000);
  await api.autoOff({ id: CITY }, { group: { id: "77", name: "", nickname: "B" }, on: true, tags: [], rec: "", at: 0 });
  expect(now(api).events.get(`${CITY}~sola-1`)?.review).toBe("");
});

test("where the city does not run its Social Layer service, what needs it says so, and signs nothing", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  const api = await layerOn(device);
  const city = { id: CITY };
  const e = now(api).events.get("did:zu:ada~talk");
  if (!e) throw new Error("the event was not read");
  const f = { group: { id: "77", name: "b", nickname: "B" }, on: true, tags: [], rec: "", at: 0 };

  await expect(api.requestCode(city, "city@example.org")).rejects.toThrow(SERVICE_MISSING);
  await expect(api.login(city, "city@example.org", "123456")).rejects.toThrow(SERVICE_MISSING);
  await expect(api.logout(city)).rejects.toThrow(SERVICE_MISSING);
  await expect(api.retry(e)).rejects.toThrow(SERVICE_MISSING);
  await expect(api.pull(city, "77")).rejects.toThrow(SERVICE_MISSING);
  expect(now(api).served).toBe(false);
  expect(now(api).status).toBeNull();

  await api.autoOn(city, f, { since: "2026-11-18", tags: ["ai", "ai", "\u0001"], weekly: false });
  expect(device.records("sola/auto").map((r) => r.body)).toEqual([
    { name: "b", nickname: "B", on: true, key: CITY, since: "2026-11-18", weekly: false, tags: ["ai"] },
  ]);
  expect(now(api).autos.get("77")?.auto).toEqual({ key: CITY, since: "2026-11-18", weekly: false });
  await expect(api.autoOn(city, f, { since: "18 Nov", tags: [], weekly: true })).rejects.toThrow("Enter a start date first.");

  await api.autoOff(city, f);
  expect(device.records("sola/auto").map((r) => r.body)).toEqual([{ name: "b", nickname: "B", on: false }]);
});

test("what the city took in under a grant that holds is on the calendar; without one it waits", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  const taken = (sid: string, gid: string) => ({
    type: "ev/event",
    key: `sola-${sid}`,
    to: CITY,
    body: {
      title: `Taken ${sid}`,
      start: NOW + 86_400_000,
      end: NOW + 90_000_000,
      place: "Main Hall",
      about: "",
      src: { from: "Social Layer", id: sid, gid },
    },
  });
  device.seed(CITY, taken("1", "77"));
  device.seed(CITY, taken("2", "88"));
  device.seed("did:zu:ada", { type: "sola/follow", key: "77", to: CITY, at: NOW - 2, body: { on: true } });
  device.seed("did:zu:ada", {
    type: "sola/auto",
    key: "77",
    to: CITY,
    at: NOW - 1,
    body: { on: true, key: CITY, since: "2026-11-01", weekly: true },
  });
  device.seed("did:zu:ada", {
    type: "sola/auto",
    key: "88",
    to: CITY,
    at: NOW - 1,
    body: { on: true, key: "did:zu:other", since: "2026-11-01" },
  });
  device.seed("did:zu:mallory", { type: "sola/auto", key: "88", to: CITY, at: NOW, body: { on: true, key: CITY, since: "2026-11-01" } });
  const api = await layerOn(device);
  const one = now(api).events.get(`${CITY}~sola-1`);
  const two = now(api).events.get(`${CITY}~sola-2`);
  expect(one?.review).toBe("ok");
  expect(two?.review).toBe("");
  if (!one || !two) throw new Error("not read");
  expect(covers(api, one)).toBe(true);
  expect(covers(api, two)).toBe(false);

  await api.autoOff({ id: CITY }, { group: { id: "77", name: "", nickname: "B" }, on: true, tags: [], rec: "", at: 0 });
  expect(now(api).events.get(`${CITY}~sola-1`)?.review).toBe("");
});

test("a reading again reads this device alone, and the parts that did not change keep their references", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  device.seed("did:zu:ada", event("walk", "散步", NOW + 2 * 86_400_000));
  const api = await layerOn(device);
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const was = now(api);
  const talk = was.events.get("did:zu:ada~talk");
  if (!talk) throw new Error("not read");
  await api.pick(talk, false);
  expect(refresh).not.toHaveBeenCalled();
  const after = now(api);
  expect(after).not.toBe(was);
  expect(after.picks.get(talk.id)).toEqual({ host: false, city: false, venue: null, kind: null, pending: false });
  expect(after.events).toBe(was.events);
  expect(after.follows).toBe(was.follows);
  expect(after.rule).toBe(was.rule);
  await api.refresh();
  await settle();
  expect(now(api)).toBe(after);
});

test("manual take falls back to the group name for nameless Social Layer hosts and keeps linkable account ids offline", async () => {
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW, offline: true });
  const api = await layerOn(device);
  const city = { id: CITY };

  const namelessOwner = {
    ...remote("s401", "Nameless Host Night"),
    host: "",
    hosts: [{ id: "u401", name: "", image: "", url: "https://sola.day/profile/u401", own: true }],
  };
  const emptyHosts = {
    ...remote("s402", "Group Fallback Night"),
    host: "",
    hosts: [],
  };
  expect(await api.take(city, [namelessOwner, emptyHosts])).toBe(true);

  const rec401 = device.records("ev/event").find((r) => r.header.key === "sola-s401");
  expect(rec401?.body).toMatchObject({
    srcHosts: [{ id: "u401", name: "Builders", image: "", url: "https://sola.day/profile/u401", own: true }],
    src: { id: "s401", group: "Builders", host: "Builders" },
  });
  const rec402 = device.records("ev/event").find((r) => r.header.key === "sola-s402");
  expect(rec402?.body).toMatchObject({
    srcHosts: [{ id: "", name: "Builders", image: "", url: "" }],
    src: { id: "s402", group: "Builders", host: "Builders" },
  });
  expect(now(api).accounts).toEqual([{ id: "u401", name: "Builders", image: "", url: "https://sola.day/profile/u401", n: 1, who: "" }]);
});
