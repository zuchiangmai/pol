// What a DID resolver (did.ts) keeps of a DID between runs, as plain JSON, and
// the interface of a place that keeps it: IndexedDB on a device, a SQLite file
// on a host. What a store gives back is read again here, since it may have been
// written by another version or damaged.

import type { DidService, Identity, KeyHistory } from "./did.ts";

/** One resolution as kept. */
export interface KeptDid {
  readonly v: 1;
  readonly did: string;
  /** The directory a did:zu resolution came from; empty for did:web. */
  readonly directory: string;
  /** When it was read, in ms by the resolver's clock. */
  readonly fetchedAt: number;
  readonly keys: readonly string[];
  readonly handles: readonly string[];
  readonly services: Readonly<Record<string, DidService>>;
  readonly active: boolean;
  /** Each Zu signing key no longer in the document, with when the directory recorded its removal. */
  readonly removedAt: readonly (readonly [string, number])[];
  /** did:zu: the CID of the latest operation the log counts as valid. */
  readonly last?: string;
}

/** Where a resolver keeps its resolutions between runs. A store that fails is read as empty; the resolver goes on. */
export interface DidStore {
  /** What was kept for `did`, as it was kept; undefined when nothing was. */
  get(did: string): Promise<unknown>;
  put(kept: KeptDid): Promise<void>;
  delete(did: string): Promise<void>;
}

/** A resolution as the resolver holds it. */
export interface Resolution {
  readonly history: KeyHistory;
  readonly fetchedAt: number;
  readonly last?: string;
}

export function keptOf(resolution: Resolution, directory: string): KeptDid {
  const { identity, active, removedAt } = resolution.history;
  return {
    v: 1,
    did: identity.did,
    directory,
    fetchedAt: resolution.fetchedAt,
    keys: identity.keys,
    handles: identity.handles,
    services: identity.services,
    active,
    removedAt: [...removedAt],
    ...(resolution.last === undefined ? {} : { last: resolution.last }),
  };
}

const isStrings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string");

function servicesOf(x: unknown): Record<string, DidService> | undefined {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return undefined;
  const out: Record<string, DidService> = {};
  for (const [name, value] of Object.entries(x)) {
    if (typeof value !== "object" || value === null) return undefined;
    const { type, endpoint } = value as Record<string, unknown>;
    if (typeof type !== "string" || typeof endpoint !== "string") return undefined;
    out[name] = { type, endpoint };
  }
  return out;
}

/** The resolution kept for `did` from `directory`, or undefined when what was kept is not one. */
export function readKept(x: unknown, did: string, directory: string): Resolution | undefined {
  if (typeof x !== "object" || x === null) return undefined;
  const k = x as Record<string, unknown>;
  if (k.v !== 1 || k.did !== did || k.directory !== directory) return undefined;
  if (typeof k.fetchedAt !== "number" || !Number.isFinite(k.fetchedAt) || typeof k.active !== "boolean") return undefined;
  if (!isStrings(k.keys) || !isStrings(k.handles) || !Array.isArray(k.removedAt)) return undefined;
  if (k.last !== undefined && typeof k.last !== "string") return undefined;
  const services = servicesOf(k.services);
  if (!services) return undefined;
  const removedAt = new Map<string, number>();
  for (const pair of k.removedAt) {
    if (!Array.isArray(pair) || typeof pair[0] !== "string" || typeof pair[1] !== "number") return undefined;
    removedAt.set(pair[0], pair[1]);
  }
  const identity: Identity = { did, keys: k.keys, handles: k.handles, services };
  return { history: { identity, active: k.active, removedAt }, fetchedAt: k.fetchedAt, ...(k.last === undefined ? {} : { last: k.last }) };
}
