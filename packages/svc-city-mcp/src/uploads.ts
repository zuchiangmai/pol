import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  AGENT_ATTACHMENT_CHUNK_BYTES,
  AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_BYTES,
  AGENT_ATTACHMENT_MAX_TOTAL_BYTES,
} from "@pol/contract/svc/demos";
import type { ArtifactAndQuestionStore, DemosArtifactRecord } from "@pol/srv-demos";
import { SvcFailure } from "@pol/svc-kit";

export interface UploadChunkInput {
  readonly ownerId: string;
  readonly botId: string;
  readonly threadId: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly clientNonce?: string;
  readonly uploadId?: string;
  readonly offset?: number;
  readonly totalSize?: number;
  readonly done?: boolean;
}

export interface UploadChunkResult {
  readonly uploadId: string;
  readonly artifactId?: string;
  readonly size: number;
  readonly mime: string;
  readonly offset: number;
  readonly complete: boolean;
  readonly artifact?: DemosArtifactRecord;
}

interface RecordedChunk {
  readonly offset: number;
  readonly length: number;
  readonly sha256: string;
}

interface UploadSessionMeta {
  readonly uploadId: string;
  readonly ownerId: string;
  readonly botId: string;
  readonly threadId: string;
  readonly name: string;
  readonly mime: string;
  readonly totalSize?: number;
  readonly clientNonce?: string;
  writtenBytes: number;
  complete: boolean;
  artifactId?: string;
  chunks: RecordedChunk[];
  readonly createdAt: number;
  updatedAt: number;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const HASH_READ_CHUNK_BYTES = 1024 * 1024;

function normalizeMime(raw: string): string {
  const clean = raw.trim().split(";")[0]?.trim().toLowerCase() ?? "";
  return clean || "application/octet-stream";
}

function cleanFileName(raw: string): string {
  const base = basename(raw.trim() || "upload.bin").replace(/[\r\n\0/\\]/g, "_");
  return base && base !== "." && base !== ".." ? base : "upload.bin";
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256File(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(HASH_READ_CHUNK_BYTES);
    for (;;) {
      const read = readSync(fd, buf, 0, buf.length, null);
      if (read <= 0) break;
      hash.update(buf.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function bytesAtOffsetMatch(path: string, offset: number, bytes: Uint8Array): boolean {
  if (!existsSync(path)) return false;
  const fd = openSync(path, "r");
  try {
    const existing = Buffer.allocUnsafe(bytes.byteLength);
    let totalRead = 0;
    while (totalRead < bytes.byteLength) {
      const n = readSync(fd, existing, totalRead, bytes.byteLength - totalRead, offset + totalRead);
      if (n <= 0) return false;
      totalRead += n;
    }
    return Buffer.compare(existing, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)) === 0;
  } finally {
    closeSync(fd);
  }
}

export class StagedUploadManager {
  readonly #dir: string;
  readonly #artifacts: ArtifactAndQuestionStore;
  readonly #maxBytes: number;
  readonly #maxChunkBytes: number;
  readonly #maxTotalBytes: number;
  readonly #maxHttpStreamBytes: number;
  readonly #now: () => number;
  readonly #locks = new Map<string, Promise<void>>();

  constructor(opts: {
    readonly dir: string;
    readonly artifacts: ArtifactAndQuestionStore;
    readonly maxBytes?: number;
    readonly maxChunkBytes?: number;
    readonly maxTotalBytes?: number;
    readonly maxHttpStreamBytes?: number;
    readonly now?: () => number;
  }) {
    this.#dir = opts.dir;
    this.#artifacts = opts.artifacts;
    this.#maxBytes = opts.maxBytes ?? AGENT_ATTACHMENT_MAX_BYTES;
    this.#maxChunkBytes = opts.maxChunkBytes ?? AGENT_ATTACHMENT_CHUNK_BYTES;
    this.#maxTotalBytes = opts.maxTotalBytes ?? AGENT_ATTACHMENT_MAX_TOTAL_BYTES;
    this.#maxHttpStreamBytes = opts.maxHttpStreamBytes ?? AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES;
    this.#now = opts.now ?? Date.now;
    mkdirSync(this.#dir, { recursive: true });
  }

  get maxBytes(): number {
    return this.#maxBytes;
  }

  get maxChunkBytes(): number {
    return this.#maxChunkBytes;
  }

  get maxTotalBytes(): number {
    return this.#maxTotalBytes;
  }

  get maxHttpStreamBytes(): number {
    return this.#maxHttpStreamBytes;
  }

  #metaPath(uploadId: string): string {
    return join(this.#dir, `${uploadId}.json`);
  }

  #partPath(uploadId: string): string {
    return join(this.#dir, `${uploadId}.part`);
  }

  #safeUploadId(raw: string): string {
    const clean = raw.trim();
    if (!/^upl_[a-f0-9]{16,40}$/i.test(clean)) {
      throw new SvcFailure("bad", "Invalid uploadId.");
    }
    return clean;
  }

  #readMeta(uploadId: string): UploadSessionMeta | undefined {
    const path = this.#metaPath(uploadId);
    if (!existsSync(path)) return undefined;
    try {
      return JSON.parse(readFileSync(path, "utf8")) as UploadSessionMeta;
    } catch {
      return undefined;
    }
  }

  #writeMeta(meta: UploadSessionMeta): void {
    mkdirSync(this.#dir, { recursive: true });
    writeFileSync(this.#metaPath(meta.uploadId), JSON.stringify(meta), { mode: 0o600 });
  }

  #isExpired(meta: UploadSessionMeta, now: number): boolean {
    return now - meta.updatedAt > SESSION_TTL_MS;
  }

  #discardSession(uploadId: string): void {
    rmSync(this.#metaPath(uploadId), { force: true });
    rmSync(this.#partPath(uploadId), { force: true });
  }

  async #withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.#locks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.#locks.get(key) === tail) {
        this.#locks.delete(key);
      }
    }
  }

  #assertPartIntact(session: UploadSessionMeta, partPath: string): void {
    if (session.writtenBytes === 0) return;
    if (!existsSync(partPath) || statSync(partPath).size !== session.writtenBytes) {
      this.#discardSession(session.uploadId);
      throw new SvcFailure("none", `Upload session ${session.uploadId} staging data is missing; restart upload from offset 0.`);
    }
  }

  #findByNonce(ownerId: string, clientNonce: string, now: number): UploadSessionMeta | undefined {
    if (!existsSync(this.#dir)) return undefined;
    for (const file of readdirSync(this.#dir)) {
      if (!file.endsWith(".json")) continue;
      const meta = this.#readMeta(file.slice(0, -5));
      if (!meta || meta.ownerId !== ownerId || meta.clientNonce !== clientNonce) continue;
      if (!meta.complete && this.#isExpired(meta, now)) {
        this.#discardSession(meta.uploadId);
        continue;
      }
      return meta;
    }
    return undefined;
  }

  #ownerPendingBytes(ownerId: string, excludeUploadId?: string): number {
    if (!existsSync(this.#dir)) return 0;
    const now = this.#now();
    let total = 0;
    for (const file of readdirSync(this.#dir)) {
      if (!file.endsWith(".json")) continue;
      const id = file.slice(0, -5);
      if (id === excludeUploadId) continue;
      const meta = this.#readMeta(id);
      if (!meta) continue;
      if (this.#isExpired(meta, now)) {
        this.#discardSession(id);
        continue;
      }
      if (meta.ownerId !== ownerId || meta.complete) continue;
      const part = this.#partPath(id);
      total += existsSync(part) ? statSync(part).size : meta.writtenBytes;
    }
    return total;
  }

  async uploadChunk(input: UploadChunkInput): Promise<UploadChunkResult> {
    return this.#withLock(`owner:${input.ownerId}`, async () => {
      const now = this.#now();
      const mime = normalizeMime(input.mime);
      const name = cleanFileName(input.name);
      const offset = input.offset ?? 0;
      const done = input.done !== false;

      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new SvcFailure("bad", "offset must be a non-negative integer.");
      }
      if (input.totalSize !== undefined) {
        if (!Number.isSafeInteger(input.totalSize) || input.totalSize < 0) {
          throw new SvcFailure("bad", "totalSize must be a non-negative integer.");
        }
        if (input.totalSize > this.#maxBytes) {
          throw new SvcFailure("big", `Attachment exceeds maximum size of ${this.#maxBytes} bytes.`);
        }
      }
      if (input.bytes.byteLength > this.#maxChunkBytes) {
        throw new SvcFailure("big", `Upload chunk exceeds maximum size of ${this.#maxChunkBytes} bytes.`);
      }

      let session: UploadSessionMeta | undefined;
      if (input.uploadId) {
        const id = this.#safeUploadId(input.uploadId);
        session = this.#readMeta(id);
        if (!session || session.ownerId !== input.ownerId) {
          throw new SvcFailure("none", `Upload session ${id} not found.`);
        }
        if (!session.complete && this.#isExpired(session, now)) {
          this.#discardSession(session.uploadId);
          throw new SvcFailure("none", `Upload session ${session.uploadId} expired; restart upload from offset 0.`);
        }
      } else if (input.clientNonce?.trim()) {
        session = this.#findByNonce(input.ownerId, input.clientNonce.trim(), now);
      }

      if (!session) {
        if (offset !== 0) {
          throw new SvcFailure("bad", `Out-of-order chunk: expected offset 0, got ${offset}.`);
        }
        const uploadId = `upl_${randomUUID().replace(/-/g, "")}`;
        session = {
          uploadId,
          ownerId: input.ownerId,
          botId: input.botId,
          threadId: input.threadId,
          name,
          mime,
          ...(input.totalSize !== undefined ? { totalSize: input.totalSize } : {}),
          ...(input.clientNonce?.trim() ? { clientNonce: input.clientNonce.trim() } : {}),
          writtenBytes: 0,
          complete: false,
          chunks: [],
          createdAt: now,
          updatedAt: now,
        };
        this.#writeMeta(session);
      }

      if (session.complete) {
        const artifact = session.artifactId ? this.#artifacts.getArtifact(session.artifactId) : undefined;
        if (offset > session.writtenBytes || offset + input.bytes.byteLength > session.writtenBytes) {
          throw new SvcFailure("bad", "Upload is already complete.");
        }
        const chunkHash = sha256Bytes(input.bytes);
        const matched = session.chunks.some((c) => c.offset === offset && c.length === input.bytes.byteLength && c.sha256 === chunkHash);
        if (!matched && input.bytes.byteLength > 0) {
          throw new SvcFailure("bad", "Duplicate chunk payload does not match finalized upload.");
        }
        return {
          uploadId: session.uploadId,
          ...(artifact ? { artifactId: artifact.artifactId, artifact } : session.artifactId ? { artifactId: session.artifactId } : {}),
          size: session.writtenBytes,
          mime: session.mime,
          offset: session.writtenBytes,
          complete: true,
        };
      }

      if (session.totalSize !== undefined && input.totalSize !== undefined && input.totalSize !== session.totalSize) {
        throw new SvcFailure("bad", `totalSize (${input.totalSize}) does not match upload session (${session.totalSize}).`);
      }

      const partPath = this.#partPath(session.uploadId);

      if (offset > session.writtenBytes) {
        throw new SvcFailure("bad", `Out-of-order chunk: expected offset ${session.writtenBytes}, got ${offset}.`);
      }

      this.#assertPartIntact(session, partPath);

      if (offset < session.writtenBytes) {
        const end = offset + input.bytes.byteLength;
        if (end > session.writtenBytes) {
          throw new SvcFailure("bad", `Overlapping chunk at offset ${offset} exceeds current offset ${session.writtenBytes}.`);
        }
        const chunkHash = sha256Bytes(input.bytes);
        const exactRecorded = session.chunks.some(
          (c) => c.offset === offset && c.length === input.bytes.byteLength && c.sha256 === chunkHash,
        );
        if (!exactRecorded && !bytesAtOffsetMatch(partPath, offset, input.bytes)) {
          throw new SvcFailure("bad", "Duplicate chunk bytes conflict with previously uploaded data.");
        }
        if (done && end === session.writtenBytes) {
          return this.#finalize(session, partPath);
        }
        return {
          uploadId: session.uploadId,
          size: session.writtenBytes,
          mime: session.mime,
          offset: session.writtenBytes,
          complete: false,
        };
      }

      const nextTotal = session.writtenBytes + input.bytes.byteLength;
      if (nextTotal > this.#maxBytes) {
        throw new SvcFailure("big", `Attachment exceeds maximum size of ${this.#maxBytes} bytes.`);
      }
      const declaredTotal = session.totalSize ?? input.totalSize;
      if (declaredTotal !== undefined && nextTotal > declaredTotal) {
        throw new SvcFailure("bad", `Uploaded bytes (${nextTotal}) exceed declared totalSize (${declaredTotal}).`);
      }
      const pendingOther = this.#ownerPendingBytes(session.ownerId, session.uploadId);
      if (pendingOther + nextTotal > this.#maxTotalBytes) {
        throw new SvcFailure("big", `Staging storage quota exceeded (${this.#maxTotalBytes} bytes).`);
      }

      this.#assertPartIntact(session, partPath);

      const flags = session.writtenBytes > 0 ? "r+" : "w+";
      const fd = openSync(partPath, flags, 0o600);
      try {
        if (input.bytes.byteLength > 0) {
          writeSync(fd, input.bytes, 0, input.bytes.byteLength, offset);
        }
      } finally {
        closeSync(fd);
      }

      session.writtenBytes = nextTotal;
      session.chunks.push({ offset, length: input.bytes.byteLength, sha256: sha256Bytes(input.bytes) });
      session.updatedAt = now;
      this.#writeMeta(session);

      if (!done) {
        return {
          uploadId: session.uploadId,
          size: session.writtenBytes,
          mime: session.mime,
          offset: session.writtenBytes,
          complete: false,
        };
      }

      return this.#finalize(session, partPath);
    });
  }

  async uploadHttpStream(opts: {
    readonly ownerId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly name: string;
    readonly mime: string;
    readonly body: ReadableStream<Uint8Array>;
    readonly maxBytes?: number;
  }): Promise<UploadChunkResult> {
    const maxStreamBytes = opts.maxBytes !== undefined ? Math.min(this.#maxHttpStreamBytes, opts.maxBytes) : this.#maxHttpStreamBytes;
    const now = this.#now();
    const uploadId = `upl_${randomUUID().replace(/-/g, "")}`;
    const name = cleanFileName(opts.name);
    const mime = normalizeMime(opts.mime);
    const partPath = this.#partPath(uploadId);
    const pendingOther = this.#ownerPendingBytes(opts.ownerId);

    const session: UploadSessionMeta = {
      uploadId,
      ownerId: opts.ownerId,
      botId: opts.botId,
      threadId: opts.threadId,
      name,
      mime,
      writtenBytes: 0,
      complete: false,
      chunks: [],
      createdAt: now,
      updatedAt: now,
    };

    const reader = opts.body.getReader();
    const hash = createHash("sha256");
    let written = 0;
    const fd = openSync(partPath, "w+", 0o600);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        if (written + value.byteLength > maxStreamBytes) {
          throw new SvcFailure(
            "big",
            `Single HTTP upload exceeds ${maxStreamBytes} bytes; use chunked artifacts-upload for files up to ${this.#maxBytes} bytes.`,
          );
        }
        if (pendingOther + written + value.byteLength > this.#maxTotalBytes) {
          throw new SvcFailure("big", `Staging storage quota exceeded (${this.#maxTotalBytes} bytes).`);
        }
        writeSync(fd, value, 0, value.byteLength, written);
        hash.update(value);
        written += value.byteLength;
      }
    } catch (err) {
      closeSync(fd);
      rmSync(partPath, { force: true });
      throw err;
    }
    closeSync(fd);

    session.writtenBytes = written;
    session.updatedAt = this.#now();
    this.#writeMeta(session);
    return this.#finalize(session, partPath, hash.digest("hex"));
  }

  async #finalize(session: UploadSessionMeta, partPath: string, precomputedSha256?: string): Promise<UploadChunkResult> {
    if (session.totalSize !== undefined && session.writtenBytes !== session.totalSize) {
      throw new SvcFailure("bad", `Upload incomplete: received ${session.writtenBytes} of ${session.totalSize} bytes.`);
    }
    if (session.writtenBytes === 0) {
      if (!existsSync(partPath)) {
        writeFileSync(partPath, new Uint8Array(0), { mode: 0o600 });
      }
    } else {
      this.#assertPartIntact(session, partPath);
    }
    const sha256 = precomputedSha256 ?? sha256File(partPath);
    const artifact = await this.#artifacts.saveArtifactFromFile({
      ownerId: session.ownerId,
      threadId: session.threadId,
      botId: session.botId,
      name: session.name,
      artifactKind: "input",
      mime: session.mime,
      sourcePath: partPath,
      sizeBytes: session.writtenBytes,
      sha256,
      emitBlock: false,
    });
    session.complete = true;
    session.artifactId = artifact.artifactId;
    session.updatedAt = this.#now();
    this.#writeMeta(session);
    rmSync(partPath, { force: true });
    return {
      uploadId: session.uploadId,
      artifactId: artifact.artifactId,
      size: session.writtenBytes,
      mime: session.mime,
      offset: session.writtenBytes,
      complete: true,
      artifact,
    };
  }
}
