import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import {
  claimCode,
  type Item,
  isSeatDid,
  reservedNameOf,
  resolveCityDid,
  resolveCityRef,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_RELEASE_TYPE,
  SEAT_WITHDRAW_TYPE,
  seatDid,
  seatInviteKey,
  seatKey,
  seatLinkKey,
  seatLinkOf,
  seatLock,
  seatOfDid,
  seatPathOf,
  seatState,
  seatsOf,
  type V02Held,
} from "../src/index.ts";
import { start } from "../src/testing.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const ALICE = "did:zu:alice";
const BOB = "did:zu:bob";
const SECRET = new Uint8Array(32).fill(7);
const OTHER = new Uint8Array(32).fill(9);
const INV = "bafyinvitecid0001";

const held = (cid: string, type: string, by: string, key: string, at: number, body: unknown): V02Held => ({
  cid: { toString: () => cid },
  header: { type, by, to: CITY, key, at },
  body,
});

const invite = (at = 100, until = 10_000, name = "alice", cid = INV, by = COORD): V02Held =>
  held(cid, INVITE_TYPE, by, seatInviteKey(name), at, { hash: sha256(SECRET), seat: seatLock(SECRET), until });
const claim = (by: string, at: number, secret = SECRET, cid = `claim-${by}-${at}`): V02Held =>
  held(cid, SEAT_CLAIM_TYPE, by, INV, at, { code: claimCode(secret) });

const item = (by: string, key: string, at: number): Item<{ name: string }> => ({
  cid: `c-${by}-${key}-${at}`,
  by,
  key,
  at,
  to: CITY,
  body: { name: key },
  pending: false,
});

test("keys and stand-ins read back", () => {
  expect(reservedNameOf(seatInviteKey("alice"))).toBe("alice");
  expect(reservedNameOf("k3xq2v")).toBeUndefined();
  expect(seatOfDid(seatDid(INV))).toBe(INV);
  expect(seatOfDid(ALICE)).toBeUndefined();
  expect(seatPathOf(seatKey(INV, "card"))).toEqual({ seat: INV, key: "card" });
  expect(seatPathOf("card")).toBeUndefined();
});

test("an open visa attributes the issuer's seat records to its stand-in", () => {
  const seats = seatsOf([invite()], CITY);
  expect(seats.named("alice")?.cid).toBe(INV);
  const s = seats.named("alice");
  expect(s && seatState(s, 50)).toBe("open");
  const out = seats.with([item(COORD, seatKey(INV, "card"), 200), item(COORD, "card", 200), item(BOB, seatKey(INV, "site"), 200)]);
  expect(out.map((i) => [i.by, i.key])).toEqual([
    [seatDid(INV), "card"],
    [COORD, "card"],
  ]);
  expect(seats.did(seatDid(INV))).toBe(seatDid(INV));
});

test("the first claim whose code fits takes the visa; a wrong code and a later claim do not", () => {
  const seats = seatsOf([invite(), claim(BOB, 300, OTHER), claim(ALICE, 400), claim(BOB, 500)], CITY);
  const s = seats.named("alice");
  expect(s?.claim?.by).toBe(ALICE);
  expect(s && seatState(s, 0)).toBe("claimed");
  expect(seats.did(seatDid(INV))).toBe(ALICE);
});

test("the claim does not show the secret a join uses", () => {
  expect(claimCode(SECRET)).not.toEqual(SECRET);
  expect(sha256(claimCode(SECRET))).not.toEqual(sha256(SECRET));
});

test("records the issuer signs after the claim no longer count", () => {
  const seats = seatsOf([invite(), claim(ALICE, 400)], CITY);
  const out = seats.with([item(COORD, seatKey(INV, "card"), 300), item(COORD, seatKey(INV, "site"), 450)]);
  expect(out.map((i) => i.key)).toEqual(["card"]);
});

test("the city's own key fills an unclaimed visa's seat records, until the claim", () => {
  const open = seatsOf([invite()], CITY);
  const out = open.with([item(CITY, seatKey(INV, "site"), 300), item(BOB, seatKey(INV, "card"), 300)]);
  expect(out.map((i) => [i.by, i.key])).toEqual([[seatDid(INV), "site"]]);
  const claimed = seatsOf([invite(), claim(ALICE, 400)], CITY);
  expect(claimed.with([item(CITY, seatKey(INV, "site"), 450)])).toEqual([]);
  expect(seatsOf([invite()], "").with([item("", seatKey(INV, "site"), 300)])).toEqual([]);
});

test("a claim after the visa ran out does not count, and the visa reads expired", () => {
  const seats = seatsOf([invite(100, 1000), claim(ALICE, 1001)], CITY);
  const s = seats.named("alice");
  expect(s?.claim).toBeUndefined();
  expect(s && seatState(s, 2000)).toBe("expired");
});

test("a withdrawn visa holds nothing: its seat records and claims fall away", () => {
  const seats = seatsOf([claim(ALICE, 400)], CITY);
  expect(seats.list).toEqual([]);
  expect(seats.with([item(COORD, seatKey(INV, "card"), 300)])).toEqual([]);
  expect(seats.did(seatDid(INV))).toBe(seatDid(INV));
});

test("an invitation without a lock, or for another city, is no reserved visa; the older of two visas holds a name", () => {
  const noLock = held("x1", INVITE_TYPE, COORD, seatInviteKey("bob"), 1, { hash: sha256(SECRET), until: 5 });
  const elsewhere: V02Held = { ...invite(1, 5, "carol", "x2"), header: { ...invite(1, 5, "carol", "x2").header, to: "did:zu:other" } };
  const seats = seatsOf([noLock, elsewhere, invite(200, 9999, "dan", "x4"), invite(100, 9999, "dan", "x3")], CITY);
  expect(seats.list.map((s) => s.cid)).toEqual(["x3", "x4"]);
  expect(seats.named("dan")?.cid).toBe("x3");
});

const COORD2 = "did:zu:coord2";
const office = (did: string, at: number): boolean => did === COORD || (did === COORD2 && at >= 150);
const assign = (by: string, at: number, did: string, cid = `assign-${by}-${at}`): V02Held =>
  held(cid, SEAT_ASSIGN_TYPE, by, INV, at, { did });
const withdraw = (by: string, at: number, cid = `withdraw-${by}-${at}`): V02Held => held(cid, SEAT_WITHDRAW_TYPE, by, INV, at, {});
const release = (by: string, at: number): V02Held => held(`release-${by}-${at}`, SEAT_RELEASE_TYPE, by, INV, at, {});

test("any coordinator's seat records count while they held the office; others do not", () => {
  const seats = seatsOf([invite()], CITY, office);
  const out = seats.with([
    item(COORD2, seatKey(INV, "site"), 200),
    item(COORD2, seatKey(INV, "card"), 120),
    item(BOB, seatKey(INV, "page"), 200),
  ]);
  expect(out.map((i) => [i.by, i.key])).toEqual([[seatDid(INV), "site"]]);
  expect(seatsOf([invite()], CITY).with([item(COORD2, seatKey(INV, "site"), 200)])).toEqual([]);
});

test("a coordinator's assignment binds the visa to a person; the stand-in reads as them", () => {
  const seats = seatsOf([invite(), assign(COORD2, 300, BOB)], CITY, office);
  const s = seats.named("alice");
  expect(s?.claim).toEqual({ cid: `assign-${COORD2}-300`, by: BOB, at: 300, assigned: COORD2 });
  expect(s && seatState(s, 0)).toBe("claimed");
  expect(seats.did(seatDid(INV))).toBe(BOB);
  expect(seats.with([item(COORD, seatKey(INV, "card"), 250), item(COORD, seatKey(INV, "site"), 350)]).map((i) => [i.by, i.key])).toEqual([
    [seatDid(INV), "card"],
  ]);
});

test("an assignment signed outside the office, to a stand-in, or after the visa ran out does not count", () => {
  expect(seatsOf([invite(), assign(BOB, 300, ALICE)], CITY, office).named("alice")?.claim).toBeUndefined();
  expect(seatsOf([invite(), assign(COORD2, 120, ALICE)], CITY, office).named("alice")?.claim).toBeUndefined();
  expect(seatsOf([invite(), assign(COORD, 300, seatDid(INV))], CITY, office).named("alice")?.claim).toBeUndefined();
  expect(seatsOf([invite(100, 1000), assign(COORD, 1001, ALICE)], CITY, office).named("alice")?.claim).toBeUndefined();
  expect(seatsOf([invite(), assign(COORD, 300, ALICE)], CITY).named("alice")?.claim).toBeUndefined();
});

test("the first of a claim and an assignment wins, in any order", () => {
  const a = seatsOf([invite(), assign(COORD, 300, BOB), claim(ALICE, 400)], CITY, office).named("alice");
  expect(a?.claim?.by).toBe(BOB);
  const b = seatsOf([claim(ALICE, 300), invite(), assign(COORD, 400, BOB)], CITY, office).named("alice");
  expect(b?.claim?.by).toBe(ALICE);
  expect(b?.claim?.assigned).toBeUndefined();
});

test("a withdrawal in office before any binding ends the visa; after one it does not", () => {
  expect(seatsOf([invite(), withdraw(COORD2, 300)], CITY, office).list).toEqual([]);
  expect(seatsOf([invite(), withdraw(BOB, 300)], CITY, office).list).toHaveLength(1);
  expect(seatsOf([invite(), withdraw(COORD, 300)], CITY).list).toEqual([]);
  expect(seatsOf([invite(), claim(ALICE, 200), withdraw(COORD2, 300)], CITY, office).named("alice")?.claim?.by).toBe(ALICE);
});

test("the person a visa went to may let its handle go; nobody else can", () => {
  expect(seatsOf([invite(), assign(COORD, 300, BOB), release(BOB, 400)], CITY, office).named("alice")?.released).toBe(true);
  expect(seatsOf([invite(), assign(COORD, 300, BOB), release(ALICE, 400)], CITY, office).named("alice")?.released).toBeUndefined();
});

test("any coordinator can add a secondary seat-link invite for an open visa and a claim with that link claims the original seat", () => {
  const LINK = "bafylinkcid00002";
  const NON_COORD_LINK = "bafylinkcid00003";
  expect(seatLinkOf(seatLinkKey(INV))).toBe(INV);
  expect(seatLinkOf("seat:alice")).toBeUndefined();

  const linkRec = held(LINK, INVITE_TYPE, COORD2, seatLinkKey(INV), 220, {
    hash: sha256(OTHER),
    seat: seatLock(OTHER),
    for: INV,
    until: 1000,
  });
  const badLink = held(NON_COORD_LINK, INVITE_TYPE, BOB, seatLinkKey(INV), 220, {
    hash: sha256(OTHER),
    seat: seatLock(OTHER),
    for: INV,
    until: 1000,
  });

  const ignored = seatsOf([invite(), badLink, claim(ALICE, 300, OTHER)], CITY, office);
  expect(ignored.seat(NON_COORD_LINK)).toBeUndefined();
  expect(ignored.named("alice")?.claim).toBeUndefined();

  const linked = seatsOf([invite(), linkRec], CITY, office);
  expect(linked.list).toHaveLength(1);
  expect(linked.seat(LINK)?.cid).toBe(INV);
  expect(linked.seat(LINK)?.name).toBe("alice");

  const claimed = seatsOf([invite(), linkRec, claim(ALICE, 300, OTHER)], CITY, office);
  expect(claimed.named("alice")?.claim).toMatchObject({ by: ALICE, at: 300 });
  expect(claimed.did(seatDid(INV))).toBe(ALICE);

  const withdrawn = seatsOf([invite(), linkRec, withdraw(COORD2, 250)], CITY, office);
  expect(withdrawn.seat(LINK)).toBeUndefined();
});

test("TestDevice reactively folds openSeats, residents, and seatDids onto ctx.city.source on write, seed, and remove", async () => {
  const device = start(
    {
      grants: { keys: { types: [INVITE_TYPE, SEAT_CLAIM_TYPE, SEAT_WITHDRAW_TYPE] } },
      apply: () => {},
    },
    { city: CITY, me: COORD, roles: ["coordinator"], residents: [COORD], now: 1_000 },
  );
  let updates = 0;
  device.ctx.city.source.subscribe(() => {
    updates += 1;
  });

  await device.ctx.store.write({
    type: INVITE_TYPE,
    key: seatInviteKey("alice"),
    to: CITY,
    body: { hash: sha256(SECRET), seat: seatLock(SECRET), until: 10_000 },
  });
  const [invRec] = device.records(INVITE_TYPE);
  const invCid = String(invRec?.cid);
  const standIn = seatDid(invCid);
  expect(isSeatDid(standIn)).toBe(true);

  const openView = device.ctx.city.now();
  expect(updates).toBe(1);
  expect(openView.openSeats).toEqual({ [standIn]: "alice" });
  expect(openView.residents).toContain(standIn);
  expect(resolveCityDid(openView, standIn)).toBe(standIn);

  device.office("curator", [standIn]);
  device.seed(BOB, {
    type: SEAT_CLAIM_TYPE,
    key: invCid,
    to: CITY,
    body: { code: claimCode(SECRET) },
  });

  const claimedView = device.ctx.city.source.getSnapshot();
  expect(claimedView.openSeats).toBeUndefined();
  expect(claimedView.seatDids).toEqual({ [standIn]: BOB });
  expect(claimedView.residents).toContain(BOB);
  expect(claimedView.holders.curator).toEqual([BOB]);
  expect(resolveCityDid(claimedView, standIn)).toBe(BOB);
  expect(resolveCityRef(claimedView, `${standIn}~ev1`)).toBe(`${BOB}~ev1`);

  await device.ctx.store.remove({ type: INVITE_TYPE, key: seatInviteKey("alice"), to: CITY });
  expect(device.ctx.city.source.getSnapshot().seatDids).toBeUndefined();
});
