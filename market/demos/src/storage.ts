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
  type DemosImChannel,
  type DemosImPlatformId,
  type DemosMemoryItem,
  type DemosPending,
  type DemosPlanStatus,
  type DemosPlanStep,
  type DemosQuestion,
  type DemosRoutineItem,
  type DemosScope,
  type DemosTaskDetail,
  type DemosTaskSummary,
  type DemosTurnEntry,
  isAgentRole,
  isDeliverableKind,
  isImChannelStatus,
  isImPlatformId,
  isPlainRecord,
  isRoutineTriggerKind,
  MEMORY_KINDS,
  normalizePersistentRoomId,
} from "./model.ts";
import { isMessageTool, messageTurnStart, parseEventJson } from "./turns.ts";

export const HISTORY_VERSION = 1;
export const LOCAL_RECEIPTS_STORE_TYPE = "demos/local-receipts";

export function currentHistory(value: ValueMap, cityDid: string): boolean {
  return value.historyVersion === HISTORY_VERSION && value.cityDid === cityDid;
}

export const MAX_CACHED_TASKS_ITEMS = 50;
export const MAX_DELETED_TASKS_ITEMS = 200;

const CACHED_READ_PAUSE_MS = 40;
const CACHED_READ_PAUSE_STEPS = 3;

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

export function entryCursor(task?: Pick<DemosTaskDetail, "entries">): number {
  return Number(task?.entries?.at(-1)?.entryId ?? 0);
}

export function needsRemoteHydration(task: DemosTaskDetail, remoteDeliverableCount?: number, remoteCheckpointCount?: number): boolean {
  if (task.state === "done" || task.state === "stopped") {
    if (remoteDeliverableCount !== undefined && remoteDeliverableCount > task.deliverables.length) return true;
    if (remoteCheckpointCount !== undefined && remoteCheckpointCount > task.checkpoints.length) return true;
  }
  if (task.state === "done") {
    if (task.text !== undefined || task.deliverables.length > 0) return false;
    return !task.entries?.some((e) => e.kind === "assistant" && e.mode === "interim" && isMessageTool(e.tool) && Boolean(e.text?.trim()));
  }
  if (task.state === "failed") {
    return !task.error;
  }
  if (task.state === "stopped") {
    return !task.stopReason && !task.entries?.some((e) => e.kind === "status" && e.mode === "stopped");
  }
  if (task.state === "waiting_approval") {
    return task.question === undefined && task.pending === undefined;
  }
  return false;
}

function isPlanStatus(value: unknown): value is DemosPlanStatus {
  return value === "pending" || value === "in_progress" || value === "done" || value === "skipped";
}

function parsePlanList(raw: unknown): DemosPlanStep[] {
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

function parseCheckpointList(raw: unknown): DemosCheckpoint[] {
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

function parseDeliverableList(raw: unknown): DemosDeliverable[] {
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

function parseQuestion(raw: unknown): DemosQuestion | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const callId = typeof raw.callId === "string" ? raw.callId.trim() : "";
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (!callId || !prompt) return undefined;
  const options = Array.isArray(raw.options)
    ? raw.options.filter((o): o is string => typeof o === "string" && o.trim() !== "").map((o) => o.trim())
    : [];
  return { callId, prompt, options };
}

function parsePending(raw: unknown): DemosPending | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const callId = typeof raw.callId === "string" ? raw.callId.trim() : "";
  const tool = typeof raw.tool === "string" ? raw.tool.trim() : "";
  if (!callId || !tool) return undefined;
  return { callId, tool, input: typeof raw.input === "string" ? raw.input : "{}" };
}

export function taskContent(input: Readonly<Record<string, unknown>>, entries?: readonly DemosTurnEntry[]) {
  const stopReason = typeof input.stopReason === "string" && input.stopReason.trim();
  const start = typeof input.text === "string" ? messageTurnStart(entries) : undefined;
  const confirmed =
    start === undefined ||
    Boolean(
      entries?.some((entry) => {
        if (entry.entryId <= start) return false;
        if (entry.kind === "assistant" && entry.mode === "final") {
          const payload = entry.data ? parseEventJson(entry.data) : undefined;
          if (payload?.awaitingVerification) return false;
          return (payload?.verified === true || payload?.legacy !== true) && entry.text === input.text;
        }
        if (entry.kind === "status" && entry.mode === "done") {
          const payload = entry.data ? parseEventJson(entry.data) : undefined;
          const settled = entry.text ?? (typeof payload?.stitchedText === "string" ? payload.stitchedText : payload?.text);
          return payload?.verified === true && settled === input.text;
        }
        return false;
      }),
    );
  return {
    ...(confirmed && typeof input.text === "string" ? { text: input.text } : {}),
    ...(stopReason ? { stopReason } : {}),
    plan: parsePlanList(input.plan),
    checkpoints: parseCheckpointList(input.checkpoints),
    deliverables: parseDeliverableList(input.deliverables),
  };
}

export function taskFields(input: Readonly<Record<string, unknown>>, cityDid: string, existing?: DemosTaskDetail) {
  const owner = (typeof input.owner === "string" && input.owner.trim()) || existing?.owner || cityDid;
  const scope: DemosScope =
    input.scope === "self" || (input.scope === undefined && owner && cityDid && owner !== cityDid) ? "self" : (existing?.scope ?? "city");
  const role: AgentRoleId = isAgentRole(input.role) ? input.role : (existing?.role ?? "general");
  const profile = typeof input.profile === "string" && input.profile.trim() ? input.profile.trim() : existing?.profile;
  const roomId =
    normalizePersistentRoomId(input.roomId) ?? normalizePersistentRoomId(input.workRoomId) ?? normalizePersistentRoomId(existing?.roomId);
  const rawBot = typeof input.bot === "string" ? input.bot : existing?.bot;
  const bot = inferBotIdForTask(role, scope === "self" && rawBot?.trim() === "pol" ? "demos" : rawBot);
  const state = typeof input.state === "string" ? input.state : "done";
  const pending = state === "waiting_approval" ? parsePending(input.pending) : undefined;
  const question = state === "waiting_approval" ? parseQuestion(input.question) : undefined;
  return {
    owner,
    scope,
    role,
    ...(profile ? { profile } : {}),
    ...(roomId ? { roomId } : {}),
    bot,
    state,
    steps: Number(input.steps ?? existing?.steps ?? 0),
    tokens: Number(input.tokens ?? existing?.tokens ?? 0),
    ...(pending ? { pending } : {}),
    ...(question && (!pending || (pending.tool === "ask_owner" && pending.callId === question.callId)) ? { question } : {}),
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

export function parseBotStatusItem(raw: unknown): DemosBotStatus | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const bot = typeof raw.bot === "string" ? raw.bot.trim() : "";
  if (!bot) return undefined;
  const owner = typeof raw.owner === "string" ? raw.owner : "";
  const jobRaw = typeof raw.job === "string" ? raw.job : typeof raw.latestJob === "string" ? raw.latestJob : "";
  const job = jobRaw.trim() || undefined;
  const state = typeof raw.state === "string" && raw.state.trim() ? raw.state.trim() : undefined;
  const sumRaw = typeof raw.lastSummary === "string" ? raw.lastSummary : typeof raw.summary === "string" ? raw.summary : "";
  const lastSummary = sumRaw.trim() || undefined;
  const workspaceSeq = raw.workspaceSeq !== undefined ? Number(raw.workspaceSeq) : undefined;
  const workspaceBytes = raw.workspaceBytes !== undefined ? Number(raw.workspaceBytes) : undefined;
  return {
    bot,
    owner,
    ...(job ? { job } : {}),
    ...(state ? { state } : {}),
    unread: Math.max(0, Math.trunc(Number(raw.unread ?? 0))),
    memoryCount: Math.max(0, Math.trunc(Number(raw.memoryCount ?? 0))),
    routineCount: Math.max(0, Math.trunc(Number(raw.routineCount ?? 0))),
    ...(lastSummary ? { lastSummary } : {}),
    ...(workspaceSeq !== undefined && Number.isFinite(workspaceSeq) ? { workspaceSeq: Math.trunc(workspaceSeq) } : {}),
    ...(workspaceBytes !== undefined && Number.isFinite(workspaceBytes) ? { workspaceBytes: Math.trunc(workspaceBytes) } : {}),
    updatedAt: Number(raw.updatedAt ?? 0),
  };
}

export function imChannelKey(owner: string, bot: string, platform: DemosImPlatformId): string {
  return JSON.stringify([owner, bot, platform]);
}

function parseTelegramUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.startsWith("https://t.me/") ? trimmed : undefined;
}

export function parseImChannel(raw: unknown): DemosImChannel | undefined {
  if (!isPlainRecord(raw)) return undefined;
  if (!isImPlatformId(raw.platform) || !isImChannelStatus(raw.status)) return undefined;
  const bot = typeof raw.bot === "string" ? raw.bot.trim() : "";
  const owner = typeof raw.owner === "string" ? raw.owner.trim() : "";
  if (!bot || !owner) return undefined;
  const botUsername = typeof raw.botUsername === "string" ? raw.botUsername.trim().replace(/^@+/, "") : "";
  const botDisplayName = typeof raw.botDisplayName === "string" ? raw.botDisplayName.trim() : "";
  const linkedAccountLabel = typeof raw.linkedAccountLabel === "string" ? raw.linkedAccountLabel.trim() : "";
  const chatTitle = typeof raw.chatTitle === "string" ? raw.chatTitle.trim() : "";
  const claimUrl = parseTelegramUrl(raw.claimUrl);
  const managedCreateUrl = parseTelegramUrl(raw.managedCreateUrl);
  const lastError = typeof raw.lastError === "string" ? raw.lastError.trim() : "";
  const claimExpiresAt = raw.claimExpiresAt !== undefined ? Number(raw.claimExpiresAt) : undefined;
  const createdAt = raw.createdAt !== undefined ? Number(raw.createdAt) : undefined;
  const updatedAt = Number(raw.updatedAt ?? 0);
  return {
    platform: raw.platform,
    bot,
    owner,
    enabled: raw.enabled !== false,
    status: raw.status,
    ...(botUsername ? { botUsername } : {}),
    ...(botDisplayName ? { botDisplayName } : {}),
    ...(linkedAccountLabel ? { linkedAccountLabel } : {}),
    ...(chatTitle ? { chatTitle } : {}),
    ...(claimUrl ? { claimUrl } : {}),
    ...(claimExpiresAt !== undefined && Number.isFinite(claimExpiresAt) ? { claimExpiresAt: Math.trunc(claimExpiresAt) } : {}),
    ...(raw.notify === "review" || raw.notify === "all" || raw.notify === "reply" ? { notify: raw.notify } : {}),
    ...(typeof raw.inlineApproval === "boolean" ? { inlineApproval: raw.inlineApproval } : {}),
    ...(Array.isArray(raw.routedBots) ? { routedBots: raw.routedBots.filter((b): b is string => typeof b === "string") } : {}),
    ...(managedCreateUrl ? { managedCreateUrl } : {}),
    ...(lastError ? { lastError } : {}),
    ...(createdAt !== undefined && Number.isFinite(createdAt) ? { createdAt: Math.trunc(createdAt) } : {}),
    updatedAt: Number.isFinite(updatedAt) ? Math.trunc(updatedAt) : 0,
  };
}
