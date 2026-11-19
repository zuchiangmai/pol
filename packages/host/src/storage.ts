// All the person stores of a host, under one root folder, the city-wide
// catalog beside them (catalog.ts), and the logs of the cities whose public
// data the host collects (city-log.ts).
//
// Two things reach across people: a record may list another person's record
// in `prev`, and a query may ask for a type across everyone (specs/query.md).
// One person's store answers what is asked of that person; the catalog
// answers what is asked across people, and says which stores to open when
// something must be read from them (a body, a blob's references). A city's
// public data is answered from the city's log, which holds its originals,
// bodies too (zumind 0148). Nothing on a request path goes through every
// store; only filling the catalog does.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Cid, decodeHeader, type Header, isDid, type Lookup } from "@pol/zu";
import { Catalog, type CatalogFilter } from "./catalog.ts";
import { CityLog } from "./city-log.ts";
import { PersonStore, personDir, type StoreWatch } from "./person.ts";

export class Storage {
  readonly root: string;
  readonly catalog: Catalog;
  private readonly open = new Map<string, PersonStore>();
  /** The open logs of cities, by the city's DID. */
  private readonly logs = new Map<string, CityLog>();
  /** What every person store tells of what it keeps and discards: the catalog and the open cities' logs, in the same step. */
  private readonly watch: StoreWatch = {
    headerKept: (store, cid, bytes, header) => {
      this.catalog.add(cid, bytes, header);
      for (const log of this.logs.values()) log.headerKept(store, cid, bytes, header);
    },
    bodyKept: (store, body, bytes, blobs) => {
      this.catalog.bodyKept(store.did, body, blobs);
      for (const log of this.logs.values()) log.bodyKept(store.did, body, bytes);
    },
    bodiesDiscarded: (_store, records) => {
      for (const log of this.logs.values()) log.discarded(records);
    },
  };

  constructor(root: string) {
    this.root = root;
    this.catalog = new Catalog(join(root, "catalog.sqlite"));
    if (!this.catalog.whole) this.fill();
  }

  /**
   * Opens the log of a city, `<root>/cities/<DID>/log.sqlite`, collecting from
   * now on the records written to it in these classes ("ev"). A log that is
   * new, or kept another list of classes, is filled from the catalog first.
   */
  openCityLog(did: string, classes: readonly string[]): CityLog {
    if (!isDid(did)) throw new Error(`${did} is not a DID`);
    if (this.logs.has(did)) throw new Error(`the log of ${did} is open already`);
    const log = new CityLog(join(this.root, "cities", did, "log.sqlite"), did, classes, this);
    this.logs.set(did, log);
    return log;
  }

  /** Closes the log of a city; records written to it are no longer collected until it is opened again. */
  closeCityLog(did: string): void {
    this.logs.get(did)?.close();
    this.logs.delete(did);
  }

  /** The open log of a city. */
  cityLog(did: string): CityLog | undefined {
    return this.logs.get(did);
  }

  /** The log that answers a question across people: one written to a city whose log is open, of a type or class it collects. */
  logFor(filter: { to?: string; type?: string }): CityLog | undefined {
    if (filter.to === undefined || filter.type === undefined) return undefined;
    const log = this.logs.get(filter.to);
    return log?.covers(filter.type) ? log : undefined;
  }

  /** Puts every header and body of every person store into a catalog that started empty. */
  private fill(): void {
    const catalog = this.catalog;
    catalog.batch(() => {
      for (const did of this.dids()) {
        const store = this.person(did);
        for (const { cid, bytes, header } of store.headers()) catalog.add(cid, bytes, header);
        catalog.holdBlobs(did, store.referredBlobs());
      }
    });
  }

  /** The store of a person, created on first write. */
  person(did: string): PersonStore {
    let store = this.open.get(did);
    if (!store) {
      store = new PersonStore(this.root, did, this.watch);
      this.open.set(did, store);
    }
    return store;
  }

  /** The store of a person, if the host holds anything of theirs. */
  existing(did: string): PersonStore | undefined {
    if (this.open.has(did)) return this.open.get(did);
    return existsSync(personDir(this.root, did)) ? this.person(did) : undefined;
  }

  /** Every person the host holds records of. */
  dids(): string[] {
    const actors = join(this.root, "actors");
    if (!existsSync(actors)) return [];
    const out: string[] = [];
    for (const prefix of readdirSync(actors)) {
      for (const did of readdirSync(join(actors, prefix))) if (isDid(did)) out.push(did);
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
    for (const log of this.logs.values()) log.close();
    this.logs.clear();
    for (const store of this.open.values()) store.close();
    this.open.clear();
    this.catalog.close();
  }
}
