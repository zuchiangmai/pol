import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const LEASE_MS = 120_000;

interface StaleLease {
  readonly name: string;
  readonly owner: string;
  readonly createdAt: number;
}

export class SandboxLeases {
  private readonly db: DatabaseSync;
  private readonly city: string;
  private readonly owner = randomUUID();
  private readonly now: () => number;

  constructor(db: DatabaseSync, city: string, now: () => number = Date.now) {
    this.db = db;
    this.city = city;
    this.now = now;
    db.exec(`create table if not exists agent_sandbox_leases (
    name text primary key, city text not null, owner text not null,
    created_at integer not null, expires_at integer not null, retired integer not null default 0
  );
  create index if not exists agent_sandbox_due on agent_sandbox_leases(city, expires_at);`);
  }

  begin(name: string): void {
    const at = this.now();
    this.db
      .prepare("insert into agent_sandbox_leases(name,city,owner,created_at,expires_at) values(?,?,?,?,?)")
      .run(name, this.city, this.owner, at, at + LEASE_MS);
  }

  renew(): void {
    if (!this.db.isOpen) return;
    this.db
      .prepare("update agent_sandbox_leases set expires_at=? where city=? and owner=? and retired=0")
      .run(this.now() + LEASE_MS, this.city, this.owner);
  }

  retire(name: string): void {
    if (!this.db.isOpen) return;
    this.db
      .prepare("update agent_sandbox_leases set retired=1,expires_at=? where city=? and owner=? and name=?")
      .run(this.now() + LEASE_MS, this.city, this.owner, name);
  }

  forget(name: string): void {
    if (!this.db.isOpen) return;
    this.db.prepare("delete from agent_sandbox_leases where city=? and owner=? and name=?").run(this.city, this.owner, name);
  }

  expired(): StaleLease[] {
    if (!this.db.isOpen) return [];
    return this.db
      .prepare("select name,owner,created_at from agent_sandbox_leases where city=? and expires_at<=? order by expires_at limit 32")
      .all(this.city, this.now())
      .map((row) => ({ name: String(row.name), owner: String(row.owner), createdAt: Number(row.created_at) }));
  }

  claim(row: StaleLease): boolean {
    if (!this.db.isOpen) return false;
    const at = this.now();
    const result = this.db
      .prepare(`update agent_sandbox_leases set retired=1,owner=?,expires_at=?
    where name=? and city=? and owner=? and created_at=? and expires_at<=?`)
      .run(this.owner, at + LEASE_MS, row.name, this.city, row.owner, row.createdAt, at);
    return result.changes === 1;
  }
}
