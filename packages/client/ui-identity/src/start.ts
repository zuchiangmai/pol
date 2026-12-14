import type { KeyringKv } from "@pol/contract/identity";
import {
  POD_ANCHOR_PREFIX,
  POD_DEVICE_DATA,
  type PodScope,
  type PodWebStorage,
  podScope,
  purgePodStorage,
  readPodAnchor,
  writePodAnchor,
} from "@pol/contract/pod";
import { decode, encode, utf8, type ValueMap } from "@pol/zu";
import { type Held, keysHere } from "./keys.ts";

const OPFS_RECORDS_ROOT = "pol-records";
const OPFS_AUX_ROOT = "pol-sqlite";
const OPFS_FILE_BLOBS_ROOT = "pol-files-blobs";

function opfsSubdir(dbName: string): string {
  let out = "";
  for (let i = 0; i < dbName.length; i++) {
    const code = dbName.charCodeAt(i);
    const ch = dbName[i] ?? "";
    const safe = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === "-" || ch === ".";
    out += safe ? ch : `_${code.toString(16).padStart(2, "0")}`;
  }
  return out === "" ? "default" : out;
}

function opfsRecordSubdirForDid(did: string): string {
  return opfsSubdir(`pol-records:${did}`);
}

function decodeOpfsSubdir(subdir: string): string {
  if (subdir === "default") return "";
  return subdir.replace(/_([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function isAccountAuxDb(dbName: string, did: string): boolean {
  if (did === "" || dbName === `pol-data:${did}:health` || dbName.startsWith(`${POD_DEVICE_DATA}:`)) return false;
  return dbName === `pol-files:${did}` || dbName === `pol-data:${did}` || dbName.startsWith(`pol-data:${did}:`);
}

export interface OpfsPurgeDirHandle {
  removeEntry(name: string, options: { recursive: boolean }): Promise<void>;
  entries?(): AsyncIterable<[string, unknown]>;
}

export interface OpfsPurgeEnv {
  readonly locks?:
    | {
        request(name: string, options: { readonly signal: AbortSignal }, callback: () => Promise<void>): Promise<unknown>;
      }
    | undefined;
  readonly getDirectory?:
    | (() => Promise<{
        getDirectoryHandle(name: string): Promise<OpfsPurgeDirHandle>;
      }>)
    | undefined;
  readonly waitMs?: number;
}

function isBusyOpfsError(err: unknown): boolean {
  if (err !== null && typeof err === "object" && "name" in err) {
    const name = String(err.name);
    if (name === "NoModificationAllowedError" || name === "InvalidStateError") return true;
  }
  return err instanceof Error && /NoModificationAllowedError|InvalidStateError|access handle/i.test(err.message);
}

const PURGE_RETRY_DELAYS_MS = [2, 4, 8, 16] as const;

async function removePurgeEntryWithRetry(dir: OpfsPurgeDirHandle | undefined, name: string): Promise<void> {
  if (!dir) return;
  for (let attempt = 0; attempt <= PURGE_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await dir.removeEntry(name, { recursive: true });
      return;
    } catch (err) {
      const delay = PURGE_RETRY_DELAYS_MS[attempt];
      if (!isBusyOpfsError(err) || delay === undefined) return;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

export async function purgeOpfsAccountRecords(did: string, env: OpfsPurgeEnv = {}): Promise<void> {
  const storage = globalThis.navigator?.storage;
  const getDir = env.getDirectory ?? (typeof storage?.getDirectory === "function" ? () => storage.getDirectory() : undefined);
  if (!getDir || did === "") return;
  const remove = async (): Promise<void> => {
    try {
      const root = await getDir();
      const recordsRoot = await root.getDirectoryHandle(OPFS_RECORDS_ROOT);
      await removePurgeEntryWithRetry(recordsRoot, opfsRecordSubdirForDid(did));
    } catch {}
  };
  const locks = env.locks ?? globalThis.navigator?.locks;
  if (!locks) return remove();
  const gaveUp = new AbortController();
  const timer = setTimeout(() => gaveUp.abort(), env.waitMs ?? 5_000);
  try {
    await locks.request(`pol-opfs-lock:pol-records:${did}`, { signal: gaveUp.signal }, remove);
  } catch {
    await remove();
  } finally {
    clearTimeout(timer);
  }
}

export type WebStorage = PodWebStorage;
export type AccountScope = PodScope;

const LEGACY_APPS = "pol.apps";
const LEGACY_APPS_CITY = "pol.apps.";
const LEGACY_PLACES = "pol.places";
const CARRIED = "pol.apps.carried";
const HEALTH_MIGRATED = "pol.health.device-migrated";
const KEYRING_HINT = "pol.keyring.hint";
const KEYRING_DID = "pol.keyring.did";

export type KeyringHint = "active" | "signed-out" | "empty";

export interface BootAccountResult {
  readonly resolved: boolean;
  readonly did: string | undefined;
}

function isValidDidHint(value: string | null | undefined): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.startsWith("did:") && trimmed.length > 4 && !/\s/.test(trimmed);
}

export function readActiveKeyringDid(storage: WebStorage | undefined): string | undefined {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(KEYRING_DID);
    return isValidDidHint(raw) ? raw.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function writeActiveKeyringDid(storage: WebStorage | undefined, did: string | undefined): void {
  if (!storage) return;
  try {
    if (isValidDidHint(did)) storage.setItem(KEYRING_DID, did.trim());
    else storage.removeItem(KEYRING_DID);
  } catch {}
}

interface EnumerableStorage {
  readonly length: number;
  key(index: number): string | null;
}

function isEnumerableStorage(storage: WebStorage): storage is WebStorage & EnumerableStorage {
  return (
    "length" in storage &&
    typeof (storage as { readonly length?: unknown }).length === "number" &&
    "key" in storage &&
    typeof (storage as { readonly key?: unknown }).key === "function"
  );
}

const ACCOUNT_KEY_PREFIXES = [POD_ANCHOR_PREFIX, "pol.apps", "pol.places", "sibian-os:"] as const;
const V03_ACCOUNT_KEY_PREFIXES = [`${POD_ANCHOR_PREFIX}did:`, "pol.apps:did:", "pol.places:did:", "pol.apps.carried:did:"] as const;

type MaybeDegradedKv = KeyringKv & { readonly degraded?: () => boolean };

export function isDegradedKv(kv: KeyringKv | undefined): boolean {
  const candidate: MaybeDegradedKv | undefined = kv;
  return typeof candidate?.degraded === "function" && candidate.degraded() === true;
}

export function readExplicitKeyringHint(storage: WebStorage | undefined): KeyringHint | undefined {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(KEYRING_HINT);
    if (raw === "active" || raw === "signed-out") return raw;
    if (raw === "none") {
      if (isEnumerableStorage(storage)) {
        for (let i = 0; i < storage.length; i++) {
          const k = storage.key(i);
          if (k !== null && V03_ACCOUNT_KEY_PREFIXES.some((prefix) => k.startsWith(prefix))) return undefined;
        }
      }
      return "empty";
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function readKeyringHint(storage: WebStorage | undefined): KeyringHint | undefined {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(KEYRING_HINT);
    if (raw === "empty" || raw === "reconcile") return undefined;
  } catch {}
  const explicit = readExplicitKeyringHint(storage);
  if (explicit !== undefined) return explicit;
  try {
    if (!isEnumerableStorage(storage)) return undefined;
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && ACCOUNT_KEY_PREFIXES.some((prefix) => k.startsWith(prefix))) return undefined;
    }
    return "empty";
  } catch {
    return undefined;
  }
}

export function writeKeyringHint(storage: WebStorage | undefined, hint: KeyringHint, did?: string): void {
  if (!storage) return;
  try {
    storage.setItem(KEYRING_HINT, hint === "empty" ? "none" : hint);
    if (hint === "active") {
      if (did !== undefined) writeActiveKeyringDid(storage, did);
    } else {
      storage.removeItem(KEYRING_DID);
    }
  } catch {}
}

export function writeKeyringReconcileHint(storage: WebStorage | undefined): void {
  if (!storage) return;
  try {
    storage.setItem(KEYRING_HINT, "reconcile");
    storage.removeItem(KEYRING_DID);
  } catch {}
}

export function readBootAccount(storage: WebStorage | undefined): BootAccountResult {
  const hint = readKeyringHint(storage);
  if (hint === "empty" || hint === "signed-out") {
    writeKeyringHint(storage, hint);
    return { resolved: true, did: undefined };
  }
  if (hint === "active") {
    const did = readActiveKeyringDid(storage);
    if (did !== undefined) {
      migrateAccountStorage(did, storage);
      return { resolved: true, did };
    }
  }
  return { resolved: false, did: undefined };
}

export const DEVICE_DATA = POD_DEVICE_DATA;
export { readPodAnchor, writePodAnchor };

export const QUIET_BOOT = "pol:quiet-boot";

export const RETURN_TO = "pol:return-to";

export function markQuietBoot(): void {
  try {
    globalThis.sessionStorage?.setItem(QUIET_BOOT, "1");
  } catch {}
}

export function saveReturnTo(address: string): void {
  if (!address.startsWith("/")) return;
  try {
    if (address === "/") globalThis.sessionStorage?.removeItem(RETURN_TO);
    else globalThis.sessionStorage?.setItem(RETURN_TO, address);
  } catch {}
}

export function readReturnTo(): string | undefined {
  try {
    const val = globalThis.sessionStorage?.getItem(RETURN_TO);
    return val?.startsWith("/") ? val : undefined;
  } catch {
    return undefined;
  }
}

export function consumeReturnTo(): string | undefined {
  const val = readReturnTo();
  try {
    globalThis.sessionStorage?.removeItem(RETURN_TO);
  } catch {}
  return val;
}

export function isEmbeddedBrowser(ua: string = globalThis.navigator?.userAgent ?? ""): boolean {
  return /MicroMessenger|Weibo|\bQQ\/|DingTalk|LarkLocale|Feishu|BytedanceWebview|FBAN|FBAV|Instagram|\bLine\//i.test(ua);
}

export function accountScope(did: string | undefined, city: string, otherCity: boolean): AccountScope {
  return podScope(did, city, otherCity);
}

export function migrateAccountStorage(did: string, storage: WebStorage | undefined): void {
  if (!storage) return;
  try {
    const legacyApps = storage.getItem(LEGACY_APPS);
    if (legacyApps !== null) {
      const target = `pol.apps:${did}`;
      if (storage.getItem(target) === null) storage.setItem(target, legacyApps);
      storage.removeItem(LEGACY_APPS);
    }
    const legacyPlaces = storage.getItem(LEGACY_PLACES);
    if (legacyPlaces !== null) {
      const target = `pol.places:${did}`;
      if (storage.getItem(target) === null) storage.setItem(target, legacyPlaces);
      storage.removeItem(LEGACY_PLACES);
    }
    const cityKeys: string[] = [];
    const legacyDeviceKeys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(LEGACY_APPS_CITY) && k !== CARRIED) cityKeys.push(k);
      if (k === "pol.apps:device" || k?.startsWith("pol.apps:device:")) legacyDeviceKeys.push(k);
    }
    for (const k of cityKeys) {
      const city = k.slice(LEGACY_APPS_CITY.length);
      const val = storage.getItem(k);
      const target = `pol.apps:${did}:${city}`;
      if (val !== null && storage.getItem(target) === null) storage.setItem(target, val);
      storage.removeItem(k);
    }
    for (const k of legacyDeviceKeys) {
      storage.removeItem(k);
    }
  } catch {}
}

interface RawSealed {
  readonly type: string;
  readonly key: string;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB failed"));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB tx failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB tx aborted"));
  });
}

function openHealthDataDb(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  const open = idb.open(name, 1);
  open.onupgradeneeded = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    if (!db.objectStoreNames.contains("items")) db.createObjectStore("items");
  };
  return idbReq(open);
}

const healthLabel = (type: string, key: string): Uint8Array<ArrayBuffer> => utf8(`health\u0000${type}\u0000${key}`).slice();

async function copyOpfsHealthDir(fromSubdir: string): Promise<void> {
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return;
  try {
    const root = await getDir.call(globalThis.navigator.storage);
    const healthRoot = await root.getDirectoryHandle("health");
    const src = await healthRoot.getDirectoryHandle(fromSubdir);
    const dst = await healthRoot.getDirectoryHandle("device", { create: true });
    const existing = await dst.getFileHandle("health.db").catch(() => undefined);
    if (existing) return;
    if (typeof src.entries !== "function") return;
    for await (const [name, handle] of src.entries()) {
      if (handle.kind !== "file") continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      const out = await dst.getFileHandle(name, { create: true });
      if (typeof out.createWritable === "function") {
        const writable = await out.createWritable();
        await writable.write(bytes);
        await writable.close();
      }
    }
  } catch {}
}

export async function migrateHealthToDevice(
  preferredDid: string | undefined,
  options: { readonly storage?: WebStorage | undefined; readonly idb?: IDBFactory | undefined } = {},
): Promise<void> {
  const { storage, idb } = options;
  if (!idb || typeof crypto?.subtle === "undefined") return;
  try {
    if (storage?.getItem(HEALTH_MIGRATED) === "1") return;
    const listed = (await idb.databases?.()) ?? [];
    const targetName = `${DEVICE_DATA}:health`;
    const candidates = listed.map((d) => d.name ?? "").filter((name) => name.startsWith("pol-data:did:") && name.endsWith(":health"));
    if (preferredDid && !candidates.includes(`pol-data:${preferredDid}:health`) && listed.length === 0) {
      storage?.setItem(HEALTH_MIGRATED, "1");
      return;
    }
    const chosenName =
      preferredDid && candidates.includes(`pol-data:${preferredDid}:health`) ? `pol-data:${preferredDid}:health` : candidates[0];
    if (!chosenName) {
      storage?.setItem(HEALTH_MIGRATED, "1");
      return;
    }
    const legacyDid = chosenName.slice("pol-data:".length, -":health".length);
    const dstDb = await openHealthDataDb(idb, targetName);
    try {
      const dstExisting = await idbReq(dstDb.transaction("items", "readonly").objectStore("items").getAll() as IDBRequest<RawSealed[]>);
      if (dstExisting.length > 0) {
        storage?.setItem(HEALTH_MIGRATED, "1");
        return;
      }
      const srcDb = await openHealthDataDb(idb, chosenName);
      try {
        const srcKey = await idbReq(
          srcDb.transaction("meta", "readonly").objectStore("meta").get("key") as IDBRequest<CryptoKey | undefined>,
        );
        const srcItems = await idbReq(srcDb.transaction("items", "readonly").objectStore("items").getAll() as IDBRequest<RawSealed[]>);
        if (!srcKey || srcItems.length === 0) {
          storage?.setItem(HEALTH_MIGRATED, "1");
          return;
        }
        let dstKey = await idbReq(
          dstDb.transaction("meta", "readonly").objectStore("meta").get("key") as IDBRequest<CryptoKey | undefined>,
        );
        if (!dstKey) {
          dstKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
          const keyTx = dstDb.transaction("meta", "readwrite");
          keyTx.objectStore("meta").put(dstKey, "key");
          await idbTx(keyTx);
        }
        const prefix = `p:${legacyDid}:`;
        const migrated: RawSealed[] = [];
        for (const item of srcItems) {
          const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: item.iv.slice(), additionalData: healthLabel(item.type, item.key) },
            srcKey,
            item.ciphertext.slice(),
          );
          const value = decode(new Uint8Array(plain)) as ValueMap;
          const nextKey =
            item.type === "health/scratch" && item.key.startsWith(prefix) ? `p:device:${item.key.slice(prefix.length)}` : item.key;
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const ciphertext = new Uint8Array(
            await crypto.subtle.encrypt(
              { name: "AES-GCM", iv, additionalData: healthLabel(item.type, nextKey) },
              dstKey,
              encode(value).slice(),
            ),
          );
          migrated.push({ type: item.type, key: nextKey, iv, ciphertext });
        }
        const writeTx = dstDb.transaction("items", "readwrite");
        const store = writeTx.objectStore("items");
        for (const item of migrated) store.put(item, `${item.type}\u0000${item.key}`);
        await idbTx(writeTx);
      } finally {
        srcDb.close();
      }
    } finally {
      dstDb.close();
    }
    await copyOpfsHealthDir(legacyDid.slice(0, 16));
    storage?.setItem(HEALTH_MIGRATED, "1");
  } catch {}
}

async function purgeOpfsAccountAux(did: string, env: OpfsPurgeEnv = {}): Promise<void> {
  const storage = globalThis.navigator?.storage;
  const getDir = env.getDirectory ?? (typeof storage?.getDirectory === "function" ? () => storage.getDirectory() : undefined);
  if (!getDir || did === "") return;
  let auxRoot: OpfsPurgeDirHandle | undefined;
  let blobsRoot: OpfsPurgeDirHandle | undefined;
  const foundNames = new Set<string>();
  try {
    const root = await getDir();
    auxRoot = await root.getDirectoryHandle(OPFS_AUX_ROOT).catch(() => undefined);
    blobsRoot = await root.getDirectoryHandle(OPFS_FILE_BLOBS_ROOT).catch(() => undefined);
    if (!auxRoot && !blobsRoot) return;
    let scannedAny = false;
    if (auxRoot && typeof auxRoot.entries === "function") {
      scannedAny = true;
      for await (const [subdir] of auxRoot.entries()) {
        const dbName = decodeOpfsSubdir(subdir);
        if (isAccountAuxDb(dbName, did)) foundNames.add(dbName);
      }
    }
    if (blobsRoot && typeof blobsRoot.entries === "function") {
      scannedAny = true;
      for await (const [subdir] of blobsRoot.entries()) {
        const dbName = decodeOpfsSubdir(subdir);
        if (isAccountAuxDb(dbName, did)) foundNames.add(dbName);
      }
    }
    if (!scannedAny) {
      for (const name of [`pol-files:${did}`, `pol-data:${did}`, `pol-data:${did}:personal`]) foundNames.add(name);
    }
  } catch {
    return;
  }
  const locks = env.locks ?? globalThis.navigator?.locks;
  const waitMs = env.waitMs ?? 5_000;
  await Promise.all(
    [...foundNames].map(async (dbName) => {
      const sub = opfsSubdir(dbName);
      const remove = async (): Promise<void> => {
        await removePurgeEntryWithRetry(auxRoot, sub);
        await removePurgeEntryWithRetry(blobsRoot, sub);
      };
      if (!locks) return remove();
      const gaveUp = new AbortController();
      const timer = setTimeout(() => gaveUp.abort(), waitMs);
      try {
        await locks.request(`pol-opfs-lock:${dbName}`, { signal: gaveUp.signal }, remove);
      } catch {
        await remove();
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

export async function activeAccount(
  options: { readonly storage?: WebStorage | undefined; readonly idb?: IDBFactory | undefined; readonly kv?: KeyringKv | undefined } = {},
): Promise<string | undefined> {
  const hint = readKeyringHint(options.storage);
  if (hint === "empty" || hint === "signed-out") {
    writeKeyringHint(options.storage, hint);
    return undefined;
  }
  const keys = options.kv ? keysHere(options.kv) : keysHere(options.idb);
  let held: Held | undefined;
  try {
    held = await keys.load();
  } catch {
    return undefined;
  }
  if (held?.did) {
    writeKeyringHint(options.storage, "active", held.did);
    migrateAccountStorage(held.did, options.storage);
    let existingAnchor: string | null = null;
    try {
      existingAnchor = options.storage?.getItem(`${POD_ANCHOR_PREFIX}${held.did}`) ?? null;
    } catch {}
    if (existingAnchor === null) {
      if (held.homeCity === "") {
        try {
          options.storage?.setItem(`${POD_ANCHOR_PREFIX}${held.did}`, "none");
        } catch {}
      } else if (held.homeCity) {
        writePodAnchor(held.did, held.homeCity, options.storage);
      }
    }
  } else if (options.storage) {
    let saved: Held[];
    try {
      saved = await keys.list();
    } catch {
      return undefined;
    }
    if (saved.length > 0) {
      writeKeyringHint(options.storage, "signed-out");
    } else if (!isDegradedKv(options.kv)) {
      writeKeyringHint(options.storage, "empty");
    }
  }
  return held?.did;
}

export async function purgeAccountStorage(
  did: string,
  options: {
    readonly storage?: WebStorage | undefined;
    readonly idb?: IDBFactory | undefined;
    readonly opfs?: OpfsPurgeEnv | undefined;
  } = {},
): Promise<void> {
  const storage = options.storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  if (readActiveKeyringDid(storage) === did) writeActiveKeyringDid(storage, undefined);
  await purgePodStorage(did, options);
  await purgeOpfsAccountRecords(did, options.opfs);
  await purgeOpfsAccountAux(did, options.opfs);
}
