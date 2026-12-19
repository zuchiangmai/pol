import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, DiffSets, deliver, LiveBus, Storage, staticKeys } from "@pol/host";
import { bodyCid, type Cid, decode, encode, fromHex, recordCid, signRecord, utf8, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { KeyService, LinkService, MemoryDb, RecordClient, SEALED_TYPE, SyncService, type SyncSet, selfKey } from "../src/index.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { alice, city, LINK, type Made, make, rig, STORE, SYNC } from "./rig.ts";

const ALICE_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ORIGIN = LINK.origin;
const T0 = 1_794_528_000_000;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function bootDeviceAgainst(options: {
  fetchFn: (req: Request) => Promise<Response>;
  sqlitePath?: string;
}): Promise<{ root: Context; sealer: Context; sqlite?: SqliteRecordDb; pub: string }> {
  let sealer!: Context;
  const db = options.sqlitePath ? new SqliteRecordDb(options.sqlitePath) : new MemoryDb();
  const device = new Context();
  device.on("link/fetch", (request) => options.fetchFn(request));
  device.on("store/db", () => db);
  await device.use(KeyService, { sensitive: [] });
  const { secretKeySigner } = await import("@pol/zu");
  const signer = secretKeySigner(ALICE_SEED);
  device.on("store/is-key", async (by, pub) => by === ALICE && pub === signer.pub);
  device.keys.load({ did: ALICE, signer, self: selfKey(ALICE_SEED) });
  await device.use(LinkService, LINK);
  await device.use(RecordClient, STORE);
  await device.use(SyncService, { ...SYNC, live: false });
  await device.intercept("keys", { types: [SEALED_TYPE, "app/listing"] }).use({
    name: "test-sealer",
    inject: ["store", "keys"],
    apply(ctx: Context) {
      sealer = ctx;
    },
  });
  cleanups.push(async () => {
    await device.fiber.dispose();
    db.close();
  });
  return {
    root: device,
    sealer,
    pub: signer.pub,
    ...(db instanceof SqliteRecordDb ? { sqlite: db } : {}),
  };
}

async function firstSync(device: Context, set: SyncSet): Promise<void> {
  await device.store.want(set);
  await vi.waitFor(() => expect(device.sync.status()).toMatchObject({ syncing: false, syncedAt: expect.any(Number) }));
}

describe("device superseded body pruning and frontier sync", () => {
  test.each(["sola/host", "me/box"])("skipped %s revisions close their gaps without requeueing settled snapshots", async (type) => {
    const personal = type === SEALED_TYPE;
    const set = personal ? { by: ALICE, type } : { by: CITY, type, to: CITY };
    const r = await rig({ sync: { live: false, page: 100 } });
    cleanups.push(() => r.stop());
    r.device.on("sync/held", () => "paused");
    const revisions: Made[] = [];
    for (let i = 0; i < 37; i++) {
      const last = revisions.at(-1);
      revisions.push(
        await make(personal ? alice : city, { ...set, key: "slot", at: T0 + i, prev: last ? [recordCid(last.header)] : [] }, { i }),
      );
    }
    await r.hostGets(...revisions);
    const snapshots = revisions.filter((_, i) => i % 2 === 0);
    await r.device.store.acceptAll(snapshots.map(({ header }) => ({ header })));
    await firstSync(r.device, set);
    expect(await r.device.store.frontierItems(set)).toHaveLength(19);
    await r.device.sync.now(set);
    expect(r.device.sync.status().pending).toBe(0);
    expect(await r.device.store.frontierItems(set)).toHaveLength(1);
    expect(r.calls.filter((c) => c === "POST zu-pack")).toHaveLength(1);
    const before = r.calls.length;
    await r.device.sync.now(set);
    expect(r.calls.slice(before)).toEqual(["GET pol-diff-sum"]);
    expect(r.calls).not.toContain("POST zu-recs");
    expect(r.calls).not.toContain("GET rasl");
  });

  test.each(["sola/host", "me/box"])("a missing %s predecessor behind a known record on another path closes the gap", async (type) => {
    const personal = type === SEALED_TYPE;
    const signer = personal ? alice : city;
    const set = personal ? { by: ALICE, type } : { by: CITY, type, to: CITY };
    const r = await rig({ sync: { live: false } });
    cleanups.push(() => r.stop());
    const a0 = await make(signer, { ...set, key: "a", at: T0 }, { v: 0 });
    const b1 = await make(signer, { ...set, key: "b", at: T0 + 1, prev: [recordCid(a0.header)] }, { v: 1 });
    const b2 = await make(signer, { ...set, key: "b", at: T0 + 2, prev: [recordCid(b1.header)] }, { v: 2 });
    const a3 = await make(signer, { ...set, key: "a", at: T0 + 3, prev: [recordCid(b2.header)] }, { v: 3 });
    await r.hostGets(a0, b1, b2, a3);
    await r.device.store.acceptAll([{ header: a0.header }, { header: a3.header }]);
    await firstSync(r.device, set);
    expect(await r.device.store.hasHeld(b2.id)).toBe(true);
    expect(await r.device.store.hasHeld(b1.id)).toBe(false);
    expect(await r.device.store.frontierItems(set)).toHaveLength(3);
    await r.device.sync.now(set);
    expect(await r.device.store.hasHeld(b1.id)).toBe(true);
    expect(await r.device.store.frontierItems(set)).toHaveLength(2);
    expect(r.calls.filter((call) => call === "POST zu-pack")).toHaveLength(1);
    const before = r.calls.length;
    await r.device.sync.now(set);
    expect(r.calls.slice(before)).toEqual(["GET pol-diff-sum"]);
    expect(r.calls).not.toContain("POST zu-recs");
  });

  test("shared predecessors use the earliest disputed revision and stay within the subscription window", async () => {
    const r = await rig({ storeOnly: true });
    cleanups.push(() => r.stop());
    const set = { by: CITY, to: CITY, type: "sola/host" };
    const revision = (key: string, step: number, prev?: Made) =>
      make(city, { ...set, key, at: T0 + step, prev: prev ? [recordCid(prev.header)] : [] }, { step });
    const early = await revision("early", 0);
    const missing = await revision("bridge", 1, early);
    const bridge = await revision("bridge", 2, missing);
    const late = await revision("late", 3);
    const shared = await revision("shared", 4, bridge);
    const lateTip = await revision("late", 5, shared);
    const earlyTip = await revision("early", 6, shared);
    const outside = await revision("outside", 7);
    const future = await revision("early", 8, outside);
    await r.device.store.acceptAll([late, lateTip, early, earlyTip, shared, bridge, future].map(({ header }) => ({ header })));
    const gaps = new Map<string, Cid>();
    const suspects = new Set([late.id, early.id]);
    await r.device.store.frontierItems({ ...set, until: T0 + 8 }, { suspects, gaps, limit: 2 });
    expect([...gaps.keys()]).toEqual([missing.id]);
    gaps.clear();
    await r.device.store.frontierItems(set, { suspects, gaps, limit: 1 });
    expect(gaps.size).toBe(1);
  });

  const batches = [
    { fetchLimit: 1, interrupted: false },
    { fetchLimit: 64, interrupted: false },
    { fetchLimit: 1, interrupted: true },
  ];
  test.each(batches)("later gaps progress at limit $fetchLimit, interrupted $interrupted", async ({ fetchLimit, interrupted }) => {
    const set = { by: CITY, to: CITY, type: "sola/host" };
    const path = { ...set, key: "host" };
    let packs = 0;
    const r = await rig({
      sync: { live: false, fetchLimit, liveRetryMs: 30_000 },
      intercept: (call) => {
        if (call !== "POST zu-pack") return undefined;
        packs++;
        return interrupted && packs === 4 ? new Response(null, { status: 503 }) : undefined;
      },
    });
    cleanups.push(() => r.stop());
    const first = await make(city, { ...path, at: T0 }, { v: 0 });
    const choices = await Promise.all(
      Array.from({ length: fetchLimit + 1 }, (_, i) => make(city, { ...path, at: T0 + 1, prev: [recordCid(first.header)] }, { i })),
    );
    const candidates = choices.map((item) => ({ item, cid: recordCid(item.header) })).sort((a, b) => a.cid.compare(b.cid));
    const bridge = candidates.at(-1);
    if (!bridge) throw new Error("missing test bridge");
    const last = await make(city, { ...path, at: T0 + 2, prev: candidates.map((e) => e.cid) }, { v: 2 });
    await r.hostGets(first, bridge.item, last);
    await r.device.store.acceptAll([{ header: first.header }, { header: last.header }]);
    await firstSync(r.device, set);
    await r.device.sync.now(set);
    expect(await r.device.store.hasHeld(bridge.item.id)).toBe(false);
    expect(packs).toBe(2);
    if (interrupted) {
      await r.device.sync.now(set);
      expect(packs).toBe(4);
      expect(await r.device.store.hasHeld(bridge.item.id)).toBe(false);
    }
    const beforeRetry = packs;
    await r.device.sync.now(set);
    await vi.waitFor(() => expect(r.device.sync.status().syncing).toBe(false));
    expect(await r.device.store.hasHeld(bridge.item.id)).toBe(true);
    expect(await r.device.store.frontierItems(set)).toHaveLength(1);
    expect(packs - beforeRetry).toBeLessThanOrEqual(2);
    const before = r.calls.length;
    await r.device.sync.now(set);
    expect(r.calls.slice(before)).toEqual(["GET pol-diff-sum"]);
    expect(r.calls).not.toContain("POST zu-recs");
  });

  test.each(["busy", "malformed"])("a %s history check waits for confirmation before refilling the outbox", async (failure) => {
    const set = { by: CITY, to: CITY, type: "sola/host" };
    let failed = true;
    const r = await rig({
      sync: { live: false, liveRetryMs: 50 },
      intercept: (call) => {
        if (call !== "POST zu-pack" || !failed) return undefined;
        if (failure === "busy") return new Response(null, { status: 503 });
        return new Response(encode({ recs: [false] }).slice());
      },
    });
    cleanups.push(() => r.stop());
    const record = await make(city, { ...set, key: "lost", at: T0 }, { v: 1 });
    await r.device.store.accept(record.header, { v: 1 });
    await firstSync(r.device, set);
    const before = r.device.sync.status().syncedAt;
    await r.device.sync.now(set);
    expect(r.calls).toContain("POST zu-pack");
    expect(r.calls).not.toContain("POST zu-recs");
    expect(r.device.sync.status()).toMatchObject({ syncedAt: before, pending: 0 });
    failed = false;
    await vi.waitFor(() => expect(r.storage.lookup(record.id)).toBeDefined());
    await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
    expect(r.calls.filter((c) => c === "POST zu-recs")).toHaveLength(1);
  });

  test("a legacy host can confirm an older head outside its current frontier without settling a local write", async () => {
    const set = { by: ALICE, type: SEALED_TYPE, until: T0 + 2 };
    const path = { by: ALICE, type: SEALED_TYPE, key: "notes" };
    const r = await rig({
      sync: { live: false },
      intercept: (call) => (call === "POST zu-pack" ? new Response(null, { status: 405 }) : undefined),
    });
    cleanups.push(() => r.stop());
    let paused = true;
    r.device.on("sync/held", () => (paused ? "paused" : undefined));
    const old = await make(alice, { ...path, at: T0 }, { v: 1 });
    const current = await make(alice, { ...path, at: T0 + 2, prev: [recordCid(old.header)] }, null);
    const local = await make(alice, { ...path, key: "outbox", at: T0 + 1 }, { v: 2 });
    await r.hostGets(old, current);
    await r.device.store.accept(old.header, { v: 1 });
    await r.device.store.accept(local.header, { v: 2 });
    await r.device.store.queue(local.id);
    await firstSync(r.device, set);
    await r.device.sync.now(set);
    expect(r.calls.filter((c) => c === "GET rasl")).toHaveLength(1);
    expect(r.device.store.pending().map((e) => e.id)).toEqual([local.id]);
    expect(await r.device.store.hasHeld(old.id)).toBe(true);
    paused = false;
    expect(await r.device.sync.flushOutbox()).toMatchObject({ flushed: true, pending: 0 });
    expect(r.storage.lookup(local.id)).toBeDefined();
    expect(r.calls.filter((c) => c === "POST zu-recs")).toHaveLength(1);
  });

  test("a host regains a concurrent edit and deletion in one delivery without the superseded snapshot", async () => {
    const set = { by: CITY, to: CITY, type: "sola/host" };
    const path = { ...set, key: "host" };
    const deliveries: unknown[] = [];
    const r = await rig({
      sync: { live: false },
      intercept: async (call, _url, _answer, request) => {
        if (call !== "POST zu-recs") return undefined;
        deliveries.push(decode(new Uint8Array(await request.arrayBuffer())));
        return deliveries.length > 1 ? new Response(null, { status: 403 }) : undefined;
      },
    });
    cleanups.push(() => r.stop());
    const base = await make(city, { ...path, at: T0 }, { v: 0 });
    const prev = [recordCid(base.header)];
    const first = await make(city, { ...path, at: T0 + 1, prev }, { v: 1 });
    const edit = await make(city, { ...path, at: T0 + 2, prev }, { v: 2 });
    const removal = await make(city, { ...path, at: T0 + 3, prev }, null);
    const middle = await make(city, { ...path, at: T0 + 4, prev: [recordCid(first.header)] }, { v: 3 });
    const latest = await make(city, { ...path, at: T0 + 5, prev: [recordCid(middle.header)] }, { v: 4 });
    await r.hostGets(base, first);
    await firstSync(r.device, set);
    await r.hostGets(middle, latest);
    expect(await r.device.store.acceptAll([{ header: edit.header, body: { v: 2 } }, { header: removal.header }])).toEqual(["kept", "kept"]);
    await r.device.sync.now(set);
    await vi.waitFor(() => expect(r.storage.catalog.frontierItems(set)).toHaveLength(3));
    expect(r.storage.lookup(edit.id)).toBeDefined();
    expect(r.storage.lookup(removal.id)?.body).toBeNull();
    await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
    expect(deliveries).toMatchObject([{ recs: [edit.header, removal.header] }]);
    expect(await r.device.store.frontierItems(set)).toHaveLength(3);
  });

  test.each(["memory", "sqlite"] as const)(
    "prunes superseded me/box and app/listing bodies on %s backend while keeping frontier tips",
    async (mode) => {
      const dir = mkdtempSync(join(tmpdir(), `pol-dev-prune-${mode}-`));
      cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
      const dev = await bootDeviceAgainst({
        fetchFn: async () => Promise.reject(new TypeError("offline")),
        ...(mode === "sqlite" ? { sqlitePath: join(dir, "records.sqlite") } : {}),
      });
      const slot = dev.sealer.store.sealed("apps");
      for (let i = 1; i <= 15; i++) {
        await slot.write({ v: 1, step: i, pad: "x".repeat(128) });
      }

      expect(await slot.read()).toEqual([{ v: 1, step: 15, pad: "x".repeat(128) }]);
      const slotKey = await dev.root.keys.slotOf("apps");
      const all = await dev.root.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: slotKey, all: true });
      expect(all).toHaveLength(15);
      const withBodies = all.filter((r) => r.body !== undefined);
      expect(withBodies.map((r) => r.cid.toString())).toEqual(all.slice(0, 2).map((r) => r.cid.toString()));
    },
  );

  test("cold device syncs me/box via frontier mode without pulling superseded historical records or re-uploading superseded local versions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-e2e-frontier-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { secretKeySigner } = await import("@pol/zu");
    const signer = secretKeySigner(ALICE_SEED);
    const storage = new Storage(join(dir, "host"));
    cleanups.push(() => storage.close());
    const live = new LiveBus();
    const diffSets = new DiffSets(storage, 100_000);
    const hostOpts = {
      storage,
      live,
      diffSets,
      keys: staticKeys({ [ALICE]: [signer.pub] }),
      origins: [ORIGIN],
      dev: true,
    };
    const handler = createHandler(hostOpts);
    const seenReqs: { method: string; url: URL }[] = [];
    let online = true;

    const hostFetch = async (req: Request): Promise<Response> => {
      if (!online) throw new TypeError("network down");
      const url = new URL(req.url);
      if (url.pathname.endsWith("/zu-svc")) return new Response("{}", { status: 200 });
      seenReqs.push({ method: req.method, url });
      return handler(req);
    };

    const devWriter = await bootDeviceAgainst({ fetchFn: hostFetch, sqlitePath: join(dir, "writer.sqlite") });
    const writerApps = devWriter.sealer.store.sealed("apps");
    const writerPlaces = devWriter.sealer.store.sealed("places");
    for (let i = 1; i <= 12; i++) {
      await writerApps.write({ v: 1, revision: i });
    }
    await writerPlaces.write({ v: 1, cities: { [CITY]: { at: T0, on: true } } });

    const deadBody: ValueMap = { v: 1, box: utf8("legacy") };
    const deadH1 = await signRecord({ by: ALICE, type: SEALED_TYPE, key: "dead-slot", at: T0 + 50, body: bodyCid(deadBody) }, signer);
    const deadTomb = await signRecord(
      { by: ALICE, type: SEALED_TYPE, key: "dead-slot", at: T0 + 51, prev: [recordCid(deadH1)], body: null },
      signer,
    );
    await deliver(hostOpts, decode(encode({ recs: [deadH1, deadTomb], blocks: { [bodyCid(deadBody).toString()]: deadBody } })));
    await devWriter.root.sync.now();

    expect(storage.catalog.count({ by: ALICE, type: SEALED_TYPE, includePrivate: true })).toBe(15);

    seenReqs.length = 0;
    const coldDev = await bootDeviceAgainst({ fetchFn: hostFetch, sqlitePath: join(dir, "cold.sqlite") });
    await coldDev.root.store.want({ by: ALICE, type: SEALED_TYPE });
    await coldDev.root.sync.now({ by: ALICE, type: SEALED_TYPE });

    const coldHeldAll = await coldDev.root.store.localQuery({ by: ALICE, type: SEALED_TYPE, all: true });
    expect(coldHeldAll).toHaveLength(3);
    expect(await coldDev.sealer.store.sealed("apps").read()).toEqual([{ v: 1, revision: 12 }]);
    expect(await coldDev.sealer.store.sealed("places").read()).toEqual([{ v: 1, cities: { [CITY]: { at: T0, on: true } } }]);
    expect(seenReqs.some((r) => r.method === "GET" && r.url.pathname.endsWith("/zu-recs") && r.url.searchParams.has("frontier"))).toBe(
      true,
    );

    await writerApps.write({ v: 1, revision: 13 });
    await devWriter.root.sync.now();

    seenReqs.length = 0;
    await coldDev.root.sync.now({ by: ALICE, type: SEALED_TYPE });
    expect(await coldDev.sealer.store.sealed("apps").read()).toEqual([{ v: 1, revision: 13 }]);
    const postDeliveries = seenReqs.filter((r) => r.method === "POST" && r.url.pathname.endsWith("/zu-recs"));
    expect(postDeliveries).toHaveLength(0);

    online = false;
    await vi.waitFor(async () => {
      await coldDev.sealer.store.sealed("apps").write({ v: 1, revision: 14, offline: true });
      expect(await coldDev.sealer.store.sealed("apps").read()).toEqual([{ v: 1, revision: 14, offline: true }]);
    });
  });
});
