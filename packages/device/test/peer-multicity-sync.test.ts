import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTE_TYPE, notesModel } from "@pol/app-notes";
import { boot, type Profile } from "@pol/boot";
import { MemoryDirectory } from "@pol/devdir";
import { createHandler, DiffSets, query as hostQuery, LiveBus, Storage } from "@pol/host";
import { NameService } from "@pol/names";
import { PlacesService } from "@pol/places";
import { PodService } from "@pol/pod";
import {
  bodyCid,
  createGenesis,
  createVaultKeyring,
  deriveVaultKey,
  encodeVaultKeyring,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  signRecord,
  updateOperation,
} from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DID_DB, deviceModules, identityOf, LinkError, RecordClient, SEALED_TYPE } from "../src/index.ts";
import { FakeIndexedDb, FakeKeyRange } from "./fake-idb.ts";

const ORIGIN_A = "http://city-a.test";
const ORIGIN_B = "http://city-b.test";
const DIR_URL = "http://dir.test";
const STATUS_TYPE = "social/status";
const CARD_TYPE = "site/card";

const stops: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  vi.unstubAllGlobals();
});

async function createWorld() {
  const baseNow = Date.now() - 60_000;
  const directory = new MemoryDirectory(() => baseNow - 3_600_000);

  const cityASigner = secretKeySigner(randomSecretKey());
  const cityARot = rotationKey("p256", randomRotationSecret("p256"));
  const cityAGen = await createGenesis({
    rotation: cityARot,
    zuKeys: [cityASigner.pub],
    services: { pol: { type: "city", endpoint: ORIGIN_A } },
  });
  expect(directory.submit(cityAGen.did, cityAGen.op)).toBeUndefined();
  const CITY_A = cityAGen.did;

  const cityBSigner = secretKeySigner(randomSecretKey());
  const cityBRot = rotationKey("p256", randomRotationSecret("p256"));
  const cityBGen = await createGenesis({
    rotation: cityBRot,
    zuKeys: [cityBSigner.pub],
    services: { pol: { type: "city", endpoint: ORIGIN_B } },
  });
  expect(directory.submit(cityBGen.did, cityBGen.op)).toBeUndefined();
  const CITY_B = cityBGen.did;

  const aliceSecret1 = randomSecretKey();
  const aliceSecret2 = randomSecretKey();
  const aliceSigner1 = secretKeySigner(aliceSecret1);
  const aliceSigner2 = secretKeySigner(aliceSecret2);
  const aliceRotSecret = randomRotationSecret("p256");
  const aliceRot = rotationKey("p256", aliceRotSecret);
  const aliceVault = encodeVaultKeyring(createVaultKeyring(deriveVaultKey("did:zu:alice-vault-seed", aliceRotSecret)));
  const aliceGen = await createGenesis({
    rotation: aliceRot,
    zuKeys: [aliceSigner1.pub, aliceSigner2.pub],
  });
  expect(directory.submit(aliceGen.did, aliceGen.op)).toBeUndefined();
  const ALICE = aliceGen.did;

  const bobSecret1 = randomSecretKey();
  const bobSigner1 = secretKeySigner(bobSecret1);
  const bobRot = rotationKey("p256", randomRotationSecret("p256"));
  const bobGen = await createGenesis({
    rotation: bobRot,
    zuKeys: [bobSigner1.pub],
  });
  expect(directory.submit(bobGen.did, bobGen.op)).toBeUndefined();
  const BOB = bobGen.did;

  const activeKeys = new Map<string, Set<string>>([
    [CITY_A, new Set([cityASigner.pub])],
    [CITY_B, new Set([cityBSigner.pub])],
    [ALICE, new Set([aliceSigner1.pub, aliceSigner2.pub])],
    [BOB, new Set([bobSigner1.pub])],
  ]);

  const hostKeys = {
    isKeyOf: (by: string, pub: string) => activeKeys.get(by)?.has(pub) === true,
    isCurrentKey: (by: string, pub: string) => activeKeys.get(by)?.has(pub) === true,
  };

  const dirA = mkdtempSync(join(tmpdir(), "pol-peer-a-"));
  const dirB = mkdtempSync(join(tmpdir(), "pol-peer-b-"));
  const storageA = new Storage(dirA);
  const storageB = new Storage(dirB);
  stops.push(() => {
    storageA.close();
    storageB.close();
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  });

  const hostA = createHandler({
    storage: storageA,
    keys: hostKeys,
    live: new LiveBus(),
    liveHeartbeatMs: 50,
    diffSets: new DiffSets(storageA, 100_000),
    dev: true,
  });
  const hostB = createHandler({
    storage: storageB,
    keys: hostKeys,
    live: new LiveBus(),
    liveHeartbeatMs: 50,
    diffSets: new DiffSets(storageB, 100_000),
    dev: true,
  });

  const hostACalls: URL[] = [];
  const hostBCalls: URL[] = [];
  let dirOnline = true;
  let onlineA = true;
  let onlineB = true;

  const idb = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    if (url.origin === DIR_URL) {
      if (!dirOnline) throw new TypeError("directory offline");
      return directory.handler(req);
    }
    if (url.origin === ORIGIN_A) {
      if (!onlineA) throw new TypeError("city A offline");
      hostACalls.push(url);
      return hostA(req);
    }
    if (url.origin === ORIGIN_B) {
      if (!onlineB) throw new TypeError("city B offline");
      hostBCalls.push(url);
      return hostB(req);
    }
    throw new LinkError("offline", 0, `unknown origin ${url.origin}`);
  });

  const spawnDevice = async (opts: {
    readonly name: string;
    readonly homeCity: string;
    readonly currentCity: string;
    readonly anchor: string;
    readonly keep?: string;
    readonly directoryUrl?: string;
  }) => {
    let appCtx: Context | undefined;
    const origin = opts.currentCity === CITY_A ? ORIGIN_A : ORIGIN_B;
    const directoryUrl = opts.directoryUrl ?? DIR_URL;
    const profile: Profile = {
      name: opts.name,
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
            {
              op: "insert",
              row: {
                id: "link",
                name: "@pol/device/link",
                config: { origin, deadlineMs: 800, downAfterMs: 80, retryBaseMs: 10, retryMaxMs: 40 },
              },
            },
            {
              op: "insert",
              row: {
                id: "store",
                name: "@pol/device/store",
                config: { directory: directoryUrl, dev: true, keep: opts.keep ?? "memory", name: `records-${opts.name}` },
              },
            },
            { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
            { op: "insert", row: { id: "projections", name: "@pol/device/projections", config: { settleMs: 0 } } },
            {
              op: "insert",
              row: {
                id: "sync",
                name: "@pol/device/sync",
                config: { city: opts.currentCity, firstReadMs: 300, settleMs: 40, live: true, liveJitterMs: 0, liveSpreadMs: 0 },
              },
            },
            {
              op: "insert",
              row: { id: "city", name: "@pol/device/city", config: { city: opts.currentCity, label: "Active City" } },
            },
            {
              op: "insert",
              row: {
                id: "places",
                name: "@pol/places",
                config: {
                  home: opts.homeCity,
                  current: opts.currentCity,
                  anchor: opts.anchor,
                  key: "",
                  directory: `${DIR_URL}/`,
                  background: true,
                  findMs: 0,
                  dev: true,
                },
              },
            },
            {
              op: "insert",
              row: { id: "pod", name: "@pol/pod", config: { anchor: opts.anchor }, intercept: { keys: { types: [SEALED_TYPE] } } },
            },
            { op: "insert", row: { id: "names", name: "@pol/names" } },
            {
              op: "insert",
              row: {
                id: "peer-app",
                name: "test/peer-app",
                intercept: { keys: { types: [SEALED_TYPE, NOTE_TYPE, CARD_TYPE, STATUS_TYPE] } },
              },
            },
          ],
        },
      ],
    };

    const booted = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/places": async () => PlacesService,
        "@pol/pod": async () => PodService,
        "@pol/names": async () => NameService,
        "test/peer-app": async () => ({
          name: "peer-app",
          inject: ["store"],
          apply(c: Context) {
            appCtx = c;
          },
        }),
      },
    });
    stops.push(() => booted.dispose());
    return { booted, ctx: booted.ctx, appCtx: appCtx as Context };
  };

  return {
    CITY_A,
    CITY_B,
    ALICE,
    BOB,
    aliceSecret1,
    aliceSecret2,
    aliceVault,
    bobSecret1,
    bobSigner1,
    bobRot,
    bobGen,
    directory,
    activeKeys,
    storageA,
    storageB,
    hostACalls,
    hostBCalls,
    idb,
    spawnDevice,
    setDirOnline: (v: boolean) => {
      dirOnline = v;
    },
    setOnlineA: (v: boolean) => {
      onlineA = v;
    },
    setOnlineB: (v: boolean) => {
      onlineB = v;
    },
  };
}

describe("nomadic multi-device and cross-city peer synchronization", () => {
  it("live-syncs me/box and pol/note across Alice's Phone (in City A) and Laptop (roaming in City B)", async () => {
    const w = await createWorld();

    const phone = await w.spawnDevice({
      name: "alice-phone",
      homeCity: w.CITY_A,
      currentCity: w.CITY_A,
      anchor: w.CITY_A,
    });
    phone.ctx.places.note(w.CITY_A, { standing: "resident", host: ORIGIN_A });
    phone.ctx.places.add({ did: w.CITY_B, standing: "resident", host: ORIGIN_B });
    phone.ctx.keys.load(identityOf(w.ALICE, w.aliceSecret1, w.aliceVault));

    const laptop = await w.spawnDevice({
      name: "alice-laptop",
      homeCity: w.CITY_B,
      currentCity: w.CITY_B,
      anchor: w.CITY_A,
    });
    laptop.ctx.places.add({ did: w.CITY_A, standing: "resident", host: ORIGIN_A });
    laptop.ctx.places.note(w.CITY_B, { standing: "resident", host: ORIGIN_B });
    laptop.ctx.keys.load(identityOf(w.ALICE, w.aliceSecret2, w.aliceVault));

    await vi.waitFor(() => {
      expect(laptop.ctx.places.syncOf(w.CITY_A)).toBeDefined();
    });

    const laptopNotes = notesModel({
      store: laptop.appCtx.store,
      projections: laptop.ctx.projections,
      onIdentity: (fn) => laptop.ctx.on("keys/loaded", fn),
      city: () => laptop.ctx.pod.activeCity(),
      who: () => laptop.ctx.keys.did(),
    });
    stops.push(() => laptopNotes.stop());
    const unsubLaptopNotes = laptopNotes.sources.notes.subscribe(() => undefined);
    stops.push(unsubLaptopNotes);

    const phoneNotes = notesModel({
      store: phone.appCtx.store,
      projections: phone.ctx.projections,
      onIdentity: (fn) => phone.ctx.on("keys/loaded", fn),
      city: () => phone.ctx.pod.activeCity(),
      who: () => phone.ctx.keys.did(),
    });
    stops.push(() => phoneNotes.stop());
    const unsubPhoneNotes = phoneNotes.sources.notes.subscribe(() => undefined);
    stops.push(unsubPhoneNotes);

    await phone.appCtx.store.sealed("prefs").write({ theme: "solarized" });
    await phone.appCtx.store.write({ type: NOTE_TYPE, key: "n-phone", body: { text: "written on phone" } });

    await vi.waitFor(
      async () => {
        const prefs = await laptop.appCtx.store.sealed("prefs").read();
        expect(prefs[0]).toMatchObject({ theme: "solarized" });
        expect(laptopNotes.sources.notes.getSnapshot().list.map((n) => n.text)).toContain("written on phone");
      },
      { timeout: 4_000 },
    );

    await laptop.appCtx.store.write({ type: NOTE_TYPE, key: "n-laptop", body: { text: "written while roaming in City B" } });

    await vi.waitFor(
      () => {
        expect(phoneNotes.sources.notes.getSnapshot().list.map((n) => n.text)).toContain("written while roaming in City B");
      },
      { timeout: 4_000 },
    );
  });

  it("syncs fellow-resident NameService cards/avatars and routes cross-city peer & portable public records without leaking me/box", async () => {
    const w = await createWorld();

    const bob = await w.spawnDevice({
      name: "bob-city-b",
      homeCity: w.CITY_B,
      currentCity: w.CITY_B,
      anchor: w.CITY_B,
    });
    bob.ctx.places.note(w.CITY_B, { standing: "resident", host: ORIGIN_B });
    bob.ctx.keys.load(identityOf(w.BOB, w.bobSecret1));

    await bob.appCtx.store.write({
      type: CARD_TYPE,
      key: "card",
      to: w.CITY_B,
      body: { name: "Bob Nomad", bio: "Resident of City B", links: [], avatar: { style: "notionists", seed: "BobNomad" } },
    });
    await bob.appCtx.store.write({
      type: STATUS_TYPE,
      key: "current",
      body: { text: "Hosting tea in City B" },
    });
    await bob.ctx.sync.flushOutbox({ timeoutMs: 2_000 });

    const alice = await w.spawnDevice({
      name: "alice-visiting-b",
      homeCity: w.CITY_B,
      currentCity: w.CITY_B,
      anchor: w.CITY_A,
    });
    alice.ctx.places.add({ did: w.CITY_A, standing: "resident", host: ORIGIN_A });
    alice.ctx.places.note(w.CITY_B, { standing: "resident", host: ORIGIN_B });
    alice.ctx.keys.load(identityOf(w.ALICE, w.aliceSecret1));

    await vi.waitFor(() => {
      expect(alice.ctx.places.syncOf(w.CITY_A)).toBeDefined();
    });

    expect(alice.ctx.names.of(w.BOB)).toBeUndefined();
    expect(alice.ctx.names.avatar(w.BOB)).toBeUndefined();
    await vi.waitFor(
      () => {
        expect(alice.ctx.names.of(w.BOB)).toBe("Bob Nomad");
        expect(alice.ctx.names.avatar(w.BOB)).toEqual({ style: "notionists", seed: "BobNomad" });
      },
      { timeout: 4_000 },
    );

    w.hostACalls.length = 0;
    const bobStatuses = await alice.appCtx.store.query({ by: w.BOB, type: STATUS_TYPE });
    expect(bobStatuses.map((r) => r.body?.text)).toEqual(["Hosting tea in City B"]);
    expect(w.hostACalls.some((u) => u.searchParams.get("by") === w.BOB)).toBe(false);

    await alice.appCtx.store.sealed("journal").write({ secret: "private-on-city-a-only" });
    await alice.appCtx.store.write({
      type: STATUS_TYPE,
      key: "current",
      body: { text: "Arrived in City B from City A" },
    });
    await alice.ctx.places.syncOf(w.CITY_A)?.flushOutbox({ timeoutMs: 2_000 });
    expect(alice.ctx.store.pending()).toHaveLength(0);

    await vi.waitFor(
      async () => {
        const aliceOnBob = await bob.appCtx.store.query({ by: w.ALICE, type: STATUS_TYPE });
        expect(aliceOnBob.map((r) => r.body?.text)).toEqual(["Arrived in City B from City A"]);
      },
      { timeout: 4_000 },
    );

    const cityBSealed = hostQuery(w.storageB, { by: w.ALICE, type: SEALED_TYPE, includePrivate: true });
    expect(cityBSealed.recs).toHaveLength(0);
  });

  it("verifies second-device key #zu-2 via fresh re-lookup and continues verifying offline via unified pol-did cache", async () => {
    const w = await createWorld();

    const alice = await w.spawnDevice({
      name: "alice-did-cache",
      homeCity: w.CITY_A,
      currentCity: w.CITY_A,
      anchor: w.CITY_A,
      keep: "indexeddb",
      directoryUrl: DIR_URL,
    });
    alice.ctx.keys.load(identityOf(w.ALICE, w.aliceSecret1));

    const foundB = await alice.ctx.places.find(w.CITY_B);
    expect(foundB?.host).toBe(ORIGIN_B);

    const rec1Body = { text: "signed by bob device 1" };
    const rec1Header = await signRecord(
      { by: w.BOB, to: w.CITY_A, type: STATUS_TYPE, key: "d1", at: Date.now(), body: bodyCid(rec1Body) },
      w.bobSigner1,
    );
    expect(await alice.ctx.store.accept(rec1Header, rec1Body)).toBe("kept");

    const bobSecret2 = randomSecretKey();
    const bobSigner2 = secretKeySigner(bobSecret2);
    const updatedOp = await updateOperation(w.bobGen.op, { zuKeys: [w.bobSigner1.pub, bobSigner2.pub] }, w.bobRot);
    expect(w.directory.submit(w.BOB, updatedOp)).toBeUndefined();
    w.activeKeys.get(w.BOB)?.add(bobSigner2.pub);

    const rec2Body = { text: "signed by bob device 2" };
    const rec2Header = await signRecord(
      { by: w.BOB, to: w.CITY_A, type: STATUS_TYPE, key: "d2", at: Date.now() + 10, body: bodyCid(rec2Body) },
      bobSigner2,
    );
    expect(await alice.ctx.store.accept(rec2Header, rec2Body)).toBe("kept");

    await new Promise((r) => setTimeout(r, 25));
    expect(w.idb.opened.some((o) => o.name === DID_DB)).toBe(true);

    w.setDirOnline(false);

    const offlineCtx = new Context();
    stops.push(() => offlineCtx.fiber.dispose());
    await offlineCtx.use(RecordClient, { directory: DIR_URL, dev: true, keep: "indexeddb", name: "offline-verify" });
    await offlineCtx.store.ready();

    const rec3Body = { text: "offline check with #zu-2" };
    const rec3Header = await signRecord(
      { by: w.BOB, to: w.CITY_A, type: STATUS_TYPE, key: "d3", at: Date.now() + 20, body: bodyCid(rec3Body) },
      bobSigner2,
    );
    expect(await offlineCtx.store.accept(rec3Header, rec3Body)).toBe("kept");
  });
});
