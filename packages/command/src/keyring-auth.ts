import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { decodeHeld } from "@pol/contract/identity";
import { Cid, decode } from "@pol/zu";
import { resolveConfigDataDir } from "./config-store.ts";
import type { ScopedPass } from "./pass.ts";

export interface KeyringIdentity {
  readonly did: string;
  readonly secret: Uint8Array;
  readonly cap?: Cid;
}

export function identityFromScopedPass(pass: ScopedPass | undefined): KeyringIdentity | undefined {
  if (!pass?.holderDid || !pass.holderSecret || !pass.capCid) return undefined;
  return {
    did: pass.holderDid,
    secret: pass.holderSecret,
    cap: Cid.parse(pass.capCid),
  };
}

function asBytes(val: unknown): Uint8Array | undefined {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return undefined;
}

/** Loads the active unlocked identity from the local CLI SQLite keyring read-only. */
export async function loadDefaultKeyringIdentity(dir?: string): Promise<KeyringIdentity | undefined> {
  let dataDir: string;
  try {
    dataDir = resolveConfigDataDir(dir);
  } catch {
    return undefined;
  }
  const dbPath = join(dataDir, "keys-pol-keys.sqlite");
  if (!existsSync(dbPath)) return undefined;
  const dirStat = lstatSync(dataDir, { throwIfNoEntry: false });
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return undefined;
  const dbStat = lstatSync(dbPath, { throwIfNoEntry: false });
  if (!dbStat || dbStat.isSymbolicLink() || !dbStat.isFile()) return undefined;
  const { DatabaseSync } = await import("node:sqlite");
  let db: InstanceType<typeof DatabaseSync> | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const stmt = db.prepare("select v from kv where k = ?");
    const currentRow = stmt.get("current") as { v?: unknown } | undefined;
    const currentRaw = asBytes(currentRow?.v);
    if (!currentRaw) return undefined;
    const currentDid = decode(currentRaw);
    if (typeof currentDid !== "string" || currentDid === "") return undefined;
    const heldRow = stmt.get(`account:${currentDid}`) as { v?: unknown } | undefined;
    const heldRaw = asBytes(heldRow?.v);
    if (!heldRaw) return undefined;
    const held = decodeHeld(heldRaw);
    if (!held || !(held.secret instanceof Uint8Array) || held.secret.byteLength === 0) return undefined;
    return { did: held.did, secret: new Uint8Array(held.secret) };
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}
