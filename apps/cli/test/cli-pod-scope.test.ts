import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeHeld } from "@pol/contract/identity";
import { podScope } from "@pol/contract/pod";
import { nodeRecordDbPath, openNodeFileDb, openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import { blobRef, bodyCid, encode, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { buildDeviceRuntimeBoot, startCommandRuntime } from "../src/runtime.ts";

const first = "did:zu:account00000000000000001";
const second = "did:zu:account00000000000000002";
const cityA = "did:zu:city00000000000000000001";
const cityB = "did:zu:city00000000000000000002";

async function legacyDevice() {
  const dir = mkdtempSync(join(tmpdir(), "pol-legacy-pod-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const recordsFile = join(dir, "records-pol-records.sqlite");
  const filesFile = join(dir, "files-pol-files.sqlite");
  const kv = openNodeKeyringKv(join(dir, "keys-pol-keys.sqlite"));
  const records = openNodeRecordDb(recordsFile);
  const files = openNodeFileDb(filesFile);
  const fileIds = new Map<string, string>();
  try {
    const unlinked = new TextEncoder().encode("unlinked");
    const orphan = blobRef(unlinked);
    await files.put({ cid: orphan.ref.toString(), type: orphan.mime, size: unlinked.length, delivery: "pending", queued: 31 }, unlinked);
    for (const [i, did] of [first, second].entries()) {
      const secret = new Uint8Array(32).fill(i + 1);
      await kv.put(`account:${did}`, encodeHeld({ did, secret, homeCity: cityA }));
      const signer = secretKeySigner(secret);
      const bytes = new TextEncoder().encode(`file-${i}`);
      const file = blobRef(bytes);
      const id = file.ref.toString();
      fileIds.set(did, id);
      await files.put({ cid: id, type: file.mime, size: bytes.length, delivery: "pending", queued: 25 }, bytes);
      const key = "same";
      const type = "pol/note";
      for (const [version, to] of [cityA, cityB].entries()) {
        const body = { text: `note-${i}-${version}`, file };
        const at = 1_700_000_000_000 + version;
        const header = await signRecord({ by: did, to, type, key, at, body: bodyCid(body) }, signer);
        await records.putAll({
          records: [
            {
              cid: recordCid(header).toString(),
              header: encode(header),
              by: did,
              to,
              key,
              type,
              at,
              body: bodyCid(body).toString(),
              delivery: "pending",
              queued: 15 + version,
            },
          ],
          bodies: [[bodyCid(body).toString(), encode(body)]],
          dropped: [],
        });
      }
    }
    await kv.put("current", encode(first));
  } finally {
    kv.close();
    files.close();
    records.close();
  }
  return { dir, recordsFile, filesFile, fileIds };
}

test("legacy import restores only attributable history, attached files and the original outbox across cities", async () => {
  const { dir, recordsFile, filesFile, fileIds } = await legacyDevice();
  const recordsBefore = readFileSync(recordsFile);
  const filesBefore = readFileSync(filesFile);
  for (const [city, did] of [
    [cityA, first],
    [cityB, second],
    [cityB, first],
  ] as const) {
    const runtime = await startCommandRuntime({ dir, profile: "mcp", city, local: true });
    try {
      const root = runtime.app.ctx;
      await root.identity.commands.unlock.run({ did });
      expect(root.store.inspect().dbName).toBe(`pol-records:${did}`);
      const rows = await root.nodeStorage.recordDb(root.store.inspect().dbName).slices([{}]);
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.by === did)).toBe(true);
      expect(rows.map((row) => row.to).sort()).toEqual([cityA, cityB]);
      expect(root.store.pending().map((entry) => entry.queued)).toEqual([15, 16]);
      expect(await root.files.inventory()).toMatchObject([{ cid: fileIds.get(did), delivery: "pending", queued: 25 }]);
    } finally {
      await runtime.dispose({ flush: false });
    }
  }
  expect(readFileSync(recordsFile)).toEqual(recordsBefore);
  expect(readFileSync(filesFile)).toEqual(filesBefore);
}, 30_000);

test("one DID collects records and files from both cities but each city's app data and roster have their own scope", async () => {
  const { dir, fileIds } = await legacyDevice();
  for (const [city, expected] of [
    [cityA, undefined],
    [cityB, undefined],
    [cityA, cityA],
    [cityB, cityB],
  ] as const) {
    const runtime = await startCommandRuntime({ dir, profile: "cli", city, local: true });
    try {
      const root = runtime.app.ctx;
      expect(root.activePod.appsKey).toBe(city === cityA ? `pol.apps:${first}` : `pol.apps:${first}:${city}`);
      expect(root.store.inspect().dbName).toBe(`pol-records:${first}`);
      expect(await root.files.inventory()).toMatchObject([{ cid: fileIds.get(first) }]);
      const { data } = root.intercept("data", { read: ["draft/item"], write: ["draft/item"] });
      expect(await data.read("draft/item")).toMatchObject(expected ? [{ value: { city: expected } }] : []);
      await data.write("draft/item", "shared-key", { city });
    } finally {
      await runtime.dispose({ flush: false });
    }
  }
}, 30_000);

test("an unavailable account database fails closed and a warm process recovers after the storage error is resolved", async () => {
  const { dir } = await legacyDevice();
  const runtime = await startCommandRuntime({ profile: "mcp", dir, local: true, city: cityA });
  try {
    const root = runtime.app.ctx;
    const target = nodeRecordDbPath(dir, podScope(second, cityA, false).store.name);
    mkdirSync(target);
    const kv = openNodeKeyringKv(join(dir, "keys-pol-keys.sqlite"));
    try {
      await kv.put("current", encode(second));
    } finally {
      kv.close();
    }
    await expect(runtime.catchUp()).rejects.toThrow();
    expect(root.keys.did()).toBeUndefined();
    expect(root.get("store", false)).toBeUndefined();
    await expect(runtime.catchUp()).rejects.toThrow();
    rmdirSync(target);
    await runtime.catchUp();
    expect(root.keys.did()).toBe(second);
    expect(root.store.inspect().dbName).toBe(`pol-records:${second}`);
    expect(root.store.pending().map((entry) => entry.by)).toEqual([second, second]);
    expect(await root.identity.commands.unlock.run({ did: first })).toMatchObject({ ok: true });
    expect(root.store.pending().map((entry) => entry.by)).toEqual([first, first]);
    const guest = nodeRecordDbPath(dir, podScope(undefined, cityA, false).store.name);
    mkdirSync(guest);
    const current = openNodeKeyringKv(join(dir, "keys-pol-keys.sqlite"));
    try {
      await current.delete("current");
    } finally {
      current.close();
    }
    await expect(runtime.catchUp()).rejects.toThrow();
    expect(root.keys.did()).toBeUndefined();
    expect(root.get("store", false)).toBeUndefined();
    rmdirSync(guest);
    await runtime.catchUp();
    expect(root.store.inspect().dbName).toBe(`pol-records:pub:${cityA}`);
    expect(root.store.pending()).toEqual([]);
  } finally {
    await runtime.dispose({ flush: false });
  }
}, 30_000);

test("an offline visitor reuses only the matching origin's public city cache without changing the default", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-public-pod-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const originA = "https://a.example.org";
  const originB = "https://b.example.org";
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== originA && url.origin !== originB) throw new Error("Unexpected city lookup");
    return Response.json({ did: url.origin === originA ? cityA : cityB, name: "Zuzalu" });
  });
  vi.stubEnv("POL_CITY", undefined);
  const boot = (city: string, local: boolean) => buildDeviceRuntimeBoot({ profile: "cli", dir, city, local });
  try {
    expect((await boot(originA, false)).cityDid).toBe(cityA);
    expect((await boot(originB, false)).cityDid).toBe(cityB);
    expect((await boot(originA, true)).cityDid).toBe(cityA);
    expect((await boot(originB, true)).cityDid).toBe(cityB);
    expect((await boot("https://c.example.org", true)).cityDid).toBe("");
    expect((await boot("", true)).cityDid).toBe("");
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
    vi.unstubAllEnvs();
  }
});
