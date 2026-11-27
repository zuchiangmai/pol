// What keeps the device's store from holding the page and the disk without end (records.ts): signatures checked in
// a pool of workers under the same rules, bodies held in memory up to a number, sets let go when nobody reads them,
// public copies of cities left long ago let go, and a word for the page when unsent work may be lost.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode, ResolveError, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import {
  KeyService,
  MemoryDb,
  preCheck,
  RecordClient,
  type RecordDb,
  sweepIdle,
  type VerifyResponse,
  type VerifyWorkerLike,
} from "../src/index.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { fakeLocks } from "./opfs-world.ts";
import { ALICE, alice, BOB, bob, CITY, city, type Made, make, STORE, T } from "./rig.ts";

const NOTE = "pol/note";
const DAY = 86_400_000;
const CAROL = "did:zu:carolcarolcarolcarolcaro";
const arrivals = (recs: readonly Made[]) => recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A worker of the verification pool, in this process: what verify.worker.ts does, after a turn. */
function fakeVerifiers(): { make: () => VerifyWorkerLike; checked: () => number; failNext: () => void } {
  let checked = 0;
  let fail = false;
  return {
    checked: () => checked,
    failNext: () => {
      fail = true;
    },
    make: () => {
      const like: VerifyWorkerLike = {
        onmessage: null,
        onerror: null,
        terminate() {},
        postMessage(msg) {
          if (fail) {
            fail = false;
            setTimeout(() => like.onerror?.({ message: "the worker failed" } as ErrorEvent), 0);
            return;
          }
          void (async () => {
            const verdicts: (string | null)[] = [];
            for (const bytes of msg.headers) verdicts.push((await preCheck(decode(bytes), msg.dev)) ?? null);
            checked += msg.headers.length;
            const data: VerifyResponse = { id: msg.id, verdicts };
            like.onmessage?.({ data } as MessageEvent<VerifyResponse>);
          })();
        },
      };
      return like;
    },
  };
}

interface StoreOptions {
  readonly verifiers?: () => VerifyWorkerLike;
  readonly verifyWorkers?: number;
  readonly bodiesHeld?: number;
  readonly idleSetDays?: number;
}

/** A store on `db`, with the person signed in; Carol's keys cannot be read. */
async function storeOn(db: RecordDb, options: StoreOptions = {}): Promise<Context> {
  const ctx = new Context();
  ctx.on("store/is-key", async (by: string) => {
    if (by === CAROL) throw new ResolveError("unavailable", "the directory cannot be reached");
    return true;
  });
  ctx.on("store/db", () => db);
  if (options.verifiers) {
    const made = options.verifiers;
    ctx.on("store/verifier", () => made);
  }
  await ctx.plugin(KeyService, { sensitive: [] });
  await ctx.plugin(RecordClient, {
    ...STORE,
    ...(options.verifyWorkers === undefined ? {} : { verifyWorkers: options.verifyWorkers }),
    ...(options.bodiesHeld === undefined ? {} : { bodiesHeld: options.bodiesHeld }),
    ...(options.idleSetDays === undefined ? {} : { idleSetDays: options.idleSetDays }),
  });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.store.ready();
  return ctx;
}

test("records checked in the worker pool are kept or refused as when checked on the page's thread", async () => {
  const good: Made[] = [];
  for (let i = 0; i < 12; i++) good.push(await make(bob, { by: BOB, type: NOTE, key: `n${i}`, at: T + 10 + i, to: CITY }, { i }));
  const first = good[0] as Made;
  // A signature that does not verify.
  const forged = { ...good[1], header: { ...(good[1] as Made).header, key: "forged" } } as Made;
  // A record dated before the one it follows, which came earlier in the batch.
  const early = await make(bob, { by: BOB, type: NOTE, key: "n0", at: T, to: CITY, prev: [recordCid(first.header)] }, { early: true });
  // A signer whose keys cannot be read now.
  const later = await make(city, { by: CAROL, type: NOTE, key: "c", at: T + 50, to: CITY }, { c: true });
  const batch = arrivals([...good, forged, early, later]);

  const verifiers = fakeVerifiers();
  const pooled = await storeOn(new MemoryDb(), { verifiers: verifiers.make, verifyWorkers: 3 });
  const inline = await storeOn(new MemoryDb(), { verifyWorkers: 0 });
  const expected = [...good.map(() => "kept"), "bad", "bad", "later"];
  expect(await pooled.store.acceptAll(batch)).toEqual(expected);
  expect(await inline.store.acceptAll(batch)).toEqual(expected);
  expect(verifiers.checked()).toBe(batch.length);

  // A worker that fails mid-batch: its part is checked on the page's thread, with the same answers.
  const again = await storeOn(new MemoryDb(), { verifiers: verifiers.make, verifyWorkers: 3 });
  verifiers.failNext();
  expect(await again.store.acceptAll(batch)).toEqual(expected);
  for (const ctx of [pooled, inline, again]) await ctx.fiber.dispose();
});

test("bodies beyond bodiesHeld are let go from memory and read again: every answer still carries its bodies", async () => {
  const db = new MemoryDb();
  const ctx = await storeOn(db, { bodiesHeld: 16 });
  const given: Made[] = [];
  for (let i = 0; i < 120; i++)
    given.push(await make(bob, { by: BOB, type: NOTE, key: `b${i}`, at: T + i, to: CITY }, { text: `body ${i}` }));
  await ctx.store.acceptAll(arrivals(given));
  for (let round = 0; round < 2; round++) {
    const held = await ctx.store.localQuery({ to: CITY, type: NOTE });
    expect(held).toHaveLength(120);
    expect(held.every((r) => r.body?.text === `body ${r.header.key.slice(1)}`)).toBe(true);
    const many = await ctx.store.localQueryAll([
      { to: CITY, type: NOTE, limit: 50 },
      { by: BOB, type: NOTE, key: "b3" },
    ]);
    expect(many.flat().every((r) => r.body !== undefined)).toBe(true);
  }
  await ctx.fiber.dispose();
});

test("a set no query read for idleSetDays is no longer kept, nor the records only it held; the person's own and unsent stay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-idle-"));
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    const path = join(dir, "device.sqlite");
    const first = await storeOn(new SqliteRecordDb(path), { idleSetDays: 30 });
    const theirs = await make(bob, { by: BOB, type: NOTE, key: "theirs", at: T + 1, to: CITY }, { text: "bob" });
    const kept = await make(bob, { by: BOB, type: "pol/card", key: "card", at: T + 2, to: CITY }, { text: "card" });
    await first.store.acceptAll(arrivals([theirs, kept]));
    await first.intercept("keys", { types: [NOTE] }).store.write({ type: NOTE, key: "mine", to: CITY, at: T + 3, body: { text: "mine" } });
    await first.store.markSynced({ id: "notes", to: CITY, type: NOTE, syncedAt: T });
    await first.store.markSynced({ id: "cards", to: CITY, type: "pol/card", syncedAt: T });
    expect(first.store.sets().map((s) => [s.id, s.usedAt])).toEqual([
      ["notes", T],
      ["cards", T],
    ]);
    await first.fiber.dispose();

    // Twenty days on, only the cards are read.
    vi.setSystemTime(T + 20 * DAY);
    const second = await storeOn(new SqliteRecordDb(path), { idleSetDays: 30 });
    await second.store.query({ to: CITY, type: "pol/card" });
    await second.fiber.dispose();

    // Thirty-five days on: the notes were not read for thirty-five days, the cards for fifteen.
    vi.setSystemTime(T + 35 * DAY);
    const third = await storeOn(new SqliteRecordDb(path), { idleSetDays: 30 });
    expect(third.store.sets().map((s) => s.id)).toEqual(["cards"]);
    await vi.waitFor(async () => {
      const notes = await third.store.localQuery({ to: CITY, type: NOTE });
      expect(notes.map((r) => [r.header.key, r.pending ?? false])).toEqual([["mine", true]]);
    });
    expect((await third.store.localQuery({ to: CITY, type: "pol/card" })).map((r) => r.header.key)).toEqual(["card"]);
    await third.fiber.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the store says when unsent work may be lost: something waits for the host, and the browser does not keep the storage", async () => {
  let persisted = false;
  vi.stubGlobal("navigator", { ...navigator, storage: { persisted: async () => persisted } });
  const ctx = await storeOn(new MemoryDb());
  expect(await ctx.store.keeping()).toMatchObject({ persisted: false, unsentRecords: 0, atRisk: false });
  await ctx.intercept("keys", { types: [NOTE] }).store.write({ type: NOTE, key: "offline", to: CITY, at: T, body: { text: "unsent" } });
  expect(await ctx.store.keeping()).toMatchObject({ persisted: false, unsentRecords: 1, atRisk: true });
  persisted = true;
  expect(await ctx.store.keeping()).toMatchObject({ persisted: true, unsentRecords: 1, atRisk: false });
  await ctx.fiber.dispose();
});

test("public copies of cities not opened for their days go, unless a page holds them open; nothing else does", async () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const now = T + 100 * DAY;
  kept.set(
    "pol.kept",
    JSON.stringify({
      "pol-records:pub:old": T,
      "pol-records:pub:open": T,
      "pol-records:pub:recent": now - DAY,
      "pol-records:pub:own": T,
      "pol-files:pub:old": T,
    }),
  );
  const locks = fakeLocks();
  void locks.request("pol-idb:pol-records:pub:open", {}, () => new Promise<void>((release) => setTimeout(release, 50)));
  const dropped: string[] = [];
  const gone = await sweepIdle({
    storage,
    locks,
    family: "pol-records:pub:",
    own: "pol-records:pub:own",
    days: 30,
    now,
    held: (name) => [`pol-opfs-lock:${name}`, `pol-idb:${name}`],
    drop: async (name) => {
      dropped.push(name);
      return true;
    },
  });
  expect(gone).toEqual(["pol-records:pub:old"]);
  expect(dropped).toEqual(["pol-records:pub:old"]);
  expect(Object.keys(JSON.parse(kept.get("pol.kept") ?? "{}")).sort()).toEqual([
    "pol-files:pub:old",
    "pol-records:pub:open",
    "pol-records:pub:own",
    "pol-records:pub:recent",
  ]);
});
