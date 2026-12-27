import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { defineExtension, defineSignal, defineTool, type Extension, type Registry, section, type TaskId } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import {
  type BotMessage,
  type BotMessageDelivery,
  type CollabStore,
  type ConversationScope,
  createCollabExtension,
  type MessageBlock,
} from "./collab.ts";
import { createContextPolicyExtension } from "./context-policy.ts";
import {
  DELIVERABLE_IMAGE_MAX_BYTES,
  DELIVERABLE_IMAGE_MAX_COUNT,
  DELIVERABLE_IMAGES_TOTAL_MAX_BYTES,
  type DeliverableImageReadErrorReason,
  detectDeliverableImageMime,
  extractDeliverableImageRefs,
  isAllowedDeliverableImageExtension,
  normalizeDeliverableImagePath,
  readBoundedEnvImage,
  readBoundedLocalImage,
  sanitizeImagePathForError,
} from "./deliverable-images.ts";
import { type BotHistoryIndex, createBotHistoryExtension } from "./history.ts";
import { createRakazoMemoryExtension, type SqliteMarkdownMemoryStore } from "./memory/index.ts";
import { createSubagentsExtension } from "./subagents.ts";
import type { ToolGate } from "./tool-gate.ts";
import { withSavepointNotifications } from "./transaction-notifications.ts";
import { pathInside } from "./workspace-files.ts";

export const QUESTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const EXPECTED_TWELVE_PRIMITIVES = [
  "read",
  "write",
  "edit",
  "bash",
  "attach_artifact",
  "ask_user",
  "codemode",
  "remember",
  "recall_memory",
  "history_search",
  "subagent",
  "message_bot",
] as const;

export const QuestionSignal = defineSignal({
  name: "demos.question",
  version: 1,
  schema: obj({
    answer: str(),
  }),
});

export interface DemosArtifactRecord {
  readonly artifactId: string;
  readonly ownerId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly name: string;
  readonly version: number;
  readonly artifactKind: string;
  readonly mime: string;
  readonly description: string;
  readonly sizeBytes: number;
  readonly blobPath: string;
  readonly sourcePath?: string;
  readonly imagesBound?: boolean;
  readonly createdAt: number;
}

export interface DemosArtifactImageRecord {
  readonly artifactId: string;
  readonly relPath: string;
  readonly ownerId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly blobPath: string;
  readonly createdAt: number;
}

export interface DemosQuestionRecord {
  readonly questionId: string;
  readonly threadId: string;
  readonly ownerId: string;
  readonly botId: string;
  readonly conversationId: number;
  readonly taskId: string;
  readonly prompt: string;
  readonly options: readonly string[];
  readonly multiSelect: boolean;
  readonly status: "pending" | "answered" | "withdrawn" | "expired";
  readonly answer?: string;
  readonly createdAt: number;
}

function guessMime(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  switch (ext) {
    case ".md":
      return "text/markdown";
    case ".html":
    case ".htm":
      return "text/html";
    case ".txt":
      return "text/plain";
    case ".json":
      return "application/json";
    case ".csv":
      return "text/csv";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".pdf":
      return "application/pdf";
    case ".mp3":
      return "audio/mpeg";
    case ".mp4":
      return "video/mp4";
    default:
      return "application/octet-stream";
  }
}

export class ArtifactAndQuestionStore {
  readonly #db: DatabaseSync;
  readonly #artifactsDir: string;
  readonly #appendThreadBlock: (threadId: string, ownerId: string, botId: string, block: MessageBlock) => void;
  readonly #updateThreadBlock: (
    threadId: string,
    predicate: (b: MessageBlock) => boolean,
    updater: (b: MessageBlock) => MessageBlock,
  ) => void;
  readonly #now: () => number;

  constructor(opts: {
    db: DatabaseSync;
    dataDir: string;
    appendThreadBlock: (threadId: string, ownerId: string, botId: string, block: MessageBlock) => void;
    updateThreadBlock: (threadId: string, predicate: (b: MessageBlock) => boolean, updater: (b: MessageBlock) => MessageBlock) => void;
    now?: () => number;
  }) {
    this.#db = opts.db;
    this.#artifactsDir = join(opts.dataDir, "artifacts");
    mkdirSync(this.#artifactsDir, { recursive: true });
    this.#appendThreadBlock = opts.appendThreadBlock;
    this.#updateThreadBlock = opts.updateThreadBlock;
    this.#now = opts.now ?? Date.now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS demos_artifacts (
        artifact_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        artifact_kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        description TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        blob_path TEXT NOT NULL,
        source_path TEXT,
        images_bound INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_artifacts_thread_name
        ON demos_artifacts (thread_id, name, version DESC);
      CREATE INDEX IF NOT EXISTS idx_demos_artifacts_owner
        ON demos_artifacts (owner_id, bot_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS demos_artifact_images (
        artifact_id TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        blob_path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (artifact_id, rel_path)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_artifact_images_scope
        ON demos_artifact_images (owner_id, bot_id, thread_id, artifact_id);
      CREATE TABLE IF NOT EXISTS demos_questions (
        question_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        conversation_id INTEGER NOT NULL,
        task_id TEXT NOT NULL,
        prompt TEXT NOT NULL,
        options_json TEXT NOT NULL,
        multi_select INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        answer TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `);
    const artifactCols = new Set((this.#db.prepare("PRAGMA table_info(demos_artifacts)").all() as { name: string }[]).map((c) => c.name));
    if (!artifactCols.has("source_path")) {
      this.#db.exec("ALTER TABLE demos_artifacts ADD COLUMN source_path TEXT;");
    }
    if (!artifactCols.has("images_bound")) {
      this.#db.exec("ALTER TABLE demos_artifacts ADD COLUMN images_bound INTEGER NOT NULL DEFAULT 0;");
    }
  }

  #writeContentBlob(bytes: Uint8Array): { readonly sha: string; readonly blobPath: string } {
    const sha = createHash("sha256").update(bytes).digest("hex");
    const blobPath = join(this.#artifactsDir, sha);
    if (!existsSync(blobPath)) {
      const tmpPath = `${blobPath}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        writeFileSync(tmpPath, bytes);
        if (!existsSync(blobPath)) {
          renameSync(tmpPath, blobPath);
        } else {
          rmSync(tmpPath, { force: true });
        }
      } catch (err) {
        rmSync(tmpPath, { force: true });
        if (!existsSync(blobPath)) throw err;
      }
    }
    return { sha, blobPath };
  }

  saveArtifact(opts: {
    ownerId: string;
    threadId: string;
    botId: string;
    name: string;
    artifactKind?: string;
    mime?: string;
    description?: string;
    bytes: Uint8Array;
    sourcePath?: string;
    imagesBound?: boolean;
    boundImages?: readonly {
      readonly relPath: string;
      readonly mime: string;
      readonly bytes: Uint8Array;
    }[];
    emitBlock?: boolean;
  }): DemosArtifactRecord {
    const cleanName = basename(opts.name.trim() || "artifact.bin");
    const normalizedSourcePath = opts.sourcePath?.trim()
      ? normalizeDeliverableImagePath(opts.sourcePath, { botId: opts.botId })
      : undefined;
    const preparedImages: {
      readonly relPath: string;
      readonly mime: string;
      readonly sizeBytes: number;
      readonly sha: string;
      readonly blobPath: string;
    }[] = [];
    const seenImagePaths = new Set<string>();
    for (const img of opts.boundImages ?? []) {
      const relPath = normalizeDeliverableImagePath(img.relPath, { botId: opts.botId });
      if (!relPath) throw new Error(`Invalid bound image path: ${sanitizeImagePathForError(img.relPath)}`);
      if (seenImagePaths.has(relPath)) continue;
      if (img.bytes.byteLength === 0 || img.bytes.byteLength > DELIVERABLE_IMAGE_MAX_BYTES) {
        throw new Error(`Bound image ${relPath} size out of range.`);
      }
      seenImagePaths.add(relPath);
      const written = this.#writeContentBlob(img.bytes);
      preparedImages.push({
        relPath,
        mime: img.mime.trim() || "image/png",
        sizeBytes: img.bytes.byteLength,
        sha: written.sha,
        blobPath: written.blobPath,
      });
    }

    const { sha, blobPath } = this.#writeContentBlob(opts.bytes);
    const artifactId = `art_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const mime = opts.mime?.trim() || guessMime(cleanName);
    const artifactKind = opts.artifactKind?.trim() || (mime === "text/html" ? "site" : mime.startsWith("text/") ? "document" : "file");
    const imagesBound = opts.imagesBound === true || preparedImages.length > 0;
    const now = this.#now();

    let version = 1;
    let description = opts.description?.trim() || "";
    this.#db.exec("SAVEPOINT demos_save_artifact");
    try {
      const maxRow = this.#db
        .prepare("SELECT COALESCE(MAX(version), 0) AS max_v FROM demos_artifacts WHERE thread_id = ? AND name = ?")
        .get(opts.threadId, cleanName) as { max_v: number };
      version = Number(maxRow.max_v) + 1;
      description = opts.description?.trim() || `${cleanName} (v${version})`;

      this.#db
        .prepare(
          `INSERT INTO demos_artifacts (artifact_id, owner_id, thread_id, bot_id, name, version, artifact_kind, mime, description, size_bytes, sha256, blob_path, source_path, images_bound, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          artifactId,
          opts.ownerId,
          opts.threadId,
          opts.botId,
          cleanName,
          version,
          artifactKind,
          mime,
          description,
          opts.bytes.byteLength,
          sha,
          blobPath,
          normalizedSourcePath ?? null,
          imagesBound ? 1 : 0,
          now,
        );

      const insertImage = this.#db.prepare(
        `INSERT INTO demos_artifact_images (artifact_id, rel_path, owner_id, thread_id, bot_id, mime, size_bytes, sha256, blob_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const img of preparedImages) {
        insertImage.run(
          artifactId,
          img.relPath,
          opts.ownerId,
          opts.threadId,
          opts.botId,
          img.mime,
          img.sizeBytes,
          img.sha,
          img.blobPath,
          now,
        );
      }
      this.#db.exec("RELEASE SAVEPOINT demos_save_artifact");
    } catch (err) {
      this.#db.exec("ROLLBACK TO SAVEPOINT demos_save_artifact; RELEASE SAVEPOINT demos_save_artifact");
      throw err;
    }

    if (opts.emitBlock !== false && opts.threadId) {
      this.#appendThreadBlock(opts.threadId, opts.ownerId, opts.botId, {
        kind: "artifact",
        artifactId,
        name: cleanName,
        version,
        mime,
        artifactKind,
        description,
        sizeBytes: opts.bytes.byteLength,
      });
    }

    return {
      artifactId,
      ownerId: opts.ownerId,
      threadId: opts.threadId,
      botId: opts.botId,
      name: cleanName,
      version,
      artifactKind,
      mime,
      description,
      sizeBytes: opts.bytes.byteLength,
      blobPath,
      ...(normalizedSourcePath !== undefined ? { sourcePath: normalizedSourcePath } : {}),
      ...(imagesBound ? { imagesBound: true } : {}),
      createdAt: now,
    };
  }

  listBoundImages(opts: {
    readonly artifactId: string;
    readonly ownerId: string;
    readonly botId: string;
    readonly threadId: string;
  }): DemosArtifactImageRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT i.*
         FROM demos_artifact_images i
         INNER JOIN demos_artifacts a ON a.artifact_id = i.artifact_id
         WHERE i.artifact_id = ?
           AND i.owner_id = ?
           AND i.bot_id = ?
           AND i.thread_id = ?
           AND a.owner_id = i.owner_id
           AND a.bot_id = i.bot_id
           AND a.thread_id = i.thread_id
         ORDER BY i.rel_path ASC`,
      )
      .all(opts.artifactId, opts.ownerId, opts.botId, opts.threadId) as Record<string, unknown>[];
    return rows.map(mapArtifactImageRow);
  }

  readBoundImageBytes(opts: {
    readonly artifactId: string;
    readonly ownerId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly relPath: string;
  }): { readonly relPath: string; readonly mime: string; readonly bytes: Uint8Array } | undefined {
    const normalizedRel = normalizeDeliverableImagePath(opts.relPath, { botId: opts.botId });
    if (!normalizedRel) return undefined;
    const row = this.#db
      .prepare(
        `SELECT i.rel_path, i.mime, i.blob_path
         FROM demos_artifact_images i
         INNER JOIN demos_artifacts a ON a.artifact_id = i.artifact_id
         WHERE i.artifact_id = ?
           AND i.rel_path = ?
           AND i.owner_id = ?
           AND i.bot_id = ?
           AND i.thread_id = ?
           AND a.owner_id = i.owner_id
           AND a.bot_id = i.bot_id
           AND a.thread_id = i.thread_id`,
      )
      .get(opts.artifactId, normalizedRel, opts.ownerId, opts.botId, opts.threadId) as
      | { rel_path: string; mime: string; blob_path: string }
      | undefined;
    if (!row) return undefined;
    let safeBlobPath: string;
    try {
      safeBlobPath = pathInside(this.#artifactsDir, basename(String(row.blob_path)));
    } catch {
      return undefined;
    }
    if (safeBlobPath !== String(row.blob_path) || !existsSync(safeBlobPath)) return undefined;
    const bytes = new Uint8Array(readFileSync(safeBlobPath));
    if (bytes.byteLength === 0 || bytes.byteLength > DELIVERABLE_IMAGE_MAX_BYTES) return undefined;
    return {
      relPath: String(row.rel_path),
      mime: String(row.mime),
      bytes,
    };
  }

  #readScopedStoredArtifactImage(
    artifact: DemosArtifactRecord,
    maxBytes: number,
    remainingTotalBytes: number,
  ):
    | { readonly kind: "ok"; readonly artifact: DemosArtifactRecord; readonly bytes: Uint8Array }
    | { readonly kind: "reason"; readonly reason: DeliverableImageReadErrorReason } {
    if (artifact.sizeBytes <= 0) return { kind: "reason", reason: "empty" };
    if (artifact.sizeBytes > maxBytes) return { kind: "reason", reason: "too_large" };
    if (artifact.sizeBytes > remainingTotalBytes) return { kind: "reason", reason: "total_too_large" };
    let safeBlobPath: string;
    try {
      safeBlobPath = pathInside(this.#artifactsDir, basename(artifact.blobPath));
    } catch {
      return { kind: "reason", reason: "permission_denied" };
    }
    if (safeBlobPath !== artifact.blobPath || !existsSync(safeBlobPath)) {
      return { kind: "reason", reason: "not_found" };
    }
    const st = statSync(safeBlobPath, { throwIfNoEntry: false });
    if (!st?.isFile()) return { kind: "reason", reason: "not_file" };
    if (st.size <= 0) return { kind: "reason", reason: "empty" };
    if (st.size > maxBytes) return { kind: "reason", reason: "too_large" };
    if (st.size > remainingTotalBytes) return { kind: "reason", reason: "total_too_large" };
    const bytes = new Uint8Array(readFileSync(safeBlobPath));
    if (bytes.byteLength === 0) return { kind: "reason", reason: "empty" };
    if (bytes.byteLength > maxBytes) return { kind: "reason", reason: "too_large" };
    if (bytes.byteLength > remainingTotalBytes) return { kind: "reason", reason: "total_too_large" };
    return { kind: "ok", artifact, bytes };
  }

  findThreadInputImageByArtifactId(opts: {
    readonly ownerId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly artifactId: string;
    readonly expectedBaseName: string;
    readonly maxBytes: number;
    readonly remainingTotalBytes: number;
  }):
    | { readonly kind: "ok"; readonly artifact: DemosArtifactRecord; readonly bytes: Uint8Array }
    | { readonly kind: "reason"; readonly reason: DeliverableImageReadErrorReason } {
    const row = this.#db
      .prepare(
        `SELECT * FROM demos_artifacts
         WHERE artifact_id = ? AND owner_id = ? AND bot_id = ? AND thread_id = ?`,
      )
      .get(opts.artifactId, opts.ownerId, opts.botId, opts.threadId) as Record<string, unknown> | undefined;
    if (!row) return { kind: "reason", reason: "permission_denied" };
    const artifact = mapArtifactRow(row);
    if (basename(artifact.name) !== opts.expectedBaseName) return { kind: "reason", reason: "permission_denied" };
    return this.#readScopedStoredArtifactImage(artifact, opts.maxBytes, opts.remainingTotalBytes);
  }

  findUniqueThreadInputImageByName(opts: {
    readonly ownerId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly fileName: string;
    readonly maxBytes: number;
    readonly remainingTotalBytes: number;
  }):
    | { readonly kind: "found"; readonly artifact: DemosArtifactRecord; readonly bytes: Uint8Array }
    | { readonly kind: "reason"; readonly reason: DeliverableImageReadErrorReason }
    | { readonly kind: "none" } {
    const rows = this.#db
      .prepare(
        `SELECT * FROM demos_artifacts
         WHERE owner_id = ? AND bot_id = ? AND thread_id = ? AND artifact_kind = 'input' AND name = ?
         ORDER BY version DESC, created_at DESC`,
      )
      .all(opts.ownerId, opts.botId, opts.threadId, opts.fileName) as Record<string, unknown>[];
    if (rows.length === 0) return { kind: "none" };
    const distinctHashes = new Set(rows.map((r) => String(r.sha256)));
    if (distinctHashes.size > 1) return { kind: "reason", reason: "provenance_unclear" };
    const latest = rows[0];
    if (!latest) return { kind: "none" };
    const artifact = mapArtifactRow(latest);
    const loaded = this.#readScopedStoredArtifactImage(artifact, opts.maxBytes, opts.remainingTotalBytes);
    if (loaded.kind !== "ok") return loaded;
    return { kind: "found", artifact: loaded.artifact, bytes: loaded.bytes };
  }

  hasOtherThreadInputUploadWithHash(opts: {
    readonly ownerId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly fileName: string;
    readonly sha256: string;
  }): boolean {
    const row = this.#db
      .prepare(
        `SELECT 1 FROM demos_artifacts
         WHERE owner_id = ? AND bot_id = ? AND thread_id <> ? AND artifact_kind = 'input' AND name = ? AND sha256 = ?
         LIMIT 1`,
      )
      .get(opts.ownerId, opts.botId, opts.threadId, opts.fileName, opts.sha256);
    return row !== undefined;
  }

  getArtifact(artifactId: string): DemosArtifactRecord | undefined {
    const r = this.#db.prepare("SELECT * FROM demos_artifacts WHERE artifact_id = ?").get(artifactId) as
      | Record<string, unknown>
      | undefined;
    return r ? mapArtifactRow(r) : undefined;
  }

  readArtifactBytes(artifactId: string): { artifact: DemosArtifactRecord; bytes: Uint8Array } | undefined {
    const artifact = this.getArtifact(artifactId);
    if (!artifact || !existsSync(artifact.blobPath)) return undefined;
    return { artifact, bytes: readFileSync(artifact.blobPath) };
  }

  async saveArtifactFromFile(opts: {
    ownerId: string;
    threadId: string;
    botId: string;
    name: string;
    sourcePath: string;
    artifactKind?: string;
    mime?: string;
    description?: string;
    sha256?: string;
    sizeBytes?: number;
    emitBlock?: boolean;
  }): Promise<DemosArtifactRecord> {
    const cleanName = basename(opts.name.trim() || "artifact.bin");
    const sizeBytes = opts.sizeBytes ?? statSync(opts.sourcePath).size;
    const sha =
      opts.sha256?.trim() ||
      (await new Promise<string>((resolve, reject) => {
        const hash = createHash("sha256");
        const stream = createReadStream(opts.sourcePath);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("end", () => resolve(hash.digest("hex")));
        stream.on("error", reject);
      }));
    const blobPath = join(this.#artifactsDir, sha);
    if (!existsSync(blobPath)) {
      try {
        linkSync(opts.sourcePath, blobPath);
      } catch {
        copyFileSync(opts.sourcePath, blobPath);
      }
    }
    const maxRow = this.#db
      .prepare("SELECT COALESCE(MAX(version), 0) AS max_v FROM demos_artifacts WHERE thread_id = ? AND name = ?")
      .get(opts.threadId, cleanName) as { max_v: number };
    const version = Number(maxRow.max_v) + 1;
    const artifactId = `art_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const mime = opts.mime?.trim() || guessMime(cleanName);
    const artifactKind = opts.artifactKind?.trim() || (mime === "text/html" ? "site" : mime.startsWith("text/") ? "document" : "file");
    const description = opts.description?.trim() || `${cleanName} (v${version})`;
    const now = this.#now();

    this.#db
      .prepare(
        `INSERT INTO demos_artifacts (artifact_id, owner_id, thread_id, bot_id, name, version, artifact_kind, mime, description, size_bytes, sha256, blob_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        artifactId,
        opts.ownerId,
        opts.threadId,
        opts.botId,
        cleanName,
        version,
        artifactKind,
        mime,
        description,
        sizeBytes,
        sha,
        blobPath,
        now,
      );

    if (opts.emitBlock !== false && opts.threadId) {
      this.#appendThreadBlock(opts.threadId, opts.ownerId, opts.botId, {
        kind: "artifact",
        artifactId,
        name: cleanName,
        version,
        mime,
        artifactKind,
        description,
        sizeBytes,
      });
    }

    return {
      artifactId,
      ownerId: opts.ownerId,
      threadId: opts.threadId,
      botId: opts.botId,
      name: cleanName,
      version,
      artifactKind,
      mime,
      description,
      sizeBytes,
      blobPath,
      createdAt: now,
    };
  }

  linkOrCopyArtifactTo(artifactId: string, destPath: string): DemosArtifactRecord | undefined {
    const artifact = this.getArtifact(artifactId);
    if (!artifact || !existsSync(artifact.blobPath)) return undefined;
    mkdirSync(dirname(destPath), { recursive: true });
    if (!existsSync(destPath)) {
      try {
        linkSync(artifact.blobPath, destPath);
      } catch {
        copyFileSync(artifact.blobPath, destPath);
      }
    }
    return artifact;
  }

  countArtifacts(threadId: string, artifactKind?: string): number {
    const row = (
      artifactKind
        ? this.#db
            .prepare("SELECT COUNT(*) AS cnt FROM demos_artifacts WHERE thread_id = ? AND artifact_kind = ?")
            .get(threadId, artifactKind)
        : this.#db.prepare("SELECT COUNT(*) AS cnt FROM demos_artifacts WHERE thread_id = ?").get(threadId)
    ) as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  listArtifacts(opts: { ownerId: string; threadId?: string; botId?: string }): DemosArtifactRecord[] {
    const rows = (
      opts.threadId
        ? this.#db.prepare("SELECT * FROM demos_artifacts WHERE thread_id = ? ORDER BY created_at DESC").all(opts.threadId)
        : opts.botId
          ? this.#db
              .prepare("SELECT * FROM demos_artifacts WHERE owner_id = ? AND bot_id = ? ORDER BY created_at DESC")
              .all(opts.ownerId, opts.botId)
          : this.#db.prepare("SELECT * FROM demos_artifacts WHERE owner_id = ? ORDER BY created_at DESC").all(opts.ownerId)
    ) as Record<string, unknown>[];
    return rows.map(mapArtifactRow);
  }

  recordPendingQuestion(opts: {
    questionId: string;
    threadId: string;
    ownerId: string;
    botId: string;
    conversationId: number;
    taskId: TaskId;
    prompt: string;
    options: readonly string[];
    multiSelect: boolean;
  }): DemosQuestionRecord {
    const existing = this.getQuestion(opts.questionId);
    if (existing) return existing;
    const now = this.#now();
    this.#db
      .prepare(
        `INSERT INTO demos_questions (question_id, thread_id, owner_id, bot_id, conversation_id, task_id, prompt, options_json, multi_select, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        opts.questionId,
        opts.threadId,
        opts.ownerId,
        opts.botId,
        opts.conversationId,
        String(opts.taskId),
        opts.prompt,
        JSON.stringify(opts.options),
        opts.multiSelect ? 1 : 0,
        now,
        now,
      );

    if (opts.threadId) {
      this.#appendThreadBlock(opts.threadId, opts.ownerId, opts.botId, {
        kind: "question",
        questionId: opts.questionId,
        prompt: opts.prompt,
        ...(opts.options.length > 0 ? { options: opts.options } : {}),
        ...(opts.multiSelect ? { multiSelect: true } : {}),
        status: "pending",
      });
    }
    const saved = this.getQuestion(opts.questionId);
    if (!saved) throw new Error(`Failed to save question ${opts.questionId}`);
    return saved;
  }

  getQuestion(questionId: string): DemosQuestionRecord | undefined {
    const r = this.#db.prepare("SELECT * FROM demos_questions WHERE question_id = ?").get(questionId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return undefined;
    return {
      questionId: String(r.question_id),
      threadId: String(r.thread_id),
      ownerId: String(r.owner_id),
      botId: String(r.bot_id),
      conversationId: Number(r.conversation_id),
      taskId: String(r.task_id),
      prompt: String(r.prompt),
      options: JSON.parse(String(r.options_json || "[]")) as string[],
      multiSelect: Number(r.multi_select) === 1,
      status: r.status === "answered" || r.status === "withdrawn" || r.status === "expired" ? r.status : "pending",
      ...(typeof r.answer === "string" ? { answer: r.answer } : {}),
      createdAt: Number(r.created_at),
    };
  }

  expireStaleQuestions(opts?: { readonly threadId?: string; readonly now?: number; readonly ttlMs?: number }): DemosQuestionRecord[] {
    const now = opts?.now ?? this.#now();
    const cutoff = now - (opts?.ttlMs ?? QUESTION_TTL_MS);
    const rows = (
      opts?.threadId
        ? this.#db
            .prepare("SELECT question_id FROM demos_questions WHERE thread_id = ? AND status = 'pending' AND created_at <= ?")
            .all(opts.threadId, cutoff)
        : this.#db.prepare("SELECT question_id FROM demos_questions WHERE status = 'pending' AND created_at <= ?").all(cutoff)
    ) as { question_id: string }[];
    if (rows.length === 0) return [];
    const expired: DemosQuestionRecord[] = [];
    withSavepointNotifications(this.#db, () => {
      this.#db.exec("SAVEPOINT demos_expire_questions");
      try {
        for (const row of rows) {
          const q = this.getQuestion(String(row.question_id));
          if (q?.status !== "pending") continue;
          this.#db
            .prepare("UPDATE demos_questions SET status = 'expired', updated_at = ? WHERE question_id = ? AND status = 'pending'")
            .run(now, q.questionId);
          if (q.threadId) {
            this.#updateThreadBlock(
              q.threadId,
              (b) => b.kind === "question" && b.questionId === q.questionId,
              (b) => (b.kind === "question" ? { ...b, status: "expired" } : b),
            );
          }
          expired.push({ ...q, status: "expired" });
        }
        this.#db.exec("RELEASE SAVEPOINT demos_expire_questions");
      } catch (err) {
        this.#db.exec("ROLLBACK TO SAVEPOINT demos_expire_questions; RELEASE SAVEPOINT demos_expire_questions");
        throw err;
      }
    });
    return expired;
  }

  hasStalePendingQuestions(threadId?: string, now = this.#now(), ttlMs = QUESTION_TTL_MS): boolean {
    const cutoff = now - ttlMs;
    const row = threadId
      ? this.#db
          .prepare("SELECT 1 FROM demos_questions WHERE thread_id = ? AND status = 'pending' AND created_at <= ? LIMIT 1")
          .get(threadId, cutoff)
      : this.#db.prepare("SELECT 1 FROM demos_questions WHERE status = 'pending' AND created_at <= ? LIMIT 1").get(cutoff);
    return row !== undefined;
  }

  hasExpiredQuestions(threadId?: string): boolean {
    const row = threadId
      ? this.#db.prepare("SELECT 1 FROM demos_questions WHERE thread_id = ? AND status = 'expired' LIMIT 1").get(threadId)
      : this.#db.prepare("SELECT 1 FROM demos_questions WHERE status = 'expired' LIMIT 1").get();
    return row !== undefined;
  }

  listExpiredQuestions(threadId?: string): DemosQuestionRecord[] {
    const rows = (
      threadId
        ? this.#db
            .prepare("SELECT question_id FROM demos_questions WHERE thread_id = ? AND status = 'expired' ORDER BY updated_at DESC")
            .all(threadId)
        : this.#db.prepare("SELECT question_id FROM demos_questions WHERE status = 'expired' ORDER BY updated_at DESC").all()
    ) as { question_id: string }[];
    return rows.map((r) => this.getQuestion(String(r.question_id))).filter((q): q is DemosQuestionRecord => q !== undefined);
  }

  listPendingQuestions(threadId: string): DemosQuestionRecord[] {
    const cutoff = this.#now() - QUESTION_TTL_MS;
    const rows = this.#db
      .prepare(
        "SELECT question_id FROM demos_questions WHERE thread_id = ? AND status = 'pending' AND created_at > ? ORDER BY created_at ASC",
      )
      .all(threadId, cutoff) as { question_id: string }[];
    return rows.map((r) => this.getQuestion(String(r.question_id))).filter((q): q is DemosQuestionRecord => q !== undefined);
  }

  markQuestionAnswered(questionId: string, answer: string): DemosQuestionRecord {
    const q = this.getQuestion(questionId);
    if (!q) throw new Error(`Question ${questionId} not found.`);
    const now = this.#now();
    this.#db
      .prepare("UPDATE demos_questions SET status = 'answered', answer = ?, updated_at = ? WHERE question_id = ?")
      .run(answer, now, questionId);
    if (q.threadId) {
      this.#updateThreadBlock(
        q.threadId,
        (b) => b.kind === "question" && b.questionId === questionId,
        (b) => (b.kind === "question" ? { ...b, status: "answered", answer } : b),
      );
    }
    const updated = this.getQuestion(questionId);
    if (!updated) throw new Error(`Question ${questionId} missing.`);
    return updated;
  }

  /** Closes the questions of a stopped thread, so it no longer waits for an answer. */
  withdrawPendingQuestions(threadId: string): void {
    const now = this.#now();
    for (const { questionId } of this.listPendingQuestions(threadId)) {
      this.#db.prepare("UPDATE demos_questions SET status = 'withdrawn', updated_at = ? WHERE question_id = ?").run(now, questionId);
      this.#updateThreadBlock(
        threadId,
        (b) => b.kind === "question" && b.questionId === questionId,
        (b) => (b.kind === "question" ? { ...b, status: "answered" } : b),
      );
    }
  }
}

function mapArtifactRow(r: Record<string, unknown>): DemosArtifactRecord {
  const sourcePath = typeof r.source_path === "string" && r.source_path.trim() ? r.source_path.trim() : undefined;
  const imagesBound = Number(r.images_bound ?? 0) === 1;
  return {
    artifactId: String(r.artifact_id),
    ownerId: String(r.owner_id),
    threadId: String(r.thread_id),
    botId: String(r.bot_id),
    name: String(r.name),
    version: Number(r.version),
    artifactKind: String(r.artifact_kind),
    mime: String(r.mime),
    description: String(r.description),
    sizeBytes: Number(r.size_bytes),
    blobPath: String(r.blob_path),
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    ...(imagesBound ? { imagesBound: true } : {}),
    createdAt: Number(r.created_at),
  };
}

function mapArtifactImageRow(r: Record<string, unknown>): DemosArtifactImageRecord {
  return {
    artifactId: String(r.artifact_id),
    relPath: String(r.rel_path),
    ownerId: String(r.owner_id),
    threadId: String(r.thread_id),
    botId: String(r.bot_id),
    mime: String(r.mime),
    sizeBytes: Number(r.size_bytes),
    sha256: String(r.sha256),
    blobPath: String(r.blob_path),
    createdAt: Number(r.created_at),
  };
}

function formatImageFailureDetail(pathLabel: string, reason: DeliverableImageReadErrorReason): string {
  switch (reason) {
    case "not_found":
      return `${pathLabel} (missing)`;
    case "permission_denied":
      return `${pathLabel} (not permitted or outside workspace)`;
    case "not_file":
      return `${pathLabel} (not a regular file)`;
    case "empty":
      return `${pathLabel} (empty file)`;
    case "too_large":
      return `${pathLabel} (exceeds 25 MiB image limit)`;
    case "total_too_large":
      return `${pathLabel} (exceeds deliverable total image size limit)`;
    case "invalid_type":
      return `${pathLabel} (unsupported or invalid image file)`;
    case "provenance_unclear":
      return `${pathLabel} (source cannot be verified for this thread; attach the image explicitly and reference its thread input path)`;
    case "disconnected":
      return `${pathLabel} (workspace connection unavailable)`;
    default:
      return `${pathLabel} (unreadable)`;
  }
}

export function createDeliveryAndQuestionExtension(opts: {
  store: ArtifactAndQuestionStore;
  resolveScope: (conversationId: number) => ConversationScope;
  resolveWorkspaceDir: (scope: ConversationScope) => string;
  onThreadWaitingInput?: (threadId: string, waiting: boolean) => void;
  maxDeliverableImageBytes?: number;
  maxDeliverableImagesTotalBytes?: number;
}): Extension {
  const maxImageBytes = Math.min(opts.maxDeliverableImageBytes ?? DELIVERABLE_IMAGE_MAX_BYTES, DELIVERABLE_IMAGE_MAX_BYTES);
  const maxTotalImageBytes = Math.min(
    opts.maxDeliverableImagesTotalBytes ?? DELIVERABLE_IMAGES_TOTAL_MAX_BYTES,
    DELIVERABLE_IMAGES_TOTAL_MAX_BYTES,
  );
  const attachArtifact = defineTool({
    name: "attach_artifact",
    description:
      "Attach a finished file from the Bot's workspace as a versioned Artifact card in the conversation (re-attaching the same name automatically increments v1 -> v2). Never blocks or requires user approval.",
    parameters: obj({
      path: str(),
      name: opt(str()),
      kind: opt(str()),
      mime: opt(str()),
      description: opt(str()),
    }),
    replay: "safe",
    async execute(args, api, ctx) {
      const scope = opts.resolveScope(Number(api.conversationId));
      const safeDraftPath = sanitizeImagePathForError(args.path);
      let bytes: Uint8Array | undefined;
      let canonicalRoot: string | undefined;

      if (api.env) {
        if (typeof api.env.canonicalPath === "function") {
          const rootRes = await api.env.canonicalPath(".", ctx);
          if (rootRes.ok) {
            canonicalRoot = rootRes.value;
            const draftCanon = await api.env.canonicalPath(args.path, ctx);
            if (!draftCanon.ok) {
              return {
                output: [{ type: "text", text: `Workspace file could not be read: ${safeDraftPath}` }],
                isError: true,
              };
            }
            const normRoot = canonicalRoot.replace(/\\/g, "/").replace(/\/+$/, "");
            const normDraft = draftCanon.value.replace(/\\/g, "/").replace(/\/+$/, "");
            if (normDraft !== normRoot && !normDraft.startsWith(`${normRoot}/`)) {
              return {
                output: [{ type: "text", text: `Outside this Bot's workspace: ${safeDraftPath}` }],
                isError: true,
              };
            }
          }
        }
        const readRes = await api.env.readBinaryFile(args.path, ctx);
        if (!readRes.ok) {
          return {
            output: [{ type: "text", text: `Workspace file could not be read: ${safeDraftPath}` }],
            isError: true,
          };
        }
        bytes = readRes.value;
      } else {
        try {
          bytes = readFileSync(pathInside(opts.resolveWorkspaceDir(scope), args.path));
        } catch {}
      }
      if (!bytes) {
        return {
          output: [{ type: "text", text: `Workspace file not found: ${safeDraftPath}` }],
          isError: true,
        };
      }

      const cleanName = basename((args.name?.trim() || basename(args.path)).trim() || "artifact.bin");
      const mime = args.mime?.trim() || guessMime(cleanName);
      const artifactKind = args.kind?.trim() || (mime === "text/html" ? "site" : mime.startsWith("text/") ? "document" : "file");
      const normalizedDraftPath = normalizeDeliverableImagePath(args.path, { botId: scope.botId });

      const extracted = extractDeliverableImageRefs({
        name: cleanName,
        artifactKind,
        mime,
        bytes,
        botId: scope.botId,
      });

      const boundImages: { readonly relPath: string; readonly mime: string; readonly bytes: Uint8Array }[] = [];

      if (extracted.isArticleDeliverable) {
        const failures: string[] = [];
        const uniqueRelPaths: string[] = [];
        const seenRelPaths = new Set<string>();

        for (const ref of extracted.refs) {
          if (ref.kind === "invalid") {
            failures.push(formatImageFailureDetail(sanitizeImagePathForError(ref.raw), "permission_denied"));
            continue;
          }
          if (ref.kind === "relative" && !seenRelPaths.has(ref.relPath)) {
            seenRelPaths.add(ref.relPath);
            uniqueRelPaths.push(ref.relPath);
          }
        }

        if (failures.length > 0) {
          return {
            output: [
              {
                type: "text",
                text: `Cannot attach ${cleanName}: referenced image(s) failed validation: ${failures.join("; ")}. Attach or fix the referenced image(s) and retry; the source file and any previous artifact version were kept unchanged.`,
              },
            ],
            isError: true,
          };
        }

        if (uniqueRelPaths.length > DELIVERABLE_IMAGE_MAX_COUNT) {
          return {
            output: [
              {
                type: "text",
                text: `Cannot attach ${cleanName}: referenced ${uniqueRelPaths.length} distinct images, exceeding the limit of ${DELIVERABLE_IMAGE_MAX_COUNT}. Reduce images and retry; the source file and any previous artifact version were kept unchanged.`,
              },
            ],
            isError: true,
          };
        }

        const sharedWorkspaceGroupScope = scope.isGroupThread && scope.forOwner;
        let totalImageBytes = 0;

        for (const relPath of uniqueRelPaths) {
          const remainingTotalBytes = maxTotalImageBytes - totalImageBytes;
          if (remainingTotalBytes <= 0) {
            failures.push(formatImageFailureDetail(relPath, "total_too_large"));
            continue;
          }
          if (!isAllowedDeliverableImageExtension(relPath)) {
            failures.push(formatImageFailureDetail(relPath, "invalid_type"));
            continue;
          }

          const stagedIdMatch = /^inputs\/(art_[a-zA-Z0-9]+)-([^/]+)$/.exec(relPath);
          if (stagedIdMatch?.[1] && stagedIdMatch[2]) {
            const matched = opts.store.findThreadInputImageByArtifactId({
              ownerId: scope.ownerId,
              botId: scope.botId,
              threadId: scope.threadId,
              artifactId: stagedIdMatch[1],
              expectedBaseName: stagedIdMatch[2],
              maxBytes: maxImageBytes,
              remainingTotalBytes,
            });
            if (matched.kind !== "ok") {
              failures.push(formatImageFailureDetail(relPath, matched.reason));
              continue;
            }
            const detectedMime = detectDeliverableImageMime(relPath, matched.bytes);
            if (!detectedMime) {
              failures.push(formatImageFailureDetail(relPath, "invalid_type"));
              continue;
            }
            totalImageBytes += matched.bytes.byteLength;
            boundImages.push({ relPath, mime: detectedMime, bytes: matched.bytes });
            continue;
          }

          const directInputMatch = /^inputs\/([^/]+)$/.exec(relPath);
          if (directInputMatch?.[1]) {
            const inputName = directInputMatch[1];
            const foundInput = opts.store.findUniqueThreadInputImageByName({
              ownerId: scope.ownerId,
              botId: scope.botId,
              threadId: scope.threadId,
              fileName: inputName,
              maxBytes: maxImageBytes,
              remainingTotalBytes,
            });
            if (foundInput.kind === "reason") {
              failures.push(formatImageFailureDetail(relPath, foundInput.reason));
              continue;
            }
            if (foundInput.kind === "found") {
              const detectedMime = detectDeliverableImageMime(relPath, foundInput.bytes);
              if (!detectedMime) {
                failures.push(formatImageFailureDetail(relPath, "invalid_type"));
                continue;
              }
              totalImageBytes += foundInput.bytes.byteLength;
              boundImages.push({ relPath, mime: detectedMime, bytes: foundInput.bytes });
              continue;
            }
          }

          if (sharedWorkspaceGroupScope) {
            failures.push(formatImageFailureDetail(relPath, "provenance_unclear"));
            continue;
          }

          const readResult = api.env
            ? await readBoundedEnvImage(
                api.env,
                relPath,
                {
                  ...(canonicalRoot !== undefined ? { canonicalRoot } : {}),
                  maxBytes: maxImageBytes,
                  remainingTotalBytes,
                },
                ctx,
              )
            : readBoundedLocalImage(opts.resolveWorkspaceDir(scope), relPath, {
                maxBytes: maxImageBytes,
                remainingTotalBytes,
              });

          if (!readResult.ok) {
            failures.push(formatImageFailureDetail(relPath, readResult.reason));
            continue;
          }

          if (directInputMatch?.[1] && scope.forOwner) {
            const hash = createHash("sha256").update(readResult.bytes).digest("hex");
            if (
              opts.store.hasOtherThreadInputUploadWithHash({
                ownerId: scope.ownerId,
                botId: scope.botId,
                threadId: scope.threadId,
                fileName: directInputMatch[1],
                sha256: hash,
              })
            ) {
              failures.push(formatImageFailureDetail(relPath, "provenance_unclear"));
              continue;
            }
          }

          totalImageBytes += readResult.bytes.byteLength;
          boundImages.push({ relPath, mime: readResult.mime, bytes: readResult.bytes });
        }

        if (failures.length > 0) {
          return {
            output: [
              {
                type: "text",
                text: `Cannot attach ${cleanName}: required image(s) could not be saved reliably: ${failures.join("; ")}. Attach or restore the missing image(s) and retry; the source file and any previous artifact version were kept unchanged.`,
              },
            ],
            isError: true,
          };
        }
      }

      const saved = opts.store.saveArtifact({
        ownerId: scope.ownerId,
        threadId: scope.threadId,
        botId: scope.botId,
        name: cleanName,
        artifactKind,
        mime,
        ...(args.description !== undefined ? { description: args.description } : {}),
        bytes,
        ...(normalizedDraftPath !== undefined ? { sourcePath: normalizedDraftPath } : {}),
        ...(extracted.isArticleDeliverable ? { imagesBound: true, boundImages } : {}),
      });
      return {
        output: [
          {
            type: "text",
            text: JSON.stringify(
              {
                artifactId: saved.artifactId,
                name: saved.name,
                version: saved.version,
                artifactKind: saved.artifactKind,
                mime: saved.mime,
                sizeBytes: saved.sizeBytes,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  });

  const askUser = defineTool({
    name: "ask_user",
    description:
      "Send a structured single-select, multi-select, or free-text clarifying question card to the user and safely suspend with zero memory until answered.",
    parameters: obj({
      question: str(),
      options: opt(arr(str())),
      multiSelect: opt(bool()),
    }),
    replay: "safe",
    async execute(args, api, ctx) {
      const scope = opts.resolveScope(Number(api.conversationId));
      const questionId = `q_${api.conversationId}_${String(api.taskId).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const signalState = await api.readSignal(QuestionSignal, questionId, ctx);
      if (signalState?.kind !== "value") {
        opts.store.recordPendingQuestion({
          questionId,
          threadId: scope.threadId,
          ownerId: scope.ownerId,
          botId: scope.botId,
          conversationId: Number(api.conversationId),
          taskId: api.taskId,
          prompt: args.question,
          options: args.options ?? [],
          multiSelect: args.multiSelect === true,
        });
        if (scope.threadId) opts.onThreadWaitingInput?.(scope.threadId, true);
        return { kind: "sleep", signals: [QuestionSignal.key(questionId)] };
      }
      if (scope.threadId) opts.onThreadWaitingInput?.(scope.threadId, false);
      return {
        output: [{ type: "text", text: signalState.value.answer }],
      };
    },
  });

  return defineExtension({
    name: "demos.delivery",
    tools: [attachArtifact, askUser],
  });
}

export function installTwelvePrimitives(opts: {
  registry: Registry;
  imageProcessor: ImageProcessor;
  artifactQuestionStore: ArtifactAndQuestionStore;
  toolGate: ToolGate;
  memory: SqliteMarkdownMemoryStore;
  history: BotHistoryIndex;
  collab: CollabStore;
  deliverBotMessage: (message: BotMessage) => Promise<BotMessageDelivery>;
  resolveScope: (conversationId: number) => ConversationScope;
  resolveWorkspaceDir: (scope: ConversationScope) => string;
  renderSkillsPrompt: (scope: ConversationScope) => Promise<string | undefined> | string | undefined;
  onSubagentCreated: (parentConversationId: number, childConversationId: number) => void;
  onThreadWaitingInput?: (threadId: string, waiting: boolean) => void;
  readSkill?: (scope: ConversationScope, slug: string) => string | undefined;
  secretsOf?: (conversationId: number) => readonly string[];
  warmCacheTtlMs?: number;
  extraExtensions?: readonly Extension[];
}): void {
  const [mcpGlobal, httpFetchGlobal] = opts.toolGate.createCodemodeGlobals(opts.resolveScope);

  opts.registry.install(createCodingTools({ images: opts.imageProcessor }));
  opts.registry.install(createFitImagesExtension(opts.imageProcessor));
  opts.registry.install(
    createDeliveryAndQuestionExtension({
      store: opts.artifactQuestionStore,
      resolveScope: opts.resolveScope,
      resolveWorkspaceDir: opts.resolveWorkspaceDir,
      ...(opts.onThreadWaitingInput ? { onThreadWaitingInput: opts.onThreadWaitingInput } : {}),
    }),
  );
  opts.registry.install(
    createCodemodeExtension({
      sandbox: new CodemodeSandbox(),
      models: false,
      globals: [mcpGlobal, httpFetchGlobal],
    }),
  );
  opts.registry.install(
    defineExtension({
      name: "demos.prompt-catalogs",
      sections: [
        section("mcp_connectors", () => opts.toolGate.renderCompactCatalogPrompt()),
        section("skills", (input) => opts.renderSkillsPrompt(opts.resolveScope(Number(input.conversationId)))),
      ],
    }),
  );
  opts.registry.install(createRakazoMemoryExtension(opts.memory, opts.resolveScope));
  opts.registry.install(createBotHistoryExtension(opts.history, opts.resolveScope));
  opts.registry.install(createSubagentsExtension(opts.onSubagentCreated));
  opts.registry.install(createCollabExtension(opts.deliverBotMessage, opts.collab, opts.resolveScope));
  opts.registry.install(
    createContextPolicyExtension({
      resolveScope: opts.resolveScope,
      ...(opts.readSkill ? { readSkill: opts.readSkill } : {}),
      ...(opts.secretsOf ? { secretsOf: opts.secretsOf } : {}),
      ...(opts.warmCacheTtlMs !== undefined ? { warmCacheTtlMs: opts.warmCacheTtlMs } : {}),
    }),
  );
  for (const extension of opts.extraExtensions ?? []) {
    opts.registry.install(extension);
  }
}
