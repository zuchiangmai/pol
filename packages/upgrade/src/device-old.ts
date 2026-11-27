// V0.2 browser IndexedDB readers (findOld, readOld), config/table types, and small helpers for UpgradeService.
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

// ------------------------------------------------- V0.2's data in this browser

const KEYRING = "sibian-os-keys";

/** How many of a person's records of V0.2 are signed and kept in one go (RecordClient.writeAll). */
export const WRITE_BATCH = 50;
const RECORDS = "sibian-os-";

/** Opens an existing database, never making one; undefined when this origin has none of that name. */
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

/** V0.2's current identity on this origin, if its keyring is here. */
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

/** The V0.2 records this browser kept for an identity (src/kernel/storage.js), as lines with no tag. */
export async function readOld(id: string, idb: IDBFactory = indexedDB): Promise<Line[]> {
  const db = await openExisting(idb, `${RECORDS}${id.slice(0, 16)}`);
  if (!db) return [];
  try {
    return (await readAll<unknown>(db, "records")).map((rec) => ({ tag: "", raw: JSON.stringify(rec) }));
  } finally {
    db.close();
  }
}

// ----------------------------------------------------------- the service

/** What carrying over did. */
export interface Carried {
  readonly written: number;
  /** Paths that hold the same body already. */
  readonly same: number;
  readonly plan: Plan;
  /**
   * Of `plan.done`, the grants and follows (BY_OFFICE) that wait for the person to be a curator or coordinator in the
   * city: the service signs them as soon as ctx.city shows them holding such an office, and so does a later run. They
   * stay unsigned while the person holds neither.
   */
  readonly forOffice: readonly Conversion[];
  /**
   * Set when nothing was signed because this DID's own link to the old
   * identity does not hold by V0.2's evidence on this device (a code the page
   * shows in its own words; linkStatus gives the city's own word).
   */
  readonly refused?: LinkRefusal;
  /** Records the city's host turned down (its word, such as "deny"): the rest are written all the same. */
  readonly turnedDown?: readonly { readonly type: string; readonly key: string; readonly word: string }[];
}

/** The host's word when it turned a record down (the device's RecordError); undefined for any other failure. */
export function hostWord(err: unknown): string | undefined {
  if (!(err instanceof Error) || err.name !== "RecordError") return undefined;
  const word = (err as Error & { word?: unknown }).word;
  return typeof word === "string" && word !== "offline" ? word : undefined;
}

export interface UpgradeConfig {
  /**
   * The V0.2 city this origin served. Empty (the device bundle's row): it is
   * read from the v02/roster the city signed, whose key is that number.
   */
  readonly v02City: string;
  /**
   * How long after the last carry over a start of the page or the link coming back carries the person's V0.2
   * records over again, while some wait for others to upgrade first (model.ts `leftToCarry`); in milliseconds.
   */
  readonly recarryMs: number;
}

/** The name the row's guide goes by (guide.ts). */

/** The record a person takes a name in the city with (packages/garden host.ts NAME_TYPE; its key is the name). */
export const NAME_TYPE = "garden/name";

/** The V0.3 types the upgrade writes for a person: its grant (`intercept.keys.types`) lists them. */
export const WRITES = [
  FROM_TYPE,
  // The person's own application to enter the city, which admits them from V0.2's roster (`join`).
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
  // A person's site and name (convert-site.ts).
  ...SITE_WRITES,
  // Recordings, one record each, and the archive's files (convert-tape.ts): the recorder and the sharer sign theirs again.
  "tape/take",
  "arc/file",
  ...SOLA_WRITES,
  // What V0.3 had no type for before (convert-more.ts, convert-tape.ts; zumind 0166).
  ...MORE_WRITES,
  // What they sealed for themself in V0.2, sealed again for them alone (sealed-v02.ts).
  "me/box",
] as const;

/** Settings: a V0.2 one is not signed over a word already at its path (the person's own, or anyone's made in V0.3). */
export const SETTINGS: ReadonlySet<string> = new Set(SOLA_WRITES);

/** How the city stands for the person now (ctx.city), for the records that count by office (BY_OFFICE). */
export interface Office {
  /** Whether `did` was a curator or coordinator when the governance records signed by `at` were applied (officeTerms). */
  readonly counts: (did: string, at: number) => boolean;
  /** Since when the person has been a curator or coordinator without a break; undefined while they are neither. */
  readonly since: number | undefined;
}

export const pathOf = (c: Conversion): string => `${c.type}\u0000${c.key}`;

/**
 * What this row keeps on the device for itself (ctx.data): the table of steps (model.ts), one item a city, under the
 * city's DID. Its grant (`intercept.data`) lists the type.
 */
export const TABLE_TYPE = "upgrade/steps";

/** At most this many pages of the host's v02/from records are read before the answer counts as not had. */
export const MAX_PAGES = 50;

/** What the identity side and the shell give the table of steps (model.ts ModelDeps has the rest from this service). */
export interface ModelSide extends IdentitySide, ModelHooks {
  /** The city this page is in. */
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

/** A table as it was kept, when it reads as one of this city's. */
export function readTable(value: unknown, city: string): Table | undefined {
  return isTableFor(value, city) ? value : undefined;
}
