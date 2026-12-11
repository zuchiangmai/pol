import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot, type Profile } from "@pol/boot";
import { deviceModules, identityOf, SEALED_TYPE } from "@pol/device";
import { createHandler, deliver, Storage, staticKeys } from "@pol/host";
import {
  blobRef,
  bodyCid,
  decode,
  decodeVaultKeyring,
  deriveInitialVault,
  encode,
  findBlobRefs,
  fromHex,
  recordCid,
  signRecord,
  utf8,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";

const ALICE_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const ROTATION_SEED = fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const NOWHERE = "http://127.0.0.1:9";
const aliceId = identityOf(ALICE, ALICE_SEED);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function bootLocalDevice() {
  let pluginCtx: Context | undefined;
  const profile: Profile = {
    name: "test-sealed-frontier",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
          { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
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
              id: "sealer",
              name: "test/sealer",
              intercept: { keys: { types: [SEALED_TYPE] } },
            },
          },
        ],
      },
    ],
  };
  const app = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "test/sealer": async () => ({
        name: "test-sealer",
        inject: ["store", "keys"],
        apply(ctx: Context) {
          pluginCtx = ctx;
        },
      }),
    },
  });
  stops.push(() => app.dispose());
  app.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
  app.ctx.keys.load(aliceId);
  if (!pluginCtx) throw new Error("missing plugin context");
  return { root: app.ctx, ctx: pluginCtx };
}

describe("sealedSlot causal frontier and scoped watching", () => {
  it("decrypts only causal maximal frontier heads instead of every historical version", async () => {
    const { root, ctx } = await bootLocalDevice();
    const slot = ctx.store.sealed("apps");

    for (let i = 1; i <= 25; i++) {
      await slot.write({ v: 1, step: i });
    }

    const openSpy = vi.spyOn(root.keys, "openOwn");
    const linear = await slot.read();
    expect(linear).toEqual([{ v: 1, step: 25 }]);
    expect(openSpy).toHaveBeenCalledTimes(1);

    const slotKey = await root.keys.slotOf("apps");
    const allHeld = await root.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: slotKey, all: true });
    expect(allHeld).toHaveLength(25);
    const parentOfLatest = allHeld[1];
    if (!parentOfLatest) throw new Error("missing parent version");

    const bound = utf8(`${ALICE}\n${SEALED_TYPE}\n${slotKey}`);
    const forkBox = await root.keys.sealOwn(encode({ v: 1, step: 250 }), bound);
    const forkBody = { v: 1, box: forkBox };
    const forkHeader = await signRecord(
      {
        by: ALICE,
        type: SEALED_TYPE,
        key: slotKey,
        at: Number(allHeld[0]?.header.at ?? 0) + 5,
        prev: [recordCid(parentOfLatest.header)],
        body: bodyCid(forkBody),
      },
      aliceId.signer,
    );
    await root.store.accept(forkHeader, forkBody);

    openSpy.mockClear();
    const forked = await slot.read();
    expect(forked).toEqual([
      { v: 1, step: 250 },
      { v: 1, step: 25 },
    ]);
    expect(openSpy).toHaveBeenCalledTimes(2);
  });

  it("wakes only watchers of the mutated slot key", async () => {
    const { ctx } = await bootLocalDevice();
    const appsSlot = ctx.store.sealed("apps");
    const placesSlot = ctx.store.sealed("places");

    let appsWakes = 0;
    let placesWakes = 0;
    const offApps = appsSlot.watch(() => {
      appsWakes++;
    });
    const offPlaces = placesSlot.watch(() => {
      placesWakes++;
    });

    await placesSlot.write({ v: 1, seq: 1 });
    await placesSlot.write({ v: 1, seq: 2 });
    await placesSlot.write({ v: 1, seq: 3 });
    await new Promise((r) => setTimeout(r, 20));

    expect(placesWakes).toBe(3);
    expect(appsWakes).toBe(0);

    offApps();
    offPlaces();
  });

  it("does not resurrect tombstoned legacy or current me/box slots in read()", async () => {
    const { root, ctx } = await bootLocalDevice();
    const appsSlot = ctx.store.sealed("apps");

    await appsSlot.write({ v: 1, legacyOnly: true });
    const legacyKey = await root.keys.slotOf("apps");
    const [legacyHeld] = await root.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: legacyKey });
    if (!legacyHeld?.body) throw new Error("expected legacy body");
    const pinHeader = await signRecord(
      { by: ALICE, type: SEALED_TYPE, key: "other-slot", at: Number(legacyHeld.header.at) + 1, body: bodyCid(legacyHeld.body) },
      aliceId.signer,
    );
    await root.store.accept(pinHeader, legacyHeld.body);
    expect(await appsSlot.read()).toEqual([{ v: 1, legacyOnly: true }]);

    const vaultBytes = await deriveInitialVault(ALICE, ROTATION_SEED);
    const ring = decodeVaultKeyring(vaultBytes);
    if (!ring) throw new Error("expected vault keyring");
    root.keys.adoptKeyring(ring);

    const nextKey = await root.keys.slotOf("apps");
    expect(nextKey).not.toBe(legacyKey);
    expect(await root.keys.legacySlotOf("apps")).toBe(legacyKey);

    await appsSlot.write({ v: 1, migrated: true });
    expect(await root.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: legacyKey })).toEqual([]);
    expect(await appsSlot.read()).toEqual([{ v: 1, migrated: true }]);

    await ctx.store.remove({ type: SEALED_TYPE, key: nextKey });
    expect(await appsSlot.read()).toEqual([]);
  });

  it("exposes embedded BlobRefs on outer me/box body automatically so host accepts zu-blob uploads without 403", async () => {
    const { root, ctx } = await bootLocalDevice();
    const slot = ctx.store.sealed("self:post/draft:d1");

    const imgBytes = utf8("draft-cover-image-bytes");
    const extraBytes = utf8("explicit-extra-blob");
    const imgRef = blobRef(imgBytes, "image/png");
    const extraRef = blobRef(extraBytes, "application/octet-stream");

    await slot.write({ v: 1, row: { title: "Draft", cover: imgRef, gallery: [imgRef] } }, [imgRef, extraRef]);

    const slotKey = await root.keys.slotOf("self:post/draft:d1");
    const [held] = await root.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: slotKey });
    if (!held?.body) throw new Error("expected sealed me/box body");
    expect(findBlobRefs(held.body).map((b) => b.ref.toString())).toEqual([imgRef.ref.toString(), extraRef.ref.toString()]);

    const slotImplicit = ctx.store.sealed("self:post/draft:d2");
    await slotImplicit.write({ v: 1, row: { title: "Implicit", cover: imgRef } });
    const implicitKey = await root.keys.slotOf("self:post/draft:d2");
    const [implicitHeld] = await root.store.localQuery({ by: ALICE, type: SEALED_TYPE, key: implicitKey });
    if (!implicitHeld?.body) throw new Error("expected implicit me/box body");
    expect(findBlobRefs(implicitHeld.body).map((b) => b.ref.toString())).toEqual([imgRef.ref.toString()]);

    const hostDir = mkdtempSync(join(tmpdir(), "pol-sealed-blob-host-"));
    const storage = new Storage(hostDir);
    stops.push(async () => {
      storage.close();
      rmSync(hostDir, { recursive: true, force: true });
    });
    const opts = { storage, keys: staticKeys({ [ALICE]: [aliceId.signer.pub] }) };
    const handler = createHandler(opts);
    await deliver(
      opts,
      decode(encode({ recs: [implicitHeld.header], blocks: { [bodyCid(implicitHeld.body).toString()]: implicitHeld.body } })),
    );
    const putRes = await handler(
      new Request(`http://host.test/.well-known/zu-blob/${imgRef.ref}`, { method: "PUT", body: imgBytes.slice() }),
    );
    expect(putRes.status).toBe(201);
  });
});
