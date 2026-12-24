import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ATTACHMENT_MAX_BYTES } from "@pol/contract/svc/agent";
import { asObject, SvcFailure } from "@pol/svc-kit";

export const UPLOAD_ID_RE = /^upl_[0-9a-f]{32}$/;
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const UPLOAD_MAX_ITEMS_PER_OWNER = 120;
const UPLOAD_MAX_BYTES_PER_OWNER = 128 * 1024 * 1024;
const ORPHAN_TMP_TTL_MS = 60 * 60 * 1000;

interface AgentUploadPutInput {
  readonly owner: string | undefined;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly clientNonce?: string;
  readonly now?: number;
}

export interface AgentUploadPutResult {
  readonly uploadId: string;
  readonly size: number;
  readonly mime: string;
}

interface AgentUploadRecord {
  readonly uploadId: string;
  readonly owner: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly createdAt: number;
  readonly clientNonce?: string;
  readonly bytes: Uint8Array;
}

interface StoredUploadMeta {
  readonly uploadId: string;
  readonly owner: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly createdAt: number;
  readonly clientNonce?: string;
  readonly seq: number;
}

interface AgentUploadStoreOptions {
  readonly maxBytes?: number;
  readonly ttlMs?: number;
  readonly maxItemsPerOwner?: number;
  readonly maxBytesPerOwner?: number;
}

function nonceKeyOf(owner: string, nonce: string): string {
  return `${owner}\0${nonce}`;
}

function writePrivateAtomic(targetPath: string, data: Uint8Array | string): void {
  const tmpPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, data, { mode: 0o600 });
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, targetPath);
}

export class AgentUploadStore {
  private readonly dir: string | undefined;
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly maxItemsPerOwner: number;
  private readonly maxBytesPerOwner: number;
  private readonly byId = new Map<string, StoredUploadMeta>();
  private readonly byNonce = new Map<string, string>();
  private readonly memoryBytes = new Map<string, Uint8Array>();
  private loaded = false;
  private nextSeq = 1;

  constructor(storageRoot?: string, options?: AgentUploadStoreOptions) {
    this.dir = storageRoot ? join(storageRoot, "agent-uploads") : undefined;
    this.maxBytes = options?.maxBytes ?? AGENT_ATTACHMENT_MAX_BYTES;
    this.ttlMs = options?.ttlMs ?? UPLOAD_TTL_MS;
    this.maxItemsPerOwner = options?.maxItemsPerOwner ?? UPLOAD_MAX_ITEMS_PER_OWNER;
    this.maxBytesPerOwner = options?.maxBytesPerOwner ?? UPLOAD_MAX_BYTES_PER_OWNER;
  }

  get hasDiskBacking(): boolean {
    return this.dir !== undefined;
  }

  private ensureDir(): string | undefined {
    if (!this.dir) return undefined;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.dir, 0o700);
    } catch {}
    return this.dir;
  }

  private binPath(uploadId: string): string {
    return join(this.dir ?? "", `${uploadId}.bin`);
  }

  private metaPath(uploadId: string): string {
    return join(this.dir ?? "", `${uploadId}.json`);
  }

  private parseSidecar(uploadId: string, raw: string): StoredUploadMeta | undefined {
    if (!UPLOAD_ID_RE.test(uploadId)) return undefined;
    try {
      const parsed = asObject(JSON.parse(raw));
      if (!parsed || parsed.uploadId !== uploadId) return undefined;
      const owner = typeof parsed.owner === "string" ? parsed.owner.trim() : "";
      const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
      const mime = typeof parsed.mime === "string" ? parsed.mime.trim() : "";
      const size = typeof parsed.size === "number" && Number.isSafeInteger(parsed.size) && parsed.size > 0 ? parsed.size : 0;
      const createdAt = typeof parsed.createdAt === "number" && Number.isFinite(parsed.createdAt) ? Math.trunc(parsed.createdAt) : NaN;
      const clientNonce =
        typeof parsed.clientNonce === "string" && parsed.clientNonce.trim().length > 0 && parsed.clientNonce.trim().length <= 200
          ? parsed.clientNonce.trim()
          : undefined;
      if (!owner || !name || !mime || size <= 0 || !Number.isFinite(createdAt)) return undefined;
      return {
        uploadId,
        owner,
        name,
        mime,
        size,
        createdAt,
        ...(clientNonce ? { clientNonce } : {}),
        seq: this.nextSeq++,
      };
    } catch {
      return undefined;
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.dir || !existsSync(this.dir)) return;
    let names: string[];
    try {
      names = readdirSync(this.dir).sort();
    } catch {
      return;
    }
    const metas: StoredUploadMeta[] = [];
    for (const fileName of names) {
      if (!fileName.endsWith(".json")) continue;
      const uploadId = fileName.slice(0, -".json".length);
      if (!UPLOAD_ID_RE.test(uploadId)) continue;
      const bin = this.binPath(uploadId);
      const metaFile = this.metaPath(uploadId);
      if (!existsSync(bin)) {
        rmSync(metaFile, { force: true });
        continue;
      }
      try {
        const parsed = this.parseSidecar(uploadId, readFileSync(metaFile, "utf8"));
        if (!parsed) {
          rmSync(metaFile, { force: true });
          rmSync(bin, { force: true });
          continue;
        }
        metas.push(parsed);
      } catch {}
    }
    metas.sort((a, b) => a.createdAt - b.createdAt || a.uploadId.localeCompare(b.uploadId));
    for (const meta of metas) {
      const indexed: StoredUploadMeta = { ...meta, seq: this.nextSeq++ };
      this.byId.set(indexed.uploadId, indexed);
      if (indexed.clientNonce) {
        this.byNonce.set(nonceKeyOf(indexed.owner, indexed.clientNonce), indexed.uploadId);
      }
    }
  }

  private tryLoadSingleFromDisk(uploadId: string): StoredUploadMeta | undefined {
    if (!this.dir || !UPLOAD_ID_RE.test(uploadId)) return undefined;
    const metaFile = this.metaPath(uploadId);
    const bin = this.binPath(uploadId);
    if (!existsSync(metaFile) || !existsSync(bin)) return undefined;
    try {
      const parsed = this.parseSidecar(uploadId, readFileSync(metaFile, "utf8"));
      if (!parsed) return undefined;
      this.byId.set(uploadId, parsed);
      if (parsed.clientNonce) {
        this.byNonce.set(nonceKeyOf(parsed.owner, parsed.clientNonce), uploadId);
      }
      return parsed;
    } catch {
      return undefined;
    }
  }

  private deleteEntry(uploadId: string): void {
    const existing = this.byId.get(uploadId);
    this.byId.delete(uploadId);
    this.memoryBytes.delete(uploadId);
    if (existing?.clientNonce) {
      const key = nonceKeyOf(existing.owner, existing.clientNonce);
      if (this.byNonce.get(key) === uploadId) {
        this.byNonce.delete(key);
      }
    }
    if (this.dir && UPLOAD_ID_RE.test(uploadId)) {
      rmSync(this.metaPath(uploadId), { force: true });
      rmSync(this.binPath(uploadId), { force: true });
    }
  }

  private isExpired(entry: StoredUploadMeta, now: number): boolean {
    return now - entry.createdAt > this.ttlMs;
  }

  private evictForOwner(owner: string, incomingBytes: number, now: number): void {
    const ownerEntries: StoredUploadMeta[] = [];
    for (const entry of [...this.byId.values()]) {
      if (entry.owner !== owner) continue;
      if (this.isExpired(entry, now)) {
        this.deleteEntry(entry.uploadId);
        continue;
      }
      ownerEntries.push(entry);
    }
    ownerEntries.sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
    let totalBytes = ownerEntries.reduce((sum, item) => sum + item.size, 0);
    while (
      ownerEntries.length > 0 &&
      (ownerEntries.length >= this.maxItemsPerOwner || totalBytes + incomingBytes > this.maxBytesPerOwner)
    ) {
      const oldest = ownerEntries.shift();
      if (!oldest) break;
      totalBytes -= oldest.size;
      this.deleteEntry(oldest.uploadId);
    }
  }

  put(input: AgentUploadPutInput): AgentUploadPutResult {
    this.ensureLoaded();
    const cleanOwner = typeof input.owner === "string" ? input.owner.trim() : "";
    if (!cleanOwner) throw new SvcFailure("deny", "Sign in first.");

    if (typeof input.name !== "string" || input.name.includes("\0")) {
      throw new SvcFailure("bad", "Invalid attachment upload.");
    }
    const cleanName = input.name.trim();
    if (!cleanName || cleanName.length > 255) {
      throw new SvcFailure("bad", "Invalid attachment upload.");
    }

    if (typeof input.mime !== "string" || input.mime.includes("\0")) {
      throw new SvcFailure("bad", "Invalid attachment upload.");
    }
    const cleanMime = input.mime.trim();
    if (!cleanMime || cleanMime.length > 120) {
      throw new SvcFailure("bad", "Invalid attachment upload.");
    }

    let cleanNonce: string | undefined;
    if (input.clientNonce !== undefined) {
      if (typeof input.clientNonce !== "string" || input.clientNonce.includes("\0")) {
        throw new SvcFailure("bad", "Invalid attachment upload.");
      }
      const trimmedNonce = input.clientNonce.trim();
      if (trimmedNonce.length > 200) {
        throw new SvcFailure("bad", "Invalid attachment upload.");
      }
      if (trimmedNonce.length > 0) cleanNonce = trimmedNonce;
    }

    if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0) {
      throw new SvcFailure("bad", "Attachment is empty.");
    }
    if (input.bytes.byteLength > this.maxBytes) {
      const limitMb = Math.max(1, Math.floor(this.maxBytes / (1024 * 1024)));
      throw new SvcFailure("big", `Attachment exceeds the ${limitMb} MB limit.`);
    }

    const now = Math.trunc(input.now ?? Date.now());
    if (cleanNonce) {
      const nKey = nonceKeyOf(cleanOwner, cleanNonce);
      const existingId = this.byNonce.get(nKey);
      if (existingId) {
        const existing = this.byId.get(existingId);
        const diskAvailable = !this.dir || existsSync(this.binPath(existingId));
        if (existing && existing.owner === cleanOwner && !this.isExpired(existing, now) && diskAvailable) {
          return {
            uploadId: existing.uploadId,
            size: existing.size,
            mime: existing.mime,
          };
        }
        this.deleteEntry(existingId);
      }
    }

    this.evictForOwner(cleanOwner, input.bytes.byteLength, now);

    let uploadId = `upl_${randomBytes(16).toString("hex")}`;
    while (this.byId.has(uploadId)) {
      uploadId = `upl_${randomBytes(16).toString("hex")}`;
    }

    const meta: StoredUploadMeta = {
      uploadId,
      owner: cleanOwner,
      name: cleanName,
      mime: cleanMime,
      size: input.bytes.byteLength,
      createdAt: now,
      ...(cleanNonce ? { clientNonce: cleanNonce } : {}),
      seq: this.nextSeq++,
    };

    if (this.ensureDir()) {
      writePrivateAtomic(this.binPath(uploadId), input.bytes);
      writePrivateAtomic(
        this.metaPath(uploadId),
        JSON.stringify({
          uploadId: meta.uploadId,
          owner: meta.owner,
          name: meta.name,
          mime: meta.mime,
          size: meta.size,
          createdAt: meta.createdAt,
          ...(meta.clientNonce ? { clientNonce: meta.clientNonce } : {}),
        }),
      );
    } else {
      const copy = new Uint8Array(input.bytes.byteLength);
      copy.set(input.bytes);
      this.memoryBytes.set(uploadId, copy);
    }

    this.byId.set(uploadId, meta);
    if (cleanNonce) {
      this.byNonce.set(nonceKeyOf(cleanOwner, cleanNonce), uploadId);
    }

    return {
      uploadId,
      size: meta.size,
      mime: cleanMime,
    };
  }

  read(owner: string | undefined, uploadId: string, now = Date.now()): AgentUploadRecord {
    this.ensureLoaded();
    const cleanOwner = typeof owner === "string" ? owner.trim() : "";
    if (!cleanOwner || typeof uploadId !== "string" || !UPLOAD_ID_RE.test(uploadId)) {
      throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
    }
    const ts = Math.trunc(now);
    const entry = this.byId.get(uploadId) ?? this.tryLoadSingleFromDisk(uploadId);
    if (!entry) {
      throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
    }
    if (this.isExpired(entry, ts)) {
      this.deleteEntry(uploadId);
      throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
    }
    if (entry.owner !== cleanOwner) {
      throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
    }

    let bytes: Uint8Array | undefined;
    if (this.dir) {
      const bin = this.binPath(uploadId);
      if (existsSync(bin)) {
        try {
          const buf = readFileSync(bin);
          bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        } catch {
          bytes = undefined;
        }
      }
    } else {
      const mem = this.memoryBytes.get(uploadId);
      if (mem) {
        bytes = new Uint8Array(mem.byteLength);
        bytes.set(mem);
      }
    }

    if (!bytes || bytes.byteLength !== entry.size) {
      this.deleteEntry(uploadId);
      throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
    }

    return {
      uploadId: entry.uploadId,
      owner: entry.owner,
      name: entry.name,
      mime: entry.mime,
      size: entry.size,
      createdAt: entry.createdAt,
      ...(entry.clientNonce ? { clientNonce: entry.clientNonce } : {}),
      bytes,
    };
  }

  sweep(now = Date.now()): number {
    this.ensureLoaded();
    const ts = Math.trunc(now);
    let removed = 0;
    for (const entry of [...this.byId.values()]) {
      if (this.isExpired(entry, ts)) {
        this.deleteEntry(entry.uploadId);
        removed += 1;
      }
    }
    if (this.dir && existsSync(this.dir)) {
      let names: string[] = [];
      try {
        names = readdirSync(this.dir);
      } catch {}
      for (const fileName of names) {
        const fullPath = join(this.dir, fileName);
        if (fileName.endsWith(".tmp")) {
          try {
            const st = statSync(fullPath, { throwIfNoEntry: false });
            if (st && ts - st.mtimeMs > ORPHAN_TMP_TTL_MS) {
              rmSync(fullPath, { force: true });
            }
          } catch {}
          continue;
        }
        if (fileName.endsWith(".bin")) {
          const id = fileName.slice(0, -".bin".length);
          if (!UPLOAD_ID_RE.test(id) || (!this.byId.has(id) && !existsSync(this.metaPath(id)))) {
            rmSync(fullPath, { force: true });
            removed += 1;
          }
        }
      }
    }
    return removed;
  }
}
