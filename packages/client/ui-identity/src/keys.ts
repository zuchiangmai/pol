// The keys this origin holds, in IndexedDB. The Zu signing key is kept in a
// form it can export, so that it can be handed to another page at login
// (specs/did.md). The rotation key stays on the device that made the identity,
// also after the person saved it and filled it back (owner 2026-11-21: people
// forget it, and this device is where it can be shown again); it is never
// handed to another origin. Where the page has
// no IndexedDB they are kept in memory for the page's life, as the device
// keeps its records there then (packages/device record-db.ts, "auto").

export interface Held {
  did: string;
  /** The 32 bytes of the Ed25519 private key. */
  secret: Uint8Array;
  /** The rotation key's 32 secret bytes, on the device that made the identity. */
  rotation?: { curve: "p256" | "k256"; secret: Uint8Array };
  /**
   * When the person first filled the recovery key back on this device. With `rotation` the device keeps its copy
   * (owner 2026-11-21); without it, a device from before that dropped its copy then. Absent with neither: this
   * device never held the key (it was logged in from another one).
   */
  saved?: number;
  /** When the person last filled the key back here (recovery.ts nextCheck: when they are asked again). */
  checked?: number;
  /** When they pressed 稍后 on being asked to fill it back: not asked again before a week has passed. */
  later?: number;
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

/** Where the person's keys are kept on this device. */
export interface Keys {
  /** The keys this origin holds; undefined with no identity here. */
  load(): Promise<Held | undefined>;
  save(held: Held): Promise<void>;
  forget(): Promise<void>;
}

/** The keys in IndexedDB where the page has it, else in memory for as long as the page is open. */
export function keysHere(): Keys {
  if (typeof indexedDB !== "undefined") {
    return {
      load: async () => (await tx<Held | undefined>("readonly", (s) => s.get(ID))) ?? undefined,
      save: async (held) => void (await tx("readwrite", (s) => s.put(held, ID))),
      forget: async () => void (await tx("readwrite", (s) => s.delete(ID))),
    };
  }
  let kept: Held | undefined;
  return {
    load: async () => kept,
    save: async (held) => {
      kept = held;
    },
    forget: async () => {
      kept = undefined;
    },
  };
}
