// A measurement, not a test: a fresh device reads a city set of N records from a real host handler in the same
// process (zumind 整理 2026-11-27 百城十万人, 设备/firstread.ts). It prints the time to the first page, the time to the
// whole set, the requests, and the JS heap the device still holds once the set is read.
//
//   node --expose-gc packages/device/test/measure-firstread.ts [N] [sqlite|memory] [workers]
//
// `sqlite`: the paged store (SqliteRecordDb, as OPFS SQLite in a browser). `memory`: the store that holds what it read
// in memory (as IndexedDB in a browser), over a SQLite file so that the database's own rows are not on the heap.
// `workers`: signatures are checked in Node worker threads (verify-node-worker.ts), as in a browser's workers.
// POL_BENCH_HOST=<dir> keeps the host's storage for N there and copies it, instead of signing and delivering again.

import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createHandler, deliver, type HandlerOptions, LiveBus, Storage, staticKeys } from "@pol/host";
import { bodyCid, decode, encode, type ValueMap, verifyRecord } from "@pol/zu";
import { Context } from "cordis";
import {
  KeyService,
  LinkService,
  ProjectionService,
  RecordClient,
  type RecordDb,
  SyncService,
  type VerifyWorkerLike,
} from "../src/index.ts";
import type { Slice, StoredBatch, StoredRecord, StoredSet } from "../src/record-db.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { ALICE, alice, BOB, bob, CITY, city, LINK, type Made, make, STORE, SYNC, T } from "./rig.ts";

const N = Number(process.argv[2] ?? 2_000);
const KIND = process.argv[3] ?? "sqlite";
const WORKERS = process.argv[4] === "workers";
const KEPT = process.env.POL_BENCH_HOST;
const KEYS: Record<string, string[]> = { [ALICE]: [alice.pub], [BOB]: [bob.pub], [CITY]: [city.pub] };
const SIGNERS = [
  [alice, ALICE],
  [bob, BOB],
  [city, CITY],
] as const;

/** The store's non-paged path over SQLite: what IndexedDB answers, with the rows kept off the JS heap. */
class Unpaged implements RecordDb {
  private readonly inner: SqliteRecordDb;
  constructor(inner: SqliteRecordDb) {
    this.inner = inner;
  }
  async open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }> {
    const { sets, waiting } = await this.inner.open();
    return { ids: (await this.inner.slices([{}])).map((r) => r.cid), sets, waiting };
  }
  slices(parts: readonly Slice[]): Promise<StoredRecord[]> {
    return this.inner.slices(parts);
  }
  since(by: string, at: number): Promise<StoredRecord[]> {
    return this.inner.since(by, at);
  }
  records(cids: readonly string[]): Promise<StoredRecord[]> {
    return this.inner.records(cids);
  }
  naming(bodies: readonly string[]): Promise<Map<string, string[]>> {
    return this.inner.naming(bodies);
  }
  putRecord(record: StoredRecord): Promise<void> {
    return this.inner.putRecord(record);
  }
  putAll(batch: StoredBatch): Promise<void> {
    return this.inner.putAll(batch);
  }
  deleteRecord(cid: string): Promise<void> {
    return this.inner.deleteRecord(cid);
  }
  record(cid: string): Promise<StoredRecord | undefined> {
    return this.inner.record(cid);
  }
  putBody(cid: string, bytes: Uint8Array): Promise<void> {
    return this.inner.putBody(cid, bytes);
  }
  body(cid: string): Promise<Uint8Array | undefined> {
    return this.inner.body(cid);
  }
  getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>> {
    return this.inner.getBodies(cids);
  }
  bodiesHeld(cids: readonly string[]): Promise<Set<string>> {
    return this.inner.bodiesHeld(cids);
  }
  deleteBody(cid: string): Promise<void> {
    return this.inner.deleteBody(cid);
  }
  putSet(set: StoredSet): Promise<void> {
    return this.inner.putSet(set);
  }
  deleteSet(id: string): Promise<void> {
    return this.inner.deleteSet(id);
  }
  watch(): () => void {
    return () => {};
  }
  close(): void {
    this.inner.close();
  }
}

const gc = (): void => (globalThis as { gc?: () => void }).gc?.();
const heapMB = (): number => {
  gc();
  return Math.round(process.memoryUsage().heapUsed / 1e5) / 10;
};

const root = mkdtempSync(join(tmpdir(), "pol-bench-"));
const reuse = KEPT !== undefined && existsSync(join(KEPT, "ready"));
if (reuse) cpSync(KEPT, root, { recursive: true });
const storage = new Storage(root);
const opts: HandlerOptions = { storage, keys: staticKeys(KEYS), live: new LiveBus(), liveHeartbeatMs: 5_000 };
const handler = createHandler(opts);

let t = performance.now();
let recs: Made[] = [];
for (let i = 0; i < (reuse ? 500 : N); i++) {
  const [signer, did] = SIGNERS[i % 3] as (typeof SIGNERS)[number];
  const type = i % 5 === 0 ? "ev/event" : "ev/join";
  const body = { text: `record ${i} with some body text to look like an event`, ref: `e${i % 100}` };
  recs.push(await make(signer, { by: did, to: CITY, type, key: `e${i}`, at: T + i }, body));
}
const makeMs = performance.now() - t;
t = performance.now();
for (let i = 0; i < (reuse ? 0 : N); i += 100) {
  const part = recs.slice(i, i + 100);
  const blocks: Record<string, ValueMap> = {};
  for (const m of part) if (m.body) blocks[bodyCid(m.body).toString()] = m.body;
  await deliver(opts, decode(encode({ recs: part.map((m) => m.header), blocks })));
}
const hostMs = performance.now() - t;
if (KEPT !== undefined && !reuse) {
  storage.close();
  cpSync(root, KEPT, { recursive: true });
  writeFileSync(join(KEPT, "ready"), "");
  console.error(`kept the host's storage in ${KEPT}: run again`);
  process.exit(0);
}
t = performance.now();
for (const m of recs.slice(0, 500)) {
  await verifyRecord(m.header, { isKeyOf: async (by, pub) => (KEYS[by] ?? []).includes(pub), dev: false });
}
const verifyMs = (performance.now() - t) / 500;
recs = [];
const heapBefore = heapMB();

const calls: Record<string, number> = {};
const device = new Context();
device.on("link/fetch", (request: Request) => {
  const url = new URL(request.url);
  const call = `${request.method} ${url.pathname.replace("/.well-known/", "").split("/")[0]}`;
  calls[call] = (calls[call] ?? 0) + 1;
  return handler(request);
});
device.on("store/is-key", async (by: string, pub: string) => (KEYS[by] ?? []).includes(pub));
/** A verification worker on Node's worker threads, as the pool would have a browser's. */
let checkedOffThread = 0;
const nodeWorker = (): VerifyWorkerLike => {
  const thread = new Worker(new URL("./verify-node-worker.ts", import.meta.url));
  const like: VerifyWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message) => {
      checkedOffThread += message.headers.length;
      thread.postMessage(message);
    },
    terminate: () => void thread.terminate(),
  };
  thread.on("message", (data) => like.onmessage?.({ data } as MessageEvent));
  thread.on("error", (err) => like.onerror?.({ message: err.message } as ErrorEvent));
  thread.unref();
  return like;
};
if (WORKERS) device.on("store/verifier", () => nodeWorker);
const sqlite = new SqliteRecordDb(join(root, "device.sqlite"));
const db: RecordDb = KIND === "sqlite" ? sqlite : new Unpaged(sqlite);
device.on("store/db", () => db);
await device.plugin(KeyService, { sensitive: [] });
await device.plugin(LinkService, { ...LINK, deadlineMs: 60_000 });
await device.plugin(RecordClient, STORE);
await device.plugin(ProjectionService);
await device.plugin(SyncService, { ...SYNC, page: 100, tickMs: 5_000, firstReadMs: 60_000, live: false });
let batches = 0;
device.on("store/batch", () => {
  batches++;
});
// The main thread's longest stall while the set is read: a timer that should fire every 10 ms.
let stallMs = 0;
let last = performance.now();
const beat = setInterval(() => {
  const now = performance.now();
  stallMs = Math.max(stallMs, now - last - 10);
  last = now;
}, 10);
const SET = { to: CITY, type: "ev/*" };
t = performance.now();
const first = await device.store.query(SET);
const firstPageMs = performance.now() - t;
for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  if (!device.sync.status().syncing) break;
}
const allMs = performance.now() - t;
clearInterval(beat);
const heapRead = heapMB();
t = performance.now();
const all = await device.store.localQuery(SET);
const localMs = performance.now() - t;
const heapQueried = heapMB();
console.log(
  JSON.stringify({
    N,
    KIND,
    workers: WORKERS,
    checkedOffThread,
    makeMs: Math.round(makeMs),
    hostMs: Math.round(hostMs),
    verifyMsPerRecord: Number(verifyMs.toFixed(3)),
    firstPageMs: Math.round(firstPageMs),
    firstPageCount: first.length,
    allMs: Math.round(allMs),
    msPerRecord: Number((allMs / N).toFixed(2)),
    longestStallMs: Math.round(stallMs),
    held: all.length,
    localQueryMs: Math.round(localMs),
    batches,
    calls,
    heapBeforeMB: heapBefore,
    heapHeldAfterReadMB: Number((heapRead - heapBefore).toFixed(1)),
    heapHeldAfterQueryMB: Number((heapQueried - heapBefore).toFixed(1)),
  }),
);
await device.fiber.dispose();
storage.close();
rmSync(root, { recursive: true, force: true });
process.exit(0);
