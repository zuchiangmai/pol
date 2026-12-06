export type BookStorage = Pick<Storage, "getItem" | "setItem">;

const KEY = "pol.kept";
const DAY_MS = 86_400_000;
const NOTE_MS = 3_600_000;

export const isPublicCopy = (name: string): boolean => /^pol-(records|files):pub:/.test(name);

function read(storage: BookStorage): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(storage.getItem(KEY) ?? "{}");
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
  } catch {}
}

export function noteOpened(storage: BookStorage | undefined, name: string, now: number): void {
  if (!storage || !isPublicCopy(name)) return;
  const book = read(storage);
  if ((book[name] ?? 0) > now - NOTE_MS) return;
  book[name] = now;
  write(storage, book);
}

export interface FreeLocks {
  request(name: string, options: { readonly ifAvailable: true }, callback: (lock: object | null) => Promise<unknown>): Promise<unknown>;
}

export interface Sweep {
  readonly storage: BookStorage | undefined;
  readonly locks: FreeLocks | undefined;
  readonly family: string;
  readonly own: string;
  readonly days: number;
  readonly now: number;
  readonly held: (name: string) => readonly string[];
  readonly drop: (name: string) => Promise<boolean>;
}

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

async function whenFree(locks: FreeLocks, names: readonly string[], work: () => Promise<boolean>): Promise<boolean> {
  const [first, ...rest] = names;
  if (first === undefined) return work();
  let out = false;
  await locks.request(first, { ifAvailable: true }, async (lock) => {
    if (lock) out = await whenFree(locks, rest, work);
  });
  return out;
}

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

export function pageStorage(): BookStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function pageLocks(): FreeLocks | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.locks;
}
