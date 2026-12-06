import { seedMetrics } from "../metrics/catalog.ts";
import type { Db } from "./engine.ts";
import schemaSql from "./schema.sql?raw";

export const SCHEMA_SQL: string = schemaSql;

export function pragmas(db: Db): void {
  db.exec("PRAGMA foreign_keys = ON");
}

export function createSchema(db: Db): void {
  db.exec(SCHEMA_SQL);
  pragmas(db);
}

export function initDb(db: Db): void {
  createSchema(db);
  seedMetrics(db);
}
