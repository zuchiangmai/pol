import type { OfficeTerm, Role } from "@pol/zu";
import { deleteIndexedDb } from "./kept-names.ts";
import type { UnitSnapshotRow } from "./record-db.ts";
import { MAX_UNIT_SNAPSHOT_BYTES } from "./sqlite-views.ts";

const UNITS_STORE = "units";
const CITIES_STORE = "cities";

/** Serialized city governance summary persisted in the pre-WASM IndexedDB checkpoint mirror. */
export interface CityCheckpoint {
  readonly did: string;
  readonly residents: readonly string[];
  readonly holders: Readonly<Record<Role, readonly string[]>>;
  readonly terms: readonly OfficeTerm[];
  readonly closed?: number;
  readonly dbEpoch?: string;
  readonly updatedAt: number;
}

/** Resolves the account-scoped IndexedDB checkpoint mirror name for a record store database name. */
export const checkpointDbName = (storeName: string): string => `pol-views:${storeName}`;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStrings = (v: unknown): v is readonly string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isRole = (v: unknown): v is Role => v === "coordinator" || v === "curator" || v === "inviter";

function parseUnitRow(raw: unknown): UnitSnapshotRow | undefined {
  if (!isObj(raw)) return undefined;
  const { unitId, fingerprint, version, readsHash, dbEpoch, watermarkSeq, updatedAt, payload } = raw;
  if (
    typeof unitId !== "string" ||
    typeof fingerprint !== "string" ||
    typeof version !== "number" ||
    typeof readsHash !== "string" ||
    typeof dbEpoch !== "string" ||
    typeof watermarkSeq !== "number" ||
    typeof updatedAt !== "number" ||
    !(payload instanceof Uint8Array) ||
    payload.byteLength > MAX_UNIT_SNAPSHOT_BYTES
  ) {
    return undefined;
  }
  return { unitId, fingerprint, version, readsHash, dbEpoch, watermarkSeq, updatedAt, payload };
}

function parseCityRow(raw: unknown): CityCheckpoint | undefined {
  if (!isObj(raw) || !isObj(raw.holders) || !Array.isArray(raw.terms)) return undefined;
  const { did, residents, updatedAt, closed, dbEpoch } = raw;
  const { coordinator, curator, inviter } = raw.holders;
  if (
    typeof did !== "string" ||
    did === "" ||
    !isStrings(residents) ||
    typeof updatedAt !== "number" ||
    !isStrings(coordinator) ||
    !isStrings(curator) ||
    !isStrings(inviter) ||
    (closed !== undefined && typeof closed !== "number") ||
    (dbEpoch !== undefined && typeof dbEpoch !== "string")
  ) {
    return undefined;
  }
  const terms: OfficeTerm[] = [];
  for (const item of raw.terms) {
    if (!isObj(item) || typeof item.who !== "string" || !isRole(item.role) || typeof item.from !== "number") return undefined;
    if (item.until !== undefined && typeof item.until !== "number") return undefined;
    terms.push({ who: item.who, role: item.role, from: item.from, ...(item.until === undefined ? {} : { until: item.until }) });
  }
  return {
    did,
    residents: [...residents],
    holders: { coordinator: [...coordinator], curator: [...curator], inviter: [...inviter] },
    terms,
    ...(closed === undefined ? {} : { closed }),
    ...(dbEpoch === undefined ? {} : { dbEpoch }),
    updatedAt,
  };
}

/**
 * Lightweight pre-WASM IndexedDB mirror for projection unit snapshots (`<= 2 MiB`) and verified city governance
 * checkpoints. No-ops cleanly when `indexedDB` is unavailable; owned and closed by `RecordClient`.
 */
export class CheckpointIdb {
  private readonly dbName: string;
  private opening: Promise<IDBDatabase | undefined> | undefined;
  private db: IDBDatabase | undefined;
  private closed = false;

  constructor(storeName: string) {
    this.dbName = checkpointDbName(storeName);
  }

  private open(): Promise<IDBDatabase | undefined> {
    if (this.closed || typeof indexedDB === "undefined") return Promise.resolve(undefined);
    if (this.db) return Promise.resolve(this.db);
    if (this.opening) return this.opening;
    this.opening = new Promise((resolve) => {
      try {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(UNITS_STORE)) db.createObjectStore(UNITS_STORE, { keyPath: "unitId" });
          if (!db.objectStoreNames.contains(CITIES_STORE)) db.createObjectStore(CITIES_STORE, { keyPath: "did" });
        };
        req.onsuccess = () => {
          const db = req.result;
          if (this.closed) {
            try {
              db.close();
            } catch {}
            return resolve(undefined);
          }
          db.onversionchange = () => {
            if (this.db === db) {
              this.db = undefined;
              this.opening = undefined;
            }
            try {
              db.close();
            } catch {}
          };
          this.db = db;
          resolve(db);
        };
        req.onerror = req.onblocked = () => {
          this.opening = undefined;
          resolve(undefined);
        };
      } catch {
        this.opening = undefined;
        resolve(undefined);
      }
    });
    return this.opening;
  }

  private async read(store: string, key: string): Promise<unknown> {
    const db = await this.open();
    if (!db || this.closed) return undefined;
    try {
      const req = db.transaction(store, "readonly").objectStore(store).get(key);
      return await new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return undefined;
    }
  }

  private async write(store: string, run: (os: IDBObjectStore) => void): Promise<boolean> {
    const db = await this.open();
    if (!db || this.closed) return false;
    try {
      const tx = db.transaction(store, "readwrite");
      run(tx.objectStore(store));
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
      return true;
    } catch {
      return false;
    }
  }

  async getUnit(unitId: string): Promise<UnitSnapshotRow | undefined> {
    return parseUnitRow(await this.read(UNITS_STORE, unitId));
  }

  putUnit(row: UnitSnapshotRow): Promise<boolean> {
    return row.payload.byteLength > MAX_UNIT_SNAPSHOT_BYTES ? Promise.resolve(false) : this.write(UNITS_STORE, (os) => os.put(row));
  }

  async deleteUnit(unitId: string): Promise<void> {
    await this.write(UNITS_STORE, (os) => os.delete(unitId));
  }

  async getCity(did: string): Promise<CityCheckpoint | undefined> {
    return parseCityRow(await this.read(CITIES_STORE, did));
  }

  async putCity(row: CityCheckpoint): Promise<void> {
    await this.write(CITIES_STORE, (os) => os.put(row));
  }

  async deleteCity(did: string): Promise<void> {
    await this.write(CITIES_STORE, (os) => os.delete(did));
  }

  async clear(): Promise<void> {
    const db = this.db;
    this.db = undefined;
    this.opening = undefined;
    if (db) {
      try {
        db.close();
      } catch {}
    }
    await deleteIndexedDb(this.dbName);
  }

  close(): void {
    this.closed = true;
    const db = this.db;
    this.db = undefined;
    this.opening = undefined;
    if (db) {
      try {
        db.close();
      } catch {}
    }
  }
}
