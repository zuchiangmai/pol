// What Social Layer hands to the views that came with pol (V0.2's parts):
// read from the records, answered at once, honoured only from those in
// office; what needs the city's Social Layer service says so.

import { start } from "@pol/app-kit/testing";
import { SERVICE_MISSING, type SolaApi, type SolaRemote } from "@pol/app-kit/views/sola";
import { expect, test } from "vitest";
import * as sola from "../src/index.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
type Device = ReturnType<typeof start>;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const layerOn = async (device: Device): Promise<SolaApi> => {
  const shown = device.allShown().find((x) => x.view === "sola.today");
  expect(shown?.view).toBe("sola.today");
  const api = shown?.api as SolaApi;
  api.refresh();
  await settle();
  return api;
};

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

  const e = api.world().get("did:zu:ada~talk");
  expect(e).toMatchObject({ polis: CITY, title: "夜谈", review: "ok", state: "upcoming", scope: "public", src: null });
  if (!e) return;
  // The bind by someone not in office is not read; the coordinator's is.
  expect(api.bind(CITY)).toMatchObject({ group: { id: "42", nickname: "Our City" }, account: { id: "9", name: "city-account" } });
  expect(api.rule(CITY)).toMatchObject({ policy: "pick", kind: "talk", venues: { "hall a": "v1" }, names: { v1: "Hall A" } });
  // The host said no (and, as a coordinator, for the city too); the curator said yes for the city after.
  expect(api.picks(e)).toEqual({ host: false, city: true, venue: "v1", kind: null });
  // Only what the city itself signed says where an event stands.
  expect(api.status(CITY)?.events[e.id]).toEqual({ state: "sent", url: "https://sola.day/event/detail/5" });
  expect(api.reviews(CITY)).toBe(true);
  expect(api.reviews(CITY, "did:zu:cy")).toBe(true);
  expect(api.manages(CITY, "did:zu:cy")).toBe(false);
  expect(api.isHost(e, "did:zu:ada")).toBe(true);
  expect(api.bind("did:zu:elsewhere")).toBeNull();
});

test("a coordinator connects a group and disconnects it; a curator may not", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  const api = await layerOn(device);
  const city = { id: CITY, name: "本城" };
  let told = 0;
  api.onChange(() => told++);

  await api.bindGroup(city, { id: "42", name: "our-city", nickname: "Our City" }, { id: "9", name: "acct" }, "https://polis.example");
  expect(device.records("sola/bind").map((r) => r.body)).toEqual([
    { group: "42", on: true, name: "our-city", nickname: "Our City", account: { id: "9", name: "acct" }, via: "https://polis.example" },
  ]);
  expect(api.bind(CITY)?.via).toBe("https://polis.example");
  expect(told).toBeGreaterThan(0);

  await api.unbindGroup(city);
  expect(api.bind(CITY)).toBeNull();

  device.as("did:zu:cy", ["curator"]);
  api.refresh();
  await settle();
  await expect(api.bindGroup(city, { id: "1", name: "x", nickname: "x" }, null, "")).rejects.toThrow("仅协调者可连接 Social Layer");
});

test("a reviewer sets the rule, picks an event with its venue, follows a group and skips one of its events", async () => {
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW });
  device.seed("did:zu:bob", event("walk", "城墙散步", NOW + 86_400_000));
  const api = await layerOn(device);
  const city = { id: CITY };

  await api.setRule(city, { policy: "pick" });
  await api.setRule(city, { venues: { "hall a": "v1" }, names: { v1: "Hall A" } });
  expect(api.rule(CITY)).toMatchObject({ policy: "pick", kind: "other", venues: { "hall a": "v1" }, names: { v1: "Hall A" } });

  const e = api.world().get("did:zu:bob~walk");
  if (!e) throw new Error("the event was not read");
  expect(await api.pick(e, true, { venue: "v1", kind: "talk" })).toBe(true);
  expect(api.picks(e)).toEqual({ host: null, city: true, venue: "v1", kind: "talk" });

  const group = { id: "77", name: "builders", nickname: "Builders" };
  await api.follow(city, group, true);
  expect(api.follows(CITY).map((f) => f.group)).toEqual([group]);
  await api.skip(city, ["s1", "not an id"]);
  expect([...api.skips(CITY)]).toEqual(["s1"]);
  // The city's own skip (the upgrade's, for one V0.2's reviewers deleted) counts as a reviewer's; a resident's does not.
  device.seed(CITY, { type: "sola/skip", key: "s0", to: CITY, body: { series: "9" } });
  device.seed("did:zu:bob", { type: "sola/skip", key: "s9", to: CITY, body: {} });
  api.refresh();
  await settle();
  expect([...api.skips(CITY)].sort()).toEqual(["s0", "s1"]);

  const [f] = api.follows(CITY);
  if (!f) throw new Error("not followed");
  await api.unfollow(city, f);
  expect(api.follows(CITY)).toEqual([]);

  // A plain resident does none of it.
  device.as("did:zu:bob");
  api.refresh();
  await settle();
  await expect(api.setRule(city, { policy: "off" })).rejects.toThrow("只有协调者和策展人能做这一步");
  await expect(api.skip(city, ["s2"])).rejects.toThrow("只有协调者和策展人能做这一步");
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
  const e = api.world().get("did:zu:cy~sola-s1");
  expect(e).toMatchObject({ review: "ok", pending: true, src: { id: "s1", gid: "77" }, tz: "Asia/Bangkok", plan: 40 });

  expect(api.accounts(CITY)).toEqual([{ id: "u1", name: "Builder", image: "", url: "https://sola.day/profile/u1", n: 1, who: "" }]);
  const [account] = api.accounts(CITY);
  if (!account) return;
  await api.linkAccount(city, account, "did:zu:bob");
  expect(api.accounts(CITY)[0]?.who).toBe("did:zu:bob");
  await api.unlinkAccount(city, account);
  expect(api.accounts(CITY)[0]?.who).toBe("");

  // What changed there is followed here, by writing the event again.
  if (!e) return;
  await api.follow2(city, [[e, { title: "Builders night, moved", start: NOW + 2 * 86_400_000 }]]);
  expect(api.world().get(e.id)).toMatchObject({ title: "Builders night, moved", start: NOW + 2 * 86_400_000 });
  await api.follow2(city, [[e, { cancelled: true }]]);
  expect(api.world().get(e.id)).toMatchObject({ state: "cancelled", stateFrom: "Social Layer" });

  device.online(true);
  await settle();
  expect(api.world().get(e.id)?.pending).toBe(false);
});

test("a grant and the follow it rests on count by their signer's office when signing them, after they leave it too", async () => {
  const ADA = "did:zu:ada";
  const device = start(sola, { me: "did:zu:cy", roles: ["curator"], now: NOW });
  // Ada was coordinator when she followed group 77 and handed it to the city, and has left office since; Bob was
  // made curator only after he handed group 88 to the city.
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
  expect(api.follows(CITY).map((f) => f.group.id)).toEqual(["77"]);
  expect([...api.autos(CITY).keys()]).toEqual(["77"]);
  const one = api.world().get(`${CITY}~sola-1`);
  const two = api.world().get(`${CITY}~sola-2`);
  if (!one || !two) throw new Error("not read");
  expect([one.review, two.review]).toEqual(["ok", ""]);
  expect(api.autoCovers(CITY, one)).toBe(true);
  expect(api.autoCovers(CITY, two)).toBe(false);

  // A curator in office turns it off: what it took in waits for a review.
  device.tick(1000);
  await api.autoOff({ id: CITY }, { group: { id: "77", name: "", nickname: "B" }, on: true, tags: [], rec: "", at: 0 });
  expect(api.world().get(`${CITY}~sola-1`)?.review).toBe("");
});

test("where the city does not run its Social Layer service, what needs it says so, and signs nothing", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  const api = await layerOn(device);
  const city = { id: CITY };
  const e = api.world().get("did:zu:ada~talk");
  if (!e) throw new Error("the event was not read");
  const f = { group: { id: "77", name: "b", nickname: "B" }, on: true, tags: [], rec: "", at: 0 };

  await expect(api.requestCode(city, "city@example.org")).rejects.toThrow(SERVICE_MISSING);
  await expect(api.login(city, "city@example.org", "123456")).rejects.toThrow(SERVICE_MISSING);
  await expect(api.logout(city)).rejects.toThrow(SERVICE_MISSING);
  await expect(api.retry(e)).rejects.toThrow(SERVICE_MISSING);
  await expect(api.pull(city, "77")).rejects.toThrow(SERVICE_MISSING);
  expect(api.served()).toBe(false);
  expect(api.status(CITY)).toBeNull();

  // The automatic intake is a grant to the city's host, a record: it needs no service on this device.
  await api.autoOn(city, f, { since: "2026-11-18", tags: ["ai", "ai", "\u0001"], weekly: false });
  expect(device.records("sola/auto").map((r) => r.body)).toEqual([
    { name: "b", nickname: "B", on: true, key: CITY, since: "2026-11-18", weekly: false, tags: ["ai"] },
  ]);
  expect(api.autos(CITY).get("77")?.auto).toEqual({ key: CITY, since: "2026-11-18", weekly: false });
  await expect(api.autoOn(city, f, { since: "18 Nov", tags: [], weekly: true })).rejects.toThrow("YYYY-MM-DD");

  // Turning the intake off is a record, and works.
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
  // A grant for 88 names another taker, and one by someone out of office counts for nothing.
  device.seed("did:zu:ada", {
    type: "sola/auto",
    key: "88",
    to: CITY,
    at: NOW - 1,
    body: { on: true, key: "did:zu:other", since: "2026-11-01" },
  });
  device.seed("did:zu:mallory", { type: "sola/auto", key: "88", to: CITY, at: NOW, body: { on: true, key: CITY, since: "2026-11-01" } });
  const api = await layerOn(device);
  const one = api.world().get(`${CITY}~sola-1`);
  const two = api.world().get(`${CITY}~sola-2`);
  expect(one?.review).toBe("ok");
  expect(two?.review).toBe("");
  if (!one || !two) throw new Error("not read");
  expect(api.autoCovers(CITY, one)).toBe(true);
  expect(api.autoCovers(CITY, two)).toBe(false);

  // Turned off: what it took in leaves the calendar.
  await api.autoOff({ id: CITY }, { group: { id: "77", name: "", nickname: "B" }, on: true, tags: [], rec: "", at: 0 });
  expect(api.world().get(`${CITY}~sola-1`)?.review).toBe("");
});
