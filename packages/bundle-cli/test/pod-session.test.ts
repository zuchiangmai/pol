import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PolLoader } from "@pol/boot";
import { DataService, FileService, identityOf, KeyService, RecordClient } from "@pol/device";
import { NodeStorageService } from "@pol/device/node-storage";
import { Context } from "cordis";
import { expect, onTestFinished, test } from "vitest";
import * as podSessionPlugin from "../src/pod-session.ts";

const ALICE = "did:zu:account00000000000000001";
const BOB = "did:zu:account00000000000000002";
const CAROL = "did:zu:account00000000000000003";
const CITY_A = "did:zu:city00000000000000000001";
const CITY_B = "did:zu:city00000000000000000002";

async function mountPodSessionHost(dir: string, city: string): Promise<Context> {
  const ctx = new Context();
  onTestFinished(() => ctx.fiber.dispose());
  await ctx.use(PolLoader, {
    modules: {
      "@pol/device/node-storage": async () => ({ default: NodeStorageService }),
      "@pol/device/keys": async () => ({ default: KeyService }),
      "@pol/device/records": async () => ({ default: RecordClient }),
      "@pol/device/data": async () => ({ default: DataService }),
      "@pol/device/files": async () => ({ default: FileService }),
    },
  });
  const loader = ctx.get("loader") as PolLoader;
  await loader.setRows([
    { id: "city", name: "@pol/device/city", disabled: true, config: { city } },
    { id: "node-storage", name: "@pol/device/node-storage", config: { dir } },
    { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } },
    {
      id: "store",
      name: "@pol/device/records",
      config: { directory: "http://plc.test", dev: true, keep: "auto", name: "pol-records", verifyWorkers: 0 },
    },
    {
      id: "data",
      name: "@pol/device/data",
      config: { space: "personal", keep: "auto", name: "pol-data" },
    },
    {
      id: "files",
      name: "@pol/device/files",
      disabled: true,
      config: { keep: "auto", name: "pol-files" },
    },
  ]);
  await loader.await();
  return ctx;
}

test("podSession.activate remounts activePod and data when homeCity changes scope for the same DID", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-pod-session-scope-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const ctx = await mountPodSessionHost(dir, CITY_B);
  ctx.keys.load(identityOf(ALICE, new Uint8Array(32).fill(1)));
  await ctx.use(podSessionPlugin);

  expect(ctx.activePod.did).toBe(ALICE);
  expect(ctx.activePod.appsKey).toBe(`pol.apps:${ALICE}`);
  expect(ctx.activePod.data.name).toBe(`pol-data:${ALICE}`);

  await ctx.podSession.activate(ALICE, () => {}, CITY_A);

  expect(ctx.activePod.appsKey).toBe(`pol.apps:${ALICE}:${CITY_B}`);
  expect(ctx.activePod.data.name).toBe(`pol-data:${ALICE}:${CITY_B}`);

  const stablePod = ctx.activePod;
  await ctx.podSession.activate(ALICE, () => {}, CITY_A);
  expect(ctx.activePod).toBe(stablePod);
});

test("podSession closes per-account idempotency SQLite handles on account switch and sign-out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-pod-session-idem-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const ctx = await mountPodSessionHost(dir, CITY_A);
  await ctx.use(podSessionPlugin);

  const handles = (ctx.nodeStorage as unknown as { m: { idempotencyStores: Map<string, unknown> } }).m.idempotencyStores;
  const accounts = [
    [ALICE, 1],
    [BOB, 2],
    [CAROL, 3],
  ] as const;

  for (const [did, seed] of accounts) {
    await ctx.podSession.activate(did, () => ctx.keys.load(identityOf(did, new Uint8Array(32).fill(seed))), CITY_A);
    expect(handles.size).toBe(0);
    const store = ctx.nodeStorage.idempotencyStore(ctx.activePod.appsKey);
    store.set({
      app: "memo",
      command: "write",
      key: "k1",
      requestHash: `hash-${seed}`,
      outcome: { ok: true, data: { did } },
      createdAt: 1_700_000_000_000 + seed,
    });
    expect(handles.size).toBe(1);
  }

  await ctx.podSession.activate(undefined, () => ctx.keys.unload());
  expect(handles.size).toBe(0);

  await ctx.podSession.activate(ALICE, () => ctx.keys.load(identityOf(ALICE, new Uint8Array(32).fill(1))), CITY_A);
  const reopened = ctx.nodeStorage.idempotencyStore(ctx.activePod.appsKey);
  expect(reopened.get("memo", "write", "k1")).toEqual({
    requestHash: "hash-1",
    outcome: { ok: true, data: { did: ALICE } },
    createdAt: 1_700_000_000_001,
  });
});
