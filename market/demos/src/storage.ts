import { hashCommandInput } from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { cleanPluginsList, inferBotIdForTask } from "./bots.ts";
import {
  type AgentRoleId,
  botPreviewText,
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
  isLearnedMemory,
  isPlainRecord,
  isRoutineTriggerKind,
  MEMORY_KINDS,
  stripStandingInstructionsPrefix,
} from "./model.ts";

export const HISTORY_VERSION = 1;
export const TASKS_STORE_TYPE = "demos/tasks";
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
  if (task.state === "done" || task.state === "stopped") {
    if (remoteDeliverableCount !== undefined && remoteDeliverableCount > task.deliverables.length) return true;
    if (remoteCheckpointCount !== undefined && remoteCheckpointCount > task.checkpoints.length) return true;
  }
  if (task.state === "done") return task.text === undefined && task.deliverables.length === 0;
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
  const rawOwner = typeof value.owner === "string" ? value.owner.trim() : "";
  const owner = rawOwner || cityDid;
  const personal = value.scope === "self" || (value.scope === undefined && owner !== "" && cityDid !== "" && owner !== cityDid);
  const scope: DemosScope = personal ? "self" : "city";
  const role: AgentRoleId = isAgentRole(value.role) ? value.role : "general";
  const bot = inferBotIdForTask(role, typeof value.bot === "string" ? value.bot : undefined);
  const question = parseQuestion(value.question);
  const pending = parsePending(value.pending);
  const events = parseEventList(value.events);
  const summaryOnly =
    value.summaryOnly === true ||
    (!events.length &&
      !value.text &&
      !value.error &&
      !value.stopReason &&
      !pending &&
      !question &&
      ![value.deliverables, value.plan, value.checkpoints].some((items) => Array.isArray(items) && items.length > 0));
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
    ...(typeof value.postDraftId === "string" ? { postDraftId: value.postDraftId } : {}),
    ...(typeof value.text === "string" ? { text: value.text } : {}),
    ...(typeof value.tainted === "boolean" && value.tainted ? { tainted: true } : {}),
    ...(typeof value.stopReason === "string" && value.stopReason ? { stopReason: value.stopReason } : {}),
    ...(typeof value.error === "string" && value.error ? { error: value.error } : {}),
    ...(pending ? { pending } : {}),
    ...(question ? { question } : {}),
    plan: parsePlanList(value.plan),
    checkpoints: parseCheckpointList(value.checkpoints),
    deliverables: parseDeliverableList(value.deliverables),
    events,
    ...(summaryOnly ? { summaryOnly: true as const } : {}),
    createdAt: Number(value.createdAt ?? 0),
    updatedAt: Number(value.updatedAt ?? 0),
  };
}

function recentEvents(events: readonly DemosEventItem[]): readonly DemosEventItem[] {
  if (events.length <= MAX_STORED_EVENTS_ITEMS) return events;
  const retained = new Set(events.slice(-40));
  const user = events.findLast((event) => event.kind === "user");
  if (user) retained.add(user);
  for (let i = events.length - 1; i >= 0 && retained.size < MAX_STORED_EVENTS_ITEMS; i--) {
    const event = events[i];
    if (event && !["tool_call", "tool_result", "checkpoint"].includes(event.kind)) retained.add(event);
  }
  for (let i = events.length - 1; i >= 0 && retained.size < MAX_STORED_EVENTS_ITEMS; i--) {
    const event = events[i];
    if (event) retained.add(event);
  }
  return events.filter((event) => retained.has(event));
}

export function serializeTask(task: DemosTaskDetail): ValueMap {
  return {
    historyVersion: HISTORY_VERSION,
    job: task.job,
    bot: task.bot,
    owner: task.owner,
    scope: task.scope,
    role: task.role,
    state: task.state,
    ask: task.ask,
    ...(task.postDraftId ? { postDraftId: task.postDraftId } : {}),
    ...(task.summaryOnly ? { summaryOnly: true } : {}),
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
    events: recentEvents(task.events).map((ev) => ({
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
    ask: botPreviewText(detail.ask, detail.job),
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
  const kind = MEMORY_KINDS.find((item) => item === raw.kind);
  const origin = raw.origin;
  return {
    id,
    bot,
    topic,
    text,
    ...(kind && { kind }),
    ...(origin === "owner" || origin === "agent" || origin === "unknown" ? { origin } : {}),
    tainted: raw.tainted === true,
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}

export interface CachedMemory {
  readonly key: string;
  readonly item: DemosMemoryItem;
  readonly localOnly: boolean;
}

export type MemoryCache = ReadonlyMap<string, ReadonlyMap<string, CachedMemory>>;

export function memoryScope(owner: string, bot: string): string {
  return JSON.stringify([owner, bot]);
}

export function cacheMemory(scope: string, item: DemosMemoryItem, localOnly = false): CachedMemory {
  return { key: `memory.${hashCommandInput({ scope, id: item.id })}`, item, localOnly };
}

export function readMemories(ownerOrOwners: string | readonly string[], rows: readonly { key: string; value: ValueMap }[]): MemoryCache {
  const owners = [...new Set((typeof ownerOrOwners === "string" ? [ownerOrOwners] : ownerOrOwners).filter(Boolean))];
  const defaultOwner = owners[0] ?? "";
  const memories = new Map<string, Map<string, CachedMemory>>();
  for (const { key, value } of rows) {
    const item = parseMemoryItem(value, key);
    if (!item || isLearnedMemory(item.id)) continue;
    const legacyOffline = key === item.id && /^mem_[0-9a-f]{10}$/.test(item.id);
    const localOnly = value.localOnly === true || legacyOffline;
    const rowOwner = typeof value.owner === "string" ? value.owner.trim() : "";
    const candidateOwners = rowOwner !== "" ? [rowOwner, ...owners.filter((o) => o !== rowOwner)] : owners;
    let matchedScope: string | undefined;
    let matchedEntry: CachedMemory | undefined;
    for (const owner of candidateOwners) {
      const scope = memoryScope(owner, item.bot);
      const current = cacheMemory(scope, item, localOnly);
      if (key === current.key) {
        matchedScope = scope;
        matchedEntry = current;
        break;
      }
    }
    if (!matchedScope && key === item.id && defaultOwner !== "") {
      const scope = memoryScope(defaultOwner, item.bot);
      const current = cacheMemory(scope, item, localOnly);
      matchedScope = scope;
      matchedEntry = { ...current, key };
    }
    if (!matchedScope || !matchedEntry) continue;
    const entries = memories.get(matchedScope) ?? new Map<string, CachedMemory>();
    if (matchedEntry.key !== item.id || !entries.has(item.id)) entries.set(item.id, matchedEntry);
    memories.set(matchedScope, entries);
  }
  return memories;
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
    historyVersion: HISTORY_VERSION,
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
    ...(raw.hasStudy === true ? { hasStudy: true } : {}),
    ...(lastSummary ? { lastSummary } : {}),
    ...(workspaceSeq !== undefined && Number.isFinite(workspaceSeq) ? { workspaceSeq: Math.trunc(workspaceSeq) } : {}),
    ...(workspaceBytes !== undefined && Number.isFinite(workspaceBytes) ? { workspaceBytes: Math.trunc(workspaceBytes) } : {}),
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}
