import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Storage } from "@pol/host";
import { asObject, SvcFailure } from "@pol/svc-kit";
import { Cid, DRISL, decode, RAW, resolvePath, toHex } from "@pol/zu";

export interface RecordScopeInput {
  readonly by?: string;
  readonly type?: string;
  readonly body?: Record<string, unknown>;
}

export interface ClassifiedRecordScope {
  readonly readers: ReadonlySet<string> | "public";
  readonly label: string;
}

function extractDidStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("did:")) out.push(trimmed);
    }
  }
  return out;
}

function extractSingleDid(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  return trimmed.startsWith("did:") ? [trimmed] : [];
}

export function classifyRecordScope(record: RecordScopeInput): ClassifiedRecordScope {
  const by = typeof record.by === "string" && record.by.trim() !== "" ? record.by.trim() : undefined;
  const type = typeof record.type === "string" && record.type.trim() !== "" ? record.type.trim() : undefined;
  const body = record.body;

  if (type === "me" || type?.startsWith("me/")) {
    return {
      readers: new Set(by ? [by] : []),
      label: `${type} (${by ?? "private"})`,
    };
  }

  if (body?.visibility === "private") {
    return {
      readers: new Set(by ? [by] : []),
      label: `${type ?? "record"} (${by ?? "private"})`,
    };
  }

  const explicitReaders = [
    ...extractDidStrings(body?.readers),
    ...extractDidStrings(body?.recipients),
    ...extractSingleDid(body?.recipient),
  ];
  const memberDids = extractDidStrings(body?.members);
  const isRestrictedVisibility = body?.visibility === "restricted" || body?.visibility === "circle";
  const isRestrictedType = type !== undefined && (type.startsWith("dm/") || type.startsWith("mail/") || type.startsWith("circle/"));

  if (isRestrictedVisibility || isRestrictedType) {
    const toDid = extractSingleDid(body?.to);
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders, ...memberDids, ...toDid]);
    return {
      readers: all,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  if (explicitReaders.length > 0) {
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders]);
    return {
      readers: all,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  return {
    readers: "public",
    label: `${type ?? "record"} (${by ?? "public"})`,
  };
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

export function blobAccess(storage: Storage, cid: Cid, reader: string | undefined) {
  let readable = false;
  let referred = false;
  for (const holder of storage.blobHolders(cid)) {
    for (const ref of holder.referring(cid)) {
      const top = resolvePath(holder.atPath(ref.type, ref.key), storage.lookup).current[0];
      if (!top?.cid.equals(ref.cid) || top.header.body === null) continue;
      referred = true;
      const bytes = holder.getBody(top.header.body);
      if (!bytes) continue;
      let body: Record<string, unknown> | undefined;
      try {
        body = asObject(decode(bytes));
      } catch {
        continue;
      }
      const { readers } = classifyRecordScope({ by: holder.did, type: top.header.type, ...(body ? { body } : {}) });
      if (readers === "public") return "public";
      if (reader && readers.has(reader)) readable = true;
    }
  }
  return readable ? "personal" : referred ? "denied" : "unlinked";
}

export function readHostBlob(storage: Storage, rawCid: string, reader: string | undefined) {
  let cid: Cid;
  try {
    cid = Cid.parse(rawCid.trim());
  } catch {
    throw new SvcFailure("bad", `invalid blob cid: ${rawCid}`);
  }
  const access = blobAccess(storage, cid, reader);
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
