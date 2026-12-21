import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type ClassifiedRecordAccess,
  canReadRecordAccess,
  isArchivePrivateCapableType,
  type RecordAccessInput,
  ref,
  resolveRecordAccess,
} from "@pol/app-kit/kinds";
import type { Storage } from "@pol/host";
import { asObject, SvcFailure } from "@pol/svc-kit";
import { Cid, DRISL, decode, RAW, resolvePath, toHex } from "@pol/zu";

export type RecordScopeInput = RecordAccessInput;
export type ClassifiedRecordScope = ClassifiedRecordAccess;

interface RecordScopeReadOptions {
  readonly city?: string;
  readonly isCoordinator?: (did: string) => boolean;
}

function splitRef(raw: string): readonly [string, string] | undefined {
  const sep = raw.indexOf("~");
  if (sep <= 0 || sep === raw.length - 1) return undefined;
  return [raw.slice(0, sep), raw.slice(sep + 1)];
}

function isSharedArchiveChannel(storage: Storage, city: string | undefined, chanRef: string): boolean {
  const parts = splitRef(chanRef.trim());
  if (!parts) return false;
  const [chanBy, chanKey] = parts;
  const chanStore = storage.existing(chanBy);
  if (!chanStore) return false;

  const eventTop = resolvePath(chanStore.atPath("ev/event", chanKey), storage.lookup).current[0];
  if (eventTop && eventTop.header.body !== null && (!city || eventTop.header.to === undefined || eventTop.header.to === city)) {
    return true;
  }

  const channelTop = resolvePath(chanStore.atPath("arc/channel", chanKey), storage.lookup).current[0];
  if (channelTop && channelTop.header.body !== null && (!city || channelTop.header.to === undefined || channelTop.header.to === city)) {
    const bytes = chanStore.getBody(channelTop.header.body);
    if (!bytes) return false;
    try {
      const body = asObject(decode(bytes));
      if (!body) return false;
      if (body.set === true) return true;
      if (city && (chanBy === city || body.owner === city)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function isArchiveInSharedChannel(
  storage: Storage,
  city: string | undefined,
  by: string | undefined,
  key: string | undefined,
  body: Record<string, unknown> | undefined,
): boolean {
  const cleanBy = by?.trim();
  const cleanCity = city?.trim();
  if (cleanCity && cleanBy === cleanCity) return true;
  if (typeof body?.event === "string" && body.event.trim() !== "") return true;
  if (!cleanBy || !key?.trim()) return false;

  const store = storage.existing(cleanBy);
  if (!store) return false;

  const targets = new Set<string>([ref(cleanBy, key.trim())]);
  if (typeof body?.deck === "string" && body.deck.trim() !== "") {
    targets.add(body.deck.trim());
  }

  const rows = store.select({
    type: "arc/connect",
    ...(cleanCity ? { to: cleanCity } : {}),
    includePrivate: false,
  });
  const keys = new Set<string>();
  for (const row of rows) {
    if (cleanCity && row.header.to !== undefined && row.header.to !== cleanCity) continue;
    keys.add(row.header.key);
  }
  if (keys.size === 0) return false;

  const connections: Array<{ readonly chan: string; readonly off: boolean; readonly at: number; readonly cid: string }> = [];
  for (const connKey of keys) {
    const top = resolvePath(store.atPath("arc/connect", connKey), storage.lookup).current[0];
    if (!top || top.header.body === null) continue;
    if (cleanCity && top.header.to !== undefined && top.header.to !== cleanCity) continue;
    const bytes = store.getBody(top.header.body);
    if (!bytes) continue;
    try {
      const decoded = asObject(decode(bytes));
      const to = typeof decoded?.to === "string" ? decoded.to.trim() : "";
      const chan = typeof decoded?.chan === "string" ? decoded.chan.trim() : "";
      if (!chan || !targets.has(to)) continue;
      connections.push({
        chan,
        off: decoded?.off === true,
        at: Number(top.header.at),
        cid: top.cid.toString(),
      });
    } catch {}
  }

  connections.sort((a, b) => a.at - b.at || a.cid.localeCompare(b.cid));
  const active = new Map<string, boolean>();
  for (const conn of connections) {
    active.set(conn.chan, !conn.off);
  }

  for (const [chan, isActive] of active) {
    if (isActive && isSharedArchiveChannel(storage, cleanCity, chan)) return true;
  }
  return false;
}

export function classifyRecordScope(record: RecordScopeInput): ClassifiedRecordScope {
  return resolveRecordAccess(record);
}

export function classifyStoredRecordScope(storage: Storage, record: RecordScopeInput): ClassifiedRecordScope {
  const needsChannelCheck =
    record.inSharedChannel === undefined &&
    isArchivePrivateCapableType(record.type) &&
    (record.body?.private === true || record.body?.visibility === "private");
  const inSharedChannel = needsChannelCheck
    ? isArchiveInSharedChannel(storage, record.city, record.by, record.key, record.body)
    : record.inSharedChannel;
  return resolveRecordAccess({
    ...record,
    ...(inSharedChannel !== undefined ? { inSharedChannel } : {}),
  });
}

export function canReadRecordScope(
  scope: ClassifiedRecordScope,
  reader: string | undefined,
  isCoordinator?: (did: string) => boolean,
): boolean {
  return canReadRecordAccess(scope, reader, isCoordinator);
}

function blobPath(root: string, cid: Cid) {
  return join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
}

export function blobSize(root: string, cid: Cid) {
  const file = statSync(blobPath(root, cid), { throwIfNoEntry: false });
  return file?.isFile() ? file.size : undefined;
}

export function hasStoredBlob(storage: Storage, raw: string, expected?: number) {
  try {
    const cid = Cid.parse(raw);
    if (cid.codec === DRISL) return !!readStoredBlob(storage, cid);
    const size = blobSize(storage.root, cid);
    return !!size && (expected === undefined || size === expected);
  } catch {
    return false;
  }
}

export function readStoredBlob(storage: Storage, raw: string | Cid | undefined): Uint8Array | undefined {
  if (!raw) return undefined;
  try {
    const cid = typeof raw === "string" ? Cid.parse(raw.trim()) : raw;
    const bytes = cid.codec === DRISL ? storage.block(cid) : readFileSync(blobPath(storage.root, cid));
    return bytes && cid.matches(bytes) ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export function blobAccess(storage: Storage, cid: Cid, reader: string | undefined, opts?: RecordScopeReadOptions) {
  let readable = false;
  let referred = false;
  for (const holder of storage.blobHolders(cid)) {
    for (const refEntry of holder.referring(cid)) {
      const top = resolvePath(holder.atPath(refEntry.type, refEntry.key), storage.lookup).current[0];
      if (!top?.cid.equals(refEntry.cid) || top.header.body === null) continue;
      referred = true;
      const bytes = holder.getBody(top.header.body);
      if (!bytes) continue;
      let body: Record<string, unknown> | undefined;
      try {
        body = asObject(decode(bytes));
      } catch {
        continue;
      }
      const recordCity = opts?.city ?? top.header.to;
      const scope = classifyStoredRecordScope(storage, {
        by: holder.did,
        type: top.header.type,
        key: refEntry.key,
        ...(recordCity ? { city: recordCity } : {}),
        ...(body ? { body } : {}),
      });
      if (scope.readers === "public") return "public";
      if (canReadRecordScope(scope, reader, opts?.isCoordinator)) readable = true;
    }
  }
  return readable ? "personal" : referred ? "denied" : "unlinked";
}

export function readHostBlob(storage: Storage, rawCid: string, reader: string | undefined, opts?: RecordScopeReadOptions) {
  let cid: Cid;
  try {
    cid = Cid.parse(rawCid.trim());
  } catch {
    throw new SvcFailure("bad", `invalid blob cid: ${rawCid}`);
  }
  const access = blobAccess(storage, cid, reader, opts);
  if (access === "denied" || (!reader && access !== "public")) throw new SvcFailure("deny", "This attachment requires a public record.");
  const bytes = readStoredBlob(storage, cid);
  return bytes && { bytes, isPublic: access === "public" };
}

export function putStorageAgentBlob(root: string, bytes: Uint8Array, at: number): Cid {
  const cid = Cid.of(RAW, bytes);
  const target = blobPath(root, cid);
  if (!existsSync(target)) {
    const tmpDir = join(root, "blobs", "tmp");
    mkdirSync(tmpDir, { recursive: true });
    const tmp = join(tmpDir, randomBytes(16).toString("hex"));
    writeFileSync(tmp, bytes, { flag: "wx" });
    mkdirSync(dirname(target), { recursive: true });
    chmodSync(tmp, 0o444);
    renameSync(tmp, target);
  }
  const markDir = join(root, "agent");
  mkdirSync(markDir, { recursive: true });
  writeFileSync(join(markDir, cid.toString()), String(at));
  return cid;
}
