import { clockNow, keepSame } from "@pol/app-kit";
import { grantedList, grantOf } from "@pol/boot/grant";
import { isCompartmentApp, scopePodQuery } from "@pol/contract/pod";
import type { ProjectionState } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { type Cell, cell } from "@pol/contract/source";
import {
  type CausalRow,
  deleteCausalRow,
  isCausalRowAlive,
  mergeCausalRow,
  mergeCausalTables,
  type PodIndexDef,
  type PodLiveSource,
  type PodPutInput,
  PodRangeTable,
  type PodRemoveInput,
  type PodRow,
  type PodTableInfo,
  type PodTableQuery,
  type PodTableReach,
  type PodTableSpec,
  writeCausalRow,
} from "@pol/contract/table";
import {
  compareRecent,
  decode,
  encode,
  type Header,
  isValueMap,
  KEYCHAIN_KEY,
  resolvePath,
  utf8,
  type Value,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";

const SEALED_RECORD_TYPE = "me/box";

function kvOfBody(body: ValueMap | undefined): number | undefined {
  const raw = body?.kv;
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
  }
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined;
}

export class PodTableError extends Error {
  override name = "PodTableError";
}

const SELF_SLOT_PREFIX = "pod.table:";
const SELF_ROW_PREFIX = "pod.row:";

function selfRowSlotName(type: string, rowKey: string): string {
  return `${SELF_ROW_PREFIX}${type}:${encodeURIComponent(rowKey)}`;
}

function serializeCausalRowValue(row: CausalRow): ValueMap {
  const cols: Record<string, Value> = {};
  for (const [c, ver] of Object.entries(row.cols)) cols[c] = ver;
  return {
    key: row.key,
    cl: row.cl,
    at: row.at,
    cols,
    body: row.body,
  };
}

function serializeCausalRowRecord(type: string, row: CausalRow): ValueMap {
  return {
    v: 2,
    kind: "pod.row",
    type,
    row: serializeCausalRowValue(row),
  };
}

function sameCausalRow(a: CausalRow | undefined, b: CausalRow | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.key !== b.key || a.cl !== b.cl || a.at !== b.at) return false;
  const ba = encode(serializeCausalRowValue(a));
  const bb = encode(serializeCausalRowValue(b));
  if (ba.byteLength !== bb.byteLength) return false;
  for (let i = 0; i < ba.byteLength; i++) {
    if (ba[i] !== bb[i]) return false;
  }
  return true;
}

function parseCausalEntry(fallbackKey: string, entry: ValueMap): CausalRow | undefined {
  const key = typeof entry.key === "string" && entry.key !== "" ? entry.key : fallbackKey;
  if (key === "") return undefined;
  const cl = typeof entry.cl === "number" && Number.isInteger(entry.cl) && entry.cl > 0 ? entry.cl : 0;
  const at = typeof entry.at === "number" && Number.isFinite(entry.at) ? entry.at : 0;
  if (cl <= 0) return undefined;
  const cols: Record<string, number> = {};
  if (isValueMap(entry.cols)) {
    for (const [c, v] of Object.entries(entry.cols)) {
      if (typeof v === "number" && Number.isInteger(v) && v >= 0) cols[c] = v;
    }
  }
  const body = isValueMap(entry.body) ? entry.body : {};
  return { key, cl, at, cols, body };
}

function parseCausalRowRecord(raw: ValueMap): { readonly type: string; readonly row: CausalRow } | undefined {
  if (raw.v !== 2 || raw.kind !== "pod.row" || typeof raw.type !== "string" || raw.type === "" || !isValueMap(raw.row)) {
    return undefined;
  }
  const row = parseCausalEntry("", raw.row);
  return row ? { type: raw.type, row } : undefined;
}

function parseCausalMap(raw: ValueMap): Record<string, CausalRow> {
  const out: Record<string, CausalRow> = {};
  const rowsVal = raw.rows;
  if (!isValueMap(rowsVal)) return out;
  for (const [key, entry] of Object.entries(rowsVal)) {
    if (!isValueMap(entry)) continue;
    const parsed = parseCausalEntry(key, entry);
    if (parsed) out[key] = parsed;
  }
  return out;
}

interface LiveSub {
  readonly query: PodTableQuery;
  readonly value: Cell<readonly PodRow[]>;
  readonly status: Cell<ProjectionState>;
  disposed: boolean;
}

interface ManagedTable {
  readonly id: string;
  readonly type: string;
  readonly reach: PodTableReach;
  readonly city: string;
  readonly range: PodRangeTable;
  readonly subs: Set<LiveSub>;
  status: ProjectionState;
  initPromise: Promise<void> | undefined;
  ensureReady(callerCtx: Context, window?: { readonly since?: number; readonly until?: number }): Promise<void>;
  dispose(): void;
}

function rowTimestamp(value: ValueMap, fallback: number): number {
  for (const field of ["at", "updatedAt", "start"]) {
    const raw = value[field];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "bigint") return Number(raw);
  }
  return fallback;
}

export class PodTableEngine {
  private readonly home: Context;
  private readonly activeCityOf: () => string;
  private readonly meOf: () => string;
  private readonly tables = new Map<string, ManagedTable>();
  private readonly cleanups: (() => void)[] = [];
  private stopped = false;

  constructor(home: Context, helpers: { readonly activeCity: () => string; readonly me: () => string }) {
    this.home = home;
    this.activeCityOf = helpers.activeCity;
    this.meOf = helpers.me;
  }

  dispose(): void {
    this.stopped = true;
    for (const table of this.tables.values()) table.dispose();
    this.tables.clear();
    for (const off of this.cleanups.splice(0)) off();
  }

  listTables(): readonly PodTableInfo[] {
    const out: PodTableInfo[] = [];
    for (const t of this.tables.values()) {
      out.push({
        type: t.type,
        reach: t.reach,
        city: t.city,
        rows: t.range.size,
        indexes: t.range.indexNames(),
      });
    }
    return out.sort((a, b) => a.reach.localeCompare(b.reach) || a.type.localeCompare(b.type));
  }

  private callerName(callerCtx: Context): string | undefined {
    const name = (callerCtx as { fiber?: { name?: unknown } }).fiber?.name;
    return typeof name === "string" ? name : undefined;
  }

  private assertNotHealthOrMe(spec: PodTableSpec, caller: string | undefined): void {
    if (spec.type === "" || spec.type.startsWith("health/")) {
      throw new PodTableError(`table "${spec.type}" is isolated outside the Personal Pod`);
    }
    if (spec.reach === "public" && (spec.type === "me/box" || spec.type.startsWith("me/"))) {
      throw new PodTableError(`${caller ?? "caller"} may not access raw me/* records as a public table`);
    }
  }

  private checkDataGrant(callerCtx: Context, type: string, mode: "read" | "write"): boolean {
    const caller = this.callerName(callerCtx);
    if (!isCompartmentApp(caller)) {
      const intercept = grantOf(callerCtx, "data");
      if (intercept === undefined) return true;
    }
    return grantedList(grantOf(callerCtx, "data"), mode).includes(type);
  }

  private notifySubs(table: ManagedTable): void {
    for (const sub of table.subs) {
      if (sub.disposed) continue;
      const nextRows = table.range.query(sub.query);
      const keptRows = keepSame(sub.value.getSnapshot(), nextRows);
      if (keptRows !== sub.value.getSnapshot()) sub.value.set(keptRows);
      const prevStatus = sub.status.getSnapshot();
      if (
        prevStatus.ready !== table.status.ready ||
        Boolean(prevStatus.syncing) !== Boolean(table.status.syncing) ||
        prevStatus.error !== table.status.error
      ) {
        sub.status.set(table.status);
      }
    }
  }

  private getPublicTable(spec: PodTableSpec, city: string, indexes: Readonly<Record<string, PodIndexDef>>): ManagedTable {
    const id = `public::${city}::${spec.type}`;
    const existing = this.tables.get(id);
    if (existing) {
      existing.range.ensureIndexes(indexes);
      return existing;
    }

    const range = new PodRangeTable(indexes);
    const subs = new Set<LiveSub>();
    const baseFilter: RecordQuery = city !== "" ? { to: city, type: spec.type } : { type: spec.type };

    const applyRecord = (rec: HeldRecord): boolean => {
      if (rec.body === undefined) {
        return range.delete(rec.header.by, rec.header.key);
      }
      return range.upsert({
        key: rec.header.key,
        by: rec.header.by,
        to: rec.header.to,
        at: Number(rec.header.at),
        cid: rec.cid.toString(),
        pending: rec.pending === true,
        body: rec.body,
      });
    };

    const reloadAllLocal = async (): Promise<void> => {
      const store = this.home.get("store");
      if (!store) {
        table.status = { ready: true };
        this.notifySubs(table);
        return;
      }
      const rows = await store.localQuery(baseFilter);
      range.clear();
      for (const rec of rows) applyRecord(rec);
      table.status = table.status.syncing ? { ready: true, syncing: true } : { ready: true };
      this.notifySubs(table);
    };

    const onBatch = (headers: readonly Header[]): void => {
      if (!table.initPromise || this.stopped) return;
      const touched = new Map<string, { by: string; key: string }>();
      for (const h of headers) {
        if (h.type !== spec.type) continue;
        if (city !== "" && h.to !== city && h.to !== undefined) continue;
        touched.set(`${h.by}\u0000${h.key}`, { by: h.by, key: h.key });
      }
      if (touched.size === 0) return;
      void table.initPromise.then(async () => {
        if (this.stopped) return;
        const store = this.home.get("store");
        if (!store) return;
        let changed = false;
        for (const { by, key } of touched.values()) {
          const [winner] = await store.localQuery({ by, type: spec.type, key });
          if (winner && winner.body !== undefined && (city === "" || winner.header.to === city)) {
            if (applyRecord(winner)) changed = true;
          } else if (range.delete(by, key)) {
            changed = true;
          }
        }
        if (changed) this.notifySubs(table);
      });
    };

    const onKeys = (): void => {
      if (!table.initPromise || this.stopped) return;
      void reloadAllLocal();
    };

    const offBatch = this.home.on("store/batch", onBatch);
    const offKeys = this.home.on("keys/loaded", onKeys);
    const wantedWindows = new Set<string>();
    let syncingCount = 0;

    const requestSync = (window?: { readonly since?: number; readonly until?: number }): void => {
      const store = this.home.get("store");
      if (!store || typeof store.want !== "function") return;
      const since = window?.since;
      const until = window?.until;
      const wKey = `${since ?? ""}|${until ?? ""}`;
      if (wantedWindows.has("|") || wantedWindows.has(wKey)) return;
      wantedWindows.add(wKey);
      syncingCount++;
      table.status = table.status.ready
        ? table.status.error
          ? { ready: true, syncing: true, error: table.status.error }
          : { ready: true, syncing: true }
        : { ready: false, syncing: true };
      this.notifySubs(table);
      const wantFilter: RecordQuery = {
        ...baseFilter,
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      void store
        .want(wantFilter)
        .catch(() => undefined)
        .finally(() => {
          syncingCount = Math.max(0, syncingCount - 1);
          if (this.stopped || syncingCount > 0) return;
          if (table.status.ready && table.status.syncing) {
            table.status = table.status.error ? { ready: true, error: table.status.error } : { ready: true };
            this.notifySubs(table);
          } else if (!table.status.ready) {
            table.status = { ready: false };
          }
        });
    };

    const table: ManagedTable = {
      id,
      type: spec.type,
      reach: "public",
      city,
      range,
      subs,
      status: { ready: false },
      initPromise: undefined,
      ensureReady: (_callerCtx, window) => {
        requestSync(window);
        if (!table.initPromise) {
          table.initPromise = reloadAllLocal().catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            table.status = table.status.syncing ? { ready: true, syncing: true, error: msg } : { ready: true, error: msg };
            this.notifySubs(table);
          });
        }
        return table.initPromise;
      },
      dispose: () => {
        offBatch();
        offKeys();
        subs.clear();
      },
    };
    this.tables.set(id, table);
    return table;
  }

  private getDeviceTable(spec: PodTableSpec, callerScope: string, indexes: Readonly<Record<string, PodIndexDef>>): ManagedTable {
    const city = this.activeCityOf();
    const id = `device::${callerScope}::${city}::${spec.type}`;
    const existing = this.tables.get(id);
    if (existing) {
      existing.range.ensureIndexes(indexes);
      return existing;
    }

    const range = new PodRangeTable(indexes);
    const subs = new Set<LiveSub>();
    let boundCaller: Context = this.home;

    const reloadFromData = async (): Promise<void> => {
      const dataSvc = boundCaller.get("data");
      if (!dataSvc) {
        table.status = { ready: true };
        this.notifySubs(table);
        return;
      }
      const items = await dataSvc.read(spec.type);
      const who = this.meOf();
      range.clear();
      for (const item of items) {
        range.upsert({
          key: item.key,
          by: who,
          to: city !== "" ? city : undefined,
          at: rowTimestamp(item.value, 0),
          cid: undefined,
          pending: false,
          body: item.value,
        });
      }
      table.status = { ready: true };
      this.notifySubs(table);
    };

    const offData = this.home.on("data/changed", (space) => {
      if (space !== "personal" || !table.initPromise || this.stopped) return;
      void reloadFromData();
    });

    const table: ManagedTable = {
      id,
      type: spec.type,
      reach: "device",
      city,
      range,
      subs,
      status: { ready: false },
      initPromise: undefined,
      ensureReady: (callerCtx: Context) => {
        boundCaller = callerCtx;
        if (!table.initPromise) {
          table.initPromise = reloadFromData().catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            table.status = { ready: true, error: msg };
            this.notifySubs(table);
          });
        }
        return table.initPromise;
      },
      dispose: () => {
        offData();
        subs.clear();
      },
    };
    this.tables.set(id, table);
    return table;
  }

  private readonly selfStates = new Map<string, Record<string, CausalRow>>();
  private readonly selfProjectors = new Map<string, (state: Readonly<Record<string, CausalRow>>) => void>();
  private readonly selfSealing = new Map<string, Promise<void>>();
  private readonly decodedMeBox = new Map<string, ValueMap | null>();
  private readonly selfPulledDids = new Set<string>();
  private selfSyncChain: Promise<void> = Promise.resolve();
  private selfWatchWired = false;
  private selfIncomplete = false;
  private selfOwner = "";

  private resetSelfAccount(nextOwner: string): void {
    if (this.selfOwner === nextOwner) return;
    this.selfOwner = nextOwner;
    this.selfIncomplete = false;
    this.selfStates.clear();
    this.decodedMeBox.clear();
    this.selfSealing.clear();
    for (const t of this.tables.values()) {
      if (t.reach === "self") {
        t.range.clear();
        t.initPromise = undefined;
        this.notifySubs(t);
      }
    }
  }

  private ensureSelfWatcher(): void {
    if (this.selfWatchWired) return;
    this.selfWatchWired = true;
    const offBatch = this.home.on("store/batch", (headers) => {
      if (this.stopped || this.selfProjectors.size === 0) return;
      const who = this.meOf();
      if (who === "" || !headers.some((h) => h.by === who && h.type === SEALED_RECORD_TYPE && h.to === undefined)) return;
      void this.scheduleSelfSync();
    });
    const offKeys = this.home.on("keys/loaded", (did) => {
      if (this.stopped) return;
      this.resetSelfAccount(did);
      this.decodedMeBox.clear();
      if (this.selfProjectors.size === 0) return;
      void this.scheduleSelfSync();
    });
    const offVault = this.home.on("keys/vault", () => {
      if (this.stopped || this.selfProjectors.size === 0) return;
      this.decodedMeBox.clear();
      void this.scheduleSelfSync();
    });
    this.cleanups.push(offBatch, offKeys, offVault);
  }

  private scheduleSelfSync(targetType?: string): Promise<void> {
    const next = this.selfSyncChain
      .then(() => this.syncSelfTables(targetType))
      .catch((err: unknown) => {
        this.home.logger("pod").debug(err);
      });
    this.selfSyncChain = next;
    return next;
  }

  private async syncSelfTables(targetType?: string): Promise<void> {
    if (this.stopped) return;
    const store = this.home.get("store");
    const keys = this.home.get("keys");
    const who = keys?.did();
    this.resetSelfAccount(who ?? "");
    const typesToProject = new Set<string>(this.selfProjectors.keys());
    if (targetType !== undefined) typesToProject.add(targetType);

    if (!store || !who || !keys?.seals()) {
      for (const t of typesToProject) {
        const local = this.selfStates.get(t) ?? {};
        this.selfStates.set(t, local);
        this.selfProjectors.get(t)?.(local);
      }
      return;
    }

    if (!this.selfPulledDids.has(who) && typeof store.want === "function") {
      this.selfPulledDids.add(who);
      void store.want({ by: who, type: SEALED_RECORD_TYPE }).catch(() => undefined);
    }

    const legacySlotToType = new Map<string, string>();
    for (const t of typesToProject) {
      const slotKey = await keys.slotOf(`${SELF_SLOT_PREFIX}${t}`);
      legacySlotToType.set(slotKey, t);
      const oldSigningSlot = await keys.legacySlotOf(`${SELF_SLOT_PREFIX}${t}`);
      if (oldSigningSlot !== undefined) legacySlotToType.set(oldSigningSlot, t);
    }

    const allHeld = await store.localQuery({ by: who, type: SEALED_RECORD_TYPE, all: true });
    const bySlotKey = new Map<string, HeldRecord[]>();
    for (const rec of allHeld) {
      if (rec.header.key === KEYCHAIN_KEY) continue;
      const list = bySlotKey.get(rec.header.key);
      if (list) list.push(rec);
      else bySlotKey.set(rec.header.key, [rec]);
    }

    const discovered = new Map<string, Record<string, CausalRow>>();
    let incomplete = false;
    for (const [slotKey, records] of bySlotKey) {
      const byCid = new Map<string, Header>();
      const pathRecords: HeldRecord[] = [];
      const heldByCid = new Map<string, HeldRecord>();
      for (const r of records) {
        const id = r.cid.toString();
        byCid.set(id, r.header);
        if (r.header.to === undefined) {
          pathRecords.push(r);
          if (r.body?.box instanceof Uint8Array) heldByCid.set(id, r);
        }
      }
      if (pathRecords.length === 0) continue;
      const frontier = [...resolvePath(pathRecords, (id) => byCid.get(id)).current].sort(compareRecent);
      const bound = utf8(`${who}\n${SEALED_RECORD_TYPE}\n${slotKey}`);
      for (const tip of frontier) {
        const tipId = tip.cid.toString();
        let value = this.decodedMeBox.get(tipId);
        if (value === undefined) {
          const held = heldByCid.get(tipId);
          if (!held || held.body === undefined) {
            incomplete = true;
            continue;
          }
          const box = held.body.box;
          if (!(box instanceof Uint8Array)) {
            this.decodedMeBox.set(tipId, null);
            continue;
          }
          const plain = (await keys.openOwn(box, bound, kvOfBody(held?.body))) ?? (await keys.openLegacyOwn(box, bound));
          if (!plain) {
            incomplete = true;
            continue;
          }
          try {
            const parsed = decode(plain);
            value = isValueMap(parsed) ? parsed : null;
          } catch {
            value = null;
          }
          this.decodedMeBox.set(tipId, value);
        }
        if (!value) continue;

        const rowEntry = parseCausalRowRecord(value);
        if (rowEntry) {
          const expectedName = selfRowSlotName(rowEntry.type, rowEntry.row.key);
          const expectedKey = await keys.slotOf(expectedName);
          const legacyRowKey = await keys.legacySlotOf(expectedName);
          if (slotKey !== expectedKey && (legacyRowKey === undefined || slotKey !== legacyRowKey)) {
            continue;
          }
          let map = discovered.get(rowEntry.type);
          if (!map) {
            map = {};
            discovered.set(rowEntry.type, map);
          }
          const prev = map[rowEntry.row.key];
          map[rowEntry.row.key] = prev ? mergeCausalRow(prev, rowEntry.row) : rowEntry.row;
          continue;
        }

        const legacyType = legacySlotToType.get(slotKey);
        if (legacyType !== undefined) {
          const legacyRows = parseCausalMap(value);
          const prevMap = discovered.get(legacyType) ?? {};
          discovered.set(legacyType, mergeCausalTables(prevMap, legacyRows));
        }
      }
    }

    this.selfIncomplete = incomplete;
    for (const t of discovered.keys()) typesToProject.add(t);
    for (const t of typesToProject) {
      const local = this.selfStates.get(t) ?? {};
      const fromStore = discovered.get(t) ?? {};
      const merged = mergeCausalTables(local, fromStore);
      this.selfStates.set(t, merged);
      this.selfProjectors.get(t)?.(merged);
    }
  }

  private getSelfTable(spec: PodTableSpec, indexes: Readonly<Record<string, PodIndexDef>>): ManagedTable {
    const id = `self::${spec.type}`;
    const existing = this.tables.get(id);
    if (existing) {
      existing.range.ensureIndexes(indexes);
      return existing;
    }

    this.ensureSelfWatcher();
    const range = new PodRangeTable(indexes);
    const subs = new Set<LiveSub>();

    const projectState = (state: Readonly<Record<string, CausalRow>>): void => {
      const who = this.meOf();
      range.clear();
      for (const row of Object.values(state)) {
        if (!isCausalRowAlive(row)) continue;
        range.upsert({
          key: row.key,
          by: who,
          to: undefined,
          at: row.at,
          cid: undefined,
          pending: false,
          body: row.body,
        });
      }
      table.status = { ready: true };
      this.notifySubs(table);
    };

    this.selfProjectors.set(spec.type, projectState);

    const table: ManagedTable = {
      id,
      type: spec.type,
      reach: "self",
      city: "",
      range,
      subs,
      status: { ready: false },
      initPromise: undefined,
      ensureReady: async () => {
        if (!table.initPromise || this.selfIncomplete) {
          table.initPromise = this.scheduleSelfSync(spec.type);
        }
        await table.initPromise;
        await this.selfSyncChain;
      },
      dispose: () => {
        this.selfProjectors.delete(spec.type);
        subs.clear();
      },
    };
    this.tables.set(id, table);
    return table;
  }

  private async decodeMeBoxValue(held: HeldRecord | undefined, tipId: string, bound: Uint8Array): Promise<ValueMap | null> {
    const cached = this.decodedMeBox.get(tipId);
    if (cached !== undefined) return cached;
    const keys = this.home.get("keys");
    if (!keys || !held || held.body === undefined) return null;
    const box = held.body.box;
    if (!(box instanceof Uint8Array)) {
      this.decodedMeBox.set(tipId, null);
      return null;
    }
    const plain = (await keys.openOwn(box, bound, kvOfBody(held.body))) ?? (await keys.openLegacyOwn(box, bound));
    if (!plain) return null;
    let value: ValueMap | null = null;
    try {
      const parsed = decode(plain);
      value = isValueMap(parsed) ? parsed : null;
    } catch {
      value = null;
    }
    this.decodedMeBox.set(tipId, value);
    return value;
  }

  private async readRowSlotState(
    type: string,
    rowKey: string,
    knownBefore?: ReadonlySet<string>,
  ): Promise<{
    readonly frontierRow: CausalRow | undefined;
    readonly newlyArrivedRow: CausalRow | undefined;
    readonly frontierCount: number;
    readonly allCids: Set<string>;
  }> {
    const store = this.home.get("store");
    const keys = this.home.get("keys");
    const who = keys?.did();
    if (!store || !who || !keys?.seals()) {
      return { frontierRow: undefined, newlyArrivedRow: undefined, frontierCount: 0, allCids: new Set() };
    }
    const slotKey = await keys.slotOf(selfRowSlotName(type, rowKey));
    const records = await store.localQuery({ by: who, type: SEALED_RECORD_TYPE, key: slotKey, all: true });
    const byCid = new Map<string, Header>();
    const pathRecords: HeldRecord[] = [];
    const heldByCid = new Map<string, HeldRecord>();
    const allCids = new Set<string>();
    for (const r of records) {
      const id = r.cid.toString();
      allCids.add(id);
      byCid.set(id, r.header);
      if (r.header.to === undefined) {
        pathRecords.push(r);
        if (r.body?.box instanceof Uint8Array) heldByCid.set(id, r);
      }
    }
    if (pathRecords.length === 0) {
      return { frontierRow: undefined, newlyArrivedRow: undefined, frontierCount: 0, allCids };
    }
    const bound = utf8(`${who}\n${SEALED_RECORD_TYPE}\n${slotKey}`);
    const frontier = [...resolvePath(pathRecords, (id) => byCid.get(id)).current].sort(compareRecent);
    let frontierRow: CausalRow | undefined;
    for (const tip of frontier) {
      const tipId = tip.cid.toString();
      const value = await this.decodeMeBoxValue(heldByCid.get(tipId), tipId, bound);
      if (!value) continue;
      const entry = parseCausalRowRecord(value);
      if (!entry || entry.type !== type || entry.row.key !== rowKey) continue;
      frontierRow = frontierRow ? mergeCausalRow(frontierRow, entry.row) : entry.row;
    }
    let newlyArrivedRow: CausalRow | undefined;
    if (knownBefore) {
      for (const r of pathRecords) {
        const id = r.cid.toString();
        if (knownBefore.has(id)) continue;
        const value = await this.decodeMeBoxValue(heldByCid.get(id), id, bound);
        if (!value) continue;
        const entry = parseCausalRowRecord(value);
        if (!entry || entry.type !== type || entry.row.key !== rowKey) continue;
        newlyArrivedRow = newlyArrivedRow ? mergeCausalRow(newlyArrivedRow, entry.row) : entry.row;
      }
    }
    return { frontierRow, newlyArrivedRow, frontierCount: frontier.length, allCids };
  }

  private persistSelfRow(type: string, rowKey: string): Promise<void> {
    const store = this.home.get("store");
    const keys = this.home.get("keys");
    if (!store || !keys?.did() || !keys.seals()) return Promise.resolve();
    const queueKey = `${type}\u0000${rowKey}`;
    const prev = this.selfSealing.get(queueKey) ?? Promise.resolve();
    const run = prev
      .then(async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          if (this.stopped) return;
          const initialLocal = this.selfStates.get(type)?.[rowKey];
          if (!initialLocal) return;
          const before = await this.readRowSlotState(type, rowKey);
          if (this.stopped) return;
          const latestLocal = this.selfStates.get(type)?.[rowKey] ?? initialLocal;
          const toSeal = before.frontierRow ? mergeCausalRow(latestLocal, before.frontierRow) : latestLocal;
          if (!sameCausalRow(toSeal, latestLocal)) {
            const nextMap = { ...(this.selfStates.get(type) ?? {}), [rowKey]: toSeal };
            this.selfStates.set(type, nextMap);
            this.selfProjectors.get(type)?.(nextMap);
          }
          if (before.frontierCount === 1 && sameCausalRow(toSeal, before.frontierRow)) {
            return;
          }
          const slot = store.sealed(selfRowSlotName(type, rowKey));
          await slot.write(serializeCausalRowRecord(type, toSeal));
          if (this.stopped) return;
          const after = await this.readRowSlotState(type, rowKey, before.allCids);
          if (this.stopped) return;
          let reconciled = toSeal;
          if (after.frontierRow) reconciled = mergeCausalRow(reconciled, after.frontierRow);
          if (after.newlyArrivedRow) reconciled = mergeCausalRow(reconciled, after.newlyArrivedRow);
          const curLocal = this.selfStates.get(type)?.[rowKey];
          if (curLocal) reconciled = mergeCausalRow(reconciled, curLocal);
          if (!sameCausalRow(reconciled, curLocal)) {
            const nextMap = { ...(this.selfStates.get(type) ?? {}), [rowKey]: reconciled };
            this.selfStates.set(type, nextMap);
            this.selfProjectors.get(type)?.(nextMap);
          }
          if (after.frontierCount === 1 && sameCausalRow(reconciled, after.frontierRow)) {
            return;
          }
        }
      })
      .catch((err: unknown) => {
        this.home.logger("pod").debug(err);
      })
      .finally(() => {
        if (this.selfSealing.get(queueKey) === run) {
          this.selfSealing.delete(queueKey);
        }
      });
    this.selfSealing.set(queueKey, run);
    return run;
  }

  private resolveTable(callerCtx: Context, spec: PodTableSpec, queryTo?: string): ManagedTable | undefined {
    const caller = this.callerName(callerCtx);
    this.assertNotHealthOrMe(spec, caller);
    const indexes = spec.indexes ?? {};

    if (spec.reach === "public") {
      const activeCity = this.activeCityOf();
      const scoped = scopePodQuery(caller, activeCity, {
        type: spec.type,
        ...(queryTo !== undefined ? { to: queryTo } : {}),
      });
      if (scoped.blocked) return undefined;
      const targetCity = scoped.query.to ?? (isCompartmentApp(caller) ? activeCity : (queryTo ?? ""));
      return this.getPublicTable(spec, targetCity, indexes);
    }

    if (spec.reach === "device") {
      if (!this.checkDataGrant(callerCtx, spec.type, "read")) return undefined;
      const scopeOwner = isCompartmentApp(caller) ? (caller as string) : "kernel";
      return this.getDeviceTable(spec, scopeOwner, indexes);
    }

    if (!this.checkDataGrant(callerCtx, spec.type, "read")) return undefined;
    return this.getSelfTable(spec, indexes);
  }

  async query(callerCtx: Context, spec: PodTableSpec, q: PodTableQuery = {}): Promise<PodRow[]> {
    const table = this.resolveTable(callerCtx, spec, q.to);
    if (!table) return [];
    const window =
      q.since !== undefined || q.until !== undefined
        ? { ...(q.since !== undefined ? { since: q.since } : {}), ...(q.until !== undefined ? { until: q.until } : {}) }
        : undefined;
    await table.ensureReady(callerCtx, window);
    return table.range.query(q);
  }

  async get(
    callerCtx: Context,
    spec: PodTableSpec,
    key: string,
    options: { readonly by?: string; readonly to?: string } = {},
  ): Promise<PodRow | undefined> {
    const table = this.resolveTable(callerCtx, spec, options.to);
    if (!table) return undefined;
    await table.ensureReady(callerCtx);
    return table.range.getByKey(key, options);
  }

  async put(callerCtx: Context, spec: PodTableSpec, input: PodPutInput): Promise<void> {
    const caller = this.callerName(callerCtx);
    this.assertNotHealthOrMe(spec, caller);

    if (spec.reach === "public") {
      const store = callerCtx.get("store");
      if (!store) throw new PodTableError("record store is not available");
      const activeCity = this.activeCityOf();
      const targetTo = input.to !== undefined ? input.to : isCompartmentApp(caller) && activeCity !== "" ? activeCity : undefined;
      await store.write({
        type: spec.type,
        key: input.key,
        body: input.body,
        ...(targetTo !== undefined ? { to: targetTo } : {}),
        ...(input.at !== undefined ? { at: input.at } : {}),
        ...(input.confirmed !== undefined ? { confirmed: input.confirmed } : {}),
      });
      return;
    }

    if (spec.reach === "device") {
      const dataSvc = callerCtx.get("data");
      if (!dataSvc) throw new PodTableError("device data service is not available");
      await dataSvc.write(spec.type, input.key, input.body);
      const scopeOwner = isCompartmentApp(caller) ? (caller as string) : "kernel";
      const city = this.activeCityOf();
      const id = `device::${scopeOwner}::${city}::${spec.type}`;
      const existing = this.tables.get(id);
      if (existing) {
        const at = input.at ?? rowTimestamp(input.body, clockNow(this.home.get("clock")));
        if (
          existing.range.upsert({
            key: input.key,
            by: this.meOf(),
            to: city !== "" ? city : undefined,
            at,
            cid: undefined,
            pending: false,
            body: input.body,
          })
        ) {
          this.notifySubs(existing);
        }
      }
      return;
    }

    if (!this.checkDataGrant(callerCtx, spec.type, "write")) {
      throw new PodTableError(`${caller ?? "caller"} may not write ${spec.type}`);
    }
    const who = this.meOf();
    if (who === "") {
      await this.home.bail("store/no-identity", spec.type)?.catch(() => {});
      throw Object.assign(new PodTableError("No identity is unlocked on this device."), { word: "auth" });
    }
    const table = this.getSelfTable(spec, spec.indexes ?? {});
    await table.ensureReady(callerCtx);
    const { frontierRow } = await this.readRowSlotState(spec.type, input.key);
    const heldLocal = this.selfStates.get(spec.type)?.[input.key];
    const prevRow = heldLocal && frontierRow ? mergeCausalRow(heldLocal, frontierRow) : (heldLocal ?? frontierRow);
    const at = input.at ?? clockNow(this.home.get("clock"));
    const updatedRow = writeCausalRow(prevRow, input.key, input.body, at);
    const nextMap = { ...(this.selfStates.get(spec.type) ?? {}), [input.key]: updatedRow };
    this.selfStates.set(spec.type, nextMap);
    this.selfProjectors.get(spec.type)?.(nextMap);
    await this.persistSelfRow(spec.type, input.key);
  }

  async remove(callerCtx: Context, spec: PodTableSpec, input: PodRemoveInput): Promise<void> {
    const caller = this.callerName(callerCtx);
    this.assertNotHealthOrMe(spec, caller);

    if (spec.reach === "public") {
      const store = callerCtx.get("store");
      if (!store) throw new PodTableError("record store is not available");
      const activeCity = this.activeCityOf();
      const targetTo = input.to !== undefined ? input.to : isCompartmentApp(caller) && activeCity !== "" ? activeCity : undefined;
      await store.remove({
        type: spec.type,
        key: input.key,
        ...(targetTo !== undefined ? { to: targetTo } : {}),
        ...(input.at !== undefined ? { at: input.at } : {}),
        ...(input.confirmed !== undefined ? { confirmed: input.confirmed } : {}),
      });
      return;
    }

    if (spec.reach === "device") {
      const dataSvc = callerCtx.get("data");
      if (!dataSvc) throw new PodTableError("device data service is not available");
      await dataSvc.remove(spec.type, input.key);
      const scopeOwner = isCompartmentApp(caller) ? (caller as string) : "kernel";
      const city = this.activeCityOf();
      const id = `device::${scopeOwner}::${city}::${spec.type}`;
      const existing = this.tables.get(id);
      if (existing && existing.range.delete(this.meOf(), input.key)) {
        this.notifySubs(existing);
      }
      return;
    }

    if (!this.checkDataGrant(callerCtx, spec.type, "write")) {
      throw new PodTableError(`${caller ?? "caller"} may not write ${spec.type}`);
    }
    const who = this.meOf();
    if (who === "") {
      await this.home.bail("store/no-identity", spec.type)?.catch(() => {});
      throw Object.assign(new PodTableError("No identity is unlocked on this device."), { word: "auth" });
    }
    const table = this.getSelfTable(spec, spec.indexes ?? {});
    await table.ensureReady(callerCtx);
    const { frontierRow } = await this.readRowSlotState(spec.type, input.key);
    const heldLocal = this.selfStates.get(spec.type)?.[input.key];
    const prevRow = heldLocal && frontierRow ? mergeCausalRow(heldLocal, frontierRow) : (heldLocal ?? frontierRow);
    const at = input.at ?? clockNow(this.home.get("clock"));
    const tomb = deleteCausalRow(prevRow, input.key, at);
    const nextMap = { ...(this.selfStates.get(spec.type) ?? {}), [input.key]: tomb };
    this.selfStates.set(spec.type, nextMap);
    this.selfProjectors.get(spec.type)?.(nextMap);
    await this.persistSelfRow(spec.type, input.key);
  }

  live(callerCtx: Context, spec: PodTableSpec, q: PodTableQuery = {}): PodLiveSource<ValueMap> {
    const table = this.resolveTable(callerCtx, spec, q.to);
    if (!table) {
      const emptyVal = cell<readonly PodRow[]>([]);
      const readyStatus = cell<ProjectionState>({ ready: true });
      return {
        getSnapshot: () => emptyVal.getSnapshot(),
        subscribe: (fn) => emptyVal.subscribe(fn),
        status: readyStatus,
        ready: async () => {},
        dispose: () => {},
      };
    }

    const initialRows = table.status.ready ? table.range.query(q) : [];
    const valueCell = cell<readonly PodRow[]>(initialRows);
    const statusCell = cell<ProjectionState>(table.status);
    const sub: LiveSub = {
      query: q,
      value: valueCell,
      status: statusCell,
      disposed: false,
    };

    const window =
      q.since !== undefined || q.until !== undefined
        ? { ...(q.since !== undefined ? { since: q.since } : {}), ...(q.until !== undefined ? { until: q.until } : {}) }
        : undefined;

    const start = (): void => {
      if (sub.disposed) return;
      void table.ensureReady(callerCtx, window);
    };

    const stop = callerCtx.effect(() => {
      table.subs.add(sub);
      return () => {
        sub.disposed = true;
        table.subs.delete(sub);
      };
    }, `pod.live(${spec.type})`);

    return {
      getSnapshot: () => {
        start();
        return valueCell.getSnapshot();
      },
      subscribe: (listener) => {
        start();
        return valueCell.subscribe(listener);
      },
      status: {
        getSnapshot: () => {
          start();
          return statusCell.getSnapshot();
        },
        subscribe: (listener) => {
          start();
          return statusCell.subscribe(listener);
        },
      },
      ready: async () => {
        await table.ensureReady(callerCtx, window);
      },
      dispose: stop,
    };
  }
}
