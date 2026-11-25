// Account-scoped storage resolution at page boot (apps/web/src/main.ts) and
// cleanup when an account is permanently removed from this device.
//
// Every signed-in person has a DID and owns an isolated set of stores on this
// device (records, files, app data spaces, app roster, kept cities). While
// signed out (no active DID), the page runs in an ephemeral in-memory visitor
// space so a logged-out desktop always shows a clean new-user view with only
// the city's default apps.

import { decode, encode, utf8, type ValueMap } from "@pol/zu";
import { keysHere } from "./keys.ts";

export interface WebStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AccountScope {
  readonly did: string | undefined;
  readonly appsKey: string;
  readonly placesKey: string;
  readonly store: { readonly keep: "auto" | "memory"; readonly name: string };
  readonly files: { readonly keep: "auto" | "memory"; readonly name: string };
  readonly data: { readonly keep: "auto" | "memory"; readonly name: string };
}

const LEGACY_APPS = "pol.apps";
const LEGACY_APPS_CITY = "pol.apps.";
const LEGACY_PLACES = "pol.places";
const CARRIED = "pol.apps.carried";
const HEALTH_MIGRATED = "pol.health.device-migrated";

/** Device-scoped app roster key used while signed out so installed standalone apps persist across reloads. */
export const DEVICE_APPS = "pol.apps:device";
/** Device-scoped IndexedDB prefix for standalone spaces (such as `health`) that stay independent of `did:zu`. */
export const DEVICE_DATA = "pol-data:device";

/**
 * One-shot sessionStorage flag read by `apps/web/index.html` and `apps/web/src/landing.ts`
 * so an in-tab reload for account switch, sign-out, or onboarding skips the sky splash animation.
 */
export const QUIET_BOOT = "pol:quiet-boot";

/** Same-tab onboarding return path preserved across full-page account-scope reloads. */
export const RETURN_TO = "pol:return-to";

/** Marks the next same-tab reload to boot quietly without replaying the landing descent animation. */
export function markQuietBoot(): void {
  try {
    globalThis.sessionStorage?.setItem(QUIET_BOOT, "1");
  } catch {
    // sessionStorage unavailable: the reload still works normally
  }
}

/** Saves a shell address to return to once creating or signing into an identity finishes across a reload. */
export function saveReturnTo(address: string): void {
  if (!address.startsWith("/")) return;
  try {
    if (address === "/") globalThis.sessionStorage?.removeItem(RETURN_TO);
    else globalThis.sessionStorage?.setItem(RETURN_TO, address);
  } catch {
    // sessionStorage unavailable
  }
}

/** Reads any saved onboarding return address without clearing it yet. */
export function readReturnTo(): string | undefined {
  try {
    const val = globalThis.sessionStorage?.getItem(RETURN_TO);
    return val?.startsWith("/") ? val : undefined;
  } catch {
    return undefined;
  }
}

/** Reads and clears the saved onboarding return address. */
export function consumeReturnTo(): string | undefined {
  const val = readReturnTo();
  try {
    globalThis.sessionStorage?.removeItem(RETURN_TO);
  } catch {
    // sessionStorage unavailable
  }
  return val;
}

/** True when the User-Agent belongs to an in-app WebView (such as WeChat) isolated from the system browser. */
export function isEmbeddedBrowser(ua: string = globalThis.navigator?.userAgent ?? ""): boolean {
  return /MicroMessenger|Weibo|\bQQ\/|DingTalk|LarkLocale|Feishu|BytedanceWebview|FBAN|FBAV|Instagram|\bLine\//i.test(ua);
}

/** The localStorage and IndexedDB names for `did`, or a visitor scope with persistent public city records and ephemeral personal scratch data when signed out. */
export function accountScope(did: string | undefined, city: string, otherCity: boolean): AccountScope {
  if (!did) {
    return {
      did: undefined,
      appsKey: otherCity ? `${DEVICE_APPS}:${city}` : DEVICE_APPS,
      placesKey: "",
      store: { keep: "auto", name: "pol-records:visitor" },
      files: { keep: "auto", name: "pol-files:visitor" },
      data: { keep: "memory", name: "pol-data" },
    };
  }
  return {
    did,
    appsKey: otherCity ? `pol.apps:${did}:${city}` : `pol.apps:${did}`,
    placesKey: `pol.places:${did}`,
    store: { keep: "auto", name: `pol-records:${did}` },
    files: { keep: "auto", name: `pol-files:${did}` },
    data: { keep: "auto", name: `pol-data:${did}` },
  };
}

/**
 * Moves unscoped single-account localStorage entries (`pol.apps`, `pol.apps.<city>`, `pol.places`) to `did`'s
 * namespace once, then deletes the unscoped keys so signing out never sees them again. Also seeds a brand-new
 * account's app roster from `pol.apps:device` (keeping `pol.apps:device` intact) so apps opened before sign-in stay.
 */
export function migrateAccountStorage(did: string, storage: WebStorage | undefined): void {
  if (!storage) return;
  try {
    const legacyApps = storage.getItem(LEGACY_APPS);
    if (legacyApps !== null) {
      const target = `pol.apps:${did}`;
      if (storage.getItem(target) === null) storage.setItem(target, legacyApps);
      storage.removeItem(LEGACY_APPS);
    }
    const deviceApps = storage.getItem(DEVICE_APPS);
    if (deviceApps !== null && storage.getItem(`pol.apps:${did}`) === null) {
      storage.setItem(`pol.apps:${did}`, deviceApps);
    }
    const legacyPlaces = storage.getItem(LEGACY_PLACES);
    if (legacyPlaces !== null) {
      const target = `pol.places:${did}`;
      if (storage.getItem(target) === null) storage.setItem(target, legacyPlaces);
      storage.removeItem(LEGACY_PLACES);
    }
    const cityKeys: string[] = [];
    const deviceCityKeys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(LEGACY_APPS_CITY) && k !== CARRIED) cityKeys.push(k);
      if (k?.startsWith(`${DEVICE_APPS}:`)) deviceCityKeys.push(k);
    }
    for (const k of cityKeys) {
      const city = k.slice(LEGACY_APPS_CITY.length);
      const val = storage.getItem(k);
      const target = `pol.apps:${did}:${city}`;
      if (val !== null && storage.getItem(target) === null) storage.setItem(target, val);
      storage.removeItem(k);
    }
    for (const k of deviceCityKeys) {
      const city = k.slice(`${DEVICE_APPS}:`.length);
      const val = storage.getItem(k);
      const target = `pol.apps:${did}:${city}`;
      if (val !== null && storage.getItem(target) === null) storage.setItem(target, val);
    }
  } catch {
    // storage inaccessible or full: nothing fails boot
  }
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
  } catch {
    // No legacy OPFS directory or browser without OPFS write handles: nothing fails boot.
  }
}

/**
 * One-time migration from legacy DID-scoped `pol-data:<did>:health` + OPFS `/health/<did.slice(0,16)>` into the
 * device-scoped `pol-data:device:health` + OPFS `/health/device` so existing residents lose no keys or scans.
 */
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
      // Browsers without indexedDB.databases(): nothing to enumerate safely without creating empty DBs.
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
  } catch {
    // Migration is best-effort and never blocks boot.
  }
}

/** Reads the active account's DID before `boot`, migrating any single-account keyring and storage in place. */
export async function activeAccount(
  options: { readonly storage?: WebStorage | undefined; readonly idb?: IDBFactory | undefined } = {},
): Promise<string | undefined> {
  const keys = keysHere(options.idb);
  const held = await keys.load().catch(() => undefined);
  if (held?.did) migrateAccountStorage(held.did, options.storage);
  await migrateHealthToDevice(held?.did, {
    storage: options.storage,
    idb: options.idb ?? (typeof indexedDB === "undefined" ? undefined : indexedDB),
  });
  return held?.did;
}

function deleteDb(idb: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = idb.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Deletes every localStorage entry and IndexedDB database owned by `did` when the account is removed from this device. */
export async function purgeAccountStorage(
  did: string,
  options: {
    readonly storage?: WebStorage | undefined;
    readonly idb?: IDBFactory | undefined;
  } = {},
): Promise<void> {
  const storage = options.storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  if (storage) {
    try {
      const drop: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k) continue;
        if (k === `pol.apps:${did}` || k.startsWith(`pol.apps:${did}:`) || k === `pol.places:${did}` || k === `${CARRIED}:${did}`) {
          drop.push(k);
        }
      }
      for (const k of drop) storage.removeItem(k);
    } catch {
      // ignore storage errors
    }
  }
  const idb = options.idb ?? (typeof indexedDB === "undefined" ? undefined : indexedDB);
  if (!idb) return;
  const names = new Set<string>([`pol-records:${did}`, `pol-files:${did}`, `pol-data:${did}:personal`]);
  try {
    const listed = (await idb.databases?.()) ?? [];
    for (const entry of listed) {
      if (
        entry.name &&
        entry.name !== `pol-data:${did}:health` &&
        !entry.name.startsWith(`${DEVICE_DATA}:`) &&
        (entry.name.endsWith(`:${did}`) || entry.name.startsWith(`pol-data:${did}:`))
      ) {
        names.add(entry.name);
      }
    }
  } catch {
    // browsers without indexedDB.databases() still delete the known names
  }
  await Promise.all([...names].map((name) => deleteDb(idb, name)));
}
