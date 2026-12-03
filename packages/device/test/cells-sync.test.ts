import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, LiveBus, Storage, staticKeys } from "@pol/host";
import {
  type ClMap,
  createVaultKeyring,
  fromHex,
  liveClEntries,
  mergeClMap,
  putClEntry,
  randomSecretKey,
  secretKeySigner,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test } from "vitest";
import { KeyService, LinkService, MemoryDb, RecordClient, SEALED_TYPE, SyncService, vaultSelfKey } from "../src/index.ts";
import { LINK, STORE, SYNC } from "./rig.ts";

const VAULT_ROOT = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const ORIGIN = LINK.origin;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function bootDevice(options: {
  secret: Uint8Array;
  allowedPubs: readonly string[];
  fetchFn: (req: Request) => Promise<Response>;
}): Promise<{ root: Context; sealer: Context; pub: string }> {
  let sealer!: Context;
  const db = new MemoryDb();
  const device = new Context();
  device.on("link/fetch", (request) => options.fetchFn(request));
  device.on("store/db", () => db);
  await device.plugin(KeyService, { sensitive: [] });
  const signer = secretKeySigner(options.secret);
  device.on("store/is-key", async (by, pub) => by === ALICE && options.allowedPubs.includes(pub));
  const ring = createVaultKeyring(VAULT_ROOT);
  device.keys.load({ did: ALICE, signer, self: vaultSelfKey(ring) });
  await device.plugin(LinkService, LINK);
  await device.plugin(RecordClient, STORE);
  await device.plugin(SyncService, { ...SYNC, live: false });
  await device.intercept("keys", { types: [SEALED_TYPE] }).plugin({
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
  return { root: device, sealer, pub: signer.pub };
}

describe("device StateCell store and zu-cells delta sync", () => {
  test("writes offline without waiting for network and leaves 1 row on host after reconnect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-dev-cells-offline-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const secret = randomSecretKey();
    const pub = secretKeySigner(secret).pub;
    const storage = new Storage(join(dir, "host"));
    cleanups.push(() => storage.close());
    const handler = createHandler({ storage, live: new LiveBus(), keys: staticKeys({ [ALICE]: [pub] }), origins: [ORIGIN] });

    let online = false;
    const dev = await bootDevice({
      secret,
      allowedPubs: [pub],
      fetchFn: async (req) => {
        if (!online) throw new TypeError("offline");
        return handler(req);
      },
    });

    const slot = dev.root.store.cell("desktop");
    for (let i = 1; i <= 10; i++) {
      await slot.write({ step: i, theme: "dark" });
    }
    expect(await slot.read()).toEqual([{ step: 10, theme: "dark" }]);
    expect(storage.catalog.listCells(ALICE, 0).cells).toHaveLength(0);

    online = true;
    await dev.root.sync.now();
    const hostCells = storage.catalog.listCells(ALICE, 0);
    expect(hostCells.cells).toHaveLength(1);
    expect(hostCells.seq).toBe(1);
  });

  test("converges concurrent offline ClMap edits across two devices and collapses host antichain back to 1 row", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-dev-cells-merge-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const phoneSecret = randomSecretKey();
    const laptopSecret = randomSecretKey();
    const phonePub = secretKeySigner(phoneSecret).pub;
    const laptopPub = secretKeySigner(laptopSecret).pub;
    const allowedPubs = [phonePub, laptopPub];

    const storage = new Storage(join(dir, "host"));
    cleanups.push(() => storage.close());
    const handler = createHandler({ storage, live: new LiveBus(), keys: staticKeys({ [ALICE]: allowedPubs }), origins: [ORIGIN] });

    let phoneOnline = true;
    let laptopOnline = true;
    const phone = await bootDevice({
      secret: phoneSecret,
      allowedPubs,
      fetchFn: async (req) => {
        if (!phoneOnline) throw new TypeError("phone offline");
        return handler(req);
      },
    });
    const laptop = await bootDevice({
      secret: laptopSecret,
      allowedPubs,
      fetchFn: async (req) => {
        if (!laptopOnline) throw new TypeError("laptop offline");
        return handler(req);
      },
    });

    const phoneApps = phone.root.store.cell("apps");
    const laptopApps = laptop.root.store.cell("apps");

    const initMap: ClMap<string> = { home: putClEntry(undefined, "v1", 100, phonePub) };
    await phoneApps.write(initMap as ValueMap);
    await phone.root.sync.now();
    await laptop.root.sync.now();
    expect(liveClEntries((await laptopApps.read())[0] as ClMap<string>)).toEqual({ home: "v1" });

    phoneOnline = false;
    laptopOnline = false;

    const phoneEdited: ClMap<string> = { ...initMap, chat: putClEntry(undefined, "v1", 200, phonePub) };
    const laptopEdited: ClMap<string> = { ...initMap, notes: putClEntry(undefined, "v2", 201, laptopPub) };
    await phoneApps.write(phoneEdited as ValueMap);
    await laptopApps.write(laptopEdited as ValueMap);

    phoneOnline = true;
    laptopOnline = true;
    await phone.root.sync.now();
    await laptop.root.sync.now();
    await phone.root.sync.now();

    const slotKey = await phone.root.keys.slotOf("apps");
    expect(storage.catalog.listCells(ALICE, 0, slotKey).cells).toHaveLength(2);
    expect((await phoneApps.read()).length).toBe(2);

    const merged = await phoneApps.readMerged<ClMap<string>>((a, b) => mergeClMap(a, b));
    expect(merged).toBeDefined();
    if (!merged) throw new Error("expected merged ClMap");
    expect(liveClEntries(merged)).toEqual({ chat: "v1", home: "v1", notes: "v2" });

    await phone.root.sync.now();
    expect(storage.catalog.listCells(ALICE, 0, slotKey).cells).toHaveLength(1);

    await laptop.root.sync.now();
    const laptopFinal = await laptopApps.read();
    expect(laptopFinal).toHaveLength(1);
    expect(liveClEntries(laptopFinal[0] as ClMap<string>)).toEqual({ chat: "v1", home: "v1", notes: "v2" });
  });

  test("falls back to legacy me/box before first cell write, fires watch on updates, and respects tombstones", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-dev-cells-fallback-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const secret = randomSecretKey();
    const pub = secretKeySigner(secret).pub;
    const storage = new Storage(join(dir, "host"));
    cleanups.push(() => storage.close());
    const handler = createHandler({ storage, live: new LiveBus(), keys: staticKeys({ [ALICE]: [pub] }), origins: [ORIGIN] });

    const dev = await bootDevice({ secret, allowedPubs: [pub], fetchFn: handler });
    const legacy = dev.sealer.store.sealed("prefs");
    await legacy.write({ lang: "zh" });

    const cell = dev.root.store.cell("prefs");
    expect(await cell.read()).toEqual([{ lang: "zh" }]);

    let changes = 0;
    const stop = cell.watch(() => {
      changes += 1;
    });

    await cell.write({ lang: "en" });
    expect(await cell.read()).toEqual([{ lang: "en" }]);
    expect(changes).toBeGreaterThanOrEqual(1);

    await cell.remove();
    expect(await cell.read()).toEqual([]);
    await dev.root.sync.now();
    const slotKey = await dev.root.keys.slotOf("prefs");
    expect(storage.catalog.listCells(ALICE, 0, slotKey).cells).toHaveLength(1);
    stop();
  });
});
