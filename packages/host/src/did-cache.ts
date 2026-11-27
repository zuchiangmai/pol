// What the host's DID resolver (zu did.ts) read, kept in a SQLite file of its
// own next to the handle table (did-cache.sqlite), so that a host started again
// does not ask the directory for every signer at once, and a directory that
// cannot be reached does not stop deliveries and signed calls of people it has
// read before (ResolverOptions.maxStaleMs). Nothing here is the truth: the file
// can be deleted at any time and is read again from the directory.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DidStore, KeptDid } from "@pol/zu";

/** The file's name in the host's data folder. */
export const DID_CACHE_FILE = "did-cache.sqlite";
/** Resolutions not read again for this long are dropped when the file opens. */
const DROP_AFTER_MS = 30 * 24 * 60 * 60_000;

export class SqliteDidStore implements DidStore {
  private readonly db: DatabaseSync;

  constructor(root: string, now: () => number = Date.now) {
    mkdirSync(root, { recursive: true });
    this.db = new DatabaseSync(join(root, DID_CACHE_FILE));
    // A cache: a write lost to a crash is read again from the directory.
    this.db.exec("pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 5000");
    this.db.exec("create table if not exists dids (did text primary key, fetched_at integer not null, kept text not null) strict");
    this.db.prepare("delete from dids where fetched_at < ?").run(now() - DROP_AFTER_MS);
  }

  async get(did: string): Promise<unknown> {
    const row = this.db.prepare("select kept from dids where did = ?").get(did) as { kept?: unknown } | undefined;
    if (typeof row?.kept !== "string") return undefined;
    try {
      return JSON.parse(row.kept);
    } catch {
      return undefined;
    }
  }

  async put(kept: KeptDid): Promise<void> {
    this.db
      .prepare(
        "insert into dids (did, fetched_at, kept) values (?, ?, ?) on conflict (did) do update set fetched_at = excluded.fetched_at, kept = excluded.kept",
      )
      .run(kept.did, Math.round(kept.fetchedAt), JSON.stringify(kept));
  }

  async delete(did: string): Promise<void> {
    this.db.prepare("delete from dids where did = ?").run(did);
  }

  close(): void {
    this.db.close();
  }
}
