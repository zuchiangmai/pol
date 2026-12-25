import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { latestEndedDate } from "rakazo-memory";
import type { DemosThreadMember, DemosThreadMessage, DemosThreadState, DemosThreadSummary } from "./collab.ts";
import { DemosHarness, type DemosHarnessOptions } from "./harness.ts";
import { openLiveView, readLiveEntries } from "./live-view.ts";
import type { MemoryListItem } from "./memory/index.ts";
import type { DemosRoutineRecord, DemosSkillSummary } from "./routines.ts";
import { type DemosAgentGrantRecord, type DemosDeviceWorkRecord, ensureAgentIdentity, type McpConnectorSpec } from "./tool-gate.ts";
import type { DemosArtifactRecord } from "./tools.ts";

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
    get(opts: {
      threadId: string;
      afterSeq?: number;
      limit?: number;
    }): Promise<{ thread: DemosThreadSummary; messages: DemosThreadMessage[]; cursor: number }>;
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
      soul?: string;
      requestId?: string;
    }): Promise<{ threadId: string; state: DemosThreadState }>;
    stop(opts: { threadId: string }): Promise<{ threadId: string; state: DemosThreadState }>;
    answer(opts: { threadId: string; questionId: string; answer: string }): Promise<{ threadId: string; state: DemosThreadState }>;
    subscribe(opts: {
      threadId: string;
      afterSeq?: number;
    }): Promise<{ threadId: string; state: DemosThreadState; cursor: number; messages: DemosThreadMessage[] }>;
  };

  readonly bots: {
    list(opts: { ownerId: string }): DemosBotView[];
    get(opts: { ownerId: string; botId: string }): DemosBotDetailView;
    update(opts: {
      ownerId: string;
      actorId?: string;
      botId: string;
      displayName?: string;
      soul?: string;
      memoryOpsJson?: string;
      skillChangeJson?: string;
    }): DemosBotView;
    promote(opts: {
      sourceOwnerId: string;
      sourceBotId: string;
      targetOwnerId: string;
      targetBotId: string;
      displayName?: string;
      copyRoutines?: boolean;
    }): DemosBotView;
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
    run(opts: { ownerId: string; id: string }): Promise<{ threadId?: string; state: DemosThreadState; skipped?: boolean }>;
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
    submit(opts: { workId: string; approve: boolean; signedPayloadJson?: string; grantScope?: string }): Promise<DemosDeviceWorkRecord>;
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

    this.threads = {
      list: async ({ ownerId, botId, limit }) => {
        const items = engine.collab.listThreads(ownerId, botId, limit);
        const refreshed: DemosThreadSummary[] = [];
        for (const t of items) {
          const state = await engine.computeThreadState(t.threadId);
          const tokens = await engine.threadTokens(t.threadId);
          if (state !== t.state || tokens !== t.tokens) {
            engine.collab.updateThreadMeta(t.threadId, { state, tokens });
          }
          refreshed.push({ ...t, state, tokens });
        }
        return refreshed;
      },
      get: async ({ threadId, afterSeq, limit }) => {
        const base = engine.collab.getThread(threadId);
        if (!base) throw new Error(`Thread ${threadId} not found.`);
        const state = await engine.computeThreadState(threadId);
        const tokens = await engine.threadTokens(threadId);
        if (state !== base.state || tokens !== base.tokens) {
          engine.collab.updateThreadMeta(threadId, { state, tokens });
        }
        const { messages, cursor } = engine.collab.listMessages(threadId, afterSeq, limit);
        return {
          thread: { ...base, state, tokens },
          messages,
          cursor,
        };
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
          ...(opts.soul !== undefined ? { soul: opts.soul } : {}),
          ...(opts.requestId !== undefined ? { requestId: opts.requestId } : {}),
        });
        return { threadId: res.threadId, state: res.state };
      },
      stop: ({ threadId }) => engine.stopThread(threadId),
      answer: (opts) => engine.answerQuestion(opts),
      subscribe: async ({ threadId, afterSeq }) => {
        const view = await this.threads.get({
          threadId,
          ...(afterSeq !== undefined ? { afterSeq } : {}),
        });
        return {
          threadId: view.thread.threadId,
          state: view.thread.state,
          cursor: view.cursor,
          messages: view.messages,
        };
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
      update: (opts) => {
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
      },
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
        const ws = engine.vmPool.botWorkspaceDir(opts.ownerId, botId);
        const relPath = join("inputs", cleanName);
        writeFileSync(join(ws, relPath), opts.bytes);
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

    this.routines = {
      list: ({ ownerId, botId }) => engine.routines.listRoutines(ownerId, botId),
      upsert: (opts) => engine.routines.upsertRoutine(opts),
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

export function createDemosSseStream(server: DemosServer, threadId: string, afterSeq?: number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let disposeListener: (() => void) | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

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
        const initial = await server.threads.get({
          threadId,
          ...(afterSeq !== undefined ? { afterSeq } : {}),
        });
        let cursor = initial.cursor;
        for (const msg of initial.messages) {
          if (closed) return;
          const frame = JSON.stringify({ ...msg, state: initial.thread.state, cursor: msg.seq });
          controller.enqueue(encoder.encode(`event: message\ndata: ${frame}\n\n`));
          cursor = Math.max(cursor, msg.seq);
        }

        disposeListener = server.engine.collab.onThreadMessage(threadId, (msg) => {
          if (closed || msg.seq <= cursor) return;
          cursor = msg.seq;
          const frame = JSON.stringify({ ...msg, cursor });
          try {
            controller.enqueue(encoder.encode(`event: message\ndata: ${frame}\n\n`));
          } catch {
            cleanup();
          }
        });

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

function threadAccess(server: DemosServer, callerId: string) {
  const { collab, artifactsAndQuestions, toolGate } = server.engine;
  const member = (threadId: string): DemosThreadSummary => {
    const thread = collab.getThread(threadId);
    if (!thread || !collab.isInThread(threadId, callerId)) throw new Refused(404, `Thread ${threadId} not found.`);
    return thread;
  };
  return {
    member,
    owner(threadId: string): void {
      if (member(threadId).ownerId !== callerId) throw new Refused(403, "Only the owner of this thread can do that.");
    },
    artifact(artifactId: string): void {
      const artifact = artifactsAndQuestions.getArtifact(artifactId);
      if (artifact && (artifact.ownerId === callerId || collab.isInThread(artifact.threadId, callerId))) return;
      throw new Refused(404, `Artifact ${artifactId} not found.`);
    },
    deviceWork(workId: string): void {
      if (toolGate.getDeviceWork(workId)?.ownerId !== callerId) throw new Refused(404, `DeviceWork ${workId} not found.`);
    },
    self(ownerId: unknown): string {
      if (typeof ownerId === "string" && ownerId.trim() && ownerId.trim() !== callerId) {
        throw new Refused(403, "This belongs to someone else.");
      }
      return callerId;
    },
  };
}

/**
 * The server over HTTP. `resolveCallerId` proves who asks: without it nothing is answered. A caller reaches their own
 * Bots, and the threads they or their Bots are in.
 */
export function createDemosHttpHandler(
  server: DemosServer,
  resolveCallerId: (req: Request) => Promise<string | undefined> | string | undefined,
): (req: Request) => Promise<Response> {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url, "http://127.0.0.1");
    const callerId = await resolveCallerId(req);
    if (!callerId) return json(401, { error: "Sign in first." });
    const access = threadAccess(server, callerId);
    const segments = url.pathname
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean);
    const tail = segments[segments.length - 1] ?? "";
    const prev = segments[segments.length - 2] ?? "";

    try {
      if (req.method === "GET" && tail === "events" && prev) {
        access.member(prev);
        const afterRaw = url.searchParams.get("afterSeq");
        const afterSeq = afterRaw !== null ? Number(afterRaw) : undefined;
        const stream = createDemosSseStream(server, prev, afterSeq !== undefined && Number.isFinite(afterSeq) ? afterSeq : undefined);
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

      const body = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
      const ownerId = access.self(body.ownerId);
      const threadId = typeof body.threadId === "string" ? body.threadId : "";
      const action = `${prev}.${tail}`;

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
        case "threads.get":
          access.member(threadId);
          return json(
            200,
            await server.threads.get({
              threadId,
              ...(typeof body.afterSeq === "number" ? { afterSeq: body.afterSeq } : {}),
              ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
            }),
          );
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
            if (thread.ownerId !== callerId) throw new Refused(403, "Only the owner of this thread can add people.");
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
        case "threads.send":
          return json(
            200,
            await server.threads.send({
              ownerId,
              askerId: callerId,
              text: String(body.text ?? ""),
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
              ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
              ...(typeof body.soul === "string" ? { soul: body.soul } : {}),
              ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}),
            }),
          );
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
        case "threads.subscribe":
          access.member(threadId);
          return json(
            200,
            await server.threads.subscribe({
              threadId,
              ...(typeof body.afterSeq === "number" ? { afterSeq: body.afterSeq } : {}),
            }),
          );
        case "bots.list":
          return json(200, { bots: server.bots.list({ ownerId }) });
        case "bots.get":
          return json(200, server.bots.get({ ownerId, botId: String(body.botId ?? "demos") }));
        case "bots.update":
          return json(200, {
            bot: server.bots.update({
              ownerId,
              actorId: callerId,
              botId: String(body.botId ?? "demos"),
              ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
              ...(typeof body.soul === "string" ? { soul: body.soul } : {}),
              ...(typeof body.memoryOpsJson === "string" ? { memoryOpsJson: body.memoryOpsJson } : {}),
              ...(typeof body.skillChangeJson === "string" ? { skillChangeJson: body.skillChangeJson } : {}),
            }),
          });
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
        case "artifacts.upload":
          if (threadId) access.member(threadId);
          return json(
            200,
            server.artifacts.upload({
              ownerId,
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
              ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
              name: String(body.name ?? "upload.bin"),
              ...(typeof body.mime === "string" ? { mime: body.mime } : {}),
              bytes: Buffer.from(String(body.contentBase64 ?? ""), "base64"),
            }),
          );
        case "routines.list":
          return json(200, {
            routines: server.routines.list({
              ownerId,
              ...(typeof body.botId === "string" ? { botId: body.botId } : {}),
            }),
          });
        case "routines.upsert":
          return json(200, {
            routine: server.routines.upsert({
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
        case "devices.submit":
          access.deviceWork(String(body.workId ?? ""));
          return json(200, {
            item: await server.devices.submit({
              workId: String(body.workId ?? ""),
              approve: Boolean(body.approve),
              ...(typeof body.signedPayloadJson === "string" ? { signedPayloadJson: body.signedPayloadJson } : {}),
              ...(typeof body.grantScope === "string" ? { grantScope: body.grantScope } : {}),
            }),
          });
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
      return json(err instanceof Refused ? err.status : 400, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}
