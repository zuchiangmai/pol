import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot, type Profile } from "@pol/boot";
import { identityOf } from "@pol/contract/identity";
import { deviceModules, SEALED_TYPE } from "@pol/device";
import { createHandler, LiveBus, Storage } from "@pol/host";
import { PlacesService } from "@pol/places";
import {
  createVaultKeyring,
  deriveRecoveryAgeIdentity,
  deriveVaultKey,
  encode,
  encodeVaultKeyring,
  fromHex,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  secretKeySigner,
  toMultikey,
  utf8,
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
  }) {
    let appCtx: Context | undefined;
    let sealerCtx: Context | undefined;
    const origin = opts.offline ? NOWHERE : ORIGIN;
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
                config: { origin, deadlineMs: 1_500, downAfterMs: 100, retryBaseMs: 10, retryMaxMs: 50 },
              },
            },
            {
              op: "insert",
              row: {
                id: "store",
                name: "@pol/device/store",
                config: { directory: NOWHERE, dev: true, keep: "memory" },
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
          inject: ["pod"],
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
      booted.ctx.on("link/fetch", (req) => handle(req));
    }
    booted.ctx.on("store/is-key", async (by, pub, at) => {
      if (by !== ALICE) return false;
      if (activeKeys.has(pub)) return true;
      const removedAt = removedKeys.get(pub);
      return removedAt !== undefined && BigInt(at) <= BigInt(removedAt);
    });
    booted.ctx.on("pod/current-keys", () => [...activeKeys]);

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
});
