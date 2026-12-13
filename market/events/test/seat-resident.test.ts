import { personSlug, SEAT_ASSIGN_TYPE, SEAT_CLAIM_TYPE, seatDid, seatInviteKey, seatLock } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { claimCode, INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import { shortlist } from "../src/guests.ts";
import * as events from "../src/index.ts";
import type { EventsModel } from "../src/model.ts";
import { eventRole, publicEventOf } from "../src/select.ts";
import { arrive, modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host1111111111111111111111";
const COORD = "did:zu:coord222222222222222222222";
const PERSON_A = "did:zu:personA33333333333333333333";
const PERSON_B = "did:zu:personB44444444444444444444";
const SECRET_A = new Uint8Array(32).fill(11);
const SECRET_B = new Uint8Array(32).fill(22);
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);

test("reserved visa did:seat:<cid> works for hosts, speakers, crew, guests, and check-ins while open and transfers cleanly on seat/claim", async () => {
  const device = start(events, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, COORD],
    now: NOW,
    offline: true,
  });
  device.office("coordinator", [HOST, COORD]);
  device.seed(HOST, { type: "garden/name", key: "host", to: CITY, at: NOW - 120_000, body: {} });
  device.seed(HOST, {
    type: INVITE_TYPE,
    key: seatInviteKey("dr-lin"),
    to: CITY,
    at: NOW - 100_000,
    body: { hash: sha256(SECRET_A), seat: seatLock(SECRET_A), until: NOW + 100_000 },
  });
  const [inviteRec] = device.records(INVITE_TYPE);
  const inviteCid = String(inviteRec?.cid);
  const seatA = seatDid(inviteCid);
  await arrive(device);

  const model = await modelOn(device);
  expect(snapOf(model).city?.members.has(seatA)).toBe(true);

  const created = await model.commands.create.run({
    title: "Seat Chain Summit",
    place: "Main Hall",
    start: at(20, 18),
    end: at(20, 20),
    approve: true,
    hosts: ["@host", "@dr-lin"],
    crew: ["@dr-lin"],
    guests: ["@dr-lin"],
    agenda: [{ at: at(20, 19), title: "Opening Keynote", who: "Dr. Lin", by: "@dr-lin" }],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error.messageKey);
  const { id, code } = created.data;

  const checkedIn = await model.commands.checkin.run({ event: code, who: "@dr-lin" });
  expect(checkedIn.ok).toBe(true);
  if (checkedIn.ok) expect(checkedIn.data.who).toBe(seatA);

  await arrive(device);
  const openEv = one(model, id);
  expect(openEv.hosts).toEqual([HOST, seatA]);
  expect(openEv.crew).toEqual([seatA]);
  expect(openEv.guests).toEqual([seatA]);
  expect(openEv.agenda[0]?.by).toBe(seatA);
  const before = await model.commands.list.run({ performer: "@dr-lin" });
  expect(before).toMatchObject({ ok: true, data: { total: 1, items: [{ performer: [{ did: seatA, name: "Dr. Lin" }] }] } });
  expect(await model.commands.list.run({ performer: HOST })).toMatchObject({ ok: true, data: { total: 0 } });
  expect(openEv.going.has(seatA)).toBe(true);
  expect(openEv.checked.has(seatA)).toBe(true);
  expect(openEv.people.get(seatA)?.status).toBe("checked");

  const openGuests = await model.commands.guests.run({ event: code });
  expect(openGuests.ok).toBe(true);
  if (openGuests.ok) {
    expect(openGuests.data.recent.items).toHaveLength(1);
    expect(openGuests.data.recent.items[0]).toMatchObject({ who: seatA, displayName: "dr-lin", status: "checked" });
  }

  const slug = personSlug(seatA, undefined, snapOf(model).city?.members);
  const updatedBySlug = await model.commands.setHosts.run({ event: code, hosts: [HOST, slug] });
  expect(updatedBySlug.ok).toBe(true);
  if (updatedBySlug.ok) expect(updatedBySlug.data.hosts).toEqual([HOST, seatA]);

  device.seed(PERSON_A, {
    type: SEAT_CLAIM_TYPE,
    key: inviteCid,
    to: CITY,
    at: NOW + 1_000,
    body: { code: claimCode(SECRET_A) },
  });
  await arrive(device);

  const claimedSnap = snapOf(model);
  expect(claimedSnap.city?.members.has(seatA)).toBe(false);
  expect(claimedSnap.city?.members.has(PERSON_A)).toBe(true);
  expect(claimedSnap.city?.seatDids).toEqual({ [seatA]: PERSON_A });

  const settledEv = one(model, id);
  expect(settledEv.hosts).toEqual([HOST, PERSON_A]);
  expect(settledEv.crew).toEqual([PERSON_A]);
  expect(settledEv.guests).toEqual([PERSON_A]);
  expect(settledEv.agenda[0]?.by).toBe(PERSON_A);
  for (const who of [PERSON_A, seatA]) {
    expect(await model.commands.list.run({ performer: who })).toMatchObject({
      ok: true,
      data: { total: 1, items: [{ performer: [{ did: PERSON_A, name: "Dr. Lin" }] }] },
    });
  }
  expect(await model.commands.show.run({ event: code })).toMatchObject({
    ok: true,
    data: { performer: [{ did: PERSON_A }], organizer: [{ did: HOST }, { did: PERSON_A }] },
  });
  expect(settledEv.going.has(seatA)).toBe(false);
  expect(settledEv.going.has(PERSON_A)).toBe(true);
  expect(settledEv.checked.has(seatA)).toBe(false);
  expect(settledEv.checked.has(PERSON_A)).toBe(true);
  expect(settledEv.people.has(seatA)).toBe(false);
  expect(settledEv.people.get(PERSON_A)?.status).toBe("checked");

  expect(eventRole(settledEv, PERSON_A, claimedSnap.city)).toBe("steward");
  const personView = publicEventOf({ ...claimedSnap, me: PERSON_A }, { city: CITY, event: id }, NOW);
  expect(personView?.role).toBe("steward");
  expect(personView?.access.canEdit).toBe(true);
  expect(personView?.access.canManageGuests).toBe(true);
  expect(personView?.access.canCheckIn).toBe(true);

  device.as(PERSON_A);
  device.tick(1_000);
  await arrive(device);
  const editAsClaimer = await model.commands.update.run({ event: code, title: "Seat Chain Summit Updated" });
  expect(editAsClaimer.ok).toBe(true);
  expect(one(model, id).title).toBe("Seat Chain Summit Updated");

  device.tick(1_000);
  const recheckViaReservedHandle = await model.commands.uncheck.run({ event: code, who: "@dr-lin" });
  expect(recheckViaReservedHandle.ok).toBe(true);
  if (recheckViaReservedHandle.ok) expect(recheckViaReservedHandle.data.who).toBe(PERSON_A);
  expect(one(model, id).checked.has(PERSON_A)).toBe(false);

  device.tick(1_000);
  const checkinViaStaleSeatDid = await model.commands.checkinMany.run({ event: code, whos: [seatA] });
  expect(checkinViaStaleSeatDid.ok).toBe(true);
  if (checkinViaStaleSeatDid.ok) expect(checkinViaStaleSeatDid.data.items).toEqual([{ who: PERSON_A, status: "ok" }]);
  expect(one(model, id).checked.has(PERSON_A)).toBe(true);

  device.dispose();
});

test("seat/assign transfers reserved visa event roles, approvals, and shortlist matching handles @<reserved-handle>", async () => {
  const device = start(events, {
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD],
    now: NOW,
    offline: true,
  });
  device.office("coordinator", [COORD]);
  device.seed(COORD, {
    type: INVITE_TYPE,
    key: seatInviteKey("prof-wu"),
    to: CITY,
    at: NOW - 100_000,
    body: { hash: sha256(SECRET_B), seat: seatLock(SECRET_B), until: NOW + 100_000 },
  });
  const [inviteRec] = device.records(INVITE_TYPE);
  const inviteCid = String(inviteRec?.cid);
  const seatB = seatDid(inviteCid);
  await arrive(device);

  const model = device.model<EventsModel>("events");
  const { list } = shortlist([COORD, seatB], {
    want: "@prof-wu",
    nameOf: (who) => (who === seatB ? "Prof. Wu" : who),
    handleOf: (who) => (who === seatB ? "prof-wu" : undefined),
  });
  expect(list).toEqual([seatB]);

  const created = await model.commands.create.run({
    title: "Assigned Seat Workshop",
    place: "Studio",
    start: at(22, 14),
    end: at(22, 16),
    approve: true,
    hosts: [COORD, seatB],
    mods: [seatB],
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error.messageKey);
  const { id, code } = created.data;

  device.seed(seatB, { type: "ev/join", key: id, to: CITY, at: NOW - 5_000, body: {} });
  await arrive(device);
  const decided = await model.commands.decide.run({ event: code, whos: ["@prof-wu"], decision: "approve" });
  expect(decided.ok).toBe(true);
  if (decided.ok) expect(decided.data.items).toEqual([{ who: seatB, status: "ok" }]);

  device.seed(COORD, {
    type: SEAT_ASSIGN_TYPE,
    key: inviteCid,
    to: CITY,
    at: NOW + 2_000,
    body: { did: PERSON_B },
  });
  await arrive(device);

  const ev = one(model, id);
  expect(ev.hosts).toEqual([COORD, PERSON_B]);
  expect(ev.mods).toEqual([PERSON_B]);
  expect(ev.people.get(PERSON_B)?.status).toBe("going");
  expect(ev.people.has(seatB)).toBe(false);

  const setViaHandle = await model.commands.setHosts.run({ event: code, hosts: [COORD, "@prof-wu"] });
  expect(setViaHandle.ok).toBe(true);
  if (setViaHandle.ok) expect(setViaHandle.data.hosts).toEqual([COORD, PERSON_B]);

  device.dispose();
});
