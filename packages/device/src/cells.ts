import {
  type BlobRef,
  type Cid,
  cellCid,
  decode,
  encode,
  isValueMap,
  joinVv,
  nextAt,
  padCellPlain,
  type StateCell,
  tickVv,
  unpadCellPlain,
  utf8,
  type ValueMap,
  type VersionVector,
  vvOrder,
} from "@pol/zu";
import type { Context } from "cordis";
import { SEALED_TYPE, sealedSlot } from "./sealed.ts";

/** One locally held state cell entry along with its signed DRISL bytes and delivery status. */
export interface HeldCellEntry {
  readonly cid: Cid;
  readonly id: string;
  readonly cell: StateCell;
  readonly raw: Uint8Array;
  pending: boolean;
}

/** Read, merge, write, remove, and watch operations over one named `StateCell` slot. */
export interface CellSlot {
  /** Decrypted causal-maximal values in this slot (newest first), falling back to legacy `me/box` when empty. */
  read(): Promise<ValueMap[]>;
  /** Folds concurrent siblings with `merge`, persisting a dominating merged cell when more than one sibling existed. */
  readMerged<T extends ValueMap>(merge: (a: T, b: T) => T): Promise<T | undefined>;
  /** Pads, seals, advances `vv`, signs, and stores a new `StateCell` locally without waiting for the network. */
  write(value: ValueMap, blobs?: readonly BlobRef[]): Promise<StateCell>;
  /** Writes a signed tombstone `StateCell` (`box: null`) dominating all known versions and tombstones any legacy `me/box`. */
  remove(): Promise<StateCell>;
  /** Subscribes to local and synced updates for this slot while the caller remains loaded. */
  watch(changed: () => void): () => void;
}

function slotKey(by: string, slot: string): string {
  return `${by}\u0000${slot}`;
}

function compareCellRecent(a: HeldCellEntry, b: HeldCellEntry): number {
  const byAt = BigInt(b.cell.at) - BigInt(a.cell.at);
  return byAt !== 0n ? (byAt > 0n ? 1 : -1) : b.cid.compare(a.cid);
}

function kvOfCell(cell: StateCell): number {
  const n = typeof cell.kv === "bigint" ? Number(cell.kv) : cell.kv;
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/** In-memory per-slot antichain store and delta watermark tracker for device `StateCell`s. */
export class CellStore {
  private readonly slots = new Map<string, HeldCellEntry[]>();
  private readonly byCid = new Map<string, HeldCellEntry>();
  private readonly seqs = new Map<string, number>();
  private enabled = false;

  /** Marks this device as actively using state cells so `SyncService` participates in `zu-cells` delta sync. */
  activate(): void {
    this.enabled = true;
  }

  /** Whether any `CellSlot` has been opened or any state cell has been stored on this device. */
  isActive(): boolean {
    return this.enabled || this.byCid.size > 0;
  }

  /** Inserts `cell` into its slot antichain, replacing dominated siblings and returning whether it was newly kept. */
  put(cell: StateCell, raw: Uint8Array, pending: boolean): { kept: boolean; cid: Cid } {
    const cid = cellCid(cell);
    const id = cid.toString();
    const existingByCid = this.byCid.get(id);
    if (existingByCid) {
      if (!pending) existingByCid.pending = false;
      return { kept: false, cid };
    }

    const key = slotKey(cell.by, cell.slot);
    const list = this.slots.get(key) ?? [];
    const dropIds: string[] = [];

    for (const cur of list) {
      const order = vvOrder(cell.vv, cur.cell.vv);
      if (order === "dominated") return { kept: false, cid };
      if (order === "equal") {
        const cmpAt = BigInt(cell.at) - BigInt(cur.cell.at);
        const wins = cmpAt !== 0n ? cmpAt > 0n : cid.compare(cur.cid) > 0;
        if (!wins) return { kept: false, cid };
        dropIds.push(cur.id);
      } else if (order === "dominates") {
        dropIds.push(cur.id);
      }
    }

    const nextList = list.filter((entry) => {
      if (!dropIds.includes(entry.id)) return true;
      this.byCid.delete(entry.id);
      return false;
    });
    const fresh: HeldCellEntry = { cid, id, cell, raw, pending };
    nextList.push(fresh);
    nextList.sort(compareCellRecent);
    this.slots.set(key, nextList);
    this.byCid.set(id, fresh);
    return { kept: true, cid };
  }

  /** Marks a locally queued cell as settled with the host. */
  markSettled(cid: string): void {
    const entry = this.byCid.get(cid);
    if (entry) entry.pending = false;
  }

  /** Locally written cells waiting to be pushed to the host. */
  pending(by?: string): HeldCellEntry[] {
    const out: HeldCellEntry[] = [];
    for (const entry of this.byCid.values()) {
      if (!entry.pending) continue;
      if (by !== undefined && entry.cell.by !== by) continue;
      out.push(entry);
    }
    return out;
  }

  /** Current causal-maximal antichain for `(by, slot)`, newest first. */
  antichain(by: string, slot: string): StateCell[] {
    return (this.slots.get(slotKey(by, slot)) ?? []).map((e) => e.cell);
  }

  /** Last host `zu-cells` watermark synced for `by`. */
  seqOf(by: string): number {
    return this.seqs.get(by) ?? 0;
  }

  /** Advances the host `zu-cells` watermark for `by`. */
  setSeq(by: string, seq: number): void {
    const cur = this.seqs.get(by) ?? 0;
    if (seq > cur) this.seqs.set(by, seq);
  }

  /** Drops all cached cells and watermarks for `by`. */
  forget(by: string): void {
    const prefix = `${by}\u0000`;
    for (const [k, list] of this.slots) {
      if (!k.startsWith(prefix)) continue;
      for (const e of list) this.byCid.delete(e.id);
      this.slots.delete(k);
    }
    this.seqs.delete(by);
  }

  /** Drops all cached cells and watermarks across every identity. */
  clear(): void {
    this.slots.clear();
    this.byCid.clear();
    this.seqs.clear();
  }
}

/** Opens a named `StateCell` slot bound to the calling kernel context, with legacy `me/box` fallback reads. */
export function cellSlot(ctx: Context, name: string): CellSlot {
  let cached: { did: string; slot: string; bound: Uint8Array } | undefined;
  const place = async (): Promise<{ did: string; slot: string; bound: Uint8Array } | undefined> => {
    const keys = ctx.get("keys");
    const did = keys?.did();
    if (!keys || did === undefined || !keys.seals()) return undefined;
    const slot = await keys.slotOf(name);
    if (cached && cached.did === did && cached.slot === slot) return cached;
    cached = { did, slot, bound: utf8(`${did}\ncell\n${slot}`) };
    return cached;
  };

  const legacy = sealedSlot(ctx, name);

  const slotApi: CellSlot = {
    async read() {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      if (!at || !keys || !store) return [];
      const current = store.cellAntichain(at.did, at.slot);
      if (current.length === 0) return legacy.read();

      const out: ValueMap[] = [];
      for (const cell of current) {
        if (cell.box === null) continue;
        const padded = await keys.openOwn(cell.box, at.bound, kvOfCell(cell));
        if (!padded) continue;
        const plain = unpadCellPlain(padded);
        if (!plain) continue;
        try {
          const decoded = decode(plain);
          if (isValueMap(decoded)) out.push(decoded);
        } catch {}
      }
      return out;
    },

    async readMerged<T extends ValueMap>(merge: (a: T, b: T) => T): Promise<T | undefined> {
      const at = await place();
      const store = ctx.get("store");
      const values = await slotApi.read();
      if (values.length === 0) return undefined;
      if (values.length === 1) return values[0] as T;
      let acc = values[0] as T;
      for (let i = 1; i < values.length; i++) {
        acc = merge(acc, values[i] as T);
      }
      if (at && store && store.cellAntichain(at.did, at.slot).length >= 2) {
        await slotApi.write(acc);
      }
      return acc;
    },

    async write(value, blobs) {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      const pub = keys?.pub();
      if (!at || !keys || !store || pub === undefined) {
        throw new Error("this device cannot sign or seal state cells");
      }
      const existing = store.cellAntichain(at.did, at.slot);
      let joined: VersionVector = {};
      for (const cur of existing) joined = joinVv(joined, cur.vv);
      const vv = tickVv(joined, pub);
      const stamp = nextAt(
        Date.now(),
        existing.map((c) => c.at),
      );
      const box = await keys.sealOwn(padCellPlain(encode(value)), at.bound);
      const signed = await keys.signCell({
        by: at.did,
        slot: at.slot,
        vv,
        at: stamp,
        kv: keys.kv(),
        box,
        ...(blobs !== undefined && blobs.length > 0 ? { blobs } : {}),
      });
      store.putCell(signed, encode(signed), true);
      return signed;
    },

    async remove() {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      const pub = keys?.pub();
      if (!at || !keys || !store || pub === undefined) {
        throw new Error("this device cannot sign state cell tombstones");
      }
      const existing = store.cellAntichain(at.did, at.slot);
      let joined: VersionVector = {};
      for (const cur of existing) joined = joinVv(joined, cur.vv);
      const vv = tickVv(joined, pub);
      const stamp = nextAt(
        Date.now(),
        existing.map((c) => c.at),
      );
      const signed = await keys.signCell({
        by: at.did,
        slot: at.slot,
        vv,
        at: stamp,
        kv: keys.kv(),
        box: null,
      });
      store.putCell(signed, encode(signed), true);
      const activeLegacy = await store.localQuery({ by: at.did, type: SEALED_TYPE, key: at.slot });
      if (activeLegacy.length > 0) {
        await store.remove({ type: SEALED_TYPE, key: at.slot }).catch(() => undefined);
      }
      return signed;
    },

    watch(changed) {
      let active = true;
      const off = ctx.effect(() => {
        const offKeys = ctx.on("keys/loaded", () => {
          cached = undefined;
          if (active) changed();
        });
        const offVault = ctx.on("keys/vault", () => {
          cached = undefined;
          if (active) changed();
        });
        const offCell = ctx.on("store/cell", (by, slot) => {
          void place().then((at) => {
            if (active && at && at.did === by && at.slot === slot) changed();
          });
        });
        const offBatch = ctx.on("store/batch", (headers) => {
          if (!headers.some((h) => h.type === SEALED_TYPE && h.to === undefined)) return;
          void place().then((at) => {
            if (!active || !at) return;
            if (headers.some((h) => h.by === at.did && h.type === SEALED_TYPE && h.key === at.slot && h.to === undefined)) {
              changed();
            }
          });
        });
        return () => {
          active = false;
          offKeys();
          offVault();
          offCell();
          offBatch();
        };
      }, `cell.watch(${name})`);
      return () => {
        active = false;
        off();
      };
    },
  };

  return slotApi;
}
