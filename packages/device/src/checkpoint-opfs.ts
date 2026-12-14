import { decode, encode, type OfficeTerm, type Role, sha256, toHex, utf8, type Value, type ValueMap } from "@pol/zu";
import { OPFS_RECORDS_ROOT, opfsRecordSubdir } from "./idb-migrate.ts";
import type { UnitSnapshotRow } from "./record-db.ts";
import { MAX_UNIT_SNAPSHOT_BYTES } from "./sqlite-views.ts";

const CHECKPOINT_FORMAT_VERSION = 1;
const CHECKPOINTS_DIR = "checkpoints";
const UNITS_DIR = "units";
const CITIES_DIR = "cities";

type Bucket = typeof UNITS_DIR | typeof CITIES_DIR;

export interface CityCheckpoint {
  readonly did: string;
  readonly residents: readonly string[];
  readonly holders: Readonly<Record<Role, readonly string[]>>;
  readonly terms: readonly OfficeTerm[];
  readonly seatDids?: Readonly<Record<string, string>>;
  readonly openSeats?: Readonly<Record<string, string>>;
  readonly closed?: number;
  readonly dbEpoch?: string;
  readonly updatedAt: number;
}

interface OpfsWritableLike {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

interface OpfsFileLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface OpfsFileHandleLike {
  getFile(): Promise<OpfsFileLike>;
  createWritable?(): Promise<OpfsWritableLike>;
}

export interface OpfsDirLike {
  getDirectoryHandle(name: string, options?: { readonly create?: boolean }): Promise<OpfsDirLike>;
  getFileHandle(name: string, options?: { readonly create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { readonly recursive?: boolean }): Promise<void>;
}

export interface OpfsSyncWriteWorkerLike {
  postMessage(message: OpfsSyncWriteRequest, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<OpfsSyncWriteResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface OpfsSyncWriteRequest {
  readonly id: number;
  readonly path: readonly string[];
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface OpfsSyncWriteResponse {
  readonly id: number;
  readonly ok: boolean;
}

interface CheckpointLockManagerLike {
  request(
    name: string,
    options: { readonly ifAvailable?: boolean; readonly signal?: AbortSignal },
    callback: (lock: object | null) => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

interface CheckpointOpfsOptions {
  readonly getRoot?: (() => Promise<OpfsDirLike | undefined>) | undefined;
  readonly createSyncWorker?: (() => OpfsSyncWriteWorkerLike | undefined) | undefined;
  readonly locks?: CheckpointLockManagerLike | undefined;
}

export const checkpointFileName = (key: string): string => `${toHex(sha256(utf8(key)))}.drisl`;

const SYNC_WRITE_WORKER_SOURCE = `
let queue = Promise.resolve();
self.onmessage = (event) => {
  queue = queue.then(async () => {
    const { id, path, bytes } = event.data;
    let handle;
    try {
      let dir = await navigator.storage.getDirectory();
      for (let i = 0; i < path.length - 1; i++) {
        dir = await dir.getDirectoryHandle(path[i], { create: true });
      }
      const file = await dir.getFileHandle(path[path.length - 1], { create: true });
      handle = await file.createSyncAccessHandle();
      await handle.truncate(0);
      const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      await handle.write(view, { at: 0 });
      await handle.flush();
      await handle.close();
      handle = undefined;
      self.postMessage({ id, ok: true });
    } catch {
      if (handle) {
        try {
          await handle.close();
        } catch {}
      }
      self.postMessage({ id, ok: false });
    }
  });
};
`;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStrings = (v: unknown): v is readonly string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isStringMap = (v: unknown): v is Readonly<Record<string, string>> => isObj(v) && Object.values(v).every((x) => typeof x === "string");
const isRole = (v: unknown): v is Role => v === "coordinator" || v === "curator" || v === "inviter";
const isSafeInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

function copyToOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

function parseUnitRow(raw: unknown): UnitSnapshotRow | undefined {
  if (!isObj(raw) || raw.v !== CHECKPOINT_FORMAT_VERSION) return undefined;
  const { unitId, fingerprint, version, readsHash, dbEpoch, watermarkSeq, updatedAt, payload } = raw;
  if (
    typeof unitId !== "string" ||
    typeof fingerprint !== "string" ||
    !isSafeInt(version) ||
    typeof readsHash !== "string" ||
    typeof dbEpoch !== "string" ||
    !isSafeInt(watermarkSeq) ||
    !isSafeInt(updatedAt) ||
    !(payload instanceof Uint8Array) ||
    payload.byteLength > MAX_UNIT_SNAPSHOT_BYTES
  ) {
    return undefined;
  }
  return { unitId, fingerprint, version, readsHash, dbEpoch, watermarkSeq, updatedAt, payload };
}

function encodeUnitRow(row: UnitSnapshotRow): Uint8Array | undefined {
  if (
    typeof row.unitId !== "string" ||
    typeof row.fingerprint !== "string" ||
    !Number.isFinite(row.version) ||
    typeof row.readsHash !== "string" ||
    typeof row.dbEpoch !== "string" ||
    !Number.isFinite(row.watermarkSeq) ||
    !Number.isFinite(row.updatedAt) ||
    !(row.payload instanceof Uint8Array) ||
    row.payload.byteLength > MAX_UNIT_SNAPSHOT_BYTES
  ) {
    return undefined;
  }
  const version = Math.trunc(row.version);
  const watermarkSeq = Math.trunc(row.watermarkSeq);
  const updatedAt = Math.trunc(row.updatedAt);
  if (!Number.isSafeInteger(version) || !Number.isSafeInteger(watermarkSeq) || !Number.isSafeInteger(updatedAt)) {
    return undefined;
  }
  const map: ValueMap = {
    v: CHECKPOINT_FORMAT_VERSION,
    unitId: row.unitId,
    fingerprint: row.fingerprint,
    version,
    readsHash: row.readsHash,
    dbEpoch: row.dbEpoch,
    watermarkSeq,
    updatedAt,
    payload: row.payload,
  };
  return encode(map);
}

function parseCityRow(raw: unknown): CityCheckpoint | undefined {
  if (!isObj(raw) || raw.v !== CHECKPOINT_FORMAT_VERSION || !isObj(raw.holders) || !Array.isArray(raw.terms)) return undefined;
  const { did, residents, updatedAt, closed, dbEpoch, seatDids, openSeats } = raw;
  const { coordinator, curator, inviter } = raw.holders;
  if (
    typeof did !== "string" ||
    did === "" ||
    !isStrings(residents) ||
    !isSafeInt(updatedAt) ||
    !isStrings(coordinator) ||
    !isStrings(curator) ||
    !isStrings(inviter) ||
    (seatDids !== undefined && !isStringMap(seatDids)) ||
    (openSeats !== undefined && !isStringMap(openSeats)) ||
    (closed !== undefined && !isSafeInt(closed)) ||
    (dbEpoch !== undefined && typeof dbEpoch !== "string")
  ) {
    return undefined;
  }
  const terms: OfficeTerm[] = [];
  for (const item of raw.terms) {
    if (!isObj(item) || typeof item.who !== "string" || !isRole(item.role) || !isSafeInt(item.from)) return undefined;
    if (item.until !== undefined && !isSafeInt(item.until)) return undefined;
    terms.push({ who: item.who, role: item.role, from: item.from, ...(item.until === undefined ? {} : { until: item.until }) });
  }
  return {
    did,
    residents: [...residents],
    holders: { coordinator: [...coordinator], curator: [...curator], inviter: [...inviter] },
    terms,
    ...(seatDids === undefined ? {} : { seatDids: { ...seatDids } }),
    ...(openSeats === undefined ? {} : { openSeats: { ...openSeats } }),
    ...(closed === undefined ? {} : { closed }),
    ...(dbEpoch === undefined ? {} : { dbEpoch }),
    updatedAt,
  };
}

function encodeCityRow(row: CityCheckpoint): Uint8Array | undefined {
  if (
    typeof row.did !== "string" ||
    row.did === "" ||
    !isStrings(row.residents) ||
    !Number.isFinite(row.updatedAt) ||
    !isObj(row.holders) ||
    !isStrings(row.holders.coordinator) ||
    !isStrings(row.holders.curator) ||
    !isStrings(row.holders.inviter) ||
    !Array.isArray(row.terms) ||
    (row.seatDids !== undefined && !isStringMap(row.seatDids)) ||
    (row.openSeats !== undefined && !isStringMap(row.openSeats)) ||
    (row.closed !== undefined && !Number.isFinite(row.closed)) ||
    (row.dbEpoch !== undefined && typeof row.dbEpoch !== "string")
  ) {
    return undefined;
  }
  const updatedAt = Math.trunc(row.updatedAt);
  const closed = row.closed === undefined ? undefined : Math.trunc(row.closed);
  if (!Number.isSafeInteger(updatedAt) || (closed !== undefined && !Number.isSafeInteger(closed))) return undefined;
  const terms: ValueMap[] = [];
  for (const item of row.terms) {
    if (typeof item.who !== "string" || !isRole(item.role) || !Number.isFinite(item.from)) return undefined;
    const from = Math.trunc(item.from);
    const until = item.until === undefined ? undefined : Math.trunc(item.until);
    if (!Number.isSafeInteger(from) || (until !== undefined && !Number.isSafeInteger(until))) return undefined;
    terms.push({
      who: item.who,
      role: item.role,
      from,
      ...(until === undefined ? {} : { until }),
    });
  }
  const map: ValueMap = {
    v: CHECKPOINT_FORMAT_VERSION,
    did: row.did,
    residents: [...row.residents],
    holders: {
      coordinator: [...row.holders.coordinator],
      curator: [...row.holders.curator],
      inviter: [...row.holders.inviter],
    },
    terms,
    ...(row.seatDids === undefined ? {} : { seatDids: { ...row.seatDids } }),
    ...(row.openSeats === undefined ? {} : { openSeats: { ...row.openSeats } }),
    ...(closed === undefined ? {} : { closed }),
    ...(row.dbEpoch === undefined ? {} : { dbEpoch: row.dbEpoch }),
    updatedAt,
  };
  return encode(map);
}

async function defaultGetRoot(): Promise<OpfsDirLike | undefined> {
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return undefined;
  try {
    return await getDir.call(globalThis.navigator.storage);
  } catch {
    return undefined;
  }
}

export class CheckpointOpfs {
  private readonly storeSubdir: string;
  private readonly getRootFn: () => Promise<OpfsDirLike | undefined>;
  private readonly customRoot: boolean;
  private readonly createSyncWorkerFn: (() => OpfsSyncWriteWorkerLike | undefined) | undefined;
  private readonly locks: CheckpointLockManagerLike | undefined;
  private readonly keyQueues = new Map<string, Promise<void>>();
  private readonly pendingWorkerWrites = new Map<number, (ok: boolean) => void>();
  private clearGate: Promise<void> = Promise.resolve();
  private epoch = 0;
  private nextWorkerReqId = 1;
  private syncWorker: OpfsSyncWriteWorkerLike | undefined;
  private syncWorkerUrl: string | undefined;
  private closed = false;

  constructor(storeName: string, options: CheckpointOpfsOptions = {}) {
    this.storeSubdir = opfsRecordSubdir(storeName);
    this.customRoot = typeof options.getRoot === "function";
    this.getRootFn = options.getRoot ?? defaultGetRoot;
    this.createSyncWorkerFn = options.createSyncWorker;
    this.locks = options.locks ?? globalThis.navigator?.locks;
  }

  private withStoreLock<T>(run: () => Promise<T>): Promise<T> {
    const locks = this.locks;
    if (!locks) return run();
    return locks.request(`pol-checkpoint:${this.storeSubdir}`, {}, () => run()) as Promise<T>;
  }

  private async root(): Promise<OpfsDirLike | undefined> {
    if (this.closed) return undefined;
    try {
      return await this.getRootFn();
    } catch {
      return undefined;
    }
  }

  private async bucketDir(bucket: Bucket, create: boolean): Promise<OpfsDirLike | undefined> {
    const root = await this.root();
    if (!root || this.closed) return undefined;
    try {
      const opts = create ? { create: true } : undefined;
      const recordsRoot = await root.getDirectoryHandle(OPFS_RECORDS_ROOT, opts);
      const storeDir = await recordsRoot.getDirectoryHandle(this.storeSubdir, opts);
      const checkpointsDir = await storeDir.getDirectoryHandle(CHECKPOINTS_DIR, opts);
      return await checkpointsDir.getDirectoryHandle(bucket, opts);
    } catch {
      return undefined;
    }
  }

  private serializeKey<T>(bucket: Bucket, fileName: string, run: (startEpoch: number) => Promise<T>, fallback: T): Promise<T> {
    if (this.closed) return Promise.resolve(fallback);
    const startEpoch = this.epoch;
    const queueKey = `${bucket}\u0000${fileName}`;
    const gate = this.clearGate;
    const prev = this.keyQueues.get(queueKey) ?? Promise.resolve();
    const task = prev
      .then(() => gate)
      .then(() => {
        if (this.closed || startEpoch !== this.epoch) return fallback;
        return this.withStoreLock(() => {
          if (this.closed || startEpoch !== this.epoch) return Promise.resolve(fallback);
          return run(startEpoch);
        });
      });
    const tail = task.then(
      () => undefined,
      () => undefined,
    );
    this.keyQueues.set(queueKey, tail);
    void tail.then(() => {
      if (this.keyQueues.get(queueKey) === tail) this.keyQueues.delete(queueKey);
    });
    return task;
  }

  private async readBytes(bucket: Bucket, key: string): Promise<Uint8Array | undefined> {
    if (this.closed) return undefined;
    const fileName = checkpointFileName(key);
    const queueKey = `${bucket}\u0000${fileName}`;
    await this.clearGate;
    const inflight = this.keyQueues.get(queueKey);
    if (inflight) await inflight;
    if (this.closed) return undefined;
    const dir = await this.bucketDir(bucket, false);
    if (!dir || this.closed) return undefined;
    try {
      const fileHandle = await dir.getFileHandle(fileName);
      const file = await fileHandle.getFile();
      if (this.closed) return undefined;
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return undefined;
    }
  }

  private ensureSyncWorker(): OpfsSyncWriteWorkerLike | undefined {
    if (this.closed) return undefined;
    if (this.syncWorker) return this.syncWorker;
    let worker: OpfsSyncWriteWorkerLike | undefined;
    let url: string | undefined;
    if (this.createSyncWorkerFn) {
      try {
        worker = this.createSyncWorkerFn();
      } catch {
        return undefined;
      }
    } else if (
      !this.customRoot &&
      typeof Worker === "function" &&
      typeof Blob === "function" &&
      typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function"
    ) {
      try {
        const blob = new Blob([SYNC_WRITE_WORKER_SOURCE], { type: "text/javascript" });
        url = URL.createObjectURL(blob);
        worker = new Worker(url);
      } catch {
        if (url && typeof URL.revokeObjectURL === "function") {
          try {
            URL.revokeObjectURL(url);
          } catch {}
        }
        return undefined;
      }
    }
    if (!worker) return undefined;
    worker.onmessage = (event) => {
      const data = event.data;
      if (!isObj(data) || typeof data.id !== "number") return;
      const done = this.pendingWorkerWrites.get(data.id);
      if (!done) return;
      this.pendingWorkerWrites.delete(data.id);
      done(data.ok === true);
    };
    worker.onerror = () => {
      this.terminateSyncWorker();
    };
    this.syncWorker = worker;
    this.syncWorkerUrl = url;
    return worker;
  }

  private terminateSyncWorker(): void {
    const worker = this.syncWorker;
    const url = this.syncWorkerUrl;
    this.syncWorker = undefined;
    this.syncWorkerUrl = undefined;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      try {
        worker.terminate();
      } catch {}
    }
    if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
    if (this.pendingWorkerWrites.size > 0) {
      const pending = [...this.pendingWorkerWrites.values()];
      this.pendingWorkerWrites.clear();
      for (const done of pending) done(false);
    }
  }

  private writeViaSyncWorker(bucket: Bucket, fileName: string, bytes: Uint8Array): Promise<boolean> {
    const worker = this.ensureSyncWorker();
    if (!worker || this.closed) return Promise.resolve(false);
    const id = this.nextWorkerReqId++;
    const owned = copyToOwnedBytes(bytes);
    const path = [OPFS_RECORDS_ROOT, this.storeSubdir, CHECKPOINTS_DIR, bucket, fileName];
    return new Promise<boolean>((resolve) => {
      this.pendingWorkerWrites.set(id, resolve);
      try {
        worker.postMessage({ id, path, bytes: owned }, [owned.buffer]);
      } catch {
        this.pendingWorkerWrites.delete(id);
        resolve(false);
      }
    });
  }

  private async readExistingInDir(dir: OpfsDirLike, fileName: string): Promise<Uint8Array | undefined> {
    try {
      const existingHandle = await dir.getFileHandle(fileName);
      const file = await existingHandle.getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      return bytes.byteLength > 0 ? bytes : undefined;
    } catch {
      return undefined;
    }
  }

  private writeBytes(
    bucket: Bucket,
    key: string,
    bytes: Uint8Array,
    shouldSkip?: (existingBytes: Uint8Array) => boolean,
  ): Promise<boolean> {
    const fileName = checkpointFileName(key);
    return this.serializeKey(
      bucket,
      fileName,
      async (startEpoch) => {
        if (this.closed || startEpoch !== this.epoch) return false;
        const dir = await this.bucketDir(bucket, true);
        if (!dir || this.closed || startEpoch !== this.epoch) return false;
        if (shouldSkip) {
          const existingBytes = await this.readExistingInDir(dir, fileName);
          if (this.closed || startEpoch !== this.epoch) return false;
          if (existingBytes && shouldSkip(existingBytes)) return false;
        }
        let fileHandle: OpfsFileHandleLike;
        try {
          fileHandle = await dir.getFileHandle(fileName, { create: true });
        } catch {
          return false;
        }
        if (this.closed || startEpoch !== this.epoch) return false;
        if (typeof fileHandle.createWritable === "function") {
          let writable: OpfsWritableLike | undefined;
          try {
            writable = await fileHandle.createWritable();
            if (this.closed || startEpoch !== this.epoch) {
              await writable.abort?.();
              return false;
            }
            await writable.write(copyToOwnedBytes(bytes));
            await writable.close();
            return true;
          } catch {
            if (writable) {
              try {
                await writable.abort?.();
              } catch {}
            }
            return false;
          }
        }
        return this.writeViaSyncWorker(bucket, fileName, bytes);
      },
      false,
    );
  }

  private deleteKey(bucket: Bucket, key: string): Promise<void> {
    const fileName = checkpointFileName(key);
    return this.serializeKey(
      bucket,
      fileName,
      async (startEpoch) => {
        if (this.closed || startEpoch !== this.epoch) return;
        const dir = await this.bucketDir(bucket, false);
        if (!dir || this.closed || startEpoch !== this.epoch) return;
        try {
          await dir.removeEntry(fileName);
        } catch {}
      },
      undefined,
    );
  }

  async getUnit(unitId: string): Promise<UnitSnapshotRow | undefined> {
    const bytes = await this.readBytes(UNITS_DIR, unitId);
    if (!bytes) return undefined;
    let decoded: Value;
    try {
      decoded = decode(bytes);
    } catch {
      return undefined;
    }
    const row = parseUnitRow(decoded);
    return row && row.unitId === unitId ? row : undefined;
  }

  putUnit(row: UnitSnapshotRow): Promise<boolean> {
    const bytes = encodeUnitRow(row);
    if (!bytes) return Promise.resolve(false);
    const nextVersion = Math.trunc(row.version);
    const nextSeq = Math.trunc(row.watermarkSeq);
    return this.writeBytes(UNITS_DIR, row.unitId, bytes, (existingBytes) => {
      try {
        const existing = parseUnitRow(decode(existingBytes));
        return Boolean(
          existing &&
            existing.unitId === row.unitId &&
            existing.dbEpoch === row.dbEpoch &&
            existing.fingerprint === row.fingerprint &&
            existing.version === nextVersion &&
            existing.readsHash === row.readsHash &&
            existing.watermarkSeq > nextSeq,
        );
      } catch {
        return false;
      }
    });
  }

  async deleteUnit(unitId: string): Promise<void> {
    await this.deleteKey(UNITS_DIR, unitId);
  }

  async getCity(did: string): Promise<CityCheckpoint | undefined> {
    const bytes = await this.readBytes(CITIES_DIR, did);
    if (!bytes) return undefined;
    let decoded: Value;
    try {
      decoded = decode(bytes);
    } catch {
      return undefined;
    }
    const row = parseCityRow(decoded);
    return row && row.did === did ? row : undefined;
  }

  async putCity(row: CityCheckpoint): Promise<void> {
    const bytes = encodeCityRow(row);
    if (!bytes) return;
    const nextUpdatedAt = Math.trunc(row.updatedAt);
    await this.writeBytes(CITIES_DIR, row.did, bytes, (existingBytes) => {
      try {
        const existing = parseCityRow(decode(existingBytes));
        return Boolean(existing && existing.did === row.did && existing.dbEpoch === row.dbEpoch && existing.updatedAt > nextUpdatedAt);
      } catch {
        return false;
      }
    });
  }

  async deleteCity(did: string): Promise<void> {
    await this.deleteKey(CITIES_DIR, did);
  }

  async clear(): Promise<void> {
    if (this.closed) return;
    this.epoch += 1;
    const inflight = [...this.keyQueues.values()];
    const next = this.clearGate.then(async () => {
      await Promise.allSettled(inflight);
      if (this.closed) return;
      await this.withStoreLock(async () => {
        if (this.closed) return;
        const root = await this.root();
        if (!root || this.closed) return;
        try {
          const recordsRoot = await root.getDirectoryHandle(OPFS_RECORDS_ROOT);
          const storeDir = await recordsRoot.getDirectoryHandle(this.storeSubdir);
          await storeDir.removeEntry(CHECKPOINTS_DIR, { recursive: true });
        } catch {}
      });
    });
    this.clearGate = next;
    await next;
  }

  close(): void {
    this.closed = true;
    this.epoch += 1;
    this.terminateSyncWorker();
  }
}
