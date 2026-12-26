import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SvcFailure } from "@pol/svc-kit";
import type { Submit } from "./contract.ts";
import { bad, CHUNK, type Material, parsePart } from "./material.ts";

const HOUR = 3_600_000;
const RETENTION = 14 * 24 * HOUR;
const GiB = 1024 * 1024 * 1024;
const hash = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
export function keyOf(event: string, id: string) {
  if (!/^[0-9a-f]{32}$/.test(id)) bad();
  return `guest-${hash(`${event}\0${id}`)}`;
}

type Entry = { metadata: string; digest: string; size: number; received: number; decision: number | null };

export class InboxStore {
  private readonly db: DatabaseSync;
  constructor(root: string, city: string) {
    const dir = join(root, "eventinbox");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, `${hash(city)}.sqlite`));
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS entries(
        key TEXT PRIMARY KEY, event TEXT NOT NULL, id TEXT NOT NULL,
        metadata TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL,
        received INTEGER NOT NULL, at INTEGER NOT NULL, expires INTEGER NOT NULL, decision INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS by_event ON entries(event,decision);
      CREATE INDEX IF NOT EXISTS expired ON entries(expires);
      CREATE TABLE IF NOT EXISTS parts(
        key TEXT NOT NULL REFERENCES entries(key) ON DELETE CASCADE,
        offset INTEGER NOT NULL, digest TEXT NOT NULL, bytes BLOB, PRIMARY KEY(key,offset)
      ) STRICT;`);
  }
  close() {
    this.db.close();
  }
  sweep(now: number, reviewing: string) {
    this.db.prepare("DELETE FROM entries WHERE expires<=? AND key<>?").run(now, reviewing);
  }
  private transact<T>(write: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private checkSpace(event: string, incoming: number, metadata?: string) {
    const added = metadata === undefined ? 0 : 1;
    const extra = metadata === undefined ? 0 : Buffer.byteLength(metadata);
    const usage = this.db
      .prepare(`
      SELECT count(*) n,total(received) used,total(length(cast(metadata as blob))) meta,
        count(*) FILTER(WHERE event=?) localN,total(received) FILTER(WHERE event=?) localUsed,
        total(length(cast(metadata as blob))) FILTER(WHERE event=?) localMeta
      FROM entries WHERE decision IS NULL`)
      .get(event, event, event);
    if (
      !usage ||
      Number(usage.localN) + added > 256 ||
      Number(usage.localUsed) + incoming > GiB ||
      Number(usage.localMeta) + extra > CHUNK ||
      Number(usage.n) + added > 1024 ||
      Number(usage.used) + incoming > 4 * GiB ||
      Number(usage.meta) + extra > 8 * CHUNK
    )
      throw new SvcFailure("full", "The guest inbox is full.");
  }
  private entry(key: string) {
    return this.db.prepare("SELECT metadata,digest,size,received,decision FROM entries WHERE key=?").get(key) as Entry | undefined;
  }
  submit(input: Submit, key: string, now: number, alreadyPublished: boolean) {
    const { event, id } = input;
    const { item, offset, bytes } = parsePart(input);
    const { size } = item;
    const metadata = JSON.stringify(item);
    const digest = hash(metadata);
    const next = offset + (bytes?.length ?? 0);
    return this.transact(() => {
      const prior = this.entry(key);
      if (!prior) {
        if (offset !== 0 || alreadyPublished) bad();
        this.checkSpace(event, bytes?.length ?? 0, metadata);
        this.db
          .prepare("INSERT INTO entries(key,event,id,metadata,digest,size,received,at,expires) VALUES(?,?,?,?,?,?,0,?,?)")
          .run(key, event, id, metadata, digest, size, now, now + RETENTION);
      } else {
        if (prior.digest !== digest || offset > prior.received) bad();
        if (offset < prior.received) {
          const previous = this.db.prepare("SELECT digest FROM parts WHERE key=? AND offset=?").get(key, offset);
          if (!bytes || previous?.digest !== hash(bytes)) bad();
          return { id, next };
        }
        if (!bytes) return { id, next };
        this.checkSpace(event, bytes.length);
      }
      if (bytes) {
        if (Number(this.db.prepare("SELECT count(*) n FROM parts WHERE key=?").get(key)?.n) >= 128) bad();
        this.db.prepare("INSERT INTO parts(key,offset,digest,bytes) VALUES(?,?,?,?)").run(key, offset, hash(bytes), bytes);
        this.db
          .prepare("UPDATE entries SET received=?,at=?,expires=? WHERE key=?")
          .run(next, now, now + (next === size ? RETENTION : HOUR), key);
      }
      return { id, next };
    });
  }
  list(event: string) {
    const rows = this.db
      .prepare("SELECT id,metadata,at FROM entries WHERE event=? AND decision IS NULL AND received=size ORDER BY at,key")
      .all(event);
    return rows.map((r) => {
      const item: Material = JSON.parse(String(r.metadata));
      const summary = "mime" in item ? { kind: item.kind, size: item.size, title: item.title, mime: item.mime, name: item.name } : item;
      return { id: String(r.id), at: Number(r.at), ...summary };
    });
  }
  complete(key: string) {
    const row = this.entry(key);
    if (!row || row.received !== row.size) throw new SvcFailure("none");
    return row;
  }
  read(key: string, offset: number) {
    const entry = this.complete(key);
    if (entry.decision !== null || offset >= entry.size) throw new SvcFailure("none");
    const bytes = new Uint8Array(Math.min(CHUNK, entry.size - offset));
    for (const row of this.db
      .prepare("SELECT offset,bytes FROM parts WHERE key=? AND offset<? AND offset+length(bytes)>? ORDER BY offset")
      .iterate(key, offset + bytes.length, offset)) {
      const part = row.bytes as Uint8Array;
      const at = Number(row.offset) - offset;
      bytes.set(part.subarray(Math.max(-at, 0), bytes.length - at), Math.max(at, 0));
    }
    return bytes;
  }
  file(key: string, size: number) {
    const bytes = new Uint8Array(size);
    for (const part of this.db.prepare("SELECT offset,bytes FROM parts WHERE key=? ORDER BY offset").iterate(key)) {
      bytes.set(part.bytes as Uint8Array, Number(part.offset));
    }
    return bytes;
  }
  finish(key: string, approve: boolean, now: number) {
    this.transact(() => {
      this.db.prepare("UPDATE entries SET decision=?,metadata='',expires=? WHERE key=?").run(Number(approve), now + RETENTION, key);
      this.db.prepare("UPDATE parts SET bytes=NULL WHERE key=?").run(key);
    });
  }
}
