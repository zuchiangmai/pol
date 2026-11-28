// Shared RPC protocol and dispatcher between `OpfsRecordDb` (main thread,
// Leader or Follower tab) and `record-db.worker.ts` (`SqliteCore`).

import type { PagedQuery, SetFilter, Slice, StoredBatch, StoredRecord, StoredSet } from "./record-db.ts";
import type { SqliteCore } from "./sqlite-core.ts";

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
  | "deleteSet";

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
  | { readonly kind: "ready"; readonly copied: number; readonly swept: number }
  | { readonly kind: "init-error"; readonly reason: "unsupported" | "failed"; readonly message: string }
  | { readonly kind: "reply"; readonly id: number; readonly ok: true; readonly value: unknown }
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
  }
}

/**
 * Collects newly allocated `ArrayBuffer`s on Worker replies (`Uint8Array` values,
 * `StoredRecord[]` headers, `Map<string, Uint8Array>` bodies, `NegentropyItem[]` digests)
 * so Worker -> Main replies transfer zero-copy without touching caller inputs.
 */
export function collectReplyTransfers(value: unknown): ArrayBuffer[] {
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

  addBytes(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      addBytes(item);
      if (item !== null && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        addBytes(rec.header);
        addBytes(rec.id);
      }
    }
  } else if (value instanceof Map) {
    for (const v of value.values()) addBytes(v);
  } else if (value !== null && typeof value === "object" && "released" in value && Array.isArray(value.released)) {
    for (const item of value.released) {
      if (item !== null && typeof item === "object") {
        addBytes((item as Record<string, unknown>).header);
      }
    }
  }
  return [...seen];
}
