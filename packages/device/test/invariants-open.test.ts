import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cid, DRISL, encode, fromHex, type Header, recordCid, type Signer } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, it } from "vitest";
import { KeyService, LinkService, type RecordClient, RecordClient as Records, reconcile, selfKey } from "../src/index.ts";
import { openNodeRecordDb } from "../src/node-storage.ts";
import { ALICE, alice, BOB, bob, CITY, LINK, type Made, make, type Rig, rig, STORE, T } from "./rig.ts";

const rigs: Rig[] = [];
const contexts: Context[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const r of rigs.splice(0)) await r.stop();
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function memoryDevice(): Promise<RecordClient> {
  const r = await rig({ storeOnly: true });
  rigs.push(r);
  return r.device.store;
}

const SIGNERS: Readonly<Record<string, Signer>> = { [ALICE]: alice, [BOB]: bob };

async function sqliteDevice(): Promise<RecordClient> {
  const dir = mkdtempSync(join(tmpdir(), "pol-device-open-"));
  dirs.push(dir);
  const db = openNodeRecordDb(join(dir, "records.db"));
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => SIGNERS[by]?.pub === pub);
  ctx.on("store/db", () => db);
  ctx.on("link/fetch", () => Promise.reject(new TypeError("offline")));
  await ctx.use(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")) });
  await ctx.use(LinkService, LINK);
  await ctx.use(Records, STORE);
  return ctx.store;
}

async function chain(type: string, bodies: readonly ({ readonly [k: string]: number } | null)[]): Promise<Made[]> {
  const out: Made[] = [];
  let prev: Header | undefined;
  for (const [i, body] of bodies.entries()) {
    const made = await make(alice, { by: ALICE, to: CITY, type, key: "k", at: T + i, prev: prev ? [recordCid(prev)] : [] }, body);
    out.push(made);
    prev = made.header;
  }
  return out;
}

const arrival = (m: Made, withBody = true) => (m.body && withBody ? { header: m.header, body: m.body } : { header: m.header });

async function servedBodies(store: RecordClient): Promise<string[]> {
  return (await store.query({ by: ALICE, all: true })).filter((h) => h.body !== undefined).map((h) => h.cid.toString());
}

describe("invariants that do not hold yet: each test passes while its counterexample stands and fails once it is fixed", () => {
  it.fails("a removal discards the body of every version it follows also when the version between them arrives after the removal", async () => {
    const [v1, v2, rm] = (await chain("ev/event", [{ val: 1 }, { val: 2 }, null])) as [Made, Made, Made];
    const store = await memoryDevice();
    for (const m of [v1, rm, v2]) await store.acceptAll([arrival(m)]);
    expect(await servedBodies(store)).toEqual([]);
  });

  it.fails("a removal discards a body that two versions it follows share when they arrive one by one, as the paged store does", async () => {
    const [v1, v2, rm] = (await chain("ev/event", [{ val: 0 }, { val: 0 }, null])) as [Made, Made, Made];
    const store = await memoryDevice();
    for (const m of [v1, v2, rm]) await store.acceptAll([arrival(m)]);
    expect(await servedBodies(store)).toEqual([]);
  });

  it.fails("on a path that prunes, the body of a version two steps behind the current one is discarded also when the version between them arrives last", async () => {
    const [r0, r1, r2, r3] = (await chain("app/listing", [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }])) as [Made, Made, Made, Made];
    const store = await memoryDevice();
    for (const m of [r0, r1, r3, r2]) await store.acceptAll([arrival(m)]);
    expect(await servedBodies(store)).toEqual([r3.id, r2.id]);
  });

  it.fails("on a path that prunes, a SQLite device discards a replaced body when the newest version arrives before its body, as the in-memory device does", async () => {
    const [r0, r1, r2] = (await chain("app/listing", [{ n: 0 }, { n: 1 }, { n: 2 }])) as [Made, Made, Made];
    const store = await sqliteDevice();
    for (const m of [r0, r1]) await store.acceptAll([arrival(m)]);
    await store.acceptAll([arrival(r2, false)]);
    await store.keepBodies([arrival(r2)]);
    expect(await servedBodies(store)).toEqual([r2.id, r1.id]);
  });

  it.fails("reconcile drops a bridged service the host no longer lists whatever its name", () => {
    const spec = Cid.of(DRISL, encode({ any: 1 }));
    expect(reconcile(new Map([["constructor", spec]]), {}).drop).toEqual(["constructor"]);
  });
});
