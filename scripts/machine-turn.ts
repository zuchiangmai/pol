import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

const RETRY_MS = 200;
const WAIT_LIMIT_MS = 5 * 60_000;
const SQLITE_BUSY = 5;

function lock(db: DatabaseSync): boolean {
  try {
    db.exec("BEGIN EXCLUSIVE");
    return true;
  } catch (err) {
    if ((err as { errcode?: number }).errcode === SQLITE_BUSY) return false;
    throw err;
  }
}

export async function inTurn<T>(file: string, name: string, work: () => Promise<T>, waitLimitMs = WAIT_LIMIT_MS): Promise<T> {
  const db = new DatabaseSync(file);
  try {
    const since = performance.now();
    let told = false;
    while (!lock(db)) {
      if (performance.now() - since > waitLimitMs) {
        console.error(`${name}: waited ${Math.round(waitLimitMs / 1000)}s for its turn, starting anyway`);
        break;
      }
      if (!told) console.error(`${name}: waiting, another typecheck or lint is running on this machine`);
      told = true;
      await sleep(RETRY_MS);
    }
    return await work();
  } finally {
    db.close();
  }
}
