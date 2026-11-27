// Records delivered to the host: POST /.well-known/zu-recs (specs/record.md "Delivering").

import {
  bodyMatches,
  Cid,
  DRISL,
  encode,
  type Header,
  type Held,
  type Lookup,
  ResolveError,
  toHex,
  type Value,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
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

function removedAfter(store: PersonStore, cid: Cid, h: Header, storage: Storage): boolean {
  const followers = storage.catalog.followers(cid);
  if (followers.size === 0) return false;
  return store.atPath(h.type, h.key).some((r) => r.header.body === null && followers.has(toHex(r.cid.bytes)));
}

function followedAt(from: Header, self: Cid, atPath: readonly Held[], lookup: Lookup): Cid[] {
  const want = new Map(atPath.filter((r) => !r.cid.equals(self)).map((r) => [r.cid.toString(), r.cid]));
  const found: Cid[] = [];
  const seen = new Set<string>();
  const stack = [...from.prev];
  while (stack.length > 0 && found.length < want.size) {
    const id = (stack.pop() as Cid).toString();
    if (seen.has(id)) continue;
    seen.add(id);
    const cid = want.get(id);
    if (cid) found.push(cid);
    const rec = lookup(id);
    if (rec) stack.push(...rec.prev);
  }
  return found;
}

/** Applies a removal: discards the bodies of the records at its path that it follows, and their files. */
function applyRemoval(store: PersonStore, removal: Header, cid: Cid, storage: Storage): void {
  const records = followedAt(removal, cid, store.atPath(removal.type, removal.key), storage.lookup);
  discardBodiesAndBlobs(storage, store, records);
}

function afterWhatItFollows(h: Header, atOf: (cid: Cid) => number | bigint | undefined): boolean {
  for (const prev of h.prev) {
    const earlier = atOf(prev);
    if (earlier !== undefined && BigInt(h.at) <= BigInt(earlier)) return false;
  }
  return true;
}

/**
 * Checks every record first, with nothing kept yet: a signature check may wait for a DID document. Then keeps them
 * in one write (storage.ts), with nothing awaited, so no other request keeps anything in between: each person store
 * and the catalog commit once for the whole delivery. Only then are the new records announced.
 */
export async function deliver(opts: HostOptions, request: Value): Promise<Record<string, Stat>> {
  const { storage } = opts;
  const maxHeader = opts.maxHeaderBytes ?? 16 * 1024;
  const maxBody = opts.maxBodyBytes ?? 1024 * 1024;
  const { recs, blocks } = readDelivery(request);
  const stat: Record<string, Stat> = {};
  const valid: { h: Header; cid: Cid; bytes: Uint8Array; id: string }[] = [];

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
    valid.push({ h: rec as Header, cid, bytes, id });
  }

  const fresh: [Header, Cid][] = [];
  storage.write(() => {
    const used = new Set<string>();
    for (const { h, cid, bytes, id } of valid) {
      if (!afterWhatItFollows(h, storage.atOf)) {
        stat[id] = "bad";
        continue;
      }
      if (opts.accepts && !opts.accepts(h)) {
        stat[id] = "deny";
        continue;
      }
      const refused = opts.check?.(h, cid);
      if (refused !== undefined) {
        stat[id] = refused;
        continue;
      }
      const inline = h.body === null ? undefined : blocks.get(h.body.toString());
      if (h.body !== null && inline !== undefined) {
        used.add(h.body.toString());
        const held = storage.existing(h.by);
        if (inline.length > maxBody && !held?.hasBody(h.body) && !held?.isGone(cid)) {
          stat[id] = "big";
          continue;
        }
      }
      if (!storage.admits(h.by)) {
        stat[id] = "busy";
        continue;
      }
      const store = storage.person(h.by);
      const isNew = store.put(cid, bytes, h);
      if (isNew) fresh.push([h, cid]);

      if (h.body === null) {
        applyRemoval(store, h, cid, storage);
        stat[id] = "ok";
        continue;
      }
      if (isNew && removedAfter(store, cid, h, storage)) discardBodiesAndBlobs(storage, store, [cid]);
      else if (!store.hasBody(h.body) && !store.isGone(cid) && inline !== undefined && bodyMatches(h, inline))
        store.putBody(h.body, inline);
      stat[id] = store.hasBody(h.body) || store.isGone(cid) ? "ok" : "want";
    }

    // Bodies sent for headers delivered earlier.
    for (const [bodyId, bytes] of blocks) {
      if (used.has(bodyId) || bytes.length > maxBody) continue;
      const bodyCid = Cid.parse(bodyId);
      for (const store of storage.bodyHolders(bodyCid)) if (store.wants(bodyCid)) store.putBody(bodyCid, bytes);
    }
  });
  for (const [header, cid] of fresh) opts.live?.publish(cid, header);
  for (const [header, cid] of fresh) opts.kept?.(header, cid);
  return stat;
}
