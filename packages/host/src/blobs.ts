// Blobs on the host (specs/blob.md): which records give a file a reason to be
// kept, uploads, the limits, and discarding.
//
// A file is stored once per CID, whoever refers to it ("Usage and
// Implementation Guidelines"), at <root>/blobs/<first byte of the digest in
// hex>/<cid>; the fan-out keeps any one folder small. Which bodies refer to
// which blobs is noted in each person's store (person.ts); the city-wide
// catalog (catalog.ts) says whose stores to ask.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Cid, equalBytes, RAW, resolvePath, toHex } from "@pol/zu";
import type { HostOptions } from "./deliver.ts";
import type { PersonStore } from "./person.ts";
import type { Storage } from "./storage.ts";

/** Generous, so that the total is what limits people, as blob.md "Limits" recommends. */
export const DEFAULT_MAX_BLOB_BYTES = 100 * 1024 * 1024;
export const DEFAULT_MAX_BLOB_TOTAL_BYTES = 5 * 1024 * 1024 * 1024;

export function blobPath(root: string, cid: Cid): string {
  return join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
}

/** The size of a blob the host holds, or undefined when it does not hold it. */
export function blobSize(root: string, cid: Cid): number | undefined {
  return statSync(blobPath(root, cid), { throwIfNoEntry: false })?.size;
}

export interface Referrer {
  did: string;
  /** The largest size their records state for the blob. */
  size: bigint;
}

/**
 * The individuals who have a record that refers to this blob and is the record
 * its path refers to (specs/blob.md, "Uploading" and "Keeping and Discarding").
 * Only bodies the host holds can be read for references.
 */
export function referrers(storage: Storage, blob: Cid): Referrer[] {
  const out = new Map<string, bigint>();
  for (const store of storage.blobHolders(blob)) {
    const refersTo = new Map<string, Cid | undefined>();
    for (const r of store.referring(blob)) {
      const path = JSON.stringify([r.type, r.key]);
      if (!refersTo.has(path)) refersTo.set(path, resolvePath(store.atPath(r.type, r.key), storage.lookup).refersTo?.cid);
      if (!refersTo.get(path)?.equals(r.cid)) continue;
      const known = out.get(store.did);
      if (known === undefined || known < r.size) out.set(store.did, r.size);
    }
  }
  return [...out].map(([did, size]) => ({ did, size }));
}

/**
 * What counts against an individual: every blob the host holds that a body of
 * theirs it still holds refers to, each in full. Bodies of replaced records
 * count too, since the host keeps them (zumind 0052); otherwise replacing a
 * record would free the allowance while the file stays. A blob that several
 * individuals refer to counts in full against each, "its own matter" (Limits).
 */
export function usage(storage: Storage, did: string): number {
  let total = 0;
  for (const blob of storage.existing(did)?.referredBlobs() ?? []) total += blobSize(storage.root, blob) ?? 0;
  return total;
}

/**
 * Discards each of these blobs that no current record refers to any more, once the write under way has committed:
 * a write that is undone keeps its files.
 */
export function discardBlobs(storage: Storage, blobs: Cid[]): void {
  storage.afterWrite(() => {
    for (const blob of blobs) {
      if (referrers(storage, blob).length === 0) rmSync(blobPath(storage.root, blob), { force: true });
    }
  });
}

/**
 * After a removal: discards the bodies of these records, and with them the
 * files those bodies referred to, unless a current record refers to a file
 * (specs/record.md, "Updating and Removing"). The blobs are read before the
 * bodies go.
 */
export function discardBodiesAndBlobs(storage: Storage, store: PersonStore, records: Cid[]): void {
  const blobs = store.blobsOf(records);
  store.discardBodies(records);
  discardBlobs(storage, blobs);
}

/** What the host did with an upload. */
export type Upload =
  | "stored" // the bytes are the CID and are kept
  | "held" // the host held the blob already; nothing changed
  | "unreferred" // no current record the host holds refers to it: 403
  | "mismatch" // the bytes are not the CID: 400
  | "big" // larger than the host accepts or than the records state: 413
  | "full"; // the allowance of every individual who refers to it is used up: 413

/**
 * PUT /.well-known/zu-blob/<cid> (specs/blob.md, "Uploading"). `cid` has the
 * raw codec. `declared` is the Content-Length, when the request gave one.
 */
export async function putBlob(opts: HostOptions, cid: Cid, body: ReadableStream<Uint8Array> | null, declared?: number): Promise<Upload> {
  const { storage } = opts;
  const maxBlob = opts.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const maxTotal = opts.maxBlobTotalBytes ?? DEFAULT_MAX_BLOB_TOTAL_BYTES;

  let refs = referrers(storage, cid);
  if (refs.length === 0) return "unreferred";
  if (blobSize(storage.root, cid) !== undefined) return "held";
  // Stop reading past the size the records state ("Limits"). When records
  // disagree, the largest is used, so that no one can cut off another's file
  // by stating a smaller size for it.
  const limitOf = (list: Referrer[]): number => {
    let stated = 0n;
    for (const r of list) if (r.size > stated) stated = r.size;
    return stated < BigInt(maxBlob) ? Number(stated) : maxBlob;
  };
  const limit = limitOf(refs);
  if (declared !== undefined && declared > limit) return "big";
  const hasRoom = (size: number) => refs.some((r) => usage(storage, r.did) + size <= maxTotal);
  if (!hasRoom(declared ?? 0)) return "full";

  const dir = join(storage.root, "blobs", "tmp");
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, randomBytes(16).toString("hex"));
  let kept = false;
  try {
    const hash = createHash("sha256");
    let size = 0;
    const file = await open(tmp, "wx");
    try {
      const reader = body?.getReader();
      for (;;) {
        if (!reader) break;
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        // Stop here and answer. Not cancel(): under node:http that resets the
        // connection before the answer is sent; listen() discards the rest.
        if (size > limit) {
          reader.releaseLock();
          return "big";
        }
        hash.update(value);
        await file.write(value);
      }
    } finally {
      await file.close();
    }
    if (!equalBytes(hash.digest(), cid.digest)) return "mismatch";

    // Records may have been removed while the bytes arrived: decide again, with
    // nothing awaited between deciding and keeping.
    refs = referrers(storage, cid);
    if (refs.length === 0) return "unreferred";
    if (blobSize(storage.root, cid) !== undefined) return "held";
    if (size > limitOf(refs)) return "big";
    if (!hasRoom(size)) return "full";
    const path = blobPath(storage.root, cid);
    mkdirSync(dirname(path), { recursive: true });
    renameSync(tmp, path);
    kept = true;
    return "stored";
  } finally {
    if (!kept) rmSync(tmp, { force: true });
  }
}

/** A held blob opened for reading, or undefined when the host does not hold it. */
export async function openBlob(root: string, cid: Cid): Promise<{ size: number; file: FileHandle } | undefined> {
  let file: FileHandle;
  try {
    file = await open(blobPath(root, cid), "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    return { size: (await file.stat()).size, file };
  } catch (err) {
    await file.close();
    throw err;
  }
}

/** Blobs the host makes itself (a service's pictures), each with a note of when it was made. */
export interface MadeBlobs {
  put(bytes: Uint8Array, at: number): Cid;
  has(cid: Cid): boolean;
  /** Discards the blobs made before `before` that no record refers to. */
  sweep(before: number): void;
}

/**
 * The host's blobs, with a marker per blob in <root>/<marks>/ that holds when it was made. A record that refers to
 * one keeps it as any blob is kept; one no record refers to is discarded by the first sweep past its time.
 */
export function madeBlobs(storage: Storage, marks: string): MadeBlobs {
  const dir = join(storage.root, marks);
  const madeAt = (mark: string): number => {
    const at = Number(readFileSync(mark, "utf8"));
    return Number.isFinite(at) && at > 0 ? at : (statSync(mark, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  };
  return {
    put(bytes, at) {
      const cid = Cid.of(RAW, bytes);
      const path = blobPath(storage.root, cid);
      if (blobSize(storage.root, cid) === undefined) {
        const tmpDir = join(storage.root, "blobs", "tmp");
        mkdirSync(tmpDir, { recursive: true });
        const tmp = join(tmpDir, randomBytes(16).toString("hex"));
        writeFileSync(tmp, bytes, { flag: "wx" });
        mkdirSync(dirname(path), { recursive: true });
        renameSync(tmp, path);
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, cid.toString()), String(at));
      return cid;
    },
    has: (cid) => blobSize(storage.root, cid) !== undefined,
    sweep(before) {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const n of names) {
        const mark = join(dir, n);
        let at: number;
        try {
          at = madeAt(mark);
        } catch {
          continue;
        }
        if (at >= before) continue;
        let cid: Cid;
        try {
          cid = Cid.parse(n);
        } catch {
          rmSync(mark, { force: true });
          continue;
        }
        if (referrers(storage, cid).length === 0) rmSync(blobPath(storage.root, cid), { force: true });
        rmSync(mark, { force: true });
      }
    },
  };
}
