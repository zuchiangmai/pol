import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join } from "node:path";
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
import { type BotHistoryIndex, createBotHistoryExtension } from "./history.ts";
import { createRakazoMemoryExtension, type SqliteMarkdownMemoryStore } from "./memory/index.ts";
import { createSubagentsExtension } from "./subagents.ts";
import type { ToolGate } from "./tool-gate.ts";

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
  readonly status: "pending" | "answered" | "withdrawn";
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

  constructor(opts: {
    db: DatabaseSync;
    dataDir: string;
    appendThreadBlock: (threadId: string, ownerId: string, botId: string, block: MessageBlock) => void;
    updateThreadBlock: (threadId: string, predicate: (b: MessageBlock) => boolean, updater: (b: MessageBlock) => MessageBlock) => void;
  }) {
    this.#db = opts.db;
    this.#artifactsDir = join(opts.dataDir, "artifacts");
    mkdirSync(this.#artifactsDir, { recursive: true });
    this.#appendThreadBlock = opts.appendThreadBlock;
    this.#updateThreadBlock = opts.updateThreadBlock;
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
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_artifacts_thread_name
        ON demos_artifacts (thread_id, name, version DESC);
      CREATE INDEX IF NOT EXISTS idx_demos_artifacts_owner
        ON demos_artifacts (owner_id, bot_id, created_at DESC);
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
    emitBlock?: boolean;
  }): DemosArtifactRecord {
    const cleanName = basename(opts.name.trim() || "artifact.bin");
    const sha = createHash("sha256").update(opts.bytes).digest("hex");
    const blobPath = join(this.#artifactsDir, sha);
    if (!existsSync(blobPath)) {
      writeFileSync(blobPath, opts.bytes);
    }
    const maxRow = this.#db
      .prepare("SELECT COALESCE(MAX(version), 0) AS max_v FROM demos_artifacts WHERE thread_id = ? AND name = ?")
      .get(opts.threadId, cleanName) as { max_v: number };
    const version = Number(maxRow.max_v) + 1;
    const artifactId = `art_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const mime = opts.mime?.trim() || guessMime(cleanName);
    const artifactKind = opts.artifactKind?.trim() || (mime === "text/html" ? "site" : mime.startsWith("text/") ? "document" : "file");
    const description = opts.description?.trim() || `${cleanName} (v${version})`;
    const now = Date.now();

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
        opts.bytes.byteLength,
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
      createdAt: now,
    };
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
    const now = Date.now();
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
      status: r.status === "answered" || r.status === "withdrawn" ? r.status : "pending",
      ...(typeof r.answer === "string" ? { answer: r.answer } : {}),
      createdAt: Number(r.created_at),
    };
  }

  listPendingQuestions(threadId: string): DemosQuestionRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM demos_questions WHERE thread_id = ? AND status = 'pending' ORDER BY created_at ASC")
      .all(threadId) as Record<string, unknown>[];
    return rows.map((r) => this.getQuestion(String(r.question_id))).filter((q): q is DemosQuestionRecord => q !== undefined);
  }

  markQuestionAnswered(questionId: string, answer: string): DemosQuestionRecord {
    const q = this.getQuestion(questionId);
    if (!q) throw new Error(`Question ${questionId} not found.`);
    this.#db
      .prepare("UPDATE demos_questions SET status = 'answered', answer = ?, updated_at = ? WHERE question_id = ?")
      .run(answer, Date.now(), questionId);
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
    for (const { questionId } of this.listPendingQuestions(threadId)) {
      this.#db.prepare("UPDATE demos_questions SET status = 'withdrawn', updated_at = ? WHERE question_id = ?").run(Date.now(), questionId);
      this.#updateThreadBlock(
        threadId,
        (b) => b.kind === "question" && b.questionId === questionId,
        (b) => (b.kind === "question" ? { ...b, status: "answered" } : b),
      );
    }
  }
}

function mapArtifactRow(r: Record<string, unknown>): DemosArtifactRecord {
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
    createdAt: Number(r.created_at),
  };
}

export function createDeliveryAndQuestionExtension(opts: {
  store: ArtifactAndQuestionStore;
  resolveScope: (conversationId: number) => ConversationScope;
  resolveWorkspaceDir: (ownerId: string, botId: string) => string;
  onThreadWaitingInput?: (threadId: string, waiting: boolean) => void;
}): Extension {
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
      let bytes: Uint8Array | undefined;
      if (api.env) {
        const readRes = await api.env.readBinaryFile(args.path, ctx);
        if (readRes.ok) bytes = readRes.value;
      }
      if (!bytes) {
        const ws = opts.resolveWorkspaceDir(scope.ownerId, scope.botId);
        const candidate = isAbsolute(args.path) ? args.path : join(ws, args.path);
        if (existsSync(candidate)) {
          bytes = readFileSync(candidate);
        }
      }
      if (!bytes) {
        return {
          output: [{ type: "text", text: `Workspace file not found: ${args.path}` }],
          isError: true,
        };
      }
      const saved = opts.store.saveArtifact({
        ownerId: scope.ownerId,
        threadId: scope.threadId,
        botId: scope.botId,
        name: args.name?.trim() || basename(args.path),
        ...(args.kind !== undefined ? { artifactKind: args.kind } : {}),
        ...(args.mime !== undefined ? { mime: args.mime } : {}),
        ...(args.description !== undefined ? { description: args.description } : {}),
        bytes,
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
  resolveWorkspaceDir: (ownerId: string, botId: string) => string;
  renderSkillsPrompt: (scope: ConversationScope) => Promise<string | undefined> | string | undefined;
  onSubagentCreated: (parentConversationId: number, childConversationId: number) => void;
  onThreadWaitingInput?: (threadId: string, waiting: boolean) => void;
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
}
