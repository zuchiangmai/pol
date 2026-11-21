/* 开库：建表（health-schema.sql 原样）并打开外键。库是一人一文件，所以没有用户表。 */
import { seedMetrics } from "../metrics/catalog.ts";
import type { Db } from "./engine.ts";
import schemaSql from "./schema.sql?raw";

export const SCHEMA_SQL: string = schemaSql;

/** 每个连接都要执行：外键不保存在文件里。 */
export function pragmas(db: Db): void {
  db.exec("PRAGMA foreign_keys = ON");
}

/** 新库：执行 schema。已有表的库不要调用。 */
export function createSchema(db: Db): void {
  db.exec(SCHEMA_SQL);
  pragmas(db);
}

/** 新库的完整开库：schema、外键、指标目录。 */
export function initDb(db: Db): void {
  createSchema(db);
  seedMetrics(db);
}
