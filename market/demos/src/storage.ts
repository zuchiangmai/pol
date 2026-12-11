import type { ValueMap } from "@pol/zu";
import { cleanPluginsList, inferBotIdForTask } from "./bots.ts";
import {
  type AgentDeliverableKind,
  type AgentRoleId,
  DEMOS_ROLES,
  type DemosBlobItem,
  type DemosBotStatus,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosEventItem,
  type DemosMemoryItem,
  type DemosPending,
  type DemosPlanStatus,
  type DemosPlanStep,
  type DemosQuestion,
  type DemosRoutineItem,
  type DemosScope,
  type DemosTaskDetail,
  type DemosTaskSummary,
  isAgentRole,
  isDeliverableKind,
  isDemosScope,
  isPlainRecord,
  isRoutineTriggerKind,
  stripStandingInstructionsPrefix,
} from "./model.ts";

export const TASKS_STORE_TYPE = "demos/tasks";
export const BOTS_STORE_TYPE = "demos/bots";
export const DELETED_TASKS_STORE_TYPE = "demos/deleted-tasks";
export const MEMORIES_STORE_TYPE = "demos/memories";
export const ROUTINES_STORE_TYPE = "demos/routines";

export const MAX_CACHED_TASKS_ITEMS = 50;
export const MAX_DELETED_TASKS_ITEMS = 200;
const MAX_STORED_EVENTS_ITEMS = 120;

const STREAM_POLL_INTERVAL_MS = 150;
const POLL_INTERVAL_MS = 400;
const POLL_MAX_INTERVAL_MS = 3200;
export const MAX_WATCH_TRANSIENT_ERRORS = 6;
const CACHED_READ_PAUSE_MS = 40;
const CACHED_READ_PAUSE_STEPS = 3;

export function computeAdaptivePollDelayMs(
  remote?: { readonly draftText?: string; readonly pollMs?: number | bigint },
  consecutiveErrors = 0,
): number {
  if (consecutiveErrors > 0) {
    return Math.min(POLL_MAX_INTERVAL_MS, POLL_INTERVAL_MS * 2 ** (consecutiveErrors - 1));
  }
  if (typeof remote?.draftText === "string" && remote.draftText.length > 0) {
    return STREAM_POLL_INTERVAL_MS;
  }
  const suggested = remote?.pollMs !== undefined ? Number(remote.pollMs) : 0;
  if (Number.isFinite(suggested) && suggested > 0) {
    return Math.min(POLL_MAX_INTERVAL_MS, Math.max(STREAM_POLL_INTERVAL_MS, Math.trunc(suggested)));
  }
  return POLL_INTERVAL_MS;
}

export async function raceClockPause<T>(
  work: Promise<T>,
  pause: ((ms?: number) => Promise<void>) | undefined,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }> {
  if (!pause) {
    const value = await work;
    return { ok: true, value };
  }
  const timer = (async (): Promise<{ readonly ok: false }> => {
    for (let i = 0; i < CACHED_READ_PAUSE_STEPS; i++) {
      await pause(CACHED_READ_PAUSE_MS);
    }
    return { ok: false };
  })();
  return Promise.race([work.then((value) => ({ ok: true as const, value })), timer]);
}

export function lastPositiveSeq(events: readonly DemosEventItem[]): number {
  let max = 0;
  for (const ev of events) {
    if (ev.seq > max) max = ev.seq;
  }
  return max;
}

export function needsRemoteHydration(task: DemosTaskDetail, remoteDeliverableCount?: number, remoteCheckpointCount?: number): boolean {
  if (task.state === "done") {
    if (task.text === undefined && task.deliverables.length === 0) return true;
    if (remoteDeliverableCount !== undefined && remoteDeliverableCount > task.deliverables.length) return true;
    if (remoteCheckpointCount !== undefined && remoteCheckpointCount > task.checkpoints.length) return true;
    return false;
  }
  if (task.state === "failed") {
    return !task.error;
  }
  if (task.state === "stopped") {
    return !task.stopReason && !task.events.some((ev) => ev.kind === "stopped");
  }
  if (task.state === "waiting_approval") {
    return task.question === undefined && task.pending === undefined;
  }
  return false;
}

function isPlanStatus(value: unknown): value is DemosPlanStatus {
  return value === "pending" || value === "in_progress" || value === "done" || value === "skipped";
}

export function parsePlanList(raw: unknown): DemosPlanStep[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosPlanStep[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (!title) continue;
    const status: DemosPlanStatus = isPlanStatus(item.status) ? item.status : "pending";
    out.push({ title, status });
  }
  return out;
}

export function parseCheckpointList(raw: unknown): DemosCheckpoint[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosCheckpoint[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const seq = Number(item.seq ?? 0);
    const label = typeof item.label === "string" ? item.label : "";
    if (!Number.isFinite(seq) || seq < 1) continue;
    out.push({
      seq: Math.trunc(seq),
      label,
      createdAt: Number(item.createdAt ?? 0),
      bytes: Number(item.bytes ?? 0),
    });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

function parseBlobList(raw: unknown): DemosBlobItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosBlobItem[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const cid = typeof item.cid === "string" ? item.cid.trim() : "";
    if (!cid) continue;
    const path = typeof item.path === "string" ? item.path : cid;
    const mime = typeof item.mime === "string" ? item.mime : "application/octet-stream";
    const size = Number(item.size ?? 0);
    const alt = typeof item.alt === "string" && item.alt.trim() ? item.alt.trim() : undefined;
    out.push({ path, cid, mime, size: Number.isFinite(size) ? Math.trunc(size) : 0, ...(alt ? { alt } : {}) });
  }
  return out;
}

export function parseDeliverableList(raw: unknown): DemosDeliverable[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosDeliverable[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const kind = item.kind;
    if (!id || !isDeliverableKind(kind)) continue;
    out.push({
      id,
      kind,
      title: typeof item.title === "string" ? item.title : id,
      summary: typeof item.summary === "string" ? item.summary : "",
      body: typeof item.body === "string" ? item.body : "{}",
      createdAt: Number(item.createdAt ?? 0),
      blobs: parseBlobList(item.blobs),
    });
  }
  return out;
}

export function parseQuestion(raw: unknown): DemosQuestion | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const callId = typeof raw.callId === "string" ? raw.callId.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!callId || !prompt) return undefined;
  const options = Array.isArray(raw.options)
    ? raw.options.filter((o): o is string => typeof o === "string" && o.trim() !== "").map((o) => o.trim())
    : [];
  return { callId, prompt, options };
}

export function parsePending(raw: unknown): DemosPending | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const callId = typeof raw.callId === "string" ? raw.callId.trim() : "";
  const tool = typeof raw.tool === "string" ? raw.tool.trim() : "";
  if (!callId || !tool) return undefined;
  return { callId, tool, input: typeof raw.input === "string" ? raw.input : "{}" };
}

function parseEventList(raw: unknown): DemosEventItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosEventItem[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const seq = Number(item.seq ?? 0);
    const kind = typeof item.kind === "string" ? item.kind : "";
    if (!Number.isFinite(seq) || !kind) continue;
    out.push({
      seq: Math.trunc(seq),
      kind,
      at: Number(item.at ?? 0),
      data: typeof item.data === "string" ? item.data : "{}",
    });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

export function parseStoredTask(key: string, value: ValueMap, cityDid: string): DemosTaskDetail | undefined {
  const job = typeof value.job === "string" && value.job.trim() ? value.job.trim() : key;
  const rawAsk = typeof value.ask === "string" ? value.ask : "";
  const ask = stripStandingInstructionsPrefix(rawAsk);
  if (!job || !ask) return undefined;
  const owner = typeof value.owner === "string" ? value.owner : "";
  const scope: DemosScope = isDemosScope(value.scope) ? value.scope : cityDid !== "" && owner === cityDid ? "city" : "self";
  const role: AgentRoleId = isAgentRole(value.role) ? value.role : "editor";
  const bot = inferBotIdForTask(scope, role, typeof value.bot === "string" ? value.bot : undefined);
  const question = parseQuestion(value.question);
  const pending = parsePending(value.pending);
  return {
    job,
    bot,
    owner,
    scope,
    role,
    state: typeof value.state === "string" ? value.state : "done",
    ask,
    steps: Number(value.steps ?? 0),
    tokens: Number(value.tokens ?? 0),
    ...(typeof value.text === "string" ? { text: value.text } : {}),
    ...(typeof value.tainted === "boolean" && value.tainted ? { tainted: true } : {}),
    ...(typeof value.stopReason === "string" && value.stopReason ? { stopReason: value.stopReason } : {}),
    ...(typeof value.error === "string" && value.error ? { error: value.error } : {}),
    ...(pending ? { pending } : {}),
    ...(question ? { question } : {}),
    plan: parsePlanList(value.plan),
    checkpoints: parseCheckpointList(value.checkpoints),
    deliverables: parseDeliverableList(value.deliverables),
    events: parseEventList(value.events),
    createdAt: Number(value.createdAt ?? 0),
    updatedAt: Number(value.updatedAt ?? 0),
  };
}

export function serializeTask(task: DemosTaskDetail): ValueMap {
  return {
    job: task.job,
    bot: task.bot,
    owner: task.owner,
    scope: task.scope,
    role: task.role,
    state: task.state,
    ask: task.ask,
    steps: task.steps,
    tokens: task.tokens,
    ...(task.text !== undefined ? { text: task.text } : {}),
    ...(task.tainted === true ? { tainted: true } : {}),
    ...(task.stopReason !== undefined ? { stopReason: task.stopReason } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
    ...(task.pending !== undefined ? { pending: { ...task.pending } } : {}),
    ...(task.question !== undefined ? { question: { ...task.question, options: [...task.question.options] } } : {}),
    plan: task.plan.map((st) => ({ title: st.title, status: st.status })),
    checkpoints: task.checkpoints.map((c) => ({
      seq: c.seq,
      label: c.label,
      createdAt: c.createdAt,
      bytes: c.bytes,
    })),
    deliverables: task.deliverables.map((d) => ({
      id: d.id,
      kind: d.kind,
      title: d.title,
      summary: d.summary,
      body: d.body,
      createdAt: d.createdAt,
      blobs: d.blobs.map((b) => ({
        path: b.path,
        cid: b.cid,
        mime: b.mime,
        size: b.size,
        ...(b.alt !== undefined ? { alt: b.alt } : {}),
      })),
    })),
    events: task.events.slice(-MAX_STORED_EVENTS_ITEMS).map((ev) => ({
      seq: ev.seq,
      kind: ev.kind,
      at: ev.at,
      data: ev.data,
    })),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export function toSummary(detail: DemosTaskDetail): DemosTaskSummary {
  return {
    job: detail.job,
    bot: detail.bot,
    owner: detail.owner,
    scope: detail.scope,
    role: detail.role,
    state: detail.state,
    ask: detail.ask,
    steps: detail.steps,
    tokens: detail.tokens,
    deliverableCount: detail.deliverables.length,
    checkpointCount: detail.checkpoints.length,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

export function parseMemoryItem(raw: unknown, fallbackKey?: string): DemosMemoryItem | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : (fallbackKey ?? "");
  const bot = typeof raw.bot === "string" && raw.bot.trim() ? raw.bot.trim() : "";
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (!id || !bot || !text) return undefined;
  const topic = typeof raw.topic === "string" && raw.topic.trim() ? raw.topic.trim() : "General";
  return {
    id,
    bot,
    topic,
    text,
    tainted: raw.tainted === true,
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}

export function serializeMemoryItem(mem: DemosMemoryItem): ValueMap {
  return {
    id: mem.id,
    bot: mem.bot,
    topic: mem.topic,
    text: mem.text,
    tainted: mem.tainted,
    updatedAt: mem.updatedAt,
  };
}

export function parseRoutineItem(raw: unknown, fallbackKey?: string): DemosRoutineItem | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : (fallbackKey ?? "");
  const bot = typeof raw.bot === "string" && raw.bot.trim() ? raw.bot.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!id || !bot || !name || !prompt) return undefined;
  const owner = typeof raw.owner === "string" ? raw.owner : "";
  const role: AgentRoleId = isAgentRole(raw.role) ? raw.role : "general";
  const triggerKind = isRoutineTriggerKind(raw.triggerKind)
    ? raw.triggerKind
    : typeof raw.eventType === "string" && raw.eventType.trim()
      ? "event"
      : "schedule";
  const schedule = typeof raw.schedule === "string" && raw.schedule.trim() ? raw.schedule.trim() : undefined;
  const timezone = typeof raw.timezone === "string" && raw.timezone.trim() ? raw.timezone.trim() : undefined;
  const eventType = typeof raw.eventType === "string" && raw.eventType.trim() ? raw.eventType.trim() : undefined;
  const plugins = Array.isArray(raw.plugins) ? cleanPluginsList(raw.plugins) : undefined;
  const lastRunAt = raw.lastRunAt !== undefined ? Number(raw.lastRunAt) : undefined;
  const lastStatus = typeof raw.lastStatus === "string" && raw.lastStatus.trim() ? raw.lastStatus.trim() : undefined;
  const lastJob = typeof raw.lastJob === "string" && raw.lastJob.trim() ? raw.lastJob.trim() : undefined;
  return {
    id,
    bot,
    owner,
    role,
    name,
    prompt,
    enabled: raw.enabled !== false,
    triggerKind,
    ...(schedule ? { schedule } : {}),
    ...(timezone ? { timezone } : {}),
    ...(eventType ? { eventType } : {}),
    ...(plugins && plugins.length > 0 ? { plugins } : {}),
    ...(lastRunAt !== undefined && Number.isFinite(lastRunAt) ? { lastRunAt } : {}),
    ...(lastStatus ? { lastStatus } : {}),
    ...(lastJob ? { lastJob } : {}),
    createdAt: Number(raw.createdAt ?? 0),
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}

export function serializeRoutineItem(routine: DemosRoutineItem): ValueMap {
  return {
    id: routine.id,
    bot: routine.bot,
    owner: routine.owner,
    role: routine.role,
    name: routine.name,
    prompt: routine.prompt,
    enabled: routine.enabled,
    triggerKind: routine.triggerKind,
    ...(routine.schedule ? { schedule: routine.schedule } : {}),
    ...(routine.timezone ? { timezone: routine.timezone } : {}),
    ...(routine.eventType ? { eventType: routine.eventType } : {}),
    ...(routine.plugins ? { plugins: [...routine.plugins] } : {}),
    ...(routine.lastRunAt !== undefined ? { lastRunAt: routine.lastRunAt } : {}),
    ...(routine.lastStatus ? { lastStatus: routine.lastStatus } : {}),
    ...(routine.lastJob ? { lastJob: routine.lastJob } : {}),
    createdAt: routine.createdAt,
    updatedAt: routine.updatedAt,
  };
}

export function parseBotStatusItem(raw: unknown): DemosBotStatus | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const bot = typeof raw.bot === "string" ? raw.bot.trim() : "";
  if (!bot) return undefined;
  const owner = typeof raw.owner === "string" ? raw.owner : "";
  const jobRaw = typeof raw.job === "string" ? raw.job : typeof raw.latestJob === "string" ? raw.latestJob : "";
  const job = jobRaw.trim() || undefined;
  const state = typeof raw.state === "string" && raw.state.trim() ? raw.state.trim() : undefined;
  const tainted = raw.tainted === true;
  const sumRaw = typeof raw.lastSummary === "string" ? raw.lastSummary : typeof raw.summary === "string" ? raw.summary : "";
  const lastSummary = sumRaw.trim() || undefined;
  const workspaceSeq = raw.workspaceSeq !== undefined ? Number(raw.workspaceSeq) : undefined;
  const workspaceBytes = raw.workspaceBytes !== undefined ? Number(raw.workspaceBytes) : undefined;
  return {
    bot,
    owner,
    ...(job ? { job } : {}),
    ...(state ? { state } : {}),
    ...(tainted ? { tainted: true } : {}),
    unread: Math.max(0, Math.trunc(Number(raw.unread ?? 0))),
    memoryCount: Math.max(0, Math.trunc(Number(raw.memoryCount ?? 0))),
    routineCount: Math.max(0, Math.trunc(Number(raw.routineCount ?? 0))),
    ...(lastSummary ? { lastSummary } : {}),
    ...(workspaceSeq !== undefined && Number.isFinite(workspaceSeq) ? { workspaceSeq: Math.trunc(workspaceSeq) } : {}),
    ...(workspaceBytes !== undefined && Number.isFinite(workspaceBytes) ? { workspaceBytes: Math.trunc(workspaceBytes) } : {}),
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}

export function synthesizeAiDeliverable(id: string, role: AgentRoleId, ask: string, text: string, now: number): DemosDeliverable {
  const spec = DEMOS_ROLES.find((r) => r.id === role) ?? DEMOS_ROLES[0];
  const kind: AgentDeliverableKind = spec ? spec.defaultDeliverable : "report";
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const firstHeading = lines[0]?.replace(/^#+\s*/, "") ?? "";
  const title = (firstHeading.length >= 3 && firstHeading.length <= 120 ? firstHeading : ask.slice(0, 80)).trim() || "Draft";
  const bodyLines = firstHeading === lines[0]?.replace(/^#+\s*/, "") && lines.length > 1 ? lines.slice(1) : lines;
  const summary = (bodyLines[0] ?? text).slice(0, 240);

  if (kind === "post_article") {
    const blocks = bodyLines.map((paragraph) => ({ kind: "paragraph", text: paragraph }));
    return {
      id,
      kind,
      title,
      summary,
      body: JSON.stringify({
        title,
        lead: summary,
        blocks: blocks.length > 0 ? blocks : [{ kind: "paragraph", text }],
      }),
      createdAt: now,
      blobs: [],
    };
  }
  if (kind === "archive_batch") {
    return {
      id,
      kind,
      title,
      summary,
      body: JSON.stringify({
        items: [{ kind: "note", title: title.slice(0, 120), text, tags: ["demos"] }],
      }),
      createdAt: now,
      blobs: [],
    };
  }
  if (kind === "bulletin_notice") {
    return {
      id,
      kind,
      title,
      summary,
      body: JSON.stringify({
        title: title.slice(0, 80),
        text: text.slice(0, 4000),
      }),
      createdAt: now,
      blobs: [],
    };
  }
  return {
    id,
    kind: "report",
    title,
    summary,
    body: JSON.stringify({ title: title.slice(0, 120), text }),
    createdAt: now,
    blobs: [],
  };
}
