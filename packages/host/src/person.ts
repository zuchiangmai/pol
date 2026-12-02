import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Cid, decodeHeader, type Header, type Held, type Lookup } from "@pol/zu";
import { Catalog } from "./catalog.ts";

/** `actors/<first two hex digits of sha256(did)>/<did>`, the legacy atproto PDS actor folder path. */
export function personDir(root: string, did: string): string {
  const prefix = createHash("sha256").update(did).digest("hex").slice(0, 2);
  return join(root, "actors", prefix, did);
}

/** Criteria that narrow a record selection or sync comparison. */
export interface Filter {
  by?: string;
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
  key?: string;
  since?: number | bigint;
  until?: number | bigint;
  /** Whether private `me/*` records are visible to an authenticated owner request. */
  includePrivate?: boolean;
  /** Whether a comparison or scan restricts each path to its causal frontier. */
  frontier?: boolean;
}

/** How far a person's headers in `heads` extend: largest `rowid` and total header count. */
export interface Extent {
  readonly top: number;
  readonly n: number;
}

/** A header kept for a person, paired with its `rowid` arrival sequence in `heads`. */
export interface KeptRow {
  readonly seq: number;
  readonly cid: Cid;
  readonly bytes: Uint8Array;
  readonly header: Header;
}

/** Shared `Storage` coordination surface backing a zero-FD `PersonStore` view over `host.sqlite`. */
export interface StoreRoom {
  readonly catalog: Catalog;
  readonly isClosed: boolean;
  readonly now: () => number;
  readonly lookup: Lookup;
  write<T>(work: () => T): T;
  note(cid: Cid, header: Header): void;
}

function decodeStoredHeader(bytes: Uint8Array): Header {
  const h = decodeHeader(bytes);
  if (typeof h === "string") throw new Error(`stored header no longer decodes: ${h}`);
  return h;
}

function toHeld(row: { cid: Uint8Array; header: Uint8Array }): Held {
  return { cid: Cid.fromBytes(row.cid), header: decodeStoredHeader(row.header) };
}

/**
 * Per-DID view over the unified `host.sqlite` database. When created through `Storage.person(did)`, it shares the
 * host's single SQLite connection and opens zero extra file descriptors; when constructed standalone, it opens
 * `<root>/host.sqlite` directly.
 */
export class PersonStore {
  readonly did: string;
  private readonly room: StoreRoom | undefined;
  private standalone: Catalog | undefined;
  private held = 0;

  constructor(root: string, did: string, room?: StoreRoom) {
    this.did = did;
    this.room = room;
    if (!room) {
      mkdirSync(root, { recursive: true });
      this.standalone = new Catalog(join(root, "host.sqlite"));
    }
  }

  /** Whether the backing `host.sqlite` database is currently open. */
  get isOpen(): boolean {
    if (this.room) return !this.room.isClosed && this.room.catalog.isOpen;
    return this.standalone?.isOpen ?? false;
  }

  /** Returns `false` while an iteration holds the store; closes a standalone connection otherwise. */
  shut(): boolean {
    if (this.held > 0) return false;
    if (this.standalone) this.close();
    return true;
  }

  /** Closes a standalone connection; no-op when backed by `Storage`. */
  close(): void {
    this.standalone?.close();
    this.standalone = undefined;
  }

  private catalog(): Catalog {
    if (this.room) {
      if (this.room.isClosed || !this.room.catalog.isOpen) throw new Error("the record storage is closed");
      return this.room.catalog;
    }
    if (!this.standalone?.isOpen) throw new Error("the record storage is closed");
    return this.standalone;
  }

  private write<T>(work: (catalog: Catalog) => T): T {
    const room = this.room;
    if (room) {
      if (room.isClosed) throw new Error("the record storage is closed");
      return room.write(() => work(room.catalog));
    }
    const cat = this.catalog();
    return cat.batch(() => work(cat));
  }

  private standaloneLookup(catalog: Catalog): Lookup {
    return (id: string) => {
      let cid: Cid;
      try {
        cid = Cid.parse(id);
      } catch {
        return undefined;
      }
      const row = catalog.get(cid);
      if (!row) return undefined;
      const h = decodeHeader(row.header);
      return typeof h === "string" ? undefined : h;
    };
  }

  /** Decoded header of `cid` if written by this person, else `undefined`. */
  get(cid: Cid): Header | undefined {
    const bytes = this.catalog().headerOf(this.did, cid);
    return bytes ? decodeStoredHeader(bytes) : undefined;
  }

  /** Signed DRISL bytes of `cid` if written by this person, else `undefined`. */
  headerBytes(cid: Cid): Uint8Array | undefined {
    return this.catalog().headerOf(this.did, cid);
  }

  /** Stores a verified header for this person; returns `false` when already held. */
  put(cid: Cid, bytes: Uint8Array, h: Header): boolean {
    return this.write((catalog) => {
      const isNew = catalog.add(cid, bytes, h);
      if (!isNew) return false;
      if (this.room) {
        this.room.note(cid, h);
      } else {
        const lookup = this.standaloneLookup(catalog);
        catalog.syncCurrentPath(this.did, h.type, h.key, lookup);
        for (const dep of catalog.dependents(cid)) {
          catalog.syncCurrentPath(dep.by, dep.type, dep.key, lookup);
        }
      }
      return true;
    });
  }

  /** Re-evaluates `resolvePath` for `(type, key)` at `nowMs` and updates `current` and `held_back_paths`. */
  syncCurrentPath(type: string, key: string, lookup: Lookup, nowMs = Date.now()): void {
    this.catalog().syncCurrentPath(this.did, type, key, lookup, nowMs);
  }

  /** Records at `(type, key)` whose `at` lies in `[minAt, maxAt]`, oldest first. */
  maturedAtPath(type: string, key: string, minAt: bigint, maxAt: bigint): Held[] {
    return this.catalog().maturedAtPathRows(this.did, type, key, minAt, maxAt).map(toHeld);
  }

  /** Largest `rowid` and header count for this person in `heads`. */
  extent(): Extent {
    return this.catalog().extent(this.did);
  }

  /** Headers of this person kept after `seq`, in `rowid` arrival order. */
  *keptAfter(seq: number): Generator<KeptRow> {
    const catalog = this.catalog();
    this.held++;
    try {
      for (const row of catalog.keptAfter(this.did, seq)) {
        yield { seq: row.seq, cid: Cid.fromBytes(row.cid), bytes: row.header, header: decodeStoredHeader(row.header) };
      }
    } finally {
      this.held--;
    }
  }

  /** Every header held for this person, in arrival order. */
  *headers(): Generator<{ cid: Cid; bytes: Uint8Array; header: Header }> {
    for (const { cid, bytes, header } of this.keptAfter(0)) yield { cid, bytes, header };
  }

  /** Distinct `(type, key)` paths held for this person. */
  paths(): { type: string; key: string }[] {
    return this.catalog().pathsOf(this.did);
  }

  /** Every record held at `(type, key)` for this person. */
  atPath(type: string, key: string): Held[] {
    return this.catalog().atPathRows(this.did, type, key).map(toHeld);
  }

  /** Records of this person matching `filter`, most recent first. */
  select(filter: Filter): Held[] {
    return this.catalog().selectByRows(this.did, filter).map(toHeld);
  }

  /** Negentropy `(timestamp, id)` items for this person matching `filter` (`at >= 0`). */
  items(filter: Filter): { timestamp: bigint; id: Uint8Array }[] {
    return this.catalog().items({ ...filter, by: this.did });
  }

  /** Whether this person currently holds `bodyCid`. */
  hasBody(bodyCid: Cid): boolean {
    return this.catalog().hasBody(this.did, bodyCid);
  }

  /** Bytes of `bodyCid` if owned by this person, else `undefined`. */
  getBody(bodyCid: Cid): Uint8Array | undefined {
    return this.catalog().getBody(this.did, bodyCid);
  }

  /** Stores `bytes` for `bodyCid` under this person and indexes any blob references. */
  putBody(bodyCid: Cid, bytes: Uint8Array): void {
    this.write((catalog) => {
      catalog.putBody(this.did, bodyCid, bytes);
    });
  }

  /** Records of this person whose held body refers to `blob`, with stated blob size. */
  referring(blob: Cid): { cid: Cid; type: string; key: string; size: bigint }[] {
    return this.catalog().referring(this.did, blob);
  }

  /** Blobs referred to by the held bodies of `records` written by this person. */
  blobsOf(records: Cid[]): Cid[] {
    return this.catalog().blobsOf(this.did, records);
  }

  /** Every blob referred to by any held body of this person. */
  referredBlobs(): Cid[] {
    return this.catalog().referredBlobs(this.did);
  }

  /** Whether this person has a non-gone record referencing `bodyCid` without yet holding its body. */
  wants(bodyCid: Cid): boolean {
    return this.catalog().wantsBody(this.did, bodyCid);
  }

  /** Whether `cid` written by this person had its body discarded after a removal. */
  isGone(cid: Cid): boolean {
    return this.catalog().isGone(this.did, cid);
  }

  /** Marks `cids` of this person as discarded and removes unreferenced bodies and blob refs. */
  discardBodies(cids: Cid[]): void {
    this.write((catalog) => {
      catalog.discardBodies(this.did, cids);
    });
  }

  /** Exact bytes of headers and owned bodies kept for this person. */
  recordBytes(): number {
    return this.catalog().recordBytes(this.did);
  }
}
