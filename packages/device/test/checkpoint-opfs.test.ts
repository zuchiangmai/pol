import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/contract/city";
import { purgePodStorage } from "@pol/contract/pod";
import { keyedUnit, sliceUnit } from "@pol/contract/projection";
import { encode, ROLE_TYPE, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CheckpointOpfs,
  type CityCheckpoint,
  checkpointFileName,
  type OpfsDirLike,
  type OpfsFileHandleLike,
  type OpfsSyncWriteRequest,
  type OpfsSyncWriteResponse,
  type OpfsSyncWriteWorkerLike,
} from "../src/checkpoint-opfs.ts";
import { CityService } from "../src/city.ts";
import { OPFS_RECORDS_ROOT, opfsRecordSubdir, purgeOpfsRecordDb } from "../src/idb-migrate.ts";
import { KeyService } from "../src/keys.ts";
import { LinkService } from "../src/link.ts";
import { ProjectionService } from "../src/projections.ts";
import { columnsOf, type PagedRecordDb, type RecordDb, type UnitSnapshotRow } from "../src/record-db.ts";
import { RecordClient } from "../src/records.ts";
import { selfKey } from "../src/self-key.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { MAX_UNIT_SNAPSHOT_BYTES } from "../src/sqlite-views.ts";
import { ALICE, alice, CITY, city, LINK, make, T } from "./rig.ts";

const POST = "notice/post";
const KEYS: Record<string, string[]> = { [ALICE]: [alice.pub], [CITY]: [city.pub] };

class FakeOpfsFile implements OpfsFileHandleLike {
  bytes: Uint8Array<ArrayBuffer>;
  private activeWriters = 0;
  overlapDetected = false;
  readonly writeDelayMs: number;
  readonly supportWritable: boolean;

  constructor(
    initial: Uint8Array = new Uint8Array(0),
    options: { readonly writeDelayMs?: number; readonly supportWritable?: boolean } = {},
  ) {
    this.bytes = new Uint8Array(new ArrayBuffer(initial.byteLength));
    this.bytes.set(initial);
    this.writeDelayMs = options.writeDelayMs ?? 0;
    this.supportWritable = options.supportWritable ?? true;
    if (this.supportWritable) {
      this.createWritable = async () => {
        this.activeWriters += 1;
        if (this.activeWriters > 1) this.overlapDetected = true;
        let staged: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
        let finished = false;
        const release = (): void => {
          if (finished) return;
          finished = true;
          this.activeWriters -= 1;
        };
        return {
          write: async (data: Uint8Array<ArrayBuffer>) => {
            if (this.writeDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.writeDelayMs));
            const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
            copy.set(data);
            staged = copy;
          },
          close: async () => {
            this.bytes = staged;
            release();
          },
          abort: async () => {
            release();
          },
        };
      };
    }
  }

  createWritable?: () => Promise<{
    write(data: Uint8Array<ArrayBuffer>): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;

  async getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }> {
    const copy = new Uint8Array(new ArrayBuffer(this.bytes.byteLength));
    copy.set(this.bytes);
    return {
      arrayBuffer: async () => copy.buffer,
    };
  }
}

class FakeOpfsDir implements OpfsDirLike {
  readonly dirs = new Map<string, FakeOpfsDir>();
  readonly files = new Map<string, FakeOpfsFile>();
  private readonly fileOptions: { readonly writeDelayMs?: number; readonly supportWritable?: boolean };

  constructor(fileOptions: { readonly writeDelayMs?: number; readonly supportWritable?: boolean } = {}) {
    this.fileOptions = fileOptions;
  }

  async getDirectoryHandle(name: string, options?: { readonly create?: boolean }): Promise<FakeOpfsDir> {
    const existing = this.dirs.get(name);
    if (existing) return existing;
    if (options?.create) {
      const created = new FakeOpfsDir(this.fileOptions);
      this.dirs.set(name, created);
      return created;
    }
    throw new DOMException(`Directory not found: ${name}`, "NotFoundError");
  }

  async getFileHandle(name: string, options?: { readonly create?: boolean }): Promise<FakeOpfsFile> {
    const existing = this.files.get(name);
    if (existing) return existing;
    if (options?.create) {
      const created = new FakeOpfsFile(new Uint8Array(0), this.fileOptions);
      this.files.set(name, created);
      return created;
    }
    throw new DOMException(`File not found: ${name}`, "NotFoundError");
  }

  async removeEntry(name: string, options?: { readonly recursive?: boolean }): Promise<void> {
    if (this.files.delete(name)) return;
    const sub = this.dirs.get(name);
    if (sub) {
      if (!options?.recursive && (sub.dirs.size > 0 || sub.files.size > 0)) {
        throw new DOMException(`Directory not empty: ${name}`, "InvalidModificationError");
      }
      this.dirs.delete(name);
      return;
    }
    throw new DOMException(`Entry not found: ${name}`, "NotFoundError");
  }

  hasPath(segments: readonly string[]): boolean {
    let cur: FakeOpfsDir = this;
    for (let i = 0; i < segments.length; i++) {
      const part = segments[i] ?? "";
      if (i === segments.length - 1) return cur.files.has(part) || cur.dirs.has(part);
      const next = cur.dirs.get(part);
      if (!next) return false;
      cur = next;
    }
    return false;
  }

  readRawFile(segments: readonly string[]): FakeOpfsFile | undefined {
    let cur: FakeOpfsDir = this;
    for (let i = 0; i < segments.length - 1; i++) {
      const next = cur.dirs.get(segments[i] ?? "");
      if (!next) return undefined;
      cur = next;
    }
    return cur.files.get(segments[segments.length - 1] ?? "");
  }

  async writeRawFile(segments: readonly string[], bytes: Uint8Array): Promise<void> {
    let cur: FakeOpfsDir = this;
    for (let i = 0; i < segments.length - 1; i++) {
      cur = await cur.getDirectoryHandle(segments[i] ?? "", { create: true });
    }
    const file = await cur.getFileHandle(segments[segments.length - 1] ?? "", { create: true });
    const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    copy.set(bytes);
    file.bytes = copy;
  }
}

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-checkpoint-opfs-"));
  dirs.push(dir);
  return dir;
}

function installFakeOpfs(options: { readonly writeDelayMs?: number; readonly supportWritable?: boolean } = {}): FakeOpfsDir {
  const root = new FakeOpfsDir(options);
  vi.stubGlobal("navigator", {
    storage: {
      getDirectory: async () => root,
    },
  });
  return root;
}

function deferOpen(db: SqliteRecordDb): { readonly wrapped: PagedRecordDb; readonly release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wrapped = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "open") {
        return async () => {
          await gate;
          return target.open();
        };
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { wrapped, release };
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("CheckpointOpfs binary DRISL storage", () => {
  test("roundtrips UnitSnapshotRow and CityCheckpoint as DRISL files with safe fixed-length filenames", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const root = new FakeOpfsDir();
    const storeName = `pol-records:${ALICE}`;
    const cp = new CheckpointOpfs(storeName, { getRoot: async () => root });

    const longUnitId = `${CITY}::@app/pol/events:events/with/slashes:and:colons`;
    const fileName = checkpointFileName(longUnitId);
    expect(fileName).toMatch(/^[0-9a-f]{64}\.drisl$/);
    expect(fileName).toHaveLength(70);

    const payload = new Uint8Array([0, 1, 2, 127, 128, 255]);
    const unitRow: UnitSnapshotRow = {
      unitId: longUnitId,
      fingerprint: "fp-123",
      version: 2,
      readsHash: "rh-456",
      dbEpoch: "epoch-a",
      watermarkSeq: 42,
      updatedAt: T + 10,
      payload,
    };
    expect(await cp.putUnit(unitRow)).toBe(true);
    expect(root.hasPath([OPFS_RECORDS_ROOT, opfsRecordSubdir(storeName), "checkpoints", "units", fileName])).toBe(true);

    const loadedUnit = await cp.getUnit(longUnitId);
    expect(loadedUnit).toEqual(unitRow);
    expect(loadedUnit?.payload).toBeInstanceOf(Uint8Array);

    const cityRow: CityCheckpoint = {
      did: CITY,
      residents: [ALICE],
      holders: { coordinator: [ALICE], curator: [], inviter: [ALICE] },
      terms: [
        { who: ALICE, role: "coordinator", from: T },
        { who: ALICE, role: "inviter", from: T + 1, until: T + 500 },
      ],
      seatDids: { "did:seat:bafyreiaaa": ALICE },
      openSeats: { "did:seat:bafyreibbb": "mentor" },
      closed: T + 999,
      dbEpoch: "epoch-a",
      updatedAt: T + 20,
    };
    await cp.putCity(cityRow);
    expect(await cp.getCity(CITY)).toEqual(cityRow);

    const minimalCity: CityCheckpoint = {
      did: "did:zu:minimal",
      residents: [],
      holders: { coordinator: [], curator: [], inviter: [] },
      terms: [],
      updatedAt: T + 30,
    };
    await cp.putCity(minimalCity);
    expect(await cp.getCity("did:zu:minimal")).toEqual(minimalCity);

    await cp.deleteUnit(longUnitId);
    expect(await cp.getUnit(longUnitId)).toBeUndefined();
    await cp.deleteCity(CITY);
    expect(await cp.getCity(CITY)).toBeUndefined();
    cp.close();
  });

  test("rejects oversize unit snapshots (> 2 MiB) and returns undefined for corrupted DRISL files", async () => {
    const root = new FakeOpfsDir();
    const storeName = `pol-records:${ALICE}`;
    const cp = new CheckpointOpfs(storeName, { getRoot: async () => root });

    const oversize: UnitSnapshotRow = {
      unitId: "unit.big",
      fingerprint: "fp",
      version: 1,
      readsHash: "rh",
      dbEpoch: "e1",
      watermarkSeq: 1,
      updatedAt: T,
      payload: new Uint8Array(MAX_UNIT_SNAPSHOT_BYTES + 1),
    };
    expect(await cp.putUnit(oversize)).toBe(false);
    expect(root.hasPath([OPFS_RECORDS_ROOT, opfsRecordSubdir(storeName), "checkpoints"])).toBe(false);

    const unitPath = [OPFS_RECORDS_ROOT, opfsRecordSubdir(storeName), "checkpoints", "units", checkpointFileName("unit.corrupt")];
    await root.writeRawFile(unitPath, new Uint8Array([0xff, 0xfe, 0x00, 0x01]));
    expect(await cp.getUnit("unit.corrupt")).toBeUndefined();

    const cityPath = [OPFS_RECORDS_ROOT, opfsRecordSubdir(storeName), "checkpoints", "cities", checkpointFileName(CITY)];
    await root.writeRawFile(
      cityPath,
      encode({ v: 1, did: "did:zu:other", residents: [], holders: { coordinator: [], curator: [], inviter: [] }, terms: [], updatedAt: T }),
    );
    expect(await cp.getCity(CITY)).toBeUndefined();

    const oversizeOnDisk = [OPFS_RECORDS_ROOT, opfsRecordSubdir(storeName), "checkpoints", "units", checkpointFileName("unit.diskbig")];
    await root.writeRawFile(
      oversizeOnDisk,
      encode({
        v: 1,
        unitId: "unit.diskbig",
        fingerprint: "fp",
        version: 1,
        readsHash: "rh",
        dbEpoch: "e1",
        watermarkSeq: 1,
        updatedAt: T,
        payload: new Uint8Array(MAX_UNIT_SNAPSHOT_BYTES + 1),
      }),
    );
    expect(await cp.getUnit("unit.diskbig")).toBeUndefined();
    cp.close();
  });

  test("serializes concurrent writes per key without overlapping streams and uses sync worker fallback when createWritable is absent", async () => {
    const delayedRoot = new FakeOpfsDir({ writeDelayMs: 10 });
    const storeName = `pol-records:${ALICE}`;
    const cp = new CheckpointOpfs(storeName, { getRoot: async () => delayedRoot });

    const writes = [1, 2, 3, 4].map((seq) =>
      cp.putUnit({
        unitId: "unit.race",
        fingerprint: "fp",
        version: 1,
        readsHash: "rh",
        dbEpoch: "e1",
        watermarkSeq: seq,
        updatedAt: T + seq,
        payload: new Uint8Array([seq]),
      }),
    );
    expect(await Promise.all(writes)).toEqual([true, true, true, true]);
    const file = delayedRoot.readRawFile([
      OPFS_RECORDS_ROOT,
      opfsRecordSubdir(storeName),
      "checkpoints",
      "units",
      checkpointFileName("unit.race"),
    ]);
    expect(file?.overlapDetected).toBe(false);
    expect((await cp.getUnit("unit.race"))?.watermarkSeq).toBe(4);
    cp.close();

    const safariRoot = new FakeOpfsDir({ supportWritable: false });
    let spawned = 0;
    let terminated = 0;
    const safariCp = new CheckpointOpfs(storeName, {
      getRoot: async () => safariRoot,
      createSyncWorker: (): OpfsSyncWriteWorkerLike => {
        spawned += 1;
        const worker: OpfsSyncWriteWorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(msg: OpfsSyncWriteRequest) {
            void safariRoot.writeRawFile(msg.path, msg.bytes).then(() => {
              const reply: OpfsSyncWriteResponse = { id: msg.id, ok: true };
              worker.onmessage?.({ data: reply } as MessageEvent<OpfsSyncWriteResponse>);
            });
          },
          terminate() {
            terminated += 1;
          },
        };
        return worker;
      },
    });
    const saved: UnitSnapshotRow = {
      unitId: "unit.safari",
      fingerprint: "fp-s",
      version: 1,
      readsHash: "rh-s",
      dbEpoch: "e-s",
      watermarkSeq: 7,
      updatedAt: T + 7,
      payload: new Uint8Array([9, 8, 7]),
    };
    expect(await safariCp.putUnit(saved)).toBe(true);
    expect(spawned).toBe(1);
    expect(await safariCp.getUnit("unit.safari")).toEqual(saved);
    safariCp.close();
    expect(terminated).toBe(1);
  });

  test("clear() invalidates in-flight writes started before it and allows subsequent writes after completion", async () => {
    const slowRoot = new FakeOpfsDir({ writeDelayMs: 15 });
    const storeName = `pol-records:${ALICE}`;
    const cp = new CheckpointOpfs(storeName, { getRoot: async () => slowRoot });

    const preClearWrite = cp.putUnit({
      unitId: "unit.clear-race",
      fingerprint: "fp",
      version: 1,
      readsHash: "rh",
      dbEpoch: "e1",
      watermarkSeq: 1,
      updatedAt: T,
      payload: new Uint8Array([1, 2, 3]),
    });
    const clearing = cp.clear();
    const postClearWrite = cp.putUnit({
      unitId: "unit.clear-race",
      fingerprint: "fp",
      version: 1,
      readsHash: "rh",
      dbEpoch: "e2",
      watermarkSeq: 2,
      updatedAt: T + 1,
      payload: new Uint8Array([4, 5, 6]),
    });

    const [beforeOk, , afterOk] = await Promise.all([preClearWrite, clearing, postClearWrite]);
    expect(beforeOk).toBe(false);
    expect(afterOk).toBe(true);
    const loaded = await cp.getUnit("unit.clear-race");
    expect(loaded?.dbEpoch).toBe("e2");
    expect(loaded?.payload).toEqual(new Uint8Array([4, 5, 6]));
    cp.close();
  });
});

describe("pre-WASM OPFS checkpoint integration", () => {
  const dbName = `pol-records:${ALICE}`;
  const setupCtx = async (db: RecordDb) => {
    const ctx = new Context();
    ctx.on("link/fetch", async () => new Response(null, { status: 503 }));
    ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
    ctx.on("store/db", () => db);
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await ctx.use(LinkService, LINK);
    await ctx.use(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "auto",
      name: dbName,
      verifyWorkers: 0,
    });
    await ctx.use(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
    return ctx;
  };

  test("ProjectionService hydrates unit view before slow SQLite open finishes and reconciles delta with zero indexedDB", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const fakeOpfs = installFakeOpfs();
    const dir = tempDir();
    const dbPath = join(dir, "records.db");

    const titlesUnit = keyedUnit({
      key: "posts.checkpoint",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => [...paths.values()].map((e) => e.value).sort(),
    });

    const db1 = new SqliteRecordDb(dbPath);
    const ctx1 = await setupCtx(db1);
    await ctx1.store.ready();
    const r1 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p1", at: T }, { text: "one" });
    const r2 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p2", at: T + 1 }, { text: "two" });
    await ctx1.store.acceptAll([
      ...(r1.body ? [{ header: r1.header, body: r1.body }] : []),
      ...(r2.body ? [{ header: r2.header, body: r2.body }] : []),
    ]);
    const s1 = ctx1.projections.register(titlesUnit);
    expect(await s1.settled()).toEqual(["one", "two"]);
    await ctx1.projections.flushSnapshots();
    expect(fakeOpfs.hasPath([OPFS_RECORDS_ROOT, opfsRecordSubdir(dbName), "checkpoints", "units"])).toBe(true);
    await ctx1.fiber.dispose();

    const db2 = new SqliteRecordDb(dbPath);
    const r3 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p3", at: T + 2 }, { text: "three" });
    await db2.putAll({
      records: [{ cid: recordCid(r3.header).toString(), header: encode(r3.header), ...columnsOf(r3.header) }],
      bodies: [[r3.header.body?.toString() ?? "", encode(r3.body)]],
      dropped: [],
    });

    const { wrapped, release } = deferOpen(db2);
    const ctx2 = await setupCtx(wrapped);
    expect(ctx2.store.isReady()).toBe(false);

    const s2 = ctx2.projections.register(titlesUnit);
    const unsub = s2.subscribe(() => undefined);
    await vi.waitFor(() => expect(s2.status.getSnapshot().ready).toBe(true), { timeout: 1_000 });
    expect(ctx2.store.isReady()).toBe(false);
    expect(s2.getSnapshot()).toEqual(["one", "two"]);

    release();
    expect(await s2.settled()).toEqual(["one", "three", "two"]);
    expect(ctx2.store.isReady()).toBe(true);

    unsub();
    await ctx2.fiber.dispose();
  });

  test("ProjectionService overwrites stale pre-WASM OPFS checkpoint when SQLite opens with a new dbEpoch", async () => {
    vi.stubGlobal("indexedDB", undefined);
    installFakeOpfs();
    const dir = tempDir();

    const titlesUnit = keyedUnit({
      key: "posts.epoch",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => [...paths.values()].map((e) => e.value).sort(),
    });

    const db1 = new SqliteRecordDb(join(dir, "old.db"));
    const ctx1 = await setupCtx(db1);
    await ctx1.store.ready();
    const r1 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "old", at: T }, { text: "stale" });
    if (r1.body) await ctx1.store.acceptAll([{ header: r1.header, body: r1.body }]);
    const s1 = ctx1.projections.register(titlesUnit);
    expect(await s1.settled()).toEqual(["stale"]);
    await ctx1.projections.flushSnapshots();
    await ctx1.fiber.dispose();

    const db2 = new SqliteRecordDb(join(dir, "fresh.db"));
    const r2 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "new", at: T + 1 }, { text: "fresh" });
    await db2.putAll({
      records: [{ cid: recordCid(r2.header).toString(), header: encode(r2.header), ...columnsOf(r2.header) }],
      bodies: [[r2.header.body?.toString() ?? "", encode(r2.body)]],
      dropped: [],
    });

    const { wrapped, release } = deferOpen(db2);
    const ctx2 = await setupCtx(wrapped);
    const s2 = ctx2.projections.register(titlesUnit);
    await vi.waitFor(() => expect(s2.getSnapshot()).toEqual(["stale"]), { timeout: 1_000 });

    release();
    expect(await s2.settled()).toEqual(["fresh"]);
    await ctx2.fiber.dispose();
  });

  test("a large record checkpoint fits the storage budget and never publishes records from a replaced database", async () => {
    vi.stubGlobal("indexedDB", undefined);
    installFakeOpfs();
    const dir = tempDir();
    const unit = sliceUnit("posts.large", [{ type: POST, to: CITY }], { localOnly: true });
    const ctx1 = await setupCtx(new SqliteRecordDb(join(dir, "old.db")));
    await ctx1.store.ready();
    const text = "x".repeat(300_000);
    const arrivals = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const body = { text, i };
        const { header } = await make(alice, { by: ALICE, to: CITY, type: POST, key: `old-${i}`, at: T + i }, body);
        return { header, body };
      }),
    );
    await ctx1.store.acceptAll(arrivals);
    const first = ctx1.projections.register(unit);
    expect(await first.settled()).toHaveLength(arrivals.length);
    await ctx1.projections.flushSnapshots();
    const id = ctx1.projections.inspect().units[0]?.id ?? "";
    const saved = await ctx1.store.checkpoint()?.getUnit(id);
    await ctx1.fiber.dispose();
    expect(saved).toBeDefined();
    expect(saved?.payload.byteLength).toBeLessThanOrEqual(MAX_UNIT_SNAPSHOT_BYTES);

    const fresh = new SqliteRecordDb(join(dir, "fresh.db"));
    const post = await make(alice, { by: ALICE, to: CITY, type: POST, key: "current", at: T + 10 }, { text: "current" });
    await fresh.putAll({
      records: [{ cid: post.id, header: encode(post.header), ...columnsOf(post.header) }],
      bodies: [[post.header.body?.toString() ?? "", encode(post.body)]],
      dropped: [],
    });
    const { wrapped, release } = deferOpen(fresh);
    const ctx2 = await setupCtx(wrapped);
    const cp = ctx2.store.checkpoint();
    if (!cp) throw new Error("Expected persistent checkpoints");
    const read = vi.spyOn(cp, "getUnit");
    const restored = ctx2.projections.register(unit);
    const visible = new Set<string>();
    const stop = restored.subscribe(() => {
      for (const row of restored.getSnapshot()) visible.add(row.header.key);
    });
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith(id));
      expect(ctx2.store.isReady()).toBe(false);
      expect(restored.getSnapshot()).toHaveLength(0);
      release();
      expect((await restored.settled()).map((row) => row.header.key)).toEqual(["current"]);
      expect([...visible]).toEqual(["current"]);
    } finally {
      release();
      stop();
      await ctx2.fiber.dispose();
    }
  });

  test("CityService hydrates verified governance summary from OPFS before SQLite open finishes and reconciles on dbEpoch mismatch", async () => {
    vi.stubGlobal("indexedDB", undefined);
    installFakeOpfs();
    const dir = tempDir();
    const dbPath = join(dir, "city.db");
    const dbName = `pol-records:${ALICE}`;

    const joinRec = await make(
      alice,
      { by: ALICE, to: CITY, type: ROLE_TYPE, key: "join-a", at: T },
      { who: ALICE, kind: "resident", ok: true },
    );
    const joinCid = recordCid(joinRec.header);
    const admit = await make(
      city,
      { by: CITY, to: CITY, type: ROLE_TYPE, key: "r-1", at: T + 1, prev: [joinCid] },
      { who: ALICE, kind: "resident", ok: true },
    );
    const admitCid = recordCid(admit.header);
    const grant = await make(
      city,
      { by: CITY, to: CITY, type: ROLE_TYPE, key: "r-2", at: T + 2, prev: [admitCid] },
      { who: ALICE, kind: "coordinator", ok: true },
    );
    const card = await make(
      city,
      { by: CITY, to: CITY, type: CITY_CARD_TYPE, key: CITY_CARD_KEY, at: T + 3 },
      { name: "Test City", closed: T + 100 },
    );

    const setupCityCtx = async (db: RecordDb) => {
      const ctx = new Context();
      ctx.on("link/fetch", async () => new Response(null, { status: 503 }));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.use(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
      await ctx.use(LinkService, LINK);
      await ctx.use(RecordClient, {
        directory: "http://dir.invalid",
        dev: true,
        keep: "auto",
        name: dbName,
        verifyWorkers: 0,
      });
      await ctx.use(CityService, { city: CITY, label: "Test City", freshMs: 5_000 });
      return ctx;
    };

    const db1 = new SqliteRecordDb(dbPath);
    const ctx1 = await setupCityCtx(db1);
    await ctx1.store.ready();
    await ctx1.store.acceptAll([
      { header: joinRec.header, ...(joinRec.body ? { body: joinRec.body } : {}) },
      { header: admit.header, ...(admit.body ? { body: admit.body } : {}) },
      { header: grant.header, ...(grant.body ? { body: grant.body } : {}) },
      { header: card.header, ...(card.body ? { body: card.body } : {}) },
    ]);
    await vi.waitFor(() => {
      const snap = ctx1.city.source.getSnapshot();
      expect(snap.loaded).toBe(true);
      expect(snap.resident).toBe(true);
      expect(snap.roles).toEqual(["coordinator"]);
      expect(snap.closed).toBe(T + 100);
    });
    await vi.waitFor(async () => {
      const saved = await ctx1.store.checkpoint()?.getCity(CITY);
      expect(saved?.closed).toBe(T + 100);
    });
    await ctx1.fiber.dispose();

    const db2 = new SqliteRecordDb(dbPath);
    const { wrapped, release } = deferOpen(db2);
    const ctx2 = await setupCityCtx(wrapped);
    expect(ctx2.store.isReady()).toBe(false);

    await vi.waitFor(() => expect(ctx2.city.source.getSnapshot().loaded).toBe(true), { timeout: 1_000 });
    expect(ctx2.store.isReady()).toBe(false);
    const preWasmCity = ctx2.city.source.getSnapshot();
    expect(preWasmCity.resident).toBe(true);
    expect(preWasmCity.roles).toEqual(["coordinator"]);
    expect(preWasmCity.holders.coordinator).toEqual([ALICE]);
    expect(preWasmCity.closed).toBe(T + 100);

    release();
    const settledCity = await ctx2.city.settled();
    expect(ctx2.store.isReady()).toBe(true);
    expect(settledCity.loaded).toBe(true);
    expect(settledCity.resident).toBe(true);
    expect(settledCity.roles).toEqual(["coordinator"]);
    expect(settledCity.closed).toBe(T + 100);
    await ctx2.fiber.dispose();

    const emptyFreshDb = new SqliteRecordDb(join(dir, "empty-fresh.db"));
    const deferredFresh = deferOpen(emptyFreshDb);
    const ctx3 = await setupCityCtx(deferredFresh.wrapped);
    await vi.waitFor(() => expect(ctx3.city.source.getSnapshot().loaded).toBe(true), { timeout: 1_000 });
    deferredFresh.release();
    const afterMismatch = await ctx3.city.settled();
    expect(afterMismatch.loaded).toBe(false);
    expect(afterMismatch.resident).toBe(false);
    await vi.waitFor(async () => {
      expect(await ctx3.store.checkpoint()?.getCity(CITY)).toBeUndefined();
    });
    await ctx3.fiber.dispose();
  });

  test("memory keep creates zero OPFS checkpoints while recoverViews, onPodAccountPurge, and purgeOpfsRecordDb clean up cleanly", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const fakeOpfs = installFakeOpfs();
    const dir = tempDir();
    const storeName = `pol-records:${ALICE}`;
    const subdir = opfsRecordSubdir(storeName);

    const memCtx = new Context();
    memCtx.on("store/db", () => new SqliteRecordDb(":memory:"));
    await memCtx.use(KeyService, { sensitive: [] });
    memCtx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await memCtx.use(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "memory",
      name: storeName,
      verifyWorkers: 0,
    });
    await memCtx.use(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
    await memCtx.store.ready();
    const unit = keyedUnit({
      key: "mem.only",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => paths.size,
    });
    const memSrc = memCtx.projections.register(unit);
    await memSrc.settled();
    await memCtx.projections.flushSnapshots();
    expect(fakeOpfs.hasPath([OPFS_RECORDS_ROOT, subdir, "checkpoints"])).toBe(false);
    await memCtx.fiber.dispose();

    const dbPath = join(dir, "purge.db");
    const db = new SqliteRecordDb(dbPath);
    const persistCtx = new Context();
    persistCtx.on("store/db", () => db);
    await persistCtx.use(KeyService, { sensitive: [] });
    persistCtx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await persistCtx.use(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "auto",
      name: storeName,
      verifyWorkers: 0,
    });
    await persistCtx.use(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
    await persistCtx.store.ready();
    const pSrc = persistCtx.projections.register(unit);
    await pSrc.settled();
    await persistCtx.projections.flushSnapshots();
    expect(fakeOpfs.hasPath([OPFS_RECORDS_ROOT, subdir, "checkpoints"])).toBe(true);

    await persistCtx.store.recoverViews();
    expect(fakeOpfs.hasPath([OPFS_RECORDS_ROOT, subdir, "checkpoints"])).toBe(false);

    await persistCtx.store.checkpoint()?.putCity({
      did: CITY,
      residents: [ALICE],
      holders: { coordinator: [ALICE], curator: [], inviter: [] },
      terms: [],
      updatedAt: T,
    });
    expect(fakeOpfs.hasPath([OPFS_RECORDS_ROOT, subdir, "checkpoints", "cities"])).toBe(true);

    await purgePodStorage(ALICE);
    expect(
      await persistCtx.store.checkpoint()?.putUnit({
        unitId: "post-purge",
        fingerprint: "fp",
        version: 1,
        readsHash: "rh",
        dbEpoch: "e",
        watermarkSeq: 1,
        updatedAt: T,
        payload: new Uint8Array([1]),
      }),
    ).toBe(false);

    await purgeOpfsRecordDb(storeName);
    expect(fakeOpfs.hasPath([OPFS_RECORDS_ROOT, subdir])).toBe(false);
    await persistCtx.fiber.dispose();
  });
});
