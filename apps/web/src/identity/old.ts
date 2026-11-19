// The identities V0.2 (sibian-os) left in this browser: IndexedDB
// "sibian-os-keys", store "keys" (one entry per identity, under its number),
// store "meta" (the current one under "current"). Only read: the database is
// opened only when it exists, nothing is written, nothing is deleted.

import type { OldIdentity } from "@pol/upgrade/device";

/** An identity of V0.2's keyring, with what the page shows of it. */
export interface OldEntry extends OldIdentity {
  /** The name the person gave it in V0.2, if any. */
  readonly name?: string;
  readonly created?: number;
}

const KEYRING = "sibian-os-keys";

/** Orders the keyring's identities for a picker: the one V0.2 had open first, then the oldest first. */
export function ordered(entries: readonly OldEntry[], current: string | undefined): OldEntry[] {
  return [...entries].sort((a, b) => {
    if (a.id === current) return -1;
    if (b.id === current) return 1;
    return (a.created ?? 0) - (b.created ?? 0) || (a.id < b.id ? -1 : 1);
  });
}

/** A short label for an identity: its V0.2 name, else the start of its number. */
export const labelOf = (old: OldEntry): string => (old.name?.trim() ? old.name.trim() : `${old.id.slice(0, 8)}…`);

/** Every identity in V0.2's keyring on this origin; none when V0.2 left no keyring. */
export async function listOld(idb: IDBFactory = indexedDB): Promise<OldEntry[]> {
  const names = (await idb.databases?.()) ?? [];
  if (!names.some((d) => d.name === KEYRING)) return [];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = idb.open(KEYRING);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    const read = <T>(store: string, key?: IDBValidKey): Promise<T | undefined> =>
      new Promise((resolve) => {
        if (!db.objectStoreNames.contains(store)) return resolve(undefined);
        const s = db.transaction(store, "readonly").objectStore(store);
        const req = key === undefined ? s.getAll() : s.get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => resolve(undefined);
      });
    const all = (await read<unknown[]>("keys")) ?? [];
    const current = await read<string>("meta", "current");
    const entries = all.filter((k): k is OldEntry => typeof k === "object" && k !== null && typeof (k as { id?: unknown }).id === "string");
    return ordered(entries, typeof current === "string" ? current : undefined);
  } finally {
    db.close();
  }
}
