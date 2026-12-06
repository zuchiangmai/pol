import type { Volatile } from "@pol/boot/config";
import { ROLE_TYPE } from "@pol/zu";
import type { IdentitySide } from "./continuity.ts";
import type { Conversion, Plan } from "./convert.ts";
import { MORE_WRITES } from "./convert-more.ts";
import { SITE_WRITES } from "./convert-site.ts";
import { SOLA_WRITES } from "./convert-sola.ts";
import type { Line } from "./corpus.ts";
import { GUIDE } from "./guide.ts";
import type { OldIdentity } from "./identity.ts";
import type { LinkAnswer, ModelHooks, Table } from "./model.ts";
import { FROM_TYPE, type LinkRefusal, type Role } from "./records.ts";

export { GUIDE };

const KEYRING = "sibian-os-keys";

export const WRITE_BATCH = 50;
const RECORDS = "sibian-os-";

async function openExisting(idb: IDBFactory, name: string): Promise<IDBDatabase | undefined> {
  const names = (await idb.databases?.()) ?? [];
  if (!names.some((d) => d.name === name)) return undefined;
  return new Promise((resolve, reject) => {
    const req = idb.open(name);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readAll<T>(db: IDBDatabase, store: string, key?: IDBValidKey): Promise<T[]> {
  return new Promise((resolve) => {
    if (!db.objectStoreNames.contains(store)) return resolve([]);
    const s = db.transaction(store, "readonly").objectStore(store);
    const req = key === undefined ? s.getAll() : s.get(key);
    req.onsuccess = () => resolve(key === undefined ? (req.result as T[]) : req.result === undefined ? [] : [req.result as T]);
    req.onerror = () => resolve([]);
  });
}

export async function findOld(idb: IDBFactory = indexedDB): Promise<OldIdentity | undefined> {
  const db = await openExisting(idb, KEYRING);
  if (!db) return undefined;
  try {
    const [current] = await readAll<string>(db, "meta", "current");
    return current === undefined ? undefined : (await readAll<OldIdentity>(db, "keys", current))[0];
  } finally {
    db.close();
  }
}

export async function readOld(id: string, idb: IDBFactory = indexedDB): Promise<Line[]> {
  const db = await openExisting(idb, `${RECORDS}${id.slice(0, 16)}`);
  if (!db) return [];
  try {
    return (await readAll<unknown>(db, "records")).map((rec) => ({ tag: "", raw: JSON.stringify(rec) }));
  } finally {
    db.close();
  }
}

export interface Carried {
  readonly written: number;
  readonly same: number;
  readonly plan: Plan;
  readonly forOffice: readonly Conversion[];
  readonly refused?: LinkRefusal;
  readonly turnedDown?: readonly { readonly type: string; readonly key: string; readonly word: string }[];
}

export function hostWord(err: unknown): string | undefined {
  if (!(err instanceof Error) || err.name !== "RecordError") return undefined;
  const word = (err as Error & { word?: unknown }).word;
  return typeof word === "string" && word !== "offline" ? word : undefined;
}

export interface UpgradeConfig {
  readonly v02City: string;
  readonly recarryMs: Volatile<number>;
}

export const NAME_TYPE = "garden/name";

export const WRITES = [
  FROM_TYPE,
  ROLE_TYPE,
  "notice/post",
  "ev/event",
  "ev/join",
  "ev/seen",
  "ev/review",
  "ev/hosts",
  "ev/ok",
  "ev/places",
  "arc/item",
  "arc/comment",
  "site/card",
  ...SITE_WRITES,
  "tape/take",
  "arc/file",
  ...SOLA_WRITES,
  ...MORE_WRITES,
  "me/box",
] as const;

export const SETTINGS: ReadonlySet<string> = new Set(SOLA_WRITES);

export interface Office {
  readonly counts: (did: string, at: number) => boolean;
  readonly since: number | undefined;
}

export const pathOf = (c: Conversion): string => `${c.type}\u0000${c.key}`;

export const TABLE_TYPE = "upgrade/steps";

export const MAX_PAGES = 50;

export interface ModelSide extends IdentitySide, ModelHooks {
  readonly city: string;
}

export const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const ROLES: readonly Role[] = ["coordinator", "curator", "inviter"];

export function readLink(got: unknown): LinkAnswer | undefined {
  if (!isMap(got)) return undefined;
  if (got.state === "linked" && typeof got.did === "string") {
    return { state: "linked", did: got.did, ...(typeof got.key === "string" ? { key: got.key } : {}) };
  }
  if (got.state === "refused" && typeof got.code === "string") return { state: "refused", code: got.code as LinkRefusal };
  return got.state === "none" ? { state: "none" } : undefined;
}

function isTableFor(value: unknown, city: string): value is Table {
  return isMap(value) && value.v === 1 && value.city === city && isMap(value.old) && typeof value.old.id === "string" && isMap(value.steps);
}

export function readTable(value: unknown, city: string): Table | undefined {
  return isTableFor(value, city) ? value : undefined;
}
