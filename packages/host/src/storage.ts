// All the person stores of a host, under one root folder.
//
// Two things reach across people: a record may list another person's record
// in `prev`, and a query may ask for a type across everyone (specs/query.md).
// zumind 0098 leaves open whether a shared index of the whole city answers
// these. Until that is designed, they are answered by going through every
// person's store; `lookup` and `stores` are the only places that do it, so an
// index can replace them later without touching delivery or queries.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Cid, type Header, isDid, type Lookup } from "@pol/zu";
import { PersonStore, personDir } from "./person.ts";

export class Storage {
  readonly root: string;
  private readonly open = new Map<string, PersonStore>();

  constructor(root: string) {
    this.root = root;
  }

  /** The store of a person, created on first write. */
  person(did: string): PersonStore {
    let store = this.open.get(did);
    if (!store) {
      store = new PersonStore(this.root, did);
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

  stores(): PersonStore[] {
    return this.dids().map((did) => this.person(did));
  }

  /** A held record of anyone, by the string form of its CID. */
  readonly lookup: Lookup = (id: string) => {
    let cid: Cid;
    try {
      cid = Cid.parse(id);
    } catch {
      return undefined;
    }
    for (const store of this.stores()) {
      const h = store.get(cid);
      if (h) return h;
    }
    return undefined;
  };

  /** The `at` of a held record, for the rule that a record comes after those it follows. */
  readonly atOf = (cid: Cid): number | bigint | undefined => this.lookup(cid.toString())?.at;

  find(cid: Cid): { store: PersonStore; header: Header } | undefined {
    for (const store of this.stores()) {
      const header = store.get(cid);
      if (header) return { store, header };
    }
    return undefined;
  }

  /** The bytes of a held DRISL block by its CID: a record's header as it was signed, or a body some record still keeps. */
  block(cid: Cid): Uint8Array | undefined {
    for (const store of this.stores()) {
      const bytes = store.headerBytes(cid) ?? store.getBody(cid);
      if (bytes) return bytes;
    }
    return undefined;
  }

  close(): void {
    for (const store of this.open.values()) store.close();
    this.open.clear();
  }
}
