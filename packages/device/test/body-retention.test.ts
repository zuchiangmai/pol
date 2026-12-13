import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromHex, type Header, recordCid, type Signer } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, it } from "vitest";
import { KeyService, LinkService, type RecordClient, RecordClient as Records, selfKey } from "../src/index.ts";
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

describe.each([
  ["memory", memoryDevice],
  ["SQLite", sqliteDevice],
] as const)("%s body retention", (_name, open) => {
  it("discards every ancestor when the missing version arrives after the removal", async () => {
    const [v1, v2, rm] = (await chain("ev/event", [{ val: 1 }, { val: 2 }, null])) as [Made, Made, Made];
    const store = await open();
    for (const m of [v1, rm, v2]) await store.acceptAll([arrival(m)]);
    expect(await servedBodies(store)).toEqual([]);
  });

  it("discards a body shared by two removed versions delivered separately", async () => {
    const [v1, v2, rm] = (await chain("ev/event", [{ val: 0 }, { val: 0 }, null])) as [Made, Made, Made];
    const store = await open();
    for (const m of [v1, v2, rm]) await store.acceptAll([arrival(m)]);
    expect(await servedBodies(store)).toEqual([]);
  });

  it("keeps just the latest version and its parent on a pruned path when the parent arrives last", async () => {
    const [r0, r1, r2, r3] = (await chain("app/listing", [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }])) as [Made, Made, Made, Made];
    const store = await open();
    for (const m of [r0, r1, r3, r2]) await store.acceptAll([arrival(m)]);
    expect(await servedBodies(store)).toEqual([r3.id, r2.id]);
  });

  it("prunes when the latest version arrives before its body", async () => {
    const [r0, r1, r2] = (await chain("app/listing", [{ n: 0 }, { n: 1 }, { n: 2 }])) as [Made, Made, Made];
    const store = await open();
    for (const m of [r0, r1]) await store.acceptAll([arrival(m)]);
    await store.acceptAll([arrival(r2, false)]);
    await store.keepBodies([arrival(r2)]);
    expect(await servedBodies(store)).toEqual([r2.id, r1.id]);
  });

  it("keeps both direct parents of a merge and prunes their ancestors", async () => {
    const [first, left] = (await chain("app/listing", [{ n: 0 }, { n: 1 }])) as [Made, Made];
    const path = { by: ALICE, to: CITY, type: "app/listing", key: "k" };
    const right = await make(alice, { ...path, at: T + 2, prev: [recordCid(first.header)] }, { n: 2 });
    const prev = [recordCid(left.header), recordCid(right.header)].sort((a, b) => a.compare(b));
    const merge = await make(alice, { ...path, at: T + 3, prev }, { n: 3 });
    const store = await open();
    for (const entry of [first, merge, left, right]) await store.acceptAll([arrival(entry)]);
    expect(await servedBodies(store)).toEqual([merge.id, right.id, left.id]);
  });

  it("does not restore obsolete bodies on late delivery and leaves concurrent edits intact", async () => {
    const [v1, v2, rm] = (await chain("ev/event", [{ val: 1 }, { val: 2 }, null])) as [Made, Made, Made];
    const other = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k", at: T + 3 }, { val: 3 });
    const store = await open();
    await store.acceptAll([arrival(v1), arrival(other), arrival(rm)]);
    await store.acceptAll([arrival(v2, false)]);
    expect(await servedBodies(store)).toEqual([other.id]);
    await store.keepBodies([arrival(v1), arrival(v2)]);
    expect(await servedBodies(store)).toEqual([other.id]);
    expect(await store.query({ by: ALICE, all: true })).toHaveLength(4);
  });

  it("drops a body only after every path that names it has lost its last live reference", async () => {
    const [v1, rm] = (await chain("ev/event", [{ val: 1 }, null])) as [Made, Made];
    const path = { by: ALICE, to: CITY, type: "ev/event", key: "other" };
    const other = await make(alice, { ...path, at: T + 2 }, { val: 1 });
    const last = await make(alice, { ...path, at: T + 3, prev: [recordCid(other.header)] }, null);
    const store = await open();
    await store.acceptAll([arrival(v1), arrival(other)]);
    await store.acceptAll([arrival(rm)]);
    expect(await store.hasBody(other.id)).toBe(true);
    await store.acceptAll([arrival(last)]);
    expect(await servedBodies(store)).toEqual([]);
  });
});
