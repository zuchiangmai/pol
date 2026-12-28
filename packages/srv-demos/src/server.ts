import { basename, join } from "node:path";
import { latestEndedDate } from "rakazo-memory";
import type { ActsFor, DemosThreadEvent, DemosThreadMember, DemosThreadMessage, DemosThreadState, DemosThreadSummary } from "./collab.ts";
import { withDemosAccess } from "./connection.ts";
import { DemosHarness, type DemosHarnessOptions, type DemosInlineAttachment } from "./harness.ts";
import { openLiveView, readLiveEntries } from "./live-view.ts";
import type { MemoryListItem } from "./memory/index.ts";
import type { DemosRoutineRecord, DemosSkillSummary } from "./routines.ts";
import { type DemosAgentGrantRecord, type DemosDeviceWorkRecord, ensureAgentIdentity, type McpConnectorSpec } from "./tool-gate.ts";
import type { DemosArtifactRecord } from "./tools.ts";

export const DEFAULT_HTTP_JSON_MAX_BYTES = 6 * 1024 * 1024;
export const DEFAULT_HTTP_STREAM_UPLOAD_MAX_BYTES = 32 * 1024 * 1024;

const PRIVATE_MEMORY_TOOLS = new Set(["remember", "recall_memory", "codemode"]);

function shouldStripPrivateToolSummary(tool: string, summary?: unknown, detail?: unknown): boolean {
  if (PRIVATE_MEMORY_TOOLS.has(tool)) return true;
  if (tool === "read") {
    if (typeof summary === "string" && summary.includes("tool-result://")) return true;
    if (typeof detail === "string" && detail.includes("tool-result://")) return true;
  }
  return false;
}

function isRequestConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as { readonly code?: unknown; readonly word?: unknown };
  return candidate.code === "conflict" || candidate.word === "conflict";
}

function sanitizePrivateMemoryBlocks(blocks: DemosThreadMessage["blocks"]): DemosThreadMessage["blocks"] {
  let changed = false;
  const out = blocks.map((block) => {
    if (block.kind === "tool") {
      const raw = block as Record<string, unknown>;
      if (!shouldStripPrivateToolSummary(block.tool, raw.summary, block.detail)) return block;
      if (block.detail === undefined && !Object.hasOwn(raw, "summary")) return block;
      changed = true;
      const { detail: _removedDetail, summary: _removedSummary, ...rest } = raw;
      return rest as DemosThreadMessage["blocks"][number];
    }
    if (block.kind === "steps") {
      let stepsChanged = false;
      const nextSteps = block.steps.map((step) => {
        if (step.summary === undefined || !shouldStripPrivateToolSummary(step.tool, step.summary)) return step;
        stepsChanged = true;
        const { summary: _removed, ...rest } = step;
        return rest;
      });
      if (stepsChanged) {
        changed = true;
        return { ...block, steps: nextSteps };
      }
    }
    return block;
  });
  return changed ? out : blocks;
}

function sanitizePrivateMemoryMessage(message: DemosThreadMessage, redact: boolean): DemosThreadMessage {
  if (!redact) return message;
  const blocks = sanitizePrivateMemoryBlocks(message.blocks);
  return blocks === message.blocks ? message : { ...message, blocks };
}

function sanitizePrivateMemoryEvent(ev: DemosThreadEvent, redact: boolean): DemosThreadEvent {
  if (!redact || !ev.message) return ev;
  const message = sanitizePrivateMemoryMessage(ev.message, true);
  return message === ev.message ? ev : { ...ev, message, payloadJson: JSON.stringify(message) };
}

function shouldRedactMessagePrivateMemory(
  server: DemosServer,
  threadId: string,
  message?: Pick<DemosThreadMessage, "authorId" | "authorBotId">,
  viewer?: { readonly callerId: string; readonly actsFor?: ActsFor },
): boolean {
  const thread = server.engine.collab.getThread(threadId);
  if (!thread) return true;
  const owner = message?.authorId || thread.ownerId;
  const botId = message?.authorBotId || thread.botId;
  const bot = server.engine.collab.getBot(owner, botId);
  if (bot?.botOnly) return false;
  if (thread.isGroup) return true;
  if (!viewer) return false;
  return viewer.callerId !== owner && !(viewer.actsFor ? viewer.actsFor(viewer.callerId, owner) : false);
}

export interface DemosBotView {
  readonly botId: string;
  readonly ownerId: string;
  readonly displayName: string;
  readonly agentDid: string;
  readonly botOnly: boolean;
  readonly memoryCount: number;
  readonly routineCount: number;
  readonly skillCount: number;
  readonly updatedAt: number;
}

export interface DemosBotDetailView {
  readonly bot: DemosBotView;
  readonly soul: string;
  readonly memories: readonly MemoryListItem[];
  readonly skills: readonly DemosSkillSummary[];
}

export interface DemosHttpHandlerOptions {
  readonly actsFor?: ActsFor;
  readonly checkAllowance?: (ownerId: string, askerId: string) => void;
  readonly maxJsonBytes?: number;
  readonly maxStreamUploadBytes?: number;
  readonly uploadStream?: (opts: {
    readonly ownerId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly name: string;
    readonly mime: string;
    readonly body: ReadableStream<Uint8Array>;
    readonly maxBytes?: number;
  }) => Promise<unknown>;
}

function isTextMime(mime: string): boolean {
  const lower = mime.toLowerCase();
  return (
    lower.startsWith("text/") ||
    lower.includes("json") ||
    lower.includes("xml") ||
    lower.includes("javascript") ||
    lower.includes("markdown") ||
    lower.includes("yaml") ||
    lower.includes("csv") ||
    lower.includes("svg")
  );
}

export class DemosServer {
  readonly engine: DemosHarness;

  readonly threads: {
    list(opts: { ownerId: string; botId?: string; limit?: number }): Promise<DemosThreadSummary[]>;
    get(opts: { threadId: string; afterSeq?: number; beforeSeq?: number; limit?: number }): Promise<{
      thread: DemosThreadSummary;
      messages: DemosThreadMessage[];
      cursor: number;
      eventCursor: number;
      beforeSeq?: number;
      hasMoreBefore: boolean;
      hasMoreAfter: boolean;
    }>;
    create(opts: {
      ownerId: string;
      botId?: string;
      title?: string;
      isHome?: boolean;
      members?: readonly { memberKind: "user" | "bot"; ownerId: string; botId?: string; displayName?: string }[];
    }): DemosThreadSummary;
    members(opts: {
      threadId: string;
      add?: readonly { memberKind: "user" | "bot"; ownerId: string; botId?: string; displayName?: string }[];
    }): DemosThreadMember[];
    send(opts: {
      ownerId: string;
      askerId?: string;
      text: string;
      botId?: string;
      threadId?: string;
      title?: string;
      soul?: string;
      requestId?: string;
      useHomeThread?: boolean;
      whenBusy?: "steer" | "followUp";
      artifactIds?: readonly string[];
      inlineAttachments?: readonly DemosInlineAttachment[];
      cardFeedback?: string;
      originKind?: string;
      originRoutineId?: string;
      originTriggerJson?: string;
      origin?: { readonly kind?: string; readonly routineId?: string; readonly triggerJson?: string };
    }): Promise<{ threadId: string; state: DemosThreadState }>;
    stop(opts: { threadId: string }): Promise<{ threadId: string; state: DemosThreadState }>;
    answer(opts: { threadId: string; questionId: string; answer: string }): Promise<{ threadId: string; state: DemosThreadState }>;
    subscribe(opts: { threadId: string; afterSeq?: number; afterEventSeq?: number; limit?: number }): Promise<{
      threadId: string;
      state: DemosThreadState;
      cursor: number;
      messages: DemosThreadMessage[];
      events: DemosThreadEvent[];
    }>;
  };

  readonly bots: {
    list(opts: { ownerId: string }): DemosBotView[];
    get(opts: { ownerId: string; botId: string }): DemosBotDetailView;
    save(opts: {
      ownerId: string;
      actorId?: string;
      botId: string;
      displayName?: string;
      soul?: string;
      memoryOpsJson?: string;
      skillChangeJson?: string;
    }): DemosBotView;
    update(opts: {
      ownerId: string;
      actorId?: string;
      botId: string;
      displayName?: string;
      soul?: string;
      memoryOpsJson?: string;
      skillChangeJson?: string;
    }): DemosBotView;
    remove(opts: { ownerId: string; botId: string }): { removed: boolean };
    promote(opts: {
      sourceOwnerId: string;
      sourceBotId: string;
      targetOwnerId: string;
      targetBotId: string;
      displayName?: string;
      copyRoutines?: boolean;
    }): DemosBotView;
  };

  readonly skills: {
    list(opts: { ownerId: string; botId: string }): DemosSkillSummary[];
    save(opts: {
      ownerId: string;
      botId: string;
      slug: string;
      name?: string;
      summary?: string;
      steps?: readonly string[];
      markdown?: string;
      restore?: boolean;
    }): DemosSkillSummary[];
    remove(opts: { ownerId: string; botId: string; slug: string }): DemosSkillSummary[];
  };

  readonly memory: {
    list(opts: { ownerId: string; botId: string }): MemoryListItem[];
    apply(opts: {
      ownerId: string;
      botId: string;
      actorId?: string;
      operations: readonly {
        action: "add" | "replace" | "remove";
        scope?: "bot" | "user";
        text?: string;
        oldText?: string;
        until?: string;
      }[];
    }): { ok: true; summary: string } | { ok: false; error: string };
  };

  readonly artifacts: {
    list(opts: { ownerId: string; threadId?: string; botId?: string }): DemosArtifactRecord[];
    get(opts: { artifactId: string; includeContent?: boolean }): {
      artifact: DemosArtifactRecord;
      contentBase64?: string;
      textPreview?: string;
    };
    content(opts: { artifactId: string }): {
      artifactId: string;
      name: string;
      version: number;
      mime: string;
      contentBase64: string;
      textPreview?: string;
    };
    upload(opts: { ownerId: string; botId?: string; threadId?: string; name: string; mime?: string; bytes: Uint8Array }): {
      path: string;
      artifact: DemosArtifactRecord;
    };
  };

  readonly routines: {
    list(opts: { ownerId: string; botId?: string }): DemosRoutineRecord[];
    save(opts: {
      id?: string;
      ownerId: string;
      botId: string;
      name: string;
      prompt: string;
      enabled?: boolean;
      schedule?: string;
      timezone?: string;
      eventType?: string;
    }): DemosRoutineRecord;
    upsert(opts: {
      id?: string;
      ownerId: string;
      botId: string;
      name: string;
      prompt: string;
      enabled?: boolean;
      schedule?: string;
      timezone?: string;
      eventType?: string;
    }): DemosRoutineRecord;
    remove(opts: { ownerId: string; id: string }): { removed: boolean };
    run(opts: { ownerId: string; id: string }): Promise<{ threadId?: string; state: DemosThreadState; skipped?: boolean; reason?: string }>;
    webhook(opts: {
      eventId: string;
      eventType: string;
      seq?: number;
      targetOwnerId?: string;
      targetBotId?: string;
      payload: unknown;
    }): Promise<{ accepted: boolean; matchedCount: number }>;
  };

  readonly devices: {
    pending(opts: { ownerId: string; threadId?: string }): DemosDeviceWorkRecord[];
    submit(opts: {
      workId: string;
      approve?: boolean;
      outcome?: "approved" | "declined" | "sign_failed";
      signedPayloadJson?: string;
      errorReason?: string;
      grantScope?: string;
      actorId?: string;
    }): Promise<DemosDeviceWorkRecord>;
    grants(opts: { ownerId: string; botId?: string }): DemosAgentGrantRecord[];
    revoke(opts: { ownerId: string; grantId: string }): { revoked: boolean };
  };

  private constructor(engine: DemosHarness) {
    this.engine = engine;

    const buildBotView = (ownerId: string, botId: string): DemosBotView => {
      const rec = engine.collab.ensureBot({ ownerId, botId });
      const identity = ensureAgentIdentity(engine.vault, ownerId, botId);
      const memories = engine.memory.listEntries(ownerId, botId, rec.botOnly);
      const routines = engine.routines.listRoutines(ownerId, botId);
      const skills = engine.routines.listSkills(ownerId, botId);
      return {
        botId: rec.botId,
        ownerId: rec.ownerId,
        displayName: rec.displayName,
        agentDid: identity.agentDid,
        botOnly: rec.botOnly,
        memoryCount: memories.length,
        routineCount: routines.length,
        skillCount: skills.length,
        updatedAt: rec.updatedAt,
      };
    };

    const saveBotImpl = (opts: {
      ownerId: string;
      actorId?: string;
      botId: string;
      displayName?: string;
      soul?: string;
      memoryOpsJson?: string;
      skillChangeJson?: string;
    }): DemosBotView => {
      const rec = engine.collab.ensureBot({
        ownerId: opts.ownerId,
        botId: opts.botId,
        ...(opts.displayName !== undefined ? { displayName: opts.displayName } : {}),
        ...(opts.soul !== undefined ? { soul: opts.soul } : {}),
      });
      if (opts.memoryOpsJson?.trim()) {
        const parsedOps = JSON.parse(opts.memoryOpsJson) as {
          action: "add" | "replace" | "remove";
          scope?: "bot" | "user";
          text?: string;
          oldText?: string;
          until?: string;
        }[];
        const res = engine.memory.applyOperations({
          ownerId: opts.ownerId,
          botId: opts.botId,
          botOnly: rec.botOnly,
          actorId: opts.actorId ?? opts.ownerId,
          today: latestEndedDate(new Date()),
          operations: Array.isArray(parsedOps) ? parsedOps : [],
        });
        if (!res.ok) throw new Error(res.error);
      }
      if (opts.skillChangeJson?.trim()) {
        const sc = JSON.parse(opts.skillChangeJson) as {
          slug: string;
          action?: string;
          name?: string;
          summary?: string;
          steps?: string[];
          markdown?: string;
        };
        if (sc?.slug) {
          engine.routines.changeSkill({
            ownerId: opts.ownerId,
            botId: opts.botId,
            slug: sc.slug,
            action: sc.action ?? "upsert",
            ...(sc.name !== undefined ? { name: sc.name } : {}),
            ...(sc.summary !== undefined ? { summary: sc.summary } : {}),
            ...(sc.steps !== undefined ? { steps: sc.steps } : {}),
            ...(sc.markdown !== undefined ? { markdown: sc.markdown } : {}),
          });
        }
      }
      return buildBotView(opts.ownerId, opts.botId);
    };

    const access = <T>(work: () => T) => withDemosAccess(engine.piStorage, work);
    this.threads = {
      list: async ({ ownerId, botId, limit }) => {
        const items = await access(() => engine.collab.listThreads(ownerId, botId, limit));
        const refreshed: DemosThreadSummary[] = [];
        for (const t of items) {
          const state = await engine.computeThreadState(t.threadId);
          const tokens = await engine.threadTokens(t.threadId);
          if (state !== t.state || tokens !== t.tokens) {
            await access(() => engine.collab.updateThreadMeta(t.threadId, { state, tokens }));
          }
          refreshed.push({ ...t, state, tokens });
        }
        return refreshed;
      },
      get: async ({ threadId, afterSeq, beforeSeq, limit }) => {
        const base = await access(() => engine.collab.getThread(threadId));
        if (!base) throw new Error(`Thread ${threadId} not found.`);
        const state = await engine.computeThreadState(threadId);
        const tokens = await engine.threadTokens(threadId);
        return access(() => {
          if (state !== base.state || tokens !== base.tokens) {
            engine.collab.updateThreadMeta(threadId, { state, tokens });
          }
          const page = engine.collab.listMessages(threadId, afterSeq, limit, beforeSeq !== undefined ? { beforeSeq } : undefined);
          return {
            thread: { ...base, state, tokens },
            messages: page.messages.map((m) => sanitizePrivateMemoryMessage(m, shouldRedactMessagePrivateMemory(this, threadId, m))),
            cursor: page.cursor,
            eventCursor: page.eventCursor,
            ...(page.beforeSeq !== undefined ? { beforeSeq: page.beforeSeq } : {}),
            hasMoreBefore: page.hasMoreBefore,
            hasMoreAfter: page.hasMoreAfter,
          };
        });
      },
      create: (opts) =>
        engine.collab.createThread({
          ownerId: opts.ownerId,
          botId: opts.botId?.trim() || "demos",
          ...(opts.title !== undefined ? { title: opts.title } : {}),
          ...(opts.isHome !== undefined ? { isHome: opts.isHome } : {}),
          ...(opts.members !== undefined ? { members: opts.members } : {}),
        }),
      members: ({ threadId, add }) => {
        const base = engine.collab.getThread(threadId);
        if (!base) throw new Error(`Thread ${threadId} not found.`);
        if (add) {
          for (const m of add) {
            engine.collab.addThreadMember({
              threadId,
              memberKind: m.memberKind,
              ownerId: m.ownerId,
              ...(m.botId !== undefined ? { botId: m.botId } : {}),
              ...(m.displayName !== undefined ? { displayName: m.displayName } : {}),
            });
          }
        }
        return engine.collab.listThreadMembers(threadId);
      },
      send: async (opts) => {
        const res = await engine.sendToThread({
          ownerId: opts.ownerId,
          askerId: opts.askerId ?? opts.ownerId,
          text: opts.text,
          ...(opts.botId !== undefined ? { botId: opts.botId } : {}),
          ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
          ...(opts.title !== undefined ? { title: opts.title } : {}),
          ...(opts.soul !== undefined ? { soul: opts.soul } : {}),
          ...(opts.requestId !== undefined ? { requestId: opts.requestId } : {}),
          ...(opts.useHomeThread !== undefined ? { useHomeThread: opts.useHomeThread } : {}),
          ...(opts.whenBusy !== undefined ? { whenBusy: opts.whenBusy } : {}),
          ...(opts.artifactIds !== undefined ? { artifactIds: opts.artifactIds } : {}),
          ...(opts.inlineAttachments !== undefined ? { inlineAttachments: opts.inlineAttachments } : {}),
          ...(opts.cardFeedback !== undefined ? { cardFeedback: opts.cardFeedback } : {}),
          ...(opts.originKind !== undefined ? { originKind: opts.originKind } : {}),
          ...(opts.originRoutineId !== undefined ? { originRoutineId: opts.originRoutineId } : {}),
          ...(opts.originTriggerJson !== undefined ? { originTriggerJson: opts.originTriggerJson } : {}),
          ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
        });
        return { threadId: res.threadId, state: res.state };
      },
      stop: ({ threadId }) => engine.stopThread(threadId),
      answer: (opts) => engine.answerQuestion(opts),
      subscribe: async ({ threadId, afterSeq, afterEventSeq, limit }) => {
        const base = await access(() => engine.collab.getThread(threadId));
        if (!base) throw new Error(`Thread ${threadId} not found.`);
        const state = await engine.computeThreadState(threadId);
        const tokens = await engine.threadTokens(threadId);
        return access(() => {
          if (state !== base.state || tokens !== base.tokens) {
            engine.collab.updateThreadMeta(threadId, { state, tokens });
          }
          const effectiveLimit = limit ?? 200;
          const page =
            afterEventSeq !== undefined
              ? engine.collab.listMessages(threadId, undefined, effectiveLimit, { afterEventSeq })
              : engine.collab.listMessages(threadId, afterSeq, effectiveLimit);
          const events = engine.collab.listThreadEvents(threadId, afterEventSeq ?? afterSeq ?? 0, effectiveLimit);
          let cursor = page.eventCursor;
          for (const ev of events) {
            if (ev.eventSeq > cursor) cursor = ev.eventSeq;
          }
          return {
            threadId: base.threadId,
            state,
            cursor,
            messages: page.messages.map((m) => sanitizePrivateMemoryMessage(m, shouldRedactMessagePrivateMemory(this, threadId, m))),
            events: events.map((ev) => sanitizePrivateMemoryEvent(ev, shouldRedactMessagePrivateMemory(this, threadId, ev.message))),
          };
        });
      },
    };

    this.bots = {
      list: ({ ownerId }) => engine.collab.listBots(ownerId).map((b) => buildBotView(ownerId, b.botId)),
      get: ({ ownerId, botId }) => {
        const rec = engine.collab.ensureBot({ ownerId, botId });
        const bot = buildBotView(ownerId, botId);
        return {
          bot,
          soul: rec.soul,
          memories: engine.memory.listEntries(ownerId, botId, rec.botOnly),
          skills: engine.routines.listSkills(ownerId, botId),
        };
      },
      save: saveBotImpl,
      update: saveBotImpl,
      remove: ({ ownerId, botId }) => ({ removed: engine.collab.removeBot(ownerId, botId) }),
      promote: (opts) => {
        const src = engine.collab.ensureBot({ ownerId: opts.sourceOwnerId, botId: opts.sourceBotId });
        engine.collab.ensureBot({
          ownerId: opts.targetOwnerId,
          botId: opts.targetBotId,
          displayName: opts.displayName?.trim() || src.displayName,
          soul: src.soul,
          ...(src.model !== undefined ? { model: src.model } : {}),
          botOnly: true,
          promotedFromOwnerId: opts.sourceOwnerId,
          promotedFromBotId: opts.sourceBotId,
        });
        engine.routines.copyCustomSkills(opts.sourceOwnerId, opts.sourceBotId, opts.targetOwnerId, opts.targetBotId);
        if (opts.copyRoutines) {
          for (const r of engine.routines.listRoutines(opts.sourceOwnerId, opts.sourceBotId)) {
            engine.routines.upsertRoutine({
              ownerId: opts.targetOwnerId,
              botId: opts.targetBotId,
              name: r.name,
              prompt: r.prompt,
              enabled: r.enabled,
              ...(r.schedule !== undefined ? { schedule: r.schedule } : {}),
              timezone: r.timezone,
              ...(r.eventType !== undefined ? { eventType: r.eventType } : {}),
            });
          }
        }
        return buildBotView(opts.targetOwnerId, opts.targetBotId);
      },
    };

    this.skills = {
      list: ({ ownerId, botId }) => engine.routines.listSkills(ownerId, botId),
      save: (opts) =>
        engine.routines.changeSkill({
          ownerId: opts.ownerId,
          botId: opts.botId,
          slug: opts.slug,
          action: opts.restore ? "restore" : "upsert",
          ...(opts.name !== undefined ? { name: opts.name } : {}),
          ...(opts.summary !== undefined ? { summary: opts.summary } : {}),
          ...(opts.steps !== undefined ? { steps: opts.steps } : {}),
          ...(opts.markdown !== undefined ? { markdown: opts.markdown } : {}),
        }),
      remove: ({ ownerId, botId, slug }) =>
        engine.routines.changeSkill({
          ownerId,
          botId,
          slug,
          action: "delete",
        }),
    };

    this.memory = {
      list: ({ ownerId, botId }) => {
        const rec = engine.collab.ensureBot({ ownerId, botId });
        return engine.memory.listEntries(ownerId, botId, rec.botOnly);
      },
      apply: (opts) => {
        const rec = engine.collab.ensureBot({ ownerId: opts.ownerId, botId: opts.botId });
        return engine.memory.applyOperations({
          ownerId: opts.ownerId,
          botId: opts.botId,
          botOnly: rec.botOnly,
          actorId: opts.actorId ?? opts.ownerId,
          today: latestEndedDate(new Date()),
          operations: opts.operations,
        });
      },
    };

    this.artifacts = {
      list: (opts) => engine.artifactsAndQuestions.listArtifacts(opts),
      get: ({ artifactId, includeContent }) => {
        if (!includeContent) {
          const artifact = engine.artifactsAndQuestions.getArtifact(artifactId);
          if (!artifact) throw new Error(`Artifact ${artifactId} not found.`);
          return { artifact };
        }
        const loaded = engine.artifactsAndQuestions.readArtifactBytes(artifactId);
        if (!loaded) throw new Error(`Artifact ${artifactId} not found.`);
        const contentBase64 = Buffer.from(loaded.bytes).toString("base64");
        const textPreview = isTextMime(loaded.artifact.mime) ? Buffer.from(loaded.bytes).toString("utf8").slice(0, 262_144) : undefined;
        return {
          artifact: loaded.artifact,
          contentBase64,
          ...(textPreview !== undefined ? { textPreview } : {}),
        };
      },
      content: ({ artifactId }) => {
        const loaded = engine.artifactsAndQuestions.readArtifactBytes(artifactId);
        if (!loaded) throw new Error(`Artifact ${artifactId} not found.`);
        const contentBase64 = Buffer.from(loaded.bytes).toString("base64");
        const textPreview = isTextMime(loaded.artifact.mime) ? Buffer.from(loaded.bytes).toString("utf8").slice(0, 262_144) : undefined;
        return {
          artifactId: loaded.artifact.artifactId,
          name: loaded.artifact.name,
          version: loaded.artifact.version,
          mime: loaded.artifact.mime,
          contentBase64,
          ...(textPreview !== undefined ? { textPreview } : {}),
        };
      },
      upload: (opts) => {
        const botId = opts.botId?.trim() || "demos";
        const cleanName = basename(opts.name.trim() || "upload.bin");
        const relPath = join("inputs", cleanName);
        engine.vmPool.writeWorkspaceFile({ ownerId: opts.ownerId, botId }, relPath, opts.bytes);
        const threadId = opts.threadId?.trim() || engine.collab.createThread({ ownerId: opts.ownerId, botId, isHome: true }).threadId;
        const artifact = engine.artifactsAndQuestions.saveArtifact({
          ownerId: opts.ownerId,
          threadId,
          botId,
          name: cleanName,
          artifactKind: "input",
          ...(opts.mime !== undefined ? { mime: opts.mime } : {}),
          bytes: opts.bytes,
          emitBlock: false,
        });
        return { path: relPath, artifact };
      },
    };

    const saveRoutine = (opts: {
      id?: string;
      ownerId: string;
      botId: string;
      name: string;
      prompt: string;
      enabled?: boolean;
      schedule?: string;
      timezone?: string;
      eventType?: string;
    }) => engine.routines.upsertRoutine(opts);

    this.routines = {
      list: ({ ownerId, botId }) => engine.routines.listRoutines(ownerId, botId),
      save: saveRoutine,
      upsert: saveRoutine,
      remove: ({ ownerId, id }) => ({ removed: engine.routines.removeRoutine(ownerId, id) }),
      run: ({ ownerId, id }) => engine.routines.runRoutineNow(ownerId, id),
      webhook: (opts) => engine.routines.ingestWebhook(opts),
    };

    this.devices = {
      pending: ({ ownerId, threadId }) => engine.toolGate.listPendingDeviceWork(ownerId, threadId),
      submit: (opts) => engine.toolGate.submitDeviceWork(opts),
      grants: ({ ownerId, botId }) => engine.toolGate.listGrants(ownerId, botId),
      revoke: ({ ownerId, grantId }) => ({ revoked: engine.toolGate.revokeGrant(ownerId, grantId) }),
    };
  }

  static async open(opts: DemosHarnessOptions): Promise<DemosServer> {
    const engine = await DemosHarness.open(opts);
    return new DemosServer(engine);
  }

  registerMcpServer(spec: McpConnectorSpec): () => void {
    return this.engine.toolGate.registerMcpServer(spec);
  }

  waitForThreadIdle(threadId: string): Promise<DemosThreadState> {
    return this.engine.waitForThreadIdle(threadId);
  }

  close(): Promise<void> {
    return this.engine.close();
  }
}

export function createDemosSseStream(
  server: DemosServer,
  threadId: string,
  afterEventSeq?: number,
  redactMessage?: (message?: Pick<DemosThreadMessage, "authorId" | "authorBotId">) => boolean,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let disposeListener: (() => void) | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const shouldRedact = (message?: Pick<DemosThreadMessage, "authorId" | "authorBotId">) =>
    redactMessage ? redactMessage(message) : shouldRedactMessagePrivateMemory(server, threadId, message);

  const cleanup = () => {
    closed = true;
    if (disposeListener) {
      disposeListener();
      disposeListener = undefined;
    }
    if (heartbeatTimer !== undefined) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        let cursor = afterEventSeq ?? 0;
        let ready = false;
        const buffered: DemosThreadEvent[] = [];
        const pushEvent = (ev: DemosThreadEvent, state?: DemosThreadState) => {
          if (closed || ev.eventSeq <= cursor) return;
          cursor = ev.eventSeq;
          const safeEv = sanitizePrivateMemoryEvent(ev, shouldRedact(ev.message));
          const frame = safeEv.message
            ? JSON.stringify({ ...safeEv.message, eventType: safeEv.eventType, ...(state ? { state } : {}), cursor: safeEv.eventSeq })
            : JSON.stringify({ ...safeEv, ...(state ? { state } : {}), cursor: safeEv.eventSeq });
          try {
            controller.enqueue(encoder.encode(`event: message\ndata: ${frame}\n\n`));
          } catch {
            cleanup();
          }
        };

        disposeListener = server.engine.collab.onThreadEvent(threadId, (ev) => {
          if (closed) return;
          if (!ready) {
            buffered.push(ev);
            return;
          }
          pushEvent(ev);
        });

        const sub = await server.threads.subscribe({
          threadId,
          ...(afterEventSeq !== undefined ? { afterEventSeq } : {}),
        });
        if (afterEventSeq !== undefined) {
          for (const ev of sub.events) {
            pushEvent(ev, sub.state);
          }
        } else {
          for (const msg of sub.messages) {
            if (closed) return;
            const safeMsg = sanitizePrivateMemoryMessage(msg, shouldRedact(msg));
            const evSeq = Math.max(safeMsg.eventSeq, safeMsg.seq);
            const frame = JSON.stringify({ ...safeMsg, state: sub.state, cursor: evSeq });
            controller.enqueue(encoder.encode(`event: message\ndata: ${frame}\n\n`));
            cursor = Math.max(cursor, evSeq);
          }
          cursor = Math.max(cursor, sub.cursor);
        }
        ready = true;
        for (const ev of buffered) pushEvent(ev);
        buffered.length = 0;

        heartbeatTimer = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
          } catch {
            cleanup();
          }
        }, 15_000);
        heartbeatTimer.unref?.();
      } catch (err) {
        if (!closed) {
          const message = err instanceof Error ? err.message : String(err);
          controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ threadId, error: message })}\n\n`));
          cleanup();
          try {
            controller.close();
          } catch {}
        }
      }
    },
    cancel() {
      cleanup();
    },
  });
}

class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
};

async function readBoundedBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  const lenRaw = req.headers.get("content-length");
  if (lenRaw !== null) {
    const declared = Number(lenRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Refused(413, `Request body exceeds ${maxBytes} bytes.`);
    }
  }
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Refused(413, `Request body exceeds ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function threadAccess(server: DemosServer, callerId: string, actsFor?: ActsFor) {
  const { collab, artifactsAndQuestions, toolGate } = server.engine;
  const mayActFor = (ownerId: string): boolean => ownerId === callerId || (actsFor ? actsFor(callerId, ownerId) : false);
  const member = (threadId: string): DemosThreadSummary => {
    const thread = collab.getThread(threadId);
    if (!thread || (!mayActFor(thread.ownerId) && !collab.isInThread(threadId, callerId))) {
      throw new Refused(404, `Thread ${threadId} not found.`);
    }
    return thread;
  };
  return {
    member,
    owner(threadId: string): void {
      if (!mayActFor(member(threadId).ownerId)) throw new Refused(403, "Only the owner of this thread can do that.");
    },
    artifact(artifactId: string): void {
      const artifact = artifactsAndQuestions.getArtifact(artifactId);
      if (artifact && (mayActFor(artifact.ownerId) || collab.isInThread(artifact.threadId, callerId))) return;
      throw new Refused(404, `Artifact ${artifactId} not found.`);
    },
    deviceWork(workId: string): void {
      const work = toolGate.getDeviceWork(workId);
      if (!work || !mayActFor(work.ownerId)) throw new Refused(404, `DeviceWork ${workId} not found.`);
    },
    self(ownerId: unknown): string {
      if (typeof ownerId === "string" && ownerId.trim() && !mayActFor(ownerId.trim())) {
        throw new Refused(403, "This belongs to someone else.");
      }
      return typeof ownerId === "string" && ownerId.trim() ? ownerId.trim() : callerId;
    },
  };
}

/**
 * The server over HTTP. `resolveCallerId` proves who asks: without it nothing is answered. A caller reaches their own
 * Bots, authorized city Bots (`actsFor`), and the threads they or their Bots are in.
 */
export function createDemosHttpHandler(
  server: DemosServer,
  resolveCallerId: (req: Request) => Promise<string | undefined> | string | undefined,
  opts: DemosHttpHandlerOptions = {},
): (req: Request) => Promise<Response> {
  const maxJsonBytes = opts.maxJsonBytes ?? DEFAULT_HTTP_JSON_MAX_BYTES;
  const maxStreamUploadBytes = opts.maxStreamUploadBytes ?? DEFAULT_HTTP_STREAM_UPLOAD_MAX_BYTES;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  const enforceAllowance = (ownerId: string, askerId: string): void => {
    if (!opts.checkAllowance) return;
    try {
      opts.checkAllowance(ownerId, askerId);
    } catch (err) {
      const word = err && typeof err === "object" && "word" in err ? String((err as { word?: unknown }).word) : "";
      throw new Refused(word === "full" ? 429 : 403, err instanceof Error ? err.message : String(err));
    }
  };

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url, "http://127.0.0.1");
    const callerId = await resolveCallerId(req);
    if (!callerId) return json(401, { error: "Sign in first." });
    const access = threadAccess(server, callerId, opts.actsFor);
    const segments = url.pathname
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean);
    const tail = segments[segments.length - 1] ?? "";
    const prev = segments[segments.length - 2] ?? "";

    try {
      if (req.method === "GET" && tail === "events" && prev) {
        access.member(prev);
        const afterRaw = url.searchParams.get("afterEventSeq") ?? url.searchParams.get("afterSeq");
        const afterEventSeq = afterRaw !== null ? Number(afterRaw) : undefined;
        const stream = createDemosSseStream(
          server,
          prev,
          afterEventSeq !== undefined && Number.isFinite(afterEventSeq) ? afterEventSeq : undefined,
          (message) =>
            shouldRedactMessagePrivateMemory(server, prev, message, {
              callerId,
              ...(opts.actsFor ? { actsFor: opts.actsFor } : {}),
            }),
        );
        return new Response(stream, { status: 200, headers: SSE_HEADERS });
      }

      if (req.method === "GET" && tail === "live" && prev) {
        access.owner(prev);
        const from = url.searchParams.get("from");
        const stream = await openLiveView(server.engine, prev, from === null ? undefined : Number(from));
        return new Response(stream, { status: 200, headers: SSE_HEADERS });
      }

      if (req.method !== "POST") {
        return json(405, { error: "Method not allowed" });
      }

      const action = `${prev}.${tail}`;
      const contentType = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

      if (action === "artifacts.upload" && contentType !== "application/json") {
        const ownerId = access.self(url.searchParams.get("ownerId") ?? url.searchParams.get("owner") ?? undefined);
        const requestedThread = url.searchParams.get("threadId")?.trim() || "";
        const existingThread = requestedThread ? access.member(requestedThread) : undefined;
        const botId = url.searchParams.get("botId")?.trim() || url.searchParams.get("bot")?.trim() || existingThread?.botId || "demos";
        const threadId = requestedThread || server.threads.create({ ownerId, botId, isHome: true }).threadId;
        const name = url.searchParams.get("name")?.trim() || req.headers.get("x-demos-name")?.trim() || "upload.bin";
        const mime = url.searchParams.get("mime")?.trim() || contentType || "application/octet-stream";
        const declaredLength = req.headers.get("content-length");
        if (declaredLength !== null && Number(declaredLength) > maxStreamUploadBytes) {
          throw new Refused(413, `Single HTTP upload exceeds ${maxStreamUploadBytes} bytes; use chunked artifacts-upload.`);
        }
        if (opts.uploadStream && req.body) {
          try {
            return json(
              200,
              await opts.uploadStream({ ownerId, botId, threadId, name, mime, body: req.body, maxBytes: maxStreamUploadBytes }),
            );
          } catch (err) {
            const word = err && typeof err === "object" && "word" in err ? String((err as { word?: unknown }).word) : "";
            if (word === "big") throw new Refused(413, err instanceof Error ? err.message : String(err));
            throw err;
          }
        }
        const bytes = await readBoundedBytes(req, maxStreamUploadBytes);
        return json(200, server.artifacts.upload({ ownerId, botId, threadId, name, mime, bytes }));
      }

      const rawBytes = await readBoundedBytes(req, maxJsonBytes);
      let body: Record<string, unknown> = {};
      if (rawBytes.byteLength > 0) {
        try {
          const parsed: unknown = JSON.parse(new TextDecoder().decode(rawBytes));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            body = parsed as Record<string, unknown>;
          }
        } catch {
          return json(400, { error: "Invalid JSON body." });
        }
      }

      const ownerId = access.self(body.ownerId ?? body.owner);
      const threadId = typeof body.threadId === "string" ? body.threadId : "";

      switch (action) {
        case "threads.list":
          return json(200, {
            threads: await server.threads.list({
              ownerId,
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
              ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
            }),
          });
        case "threads.entries":
          access.owner(threadId);
          return json(200, await readLiveEntries(server.engine, threadId, body.query, body.limit));
        case "threads.get": {
          access.member(threadId);
          const got = await server.threads.get({
            threadId,
            ...(typeof body.afterSeq === "number" ? { afterSeq: body.afterSeq } : {}),
            ...(typeof body.beforeSeq === "number" ? { beforeSeq: body.beforeSeq } : {}),
            ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
          });
          const viewer = { callerId, ...(opts.actsFor ? { actsFor: opts.actsFor } : {}) };
          return json(200, {
            ...got,
            messages: got.messages.map((m) =>
              sanitizePrivateMemoryMessage(m, shouldRedactMessagePrivateMemory(server, threadId, m, viewer)),
            ),
          });
        }
        case "threads.create":
          return json(200, {
            thread: server.threads.create({
              ownerId,
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
              ...(typeof body.title === "string" ? { title: body.title } : {}),
              ...(typeof body.isHome === "boolean" ? { isHome: body.isHome } : {}),
            }),
          });
        case "threads.members": {
          const thread = access.member(threadId);
          const add = ((Array.isArray(body.add) ? body.add : []) as readonly Partial<DemosThreadMember>[]).map((m) => {
            const name = typeof m.displayName === "string" ? { displayName: m.displayName } : {};
            if (m.memberKind === "bot") {
              return { memberKind: "bot" as const, ownerId: access.self(m.ownerId), botId: String(m.botId ?? "demos"), ...name };
            }
            if (thread.ownerId !== callerId && !(opts.actsFor?.(callerId, thread.ownerId) ?? false)) {
              throw new Refused(403, "Only the owner of this thread can add people.");
            }
            if (!m.ownerId) throw new Error("A person to add needs an ownerId.");
            return { memberKind: "user" as const, ownerId: String(m.ownerId), ...name };
          });
          return json(200, {
            members: server.threads.members({
              threadId,
              add,
            }),
          });
        }
        case "threads.send": {
          const targetOwner = threadId ? (server.engine.collab.getThread(threadId)?.ownerId ?? ownerId) : ownerId;
          enforceAllowance(targetOwner, callerId);
          const explicitBot =
            typeof body.botId === "string" && body.botId.trim()
              ? body.botId.trim()
              : typeof body.bot === "string" && body.bot.trim()
                ? body.bot.trim()
                : undefined;
          return json(
            200,
            await server.threads.send({
              ownerId,
              askerId: callerId,
              text: String(body.text ?? ""),
              ...(explicitBot !== undefined ? { botId: explicitBot } : {}),
              ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
              ...(typeof body.title === "string" ? { title: body.title } : {}),
              ...(typeof body.soul === "string" ? { soul: body.soul } : {}),
              ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}),
              ...(Array.isArray(body.artifactIds) ? { artifactIds: body.artifactIds.map(String) } : {}),
              ...(Array.isArray(body.inlineAttachments)
                ? { inlineAttachments: body.inlineAttachments as readonly DemosInlineAttachment[] }
                : {}),
              ...(typeof body.cardFeedback === "string" ? { cardFeedback: body.cardFeedback } : {}),
            }),
          );
        }
        case "threads.stop":
          access.owner(threadId);
          return json(200, await server.threads.stop({ threadId }));
        case "threads.answer":
          access.owner(threadId);
          return json(
            200,
            await server.threads.answer({
              threadId,
              questionId: String(body.questionId ?? ""),
              answer: String(body.answer ?? ""),
            }),
          );
        case "threads.subscribe": {
          access.member(threadId);
          const sub = await server.threads.subscribe({
            threadId,
            ...(typeof body.afterSeq === "number" ? { afterSeq: body.afterSeq } : {}),
            ...(typeof body.afterEventSeq === "number" ? { afterEventSeq: body.afterEventSeq } : {}),
            ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
          });
          const viewer = { callerId, ...(opts.actsFor ? { actsFor: opts.actsFor } : {}) };
          return json(200, {
            ...sub,
            messages: sub.messages.map((m) =>
              sanitizePrivateMemoryMessage(m, shouldRedactMessagePrivateMemory(server, threadId, m, viewer)),
            ),
            events: sub.events.map((ev) =>
              sanitizePrivateMemoryEvent(ev, shouldRedactMessagePrivateMemory(server, threadId, ev.message, viewer)),
            ),
          });
        }
        case "bots.list":
          return json(200, { bots: server.bots.list({ ownerId }) });
        case "bots.get":
          return json(200, server.bots.get({ ownerId, botId: String(body.botId ?? "demos") }));
        case "bots.save":
        case "bots.update":
          return json(200, {
            bot: server.bots.save({
              ownerId,
              actorId: callerId,
              botId: String(body.botId ?? "demos"),
              ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
              ...(typeof body.soul === "string" ? { soul: body.soul } : {}),
              ...(typeof body.memoryOpsJson === "string" ? { memoryOpsJson: body.memoryOpsJson } : {}),
              ...(typeof body.skillChangeJson === "string" ? { skillChangeJson: body.skillChangeJson } : {}),
            }),
          });
        case "bots.remove":
          return json(200, server.bots.remove({ ownerId, botId: String(body.botId ?? "") }));
        case "bots.promote":
          return json(200, {
            bot: server.bots.promote({
              sourceOwnerId: access.self(body.sourceOwnerId),
              sourceBotId: String(body.sourceBotId ?? "demos"),
              targetOwnerId: access.self(body.targetOwnerId),
              targetBotId: String(body.targetBotId ?? ""),
              ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
              ...(typeof body.copyRoutines === "boolean" ? { copyRoutines: body.copyRoutines } : {}),
            }),
          });
        case "skills.list":
          return json(200, { skills: server.skills.list({ ownerId, botId: String(body.botId ?? "demos") }) });
        case "skills.save":
          return json(200, {
            skills: server.skills.save({
              ownerId,
              botId: String(body.botId ?? "demos"),
              slug: String(body.slug ?? ""),
              ...(typeof body.name === "string" ? { name: body.name } : {}),
              ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
              ...(Array.isArray(body.steps) ? { steps: body.steps.map(String) } : {}),
              ...(typeof body.markdown === "string" ? { markdown: body.markdown } : {}),
              ...(typeof body.restore === "boolean" ? { restore: body.restore } : {}),
            }),
          });
        case "skills.remove":
          return json(200, {
            skills: server.skills.remove({
              ownerId,
              botId: String(body.botId ?? "demos"),
              slug: String(body.slug ?? ""),
            }),
          });
        case "memory.list":
          return json(200, { memories: server.memory.list({ ownerId, botId: String(body.botId ?? "demos") }) });
        case "artifacts.list":
          if (threadId) access.member(threadId);
          return json(200, {
            artifacts: server.artifacts.list({
              ownerId,
              ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
            }),
          });
        case "artifacts.get":
          access.artifact(String(body.artifactId ?? ""));
          return json(
            200,
            server.artifacts.get({
              artifactId: String(body.artifactId ?? ""),
              ...(typeof body.includeContent === "boolean" ? { includeContent: body.includeContent } : {}),
            }),
          );
        case "artifacts.content":
          access.artifact(String(body.artifactId ?? ""));
          return json(200, server.artifacts.content({ artifactId: String(body.artifactId ?? "") }));
        case "artifacts.upload": {
          const existingThread = threadId ? access.member(threadId) : undefined;
          const explicitBot =
            typeof body.botId === "string" && body.botId.trim()
              ? body.botId.trim()
              : typeof body.bot === "string" && body.bot.trim()
                ? body.bot.trim()
                : existingThread?.botId;
          return json(
            200,
            server.artifacts.upload({
              ownerId,
              ...(explicitBot !== undefined ? { botId: explicitBot } : {}),
              ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
              name: String(body.name ?? "upload.bin"),
              ...(typeof body.mime === "string" ? { mime: body.mime } : {}),
              bytes: Buffer.from(String(body.contentBase64 ?? ""), "base64"),
            }),
          );
        }
        case "routines.list":
          return json(200, {
            routines: server.routines.list({
              ownerId,
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
            }),
          });
        case "routines.save":
        case "routines.upsert":
          return json(200, {
            routine: server.routines.save({
              ...(typeof body.id === "string" ? { id: body.id } : {}),
              ownerId,
              botId: String(body.botId ?? "demos"),
              name: String(body.name ?? ""),
              prompt: String(body.prompt ?? ""),
              ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
              ...(typeof body.schedule === "string" ? { schedule: body.schedule } : {}),
              ...(typeof body.timezone === "string" ? { timezone: body.timezone } : {}),
              ...(typeof body.eventType === "string" ? { eventType: body.eventType } : {}),
            }),
          });
        case "routines.remove":
          return json(200, server.routines.remove({ ownerId, id: String(body.id ?? "") }));
        case "routines.run":
          enforceAllowance(ownerId, callerId);
          return json(200, await server.routines.run({ ownerId, id: String(body.id ?? "") }));
        case "routines.webhook":
          return json(
            200,
            await server.routines.webhook({
              eventId: typeof body.eventId === "string" && body.eventId.trim() ? `${callerId}:${body.eventId.trim()}` : "",
              eventType: String(body.eventType ?? ""),
              ...(typeof body.seq === "number" ? { seq: body.seq } : {}),
              targetOwnerId: access.self(body.targetOwnerId),
              ...(typeof body.targetBotId === "string" ? { targetBotId: body.targetBotId } : {}),
              payload: body.payload,
            }),
          );
        case "devices.pending":
          return json(200, {
            items: server.devices.pending({
              ownerId,
              ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
            }),
          });
        case "devices.submit": {
          access.deviceWork(String(body.workId ?? ""));
          const outcome =
            body.outcome === "approved" || body.outcome === "declined" || body.outcome === "sign_failed" ? body.outcome : undefined;
          return json(200, {
            item: await server.devices.submit({
              workId: String(body.workId ?? ""),
              ...(typeof body.approve === "boolean" ? { approve: body.approve } : {}),
              ...(outcome !== undefined ? { outcome } : {}),
              ...(typeof body.signedPayloadJson === "string" ? { signedPayloadJson: body.signedPayloadJson } : {}),
              ...(typeof body.errorReason === "string" ? { errorReason: body.errorReason } : {}),
              ...(typeof body.grantScope === "string" ? { grantScope: body.grantScope } : {}),
              actorId: callerId,
            }),
          });
        }
        case "devices.grants":
          return json(200, {
            grants: server.devices.grants({
              ownerId,
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
            }),
          });
        case "devices.revoke":
          return json(200, server.devices.revoke({ ownerId, grantId: String(body.grantId ?? "") }));
        default:
          return json(404, { error: `Unknown demos endpoint: ${action}` });
      }
    } catch (err) {
      if (err instanceof Refused) return json(err.status, { error: err.message });
      if (isRequestConflictError(err)) {
        return json(409, { error: err instanceof Error ? err.message : "The requestId was already used with different arguments." });
      }
      return json(400, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}
