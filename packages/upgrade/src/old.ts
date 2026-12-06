import type { OldIdentity } from "./identity.ts";

export interface OldEntry extends OldIdentity {
  readonly name?: string;
  readonly created?: number;
}

const KEYRING = "sibian-os-keys";

export function ordered(entries: readonly OldEntry[], current: string | undefined): OldEntry[] {
  return [...entries].sort((a, b) => {
    if (a.id === current) return -1;
    if (b.id === current) return 1;
    return (a.created ?? 0) - (b.created ?? 0) || (a.id < b.id ? -1 : 1);
  });
}

export const labelOf = (old: OldEntry): string => (old.name?.trim() ? old.name.trim() : `${old.id.slice(0, 8)}…`);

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
