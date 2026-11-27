// How much each asker has used a service in the current window, kept on disk
// so that a quota holds across a restart of the host: one small SQLite file a
// service, `<root>/svc-usage/<city>/<service>.sqlite`, `root` being the
// records row's data folder. Each use is one row written; a window that has
// passed is dropped as the next begins.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/** Counters of one service's allowances, by allowance, window and asker. */
export class UsageBook {
  private readonly db: DatabaseSync;
  private readonly select: StatementSync;
  private readonly upsert: StatementSync;
  private readonly drop: StatementSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("pragma journal_mode = wal; pragma synchronous = normal;");
    this.db.exec(
      "create table if not exists used (name text not null, win integer not null, who text not null, n integer not null, primary key (name, who))",
    );
    this.select = this.db.prepare("select who, n from used where name = ? and win = ?");
    this.upsert = this.db.prepare(
      "insert into used (name, win, who, n) values (?, ?, ?, ?) on conflict (name, who) do update set win = excluded.win, n = excluded.n",
    );
    this.drop = this.db.prepare("delete from used where name = ? and win <> ?");
  }

  /** The uses counted for the allowance `name` in `window`. */
  load(name: string, window: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const row of this.select.all(name, window)) out.set(String(row.who), Number(row.n));
    return out;
  }

  /** Writes the counts of these askers in `window`, together. */
  write(name: string, window: number, counts: readonly (readonly [who: string, n: number])[]): void {
    this.db.exec("begin");
    try {
      for (const [who, n] of counts) this.upsert.run(name, window, who, n);
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  /** Drops what the allowance `name` counted in any window but `window`. */
  begin(name: string, window: number): void {
    this.drop.run(name, window);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

/** The usage book of one service of one city in the host's data folder. */
export function usageBook(root: string, city: string, service: string): UsageBook {
  const dir = join(root, "svc-usage", city.replace(/[^A-Za-z0-9._-]/g, "_"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return new UsageBook(join(dir, `${service.replace(/[^A-Za-z0-9._-]/g, "_")}.sqlite`));
}
