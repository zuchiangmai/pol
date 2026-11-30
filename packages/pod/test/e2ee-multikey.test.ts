import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot, type Profile } from "@pol/boot";
import { identityOf } from "@pol/contract/identity";
import { deviceModules, SEALED_TYPE } from "@pol/device";
import { createHandler, LiveBus, Storage } from "@pol/host";
import { PlacesService } from "@pol/places";
import {
  type AuditEntry,
  bodyCid,
  createGenesis,
  createVaultKeyring,
  DidResolver,
  decode,
  deriveRecoveryAgeIdentity,
  deriveVaultKey,
  encode,
  encodeVaultKeyring,
  fromHex,
  operationCid,
  type PlcOperation,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  sealVaultKeychain,
  secretKeySigner,
  signRecord,
  toMultikey,
  updateOperation,
  utf8,
  zuPubToAgeRecipient,
} from "@pol/zu";
import { identityToRecipient } from "age-encryption";
import type { Context } from "cordis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PodService } from "../src/index.ts";

const CITY_A = "did:zu:cityacityacityacityacity";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const ORIGIN = "http://city-a.test";
const NOWHERE = "http://127.0.0.1:9";
const NOTE_SPEC = { type: "note/item", reach: "self" } as const;

describe("multi-device multi-signing-key E2EE sync, vault rotation, encrypted blobs, and recovery", () => {
  let hostRoot: string;
  let storage: Storage;
  let live: LiveBus;
  let activeKeys: Set<string>;
  let removedKeys: Map<string, number>;
  let handle: (req: Request) => Promise<Response>;
  const stops: (() => Promise<void>)[] = [];

  beforeEach(() => {
    hostRoot = mkdtempSync(join(tmpdir(), "pol-pod-multikey-"));
    storage = new Storage(hostRoot);
    live = new LiveBus();
    activeKeys = new Set();
    removedKeys = new Map();
    handle = createHandler({
      storage,
      live,
      keys: {
        isKeyOf: (by, pub, at) => {
          if (by !== ALICE) return false;
          if (activeKeys.has(pub)) return true;
          const removedAt = removedKeys.get(pub);
          return removedAt !== undefined && BigInt(at) <= BigInt(removedAt);
        },
        isCurrentKey: (by, pub) => by === ALICE && activeKeys.has(pub),
      },
    });
  });

  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    storage.close();
    rmSync(hostRoot, { recursive: true, force: true });
  });

  async function bootDevice(opts: {
    readonly name: string;
    readonly secret: Uint8Array;
    readonly vault?: Uint8Array;
    readonly recoveryAgeIdentity?: string;
    readonly offline?: boolean;
    readonly directory?: string;
    readonly didTtlMs?: number;
    readonly networkDelayMs?: number;
    readonly realResolver?: boolean;
  }) {
    let appCtx: Context | undefined;
    let sealerCtx: Context | undefined;
    const origin = opts.offline ? NOWHERE : ORIGIN;
    const directory = opts.directory ?? NOWHERE;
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
                config: { origin, deadlineMs: 1_500, downAfterMs: 200, retryBaseMs: 10, retryMaxMs: 50 },
              },
            },
            {
              op: "insert",
              row: {
                id: "store",
                name: "@pol/device/store",
                config: {
                  directory,
                  dev: true,
                  keep: "memory",
                  ...(opts.didTtlMs !== undefined ? { did: { ttlMs: opts.didTtlMs } } : {}),
                },
              },
            },
            {
              op: "insert",
              row: {
                id: "files",
                name: "@pol/device/files",
                config: { keep: "memory", tickMs: 25, recheckMs: 50 },
              },
            },
            {
              op: "insert",
              row: {
                id: "sync",
                name: "@pol/device/sync",
                config: {
                  firstReadMs: 500,
                  settleMs: 50,
                  tickMs: 25,
                  live: !opts.offline,
                  liveJitterMs: 0,
                  liveSpreadMs: 0,
                },
              },
            },
            { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "City A" } } },
            {
              op: "insert",
              row: {
                id: "places",
                name: "@pol/places",
                config: { home: CITY_A, current: CITY_A, anchor: CITY_A, key: "", background: false, dev: true },
              },
            },
            {
              op: "insert",
              row: {
                id: "pod",
                name: "@pol/pod",
                config: { anchor: CITY_A },
                intercept: { keys: { types: [SEALED_TYPE] }, files: { write: ["application/octet-stream"] } },
              },
            },
            {
              op: "insert",
              row: {
                id: "notes-app",
                name: "@app/notes",
                intercept: {
                  data: { read: ["note/item"], write: ["note/item"] },
                },
              },
            },
            {
              op: "insert",
              row: {
                id: "sealer",
                name: "test/sealer",
                intercept: { keys: { types: [SEALED_TYPE] } },
              },
            },
            {
              op: "insert",
              row: {
                id: "data",
                name: "@pol/device/data",
                config: { keep: "memory" },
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
        "@app/notes": async () => ({
          name: "notes",
          inject: ["pod", "data"],
          apply(ctx: Context) {
            appCtx = ctx;
          },
        }),
        "test/sealer": async () => ({
          name: "test-sealer",
          inject: ["store", "keys"],
          apply(ctx: Context) {
            sealerCtx = ctx;
          },
        }),
      },
    });
    stops.push(() => booted.dispose());

    if (!opts.offline) {
      booted.ctx.on("link/fetch", async (req) => {
        if (opts.networkDelayMs && opts.networkDelayMs > 0) {
          await new Promise((r) => setTimeout(r, opts.networkDelayMs));
        }
        return handle(req);
      });
    }
    if (!opts.realResolver) {
      booted.ctx.on("store/is-key", async (by, pub, at) => {
        if (by !== ALICE) return false;
        if (activeKeys.has(pub)) return true;
        const removedAt = removedKeys.get(pub);
        return removedAt !== undefined && BigInt(at) <= BigInt(removedAt);
      });
      booted.ctx.on("pod/current-keys", () => [...activeKeys]);
    }

    booted.ctx.keys.load(identityOf(ALICE, opts.secret, opts.vault, opts.recoveryAgeIdentity));
    if (!appCtx || !sealerCtx) throw new Error("missing plugin context");
    return { ctx: booted.ctx, appCtx, sealerCtx };
  }

  it("synchronizes self tables, encrypted age blobs, vault rotation, and recovery across distinct per-device signing keys", async () => {
    const rotationSecret = randomRotationSecret("p256");
    const secret1 = randomSecretKey();
    const secret2 = randomSecretKey();
    const pub1 = toMultikey(publicKeyOf(secret1));
    const pub2 = toMultikey(publicKeyOf(secret2));
    activeKeys.add(pub1);
    activeKeys.add(pub2);

    const vaultRoot = deriveVaultKey(ALICE, rotationSecret);
    const recoveryAgeId = deriveRecoveryAgeIdentity(ALICE, rotationSecret);
    const recoveryRecip = await identityToRecipient(recoveryAgeId);
    const initialRing = encodeVaultKeyring(createVaultKeyring(vaultRoot, recoveryRecip));

    const dev1 = await bootDevice({ name: "dev1-mac", secret: secret1, vault: initialRing });
    await dev1.appCtx.pod.put(NOTE_SPEC, { key: "n1", body: { title: "From Mac", text: "Encrypted with shared vault" } });

    const secretPdf = new Uint8Array(90_000);
    for (let i = 0; i < secretPdf.length; i++) secretPdf[i] = (i * 17 + 3) & 0xff;
    const sealedAttachment = await dev1.ctx.pod.sealPrivateFile({
      slot: "attachment:n1",
      name: "contract.pdf",
      mime: "application/pdf",
      bytes: secretPdf,
    });
    expect(sealedAttachment.name).toBe("contract.pdf");

    await dev1.ctx.pod.syncKeychain();

    const dev2 = await bootDevice({ name: "dev2-iphone", secret: secret2 });

    await vi.waitFor(
      async () => {
        const rows = await dev2.appCtx.pod.query(NOTE_SPEC);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.body).toEqual({ title: "From Mac", text: "Encrypted with shared vault" });
      },
      { timeout: 4_000 },
    );

    const openedAttachment = await dev2.ctx.pod.openPrivateFile("attachment:n1");
    expect(openedAttachment?.name).toBe("contract.pdf");
    expect(openedAttachment?.mime).toBe("application/pdf");
    expect(openedAttachment?.bytes).toEqual(secretPdf);

    await dev2.appCtx.pod.put(NOTE_SPEC, { key: "n1", body: { title: "Edited on iPhone", text: "Signed by sk_2 on same slot path" } });
    await vi.waitFor(
      async () => {
        const rows = await dev1.appCtx.pod.query(NOTE_SPEC);
        expect(rows[0]?.body.title).toBe("Edited on iPhone");
      },
      { timeout: 4_000 },
    );

    activeKeys.delete(pub2);
    removedKeys.set(pub2, Date.now() + 5_000);
    const rotated = await dev1.ctx.pod.rotateVault();
    expect(rotated.currentKv).toBe(2);

    await dev1.appCtx.pod.put(NOTE_SPEC, { key: "n2", body: { title: "Post-revocation secret", text: "kv=2" } });
    await vi.waitFor(async () => {
      const held = await dev1.ctx.store.localQuery({ by: ALICE, type: SEALED_TYPE });
      expect(held.some((r) => r.body?.kv === 2)).toBe(true);
    });

    await new Promise((r) => setTimeout(r, 150));
    const dev2RowsAfterRevoke = await dev2.appCtx.pod.query(NOTE_SPEC);
    expect(dev2RowsAfterRevoke.some((r) => r.key === "n2")).toBe(false);

    const secret3 = randomSecretKey();
    const pub3 = toMultikey(publicKeyOf(secret3));
    activeKeys.add(pub3);

    const recoveredVault = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(ALICE, rotationSecret), recoveryRecip));
    const dev3 = await bootDevice({
      name: "dev3-recovered",
      secret: secret3,
      vault: recoveredVault,
      recoveryAgeIdentity: deriveRecoveryAgeIdentity(ALICE, rotationSecret),
    });

    await vi.waitFor(
      async () => {
        const rows = await dev3.appCtx.pod.query(NOTE_SPEC);
        const byKey = new Map(rows.map((r) => [r.key, r.body.title]));
        expect(byKey.get("n1")).toBe("Edited on iPhone");
        expect(byKey.get("n2")).toBe("Post-revocation secret");
      },
      { timeout: 4_000 },
    );

    await dev3.appCtx.pod.put(NOTE_SPEC, { key: "n3", body: { title: "From recovered device", text: "dev1 still active" } });
    await vi.waitFor(
      async () => {
        const rows = await dev1.appCtx.pod.query(NOTE_SPEC);
        expect(rows.find((r) => r.key === "n3")?.body.title).toBe("From recovered device");
      },
      { timeout: 4_000 },
    );
  });

  it("works offline and transparently migrates legacy signing-secret v1 me/box slots when upgraded to vaultKey", async () => {
    const secret = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
    const pub = toMultikey(publicKeyOf(secret));
    activeKeys.add(pub);

    const legacyIdentity = identityOf(ALICE, secret);
    if (!legacyIdentity.self) throw new Error("missing legacy self key");
    const legacySlotKey = await legacyIdentity.self.slot("apps");
    const legacyPlain = encode({ v: 1, legacyApp: { at: 100, on: true } });
    const legacyBox = await legacyIdentity.self.seal(legacyPlain, utf8(`${ALICE}\n${SEALED_TYPE}\n${legacySlotKey}`));

    const rot = randomRotationSecret("p256");
    const vault = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(ALICE, rot)));
    const offlineDev = await bootDevice({ name: "offline-migrator", secret, vault, offline: true });

    const { bodyCid, signRecord } = await import("@pol/zu");
    const legacyBody = { v: 1, box: legacyBox };
    const legacyHeader = await signRecord(
      { by: ALICE, type: SEALED_TYPE, key: legacySlotKey, at: 1_700_000_000_000, body: bodyCid(legacyBody) },
      secretKeySigner(secret),
    );
    await offlineDev.ctx.store.accept(legacyHeader, legacyBody);

    const appsSlot = offlineDev.sealerCtx.store.sealed("apps");
    const readBack = await appsSlot.read();
    expect(readBack).toEqual([{ v: 1, legacyApp: { at: 100, on: true } }]);

    await appsSlot.write({ v: 1, legacyApp: { at: 200, on: true } });
    const newSlotKey = await offlineDev.ctx.keys.slotOf("apps");
    expect(newSlotKey).not.toBe(legacySlotKey);
    expect(await appsSlot.read()).toEqual([{ v: 1, legacyApp: { at: 200, on: true } }]);
    const legacyRemaining = await offlineDev.ctx.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: legacySlotKey });
    expect(legacyRemaining).toHaveLength(0);
  });

  it("pulls remote rotated kv=2 keychain before syncKeychain writes, refreshes stale DidResolver caches on rotation/recovery, and opens pre-vault CAR space backups", async () => {
    const rotSecret = randomRotationSecret("p256");
    const rotSigner = rotationKey("p256", rotSecret);
    const s1 = randomSecretKey();
    const s2 = randomSecretKey();
    const s3 = randomSecretKey();
    const p1 = toMultikey(publicKeyOf(s1));
    const p2 = toMultikey(publicKeyOf(s2));
    const p3 = toMultikey(publicKeyOf(s3));

    const { did, op: genesisOp } = await createGenesis({ rotation: rotSigner, zuKeys: [p1, p2] });
    const auditLog: AuditEntry[] = [
      { did, operation: genesisOp, cid: operationCid(genesisOp), nullified: false, createdAt: new Date(1_700_000_000_000).toISOString() },
    ];
    let latestOp: PlcOperation = genesisOp;

    const dirOrigin = "http://plc.local.test";
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${dirOrigin}/${did}/log/audit`) {
        return new Response(JSON.stringify(auditLog), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `${dirOrigin}/${did}/log/last`) {
        return new Response(JSON.stringify(latestOp), { status: 200, headers: { "content-type": "application/json" } });
      }
      return origFetch(input, init);
    });

    try {
      const localActive = new Set([p1, p2]);
      const localRemoved = new Map<string, number>();
      handle = createHandler({
        storage,
        live,
        keys: {
          isKeyOf: (by, pub, at) => {
            if (by !== did) return false;
            if (localActive.has(pub)) return true;
            const rem = localRemoved.get(pub);
            return rem !== undefined && BigInt(at) <= BigInt(rem);
          },
          isCurrentKey: (by, pub) => by === did && localActive.has(pub),
        },
      });

      const recoveryAgeId = deriveRecoveryAgeIdentity(did, rotSecret);
      const recoveryRecip = await identityToRecipient(recoveryAgeId);
      const initialRing = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(did, rotSecret), recoveryRecip));

      const makeRealDev = async (name: string, secret: Uint8Array, vault?: Uint8Array, recAge?: string, delayMs = 0) => {
        let appCtx: Context | undefined;
        const booted = await boot(
          {
            name,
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
                      config: { origin: ORIGIN, deadlineMs: 2_000, downAfterMs: 300, retryBaseMs: 10, retryMaxMs: 50 },
                    },
                  },
                  {
                    op: "insert",
                    row: {
                      id: "store",
                      name: "@pol/device/store",
                      config: { directory: dirOrigin, dev: true, keep: "memory", did: { ttlMs: 300_000 } },
                    },
                  },
                  { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory", tickMs: 25, recheckMs: 50 } } },
                  {
                    op: "insert",
                    row: {
                      id: "sync",
                      name: "@pol/device/sync",
                      config: { firstReadMs: 500, settleMs: 40, tickMs: 25, live: true, liveJitterMs: 0, liveSpreadMs: 0 },
                    },
                  },
                  { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "City A" } } },
                  {
                    op: "insert",
                    row: {
                      id: "places",
                      name: "@pol/places",
                      config: { home: CITY_A, current: CITY_A, anchor: CITY_A, key: "", background: false, dev: true },
                    },
                  },
                  {
                    op: "insert",
                    row: {
                      id: "pod",
                      name: "@pol/pod",
                      config: { anchor: CITY_A },
                      intercept: { keys: { types: [SEALED_TYPE] }, files: { write: ["application/octet-stream"] } },
                    },
                  },
                  { op: "insert", row: { id: "data", name: "@pol/device/data", config: { keep: "memory" } } },
                  {
                    op: "insert",
                    row: {
                      id: "notes-app",
                      name: "@app/notes",
                      intercept: { data: { read: ["note/item", "local/draft"], write: ["note/item", "local/draft"] } },
                    },
                  },
                ],
              },
            ],
          },
          [],
          {
            modules: {
              ...deviceModules,
              "@pol/places": async () => PlacesService,
              "@pol/pod": async () => PodService,
              "@app/notes": async () => ({
                name: "notes",
                inject: ["pod", "data"],
                apply(c: Context) {
                  appCtx = c;
                },
              }),
            },
          },
        );
        stops.push(() => booted.dispose());
        booted.ctx.on("link/fetch", async (req) => {
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
          return handle(req);
        });
        booted.ctx.keys.load(identityOf(did, secret, vault, recAge));
        if (!appCtx) throw new Error("missing appCtx");
        return { ctx: booted.ctx, appCtx };
      };

      const legacyDev = await makeRealDev("legacy-exporter", s1);
      await legacyDev.appCtx.pod.put({ type: "local/draft", reach: "device" }, { key: "d1", body: { title: "Pre-vault local draft" } });
      const legacyCarChunks = await legacyDev.ctx.pod.exportCar({ includeLocalData: true });
      const totalLen = legacyCarChunks.reduce((n, c) => n + c.length, 0);
      const legacyCarBytes = new Uint8Array(totalLen);
      let offset = 0;
      for (const c of legacyCarChunks) {
        legacyCarBytes.set(c, offset);
        offset += c.length;
      }

      const dev1 = await makeRealDev("dev1", s1, initialRing);
      await dev1.ctx.pod.syncKeychain();
      expect((await dev1.ctx.store.resolver.identity(did)).keys).toEqual([p1, p2]);

      const revokeOp = await updateOperation(latestOp, { zuKeys: [p1] }, rotSigner);
      latestOp = revokeOp;
      auditLog.push({
        did,
        operation: revokeOp,
        cid: operationCid(revokeOp),
        nullified: false,
        createdAt: new Date(Date.now() + 5_000).toISOString(),
      });
      localActive.delete(p2);
      localRemoved.set(p2, Date.now() + 5_000);

      await dev1.ctx.pod.rotateVault();
      await dev1.appCtx.pod.put(NOTE_SPEC, { key: "rot-note", body: { title: "Rotated kv=2 secret" } });
      await vi.waitFor(async () => {
        const [tip] = await dev1.ctx.store.localQuery({ by: did, type: SEALED_TYPE, key: "keychain" });
        expect(tip?.body?.kv).toBe(2);
        expect(tip?.body?.pubs).toEqual([p1]);
      });

      const appendOp = await updateOperation(latestOp, { zuKeys: [p1, p3] }, rotSigner);
      latestOp = appendOp;
      auditLog.push({
        did,
        operation: appendOp,
        cid: operationCid(appendOp),
        nullified: false,
        createdAt: new Date(Date.now() + 10_000).toISOString(),
      });
      localActive.add(p3);

      const dev3InitialVault = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(did, rotSecret), recoveryRecip));
      const dev3 = await makeRealDev("dev3-slow-net", s3, dev3InitialVault, recoveryAgeId, 35);
      const syncedRing = await dev3.ctx.pod.syncKeychain();
      expect(syncedRing?.currentKv).toBe(2);

      await vi.waitFor(
        async () => {
          const rows = await dev3.appCtx.pod.query(NOTE_SPEC);
          expect(rows.find((r) => r.key === "rot-note")?.body.title).toBe("Rotated kv=2 secret");
        },
        { timeout: 4_000 },
      );

      const [dev3Tip] = await dev3.ctx.store.localQuery({ by: did, type: SEALED_TYPE, key: "keychain" });
      expect(dev3Tip?.body?.kv).toBe(2);
      expect(dev3Tip?.body?.pubs).toEqual([p1, p3].sort());

      const importedOnDev1 = await dev1.ctx.pod.importArchive(legacyCarBytes, { syncToCity: false });
      expect(importedOnDev1.refused).toEqual([]);
      expect(importedOnDev1.localItemsRestored).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("defends against backdated revoked-key me/box wipes on host and forged age keychain hijacks or non-monotonic downgrades", async () => {
    const rotSecret = randomRotationSecret("p256");
    const recoveryAgeId = deriveRecoveryAgeIdentity(ALICE, rotSecret);
    const recoveryRecip = await identityToRecipient(recoveryAgeId);
    const honestRoot = deriveVaultKey(ALICE, rotSecret);
    const honestRing = createVaultKeyring(honestRoot, recoveryRecip);

    const sMac = randomSecretKey();
    const pMac = toMultikey(publicKeyOf(sMac));
    const sStolen = randomSecretKey();
    const pStolen = toMultikey(publicKeyOf(sStolen));

    activeKeys.add(pMac);
    activeKeys.add(pStolen);

    const mac = await bootDevice({ name: "mac-defend", secret: sMac, vault: encodeVaultKeyring(honestRing) });
    await mac.ctx.pod.syncKeychain();
    await mac.appCtx.pod.put(NOTE_SPEC, { key: "n1", body: { title: "Protected Note" } });
    await mac.ctx.sync.now();

    const [kv1Tip] = await mac.ctx.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: "keychain" });
    expect(kv1Tip).toBeDefined();

    const revokeAt = Number(kv1Tip?.header.at ?? Date.now()) + 10_000;
    activeKeys.delete(pStolen);
    removedKeys.set(pStolen, revokeAt);

    await mac.ctx.pod.rotateVault();
    await mac.ctx.sync.now();
    expect(mac.ctx.keys.kv()).toBe(2);

    const attackerKnownSecret = new Uint8Array(32).fill(0xee);
    const forgedRing = {
      currentKv: 999,
      namingSecret: new Uint8Array(32).fill(0xaa),
      keys: { 999: attackerKnownSecret },
    };
    const forgedAge = await sealVaultKeychain(forgedRing, [zuPubToAgeRecipient(pMac)]);
    const forgedBody = {
      v: 2,
      kind: "keychain",
      kv: 999,
      pubs: [pMac],
      age: forgedAge,
    };
    const forgedBodyCid = bodyCid(forgedBody);
    const backdatedAt = revokeAt - 100;
    const forgedHeader = await signRecord(
      {
        by: ALICE,
        type: SEALED_TYPE,
        key: "keychain",
        at: backdatedAt,
        prev: kv1Tip ? [kv1Tip.cid] : [],
        body: forgedBodyCid,
      },
      secretKeySigner(sStolen),
    );
    const forgedCid = recordCid(forgedHeader).toString();

    const hostDeliverRes = await handle(
      new Request(`${ORIGIN}/.well-known/zu-recs`, {
        method: "POST",
        headers: { "content-type": "application/cbor" },
        body: encode({ recs: [forgedHeader], blocks: { [forgedBodyCid.toString()]: forgedBody } }).slice(),
      }),
    );
    const hostAnswer = decode(new Uint8Array(await hostDeliverRes.arrayBuffer())) as { stat: Record<string, string> };
    expect(hostAnswer.stat[forgedCid]).not.toBe("ok");

    const backdatedTombstone = await signRecord(
      {
        by: ALICE,
        type: SEALED_TYPE,
        key: "keychain",
        at: backdatedAt + 1,
        prev: kv1Tip ? [kv1Tip.cid] : [],
        body: null,
      },
      secretKeySigner(sStolen),
    );
    const tombCid = recordCid(backdatedTombstone).toString();
    const tombRes = await handle(
      new Request(`${ORIGIN}/.well-known/zu-recs`, {
        method: "POST",
        headers: { "content-type": "application/cbor" },
        body: encode({ recs: [backdatedTombstone], blocks: {} }).slice(),
      }),
    );
    const tombAnswer = decode(new Uint8Array(await tombRes.arrayBuffer())) as { stat: Record<string, string> };
    expect(tombAnswer.stat[tombCid]).not.toBe("ok");

    await mac.ctx.store.acceptAll([{ header: forgedHeader, body: forgedBody }]);
    await mac.ctx.pod.syncKeychain({ pulled: true });
    expect(mac.ctx.keys.kv()).toBe(2);
    expect(mac.ctx.keys.vaultKeyring()?.namingSecret).toEqual(honestRoot);
    expect(mac.ctx.keys.vaultKeyring()?.recoveryRecipient).toBe(recoveryRecip);

    const nonMonotonicHeaderBody = {
      v: 2,
      kind: "keychain",
      kv: 50,
      pubs: [pMac],
      age: forgedAge,
    };
    const nonMonotonicCid = bodyCid(nonMonotonicHeaderBody);
    const nonMonotonicHeader = await signRecord(
      {
        by: ALICE,
        type: SEALED_TYPE,
        key: "keychain",
        at: Date.now() + 20_000,
        prev: kv1Tip ? [kv1Tip.cid] : [],
        body: nonMonotonicCid,
      },
      secretKeySigner(sMac),
    );
    await mac.ctx.store.acceptAll([{ header: nonMonotonicHeader, body: nonMonotonicHeaderBody }]);
    await mac.ctx.pod.syncKeychain({ pulled: true });
    expect(mac.ctx.keys.kv()).toBe(2);
    expect(mac.ctx.keys.vaultKeyring()?.namingSecret).toEqual(honestRoot);
    expect(mac.ctx.keys.vaultKeyring()?.recoveryRecipient).toBe(recoveryRecip);
  });

  it("isolates in-memory self-table state across account switches and rejects cross-slot pod.row spoofing", async () => {
    const bobDid = "did:zu:bobbobbobbobbobbobbobbob";
    const sAlice = randomSecretKey();
    const pAlice = toMultikey(publicKeyOf(sAlice));
    const sBob = randomSecretKey();
    const pBob = toMultikey(publicKeyOf(sBob));
    activeKeys.add(pAlice);

    const shared = await bootDevice({
      name: "shared-runtime",
      secret: sAlice,
      vault: encodeVaultKeyring(createVaultKeyring(deriveVaultKey(ALICE, randomRotationSecret("p256")))),
      offline: true,
    });
    shared.ctx.on("store/is-key", (by, pub) => (by === bobDid && pub === pBob ? Promise.resolve(true) : undefined));

    await shared.appCtx.pod.put(NOTE_SPEC, { key: "alice-only", body: { title: "Alice Top Secret" } });
    expect((await shared.appCtx.pod.query(NOTE_SPEC)).map((r) => r.key)).toEqual(["alice-only"]);

    const spoofSlot = shared.sealerCtx.store.sealed("apps");
    await spoofSlot.write({
      v: 2,
      kind: "pod.row",
      type: "note/item",
      row: {
        key: "spoofed-from-apps-slot",
        cl: 1,
        at: Date.now() + 1_000,
        cols: { title: 1 },
        body: { title: "Injected via wrong me/box slot" },
      },
    });
    const currentRing = shared.ctx.keys.vaultKeyring();
    if (currentRing) shared.ctx.keys.adoptKeyring(currentRing);
    await vi.waitFor(async () => {
      expect((await shared.appCtx.pod.query(NOTE_SPEC)).map((r) => r.key)).toEqual(["alice-only"]);
    });

    const bobVault = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(bobDid, randomRotationSecret("p256"))));
    shared.ctx.keys.load(identityOf(bobDid, sBob, bobVault));
    await vi.waitFor(async () => {
      expect(await shared.appCtx.pod.query(NOTE_SPEC)).toEqual([]);
    });

    await shared.appCtx.pod.put(NOTE_SPEC, { key: "bob-only", body: { title: "Bob Private Note" } });
    expect((await shared.appCtx.pod.query(NOTE_SPEC)).map((r) => r.key)).toEqual(["bob-only"]);
  });

  it("scrubs transient recoveryAge after keychain enrollment and cuts off revoked zu-live streams so later revocation preserves forward secrecy", async () => {
    const rotSecret = randomRotationSecret("p256");
    const recoveryAgeId = deriveRecoveryAgeIdentity(ALICE, rotSecret);
    const recoveryRecip = await identityToRecipient(recoveryAgeId);
    const rootKey = deriveVaultKey(ALICE, rotSecret);

    const s0 = randomSecretKey();
    const p0 = toMultikey(publicKeyOf(s0));
    activeKeys.add(p0);
    const dev0 = await bootDevice({
      name: "dev0-survivor",
      secret: s0,
      vault: encodeVaultKeyring(createVaultKeyring(rootKey, recoveryRecip)),
    });
    await dev0.ctx.pod.syncKeychain();

    const sRecovered = randomSecretKey();
    const pRecovered = toMultikey(publicKeyOf(sRecovered));
    activeKeys.add(pRecovered);
    const devRecovered = await bootDevice({
      name: "dev1-recovered-then-revoked",
      secret: sRecovered,
      vault: encodeVaultKeyring(createVaultKeyring(rootKey, recoveryRecip)),
      recoveryAgeIdentity: recoveryAgeId,
    });
    await devRecovered.ctx.pod.syncKeychain();
    await devRecovered.ctx.sync.now();

    activeKeys.delete(pRecovered);
    removedKeys.set(pRecovered, Date.now() + 2_000);
    await dev0.ctx.pod.rotateVault();
    await dev0.appCtx.pod.put(NOTE_SPEC, { key: "post-revoke", body: { title: "Must Stay Secret From Revoked Recovered Device" } });
    await dev0.ctx.sync.now();

    expect(devRecovered.ctx.keys.kv()).toBe(1);
    const leakedRows = await devRecovered.appCtx.pod.query(NOTE_SPEC);
    expect(leakedRows.some((r) => r.key === "post-revoke")).toBe(false);
  });

  it("retains recoveryAge across offline/failed initial sync and resolves newly appended keys immediately under production refreshMs=10s", async () => {
    const rotSecret = randomRotationSecret("p256");
    const rotSigner = rotationKey("p256", rotSecret);
    const s1 = randomSecretKey();
    const s2 = randomSecretKey();
    const p1 = toMultikey(publicKeyOf(s1));
    const p2 = toMultikey(publicKeyOf(s2));

    const { did, op: genesisOp } = await createGenesis({ rotation: rotSigner, zuKeys: [p1] });
    const auditLog: AuditEntry[] = [
      { did, operation: genesisOp, cid: operationCid(genesisOp), nullified: false, createdAt: new Date(1_700_000_000_000).toISOString() },
    ];
    let latestOp: PlcOperation = genesisOp;
    const dirOrigin = "http://plc.prod-refresh.test";
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${dirOrigin}/${did}/log/audit`) {
        return new Response(JSON.stringify(auditLog), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `${dirOrigin}/${did}/log/last`) {
        return new Response(JSON.stringify(latestOp), { status: 200, headers: { "content-type": "application/json" } });
      }
      return origFetch(input, init);
    });

    try {
      const hostResolver = new DidResolver({ directory: dirOrigin });
      handle = createHandler({
        storage,
        live,
        keys: {
          isKeyOf: (by, pub, at) => hostResolver.isKeyOf(by, pub, at),
          isCurrentKey: (by, pub) => hostResolver.isCurrentKey(by, pub),
        },
      });

      const recoveryAgeId = deriveRecoveryAgeIdentity(did, rotSecret);
      const recoveryRecip = await identityToRecipient(recoveryAgeId);
      const initialVault = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(did, rotSecret), recoveryRecip));

      let blockDev2Host = false;
      const bootProdDev = async (name: string, secret: Uint8Array, vault: Uint8Array, recAge?: string, gate?: () => boolean) => {
        let appCtx: Context | undefined;
        const booted = await boot(
          {
            name,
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
                      config: { origin: ORIGIN, deadlineMs: 1_500, downAfterMs: 200, retryBaseMs: 10, retryMaxMs: 40 },
                    },
                  },
                  {
                    op: "insert",
                    row: {
                      id: "store",
                      name: "@pol/device/store",
                      config: { directory: dirOrigin, dev: true, keep: "memory", did: { ttlMs: 300_000 } },
                    },
                  },
                  { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory", tickMs: 25, recheckMs: 50 } } },
                  {
                    op: "insert",
                    row: {
                      id: "sync",
                      name: "@pol/device/sync",
                      config: { firstReadMs: 300, settleMs: 40, tickMs: 25, live: false, liveJitterMs: 0, liveSpreadMs: 0 },
                    },
                  },
                  { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "City A" } } },
                  {
                    op: "insert",
                    row: {
                      id: "places",
                      name: "@pol/places",
                      config: { home: CITY_A, current: CITY_A, anchor: CITY_A, key: "", background: false, dev: true },
                    },
                  },
                  {
                    op: "insert",
                    row: {
                      id: "pod",
                      name: "@pol/pod",
                      config: { anchor: CITY_A },
                      intercept: { keys: { types: [SEALED_TYPE] }, files: { write: ["application/octet-stream"] } },
                    },
                  },
                  { op: "insert", row: { id: "data", name: "@pol/device/data", config: { keep: "memory" } } },
                  {
                    op: "insert",
                    row: {
                      id: "notes-app",
                      name: "@app/notes",
                      intercept: { data: { read: ["note/item"], write: ["note/item"] } },
                    },
                  },
                ],
              },
            ],
          },
          [],
          {
            modules: {
              ...deviceModules,
              "@pol/places": async () => PlacesService,
              "@pol/pod": async () => PodService,
              "@app/notes": async () => ({
                name: "notes",
                inject: ["pod", "data"],
                apply(c: Context) {
                  appCtx = c;
                },
              }),
            },
          },
        );
        stops.push(() => booted.dispose());
        booted.ctx.on("link/fetch", async (req) => {
          if (gate?.()) return new Response("Service Unavailable", { status: 503 });
          return handle(req);
        });
        booted.ctx.keys.load(identityOf(did, secret, vault, recAge));
        if (!appCtx) throw new Error("missing appCtx");
        return { ctx: booted.ctx, appCtx };
      };

      const dev1 = await bootProdDev("prod-dev1", s1, initialVault);
      await dev1.ctx.pod.syncKeychain();
      await dev1.ctx.pod.rotateVault();
      await dev1.appCtx.pod.put(NOTE_SPEC, { key: "kv2-only", body: { title: "Must survive offline recovery" } });
      await dev1.ctx.sync.now();

      const appendOp = await updateOperation(latestOp, { zuKeys: [p1, p2] }, rotSigner);
      latestOp = appendOp;
      auditLog.push({
        did,
        operation: appendOp,
        cid: operationCid(appendOp),
        nullified: false,
        createdAt: new Date(1_700_000_005_000).toISOString(),
      });

      blockDev2Host = true;
      const dev2 = await bootProdDev("prod-dev2-recover", s2, initialVault, recoveryAgeId, () => blockDev2Host);
      await dev2.ctx.pod.syncKeychain();
      expect(await dev2.ctx.store.localQuery({ by: did, type: SEALED_TYPE, key: "keychain" })).toEqual([]);

      blockDev2Host = false;
      await dev2.ctx.sync.now();
      await vi.waitFor(
        async () => {
          expect(dev2.ctx.keys.kv()).toBe(2);
          const rows = await dev2.appCtx.pod.query(NOTE_SPEC);
          expect(rows.find((r) => r.key === "kv2-only")?.body.title).toBe("Must survive offline recovery");
          const [tip] = await dev2.ctx.store.localQuery({ by: did, type: SEALED_TYPE, key: "keychain" });
          expect(tip?.body?.kv).toBe(2);
          expect(tip?.body?.pubs).toEqual([p1, p2].sort());
        },
        { timeout: 4_000 },
      );

      await dev2.appCtx.pod.put(NOTE_SPEC, { key: "dev2-immediate-write", body: { title: "Accepted within <10s refreshMs" } });
      await dev2.ctx.sync.now();
      expect(dev2.ctx.sync.status().refused).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
