// A measurement, not a test: how many requests the did:zu directory gets when a fresh device takes in a circle
// signed by N people, and when the page is opened again and M of them have written since: at once, and once what
// the device read is older than the resolver's ttlMs. Last, the directory is down and M others have written. Records
// come in pages of 100, as the sync's pages do. The directory is the in-memory one (packages/devdir); the device
// keeps its records and its DID answers (did-cache.ts) in a stand-in for IndexedDB.
//
//   node packages/device/test/measure-did.ts [N] [M]

import { MemoryDirectory } from "@pol/devdir";
import {
  bodyCid,
  createGenesis,
  type Header,
  type KeptDid,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import { IndexedDidStore } from "../src/did-cache.ts";
import { RecordClient } from "../src/index.ts";
import { FakeIndexedDb, FakeKeyRange } from "./fake-idb.ts";

const N = Number(process.argv[2] ?? 2_000);
const M = Number(process.argv[3] ?? 200);
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const DIRECTORY = "http://directory.test";
const T = Date.now() - 86_400_000;

const directory = new MemoryDirectory(() => T - 3_600_000);
const people: { did: string; signer: Signer }[] = [];
for (let i = 0; i < N; i++) {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  const why = directory.submit(did, op);
  if (why) throw new Error(why);
  people.push({ did, signer });
}

const asked = { audit: 0, last: 0, other: 0, bytes: 0 };
let down = false;
const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (!url.startsWith(DIRECTORY)) throw new TypeError(`no network in this measurement: ${url}`);
  if (down) {
    asked.other += 1;
    throw new TypeError("fetch failed");
  }
  if (url.endsWith("/log/audit")) asked.audit += 1;
  else if (url.endsWith("/log/last")) asked.last += 1;
  else asked.other += 1;
  const res = await directory.handler(new Request(url, init));
  const text = await res.text();
  asked.bytes += text.length;
  return new Response(text, { status: res.status, headers: res.headers });
};
Object.assign(globalThis, { fetch: answer, indexedDB: new FakeIndexedDb(), IDBKeyRange: FakeKeyRange });

async function record(p: { did: string; signer: Signer }, key: string, at: number): Promise<{ header: Header; body: ValueMap }> {
  const body = { text: `${p.did} ${key}` };
  const header = await signRecord({ by: p.did, to: CITY, type: "ev/join", key, at, body: bodyCid(body) }, p.signer);
  return { header, body };
}

async function device(): Promise<Context> {
  const ctx = new Context();
  await ctx.plugin(RecordClient, { directory: DIRECTORY, dev: false, keep: "indexeddb", name: "measure" });
  await ctx.store.ready();
  return ctx;
}

async function take(ctx: Context, arrivals: { header: Header; body: ValueMap }[]): Promise<{ kept: number; ms: number }> {
  const started = performance.now();
  let kept = 0;
  for (let i = 0; i < arrivals.length; i += 100) {
    for (const taken of await ctx.store.acceptAll(arrivals.slice(i, i + 100))) if (taken === "kept") kept += 1;
  }
  return { kept, ms: Math.round(performance.now() - started) };
}

function line(label: string, r: { kept: number; ms: number }): void {
  console.log(
    `${label}: kept ${r.kept}, directory asked ${asked.audit + asked.last + asked.other} times ` +
      `(${asked.audit} log/audit, ${asked.last} log/last, ${asked.other} other), ${Math.round(asked.bytes / 1024)} KiB, ${r.ms} ms`,
  );
  Object.assign(asked, { audit: 0, last: 0, other: 0, bytes: 0 });
}

const first = await Promise.all(people.map((p, i) => record(p, "first", T + i)));
const a = await device();
line(`fresh device, ${N} signers`, await take(a, first));
await a.fiber.dispose();

const later = await Promise.all(people.slice(0, M).map((p, i) => record(p, "later", T + N + i)));
const b = await device();
line(`page opened again, ${M} of them wrote since`, await take(b, later));
await b.fiber.dispose();

/** What the device kept is made `ms` older, as if the page had been closed that long. */
async function age(ms: number): Promise<void> {
  const kept = new IndexedDidStore();
  for (const p of people) {
    const row = (await kept.get(p.did)) as KeptDid | undefined;
    if (row) await kept.put({ ...row, fetchedAt: row.fetchedAt - ms });
  }
  kept.close();
}
await age(40 * 60_000);
const later2 = await Promise.all(people.slice(0, M).map((p, i) => record(p, "later2", T + N + M + i)));
const b2 = await device();
line(`page opened again 40 minutes later, ${M} of them wrote since`, await take(b2, later2));
await b2.fiber.dispose();
await age(40 * 60_000);

down = true;
const offline = await Promise.all(people.slice(M, 2 * M).map((p, i) => record(p, "offline", T + N + 2 * M + i)));
const c = await device();
line(`page opened again, directory down, ${M} others wrote since`, await take(c, offline));
await c.fiber.dispose();
