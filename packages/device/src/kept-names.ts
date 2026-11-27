// Which of this device's databases were last opened when, so that the public copies of cities it visited and left
// can be let go (records.ts, files.ts). A visitor's page keeps what it read of a city in databases of their own
// (`pol-records:pub:<city>`, `pol-files:pub:<city>`: contract pod.ts `podScope`); they hold only what the city's host
// serves to anyone, so a city not opened for `days` days loses them, and they are read from its host again on the
// next visit. A person's own databases are never named here.
//
// The book is kept in `localStorage` under `pol.kept`; a page without it lets nothing go. A database is let go only
// when no page of this release holds it open: its Web Locks (`pol-opfs-lock:<name>`, `pol-idb:<name>`) are free.

/** The part of `localStorage` the book uses. */
export type BookStorage = Pick<Storage, "getItem" | "setItem">;

const KEY = "pol.kept";
const DAY_MS = 86_400_000;
/** Opening a database is written down again only when it was written this long ago. */
const NOTE_MS = 3_600_000;

/** Names of public copies: what a visitor's page keeps of a city it shows. */
export const isPublicCopy = (name: string): boolean => /^pol-(records|files):pub:/.test(name);

function read(storage: BookStorage): Record<string, number> {
  try {
    const raw = JSON.parse(storage.getItem(KEY) ?? "{}") as unknown;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, number> = {};
    for (const [name, at] of Object.entries(raw)) if (typeof at === "number") out[name] = at;
    return out;
  } catch {
    return {};
  }
}

function write(storage: BookStorage, book: Record<string, number>): void {
  try {
    storage.setItem(KEY, JSON.stringify(book));
  } catch {
    // A full or refused storage: the book is not kept, and nothing is let go for want of it.
  }
}

/** Notes that a public copy is open now; at most once an hour for the same one. */
export function noteOpened(storage: BookStorage | undefined, name: string, now: number): void {
  if (!storage || !isPublicCopy(name)) return;
  const book = read(storage);
  if ((book[name] ?? 0) > now - NOTE_MS) return;
  book[name] = now;
  write(storage, book);
}

/** The part of the Web Locks API this asks of. */
export interface FreeLocks {
  request(name: string, options: { readonly ifAvailable: true }, callback: (lock: object | null) => Promise<unknown>): Promise<unknown>;
}

export interface Sweep {
  readonly storage: BookStorage | undefined;
  readonly locks: FreeLocks | undefined;
  /** Which public copies are swept: those whose name starts so (`pol-records:pub:`, `pol-files:pub:`). */
  readonly family: string;
  /** The page's own database, which is not let go. */
  readonly own: string;
  readonly days: number;
  readonly now: number;
  /** The Web Locks that a page holds while it has the database open. */
  readonly held: (name: string) => readonly string[];
  /** Deletes the database; true when it is gone. */
  readonly drop: (name: string) => Promise<boolean>;
}

/** Lets go of the public copies of `family` not opened for `days` days; answers the names let go. */
export async function sweepIdle(sweep: Sweep): Promise<string[]> {
  const { storage, locks } = sweep;
  if (!storage || !locks || sweep.days <= 0) return [];
  const book = read(storage);
  const idle = Object.entries(book)
    .filter(([name, at]) => name.startsWith(sweep.family) && name !== sweep.own && sweep.now - at >= sweep.days * DAY_MS)
    .map(([name]) => name);
  const gone: string[] = [];
  for (const name of idle) {
    const dropped = await whenFree(locks, sweep.held(name), () => sweep.drop(name));
    if (dropped) gone.push(name);
  }
  if (gone.length > 0) {
    const now = read(storage);
    for (const name of gone) delete now[name];
    write(storage, now);
  }
  return gone;
}

/** Runs `work` while holding every one of these locks, each only if nobody holds it; false when one is held. */
async function whenFree(locks: FreeLocks, names: readonly string[], work: () => Promise<boolean>): Promise<boolean> {
  const [first, ...rest] = names;
  if (first === undefined) return work();
  let out = false;
  await locks.request(first, { ifAvailable: true }, async (lock) => {
    if (lock) out = await whenFree(locks, rest, work);
  });
  return out;
}

/** Deletes an IndexedDB database; false when it could not be, or another connection holds it open. */
export function deleteIndexedDb(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(true);
      return;
    }
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/** This page's `localStorage`, when it may use one. */
export function pageStorage(): BookStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** This page's Web Locks, when it has them. */
export function pageLocks(): FreeLocks | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.locks;
}
