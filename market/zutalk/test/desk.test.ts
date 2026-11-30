import { type CityView, checkUnit, type HeldRecord } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as zutalk from "../src/index.ts";
import type { ZutalkModel } from "../src/model.ts";
import { Grants } from "../src/records.ts";
import { zutalkEvents, zutalkEventsUnit, zutalkUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);
const DAY = 86_400_000;

function held(by: string, type: string, key: string, at: number, body?: ValueMap): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    to: "did:zu:city",
    type,
    key,
    at,
    prev: [],
    body: body === undefined ? null : bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

test("zutalkEventsUnit is order-invariant: hosts and the ZuTalk switch come out the same whatever order the records arrive in", () => {
  const city = "did:zu:city";
  const host = "did:zu:ada";
  const cohost = "did:zu:bob";
  const cityView: CityView = {
    did: city,
    label: "City",
    me: host,
    resident: true,
    roles: [],
    residents: [host, cohost, "did:zu:eve"],
    holders: { coordinator: [], curator: [], inviter: [] },
    loaded: true,
  };
  const event = (key: string) => ({ title: key, start: NOW + DAY, end: NOW + DAY + 3_600_000, place: "Hall", about: "" });
  const slice = checkUnit(
    zutalkEventsUnit(city),
    [
      held(host, "ev/event", "e1", NOW - 60_000, event("e1")),
      held(host, "ev/hosts", `${host}~e1`, NOW - 50_000, { event: `${host}~e1`, hosts: [host, cohost] }),
      held(host, "ev/capability", `${host}~e1~zutalk`, NOW - 40_000, { event: `${host}~e1`, capability: "zutalk", enabled: true }),
      held(host, "ev/event", "e2", NOW - 30_000, event("e2")),
      held("did:zu:eve", "ev/capability", `${host}~e2~zutalk`, NOW - 20_000, { event: `${host}~e2`, capability: "zutalk", enabled: true }),
    ],
    [held(host, "notice/post", "n1", NOW, { text: "unrelated" })],
  );
  expect(slice.all.map((h) => h.header.type).sort()).toEqual(["ev/capability", "ev/capability", "ev/event", "ev/event", "ev/hosts"]);
  const got = zutalkEvents(slice, cityView);
  expect(got.get(`${host}~e1`)).toEqual({ on: true, hosts: [host, cohost] });
  expect(got.get(`${host}~e2`)).toEqual({ on: false, hosts: [host] });
});

test("zutalkUnit is order-invariant, resolves replacements and removals, and ignores malformed or unrelated records", () => {
  const city = "did:zu:city";
  const mk = (by: string, type: string, key: string, at: number, body?: ValueMap) => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      to: city,
      type,
      key,
      at,
      prev: [],
      body: body === undefined ? null : bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body };
  };
  const unit = zutalkUnit(city, Grants);
  const view = checkUnit(
    unit,
    [
      mk("did:zu:ada", "talk/grant", "g1", NOW - 30_000, { to: "did:zu:bob", cents: 500, until: NOW + DAY }),
      mk("did:zu:ada", "talk/grant", "g1", NOW - 20_000, { to: "did:zu:bob", cents: 1000, until: NOW + 2 * DAY }),
      mk("did:zu:ada", "talk/grant", "g2", NOW - 15_000, { to: "did:zu:carol", cents: 250, until: NOW + DAY }),
      mk("did:zu:ada", "talk/grant", "g2", NOW - 5_000, undefined),
      mk("did:zu:ada", "talk/grant", "bad-cents", NOW - 4_000, { to: "did:zu:bob", cents: 0, until: NOW + DAY }),
      mk("did:zu:ada", "talk/grant", "bad-did", NOW - 3_000, { to: "not-a-did", cents: 500, until: NOW + DAY }),
    ],
    [mk("did:zu:ada", "notice/post", "n1", NOW, { text: "unrelated" })],
  );
  expect(view.map((i) => [i.key, i.body.to, i.body.cents])).toEqual([["g1", "did:zu:bob", 1000]]);
});

test("desk reads coordinator grants, filters out non-coordinators, computes viewer quota, and preserves unchanged references", async () => {
  const device = start(zutalk, {
    me: "did:zu:bob",
    roles: [],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  device.office("coordinator", ["did:zu:ada"]);
  device.seed("did:zu:ada", {
    type: "talk/grant",
    key: "g-active",
    to: "did:zu:city",
    at: NOW - 40_000,
    body: { to: "did:zu:bob", cents: 1000, until: NOW + 30 * DAY },
  });
  device.seed("did:zu:ada", {
    type: "talk/grant",
    key: "g-expired",
    to: "did:zu:city",
    at: NOW - 80_000,
    body: { to: "did:zu:bob", cents: 500, until: NOW - 1_000 },
  });
  device.seed("did:zu:mallory", {
    type: "talk/grant",
    key: "g-forged",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: { to: "did:zu:bob", cents: 9900, until: NOW + 30 * DAY },
  });

  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();
  const refresh = vi.spyOn(device.ctx.city, "refresh");

  const snap = model.sources.desk.getSnapshot();
  expect(snap.city).toEqual({ id: "did:zu:city", name: "本城" });
  expect(snap.me).toBe("did:zu:bob");
  expect(snap.can).toBe(false);
  expect(snap.activeCents).toBe(1000);
  expect(snap.activeRecipients).toBe(1);
  expect(snap.mine).toEqual({ cents: 1000, count: 1, until: NOW + 30 * DAY });
  expect(snap.grants.map((g) => [g.id, g.cents, g.active])).toEqual([
    ["did:zu:ada~g-active", 1000, true],
    ["did:zu:ada~g-expired", 500, false],
  ]);

  device.online(true);
  await device.settle();
  expect(model.sources.desk.getSnapshot()).toBe(snap);
  expect(refresh).not.toHaveBeenCalled();
});

test("coordinators allocate and revoke their own grants; residents and other coordinators are refused in source words", async () => {
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  device.office("coordinator", ["did:zu:carol"]);
  device.seed("did:zu:carol", {
    type: "talk/grant",
    key: "other-coord",
    to: "did:zu:city",
    at: NOW - 20_000,
    body: { to: "did:zu:bob", cents: 500, until: NOW + 10 * DAY },
  });

  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();

  expect(await model.grant("not-a-did", 500, 30)).toBe(false);
  expect(await model.grant("did:zu:bob", 50, 30)).toBe(false);
  expect(await model.grant("did:zu:bob", 500, 0)).toBe(false);
  expect(await model.grant("  did:zu:bob  ", 1500, 30)).toBe(true);

  const written = device.records("talk/grant").filter((r) => r.header.by === "did:zu:ada");
  expect(written.map((r) => r.body)).toEqual([{ to: "did:zu:bob", cents: 1500, until: NOW + 30 * DAY }]);

  const mine = model.sources.desk.getSnapshot().grants.find((g) => g.by === "did:zu:ada");
  const carols = model.sources.desk.getSnapshot().grants.find((g) => g.by === "did:zu:carol");
  if (!mine || !carols) throw new Error("expected both grants");
  expect(mine.mineToRevoke).toBe(true);
  expect(carols.mineToRevoke).toBe(false);

  await expect(model.revoke(carols.id)).rejects.toThrow("仅签发该额度的协调者可撤回");
  expect(await model.revoke("did:zu:nobody~missing")).toBe(false);
  expect(await model.revoke(mine.id)).toBe(true);
  expect(device.records("talk/grant").filter((r) => r.header.by === "did:zu:ada")).toHaveLength(0);

  const resident = start(zutalk, { me: "did:zu:bob", now: NOW });
  const residentModel = resident.model<ZutalkModel>("zutalk");
  await resident.settle();
  await expect(residentModel.grant("did:zu:bob", 500, 30)).rejects.toThrow("仅协调者可分配字幕额度");
});

test("offline and dead-host writes stay pending locally without hanging, clear pending when online, and dispose cleanly", async () => {
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();

  expect(model.sources.desk.getSnapshot().me).toBe("did:zu:ada");
  expect(await model.grant("did:zu:bob", 2500, 90)).toBe(true);
  expect(model.sources.desk.getSnapshot().grants.map((g) => [g.cents, g.pending])).toEqual([[2500, true]]);

  device.dispose();
  expect(device.activeUnits()).toBe(0);
  expect(device.allShown()).toHaveLength(0);

  const syncDevice = start(zutalk, { me: "did:zu:ada", roles: ["coordinator"], now: NOW, offline: true });
  const syncModel = syncDevice.model<ZutalkModel>("zutalk");
  await syncDevice.settle();
  expect(await syncModel.grant("did:zu:bob", 1000, 30)).toBe(true);
  expect(syncModel.sources.desk.getSnapshot().grants[0]?.pending).toBe(true);

  syncDevice.online(true);
  await syncDevice.settle();
  expect(syncModel.sources.desk.getSnapshot().grants[0]?.pending).toBe(false);
});

test("the desk knows each event's hosts and whether ZuTalk is switched on for it, as 活动 folds it, offline too", async () => {
  const device = start(zutalk, {
    me: "did:zu:bob",
    roles: [],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
  });
  const event = { title: "开幕夜", start: NOW + DAY, end: NOW + DAY + 7_200_000, place: "广场", about: "" };
  device.seed("did:zu:ada", { type: "ev/event", key: "e1", to: "did:zu:city", at: NOW - 100_000, body: event });
  device.seed("did:zu:ada", {
    type: "ev/hosts",
    key: "did:zu:ada~e1",
    to: "did:zu:city",
    at: NOW - 90_000,
    body: { hosts: ["did:zu:ada", "did:zu:bob"] },
  });
  const model = device.model<ZutalkModel>("zutalk");
  const desk = () => model.sources.desk.getSnapshot();
  await device.settle();
  expect(desk().events.get("did:zu:ada~e1")).toEqual({ on: false, hosts: ["did:zu:ada", "did:zu:bob"] });

  const cap = (at: number, enabled: boolean, by = "did:zu:ada") =>
    device.seed(by, {
      type: "ev/capability",
      key: "did:zu:ada~e1~zutalk",
      to: "did:zu:city",
      at,
      body: { event: "did:zu:ada~e1", capability: "zutalk", enabled },
    });
  cap(NOW - 50_000, true, "did:zu:carol");
  await device.settle();
  expect(desk().events.get("did:zu:ada~e1")?.on).toBe(false);
  cap(NOW - 40_000, true);
  await device.settle();
  expect(desk().events.get("did:zu:ada~e1")?.on).toBe(true);
  cap(NOW - 30_000, false);
  await device.settle();
  expect(desk().events.get("did:zu:ada~e1")?.on).toBe(false);
});
