import { SEAT_CLAIM_TYPE, seatDid, seatInviteKey, seatLock } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { claimCode, INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import * as curate from "../src/index.ts";
import type { CurateModel } from "../src/model.ts";

const CITY = "did:zu:city";
const CUR = "did:zu:cur11111111111111111111111";
const HOST = "did:zu:host2222222222222222222222";
const PERSON = "did:zu:person33333333333333333333";
const SECRET = new Uint8Array(32).fill(33);
const NOW = Date.UTC(2026, 10, 25, 10);
const HOUR = 3_600_000;

test("curate.setHosts resolves @<reserved-handle>, keeps open did:seat:<cid> co-host, and transfers onto personDid on seat/claim", async () => {
  const device = start(curate, {
    me: CUR,
    city: CITY,
    roles: ["curator"],
    residents: [CUR, HOST],
    now: NOW,
  });
  device.office("curator", [CUR]);
  device.seed(HOST, { type: "garden/name", key: "host", to: CITY, at: NOW - 90_000, body: {} });
  device.seed(CUR, {
    type: INVITE_TYPE,
    key: seatInviteKey("dr-lin"),
    to: CITY,
    at: NOW - 80_000,
    body: { hash: sha256(SECRET), seat: seatLock(SECRET), until: NOW + 100_000 },
  });
  const [inviteRec] = device.records(INVITE_TYPE);
  const inviteCid = String(inviteRec?.cid);
  const seat = seatDid(inviteCid);

  device.seed(HOST, {
    type: "ev/event",
    key: "salon",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "Curated Salon", start: NOW + 2 * HOUR, end: NOW + 4 * HOUR, place: "Hall", about: "" },
  });
  await device.settle();

  const model = device.model<CurateModel>("curate");
  const setOpen = await model.commands.setHosts.run({ id: `${HOST}~salon`, hosts: ["@host", "@dr-lin"] });
  expect(setOpen.ok).toBe(true);
  if (setOpen.ok) expect(setOpen.data.hosts).toEqual([HOST, seat]);

  await device.settle();
  expect(model.sources.curate.getSnapshot().world.get(`${HOST}~salon`)?.hosts).toEqual([HOST, seat]);

  device.seed(PERSON, {
    type: SEAT_CLAIM_TYPE,
    key: inviteCid,
    to: CITY,
    at: NOW + 1_000,
    body: { code: claimCode(SECRET) },
  });
  await device.settle();

  const settledSnap = model.sources.curate.getSnapshot();
  expect(settledSnap.city?.members.has(seat)).toBe(false);
  expect(settledSnap.city?.members.has(PERSON)).toBe(true);
  expect(settledSnap.world.get(`${HOST}~salon`)?.hosts).toEqual([HOST, PERSON]);

  const setSettled = await model.commands.setHosts.run({ id: `${HOST}~salon`, hosts: [HOST, "@dr-lin"] });
  expect(setSettled.ok).toBe(true);
  if (setSettled.ok) expect(setSettled.data.hosts).toEqual([HOST, PERSON]);

  device.dispose();
});
