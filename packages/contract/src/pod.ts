// Shared contracts and pure storage-isolation helpers for the Personal Pod (`@pol/pod`).
// Lives in `@pol/contract` (base) so both framework plugins (`@pol/pod`, `@pol/places`,
// `@pol/apps`, `@pol/device`) and domain plugins (`@pol/ui-identity`, `@pol/app-vault`)
// share one definition of account/visitor scopes, cross-tab account guards, CRDT city
// roaming (`me/box` "places" slot), and safe local purge without cross-plugin code imports.

import type { Header, ValueMap } from "@pol/zu";
import type { CityStanding, KeptCity } from "./places.ts";
import type { RecordQuery } from "./records.ts";
import type { Source } from "./source.ts";

export interface PodWebStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Resolved browser storage names for one active `did` (One Account, One Pod) or a signed-out visitor. */
export interface PodScope {
  readonly did: string | undefined;
  readonly appsKey: string;
  readonly placesKey: string;
  readonly fsDbName: string;
  readonly store: { readonly keep: "auto" | "memory"; readonly name: string };
  readonly files: { readonly keep: "auto" | "memory"; readonly name: string };
  readonly data: { readonly keep: "auto" | "memory"; readonly name: string };
}

/** Device-scoped IndexedDB prefix for standalone isolated spaces (`health`) kept outside `@pol/pod`. */
export const POD_DEVICE_DATA = "pol-data:device";
export const POD_FS_PREFIX = "pod-fs:";
export const POD_ANCHOR_PREFIX = "pol.pod.anchor:";
export const POD_ACCOUNT_CHANNEL = "pol:account";
export const LEGACY_VAULT_FS_DB = "pol-vault-fs";

/** IndexedDB name holding the File System Access directory handle for `did` (`""` when signed out). */
export function podFsDbName(did: string | undefined): string {
  return did && did !== "" ? `${POD_FS_PREFIX}${did}` : "";
}

/** Reads the cached first-city sync anchor (`homeCity` DID) for `did` from `localStorage`. */
export function readPodAnchor(did: string | undefined, storage?: Pick<PodWebStorage, "getItem">): string | undefined {
  if (!did) return undefined;
  try {
    const raw = storage?.getItem(`${POD_ANCHOR_PREFIX}${did}`)?.trim();
    return raw?.startsWith("did:") ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Persists the first-city sync anchor (`homeCity` DID) for `did` in `localStorage` for 0 ms boot routing. */
export function writePodAnchor(did: string | undefined, anchor: string | undefined, storage?: Pick<PodWebStorage, "setItem">): void {
  if (!did || !anchor?.startsWith("did:")) return;
  try {
    storage?.setItem(`${POD_ANCHOR_PREFIX}${did}`, anchor);
  } catch {
    // Storage unavailable or full: in-memory keyring and me/box still hold the anchor.
  }
}

/**
 * Resolves the storage partition for `did` in `city`:
 * - Signed-in account (`did`): dedicated personal Pod (`pol-records:<did>`, `pol-files:<did>`), per-city app roster
 *   and `ctx.data` partition (`pol-data:<did>` on own city, `pol-data:<did>:<city>` on foreign cities), and per-DID
 *   disk directory handle DB (`pod-fs:<did>`).
 * - Signed-out visitor (`undefined`): read-only per-city public cache (`pol-records:pub:<city>`, `pol-files:pub:<city>`)
 *   and strictly in-memory `apps`, `places`, and `data` so visitors leave zero personal residue for future sign-ups.
 */
export function podScope(did: string | undefined, city: string, otherCity: boolean): PodScope {
  if (!did) {
    const pubSuffix = city !== "" ? `pub:${city}` : "visitor";
    return {
      did: undefined,
      appsKey: "",
      placesKey: "",
      fsDbName: "",
      store: { keep: "auto", name: `pol-records:${pubSuffix}` },
      files: { keep: "auto", name: `pol-files:${pubSuffix}` },
      data: { keep: "memory", name: "pol-data:visitor" },
    };
  }
  return {
    did,
    appsKey: otherCity && city !== "" ? `pol.apps:${did}:${city}` : `pol.apps:${did}`,
    placesKey: `pol.places:${did}`,
    fsDbName: podFsDbName(did),
    store: { keep: "auto", name: `pol-records:${did}` },
    files: { keep: "auto", name: `pol-files:${did}` },
    data: { keep: "auto", name: otherCity && city !== "" ? `pol-data:${did}:${city}` : `pol-data:${did}` },
  };
}

// ---- Purge hooks (disconnect live disk mirror BEFORE touching browser stores)

const purgeHooks = new Map<string, Set<() => void>>();

/** Registers a synchronous teardown callback invoked for `did` before `purgePodStorage` deletes any IndexedDB store. */
export function onPodAccountPurge(did: string, stop: () => void): () => void {
  if (did === "") return () => {};
  let set = purgeHooks.get(did);
  if (!set) {
    set = new Set();
    purgeHooks.set(did, set);
  }
  set.add(stop);
  return () => {
    set?.delete(stop);
    if (set && set.size === 0) purgeHooks.delete(did);
  };
}

function deleteIdbDatabase(idb: IDBFactory, name: string): Promise<void> {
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

/**
 * Safely wipes an account's browser-sandboxed Pod from this device:
 * 1. Synchronously disposes any active disk-mirror controller for `did` so empty state can NEVER mirror back to disk.
 * 2. Deletes `pod-fs:<did>` (dropping the browser's directory handle while leaving OS disk files 100% untouched).
 * 3. Removes `:did` entries in `localStorage` and deletes `pol-records:<did>`, `pol-files:<did>`, and `pol-data:<did>*`
 *    databases, while strictly preserving standalone `health` databases.
 */
export async function purgePodStorage(
  did: string,
  options: {
    readonly storage?: PodWebStorage | undefined;
    readonly idb?: IDBFactory | undefined;
  } = {},
): Promise<void> {
  const hooks = purgeHooks.get(did);
  if (hooks) {
    for (const stop of [...hooks]) {
      try {
        stop();
      } catch {
        // Best-effort synchronous teardown before DB deletion.
      }
    }
    purgeHooks.delete(did);
  }

  const storage = options.storage ?? (typeof localStorage === "undefined" ? undefined : localStorage);
  if (storage) {
    try {
      const drop: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k) continue;
        if (
          k === `pol.apps:${did}` ||
          k.startsWith(`pol.apps:${did}:`) ||
          k === `pol.places:${did}` ||
          k === `pol.apps.carried:${did}` ||
          k === `${POD_ANCHOR_PREFIX}${did}`
        ) {
          drop.push(k);
        }
      }
      for (const k of drop) storage.removeItem(k);
    } catch {
      // Ignore storage access errors.
    }
  }

  const idb = options.idb ?? (typeof indexedDB === "undefined" ? undefined : indexedDB);
  if (!idb) return;
  const names = new Set<string>([`pol-records:${did}`, `pol-files:${did}`, `pol-data:${did}:personal`, podFsDbName(did)]);
  try {
    const listed = (await idb.databases?.()) ?? [];
    for (const entry of listed) {
      const n = entry.name;
      if (!n) continue;
      if (n === `pol-data:${did}:health` || n.startsWith(`${POD_DEVICE_DATA}:`)) continue;
      if (
        n === `${POD_FS_PREFIX}${did}` ||
        n.endsWith(`:${did}`) ||
        n.startsWith(`pol-data:${did}:`) ||
        n.startsWith(`pod-records:${did}`) ||
        n.startsWith(`pod-files:${did}`) ||
        n.startsWith(`pod-local:${did}`)
      ) {
        names.add(n);
      }
    }
  } catch {
    // Browsers without indexedDB.databases() still delete the canonical per-DID names.
  }
  names.delete("");
  await Promise.all([...names].map((name) => deleteIdbDatabase(idb, name)));
}

// ---- Cross-tab active account synchronization

export interface PodAccountEvent {
  readonly activeDid: string | null;
  readonly purgedDid?: string;
}

/** Notifies sibling same-origin tabs that the active account changed or was purged. */
export function broadcastPodAccountChange(event: PodAccountEvent): void {
  if (typeof BroadcastChannel !== "function") return;
  try {
    const ch = new BroadcastChannel(POD_ACCOUNT_CHANNEL);
    ch.postMessage(event);
    ch.close();
  } catch {
    // Ignore environments where BroadcastChannel is disabled.
  }
}

/** Subscribes to cross-tab active account changes so background tabs immediately halt writes and reload. */
export function watchPodAccountChanges(onEvent: (event: PodAccountEvent) => void): () => void {
  if (typeof BroadcastChannel !== "function") return () => {};
  let ch: BroadcastChannel | undefined;
  try {
    ch = new BroadcastChannel(POD_ACCOUNT_CHANNEL);
  } catch {
    return () => {};
  }
  const handler = (msg: MessageEvent): void => {
    const data: unknown = msg.data;
    if (data !== null && typeof data === "object") {
      const rec = data as { activeDid?: unknown; purgedDid?: unknown };
      if (rec.activeDid === null || typeof rec.activeDid === "string") {
        onEvent({
          activeDid: rec.activeDid,
          ...(typeof rec.purgedDid === "string" ? { purgedDid: rec.purgedDid } : {}),
        });
      }
    }
  };
  ch.addEventListener("message", handler);
  return () => {
    ch?.removeEventListener("message", handler);
    ch?.close();
  };
}

// ---- Roaming `places` CRDT inside `me/box` ("places" slot)

export interface PodPlaceChoice {
  readonly at: number;
  readonly on: boolean;
  readonly since: number;
  readonly standing?: CityStanding;
  readonly quiet?: boolean;
  readonly host?: string;
  readonly handle?: string;
  readonly name?: string;
  readonly about?: string;
}

export interface PodPlacesState {
  readonly anchor?: string;
  readonly cities: Readonly<Record<string, PodPlaceChoice>>;
}

export function laterPlaceChoice(a: PodPlaceChoice, b: PodPlaceChoice): boolean {
  return a.at !== b.at ? a.at > b.at : JSON.stringify(a) > JSON.stringify(b);
}

/** Deterministic associative, commutative, idempotent merge of two `places` maps. */
export function mergePodPlaceChoices(
  a: Readonly<Record<string, PodPlaceChoice>>,
  b: Readonly<Record<string, PodPlaceChoice>>,
): Record<string, PodPlaceChoice> {
  const out: Record<string, PodPlaceChoice> = { ...a };
  for (const [did, choice] of Object.entries(b)) {
    const held = out[did];
    if (!held) {
      out[did] = choice;
      continue;
    }
    const winner = laterPlaceChoice(choice, held) ? choice : held;
    const loser = winner === choice ? held : choice;
    out[did] = {
      ...loser,
      ...winner,
      since: Math.min(held.since, choice.since),
    };
  }
  return out;
}

/** Converts a live `KeptCity` entry into a `PodPlaceChoice` at timestamp `at`. */
export function placeChoiceFromKept(city: KeptCity, at: number, on = true): PodPlaceChoice {
  return {
    at,
    on,
    since: city.since,
    ...(city.standing === undefined ? {} : { standing: city.standing }),
    ...(city.quiet === undefined ? {} : { quiet: city.quiet }),
    ...(city.host === undefined ? {} : { host: city.host }),
    ...(city.handle === undefined ? {} : { handle: city.handle }),
    ...(city.name === undefined ? {} : { name: city.name }),
    ...(city.about === undefined ? {} : { about: city.about }),
  };
}

// ---- Disk folder sync state shared with UI views

export interface PodFolderSnapshot {
  readonly supported: boolean;
  readonly status: "unsupported" | "idle" | "needs-permission" | "syncing" | "active" | "error";
  readonly didDir: string;
  readonly fileCount: number;
  readonly lastSyncedAt: number | undefined;
  readonly error: string | undefined;
}

export interface PodFolderController {
  readonly source: Source<PodFolderSnapshot>;
  connect(): Promise<void>;
  reconnect(): Promise<void>;
  syncNow(): Promise<void>;
  disconnect(): Promise<void>;
  dispose(): void;
}

// ---- Middle-layer gatekeepers (`Apps <-> @pol/pod <-> Public Domain`)

const CITY_DATA_PREFIX = "@city:";

export function isCompartmentApp(caller: string | undefined): boolean {
  return typeof caller === "string" && caller.startsWith("@app/");
}

export interface ScopedQueryRule {
  readonly blocked: boolean;
  readonly query: RecordQuery;
  readonly allowHeader: (header: Header) => boolean;
}

/** Computes the city-scoped query and record filter for `caller` running in `activeCity`. */
export function scopePodQuery(caller: string | undefined, activeCity: string, q: RecordQuery): ScopedQueryRule {
  if (!isCompartmentApp(caller)) {
    return { blocked: false, query: q, allowHeader: () => true };
  }
  if (q.type !== undefined && (q.type === "me/box" || q.type.startsWith("me/"))) {
    return { blocked: true, query: q, allowHeader: () => false };
  }
  if (activeCity === "") {
    return {
      blocked: false,
      query: q,
      allowHeader: (h) => !h.type.startsWith("me/"),
    };
  }
  if (q.to !== undefined && q.to !== activeCity) {
    return { blocked: true, query: q, allowHeader: () => false };
  }
  if (q.to === undefined && q.by === undefined) {
    return {
      blocked: false,
      query: { ...q, to: activeCity },
      allowHeader: (h) => !h.type.startsWith("me/") && h.to === activeCity,
    };
  }
  if (q.to === undefined) {
    return {
      blocked: false,
      query: q,
      allowHeader: (h) => !h.type.startsWith("me/") && (h.to === undefined || h.to === activeCity),
    };
  }
  return {
    blocked: false,
    query: q,
    allowHeader: (h) => !h.type.startsWith("me/") && h.to === activeCity,
  };
}

/** Returns an error detail string when `caller` is forbidden from writing `(type, to)` in `activeCity`, or `undefined` when allowed. */
export function checkPodWriteTarget(
  caller: string | undefined,
  activeCity: string,
  to: string | undefined,
  type: string,
): string | undefined {
  if (!isCompartmentApp(caller)) return undefined;
  if (type === "me/box" || type.startsWith("me/")) {
    return `${caller} may not write private me/* records directly`;
  }
  if (activeCity !== "" && to !== undefined && to !== activeCity) {
    return `${caller} runs in ${activeCity} and may not write to ${to}`;
  }
  return undefined;
}

/** Computes the projection unit registration ID isolated by `activeCity` for `@app/*` callers. */
export function scopePodUnitId(caller: string, activeCity: string, unitKey: string): string {
  if (isCompartmentApp(caller) && activeCity !== "") {
    return `${activeCity}::${caller}:${unitKey}`;
  }
  return `${caller}:${unitKey}`;
}

/** Encodes a `ctx.data` item key with per-city isolation for `@app/*` in `personal` space. */
export function encodePodDataKey(caller: string | undefined, space: string, activeCity: string, ownCity: string, key: string): string {
  if (!isCompartmentApp(caller) || space !== "personal" || activeCity === "" || ownCity === "" || activeCity === ownCity) {
    return key;
  }
  return `${CITY_DATA_PREFIX}${activeCity}:${key}`;
}

/** Filters and unwraps `ctx.data` items for `caller` in `activeCity` (`ownCity` keeps unprefixed keys for backward compatibility). */
export function filterPodDataItems(
  caller: string | undefined,
  space: string,
  activeCity: string,
  ownCity: string,
  items: readonly { readonly key: string; readonly value: ValueMap }[],
): { key: string; value: ValueMap }[] {
  if (!isCompartmentApp(caller) || space !== "personal" || activeCity === "" || ownCity === "") {
    return items.map((item) => ({ key: item.key, value: item.value }));
  }
  if (activeCity === ownCity) {
    return items.filter((item) => !item.key.startsWith(CITY_DATA_PREFIX)).map((item) => ({ key: item.key, value: item.value }));
  }
  const prefix = `${CITY_DATA_PREFIX}${activeCity}:`;
  const out: { key: string; value: ValueMap }[] = [];
  for (const item of items) {
    if (item.key.startsWith(prefix)) {
      out.push({ key: item.key.slice(prefix.length), value: item.value });
    }
  }
  return out;
}

/** Minimal interface used by `@pol/device` and `@pol/places` to query `ctx.get("pod")` without circular imports. */
export interface PodKernelBridge {
  activeCity(): string;
  ownCity(): string;
  anchor(): string;
  noteCityRemoved(cityDid: string): void;
  scopeQuery(caller: string | undefined, q: RecordQuery): ScopedQueryRule;
  checkWrite(caller: string | undefined, to: string | undefined, type: string): string | undefined;
  scopeUnitId(caller: string, unitKey: string): string;
  encodeDataKey(caller: string | undefined, space: string, key: string): string;
  filterDataItems(
    caller: string | undefined,
    space: string,
    items: readonly { readonly key: string; readonly value: ValueMap }[],
  ): { key: string; value: ValueMap }[];
}
