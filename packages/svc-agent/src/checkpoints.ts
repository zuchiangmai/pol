import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asArray, asObject } from "@pol/svc-kit";
import { extractArchiveCidRefs } from "./workspace-transfer.ts";

export interface CheckpointRecord {
  readonly seq: number;
  readonly label: string;
  readonly createdAt: number;
  readonly bytes: number;
  readonly sha256: string;
}

export const DEFAULT_CHECKPOINT_KEEP_COUNT = 6;

export interface CheckpointStore {
  verified?(city: string, ownerDid: string, jobId: string, seq: number): boolean;
  save(city: string, ownerDid: string, jobId: string, label: string, bytes: Uint8Array, now?: number): CheckpointRecord;
  load(city: string, ownerDid: string, jobId: string, seq: number): Uint8Array | undefined;
  list(city: string, ownerDid: string, jobId: string): readonly CheckpointRecord[];
  prune(
    city: string,
    ownerDid: string,
    jobId: string,
    keepCount?: number,
    protectedSeq?: number,
    references?: ReadonlyMap<number, number>,
  ): readonly CheckpointRecord[];
  deleteJob(city: string, ownerDid: string, jobId: string): void;
}

function selectKeptCheckpoints(
  existing: readonly CheckpointRecord[],
  keepCount = DEFAULT_CHECKPOINT_KEEP_COUNT,
  protectedSeq?: number,
  references?: ReadonlyMap<number, number>,
): CheckpointRecord[] {
  const cap = Math.max(1, Math.trunc(keepCount));
  const sorted = [...existing].sort((a, b) => a.seq - b.seq);
  if (sorted.length <= cap) return sorted;
  const keptSeqs = new Set<number>();
  const newest = sorted[sorted.length - 1];
  if (newest) keptSeqs.add(newest.seq);
  if (protectedSeq !== undefined && sorted.some((r) => r.seq === protectedSeq)) {
    keptSeqs.add(protectedSeq);
  }
  for (const seq of keptSeqs) {
    const ref = references?.get(seq);
    if (ref !== undefined) keptSeqs.add(ref);
  }
  for (let i = sorted.length - 1; i >= 0 && keptSeqs.size < cap; i--) {
    const item = sorted[i];
    if (!item || keptSeqs.has(item.seq)) continue;
    const ref = references?.get(item.seq);
    if (ref !== undefined && !keptSeqs.has(ref)) {
      if (keptSeqs.size + 2 > cap) continue;
      keptSeqs.add(ref);
    }
    keptSeqs.add(item.seq);
  }
  return sorted.filter((r) => keptSeqs.has(r.seq));
}

function safeSegment(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    throw new Error(`invalid checkpoint ${fieldName}`);
  }
  const cleaned = trimmed.replace(/[^A-Za-z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error(`invalid checkpoint ${fieldName}`);
  }
  return cleaned;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseCheckpointRecord(raw: unknown): CheckpointRecord | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  const seq = obj.seq;
  const label = obj.label;
  const createdAt = obj.createdAt;
  const bytes = obj.bytes;
  const sha256 = obj.sha256;
  if (
    typeof seq !== "number" ||
    !Number.isInteger(seq) ||
    seq < 1 ||
    typeof label !== "string" ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes < 0 ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/i.test(sha256)
  ) {
    return undefined;
  }
  return {
    seq,
    label,
    createdAt: Math.trunc(createdAt),
    bytes,
    sha256: sha256.toLowerCase(),
  };
}

export class LocalDiskCheckpointStore implements CheckpointStore {
  private readonly baseDir: string;
  private readonly verifiedFiles = new Map<string, string>();

  private fingerprint(path: string, entry: CheckpointRecord): string | undefined {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
    return stat && stat.size === BigInt(entry.bytes) ? `${stat.ino}/${stat.ctimeNs}/${entry.sha256}` : undefined;
  }

  private remember(path: string, entry: CheckpointRecord): void {
    const key = this.fingerprint(path, entry);
    if (!key) return;
    if (this.verifiedFiles.size >= 512) this.verifiedFiles.clear();
    this.verifiedFiles.set(path, key);
  }

  verified(city: string, ownerDid: string, jobId: string, seq: number): boolean {
    const dir = this.jobDir(city, ownerDid, jobId);
    const entry = this.readManifest(dir).find((record) => record.seq === seq);
    const path = join(dir, `${seq}.tar.zst`);
    return !!entry && this.verifiedFiles.has(path) && this.verifiedFiles.get(path) === this.fingerprint(path, entry);
  }

  constructor(root: string) {
    this.baseDir = join(root, "agent-checkpoints");
  }

  retainedBlobs(): ReadonlySet<string> {
    const cids = new Set<string>();
    if (!existsSync(this.baseDir)) return cids;
    for (const file of readdirSync(this.baseDir, { recursive: true, withFileTypes: true })) {
      if (!file.isFile() || !/^\d+\.tar\.zst$/.test(file.name)) continue;
      const archive = readFileSync(join(file.parentPath, file.name));
      if (archive.length) for (const cid of extractArchiveCidRefs(archive, true)) cids.add(cid);
    }
    return cids;
  }

  private jobDir(city: string, ownerDid: string, jobId: string): string {
    return join(this.baseDir, safeSegment(city, "city"), safeSegment(ownerDid, "ownerDid"), safeSegment(jobId, "jobId"));
  }

  private readManifest(dir: string): CheckpointRecord[] {
    const manifestPath = join(dir, "manifest.json");
    if (!existsSync(manifestPath)) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      throw new Error(`corrupted checkpoint manifest at ${manifestPath}`);
    }
    const obj = asObject(parsed);
    const items = asArray(obj?.checkpoints) ?? (Array.isArray(parsed) ? parsed : []);
    const out: CheckpointRecord[] = [];
    for (const item of items) {
      const rec = parseCheckpointRecord(item);
      if (rec) out.push(rec);
    }
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  private writeAtomic(targetPath: string, data: Uint8Array | string): void {
    const tmpPath = `${targetPath}.tmp.${randomBytes(8).toString("hex")}`;
    try {
      if (typeof data === "string") {
        writeFileSync(tmpPath, data, { encoding: "utf8", mode: 0o600 });
      } else {
        writeFileSync(tmpPath, data, { mode: 0o600 });
      }
      chmodSync(tmpPath, 0o600);
      renameSync(tmpPath, targetPath);
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
  }

  save(city: string, ownerDid: string, jobId: string, label: string, bytes: Uint8Array, now = Date.now()): CheckpointRecord {
    const dir = this.jobDir(city, ownerDid, jobId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const existing = this.readManifest(dir);
    const prevMax = existing.reduce((max, item) => Math.max(item.seq, max), 0);
    const seq = prevMax + 1;
    const cleanLabel = label.trim() || `Checkpoint ${seq}`;
    const record: CheckpointRecord = {
      seq,
      label: cleanLabel,
      createdAt: Math.trunc(now),
      bytes: bytes.byteLength,
      sha256: sha256Hex(bytes),
    };
    const archivePath = join(dir, `${seq}.tar.zst`);
    if (bytes.byteLength) {
      this.writeAtomic(archivePath, bytes);
      this.remember(archivePath, record);
    }
    const nextManifest = [...existing, record];
    this.writeAtomic(join(dir, "manifest.json"), `${JSON.stringify({ v: 1, checkpoints: nextManifest }, null, 2)}\n`);
    return record;
  }

  load(city: string, ownerDid: string, jobId: string, seq: number): Uint8Array | undefined {
    if (!Number.isInteger(seq) || seq < 1) return undefined;
    const dir = this.jobDir(city, ownerDid, jobId);
    const existing = this.readManifest(dir);
    const entry = existing.find((item) => item.seq === seq);
    if (!entry) return undefined;
    if (entry.bytes === 0 && entry.sha256 === sha256Hex(new Uint8Array())) return new Uint8Array();
    const archivePath = join(dir, `${seq}.tar.zst`);
    if (!existsSync(archivePath)) {
      throw new Error(`checkpoint ${seq} archive is missing on disk`);
    }
    const buf = readFileSync(archivePath);
    if (buf.byteLength !== entry.bytes || sha256Hex(buf) !== entry.sha256) {
      throw new Error(`checkpoint ${seq} SHA-256 integrity check failed`);
    }
    this.remember(archivePath, entry);
    return new Uint8Array(buf);
  }

  list(city: string, ownerDid: string, jobId: string): readonly CheckpointRecord[] {
    const dir = this.jobDir(city, ownerDid, jobId);
    return this.readManifest(dir);
  }

  prune(
    city: string,
    ownerDid: string,
    jobId: string,
    keepCount = DEFAULT_CHECKPOINT_KEEP_COUNT,
    protectedSeq?: number,
    references?: ReadonlyMap<number, number>,
  ): readonly CheckpointRecord[] {
    const dir = this.jobDir(city, ownerDid, jobId);
    if (!existsSync(dir)) return [];
    const existing = this.readManifest(dir);
    const kept = selectKeptCheckpoints(existing, keepCount, protectedSeq, references);
    if (kept.length === existing.length) return existing;
    const keptSet = new Set(kept.map((item) => item.seq));
    this.writeAtomic(join(dir, "manifest.json"), `${JSON.stringify({ v: 1, checkpoints: kept }, null, 2)}\n`);
    for (const rec of existing) {
      if (!keptSet.has(rec.seq)) {
        rmSync(join(dir, `${rec.seq}.tar.zst`), { force: true });
      }
    }
    return kept;
  }

  deleteJob(city: string, ownerDid: string, jobId: string): void {
    const dir = this.jobDir(city, ownerDid, jobId);
    rmSync(dir, { recursive: true, force: true });
  }
}

export class MemoryCheckpointStore implements CheckpointStore {
  private readonly jobs = new Map<string, Array<{ readonly record: CheckpointRecord; readonly bytes: Uint8Array }>>();

  private keyOf(city: string, ownerDid: string, jobId: string): string {
    return `${safeSegment(city, "city")}\u0000${safeSegment(ownerDid, "ownerDid")}\u0000${safeSegment(jobId, "jobId")}`;
  }

  save(city: string, ownerDid: string, jobId: string, label: string, bytes: Uint8Array, now = Date.now()): CheckpointRecord {
    const key = this.keyOf(city, ownerDid, jobId);
    const list = this.jobs.get(key) ?? [];
    const seq = list.reduce((max, item) => Math.max(item.record.seq, max), 0) + 1;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const record: CheckpointRecord = {
      seq,
      label: label.trim() || `Checkpoint ${seq}`,
      createdAt: Math.trunc(now),
      bytes: copy.byteLength,
      sha256: sha256Hex(copy),
    };
    this.jobs.set(key, [...list, { record, bytes: copy }]);
    return record;
  }

  load(city: string, ownerDid: string, jobId: string, seq: number): Uint8Array | undefined {
    const list = this.jobs.get(this.keyOf(city, ownerDid, jobId));
    const hit = list?.find((item) => item.record.seq === seq);
    if (!hit) return undefined;
    if (hit.bytes.byteLength !== hit.record.bytes || sha256Hex(hit.bytes) !== hit.record.sha256) {
      throw new Error(`checkpoint ${seq} SHA-256 integrity check failed`);
    }
    const copy = new Uint8Array(hit.bytes.byteLength);
    copy.set(hit.bytes);
    return copy;
  }

  list(city: string, ownerDid: string, jobId: string): readonly CheckpointRecord[] {
    return (this.jobs.get(this.keyOf(city, ownerDid, jobId)) ?? []).map((item) => item.record);
  }

  prune(
    city: string,
    ownerDid: string,
    jobId: string,
    keepCount = DEFAULT_CHECKPOINT_KEEP_COUNT,
    protectedSeq?: number,
    references?: ReadonlyMap<number, number>,
  ): readonly CheckpointRecord[] {
    const key = this.keyOf(city, ownerDid, jobId);
    const list = this.jobs.get(key) ?? [];
    const kept = selectKeptCheckpoints(
      list.map((item) => item.record),
      keepCount,
      protectedSeq,
      references,
    );
    if (kept.length === list.length) return kept;
    const keptSet = new Set(kept.map((item) => item.seq));
    this.jobs.set(
      key,
      list.filter((item) => keptSet.has(item.record.seq)),
    );
    return kept;
  }

  deleteJob(city: string, ownerDid: string, jobId: string): void {
    this.jobs.delete(this.keyOf(city, ownerDid, jobId));
  }
}
