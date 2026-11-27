// All the person stores of a host, under one root folder, and the city-wide
// catalog beside them (catalog.ts).
//
// Two things reach across people: a record may list another person's record
// in `prev`, and a query may ask for a type across everyone (specs/query.md).
// One person's store answers what is asked of that person; a city is one
// such person, with its own store. The catalog answers what is asked across
// people, a city's public data among it (zumind 0158), and says which stores
// to open when something must be read from them (a body, a blob's
// references). Nothing on a request path goes through every store; only
// filling the catalog does.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Cid, decodeHeader, type Header, isDid, type Lookup } from "@pol/zu";
import { Catalog, type CatalogFilter } from "./catalog.ts";
import { PersonStore, personDir } from "./person.ts";

const DEFAULT_MAX_OPEN_STORES = 256;

export interface StorageOptions {
  /** Maximum concurrently open PersonStore SQLite connections. Default 256. */
  readonly maxOpenStores?: number;
}

export class Storage {
  readonly root: string;
  readonly catalog: Catalog;
  private readonly known = new Map<string, PersonStore>();
  private readonly open = new Map<string, PersonStore>();
  private readonly maxOpenStores: number;
  private filling = false;

  constructor(root: string, options: StorageOptions = {}) {
    this.root = root;
    this.maxOpenStores = Math.max(1, Math.trunc(options.maxOpenStores ?? DEFAULT_MAX_OPEN_STORES));
    this.catalog = new Catalog(join(root, "catalog.sqlite"));
    if (!this.catalog.whole) this.fill();
  }

  /** Number of PersonStore SQLite handles currently open in the LRU pool. */
  openCount(): number {
    return this.open.size;
  }

  private markOpen(store: PersonStore): void {
    this.open.delete(store.did);
    this.open.set(store.did, store);
    while (this.open.size > this.maxOpenStores) {
      const oldest = this.open.keys().next().value;
      if (oldest === undefined || oldest === store.did) break;
      const victim = this.open.get(oldest);
      this.open.delete(oldest);
      victim?.park();
    }
  }

  /** Puts every header, winning current state, and blob reference of every person store into a fresh catalog. */
  private fill(): void {
    const catalog = this.catalog;
    const paths = new Map<string, { did: string; type: string; key: string }>();
    this.filling = true;
    try {
      catalog.batch(() => {
        for (const did of this.dids()) {
          const store = this.person(did);
          for (const { cid, bytes, header } of store.headers()) {
            catalog.add(cid, bytes, header);
            paths.set(`${did}\u0000${header.type}\u0000${header.key}`, { did, type: header.type, key: header.key });
          }
          catalog.holdBlobs(did, store.referredBlobs());
        }
        for (const { did, type, key } of paths.values()) {
          this.existing(did)?.syncCurrentPath(type, key, this.lookup);
        }
      });
    } finally {
      this.filling = false;
    }
  }

  private onRecordAdded(by: string, cid: Cid, h: Header): void {
    if (this.filling) return;
    this.existing(by)?.syncCurrentPath(h.type, h.key, this.lookup);
    for (const dep of this.catalog.dependents(cid)) {
      if (dep.by === by && dep.type === h.type && dep.key === h.key) continue;
      this.existing(dep.by)?.syncCurrentPath(dep.type, dep.key, this.lookup);
    }
  }

  /** The store of a person, created on first write. */
  person(did: string): PersonStore {
    let store = this.known.get(did);
    if (!store) {
      store = new PersonStore(
        this.root,
        did,
        this.catalog,
        (cid, h) => this.onRecordAdded(did, cid, h),
        (opened) => this.markOpen(opened),
      );
      this.known.set(did, store);
    }
    return store;
  }

  /** The store of a person, if the host holds anything of theirs. */
  existing(did: string): PersonStore | undefined {
    const known = this.known.get(did);
    if (known) return known;
    return existsSync(personDir(this.root, did)) ? this.person(did) : undefined;
  }

  /** Every person the host holds records of. */
  dids(): string[] {
    const actors = join(this.root, "actors");
    if (!existsSync(actors)) return [];
    const out: string[] = [];
    for (const prefix of readdirSync(actors, { withFileTypes: true })) {
      if (!prefix.isDirectory()) continue;
      for (const did of readdirSync(join(actors, prefix.name), { withFileTypes: true })) {
        if (did.isDirectory() && isDid(did.name)) out.push(did.name);
      }
    }
    return out.sort();
  }

  /** Every person store. Walks the whole disk: not for request paths. */
  stores(): PersonStore[] {
    return this.dids().map((did) => this.person(did));
  }

  private storesOf(dids: Iterable<string>): PersonStore[] {
    const out: PersonStore[] = [];
    for (const did of new Set(dids)) {
      const store = this.existing(did);
      if (store) out.push(store);
    }
    return out;
  }

  /** The stores of the people who have records that match: the only stores a question across people needs. */
  holders(filter: CatalogFilter): PersonStore[] {
    return this.storesOf(this.catalog.holders(filter));
  }

  /** The stores of the people with a record whose body is this one. */
  bodyHolders(body: Cid): PersonStore[] {
    return this.storesOf(this.catalog.bodyHolders(body));
  }

  /** The stores that kept a body referring to this blob (each store says whether it still does). */
  blobHolders(blob: Cid): PersonStore[] {
    return this.storesOf(this.catalog.blobHolders(blob));
  }

  /** A held record of anyone, by the string form of its CID. */
  readonly lookup: Lookup = (id: string) => {
    let cid: Cid;
    try {
      cid = Cid.parse(id);
    } catch {
      return undefined;
    }
    const row = this.catalog.get(cid);
    if (!row) return undefined;
    const h = decodeHeader(row.header);
    return typeof h === "string" ? undefined : h;
  };

  /** The `at` of a held record, for the rule that a record comes after those it follows. */
  readonly atOf = (cid: Cid): number | bigint | undefined => this.lookup(cid.toString())?.at;

  find(cid: Cid): { store: PersonStore; header: Header } | undefined {
    const row = this.catalog.get(cid);
    if (!row) return undefined;
    const store = this.existing(row.by);
    const header = store?.get(cid);
    return store && header ? { store, header } : undefined;
  }

  /** The bytes of a held DRISL block by its CID: a record's header as it was signed, or a body some record still keeps. */
  block(cid: Cid): Uint8Array | undefined {
    const row = this.catalog.get(cid);
    if (row) return row.header;
    for (const store of this.bodyHolders(cid)) {
      const bytes = store.getBody(cid);
      if (bytes) return bytes;
    }
    return undefined;
  }

  close(): void {
    for (const store of this.known.values()) store.close();
    this.open.clear();
    this.known.clear();
    this.catalog.close();
  }
}
