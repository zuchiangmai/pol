// Records delivered to the host: POST /.well-known/zu-recs (specs/record.md "Delivering").

import { bodyMatches, Cid, DRISL, encode, followedBy, type Header, ResolveError, type Value, type ValueMap, verifyRecord } from "@pol/zu";
import { discardBodiesAndBlobs } from "./blobs.ts";
import type { LiveBus } from "./live.ts";
import type { PersonStore } from "./person.ts";
import type { Storage } from "./storage.ts";

/** What the host did with each record: ok, want, bad, big, full, deny, busy. */
export type Stat = "ok" | "want" | "bad" | "big" | "full" | "deny" | "busy" | "stale";

export interface KeyResolver {
  /** Whether `pub` is a Zu signing key of `by` for a record signed at `at`. */
  isKeyOf(by: string, pub: string, at: number | bigint): boolean | Promise<boolean>;
  /** Whether `pub` is a Zu signing key in the current DID document of `by`, for authentication statements. */
  isCurrentKey(by: string, pub: string): boolean | Promise<boolean>;
}

export interface HostOptions {
  storage: Storage;
  keys: KeyResolver;
  /** Which valid records this host accepts; "the host's own matter". Default: all. */
  accepts?: (header: Header) => boolean;
  /** Default 16 KiB. */
  maxHeaderBytes?: number;
  /** Default 1 MiB. */
  maxBodyBytes?: number;
  /** The largest single blob, in bytes (specs/blob.md, "Limits"). Default 100 MiB. */
  maxBlobBytes?: number;
  /** The most the blobs of one individual may add up to, in bytes. Default 5 GiB. */
  maxBlobTotalBytes?: number;
  /** Accept did:web:localhost, for tests and development. */
  dev?: boolean;
  /** Where new records are announced for zu-live; none, no announcements. */
  live?: LiveBus;
  /**
   * Asked just before a verified record is kept, in the same step, so nothing
   * else is kept in between: a word refuses the record, undefined keeps it.
   */
  check?: (header: Header, cid: Cid) => Stat | undefined;
  /** Told of each record kept for the first time, once its body is kept too or found missing. */
  kept?: (header: Header, cid: Cid) => void;
}

export class BadRequest extends Error {
  override name = "BadRequest";
}

function isMap(v: Value | undefined): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Cid);
}

/** The request body: `recs`, a list of headers, and `blocks`, bodies under the string form of their CID. */
export function readDelivery(value: Value): { recs: Value[]; blocks: Map<string, Uint8Array> } {
  if (!isMap(value) || !Array.isArray(value.recs)) throw new BadRequest("a delivery is a map with a list `recs`");
  const blocks = new Map<string, Uint8Array>();
  if (value.blocks !== undefined) {
    if (!isMap(value.blocks)) throw new BadRequest("`blocks` is a map");
    for (const [id, body] of Object.entries(value.blocks)) {
      if (!isMap(body)) continue; // a body is a map
      // Decoding was strict, so encoding again gives the exact bytes that were sent.
      const bytes = encode(body);
      let cid: Cid;
      try {
        cid = Cid.parse(id);
      } catch {
        continue; // a key that is no CID names no body; ignore it
      }
      if (cid.codec === DRISL && cid.matches(bytes)) blocks.set(id, bytes);
    }
  }
  return { recs: value.recs, blocks };
}

/** Whether a removal held at this record's path follows it, so its body is not to be kept. */
function removedAfter(store: PersonStore, cid: Cid, h: Header, storage: Storage): boolean {
  const id = cid.toString();
  return store.atPath(h.type, h.key).some((r) => r.header.body === null && followedBy(r.header, storage.lookup).has(id));
}

/** Applies a removal: discards the bodies of the records at its path that it follows, and their files. */
function applyRemoval(store: PersonStore, removal: Header, storage: Storage): void {
  const followed = followedBy(removal, storage.lookup);
  const atPath = store.atPath(removal.type, removal.key).filter((r) => followed.has(r.cid.toString()));
  const records = atPath.map((r) => r.cid);
  discardBodiesAndBlobs(storage, store, records);
}

export async function deliver(opts: HostOptions, request: Value): Promise<Record<string, Stat>> {
  const { storage } = opts;
  const maxHeader = opts.maxHeaderBytes ?? 16 * 1024;
  const maxBody = opts.maxBodyBytes ?? 1024 * 1024;
  const { recs, blocks } = readDelivery(request);
  const stat: Record<string, Stat> = {};
  const used = new Set<string>();
  const fresh: [Header, Cid][] = [];

  for (const rec of recs) {
    const bytes = encode(rec);
    const cid = Cid.of(DRISL, bytes);
    const id = cid.toString();
    if (bytes.length > maxHeader) {
      stat[id] = "big";
      continue;
    }
    let verdict: Awaited<ReturnType<typeof verifyRecord>>;
    try {
      verdict = await verifyRecord(rec, {
        isKeyOf: (by, pub, at) => opts.keys.isKeyOf(by, pub, at),
        atOf: storage.atOf,
        ...(opts.dev ? { dev: true } : {}),
      });
    } catch (err) {
      if (!(err instanceof ResolveError)) throw err;
      // The DID's keys could not be read now: deliver again later. A DID that does not exist has no keys.
      stat[id] = err.failure === "unavailable" ? "busy" : "bad";
      continue;
    }
    if (!verdict.ok) {
      stat[id] = "bad";
      continue;
    }
    const h = rec as Header;
    if (opts.accepts && !opts.accepts(h)) {
      stat[id] = "deny";
      continue;
    }
    const refused = opts.check?.(h, cid);
    if (refused !== undefined) {
      stat[id] = refused;
      continue;
    }
    const store = storage.person(h.by);
    const bodyCid = h.body;
    const inlineBody = bodyCid === null ? undefined : blocks.get(bodyCid.toString());
    if (bodyCid !== null && inlineBody !== undefined) {
      used.add(bodyCid.toString());
      if (inlineBody.length > maxBody && !store.hasBody(bodyCid) && !store.isGone(cid)) {
        stat[id] = "big";
        continue;
      }
    }

    const isNew = store.put(cid, bytes, h);
    if (bodyCid === null) {
      applyRemoval(store, h, storage);
      if (isNew) {
        opts.live?.publish(cid, h);
        fresh.push([h, cid]);
      }
      stat[id] = "ok";
      continue;
    }

    if (isNew && removedAfter(store, cid, h, storage)) {
      discardBodiesAndBlobs(storage, store, [cid]);
    } else if (!store.hasBody(bodyCid) && !store.isGone(cid) && inlineBody !== undefined && bodyMatches(h, inlineBody)) {
      store.putBody(bodyCid, inlineBody);
    }

    if (isNew) {
      opts.live?.publish(cid, h);
      fresh.push([h, cid]);
    }
    stat[id] = store.hasBody(bodyCid) || store.isGone(cid) ? "ok" : "want";
  }

  // Bodies sent for headers delivered earlier.
  for (const [bodyId, bytes] of blocks) {
    if (used.has(bodyId) || bytes.length > maxBody) continue;
    const bodyCid = Cid.parse(bodyId);
    for (const store of storage.bodyHolders(bodyCid)) if (store.wants(bodyCid)) store.putBody(bodyCid, bytes);
  }
  for (const [header, cid] of fresh) opts.kept?.(header, cid);
  return stat;
}
