// The city chain as the host keeps it (specs/city.md "The Chain"): records
// delivered through deliver(), checked on the records/check event in the same
// step as keeping them, and the state worked out from what was kept.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bodyCid,
  type Cid,
  cityState,
  decode,
  encode,
  type GovernanceRecord,
  type Header,
  HOLD_BACK_MS,
  heldAt,
  INVITE_TYPE,
  orderChain,
  parseRoleBody,
  ROLE_TYPE,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  sha256,
  signRecord,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { deliver, Storage, staticKeys } from "../src/index.ts";
import CitiesService, { cardChange } from "../src/plugins/cities.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const signer = secretKeySigner(randomSecretKey());
const keys = staticKeys({ [CITY]: [signer.pub], [ANA]: [signer.pub], [BEN]: [signer.pub] });

/** Stands in for the records service: the cities service needs only its storage. */
class Records extends Service {
  readonly storage: Storage;
  constructor(ctx: Context, config: { dir: string }) {
    super(ctx, "records");
    this.storage = new Storage(config.dir);
  }
}

let dir: string;
let root: Context;
let n = 0;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-cities-"));
  root = new Context();
  await root.plugin(Records, { dir });
  await root.plugin(CitiesService);
});

afterEach(async () => {
  root.get("records")?.storage.close();
  await root.fiber.dispose();
  rmSync(dir, { recursive: true, force: true });
});

async function role(by: string, body: ValueMap, prev: Cid[], at = Date.now(), key = `k${n++}`): Promise<Header> {
  return signRecord({ by, to: CITY, type: ROLE_TYPE, key, at, prev, body: bodyCid(body) }, signer);
}

async function send(header: Header, body: ValueMap): Promise<string> {
  const storage = root.get("records")?.storage as Storage;
  const stat = await deliver(
    { storage, keys, check: (h, cid) => root.bail("records/check", h, cid) },
    { recs: [header], blocks: { [bodyCid(body).toString()]: body } },
  );
  return stat[recordCid(header).toString()] as string;
}

test("the chain grows only from its latest record, and the state follows it", async () => {
  const joinBody = { who: ANA, kind: "resident", ok: true };
  const joined = await role(ANA, joinBody, []);
  expect(await send(joined, joinBody)).toBe("ok");

  const admitBody = { who: ANA, kind: "resident", ok: true };
  const admitted = await role(CITY, admitBody, [recordCid(joined)]);
  expect(await send(admitted, admitBody)).toBe("ok");

  const late = await role(BEN, { who: BEN, kind: "resident", ok: true }, [recordCid(joined)]);
  expect(await send(late, { who: BEN, kind: "resident", ok: true })).toBe("stale");

  const cities = root.get("cities");
  expect(cities?.chain(CITY).chain.map((r) => r.cid.toString())).toEqual([recordCid(joined).toString(), recordCid(admitted).toString()]);
  expect(cities?.state(CITY).residents.has(ANA)).toBe(true);
});

test("who held which office when follows the chain, and is worked out again when the chain grows", async () => {
  const t = Date.now() - 30_000;
  const steps: [string, ValueMap][] = [
    [ANA, { who: ANA, kind: "resident", ok: true }],
    [CITY, { who: ANA, kind: "resident", ok: true }],
    [CITY, { who: ANA, kind: "curator", ok: true }],
  ];
  let prev: Cid[] = [];
  for (const [i, [by, body]] of steps.entries()) {
    const header = await role(by, body, prev, t + i * 1000);
    expect(await send(header, body)).toBe("ok");
    prev = [recordCid(header)];
  }
  const cities = root.get("cities");
  expect(cities?.terms(CITY)).toEqual([{ who: ANA, role: "curator", from: t + 2000 }]);

  const dismissal = { who: ANA, kind: "curator", ok: false };
  expect(await send(await role(CITY, dismissal, prev, t + 3000), dismissal)).toBe("ok");
  const terms = cities?.terms(CITY) ?? [];
  expect(terms).toEqual([{ who: ANA, role: "curator", from: t + 2000, until: t + 3000 }]);
  expect(heldAt(terms, ANA, "curator", t + 2500)).toBe(true);
  expect(heldAt(terms, ANA, "curator", t + 3000)).toBe(false);
});

test("a record whose time is more than a minute from the host's is stale", async () => {
  const body = { who: ANA, kind: "resident", ok: true };
  expect(await send(await role(ANA, body, [], Date.now() - 120_000), body)).toBe("stale");
});

test("a city/role record is written once: no update, no removal; delivering the same record again is fine", async () => {
  const body = { who: ANA, kind: "resident", ok: true };
  const first = await role(ANA, body, [], Date.now(), "join");
  expect(await send(first, body)).toBe("ok");
  expect(await send(first, body)).toBe("ok");

  const again = await role(ANA, { who: ANA, kind: "resident", ok: false }, [recordCid(first)], Date.now(), "join");
  expect(await send(again, { who: ANA, kind: "resident", ok: false })).toBe("deny");
});

function whole(storage: Storage) {
  const records: GovernanceRecord[] = [];
  for (const store of storage.holders({ type: ROLE_TYPE, to: CITY })) {
    for (const { cid, header } of store.select({ type: ROLE_TYPE, to: CITY })) {
      const bytes = header.body && store.getBody(header.body);
      const body = bytes ? decode(bytes) : undefined;
      records.push({
        cid,
        header,
        body: body && typeof body === "object" && !Array.isArray(body) ? parseRoleBody(body as ValueMap) : undefined,
      });
    }
  }
  const { chain, forks } = orderChain(records);
  return {
    chain: chain.map((r) => r.cid.toString()),
    forks: forks.map((r) => r.cid.toString()),
    residents: [...cityState(CITY, chain).residents].sort(),
  };
}

test("the chain kept between records grows a record at a time, and is what ordering every record again gives", async () => {
  const storage = root.get("records")?.storage as Storage;
  const cities = root.get("cities");
  const t = Date.now() - 30_000;
  let prev: Cid[] = [];
  for (const [i, who] of [ANA, BEN].entries()) {
    const body = { who, kind: "resident", ok: true };
    const joined = await role(who, body, prev, t + i * 1000);
    expect(await send(joined, body)).toBe("ok");
    expect(cities?.state(CITY).residents.has(who)).toBe(false);
    const admitted = await role(CITY, body, [recordCid(joined)], t + i * 1000 + 500);
    expect(await send(admitted, body)).toBe("ok");
    prev = [recordCid(admitted)];
    const kept = cities?.chain(CITY);
    expect({
      chain: kept?.chain.map((r) => r.cid.toString()),
      forks: kept?.forks.map((r) => r.cid.toString()),
      residents: [...(cities?.state(CITY).residents ?? [])].sort(),
    }).toEqual(whole(storage));
  }
  expect(cities?.state(CITY).residents.has(BEN)).toBe(true);
});

test("a join whose body comes after it counts once the body is here", async () => {
  const storage = root.get("records")?.storage as Storage;
  const cities = root.get("cities");
  const body = { who: BEN, kind: "resident", ok: true };
  const joined = await role(BEN, body, []);
  const stat = await deliver({ storage, keys, check: (h, cid) => root.bail("records/check", h, cid) }, { recs: [joined] });
  expect(stat[recordCid(joined).toString()]).toBe("want");
  expect(await send(await role(CITY, body, [recordCid(joined)]), body)).toBe("ok");
  expect(cities?.state(CITY).residents.has(BEN)).toBe(false);
  await deliver({ storage, keys }, { recs: [], blocks: { [bodyCid(body).toString()]: body } });
  expect(cities?.state(CITY).residents.has(BEN)).toBe(true);
});

test("a governance record kept by another way than the chain's check is found, and the chain ordered again", async () => {
  const storage = root.get("records")?.storage as Storage;
  const cities = root.get("cities");
  const t = Date.now() - 30_000;
  const body = { who: ANA, kind: "resident", ok: true };
  const joined = await role(ANA, body, [], t);
  expect(await send(joined, body)).toBe("ok");
  const admitted = await role(CITY, body, [recordCid(joined)], t + 1000);
  expect(await send(admitted, body)).toBe("ok");
  expect(cities?.chain(CITY).chain).toHaveLength(2);
  const other = { who: BEN, kind: "resident", ok: true };
  const twin = await role(BEN, other, [recordCid(joined)], t + 500);
  const bytes = encode(twin);
  storage.person(BEN).put(recordCid(twin), bytes, twin);
  storage.person(BEN).putBody(bodyCid(other), encode(other));
  const kept = cities?.chain(CITY);
  expect({
    chain: kept?.chain.map((r) => r.cid.toString()),
    forks: kept?.forks.map((r) => r.cid.toString()),
    residents: [...(cities?.state(CITY).residents ?? [])].sort(),
  }).toEqual(whole(storage));
  expect(kept?.chain.map((r) => r.cid.toString())).toEqual([recordCid(joined).toString(), recordCid(twin).toString()]);
  expect(kept?.forks.map((r) => r.cid.toString())).toEqual([recordCid(admitted).toString()]);
});

test("records of other types pass through unchecked", async () => {
  const storage = root.get("records")?.storage as Storage;
  const body = { text: "hi" };
  const note = await signRecord({ by: ANA, type: "pol/note", key: "n1", at: 1, body: bodyCid(body) }, signer);
  const stat = await deliver(
    { storage, keys, check: (h, cid) => root.bail("records/check", h, cid) },
    { recs: [note], blocks: { [bodyCid(body).toString()]: body } },
  );
  expect(stat[recordCid(note).toString()]).toBe("ok");
});

test("a word for the city's card closes or opens the city only with a boolean (zumind 0184); anything else refuses the whole word", () => {
  expect(cardChange({ closed: true })).toEqual({ closed: true });
  expect(cardChange({ closed: false, about: " again " })).toEqual({ closed: false, about: "again" });
  for (const closed of [1, "true", null, Date.now()]) expect(cardChange({ name: "polis", closed })).toBeUndefined();
});

test("a word for the city's card takes listed only as a boolean; anything else refuses the whole word", () => {
  expect(cardChange({ listed: false })).toEqual({ listed: false });
  expect(cardChange({ listed: true, name: " polis " })).toEqual({ listed: true, name: "polis" });
  for (const listed of ["false", 0, null]) expect(cardChange({ name: "polis", listed })).toBeUndefined();
});

test("a word for the city's card takes a tagline of at most 60 characters, trimmed; empty removes it (zumind 0180)", () => {
  expect(cardChange({ tagline: "  A lasting hub  " })).toEqual({ tagline: "A lasting hub" });
  expect(cardChange({ tagline: "" })).toEqual({ tagline: "" });
  expect(cardChange({ tagline: "城".repeat(60) })).toEqual({ tagline: "城".repeat(60) });
  for (const tagline of ["城".repeat(61), 3, null]) expect(cardChange({ name: "polis", tagline })).toBeUndefined();
});

test("future-dated governance and invitation records do not take effect in CitiesService until at - HOLD_BACK_MS", async () => {
  let now = 1_794_528_000_000;
  const localDir = mkdtempSync(join(tmpdir(), "pol-cities-holdback-"));
  const ctx = new Context();
  class TimedRecords extends Service {
    readonly storage: Storage;
    constructor(c: Context) {
      super(c, "records");
      this.storage = new Storage(localDir, { now: () => now });
    }
  }
  await ctx.plugin(TimedRecords);
  await ctx.plugin(CitiesService);
  try {
    const s = ctx.get("records")?.storage as Storage;
    const cities = ctx.get("cities") as CitiesService;

    const anaJoinBody = { who: ANA, kind: "resident", ok: true };
    const anaJoin = await role(ANA, anaJoinBody, [], now);
    s.person(ANA).put(recordCid(anaJoin), encode(anaJoin), anaJoin);
    s.person(ANA).putBody(bodyCid(anaJoinBody), encode(anaJoinBody));

    const anaAdmit = await role(CITY, anaJoinBody, [recordCid(anaJoin)], now + 1);
    s.person(CITY).put(recordCid(anaAdmit), encode(anaAdmit), anaAdmit);
    s.person(CITY).putBody(bodyCid(anaJoinBody), encode(anaJoinBody));

    const inviterGrant = { who: ANA, kind: "inviter", ok: true };
    const granted = await role(CITY, inviterGrant, [recordCid(anaAdmit)], now + 2);
    s.person(CITY).put(recordCid(granted), encode(granted), granted);
    s.person(CITY).putBody(bodyCid(inviterGrant), encode(inviterGrant));

    const futureAt = now + 10 * 60_000;
    const secret = utf8("invite-secret-token");
    const inviteBody = { hash: sha256(secret) };
    const invite = await signRecord({ by: ANA, to: CITY, type: INVITE_TYPE, key: "inv1", at: futureAt, body: bodyCid(inviteBody) }, signer);
    s.person(ANA).put(recordCid(invite), encode(invite), invite);
    s.person(ANA).putBody(bodyCid(inviteBody), encode(inviteBody));

    const joinBody = { who: BEN, kind: "resident", ok: true, code: secret };
    const benJoin = await role(BEN, joinBody, [recordCid(granted), recordCid(invite)], futureAt + 1);
    s.person(BEN).put(recordCid(benJoin), encode(benJoin), benJoin);
    s.person(BEN).putBody(bodyCid(joinBody), encode(joinBody));

    expect(cities.invitations(CITY)).toEqual([]);
    expect(cities.state(CITY).residents.has(BEN)).toBe(false);

    now = futureAt + 1 - HOLD_BACK_MS - 1;
    expect(cities.invitations(CITY)).toHaveLength(1);
    expect(cities.state(CITY).residents.has(BEN)).toBe(false);

    now = futureAt + 1 - HOLD_BACK_MS;
    expect(cities.invitations(CITY)).toHaveLength(1);
    expect(cities.state(CITY).residents.has(BEN)).toBe(true);
  } finally {
    ctx.get("records")?.storage.close();
    await ctx.fiber.dispose();
    rmSync(localDir, { recursive: true, force: true });
  }
});
