// Account-scoped storage resolution at page boot (apps/web/src/main.ts) and
// cleanup when an account is permanently removed from this device.
//
// Every signed-in person has a DID and owns an isolated set of stores on this
// device (records, files, app data spaces, app roster, kept cities). While
// signed out (no active DID), the page runs in an ephemeral in-memory visitor
// space so a logged-out desktop always shows a clean new-user view with only
// the city's default apps.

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

/**
 * One-shot sessionStorage flag read by `apps/web/index.html` and `apps/web/src/landing.ts`
 * so an in-tab reload for account switch, sign-out, or onboarding skips the sky splash animation.
 */
export const QUIET_BOOT = "pol:quiet-boot";

/** Marks the next same-tab reload to boot quietly without replaying the landing descent animation. */
export function markQuietBoot(): void {
  try {
    globalThis.sessionStorage?.setItem(QUIET_BOOT, "1");
  } catch {
    // sessionStorage unavailable: the reload still works normally
  }
}

/** The localStorage and IndexedDB names for `did`, or an ephemeral in-memory scope when signed out (`did === undefined`). */
export function accountScope(did: string | undefined, city: string, otherCity: boolean): AccountScope {
  if (!did) {
    return {
      did: undefined,
      appsKey: "",
      placesKey: "",
      store: { keep: "memory", name: "pol-records" },
      files: { keep: "memory", name: "pol-files" },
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
 * namespace once, then deletes the unscoped keys so signing out never sees them again.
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
    const legacyPlaces = storage.getItem(LEGACY_PLACES);
    if (legacyPlaces !== null) {
      const target = `pol.places:${did}`;
      if (storage.getItem(target) === null) storage.setItem(target, legacyPlaces);
      storage.removeItem(LEGACY_PLACES);
    }
    const cityKeys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(LEGACY_APPS_CITY) && k !== CARRIED) cityKeys.push(k);
    }
    for (const k of cityKeys) {
      const city = k.slice(LEGACY_APPS_CITY.length);
      const val = storage.getItem(k);
      const target = `pol.apps:${did}:${city}`;
      if (val !== null && storage.getItem(target) === null) storage.setItem(target, val);
      storage.removeItem(k);
    }
  } catch {
    // storage inaccessible or full: nothing fails boot
  }
}

/** Reads the active account's DID before `boot`, migrating any single-account keyring and storage in place. */
export async function activeAccount(
  options: { readonly storage?: WebStorage | undefined; readonly idb?: IDBFactory | undefined } = {},
): Promise<string | undefined> {
  const keys = keysHere(options.idb);
  const held = await keys.load().catch(() => undefined);
  if (held?.did) migrateAccountStorage(held.did, options.storage);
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
  const names = new Set<string>([`pol-records:${did}`, `pol-files:${did}`, `pol-data:${did}:personal`, `pol-data:${did}:health`]);
  try {
    const listed = (await idb.databases?.()) ?? [];
    for (const entry of listed) {
      if (entry.name && (entry.name.endsWith(`:${did}`) || entry.name.startsWith(`pol-data:${did}:`))) {
        names.add(entry.name);
      }
    }
  } catch {
    // browsers without indexedDB.databases() still delete the known names
  }
  await Promise.all([...names].map((name) => deleteDb(idb, name)));
}
