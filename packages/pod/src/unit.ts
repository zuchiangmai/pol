// Pure order-invariant projection unit for `@pol/pod` (ARCHITECTURE.md "Data path").
// Folds held records by CID in deterministic `(at, cid)` order and extracts blob
// references and V0.2 authorship links without touching I/O or clocks.

import { compareCid, type HeldRecord, type Unit } from "@pol/app-kit/projection";
import { Cid, encode, type Header, isValueMap, RAW, type Value, type ValueMap } from "@pol/zu";

export interface PodBlobRef {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
}

export interface PodFoldItem {
  readonly id: string;
  readonly header: Header;
  readonly body: ValueMap | undefined;
  readonly pending: boolean;
  readonly bytes: number;
  readonly blobs: readonly PodBlobRef[];
  /** Old V0.2 author ID when carried over by a city (`body.v02.by` or `body.v02`). */
  readonly v02Author: string | undefined;
}

export interface PodFoldState {
  readonly byId: ReadonlyMap<string, PodFoldItem>;
}

export interface PodFoldView {
  readonly items: readonly PodFoldItem[];
  /** Old V0.2 identity IDs claimed by each DID via `v02/from` (`by -> Set<oldId>`). */
  readonly v02Claims: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Walks a DRISL value tree to collect every Zu `$type: "blob"` reference. */
export function collectPodBlobs(value: Value | undefined, out: Map<string, PodBlobRef> = new Map()): Map<string, PodBlobRef> {
  if (value === undefined || value === null || typeof value !== "object") return out;
  if (value instanceof Uint8Array || value instanceof Cid) return out;
  if (Array.isArray(value)) {
    for (const child of value) collectPodBlobs(child, out);
    return out;
  }
  if (
    value.$type === "blob" &&
    value.ref instanceof Cid &&
    value.ref.codec === RAW &&
    typeof value.mime === "string" &&
    (typeof value.size === "number" || typeof value.size === "bigint")
  ) {
    const cid = value.ref.toString();
    if (!out.has(cid)) out.set(cid, { cid, mime: value.mime, size: Number(value.size) });
    return out;
  }
  for (const child of Object.values(value)) collectPodBlobs(child, out);
  return out;
}

function readV02Author(body: ValueMap | undefined): string | undefined {
  if (!body) return undefined;
  const v02 = body.v02;
  if (typeof v02 === "string" && v02 !== "") return v02;
  if (isValueMap(v02)) {
    if (typeof v02.by === "string" && v02.by !== "") return v02.by;
    if (typeof v02.author === "string" && v02.author !== "") return v02.author;
  }
  return undefined;
}

function toFoldItem(r: HeldRecord): PodFoldItem {
  const id = r.cid.toString();
  const headerBytes = encode(r.header).length;
  const bodyBytes = r.body === undefined ? 0 : encode(r.body).length;
  const blobs = r.body === undefined ? [] : [...collectPodBlobs(r.body).values()].sort((a, b) => compareCid(a.cid, b.cid));
  return {
    id,
    header: r.header,
    body: r.body,
    pending: r.pending === true,
    bytes: headerBytes + bodyBytes,
    blobs,
    v02Author: readV02Author(r.body),
  };
}

export function podRecordsUnit(settleMs = 0): Unit<PodFoldState, PodFoldView> {
  return {
    key: "pod.records",
    reads: [{ all: true }],
    localOnly: true,
    version: 1,
    settleMs,
    init: () => ({ byId: new Map() }),
    apply(state, record) {
      const next = toFoldItem(record);
      const prev = state.byId.get(next.id);
      if (prev && prev.pending === next.pending && (prev.body !== undefined) === (next.body !== undefined)) {
        return state;
      }
      const byId = new Map(state.byId);
      byId.set(next.id, next);
      return { byId };
    },
    view(state) {
      const items = [...state.byId.values()].sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || compareCid(a.id, b.id));
      const claims = new Map<string, Set<string>>();
      for (const item of items) {
        if (item.header.type === "v02/from" && item.header.body !== null && item.header.key !== "") {
          let set = claims.get(item.header.by);
          if (!set) {
            set = new Set();
            claims.set(item.header.by, set);
          }
          set.add(item.header.key);
        }
      }
      return { items, v02Claims: claims };
    },
  };
}
