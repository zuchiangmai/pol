import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeHeld } from "@pol/contract/identity";
import { podScope } from "@pol/contract/pod";
import { DataService } from "@pol/device";
import { NodeStorageService, nodeRecordDbPath, openNodeFileDb, openNodeKeyringKv, openNodeRecordDb } from "@pol/device/node-storage";
import { blobRef, bodyCid, encode, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { Context } from "cordis";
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

test("the CLI reuses only an exact saved city and never gives a local write the development file target", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-target-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const origin = "https://a.example.org";
  writeFileSync(join(dir, "cli-city.json"), JSON.stringify({ did: cityA, origin }));
  const requests = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("No remote access"));
  onTestFinished(() => {
    requests.mockRestore();
  });
  for (const [city, local] of [
    [cityA, true],
    [cityB, false],
  ] as const) {
    const runtime = await startCommandRuntime({ dir, city, local, profile: "cli" });
    try {
      const { ctx } = runtime.app;
      const file = await ctx.intercept("files", { write: ["image/*"] }).files.put(new Uint8Array([1]), "image/jpeg");
      await ctx.files.flush({ timeoutMs: 100 });
      expect(ctx.files.pending().find((entry) => entry.cid === file.cid)?.targetOrigins).toBeUndefined();
      expect(
        requests.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes("/zu-blob/")),
      ).toHaveLength(0);
      expect(await runtime.flushOutbox()).toMatchObject({ flushed: false, pending: 1 });
    } finally {
      await runtime.dispose({ flush: false });
    }
  }
  const runtime = await startCommandRuntime({ dir, city: cityA, local: false, profile: "cli" });
  try {
    const { ctx } = runtime.app;
    expect(ctx.link.origin).toBe(origin);
    expect(ctx.sync.link.origin).toBe(origin);
    await ctx.files.flush({ timeoutMs: 100 });
    expect(
      requests.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes("/zu-blob/")),
    ).toHaveLength(0);
  } finally {
    await runtime.dispose({ flush: false });
  }
}, 30_000);

test("a second city cannot put acknowledged records and files back on the legacy outbox", async () => {
  const { dir } = await legacyDevice();
  const runtime = await startCommandRuntime({ dir, profile: "cli", city: cityA, local: true });
  try {
    const root = runtime.app.ctx;
    const scope = root.activePod;
    const records = root.nodeStorage.recordDb(scope.store.name);
    const files = root.nodeStorage.fileDb(scope.files.name);
    const acknowledged = (await records.slices([{ by: first }])).find((row) => row.to === cityA);
    const file = (await files.load())[0];
    if (!acknowledged || !file) throw new Error("Missing legacy outbox entry");
    const { delivery, queued, ...record } = acknowledged;
    expect(delivery).toBe("pending");
    expect(queued).toBe(15);
    await records.putRecord(record);
    await files.update({ cid: file.cid, type: file.type, size: file.size, sentOrigins: ["https://sent.example.org"] });
  } finally {
    await runtime.dispose({ flush: false });
  }
  const reopened = await startCommandRuntime({ dir, profile: "cli", city: cityB, local: true });
  try {
    const root = reopened.app.ctx;
    expect(root.store.pending().map((entry) => entry.queued)).toEqual([16]);
    const inventory = await root.files.inventory();
    expect(inventory).toMatchObject([{ sentOrigins: ["https://sent.example.org"] }]);
    expect(inventory[0]?.delivery).toBeUndefined();
  } finally {
    await reopened.dispose({ flush: false });
  }
}, 30_000);

test("unattributed encrypted drafts stay in the untouched legacy database and never enter either account", async () => {
  const { dir } = await legacyDevice();
  const shared = new Context();
  const drafts = (ctx: Context) => ctx.intercept("data", { read: ["draft/item"], write: ["draft/item"] }).data;
  try {
    await shared.use(NodeStorageService, { dir });
    await shared.use(DataService, { name: "pol-data", space: "personal" });
    await drafts(shared).write("draft/item", "one", { text: "unknown owner" });
    expect(await drafts(shared).read("draft/item")).toHaveLength(1);
  } finally {
    await shared.fiber.dispose();
  }
  const file = join(dir, "data-pol-data_3apersonal.sqlite");
  const original = readFileSync(file);
  const runtime = await startCommandRuntime({ dir, profile: "mcp", city: cityA, local: true });
  try {
    const root = runtime.app.ctx;
    expect(await drafts(root).read("draft/item")).toEqual([]);
    expect(await root.identity.commands.unlock.run({ did: second })).toMatchObject({ ok: true });
    expect(await drafts(root).read("draft/item")).toEqual([]);
    await drafts(root).write("draft/item", "one", { text: "second" });
  } finally {
    await runtime.dispose({ flush: false });
  }
  expect(readFileSync(file)).toEqual(original);
}, 30_000);
