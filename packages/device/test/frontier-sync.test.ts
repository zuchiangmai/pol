import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, DiffSets, deliver, LiveBus, Storage, staticKeys } from "@pol/host";
import { bodyCid, decode, encode, fromHex, recordCid, signRecord, utf8, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { KeyService, LinkService, MemoryDb, RecordClient, SEALED_TYPE, SyncService, selfKey } from "../src/index.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { LINK, STORE, SYNC } from "./rig.ts";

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
  await device.plugin(KeyService, { sensitive: [] });
  const { secretKeySigner } = await import("@pol/zu");
  const signer = secretKeySigner(ALICE_SEED);
  device.on("store/is-key", async (by, pub) => by === ALICE && pub === signer.pub);
  device.keys.load({ did: ALICE, signer, self: selfKey(ALICE_SEED) });
  await device.plugin(LinkService, LINK);
  await device.plugin(RecordClient, STORE);
  await device.plugin(SyncService, { ...SYNC, live: false });
  await device.intercept("keys", { types: [SEALED_TYPE, "app/listing"] }).plugin({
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

describe("device superseded body pruning and frontier sync", () => {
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
