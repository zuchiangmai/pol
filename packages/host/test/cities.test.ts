// The city chain as the host keeps it (specs/city.md "The Chain"): records
// delivered through deliver(), checked on the records/check event in the same
// step as keeping them, and the state worked out from what was kept.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyCid, type Cid, type Header, ROLE_TYPE, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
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

test("a word for the city's card takes listed only as a boolean; anything else refuses the whole word", () => {
  expect(cardChange({ listed: false })).toEqual({ listed: false });
  expect(cardChange({ listed: true, name: " polis " })).toEqual({ listed: true, name: "polis" });
  for (const listed of ["false", 0, null]) expect(cardChange({ name: "polis", listed })).toBeUndefined();
});
