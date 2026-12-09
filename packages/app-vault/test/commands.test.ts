import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { boot, type Profile } from "@pol/boot";
import { deviceModules, identityOf } from "@pol/device";
import { PodService } from "@pol/pod";
import { bodyCid, decodeVaultKeyring, deriveInitialVault, fromHex, signRecord } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { vaultCommands } from "../src/commands.ts";
import * as vaultPlugin from "../src/index.ts";
import type { VaultModel } from "../src/model.ts";

const ALICE_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b3269197b3269131cae7f60");
const ALICE_ROT = new Uint8Array(32).fill(7);
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const NOWHERE = "http://127.0.0.1:9";

const aliceId = identityOf(ALICE, ALICE_SEED);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function makeDevice() {
  const profile: Profile = {
    name: "test-vault-commands",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
          { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
          { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
          { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
          { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
          { op: "insert", row: { id: "projections", name: "@pol/device/projections" } },
          { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY, label: "Chiang Mai" } } },
          { op: "insert", row: { id: "clock", name: "@pol/device/clock" } },
          {
            op: "insert",
            row: {
              id: "pod",
              name: "@pol/pod",
              intercept: { keys: { types: ["me/box"] }, files: { write: ["application/octet-stream"] } },
            },
          },
          { op: "insert", row: { id: "app-vault", name: "@pol/app-vault" } },
        ],
      },
    ],
  };

  const app = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/pod": async () => PodService,
      "@pol/app-vault": async () => vaultPlugin,
    },
  });
  stops.push(() => app.dispose());
  await app.ctx.store.ready;
  const model = app.ctx.get("model.vault") as VaultModel;
  return { app, model };
}

test("vault commands pass checkCommandSchemas, checkCommandsOffline, and mark rotateKey confirm: true", async () => {
  const { model } = await makeDevice();
  expect(checkCommandSchemas("vault", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("vault", model.commands)).toEqual([]);
  expect(model.commands.rotateKey.confirm).toBe(true);
});

test("vault CAR export -> clean device import round-trip and rotateKey execution", async () => {
  const src = await makeDevice();
  const initialVaultBytes = await deriveInitialVault(ALICE, ALICE_ROT);
  const initialRing = decodeVaultKeyring(initialVaultBytes);
  if (!initialRing) throw new Error("expected initial vault keyring");
  src.app.ctx.keys.load(aliceId);
  src.app.ctx.keys.adoptKeyring(initialRing);
  src.app.ctx.on("store/is-key", async (did, pub) => did === ALICE && pub === aliceId.signer.pub);

  const body = { text: "vault round-trip" };
  const signed = await signRecord(
    {
      by: ALICE,
      type: "pol/note",
      key: "n1",
      to: CITY,
      at: 1_795_000_000_000,
      prev: [],
      body: bodyCid(body),
    },
    aliceId.signer,
  );
  await src.app.ctx.store.accept(signed, body);

  const status = await src.model.commands.status.run({});
  expect(status.ok).toBe(true);
  if (!status.ok) return;
  expect(status.data.me).toBe(ALICE);

  const exported = await src.model.commands.exportCar.run({ scope: "mine", includeFiles: true, includeLocalData: true });
  expect(exported.ok).toBe(true);
  if (!exported.ok) return;
  expect(exported.data.bytes).toBeInstanceOf(Uint8Array);
  expect(exported.data.byteLength).toBeGreaterThan(0);

  const readable = await src.model.commands.exportReadable.run({ scope: "mine" });
  expect(readable.ok).toBe(true);
  if (readable.ok) expect(readable.data.json).toContain("vault round-trip");

  const dst = await makeDevice();
  dst.app.ctx.keys.load(aliceId);
  dst.app.ctx.keys.adoptKeyring(initialRing);
  dst.app.ctx.on("store/is-key", async (did, pub) => did === ALICE && pub === aliceId.signer.pub);

  const preview = await dst.model.commands.previewArchive.run({ bytes: exported.data.bytes });
  expect(preview.ok).toBe(true);
  if (preview.ok) expect(preview.data.totalItems).toBeGreaterThan(0);

  const imported = await dst.model.commands.importCar.run({ bytes: exported.data.bytes, syncToCity: true });
  expect(imported.ok).toBe(true);
  if (imported.ok) {
    expect(imported.data.format).toBe("car");
    expect(imported.data.recordsKept).toBeGreaterThanOrEqual(1);
  }

  const verified = await dst.model.commands.verify.run({});
  expect(verified.ok).toBe(true);
  if (verified.ok) expect(verified.data.failed).toEqual([]);

  const missingEntry = await dst.model.commands.inspect.run({ id: "rec:does-not-exist" });
  expect(missingEntry.ok).toBe(false);
  if (!missingEntry.ok) {
    expect(missingEntry.error.code).toBe("not_found");
    expect(missingEntry.error.nextStep).toBeTruthy();
  }

  const rotated = await src.model.commands.rotateKey.run({});
  expect(rotated.ok).toBe(true);
  if (rotated.ok) {
    expect(rotated.data.currentKv).toBe(2);
    expect(rotated.data.versions).toBe(2);
    expect(initialRing.currentKv).toBe(1);
  }
});

test("vault commands declare ret schemas, enforce runtime ret validation, and paginate verify failures", async () => {
  const { model } = await makeDevice();
  for (const spec of Object.values(model.commands)) {
    expect(spec.ret?.type).toBe("map");
  }

  const stubbed: ReturnType<typeof vaultCommands> = Reflect.apply(vaultCommands, undefined, [
    {
      verifyAll: async () => ({
        passed: 4,
        unchecked: 1,
        failed: [
          { id: "cid-1", type: "pol/note", why: "bad 1" },
          { id: "cid-2", type: "pol/note", why: "bad 2" },
          { id: "cid-3", type: "pol/note", why: "bad 3" },
        ],
      }),
      exportReadable: async () => JSON.parse("42"),
    },
  ]);

  const v1 = await stubbed.verify.run({ limit: 2 });
  expect(v1.ok).toBe(true);
  if (!v1.ok) return;
  expect(v1.data.passed).toBe(4);
  expect(v1.data.failed.map((f) => f.id)).toEqual(["cid-1", "cid-2"]);
  expect(v1.data.nextCursor).toBe("cid-2");

  const v2 = await stubbed.verify.run({ limit: 2, cursor: v1.data.nextCursor ?? "" });
  expect(v2.ok).toBe(true);
  if (!v2.ok) return;
  expect(v2.data.failed.map((f) => f.id)).toEqual(["cid-3"]);
  expect(v2.data.nextCursor).toBeUndefined();

  const rejected = await stubbed.exportReadable.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});
