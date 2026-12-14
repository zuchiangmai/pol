import {
  DELTA_INLINE_BODY_CAP_BYTES,
  DELTA_INLINE_RECORD_CAP,
  type DeltaEnvelope,
  type HeldBackRelease,
  type MutationReceipt,
  type PagedQuery,
  type PurgeForeignResult,
  type SetFilter,
  type Slice,
  type StoredBatch,
  type StoredRecord,
  type StoredSet,
  type UnitSnapshotRow,
} from "./record-db.ts";
import type { SqliteCore } from "./sqlite-core.ts";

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

export interface OpfsInit {
  readonly dbName: string;
  readonly keepIndexedDbDays: number;
}

export type OpfsWorkerRequest =
  | ({ readonly kind: "init" } & OpfsInit)
  | { readonly kind: "rpc"; readonly id: number; readonly op: OpfsDbOp; readonly args: readonly unknown[]; readonly clientId?: string }
  | { readonly kind: "close" };

export type OpfsWorkerResponse =
  | { readonly kind: "progress"; readonly copied: number }
  | {
      readonly kind: "ready";
      readonly copied: number;
      readonly swept: number;
      readonly workerBus?: boolean;
      readonly workerWatch?: boolean;
    }
  | { readonly kind: "init-error"; readonly reason: "unsupported" | "failed"; readonly message: string }
  | {
      readonly kind: "reply";
      readonly id: number;
      readonly ok: true;
      readonly value: unknown;
      readonly receipt?: MutationReceipt;
      readonly watched?: boolean;
    }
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
      readonly watched?: boolean;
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

export function packWatchPayload(
  receipt: MutationReceipt | undefined,
  cids: readonly string[],
  inlineRecords?: readonly StoredRecord[],
  inlineBodies?: readonly (readonly [cid: string, bytes: Uint8Array])[],
  removed?: readonly (readonly [cid: string, record: StoredRecord])[],
  origin?: string,
): unknown {
  if (cids.length === 0) return undefined;
  if (!receipt) {
    if (removed && removed.length > 0) {
      return { cids: [...cids], removed, ...(origin === undefined ? {} : { origin }) };
    }
    if (origin !== undefined) return { cids: [...cids], origin };
    return cids.length === 1 ? cids[0] : [...cids];
  }
  let truncated = receipt.truncated === true;
  let records: readonly StoredRecord[] | undefined;
  if (!truncated && inlineRecords && inlineRecords.length > 0) {
    if (inlineRecords.length <= DELTA_INLINE_RECORD_CAP) {
      records = inlineRecords;
    } else {
      truncated = true;
    }
  }
  let bodies: (readonly [cid: string, bytes: Uint8Array])[] | undefined;
  if (!truncated && inlineBodies && inlineBodies.length > 0) {
    const fit: (readonly [cid: string, bytes: Uint8Array])[] = [];
    let bytesSum = 0;
    for (const pair of inlineBodies) {
      if (bytesSum + pair[1].byteLength > DELTA_INLINE_BODY_CAP_BYTES) {
        truncated = true;
        break;
      }
      bytesSum += pair[1].byteLength;
      fit.push(pair);
    }
    if (fit.length > 0) bodies = fit;
  }
  const envelope: DeltaEnvelope = {
    kind: "delta",
    dbEpoch: receipt.dbEpoch,
    seqFrom: receipt.seqFrom,
    seqTo: receipt.seqTo,
    cids: [...cids],
    ...(records ? { records } : {}),
    ...(bodies ? { bodies } : {}),
    ...(removed && removed.length > 0 ? { removed } : {}),
    ...(!truncated && receipt.pathWinners && receipt.pathWinners.length > 0 ? { pathWinners: receipt.pathWinners } : {}),
    nextHeldBackAt: receipt.nextHeldBackAt,
    ...(truncated ? { truncated: true as const } : {}),
    ...(origin === undefined ? {} : { origin }),
  };
  return envelope;
}

export function buildWorkerWatchPayload(
  core: SqliteCore,
  op: OpfsDbOp,
  args: readonly unknown[],
  value: unknown,
  receipt: MutationReceipt | undefined,
  origin?: string,
): unknown {
  switch (op) {
    case "putRecord": {
      const rec = args[0] as StoredRecord;
      return packWatchPayload(receipt, [rec.cid], [rec], undefined, undefined, origin);
    }
    case "putAll": {
      const batch = args[0] as StoredBatch;
      const allRecords = receipt?.extraRecords ? [...batch.records, ...receipt.extraRecords] : batch.records;
      const cids = new Set(allRecords.map((r) => r.cid));
      if (cids.size === 0 && batch.bodies.length > 0 && !receipt) {
        const named = core.naming(batch.bodies.map(([cid]) => cid));
        for (const list of named.values()) {
          for (const cid of list) cids.add(cid);
        }
      }
      return packWatchPayload(receipt, [...cids], allRecords, batch.bodies, undefined, origin);
    }
    case "deleteRecord": {
      const cid = args[0] as string;
      return packWatchPayload(receipt, [cid], undefined, undefined, receipt?.removed, origin);
    }
    case "releaseHeldBack": {
      const res = value as HeldBackRelease;
      if (res.released.length === 0) return undefined;
      return packWatchPayload(
        receipt,
        res.released.map((r) => r.cid),
        res.released,
        undefined,
        undefined,
        origin,
      );
    }
    case "purgeForeign":
    case "forgetSets": {
      const res = value as PurgeForeignResult;
      if (res.removed.length === 0) return undefined;
      return packWatchPayload(
        receipt,
        res.removed.map((r) => r.cid),
        undefined,
        undefined,
        res.removed.map((r) => [r.cid, r] as const),
        origin,
      );
    }
    default:
      return undefined;
  }
}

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
