import type { MutationReceipt, PagedQuery, SetFilter, Slice, StoredBatch, StoredRecord, StoredSet, UnitSnapshotRow } from "./record-db.ts";
import type { SqliteCore } from "./sqlite-core.ts";

/** BroadcastChannel subset used for cross-tab RPC bus, record delta fanout, and worker direct binding. */
export interface OpfsChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  close(): void;
}

export type OpfsDbOp =
  | "open"
  | "hasCids"
  | "queryCurrentPage"
  | "queryAllPage"
  | "negentropyItems"
  | "nextHeldBackReleaseAt"
  | "releaseHeldBack"
  | "purgeForeign"
  | "forgetSets"
  | "deltaSince"
  | "slices"
  | "since"
  | "records"
  | "naming"
  | "putRecord"
  | "putAll"
  | "deleteRecord"
  | "record"
  | "putBody"
  | "body"
  | "getBodies"
  | "bodiesHeld"
  | "deleteBody"
  | "putSet"
  | "deleteSet"
  | "listSets"
  | "getUnitSnapshot"
  | "putUnitSnapshot"
  | "deleteUnitSnapshot"
  | "recoverViews";

/** What the worker is asked to open: the database, and how long it keeps IndexedDB after the move (idb-migrate.ts). */
export interface OpfsInit {
  readonly dbName: string;
  readonly keepIndexedDbDays: number;
}

export type OpfsWorkerRequest =
  | ({ readonly kind: "init" } & OpfsInit)
  | { readonly kind: "rpc"; readonly id: number; readonly op: OpfsDbOp; readonly args: readonly unknown[] }
  | { readonly kind: "close" };

export type OpfsWorkerResponse =
  | { readonly kind: "progress"; readonly copied: number }
  | { readonly kind: "ready"; readonly copied: number; readonly swept: number; readonly workerBus?: boolean }
  | { readonly kind: "init-error"; readonly reason: "unsupported" | "failed"; readonly message: string }
  | { readonly kind: "reply"; readonly id: number; readonly ok: true; readonly value: unknown; readonly receipt?: MutationReceipt }
  | { readonly kind: "reply"; readonly id: number; readonly ok: false; readonly message: string }
  | { readonly kind: "closed" };

export type OpfsBusMessage =
  | {
      readonly kind: "follower-req";
      readonly clientId: string;
      readonly reqId: number;
      readonly op: OpfsDbOp;
      readonly args: readonly unknown[];
    }
  | {
      readonly kind: "follower-res";
      readonly clientId: string;
      readonly reqId: number;
      readonly ok: true;
      readonly value: unknown;
      readonly receipt?: MutationReceipt;
    }
  | {
      readonly kind: "follower-res";
      readonly clientId: string;
      readonly reqId: number;
      readonly ok: false;
      readonly message: string;
    }
  | { readonly kind: "hello"; readonly clientId: string }
  | { readonly kind: "leader"; readonly leaderId: string }
  | { readonly kind: "starting" }
  | { readonly kind: "failed"; readonly message: string };

export function executeCoreRpc(core: SqliteCore, op: OpfsDbOp, args: readonly unknown[]): unknown {
  switch (op) {
    case "open":
      return core.open();
    case "hasCids":
      return core.hasCids(args[0] as readonly string[]);
    case "queryCurrentPage":
      return core.queryCurrentPage(args[0] as PagedQuery);
    case "queryAllPage":
      return core.queryAllPage(args[0] as PagedQuery);
    case "negentropyItems":
      return core.negentropyItems(
        args[0] as {
          readonly by?: string;
          readonly to?: string;
          readonly type?: string;
          readonly since?: number | bigint;
          readonly until?: number | bigint;
        },
      );
    case "nextHeldBackReleaseAt":
      return core.earliestHeldBackReleaseAt();
    case "releaseHeldBack":
      return core.releaseHeldBack(args[0] as number);
    case "purgeForeign":
      return core.purgeForeign(args[0] as string, args[1] as string, typeof args[2] === "number" ? args[2] : undefined);
    case "forgetSets":
      return core.forgetSets(
        args[0] as readonly SetFilter[],
        args[1] as readonly SetFilter[],
        args[2] as string,
        typeof args[3] === "number" ? args[3] : undefined,
      );
    case "deltaSince":
      return core.deltaSince(args[0] as number);
    case "slices":
      return core.slices(args[0] as readonly Slice[]);
    case "since":
      return core.since(args[0] as string, args[1] as number);
    case "records":
      return core.records(args[0] as readonly string[]);
    case "naming":
      return core.naming(args[0] as readonly string[]);
    case "putRecord":
      core.putRecord(args[0] as StoredRecord, typeof args[1] === "number" ? args[1] : undefined);
      return undefined;
    case "putAll":
      core.putAll(args[0] as StoredBatch, typeof args[1] === "number" ? args[1] : undefined);
      return undefined;
    case "deleteRecord":
      core.deleteRecord(args[0] as string, typeof args[1] === "number" ? args[1] : undefined);
      return undefined;
    case "record":
      return core.record(args[0] as string);
    case "putBody":
      core.putBody(args[0] as string, args[1] as Uint8Array);
      return undefined;
    case "body":
      return core.body(args[0] as string);
    case "getBodies":
      return core.getBodies(args[0] as readonly string[]);
    case "bodiesHeld":
      return core.bodiesHeld(args[0] as readonly string[]);
    case "deleteBody":
      core.deleteBody(args[0] as string);
      return undefined;
    case "putSet":
      core.putSet(args[0] as StoredSet);
      return undefined;
    case "deleteSet":
      core.deleteSet(args[0] as string);
      return undefined;
    case "listSets":
      return core.listSets();
    case "getUnitSnapshot":
      return core.getUnitSnapshot(args[0] as string);
    case "putUnitSnapshot":
      return core.putUnitSnapshot(args[0] as UnitSnapshotRow);
    case "deleteUnitSnapshot":
      core.deleteUnitSnapshot(args[0] as string);
      return undefined;
    case "recoverViews":
      core.recoverViews();
      return undefined;
  }
}

/**
 * Collects newly allocated `ArrayBuffer`s on Worker replies (`Uint8Array` values,
 * `StoredRecord[]` headers, `Map<string, Uint8Array>` bodies, `NegentropyItem[]` digests,
 * `DeltaSinceResult`, and `MutationReceipt`) so Worker -> Main replies transfer zero-copy
 * without touching caller inputs.
 */
export function collectReplyTransfers(value: unknown, receipt?: MutationReceipt): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const addBytes = (candidate: unknown): void => {
    if (
      candidate instanceof Uint8Array &&
      candidate.buffer instanceof ArrayBuffer &&
      candidate.byteOffset === 0 &&
      candidate.byteLength === candidate.buffer.byteLength
    ) {
      seen.add(candidate.buffer);
    }
  };
  const addRecords = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      addBytes(item);
      if (item !== null && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        addBytes(rec.header);
        addBytes(rec.id);
      }
    }
  };
  const addPairs = (pairs: unknown): void => {
    if (!Array.isArray(pairs)) return;
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      addBytes(pair[1]);
      if (pair[1] !== null && typeof pair[1] === "object") {
        addBytes((pair[1] as Record<string, unknown>).header);
      }
    }
  };

  addBytes(value);
  if (Array.isArray(value)) {
    addRecords(value);
  } else if (value instanceof Map) {
    for (const v of value.values()) addBytes(v);
  } else if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    addRecords(obj.released);
    addRecords(obj.removed);
    addRecords(obj.records);
    addRecords(obj.waiting);
    addPairs(obj.bodies);
    addPairs(obj.removed);
    addBytes(obj.payload);
  }
  if (receipt) {
    addRecords(receipt.extraRecords);
    addPairs(receipt.removed);
  }
  return [...seen];
}
