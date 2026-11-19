// The keys this origin holds, in IndexedDB. The Zu signing key is kept in a
// form it can export, so that it can be handed to another page at login
// (specs/did.md). The rotation key is kept only until the person says it is
// saved elsewhere; it is never handed to another origin.

export interface Held {
  did: string;
  /** The 32 bytes of the Ed25519 private key. */
  secret: Uint8Array;
  /** The rotation key's 32 secret bytes, until the person has saved them. */
  rotation?: { curve: "p256" | "k256"; secret: Uint8Array };
  /**
   * When the person saved the recovery key and checked it on this device, which then dropped its copy. Absent
   * with no `rotation`: this device never held the key (it was logged in from another one).
   */
  saved?: number;
}

const DB = "pol";
const STORE = "keys";
const ID = "me";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = run(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function load(): Promise<Held | undefined> {
  return (await tx<Held | undefined>("readonly", (s) => s.get(ID))) ?? undefined;
}

export async function save(held: Held): Promise<void> {
  await tx("readwrite", (s) => s.put(held, ID));
}

export async function forget(): Promise<void> {
  await tx("readwrite", (s) => s.delete(ID));
}
