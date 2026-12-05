import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import {
  claimCode,
  type Item,
  reservedNameOf,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatKey,
  seatLock,
  seatOfDid,
  seatPathOf,
  seatState,
  seatsOf,
  type V02Held,
} from "../src/index.ts";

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
