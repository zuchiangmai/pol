import { realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach } from "vitest";
import { DemosConnection } from "../src/connection.ts";

const sessions = new Map<string, { native: DatabaseSync; owned: DemosConnection }>();
beforeEach(() => {
  const execute = DatabaseSync.prototype.exec;
  const start = DemosConnection.prototype.exec;
  let current: DemosConnection | undefined;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql) {
    if (current && sql.startsWith("PRAGMA journal_mode = WAL;")) {
      const path = this.location();
      if (path) sessions.set(realpathSync(path), { native: this, owned: current });
    }
    return execute.call(this, sql);
  };
  DemosConnection.prototype.exec = function (this: DemosConnection, sql) {
    current = this;
    try {
      return start.call(this, sql);
    } finally {
      current = undefined;
    }
  };
  return () => {
    DatabaseSync.prototype.exec = execute;
    DemosConnection.prototype.exec = start;
  };
});
afterEach(() => sessions.clear());
function connection(engine: { dataDir: string }) {
  const session = sessions.get(realpathSync(join(engine.dataDir, "demos.sqlite")));
  if (!session) throw new Error("Missing isolated Demos test connection");
  return session;
}
export const dbFor = (engine: { dataDir: string }) => connection(engine).native;
export const ownedFor = (engine: { dataDir: string }) => connection(engine).owned;
