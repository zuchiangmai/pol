import { unwrapOutcome } from "@pol/app-kit";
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
  let told = 0;
  api.sources.layer.subscribe(() => told++);

  await unwrapOutcome(
    api.commands.bind.run({
      group: "42",
      name: "our-city",
      nickname: "Our City",
      on: true,
      accountId: "9",
      accountName: "acct",
      via: "https://polis.example",
    }),
  );
  expect(device.records("sola/bind").map((r) => r.body)).toEqual([
    { group: "42", on: true, name: "our-city", nickname: "Our City", account: { id: "9", name: "acct" }, via: "https://polis.example" },
  ]);
  expect(now(api).bind?.via).toBe("https://polis.example");
  expect(told).toBeGreaterThan(0);

  await unwrapOutcome(api.commands.bind.run({ on: false }));
  expect(now(api).bind).toBeNull();

  device.as("did:zu:cy", ["curator"]);
  await api.refresh();
  await settle();
  await expect(unwrapOutcome(api.commands.bind.run({ group: "1", name: "x", nickname: "x", on: true }))).rejects.toThrow(
    "Only coordinators can connect Social Layer.",
  );
});

test("a reviewer sets the rule, picks an event with its venue, follows a group and skips one of its events", async () => {
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW });
  device.seed("did:zu:bob", event("walk", "城墙散步", NOW + 86_400_000));
  const api = await layerOn(device);

  await unwrapOutcome(api.commands.setRule.run({ policy: "pick" }));
  await unwrapOutcome(api.commands.setRule.run({ venues: { "hall a": "v1" }, names: { v1: "Hall A" } }));
  expect(now(api).rule).toMatchObject({ policy: "pick", kind: "other", venues: { "hall a": "v1" }, names: { v1: "Hall A" } });

  const e = now(api).events.get("did:zu:bob~walk");
  if (!e) throw new Error("the event was not read");
  expect((await unwrapOutcome(api.commands.pick.run({ event: e.id, send: true, venue: "v1", kind: "talk" }))).send).toBe(true);
  expect(now(api).picks.get(e.id) ?? { host: null, city: null, venue: null, kind: null }).toEqual({
    host: null,
    city: true,
    venue: "v1",
    kind: "talk",
    pending: false,
  });

  const group = { id: "77", name: "builders", nickname: "Builders" };
  await unwrapOutcome(api.commands.follow.run({ group: group.id, name: group.name, nickname: group.nickname, on: true }));
  expect(now(api).follows.map((f) => f.group)).toEqual([group]);
  await unwrapOutcome(api.commands.skip.run({ ids: ["s1"] }));
  await expect(unwrapOutcome(api.commands.skip.run({ ids: ["not an id"] }))).rejects.toThrow(
    "Check the Social Layer event ID and enter it again.",
  );
  expect([...now(api).skips]).toEqual(["s1"]);
  device.seed(CITY, { type: "sola/skip", key: "s0", to: CITY, body: { series: "9" } });
  device.seed("did:zu:bob", { type: "sola/skip", key: "s9", to: CITY, body: {} });
  await api.refresh();
  await settle();
  expect([...now(api).skips].sort()).toEqual(["s0", "s1"]);

  const [f] = now(api).follows;
  if (!f) throw new Error("not followed");
  await unwrapOutcome(api.commands.follow.run({ group: f.group.id, name: f.group.name, nickname: f.group.nickname, on: false }));
  expect(now(api).follows).toEqual([]);

  device.as("did:zu:bob");
  await api.refresh();
  await settle();
  await expect(unwrapOutcome(api.commands.setRule.run({ policy: "off" }))).rejects.toThrow("Only coordinators and curators can do this.");
  await expect(unwrapOutcome(api.commands.skip.run({ ids: ["s2"] }))).rejects.toThrow("Only coordinators and curators can do this.");
});

test("an event taken in carries its source; its account is matched to a resident; with no network it waits", async () => {
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW, offline: true });
  const api = await layerOn(device);
  const toArg = (r: SolaRemote) => ({
    id: r.id,
    title: r.title,
    about: r.about,
    start: r.start,
    ...(r.end !== null ? { end: r.end } : {}),
    tz: r.tz,
    place: r.place,
    ...(r.venueId !== undefined ? { venueId: r.venueId } : {}),
    url: r.url,
    external: r.external,
    host: r.host,
    groupId: r.group.id,
    groupName: r.group.name,
    groupNickname: r.group.nickname,
    series: r.series,
    cancelled: r.cancelled,
    image: r.image,
    ...(r.plan !== null ? { plan: r.plan } : {}),
    hosts: r.hosts,
    full: r.full,
  });

  expect((await unwrapOutcome(api.commands.take.run({ events: [toArg(remote("s1", "Builders night"))] }))).imported).toBe(1);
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
  await unwrapOutcome(api.commands.linkAccount.run({ accountId: account.id, who: "did:zu:bob" }));
  expect(now(api).accounts[0]?.who).toBe("did:zu:bob");
  await unwrapOutcome(api.commands.linkAccount.run({ accountId: account.id, unlink: true }));
  expect(now(api).accounts[0]?.who).toBe("");

  if (!e) return;
  await unwrapOutcome(
    api.commands.syncDrift.run({ fixes: [{ event: e.id, title: "Builders night, moved", start: NOW + 2 * 86_400_000 }] }),
  );
  expect(now(api).events.get(e.id)).toMatchObject({ title: "Builders night, moved", start: NOW + 2 * 86_400_000 });
  await unwrapOutcome(api.commands.syncDrift.run({ fixes: [{ event: e.id, cancelled: true }] }));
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
  await unwrapOutcome(api.commands.setAuto.run({ group: "77", name: "", nickname: "B", on: false }));
  expect(now(api).events.get(`${CITY}~sola-1`)?.review).toBe("");
});

test("where the city does not run its Social Layer service, what needs it says so, and signs nothing", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  const api = await layerOn(device);
  const e = now(api).events.get("did:zu:ada~talk");
  if (!e) throw new Error("the event was not read");
  const f = { group: { id: "77", name: "b", nickname: "B" }, on: true, tags: [], rec: "", at: 0 };

  await expect(unwrapOutcome(api.commands.requestCode.run({ email: "city@example.org" }))).rejects.toThrow(SERVICE_MISSING);
  await expect(unwrapOutcome(api.commands.login.run({ email: "city@example.org", code: "123456" }))).rejects.toThrow(SERVICE_MISSING);
  await expect(unwrapOutcome(api.commands.logout.run({}))).rejects.toThrow(SERVICE_MISSING);
  await expect(unwrapOutcome(api.commands.retry.run({ event: e.id }))).rejects.toThrow(SERVICE_MISSING);
  await expect(unwrapOutcome(api.commands.remoteEvents.run({ group: "77" }))).rejects.toThrow(SERVICE_MISSING);
  expect(now(api).served).toBe(false);
  expect(now(api).status).toBeNull();

  await unwrapOutcome(
    api.commands.setAuto.run({
      group: f.group.id,
      name: f.group.name,
      nickname: f.group.nickname,
      on: true,
      since: "2026-11-18",
      tags: ["ai", "ai", "\u0001"],
      weekly: false,
    }),
  );
  expect(device.records("sola/auto").map((r) => r.body)).toEqual([
    { name: "b", nickname: "B", on: true, key: CITY, since: "2026-11-18", weekly: false, tags: ["ai"] },
  ]);
  expect(now(api).autos.get("77")?.auto).toEqual({ key: CITY, since: "2026-11-18", weekly: false });
  await expect(
    unwrapOutcome(
      api.commands.setAuto.run({
        group: f.group.id,
        name: f.group.name,
        nickname: f.group.nickname,
        on: true,
        since: "18 Nov",
        tags: [],
        weekly: true,
      }),
    ),
  ).rejects.toThrow("Enter a start date first.");

  await unwrapOutcome(api.commands.setAuto.run({ group: f.group.id, name: f.group.name, nickname: f.group.nickname, on: false }));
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

  await unwrapOutcome(api.commands.setAuto.run({ group: "77", name: "", nickname: "B", on: false }));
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
  await unwrapOutcome(api.commands.pick.run({ event: talk.id, send: false }));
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
  const toArg = (r: SolaRemote) => ({
    id: r.id,
    title: r.title,
    about: r.about,
    start: r.start,
    ...(r.end !== null ? { end: r.end } : {}),
    tz: r.tz,
    place: r.place,
    ...(r.venueId !== undefined ? { venueId: r.venueId } : {}),
    url: r.url,
    external: r.external,
    host: r.host,
    groupId: r.group.id,
    groupName: r.group.name,
    groupNickname: r.group.nickname,
    series: r.series,
    cancelled: r.cancelled,
    image: r.image,
    ...(r.plan !== null ? { plan: r.plan } : {}),
    hosts: r.hosts,
    full: r.full,
  });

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
  expect((await unwrapOutcome(api.commands.take.run({ events: [toArg(namelessOwner), toArg(emptyHosts)] }))).imported).toBe(2);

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

test("sola.linkAccount resolves @handle to resident DID and refuses invalid non-DID values", async () => {
  const device = start(sola, { me: "did:zu:cy", city: CITY, residents: ["did:zu:cy", "did:zu:kitmah"], roles: ["curator"], now: NOW });
  device.seed("did:zu:kitmah", { type: "garden/name", key: "kitmah", to: CITY, at: NOW - 100, body: {} });
  const api = device.model<SolaModel>("sola");
  await settle();

  const ok = await api.commands.linkAccount.run({ accountId: "u777", who: "@kitmah" });
  expect(ok).toEqual({ ok: true, data: { accountId: "u777", linked: true, who: "did:zu:kitmah" } });

  const invalid = await api.commands.linkAccount.run({ accountId: "u777", who: "not-a-real-handle-or-did" });
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) expect(invalid.error.code).toBe("invalid");

  const citySelf = await api.commands.linkAccount.run({ accountId: "u777", who: CITY });
  expect(citySelf.ok).toBe(false);
  device.dispose();
});
