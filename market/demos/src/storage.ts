import { hashCommandInput } from "@pol/app-kit";
import { isValueMap, type ValueMap } from "@pol/zu";
import { cleanPluginsList, inferBotIdForTask } from "./bots.ts";
import {
  type AgentRoleId,
  botPreviewText,
  type DemosBlobItem,
  type DemosBotStatus,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosEventItem,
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
  isAgentRole,
  isDeliverableKind,
  isImChannelStatus,
  isImPlatformId,
  isLearnedMemory,
  isPlainRecord,
  isRoutineTriggerKind,
  MEMORY_KINDS,
  parseBodyJson,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import { messageTurnStart, parseEventJson, visibleMessage } from "./turns.ts";

export const HISTORY_VERSION = 1;
export const TASKS_STORE_TYPE = "demos/tasks";
export const DELETED_TASKS_STORE_TYPE = "demos/deleted-tasks";
export const MEMORIES_STORE_TYPE = "demos/memories";
export const ROUTINES_STORE_TYPE = "demos/routines";

export const MAX_CACHED_TASKS_ITEMS = 50;
export const MAX_DELETED_TASKS_ITEMS = 200;
const MAX_STORED_EVENTS_ITEMS = 120;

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

export function eventCursor(events?: readonly { readonly seq: number | bigint }[]): number {
  return Number(events?.at(-1)?.seq ?? 0);
}

export function eventBatch<T extends { readonly seq: number | bigint }>(events: readonly T[], after: number): readonly T[] {
  if (events.every((event, i) => Number(event.seq) === after + i + 1)) return events;
  const bySeq = new Map<number, T>();
  for (const event of events) {
    const seq = Number(event.seq);
    if (Number.isSafeInteger(seq) && seq > after) bySeq.set(seq, event);
  }
  return [...bySeq.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
}

export function needsRemoteHydration(task: DemosTaskDetail, remoteDeliverableCount?: number, remoteCheckpointCount?: number): boolean {
  if (eventCursor(task.events) > task.events.length && messageTurnStart(task.events) !== undefined) return true;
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

export function taskEvents(raw: unknown, existing: readonly DemosEventItem[] = []): readonly DemosEventItem[] {
  if (!Array.isArray(raw) || !raw.length) return existing;
  const events: DemosEventItem[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.kind !== "string" || !item.kind) continue;
    events.push({
      seq: Number(item.seq),
      kind: item.kind,
      at: Number(item.at ?? 0),
      data: typeof item.data === "string" ? item.data : "{}",
    });
  }
  const added = eventBatch(events, eventCursor(existing));
  return added.length ? existing.concat(added) : existing;
}

export function taskContent(input: Readonly<Record<string, unknown>>, events: readonly DemosEventItem[]) {
  const stopReason = typeof input.stopReason === "string" && input.stopReason.trim();
  const start = typeof input.text === "string" ? messageTurnStart(events) : undefined;
  const confirmed =
    start === undefined ||
    events.some((event) => {
      if (event.seq <= start || (event.kind !== "assistant" && event.kind !== "done")) return false;
      const payload = parseEventJson(event.data);
      return payload?.verified === true && !payload.awaitingVerification && !payload.calls && payload.text === input.text;
    });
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
  const bot = inferBotIdForTask(role, typeof input.bot === "string" ? input.bot : existing?.bot);
  const state = typeof input.state === "string" ? input.state : "done";
  const pending = state === "waiting_approval" ? parsePending(input.pending) : undefined;
  const question = state === "waiting_approval" ? parseQuestion(input.question) : undefined;
  return {
    owner,
    scope,
    role,
    ...(profile ? { profile } : {}),
    bot,
    state,
    steps: Number(input.steps ?? existing?.steps ?? 0),
    tokens: Number(input.tokens ?? existing?.tokens ?? 0),
    ...(pending ? { pending } : {}),
    ...(question && (!pending || (pending.tool === "ask_owner" && pending.callId === question.callId)) ? { question } : {}),
  };
}

export function parseStoredTask(key: string, value: ValueMap, cityDid: string): DemosTaskDetail | undefined {
  const job = typeof value.job === "string" && value.job.trim() ? value.job.trim() : key;
  const rawAsk = typeof value.ask === "string" ? value.ask : "";
  const ask = stripStandingInstructionsPrefix(rawAsk);
  if (!job || !ask) return undefined;
  const fields = taskFields(value, cityDid);
  const events = taskEvents(value.events);
  const summaryOnly =
    value.summaryOnly === true ||
    (!events.length &&
      !value.text &&
      !value.error &&
      !value.stopReason &&
      !fields.pending &&
      !fields.question &&
      ![value.deliverables, value.plan, value.checkpoints].some((items) => Array.isArray(items) && items.length > 0));
  return {
    job,
    ...fields,
    ask,
    ...(typeof value.postDraftId === "string" ? { postDraftId: value.postDraftId } : {}),
    ...taskContent(value, events),
    ...(typeof value.error === "string" && value.error ? { error: value.error } : {}),
    events,
    ...(summaryOnly ? { summaryOnly: true as const } : {}),
    createdAt: Number(value.createdAt ?? 0),
    updatedAt: Number(value.updatedAt ?? 0),
  };
}

function retainHandoffs(events: readonly DemosEventItem[], retained: Set<DemosEventItem>) {
  type Handoff = { call: DemosEventItem; queued: DemosEventItem; end?: DemosEventItem };
  const calls = new Map<string, DemosEventItem>();
  const links = new Map<string, DemosEventItem>();
  const tasks = new Map<string, Handoff>();
  const pending = new Set<Handoff>();
  for (const event of events) {
    if (event.kind === "stopped" && parseEventJson(event.data)?.reason === "stopped by user") {
      for (const task of pending) task.end = event;
      pending.clear();
      continue;
    }
    if (event.kind === "delegation") {
      const data = parseEventJson(event.data);
      if (typeof data?.child === "string") links.set(data.child, event);
      const ref = data?.delegation;
      const task = isPlainRecord(ref) && typeof ref.job === "string" && typeof ref.seq === "number" ? tasks.get(ref.job) : undefined;
      if (task && pending.delete(task)) task.end = event;
      continue;
    }
    if ((event.kind !== "tool_call" && event.kind !== "tool_result") || !event.data.includes('"subagents"')) continue;
    const data = parseEventJson(event.data);
    if (data?.tool !== "subagents" || typeof data.callId !== "string") continue;
    if (event.kind === "tool_call") {
      const input = data.input ?? data.args;
      if (isPlainRecord(input) && input.background === true) calls.set(data.callId, event);
      else calls.delete(data.callId);
      continue;
    }
    const call = calls.get(data.callId);
    const raw = data.result ?? data.output;
    const result = typeof raw === "string" ? parseEventJson(raw) : raw;
    if (call && isPlainRecord(result) && result.queued === true && typeof result.job === "string" && !tasks.has(result.job)) {
      const task = { call, queued: event };
      tasks.set(result.job, task);
      pending.add(task);
    }
  }
  const recent = [...tasks].reverse().sort((a, b) => Number(!!a[1].end) - Number(!!b[1].end));
  for (const [job, { call, queued, end }] of recent) {
    const group = [call, links.get(job), queued, end].filter((e): e is DemosEventItem => !!e && !retained.has(e));
    if (retained.size + group.length <= MAX_STORED_EVENTS_ITEMS) for (const event of group) retained.add(event);
  }
}

function recentEvents(events: readonly DemosEventItem[]): readonly DemosEventItem[] {
  if (events.length <= MAX_STORED_EVENTS_ITEMS) return events;
  const retained = new Set(events.slice(-40));
  const user = events.findLast((event) => {
    if (event.kind !== "user" && event.kind !== "steer") return false;
    return !parseBodyJson(event.data)?.resumeSeq;
  });
  if (user) retained.add(user);
  const routine = events.findLast((event) => event.kind === "routine");
  if (routine) retained.add(routine);
  if (events.some((event) => event.kind === "delegation")) retainHandoffs(events, retained);
  for (let i = events.length - 1; i >= 0 && retained.size < MAX_STORED_EVENTS_ITEMS; i--) {
    const event = events[i];
    if (!event || event.kind === "tool_call" || event.kind === "checkpoint") continue;
    if (
      event.kind !== "tool_result" ||
      event.data.includes('archive_translate"') ||
      (event.data.includes('"visibleMessage"') && visibleMessage(parseEventJson(event.data)))
    )
      retained.add(event);
  }
  for (let i = events.length - 1; i >= 0 && retained.size < MAX_STORED_EVENTS_ITEMS; i--) {
    const event = events[i];
    if (event) retained.add(event);
  }
  return events.filter((event) => retained.has(event));
}

export function serializeTask(task: DemosTaskDetail): ValueMap {
  const { timing, draftText, unread, accessError, ...saved } = task;
  const record = { ...saved, historyVersion: HISTORY_VERSION, events: recentEvents(task.events) };
  if (!isValueMap(record)) throw new Error("Couldn’t save changes. Try again.");
  return record;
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
    ...(raw.hasStudy === true ? { hasStudy: true } : {}),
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
