import {
  bodyCid,
  claimCode,
  type Header,
  INVITE_TYPE,
  ROLE_TYPE,
  recordCid,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  sha256,
  type ValueMap,
} from "@pol/zu";
import { expect, test } from "vitest";
import { cardChange, cardOf, citySeatMaps, readCity, readCityLocal, resolveCityDid, resolveCityRef } from "../src/city.ts";
import type { HeldRecord, RecordQuery } from "../src/records.ts";

test("a card is read only with a name; each other field only as a card takes it", () => {
  expect(cardOf(undefined)).toBeUndefined();
  expect(cardOf({ about: "no name" })).toBeUndefined();
  expect(cardOf({ name: "polis", tagline: "", about: "城", admit: "open", listed: false, asked: 5, logo: 3 })).toEqual({
    name: "polis",
    about: "城",
    admit: "open",
    listed: false,
    asked: 5,
  });
  expect(cardOf({ name: "polis", listed: true, admit: "all" })).toEqual({ name: "polis" });
});

test("a card says when the city was closed as a time, and is open without one (zumind 0184)", () => {
  expect(cardOf({ name: "polis", closed: 1_700_000_000_000 })).toEqual({ name: "polis", closed: 1_700_000_000_000 });
  for (const closed of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, true, "1700000000000", null])
    expect(cardOf({ name: "polis", closed })).toEqual({ name: "polis" });
});

test("a word closes the city with true and opens it with false, beside any other change", () => {
  expect(cardChange({ closed: true })).toEqual({ closed: true });
  expect(cardChange({ closed: false, name: " polis " })).toEqual({ closed: false, name: "polis" });
  expect(cardChange({ closed: 1 })).toBeUndefined();
  expect(cardChange({})).toBeUndefined();
});

function makeHeld(opts: {
  by: string;
  to: string;
  type: string;
  key: string;
  at: number;
  body: ValueMap;
  prev?: HeldRecord[];
}): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: opts.by,
    to: opts.to,
    type: opts.type,
    key: opts.key,
    at: opts.at,
    prev: (opts.prev ?? []).map((r) => r.cid),
    body: bodyCid(opts.body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body: opts.body };
}

test("readCity, readCityLocal, citySeatMaps, resolveCityDid, and resolveCityRef fold reserved seats and settlements", async () => {
  const CITY = "did:zu:city";
  const ADA = "did:zu:ada";
  const BOB = "did:zu:bob";
  const secret = new Uint8Array(16).fill(5);
  const joinAda = makeHeld({ by: ADA, to: CITY, type: ROLE_TYPE, key: "r0", at: 100, body: { who: ADA, kind: "resident", ok: true } });
  const admitAda = makeHeld({
    by: CITY,
    to: CITY,
    type: ROLE_TYPE,
    key: "r1",
    at: 101,
    body: { who: ADA, kind: "resident", ok: true },
    prev: [joinAda],
  });
  const coordAda = makeHeld({
    by: CITY,
    to: CITY,
    type: ROLE_TYPE,
    key: "r2",
    at: 102,
    body: { who: ADA, kind: "coordinator", ok: true },
    prev: [admitAda],
  });
  const invite = makeHeld({
    by: ADA,
    to: CITY,
    type: INVITE_TYPE,
    key: seatInviteKey("bob"),
    at: 120,
    body: { hash: sha256(secret), seat: seatLock(secret), until: 10_000 },
  });
  const standIn = seatDid(invite.cid.toString());
  const curatorSeat = makeHeld({
    by: ADA,
    to: CITY,
    type: ROLE_TYPE,
    key: "r3",
    at: 150,
    body: { who: standIn, kind: "curator", ok: true },
    prev: [coordAda],
  });

  const all: HeldRecord[] = [joinAda, admitAda, coordAda, invite, curatorSeat];
  const store = {
    query: async (q: RecordQuery) => all.filter((r) => r.header.to === q.to && r.header.type === q.type),
    localQuery: async (q: RecordQuery) => all.filter((r) => r.header.to === q.to && r.header.type === q.type),
  };

  const openTown = await readCity(store, CITY);
  expect(openTown.state.residents.has(standIn)).toBe(true);
  expect(citySeatMaps(openTown.state)).toEqual({ openSeats: { [standIn]: "bob" } });
  expect(resolveCityDid(citySeatMaps(openTown.state), standIn)).toBe(standIn);

  all.push(
    makeHeld({
      by: BOB,
      to: CITY,
      type: SEAT_CLAIM_TYPE,
      key: invite.cid.toString(),
      at: 200,
      body: { code: claimCode(secret) },
    }),
  );

  const settledTown = await readCityLocal(store, CITY);
  const maps = citySeatMaps(settledTown.state);
  expect(maps).toEqual({ seatDids: { [standIn]: BOB } });
  expect(settledTown.state.residents.has(BOB)).toBe(true);
  expect(settledTown.state.residents.has(standIn)).toBe(false);
  expect([...(settledTown.state.roles.get(BOB) ?? [])]).toEqual(["curator"]);
  expect(resolveCityDid(maps, standIn)).toBe(BOB);
  expect(resolveCityDid(maps, ADA)).toBe(ADA);
  expect(resolveCityRef(maps, `${standIn}~ev1`)).toBe(`${BOB}~ev1`);
  expect(resolveCityRef(maps, `${ADA}~ev1`)).toBe(`${ADA}~ev1`);
  expect(resolveCityRef(maps, "plain-key")).toBe("plain-key");
});
