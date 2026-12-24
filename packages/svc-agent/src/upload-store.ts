import { createHash, type Hash, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { AGENT_ATTACHMENT_INLINE_MAX_BYTES, AGENT_ATTACHMENT_MAX_BYTES } from "@pol/contract/svc/agent";
import { asObject, SvcFailure } from "@pol/svc-kit";

export const UPLOAD_ID_RE = /^upl_[0-9a-f]{32}$/;
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const UPLOAD_MAX_ITEMS_PER_OWNER = 120;
const UPLOAD_MAX_BYTES_PER_OWNER = 2 * 1024 * 1024 * 1024;
const ORPHAN_TMP_TTL_MS = 60 * 60 * 1000;
const SHA256_STREAM_BUF_BYTES = 256 * 1024;

interface AgentUploadPutInput {
  readonly owner: string | undefined;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly clientNonce?: string;
  readonly uploadId?: string;
  readonly offset?: number;
  readonly totalSize?: number;
  readonly done?: boolean;
  readonly now?: number;
}

export interface AgentUploadPutResult {
  readonly uploadId: string;
  readonly size: number;
  readonly mime: string;
  readonly offset: number;
  readonly complete: boolean;
}

export interface AgentUploadInfo {
  readonly uploadId: string;
  readonly owner: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly sha256?: string;
  readonly createdAt: number;
  readonly clientNonce?: string;
  readonly filePath?: string;
  readonly bytes?: Uint8Array;
}

interface AgentUploadRecord {
  readonly uploadId: string;
  readonly owner: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly sha256?: string;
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
  readonly sha256?: string;
  readonly createdAt: number;
  readonly clientNonce?: string;
  readonly seq: number;
}

interface PartialUploadState {
  readonly uploadId: string;
  readonly owner: string;
  readonly name: string;
  readonly mime: string;
  readonly totalSize?: number;
  readonly clientNonce?: string;
  readonly createdAt: number;
  updatedAt: number;
  received: number;
  hash?: Hash;
  chunks?: Uint8Array[];
}

interface AgentUploadStoreOptions {
  readonly maxBytes?: number;
  readonly maxChunkBytes?: number;
  readonly ttlMs?: number;
  readonly maxItemsPerOwner?: number;
  readonly maxBytesPerOwner?: number;
}

function nonceKeyOf(owner: string, nonce: string): string {
  return `${owner}\0${nonce}`;
}

function sha256FileSync(filePath: string): string {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(SHA256_STREAM_BUF_BYTES);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function readFileHeadSync(filePath: string, maxBytes: number): Uint8Array {
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(Math.max(1, maxBytes));
    const n = readSync(fd, buf, 0, buf.length, 0);
    return new Uint8Array(buf.buffer, buf.byteOffset, Math.max(0, n));
  } finally {
    closeSync(fd);
  }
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
  private readonly maxChunkBytes: number;
  private readonly ttlMs: number;
  private readonly maxItemsPerOwner: number;
  private readonly maxBytesPerOwner: number;
  private readonly byId = new Map<string, StoredUploadMeta>();
  private readonly byNonce = new Map<string, string>();
  private readonly partials = new Map<string, PartialUploadState>();
  private readonly partialByNonce = new Map<string, string>();
  private readonly memoryBytes = new Map<string, Uint8Array>();
  private loaded = false;
  private nextSeq = 1;

  constructor(storageRoot?: string, options?: AgentUploadStoreOptions) {
    this.dir = storageRoot ? join(storageRoot, "agent-uploads") : undefined;
    this.maxBytes = options?.maxBytes ?? AGENT_ATTACHMENT_MAX_BYTES;
    this.maxChunkBytes = Math.min(this.maxBytes, options?.maxChunkBytes ?? AGENT_ATTACHMENT_INLINE_MAX_BYTES);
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

  private partPath(uploadId: string): string {
    return join(this.dir ?? "", `${uploadId}.part`);
  }

  private partMetaPath(uploadId: string): string {
    return join(this.dir ?? "", `${uploadId}.part.json`);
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
      const sha256 = typeof parsed.sha256 === "string" && /^[0-9a-f]{64}$/.test(parsed.sha256) ? parsed.sha256 : undefined;
      if (!owner || !name || !mime || size <= 0 || !Number.isFinite(createdAt)) return undefined;
      return {
        uploadId,
        owner,
        name,
        mime,
        size,
        ...(sha256 ? { sha256 } : {}),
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
      if (!fileName.endsWith(".json") || fileName.endsWith(".part.json")) continue;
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

  private deletePartial(uploadId: string): void {
    const existing = this.partials.get(uploadId);
    this.partials.delete(uploadId);
    if (existing?.clientNonce) {
      const key = nonceKeyOf(existing.owner, existing.clientNonce);
      if (this.partialByNonce.get(key) === uploadId) {
        this.partialByNonce.delete(key);
      }
    }
    if (this.dir && UPLOAD_ID_RE.test(uploadId)) {
      rmSync(this.partPath(uploadId), { force: true });
      rmSync(this.partMetaPath(uploadId), { force: true });
    }
  }

  private tryLoadPartialFromDisk(uploadId: string): PartialUploadState | undefined {
    if (!this.dir || !UPLOAD_ID_RE.test(uploadId)) return undefined;
    const metaFile = this.partMetaPath(uploadId);
    const part = this.partPath(uploadId);
    if (!existsSync(metaFile) || !existsSync(part)) return undefined;
    try {
      const parsed = asObject(JSON.parse(readFileSync(metaFile, "utf8")));
      if (!parsed || parsed.uploadId !== uploadId) return undefined;
      const owner = typeof parsed.owner === "string" ? parsed.owner.trim() : "";
      const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
      const mime = typeof parsed.mime === "string" ? parsed.mime.trim() : "";
      const received =
        typeof parsed.received === "number" && Number.isSafeInteger(parsed.received) && parsed.received >= 0 ? parsed.received : -1;
      const createdAt = typeof parsed.createdAt === "number" && Number.isFinite(parsed.createdAt) ? Math.trunc(parsed.createdAt) : NaN;
      const updatedAt =
        typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) ? Math.trunc(parsed.updatedAt) : createdAt;
      const totalSize =
        typeof parsed.totalSize === "number" && Number.isSafeInteger(parsed.totalSize) && parsed.totalSize > 0
          ? parsed.totalSize
          : undefined;
      const clientNonce =
        typeof parsed.clientNonce === "string" && parsed.clientNonce.trim().length > 0 && parsed.clientNonce.trim().length <= 200
          ? parsed.clientNonce.trim()
          : undefined;
      const stat = statSync(part, { throwIfNoEntry: false });
      if (!owner || !name || !mime || received < 0 || !Number.isFinite(createdAt) || !stat?.isFile() || stat.size !== received) {
        return undefined;
      }
      const state: PartialUploadState = {
        uploadId,
        owner,
        name,
        mime,
        ...(totalSize !== undefined ? { totalSize } : {}),
        ...(clientNonce ? { clientNonce } : {}),
        createdAt,
        updatedAt,
        received,
      };
      this.partials.set(uploadId, state);
      if (clientNonce) this.partialByNonce.set(nonceKeyOf(owner, clientNonce), uploadId);
      return state;
    } catch {
      return undefined;
    }
  }

  private persistPartialMeta(state: PartialUploadState): void {
    if (!this.ensureDir()) return;
    writePrivateAtomic(
      this.partMetaPath(state.uploadId),
      JSON.stringify({
        uploadId: state.uploadId,
        owner: state.owner,
        name: state.name,
        mime: state.mime,
        received: state.received,
        ...(state.totalSize !== undefined ? { totalSize: state.totalSize } : {}),
        ...(state.clientNonce ? { clientNonce: state.clientNonce } : {}),
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
      }),
    );
  }

  private appendPartBytes(uploadId: string, offset: number, bytes: Uint8Array): void {
    const part = this.partPath(uploadId);
    const flags = offset === 0 ? "w" : "r+";
    const fd = openSync(part, flags, 0o600);
    try {
      let written = 0;
      while (written < bytes.byteLength) {
        written += writeSync(fd, bytes, written, bytes.byteLength - written, offset + written);
      }
    } finally {
      closeSync(fd);
    }
    chmodSync(part, 0o600);
  }

  private allocateUploadId(): string {
    let uploadId = `upl_${randomBytes(16).toString("hex")}`;
    while (this.byId.has(uploadId) || this.partials.has(uploadId)) {
      uploadId = `upl_${randomBytes(16).toString("hex")}`;
    }
    return uploadId;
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

    const limitMb = Math.max(1, Math.floor(this.maxBytes / (1024 * 1024)));
    const chunkMb = Math.max(1, Math.floor(this.maxChunkBytes / (1024 * 1024)));
    const declaredTotal = input.totalSize;
    if (declaredTotal !== undefined) {
      if (!Number.isSafeInteger(declaredTotal) || declaredTotal <= 0) {
        throw new SvcFailure("bad", "Invalid attachment upload.");
      }
      if (declaredTotal > this.maxBytes) {
        throw new SvcFailure("big", `Attachment exceeds the ${limitMb} MB limit.`);
      }
    }

    const isChunked = input.uploadId !== undefined || input.offset !== undefined || input.done === false || declaredTotal !== undefined;
    const done = input.done !== false;
    const offset = input.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new SvcFailure("bad", "Invalid attachment upload.");
    }
    if (input.bytes.byteLength > this.maxBytes) {
      throw new SvcFailure("big", `Attachment exceeds the ${limitMb} MB limit.`);
    }
    if (input.bytes.byteLength > this.maxChunkBytes) {
      throw new SvcFailure("big", `Upload chunk exceeds the ${chunkMb} MB limit.`);
    }
    if (offset + input.bytes.byteLength > this.maxBytes) {
      throw new SvcFailure("big", `Attachment exceeds the ${limitMb} MB limit.`);
    }
    if (declaredTotal !== undefined && offset + input.bytes.byteLength > declaredTotal) {
      throw new SvcFailure("bad", "Upload exceeds declared total size.");
    }

    const now = Math.trunc(input.now ?? Date.now());
    const requestedId = typeof input.uploadId === "string" && input.uploadId.trim() !== "" ? input.uploadId.trim() : undefined;

    if (!isChunked) {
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
              offset: existing.size,
              complete: true,
            };
          }
          this.deleteEntry(existingId);
        }
      }

      this.evictForOwner(cleanOwner, input.bytes.byteLength, now);
      const uploadId = this.allocateUploadId();
      const sha256 = createHash("sha256").update(input.bytes).digest("hex");
      const meta: StoredUploadMeta = {
        uploadId,
        owner: cleanOwner,
        name: cleanName,
        mime: cleanMime,
        size: input.bytes.byteLength,
        sha256,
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
            sha256: meta.sha256,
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
        offset: meta.size,
        complete: true,
      };
    }

    if (requestedId !== undefined) {
      if (!UPLOAD_ID_RE.test(requestedId)) {
        throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
      }
      const finalized = this.byId.get(requestedId) ?? this.tryLoadSingleFromDisk(requestedId);
      if (finalized) {
        if (finalized.owner !== cleanOwner || this.isExpired(finalized, now)) {
          throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
        }
        if (done && offset + input.bytes.byteLength === finalized.size) {
          return {
            uploadId: finalized.uploadId,
            size: finalized.size,
            mime: finalized.mime,
            offset: finalized.size,
            complete: true,
          };
        }
        throw new SvcFailure("bad", "Upload is already finalized.");
      }
    }

    let partial: PartialUploadState | undefined;
    if (requestedId !== undefined) {
      partial = this.partials.get(requestedId) ?? this.tryLoadPartialFromDisk(requestedId);
      if (!partial || partial.owner !== cleanOwner || now - partial.updatedAt > ORPHAN_TMP_TTL_MS) {
        if (partial && now - partial.updatedAt > ORPHAN_TMP_TTL_MS) this.deletePartial(partial.uploadId);
        throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
      }
    } else {
      if (offset !== 0) {
        throw new SvcFailure("bad", "Upload chunk requires uploadId for non-zero offset.");
      }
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
              offset: existing.size,
              complete: true,
            };
          }
          this.deleteEntry(existingId);
        }
        const existingPartialId = this.partialByNonce.get(nKey);
        if (existingPartialId) {
          const existingPartial = this.partials.get(existingPartialId) ?? this.tryLoadPartialFromDisk(existingPartialId);
          if (
            existingPartial &&
            existingPartial.owner === cleanOwner &&
            now - existingPartial.updatedAt <= ORPHAN_TMP_TTL_MS &&
            existingPartial.name === cleanName &&
            existingPartial.mime === cleanMime &&
            existingPartial.totalSize === declaredTotal &&
            existingPartial.received >= input.bytes.byteLength &&
            !done
          ) {
            existingPartial.updatedAt = now;
            return {
              uploadId: existingPartial.uploadId,
              size: existingPartial.received,
              mime: existingPartial.mime,
              offset: existingPartial.received,
              complete: false,
            };
          }
          this.deletePartial(existingPartialId);
        }
      }
      const uploadId = this.allocateUploadId();
      partial = {
        uploadId,
        owner: cleanOwner,
        name: cleanName,
        mime: cleanMime,
        ...(declaredTotal !== undefined ? { totalSize: declaredTotal } : {}),
        ...(cleanNonce ? { clientNonce: cleanNonce } : {}),
        createdAt: now,
        updatedAt: now,
        received: 0,
        hash: createHash("sha256"),
        ...(this.dir ? {} : { chunks: [] }),
      };
      this.partials.set(uploadId, partial);
      if (cleanNonce) this.partialByNonce.set(nonceKeyOf(cleanOwner, cleanNonce), uploadId);
    }

    if (offset < partial.received) {
      if (offset + input.bytes.byteLength <= partial.received) {
        partial.updatedAt = now;
        if (!done) {
          return {
            uploadId: partial.uploadId,
            size: partial.received,
            mime: partial.mime,
            offset: partial.received,
            complete: false,
          };
        }
      } else {
        throw new SvcFailure("bad", "Upload chunk offset mismatch.");
      }
    } else if (offset > partial.received) {
      throw new SvcFailure("bad", "Upload chunk offset mismatch.");
    } else {
      if (this.ensureDir()) {
        this.appendPartBytes(partial.uploadId, offset, input.bytes);
      } else {
        const copy = new Uint8Array(input.bytes.byteLength);
        copy.set(input.bytes);
        partial.chunks ??= [];
        partial.chunks.push(copy);
      }
      partial.hash?.update(input.bytes);
      partial.received += input.bytes.byteLength;
      partial.updatedAt = now;
      if (!done) this.persistPartialMeta(partial);
    }

    if (!done) {
      return {
        uploadId: partial.uploadId,
        size: partial.received,
        mime: partial.mime,
        offset: partial.received,
        complete: false,
      };
    }

    if (partial.totalSize !== undefined && partial.received !== partial.totalSize) {
      throw new SvcFailure("bad", "Upload size does not match declared total size.");
    }

    this.evictForOwner(cleanOwner, partial.received, now);
    const uploadId = partial.uploadId;
    let sha256: string;
    if (this.ensureDir()) {
      const part = this.partPath(uploadId);
      const bin = this.binPath(uploadId);
      sha256 = partial.hash ? partial.hash.digest("hex") : sha256FileSync(part);
      chmodSync(part, 0o600);
      renameSync(part, bin);
      rmSync(this.partMetaPath(uploadId), { force: true });
      writePrivateAtomic(
        this.metaPath(uploadId),
        JSON.stringify({
          uploadId,
          owner: partial.owner,
          name: partial.name,
          mime: partial.mime,
          size: partial.received,
          sha256,
          createdAt: now,
          ...(partial.clientNonce ? { clientNonce: partial.clientNonce } : {}),
        }),
      );
    } else {
      const merged = new Uint8Array(partial.received);
      let pos = 0;
      for (const chunk of partial.chunks ?? []) {
        merged.set(chunk, pos);
        pos += chunk.byteLength;
      }
      sha256 = partial.hash ? partial.hash.digest("hex") : createHash("sha256").update(merged).digest("hex");
      this.memoryBytes.set(uploadId, merged);
    }

    this.partials.delete(uploadId);
    if (partial.clientNonce) {
      const key = nonceKeyOf(partial.owner, partial.clientNonce);
      if (this.partialByNonce.get(key) === uploadId) this.partialByNonce.delete(key);
    }

    const meta: StoredUploadMeta = {
      uploadId,
      owner: partial.owner,
      name: partial.name,
      mime: partial.mime,
      size: partial.received,
      sha256,
      createdAt: now,
      ...(partial.clientNonce ? { clientNonce: partial.clientNonce } : {}),
      seq: this.nextSeq++,
    };
    this.byId.set(uploadId, meta);
    if (meta.clientNonce) {
      this.byNonce.set(nonceKeyOf(cleanOwner, meta.clientNonce), uploadId);
    }

    return {
      uploadId,
      size: meta.size,
      mime: meta.mime,
      offset: meta.size,
      complete: true,
    };
  }

  inspect(owner: string | undefined, uploadId: string, now = Date.now()): AgentUploadInfo {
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

    if (this.dir) {
      const bin = this.binPath(uploadId);
      const stat = statSync(bin, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size !== entry.size) {
        this.deleteEntry(uploadId);
        throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
      }
      return {
        uploadId: entry.uploadId,
        owner: entry.owner,
        name: entry.name,
        mime: entry.mime,
        size: entry.size,
        ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
        createdAt: entry.createdAt,
        ...(entry.clientNonce ? { clientNonce: entry.clientNonce } : {}),
        filePath: bin,
      };
    }

    const mem = this.memoryBytes.get(uploadId);
    if (!mem || mem.byteLength !== entry.size) {
      this.deleteEntry(uploadId);
      throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
    }
    const copy = new Uint8Array(mem.byteLength);
    copy.set(mem);
    return {
      uploadId: entry.uploadId,
      owner: entry.owner,
      name: entry.name,
      mime: entry.mime,
      size: entry.size,
      ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
      createdAt: entry.createdAt,
      ...(entry.clientNonce ? { clientNonce: entry.clientNonce } : {}),
      bytes: copy,
    };
  }

  readHead(owner: string | undefined, uploadId: string, maxBytes = 64, now = Date.now()): Uint8Array {
    const info = this.inspect(owner, uploadId, now);
    if (info.bytes) return info.bytes.subarray(0, Math.min(maxBytes, info.bytes.byteLength));
    if (info.filePath) return readFileHeadSync(info.filePath, maxBytes);
    return new Uint8Array(0);
  }

  read(owner: string | undefined, uploadId: string, now = Date.now()): AgentUploadRecord {
    const info = this.inspect(owner, uploadId, now);
    let bytes = info.bytes;
    if (!bytes && info.filePath) {
      try {
        const buf = readFileSync(info.filePath);
        bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      } catch {
        bytes = undefined;
      }
    }
    if (!bytes || bytes.byteLength !== info.size) {
      this.deleteEntry(uploadId);
      throw new SvcFailure("bad", "Attachment expired. Attach the file again.");
    }
    return {
      uploadId: info.uploadId,
      owner: info.owner,
      name: info.name,
      mime: info.mime,
      size: info.size,
      ...(info.sha256 ? { sha256: info.sha256 } : {}),
      createdAt: info.createdAt,
      ...(info.clientNonce ? { clientNonce: info.clientNonce } : {}),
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
    for (const partial of [...this.partials.values()]) {
      if (ts - partial.updatedAt > ORPHAN_TMP_TTL_MS) {
        this.deletePartial(partial.uploadId);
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
        if (fileName.endsWith(".tmp") || fileName.endsWith(".part") || fileName.endsWith(".part.json")) {
          try {
            const st = statSync(fullPath, { throwIfNoEntry: false });
            if (st && ts - st.mtimeMs > ORPHAN_TMP_TTL_MS) {
              rmSync(fullPath, { force: true });
              removed += 1;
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
