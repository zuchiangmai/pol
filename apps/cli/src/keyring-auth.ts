import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { resolveConfigDataDir } from "@pol/command/config-store";
import { decodeHeld } from "@pol/contract/identity";
import { decode } from "@pol/zu";

export interface KeyringIdentity {
  readonly did: string;
  readonly secret: Uint8Array;
}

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
  const { openNodeKeyringKv } = await import("@pol/device/node-storage");
  let kv: ReturnType<typeof openNodeKeyringKv> | undefined;
  try {
    kv = openNodeKeyringKv(dbPath);
    const currentRaw = await kv.get("current");
    if (!currentRaw) return undefined;
    const currentDid = decode(currentRaw);
    if (typeof currentDid !== "string" || currentDid === "") return undefined;
    const heldRaw = await kv.get(`account:${currentDid}`);
    if (!heldRaw) return undefined;
    const held = decodeHeld(heldRaw);
    if (!held || !(held.secret instanceof Uint8Array) || held.secret.byteLength === 0) return undefined;
    return { did: held.did, secret: new Uint8Array(held.secret) };
  } catch {
    return undefined;
  } finally {
    try {
      kv?.close();
    } catch {}
  }
}
