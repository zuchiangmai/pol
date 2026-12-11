import {
  type ActionOutcome,
  type AppCommandSummary,
  type AppContext,
  cell,
  deriveKept,
  localReady,
  type PAGE_SERVICES,
} from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import {
  type AdoptResult,
  adoptDeliverable,
  LOCAL_RECEIPTS_STORE_TYPE,
  parseStoredLocalReceipt,
  recordPluginActionReceipt,
} from "./adopt.ts";
import {
  type DispatchOptions,
  type DispatchResult,
  demosCommands,
  type RunPluginActionInput,
  type RunPluginActionResult,
  type SaveBotInput,
} from "./commands.ts";
import {
  type AdoptTarget,
  type AgentDeliverableKind,
  type AgentRoleId,
  DEFAULT_CITY_BOTS,
  DEFAULT_PERSONAL_BOTS,
  DEMOS_ROLES,
  type DemosAttachment,
  type DemosBlobItem,
  type DemosBot,
  type DemosCheckpoint,
  type DemosCityBotRecord,
  type DemosDeliverable,
  type DemosEventItem,
  type DemosMode,
  type DemosModel,
  type DemosPending,
  type DemosPlanStatus,
  type DemosPlanStep,
  type DemosQuestion,
  type DemosReceipt,
  type DemosScope,
  type DemosSnapshot,
  type DemosTaskDetail,
  type DemosTaskSummary,
  extractErrorEventText,
  isAgentRole,
  isAiQuotaText,
  isDeliverableKind,
  isDemosScope,
  isMissingAiKeyText,
  previewDeliverable,
  SYSTEM_PLUGIN_APPS,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import { CityBots, demosBotsUnit, demosReceiptsUnit } from "./units.ts";

export type DemosCtx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "random", "svc.agent" | "svc.ai" | "commandBus">;

const TASKS_STORE_TYPE = "demos/tasks";
const BOTS_STORE_TYPE = "demos/bots";
const DELETED_TASKS_STORE_TYPE = "demos/deleted-tasks";
const MAX_CACHED_TASKS_ITEMS = 50;
const MAX_DELETED_TASKS_ITEMS = 200;
const POLL_INTERVAL_MS = 400;
const POLL_MAX_INTERVAL_MS = 3200;
const MAX_WATCH_TRANSIENT_ERRORS = 6;
const CACHED_READ_PAUSE_MS = 40;
const CACHED_READ_PAUSE_STEPS = 3;

function personalAiOptedIn(ctx: DemosCtx): boolean {
  try {
    const probe = ctx as DemosCtx & {
      services?: { list?: () => readonly { name: string; chosen?: string; active?: string }[] };
      get?: (
        name: string,
        required?: boolean,
      ) => { list?: () => readonly { name: string; chosen?: string; active?: string }[] } | undefined;
    };
    const table = probe.services ?? (typeof probe.get === "function" ? probe.get("services", false) : undefined);
    const row = table?.list?.().find((item) => item.name === "ai");
    return row?.chosen === "personal-ai" && row.active === "personal-ai";
  } catch {
    return false;
  }
}

function isAgentStateUnconfigured(res: unknown): boolean {
  if (res === null || typeof res !== "object") return false;
  const rec = res as { key?: unknown; configured?: unknown };
  if (rec.configured === false) return true;
  return rec.key === "missing" || rec.key === "invalid" || rec.key === "empty";
}

function lastPositiveSeq(events: readonly DemosEventItem[]): number {
  let max = 0;
  for (const ev of events) {
    if (ev.seq > max) max = ev.seq;
  }
  return max;
}

function needsRemoteHydration(task: DemosTaskDetail, remoteDeliverableCount?: number, remoteCheckpointCount?: number): boolean {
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
    return !task.events.some((ev) => ev.kind === "stopped");
  }
  if (task.state === "waiting_approval") {
    return task.question === undefined && task.pending === undefined;
  }
  return false;
}

interface StoredPersonalBot {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly role: AgentRoleId;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly updatedAt: number;
  readonly removed: boolean;
}

async function raceClockPause<T>(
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

function hexId(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function slugBotId(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function defaultIconForRole(role: AgentRoleId, scope: DemosScope): string {
  if (scope === "city") {
    if (role === "clerk") return "🏛️";
    if (role === "editor") return "✒️";
    if (role === "curator") return "🗂️";
    return "🏛️";
  }
  if (role === "editor") return "📝";
  if (role === "curator") return "🗂️";
  if (role === "clerk") return "📋";
  return "📓";
}

function cleanPluginsList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || SYSTEM_PLUGIN_APPS.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed.slice(0, 64));
    if (out.length >= 32) break;
  }
  return out;
}

function parseStoredPersonalBot(key: string, value: ValueMap): StoredPersonalBot | undefined {
  const id = typeof value.id === "string" && value.id.trim() ? value.id.trim() : key;
  if (!id) return undefined;
  const removed = value.removed === true;
  const name = typeof value.name === "string" && value.name.trim() ? value.name.trim() : id;
  const role: AgentRoleId = isAgentRole(value.role) ? value.role : "general";
  const icon = typeof value.icon === "string" && value.icon.trim() ? value.icon.trim() : defaultIconForRole(role, "self");
  const prompt = typeof value.prompt === "string" ? value.prompt : "";
  const plugins = cleanPluginsList(value.plugins);
  return {
    id,
    name,
    icon,
    role,
    prompt,
    plugins,
    updatedAt: Number(value.updatedAt ?? 0),
    removed,
  };
}

function serializePersonalBot(bot: StoredPersonalBot): ValueMap {
  return {
    id: bot.id,
    name: bot.name,
    icon: bot.icon,
    role: bot.role,
    prompt: bot.prompt,
    plugins: [...bot.plugins],
    updatedAt: bot.updatedAt,
    removed: bot.removed,
  };
}

function mergePersonalBots(stored: ReadonlyMap<string, StoredPersonalBot>): DemosBot[] {
  const defaultIds = new Set(DEFAULT_PERSONAL_BOTS.map((b) => b.id));
  const out: DemosBot[] = [];
  for (const def of DEFAULT_PERSONAL_BOTS) {
    const override = stored.get(def.id);
    if (override && !override.removed) {
      out.push({
        id: def.id,
        name: override.name,
        icon: override.icon,
        scope: "self",
        role: override.role,
        prompt: override.prompt,
        plugins: override.plugins,
        updatedAt: override.updatedAt,
        ...(override.name !== def.name ? { custom: true } : {}),
      });
    } else {
      out.push(def);
    }
  }
  const extras = [...stored.values()]
    .filter((b) => !defaultIds.has(b.id) && !b.removed)
    .sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
  for (const ext of extras) {
    out.push({
      id: ext.id,
      name: ext.name,
      icon: ext.icon,
      scope: "self",
      role: ext.role,
      prompt: ext.prompt,
      plugins: ext.plugins,
      updatedAt: ext.updatedAt,
      custom: true,
    });
  }
  return out;
}

function mergeCityBots(records: readonly DemosCityBotRecord[], coordinators: ReadonlySet<string>): DemosBot[] {
  const winningById = new Map<string, DemosCityBotRecord>();
  for (const rec of records) {
    if (!coordinators.has(rec.by)) continue;
    if (!winningById.has(rec.id)) {
      winningById.set(rec.id, rec);
    }
  }
  const defaultIds = new Set(DEFAULT_CITY_BOTS.map((b) => b.id));
  const out: DemosBot[] = [];
  for (const def of DEFAULT_CITY_BOTS) {
    const override = winningById.get(def.id);
    if (override && !override.removed) {
      out.push({
        id: def.id,
        name: override.name,
        icon: override.icon,
        scope: "city",
        role: override.role,
        prompt: override.prompt,
        plugins: cleanPluginsList(override.plugins),
        updatedAt: override.at,
        ...(override.name !== def.name ? { custom: true } : {}),
      });
    } else {
      out.push(def);
    }
  }
  const extras = [...winningById.values()]
    .filter((b) => !defaultIds.has(b.id) && !b.removed)
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  for (const ext of extras) {
    out.push({
      id: ext.id,
      name: ext.name,
      icon: ext.icon,
      scope: "city",
      role: ext.role,
      prompt: ext.prompt,
      plugins: cleanPluginsList(ext.plugins),
      updatedAt: ext.at,
      custom: true,
    });
  }
  return out;
}

function inferBotIdForTask(scope: DemosScope, role: AgentRoleId, explicitBot?: string): string {
  if (explicitBot?.trim()) return explicitBot.trim();
  if (scope === "city") {
    if (role === "editor") return "city-editor";
    if (role === "curator") return "city-curator";
    return "city-ops";
  }
  if (role === "editor") return "my-writer";
  return "my-assistant";
}

function isPlanStatus(value: unknown): value is DemosPlanStatus {
  return value === "pending" || value === "in_progress" || value === "done" || value === "skipped";
}

function parsePlanList(raw: unknown): DemosPlanStep[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosPlanStep[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    if (!title) continue;
    const status: DemosPlanStatus = isPlanStatus(rec.status) ? rec.status : "pending";
    out.push({ title, status });
  }
  return out;
}

function parseCheckpointList(raw: unknown): DemosCheckpoint[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosCheckpoint[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const seq = Number(rec.seq ?? 0);
    const label = typeof rec.label === "string" ? rec.label : "";
    if (!Number.isFinite(seq) || seq < 1) continue;
    out.push({
      seq: Math.trunc(seq),
      label,
      createdAt: Number(rec.createdAt ?? 0),
      bytes: Number(rec.bytes ?? 0),
    });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

function parseBlobList(raw: unknown): DemosBlobItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosBlobItem[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const cid = typeof rec.cid === "string" ? rec.cid.trim() : "";
    if (!cid) continue;
    const path = typeof rec.path === "string" ? rec.path : cid;
    const mime = typeof rec.mime === "string" ? rec.mime : "application/octet-stream";
    const size = Number(rec.size ?? 0);
    const alt = typeof rec.alt === "string" && rec.alt.trim() ? rec.alt.trim() : undefined;
    out.push({ path, cid, mime, size: Number.isFinite(size) ? Math.trunc(size) : 0, ...(alt ? { alt } : {}) });
  }
  return out;
}

function parseDeliverableList(raw: unknown): DemosDeliverable[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosDeliverable[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const kind = rec.kind;
    if (!id || !isDeliverableKind(kind)) continue;
    out.push({
      id,
      kind,
      title: typeof rec.title === "string" ? rec.title : id,
      summary: typeof rec.summary === "string" ? rec.summary : "",
      body: typeof rec.body === "string" ? rec.body : "{}",
      createdAt: Number(rec.createdAt ?? 0),
      blobs: parseBlobList(rec.blobs),
    });
  }
  return out;
}

function parseQuestion(raw: unknown): DemosQuestion | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const callId = typeof rec.callId === "string" ? rec.callId.trim() : "";
  const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
  if (!callId || !prompt) return undefined;
  const options = Array.isArray(rec.options)
    ? rec.options.filter((o): o is string => typeof o === "string" && o.trim() !== "").map((o) => o.trim())
    : [];
  return { callId, prompt, options };
}

function parsePending(raw: unknown): DemosPending | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const callId = typeof rec.callId === "string" ? rec.callId.trim() : "";
  const tool = typeof rec.tool === "string" ? rec.tool.trim() : "";
  if (!callId || !tool) return undefined;
  return { callId, tool, input: typeof rec.input === "string" ? rec.input : "{}" };
}

function parseEventList(raw: unknown): DemosEventItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosEventItem[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const seq = Number(rec.seq ?? 0);
    const kind = typeof rec.kind === "string" ? rec.kind : "";
    if (!Number.isFinite(seq) || !kind) continue;
    out.push({
      seq: Math.trunc(seq),
      kind,
      at: Number(rec.at ?? 0),
      data: typeof rec.data === "string" ? rec.data : "{}",
    });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

function parseStoredTask(key: string, value: ValueMap, cityDid: string): DemosTaskDetail | undefined {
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

function serializeTask(task: DemosTaskDetail): ValueMap {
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
    events: task.events.slice(-60).map((ev) => ({
      seq: ev.seq,
      kind: ev.kind,
      at: ev.at,
      data: ev.data,
    })),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function toSummary(detail: DemosTaskDetail): DemosTaskSummary {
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

function synthesizeAiDeliverable(id: string, role: AgentRoleId, ask: string, text: string, now: number): DemosDeliverable {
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

interface LocalDemosState {
  readonly hydrated: boolean;
  readonly mode: DemosMode;
  readonly agentUnconfigured: boolean;
  readonly personalAiBus: boolean;
  readonly busy: boolean;
  readonly scope: DemosScope;
  readonly activeRole: AgentRoleId;
  readonly activeBotId?: string;
  readonly activeJobId?: string;
  readonly byJob: ReadonlyMap<string, DemosTaskDetail>;
  readonly deletedJobs: ReadonlyMap<string, number>;
  readonly localReceipts: ReadonlyMap<string, DemosReceipt>;
  readonly personalBots: ReadonlyMap<string, StoredPersonalBot>;
  readonly plugins: readonly AppCommandSummary[];
  readonly error?: string;
}

const FALLBACK_BOT: DemosBot = DEFAULT_PERSONAL_BOTS[0] as DemosBot;

const EMPTY_SNAPSHOT: DemosSnapshot = {
  ready: false,
  mode: "none",
  personalAi: false,
  busy: false,
  me: "",
  city: null,
  cityClosed: false,
  canManageCity: false,
  scope: "self",
  activeRole: "editor",
  activeBot: FALLBACK_BOT,
  bots: DEFAULT_PERSONAL_BOTS,
  plugins: [],
  tasks: [],
  receipts: [],
};

function selectReadCommandForContext(commands: AppCommandSummary["commands"]): string | undefined {
  for (const preferred of ["list", "today", "status", "show"]) {
    const desc = commands[preferred];
    if (desc && desc.effect === "read" && (!desc.args.req || desc.args.req.length === 0)) {
      return preferred;
    }
  }
  for (const [cmdName, desc] of Object.entries(commands)) {
    if (desc.effect === "read" && (!desc.args.req || desc.args.req.length === 0)) {
      return cmdName;
    }
  }
  return undefined;
}

export function demosStudio(ctx: DemosCtx): DemosModel {
  const isPersonalAiActive = (busOptIn = false): boolean => busOptIn || personalAiOptedIn(ctx);
  const modeOf = (agentUnconfigured = false, busOptIn = false): DemosMode => {
    if (ctx["svc.agent"] !== undefined) {
      if (agentUnconfigured && isPersonalAiActive(busOptIn) && ctx["svc.ai"] !== undefined) {
        return "ai";
      }
      return "agent";
    }
    return ctx["svc.ai"] !== undefined ? "ai" : "none";
  };
  const initialCityDid = ctx.city.now().did;
  const receiptSlice = ctx.projections.register(demosReceiptsUnit(initialCityDid));
  const cityBotSlice = ctx.projections.register(demosBotsUnit(initialCityDid));

  const localState = cell<LocalDemosState>({
    hydrated: false,
    mode: modeOf(false, false),
    agentUnconfigured: false,
    personalAiBus: false,
    busy: false,
    scope: "self",
    activeRole: "editor",
    byJob: new Map(),
    deletedJobs: new Map(),
    localReceipts: new Map(),
    personalBots: new Map(),
    plugins: [],
  });

  let disposed = false;
  const pollGenByJob = new Map<string, number>();
  const activeWatchers = new Set<string>();

  const bumpJobPollGen = (jobId: string): number => {
    const next = (pollGenByJob.get(jobId) ?? 0) + 1;
    pollGenByJob.set(jobId, next);
    return next;
  };

  const cancelJobWatch = (jobId: string): void => {
    bumpJobPollGen(jobId);
    activeWatchers.delete(jobId);
  };

  const cancelAllWatches = (): void => {
    for (const id of [...pollGenByJob.keys()]) {
      bumpJobPollGen(id);
    }
    activeWatchers.clear();
  };

  const updateLocal = (
    patch: Partial<LocalDemosState> & {
      readonly clearError?: boolean;
      readonly clearActiveJob?: boolean;
      readonly clearActiveBot?: boolean;
    },
  ): void => {
    const cur = localState.getSnapshot();
    const nextAgentUnconfigured = patch.agentUnconfigured ?? cur.agentUnconfigured;
    const nextPersonalAiBus = patch.personalAiBus ?? cur.personalAiBus;
    const nextError = patch.clearError ? undefined : patch.error !== undefined ? patch.error : cur.error;
    const nextActiveJob = patch.clearActiveJob ? undefined : patch.activeJobId !== undefined ? patch.activeJobId : cur.activeJobId;
    const nextActiveBot = patch.clearActiveBot ? undefined : patch.activeBotId !== undefined ? patch.activeBotId : cur.activeBotId;
    localState.set({
      hydrated: patch.hydrated ?? cur.hydrated,
      mode: patch.mode ?? modeOf(nextAgentUnconfigured, nextPersonalAiBus),
      agentUnconfigured: nextAgentUnconfigured,
      personalAiBus: nextPersonalAiBus,
      busy: patch.busy ?? cur.busy,
      scope: patch.scope ?? cur.scope,
      activeRole: patch.activeRole ?? cur.activeRole,
      byJob: patch.byJob ?? cur.byJob,
      deletedJobs: patch.deletedJobs ?? cur.deletedJobs,
      localReceipts: patch.localReceipts ?? cur.localReceipts,
      personalBots: patch.personalBots ?? cur.personalBots,
      plugins: patch.plugins ?? cur.plugins,
      ...(nextActiveBot !== undefined ? { activeBotId: nextActiveBot } : {}),
      ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
      ...(nextError !== undefined ? { error: nextError } : {}),
    });
  };

  const probePersonalAiBus = async (): Promise<boolean> => {
    if (personalAiOptedIn(ctx)) return true;
    const bus = ctx.commandBus;
    if (!bus) return localState.getSnapshot().personalAiBus;
    try {
      const res = await bus.invoke("services", "list", { service: "ai" });
      if (!res.ok || res.data === null || typeof res.data !== "object") return false;
      const rows = (res.data as { rows?: unknown }).rows;
      if (!Array.isArray(rows)) return false;
      const opted = rows.some((item) => {
        if (item === null || typeof item !== "object") return false;
        const r = item as { name?: unknown; chosen?: unknown; active?: unknown };
        return r.name === "ai" && r.chosen === "personal-ai" && r.active === "personal-ai";
      });
      if (!disposed && opted !== localState.getSnapshot().personalAiBus) {
        updateLocal({ personalAiBus: opted });
      }
      return opted;
    } catch {
      return false;
    }
  };

  const probeAgentUnconfigured = async (): Promise<boolean> => {
    const agent = ctx["svc.agent"];
    if (!agent) {
      if (localState.getSnapshot().agentUnconfigured) {
        updateLocal({ agentUnconfigured: false });
      }
      return false;
    }
    const raced = await raceClockPause(
      agent.call("state", {}).then(
        (res) => ({ ok: true as const, res }),
        () => ({ ok: false as const }),
      ),
      ctx.clock.pause,
    );
    if (!raced.ok || !raced.value.ok) {
      return localState.getSnapshot().agentUnconfigured;
    }
    const unconfigured = isAgentStateUnconfigured(raced.value.res);
    if (!disposed) {
      updateLocal({ agentUnconfigured: unconfigured });
    }
    return unconfigured;
  };

  const recordLocalReceiptInState = (receipt: DemosReceipt): void => {
    const next = new Map(localState.getSnapshot().localReceipts);
    next.set(receipt.key, receipt);
    updateLocal({ localReceipts: next });
  };

  const ensureDeliverablePluginsDescribed = async (deliverables: readonly DemosDeliverable[]): Promise<void> => {
    const bus = ctx.commandBus;
    if (!bus || deliverables.length === 0) return;
    const curPlugins = localState.getSnapshot().plugins;
    const have = new Set(curPlugins.map((p) => p.app));
    const missing = new Set<string>();
    for (const deliv of deliverables) {
      if (deliv.kind !== "plugin_actions") continue;
      const preview = previewDeliverable(deliv);
      if (preview.kind !== "plugin_actions") continue;
      for (const act of preview.actions) {
        if (!have.has(act.app) && !SYSTEM_PLUGIN_APPS.has(act.app)) missing.add(act.app);
      }
    }
    if (missing.size === 0) return;
    const fetched: AppCommandSummary[] = [];
    for (const appName of missing) {
      const desc = await bus.describeApp(appName).catch(() => undefined);
      if (desc) fetched.push(desc);
    }
    if (fetched.length === 0 || disposed) return;
    const mergedMap = new Map(localState.getSnapshot().plugins.map((p) => [p.app, p]));
    for (const item of fetched) mergedMap.set(item.app, item);
    updateLocal({ plugins: [...mergedMap.values()].sort((a, b) => a.app.localeCompare(b.app)) });
  };

  const listPlugins = async (): Promise<readonly AppCommandSummary[]> => {
    const bus = ctx.commandBus;
    if (!bus) return localState.getSnapshot().plugins;
    const listed = await bus.listApps().catch(() => [] as readonly AppCommandSummary[]);
    const filtered = listed.filter((entry) => !SYSTEM_PLUGIN_APPS.has(entry.app));
    if (!disposed) {
      updateLocal({ plugins: filtered });
    }
    return filtered;
  };

  const upsertTask = async (task: DemosTaskDetail, persist = true): Promise<void> => {
    const cur = localState.getSnapshot();
    if (cur.deletedJobs.has(task.job)) return;
    const nextMap = new Map(cur.byJob);
    nextMap.set(task.job, task);
    if (nextMap.size > MAX_CACHED_TASKS_ITEMS) {
      const sorted = [...nextMap.values()].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
      nextMap.clear();
      for (const item of sorted.slice(0, MAX_CACHED_TASKS_ITEMS)) {
        nextMap.set(item.job, item);
      }
    }
    updateLocal({ byJob: nextMap });
    if (persist) {
      await ctx.data.write(TASKS_STORE_TYPE, task.job, serializeTask(task)).catch(() => {});
    }
    void ensureDeliverablePluginsDescribed(task.deliverables);
  };

  const loadLocalState = async (): Promise<void> => {
    const [taskRows, botRows, deletedRows, localReceiptRows] = await Promise.all([
      ctx.data.read(TASKS_STORE_TYPE).catch(() => []),
      ctx.data.read(BOTS_STORE_TYPE).catch(() => []),
      ctx.data.read(DELETED_TASKS_STORE_TYPE).catch(() => []),
      ctx.data.read(LOCAL_RECEIPTS_STORE_TYPE).catch(() => []),
    ]);
    if (disposed) return;
    const cityDid = ctx.city.source.getSnapshot().did;
    const cur = localState.getSnapshot();

    const parsedDeleted: { readonly job: string; readonly deletedAt: number }[] = [];
    for (const row of deletedRows) {
      const job = typeof row.value.job === "string" && row.value.job.trim() ? row.value.job.trim() : row.key.trim();
      if (!job) continue;
      const deletedAt = Number(row.value.deletedAt ?? 0);
      parsedDeleted.push({ job, deletedAt: Number.isFinite(deletedAt) ? deletedAt : 0 });
    }
    parsedDeleted.sort((a, b) => a.deletedAt - b.deletedAt || a.job.localeCompare(b.job));
    const boundedDeleted = parsedDeleted.slice(-MAX_DELETED_TASKS_ITEMS);
    const nextDeleted = new Map(cur.deletedJobs);
    for (const item of boundedDeleted) {
      nextDeleted.set(item.job, item.deletedAt);
    }

    const nextTasks = new Map(cur.byJob);
    for (const row of taskRows) {
      const parsed = parseStoredTask(row.key, row.value, cityDid);
      if (parsed && !nextDeleted.has(parsed.job) && !nextTasks.has(parsed.job)) {
        nextTasks.set(parsed.job, parsed);
      }
    }
    const nextPersonalBots = new Map(cur.personalBots);
    for (const row of botRows) {
      const parsed = parseStoredPersonalBot(row.key, row.value);
      if (parsed && !nextPersonalBots.has(parsed.id)) {
        nextPersonalBots.set(parsed.id, parsed);
      }
    }
    const nextLocalReceipts = new Map(cur.localReceipts);
    for (const row of localReceiptRows) {
      const parsed = parseStoredLocalReceipt(row.key, row.value);
      if (parsed && !nextLocalReceipts.has(parsed.key)) {
        nextLocalReceipts.set(parsed.key, parsed);
      }
    }
    updateLocal({
      hydrated: true,
      byJob: nextTasks,
      deletedJobs: nextDeleted,
      localReceipts: nextLocalReceipts,
      personalBots: nextPersonalBots,
    });
    for (const item of nextTasks.values()) {
      void ensureDeliverablePluginsDescribed(item.deliverables);
    }
  };

  let hydratePromise: Promise<void> | undefined;
  const ensureReady = (): Promise<void> => {
    if (!hydratePromise) {
      hydratePromise = Promise.all([loadLocalState(), localReady(receiptSlice), localReady(cityBotSlice)]).then(() => {
        if (!disposed) updateLocal({ hydrated: true });
      });
    }
    return hydratePromise;
  };

  const state = deriveKept(
    EMPTY_SNAPSHOT,
    [localState, receiptSlice, receiptSlice.status, cityBotSlice, cityBotSlice.status, ctx.city.source],
    (prev, local, receipts, recStatus, cityBotRecords, botStatus, view): DemosSnapshot => {
      if (!local.hydrated || !recStatus.ready || !botStatus.ready) return prev;
      const me = view.me ?? "";
      const cityDid = view.did;
      const coordinators = new Set(view.holders.coordinator);
      const canManageCity = me !== "" && coordinators.has(me);

      const personalBots = mergePersonalBots(local.personalBots);
      const cityBots = canManageCity ? mergeCityBots(cityBotRecords, coordinators) : [];
      const bots: readonly DemosBot[] = [...cityBots, ...personalBots];

      const matchedBot =
        local.activeBotId !== undefined
          ? bots.find((b) => b.id === local.activeBotId)
          : local.scope === "city" && canManageCity
            ? (bots.find((b) => b.scope === "city" && b.role === local.activeRole) ?? cityBots[0])
            : (bots.find((b) => b.scope === "self" && b.role === local.activeRole) ?? personalBots[0]);

      const activeBot: DemosBot = matchedBot ?? personalBots[0] ?? FALLBACK_BOT;
      const effectiveScope: DemosScope =
        local.activeBotId !== undefined ? activeBot.scope : local.scope === "city" && canManageCity ? "city" : activeBot.scope;
      const effectiveRole: AgentRoleId = local.activeBotId !== undefined ? activeBot.role : local.activeRole;

      const visibleDetails = [...local.byJob.values()]
        .filter((task) => {
          if (task.scope === "city" || (cityDid !== "" && task.owner === cityDid)) {
            return canManageCity;
          }
          if (me === "") return task.owner === "";
          return task.owner === "" || task.owner === me;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.job.localeCompare(b.job));

      const tasks = visibleDetails.map(toSummary);
      const active = local.activeJobId !== undefined ? visibleDetails.find((t) => t.job === local.activeJobId) : undefined;

      const receiptMap = new Map<string, DemosReceipt>();
      for (const pubRec of receipts) {
        receiptMap.set(pubRec.key, pubRec);
      }
      for (const locRec of local.localReceipts.values()) {
        if (locRec.by !== "" && me !== "" && locRec.by !== me) continue;
        const prevRec = receiptMap.get(locRec.key);
        if (!prevRec || locRec.at > prevRec.at) {
          receiptMap.set(locRec.key, locRec);
        }
      }
      const mergedReceipts = [...receiptMap.values()].sort(
        (a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
      );

      return {
        ready: true,
        mode: modeOf(local.agentUnconfigured, local.personalAiBus),
        personalAi: isPersonalAiActive(local.personalAiBus),
        busy: local.busy,
        me,
        city: cityDid !== "" ? cityDid : null,
        cityClosed: view.closed !== undefined,
        canManageCity,
        scope: effectiveScope,
        activeRole: effectiveRole,
        activeBot,
        bots,
        plugins: local.plugins,
        tasks,
        receipts: mergedReceipts,
        ...(active !== undefined ? { active } : {}),
        ...(local.error !== undefined ? { error: local.error } : {}),
      };
    },
  );

  const applyRemoteSnapshot = async (
    jobId: string,
    remote: {
      readonly bot?: string;
      readonly owner?: string;
      readonly role?: string;
      readonly state: string;
      readonly steps: number | bigint;
      readonly tokens: number | bigint;
      readonly text?: string;
      readonly error?: string;
      readonly pending?: DemosPending;
      readonly question?: { readonly callId: string; readonly prompt: string; readonly options: readonly string[] };
      readonly plan?: readonly { readonly title: string; readonly status: string }[];
      readonly checkpoints?: readonly {
        readonly seq: number | bigint;
        readonly label: string;
        readonly createdAt: number | bigint;
        readonly bytes: number | bigint;
      }[];
      readonly deliverables?: readonly {
        readonly id: string;
        readonly kind: string;
        readonly title: string;
        readonly summary: string;
        readonly body: string;
        readonly createdAt: number | bigint;
        readonly blobs?: readonly {
          readonly path: string;
          readonly cid: string;
          readonly mime: string;
          readonly size: number | bigint;
          readonly alt?: string;
        }[];
      }[];
      readonly events: readonly {
        readonly seq: number | bigint;
        readonly kind: string;
        readonly at: number | bigint;
        readonly data: string;
      }[];
    },
    appendEvents: boolean,
  ): Promise<DemosTaskDetail> => {
    const view = ctx.city.source.getSnapshot();
    const existing = localState.getSnapshot().byJob.get(jobId);
    const now = ctx.clock.now();
    const owner = remote.owner ?? existing?.owner ?? view.me ?? "";
    const scope: DemosScope = view.did !== "" && owner === view.did ? "city" : (existing?.scope ?? "self");
    const role: AgentRoleId = isAgentRole(remote.role) ? remote.role : (existing?.role ?? "editor");
    const bot = inferBotIdForTask(scope, role, remote.bot ?? existing?.bot);

    const incomingEvents: DemosEventItem[] = remote.events.map((ev) => ({
      seq: Number(ev.seq),
      kind: ev.kind,
      at: Number(ev.at),
      data: ev.data,
    }));
    const baseEvents = appendEvents && existing ? existing.events.filter((e) => e.seq > 0) : [];
    const incomingSeqs = new Set(incomingEvents.map((e) => e.seq));
    const events = [...baseEvents.filter((e) => !incomingSeqs.has(e.seq)), ...incomingEvents].sort((a, b) => a.seq - b.seq);

    const userEventAsk = (() => {
      const firstUser = events.find((e) => e.kind === "user");
      if (!firstUser) return "";
      try {
        const parsed = JSON.parse(firstUser.data) as { text?: unknown; ask?: unknown };
        if (typeof parsed.text === "string") return stripStandingInstructionsPrefix(parsed.text);
        if (typeof parsed.ask === "string") return stripStandingInstructionsPrefix(parsed.ask);
        return "";
      } catch {
        return "";
      }
    })();

    const plan = remote.plan !== undefined ? parsePlanList(remote.plan) : appendEvents ? (existing?.plan ?? []) : [];
    const checkpoints = remote.checkpoints !== undefined ? parseCheckpointList(remote.checkpoints) : (existing?.checkpoints ?? []);
    const deliverables =
      remote.deliverables !== undefined ? parseDeliverableList(remote.deliverables) : appendEvents ? (existing?.deliverables ?? []) : [];
    const question = remote.question !== undefined ? parseQuestion(remote.question) : undefined;
    const pending = remote.pending !== undefined ? parsePending(remote.pending) : undefined;
    const mergedText = remote.text !== undefined ? remote.text : appendEvents ? existing?.text : undefined;
    const resolvedError = remote.error ?? (remote.state === "failed" ? extractErrorEventText(events) : undefined);

    const detail: DemosTaskDetail = {
      job: jobId,
      bot,
      owner,
      scope,
      role,
      state: remote.state,
      ask: existing?.ask || userEventAsk || jobId,
      steps: Number(remote.steps),
      tokens: Number(remote.tokens),
      ...(mergedText !== undefined ? { text: mergedText } : {}),
      ...(resolvedError !== undefined ? { error: resolvedError } : {}),
      ...(remote.state === "waiting_approval" && pending !== undefined ? { pending } : {}),
      ...(remote.state === "waiting_approval" && question !== undefined ? { question } : {}),
      plan,
      checkpoints,
      deliverables,
      events,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    await upsertTask(detail, true);
    updateLocal({ clearError: true });
    return detail;
  };

  const watch = async (jobId: string, startCursor: number): Promise<void> => {
    if (localState.getSnapshot().deletedJobs.has(jobId)) return;
    const gen = bumpJobPollGen(jobId);
    activeWatchers.add(jobId);
    let cursor = startCursor;
    let consecutiveErrors = 0;
    try {
      while (!disposed && pollGenByJob.get(jobId) === gen) {
        const agent = ctx["svc.agent"];
        if (!agent || localState.getSnapshot().deletedJobs.has(jobId)) return;
        let delayMs = POLL_INTERVAL_MS;
        try {
          const snap = await agent.call("get", { job: jobId, after: cursor });
          if (disposed || pollGenByJob.get(jobId) !== gen) return;
          consecutiveErrors = 0;
          const detail = await applyRemoteSnapshot(jobId, snap, cursor > 0);
          const lastSeq = lastPositiveSeq(detail.events) || cursor;
          if (lastSeq > cursor) cursor = lastSeq;
          if (detail.state !== "queued" && detail.state !== "running") return;
        } catch (err) {
          if (disposed || pollGenByJob.get(jobId) !== gen) return;
          consecutiveErrors += 1;
          if (consecutiveErrors >= MAX_WATCH_TRANSIENT_ERRORS) {
            updateLocal({ error: errorMessage(err) });
            return;
          }
          delayMs = Math.min(POLL_MAX_INTERVAL_MS, POLL_INTERVAL_MS * 2 ** (consecutiveErrors - 1));
        }
        if (ctx.clock.pause) await ctx.clock.pause(delayMs);
        else return;
      }
    } finally {
      if (pollGenByJob.get(jobId) === gen) {
        activeWatchers.delete(jobId);
      }
    }
  };

  const openTask = async (jobId: string, activate: boolean): Promise<DemosTaskDetail | undefined> => {
    if (localState.getSnapshot().deletedJobs.has(jobId)) return undefined;
    const agent = ctx["svc.agent"];
    const cached = localState.getSnapshot().byJob.get(jobId);
    if (!agent) {
      if (cached && activate) {
        updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, activeRole: cached.role, clearError: true });
      }
      return cached;
    }

    if (cached) {
      if (activate) {
        updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, activeRole: cached.role, clearError: true });
      }
      const raced = await raceClockPause(
        agent.call("get", { job: jobId, after: 0 }).then(
          (value) => ({ fetched: true as const, value }),
          (err: unknown) => ({ fetched: false as const, err }),
        ),
        ctx.clock.pause,
      );
      if (!raced.ok || !raced.value.fetched || disposed) {
        if ((cached.state === "queued" || cached.state === "running") && !activeWatchers.has(jobId)) {
          void watch(jobId, lastPositiveSeq(cached.events));
        }
        return cached;
      }
      const detail = await applyRemoteSnapshot(jobId, raced.value.value, false);
      if (activate) {
        updateLocal({ activeJobId: detail.job, activeBotId: detail.bot, scope: detail.scope, activeRole: detail.role });
      }
      const lastSeq = lastPositiveSeq(detail.events);
      if (detail.state === "queued" || detail.state === "running") {
        void watch(jobId, lastSeq);
      } else {
        cancelJobWatch(jobId);
      }
      return detail;
    }

    if (activate) updateLocal({ busy: true, clearError: true });
    try {
      const snap = await agent.call("get", { job: jobId, after: 0 });
      if (disposed) return undefined;
      const detail = await applyRemoteSnapshot(jobId, snap, false);
      if (activate) {
        updateLocal({ activeJobId: detail.job, activeBotId: detail.bot, scope: detail.scope, activeRole: detail.role });
      }
      const lastSeq = lastPositiveSeq(detail.events);
      if (detail.state === "queued" || detail.state === "running") {
        void watch(jobId, lastSeq);
      } else {
        cancelJobWatch(jobId);
      }
      return detail;
    } catch (err) {
      if (!disposed && activate) updateLocal({ error: errorMessage(err) });
      return undefined;
    } finally {
      if (!disposed && activate) updateLocal({ busy: false });
    }
  };

  const open = (jobId: string): Promise<DemosTaskDetail | undefined> => openTask(jobId, true);

  const resumeCachedRunningWatches = (): void => {
    if (!ctx["svc.agent"] || disposed) return;
    const cur = localState.getSnapshot();
    for (const task of cur.byJob.values()) {
      if (cur.deletedJobs.has(task.job)) continue;
      if ((task.state === "queued" || task.state === "running") && !activeWatchers.has(task.job)) {
        void watch(task.job, lastPositiveSeq(task.events));
      }
    }
  };

  const refresh = async (): Promise<void> => {
    void listPlugins();
    void probePersonalAiBus();
    const agent = ctx["svc.agent"];
    if (!agent) {
      updateLocal({ agentUnconfigured: false });
      return;
    }
    await probeAgentUnconfigured();
    if (disposed) return;
    resumeCachedRunningWatches();

    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    try {
      const calls = [
        agent.call("list", { limit: MAX_CACHED_TASKS_ITEMS }),
        ...(canManageCity && cityDid !== ""
          ? [agent.call("list", { owner: cityDid, limit: MAX_CACHED_TASKS_ITEMS }).catch(() => ({ jobs: [] }))]
          : []),
      ];
      const results = await Promise.all(calls);
      if (disposed) return;
      const curSnap = localState.getSnapshot();
      const deletedSet = curSnap.deletedJobs;
      const curMap = new Map(curSnap.byJob);
      const toPersist: DemosTaskDetail[] = [];
      const toHydrate: string[] = [];

      for (const res of results) {
        for (const j of res.jobs) {
          if (deletedSet.has(j.job)) continue;
          const existing = curMap.get(j.job);
          const owner = j.owner ?? existing?.owner ?? me;
          const scope: DemosScope = cityDid !== "" && owner === cityDid ? "city" : (existing?.scope ?? "self");
          const role: AgentRoleId = isAgentRole(j.role) ? j.role : (existing?.role ?? "editor");
          const bot = inferBotIdForTask(scope, role, j.bot ?? existing?.bot);
          const cleanAsk = existing?.ask || stripStandingInstructionsPrefix(j.ask) || j.job;
          const merged: DemosTaskDetail = {
            job: j.job,
            bot,
            owner,
            scope,
            role,
            state: j.state,
            ask: cleanAsk,
            steps: Number(j.steps),
            tokens: Number(j.tokens),
            ...(existing?.text !== undefined ? { text: existing.text } : {}),
            ...(existing?.error !== undefined ? { error: existing.error } : {}),
            ...(existing?.pending !== undefined ? { pending: existing.pending } : {}),
            ...(existing?.question !== undefined ? { question: existing.question } : {}),
            plan: existing?.plan ?? [],
            checkpoints: existing?.checkpoints ?? [],
            deliverables: existing?.deliverables ?? [],
            events: existing?.events ?? [],
            createdAt: Number(j.createdAt),
            updatedAt: Number(j.updatedAt),
          };
          curMap.set(merged.job, merged);
          toPersist.push(merged);

          if (merged.state === "queued" || merged.state === "running") {
            if (!activeWatchers.has(merged.job)) {
              void watch(merged.job, lastPositiveSeq(merged.events));
            }
          } else {
            const remoteDelivCount = typeof j.deliverableCount === "number" ? Number(j.deliverableCount) : undefined;
            const remoteCpCount = typeof j.checkpointCount === "number" ? Number(j.checkpointCount) : undefined;
            if (needsRemoteHydration(merged, remoteDelivCount, remoteCpCount)) {
              toHydrate.push(merged.job);
            }
          }
        }
      }
      updateLocal({ byJob: curMap, clearError: true });
      for (const item of toPersist.slice(0, 15)) {
        void ctx.data.write(TASKS_STORE_TYPE, item.job, serializeTask(item)).catch(() => {});
      }
      if (toHydrate.length > 0 && !disposed) {
        const uniqueHydrate = [...new Set(toHydrate)].slice(0, 15);
        await Promise.allSettled(uniqueHydrate.map((id) => openTask(id, false)));
      }
    } catch (err) {
      if (!disposed) updateLocal({ error: errorMessage(err) });
    }
  };

  const saveBot = async (input: SaveBotInput): Promise<ActionOutcome<{ readonly bot: DemosBot; readonly removed?: boolean }>> => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    const snap = state.getSnapshot();
    const existing = input.id !== undefined ? snap.bots.find((b) => b.id === input.id) : undefined;
    const scope: DemosScope = input.scope ?? existing?.scope ?? "self";
    const role: AgentRoleId = input.role ?? existing?.role ?? "general";

    if (scope === "city") {
      if (!canManageCity || !cityDid) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            field: "scope",
            retryable: false,
            messageKey: "Only coordinators can manage City Demos bots.",
            nextStep: "Create a Personal Demos bot or sign in with a coordinator account.",
          },
        };
      }
      if (view.closed !== undefined) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "This city is closed to new records.",
          },
        };
      }
    }

    const now = ctx.clock.now();
    const generatedId = `${scope === "city" ? "city" : "my"}-${slugBotId(input.name, hexId(ctx.random.bytes(3)))}`;
    const id = (input.id?.trim() ? slugBotId(input.id, generatedId) : generatedId).slice(0, 64);
    const name = (input.name.trim() || existing?.name || id).slice(0, 120);
    const icon = (input.icon?.trim() || existing?.icon || defaultIconForRole(role, scope)).slice(0, 16);
    const prompt = (input.prompt ?? existing?.prompt ?? "").slice(0, 4000);
    const plugins = input.plugins !== undefined ? cleanPluginsList(input.plugins) : (existing?.plugins ?? []);
    const removed = input.remove === true;

    const savedBot: DemosBot = {
      id,
      name,
      icon,
      scope,
      role,
      prompt,
      plugins,
      updatedAt: now,
      custom: true,
    };

    if (scope === "city") {
      await CityBots.put(ctx.store, {
        key: id,
        to: cityDid,
        body: {
          id,
          name,
          icon,
          role,
          prompt,
          plugins: [...plugins],
          ...(removed ? { removed: true } : {}),
        },
      });
    } else {
      const storedEntry: StoredPersonalBot = {
        id,
        name,
        icon,
        role,
        prompt,
        plugins,
        updatedAt: now,
        removed,
      };
      const nextPersonal = new Map(localState.getSnapshot().personalBots);
      nextPersonal.set(id, storedEntry);
      updateLocal({ personalBots: nextPersonal });
      await ctx.data.write(BOTS_STORE_TYPE, id, serializePersonalBot(storedEntry)).catch(() => {});
    }

    if (!removed) {
      updateLocal({ activeBotId: id, scope, activeRole: role, clearActiveJob: existing === undefined });
    } else if (localState.getSnapshot().activeBotId === id) {
      updateLocal({ clearActiveBot: true, clearActiveJob: true });
    }

    return {
      ok: true,
      data: {
        bot: savedBot,
        ...(removed ? { removed: true } : {}),
      },
    };
  };

  const collectGrantedPluginSchemasAndContext = async (
    grantedPlugins: readonly string[],
    includeLocalContext: boolean,
  ): Promise<{
    readonly pluginSchemas?: string;
    readonly contextAttachments: readonly DemosAttachment[];
  }> => {
    const bus = ctx.commandBus;
    if (!bus || grantedPlugins.length === 0) {
      return {
        contextAttachments: [],
      };
    }

    const schemaMap: Record<string, unknown> = {};
    const contextAttachments: DemosAttachment[] = [];
    const updatedSummaries: AppCommandSummary[] = [];

    for (const pluginName of grantedPlugins) {
      if (SYSTEM_PLUGIN_APPS.has(pluginName)) continue;
      const desc = await bus.describeApp(pluginName).catch(() => undefined);
      if (!desc) continue;
      updatedSummaries.push(desc);
      schemaMap[pluginName] = desc.commands;
      if (includeLocalContext) {
        const readCmd = selectReadCommandForContext(desc.commands);
        if (readCmd) {
          const readDesc = desc.commands[readCmd];
          const readArgs = readDesc?.args.fields?.limit !== undefined ? { limit: 10 } : {};
          const outcome = await bus.invoke(pluginName, readCmd, readArgs).catch(() => undefined);
          if (outcome?.ok) {
            contextAttachments.push({
              name: `local-${pluginName}-${readCmd}.json`,
              mime: "application/json",
              text: JSON.stringify(outcome.data ?? {}, null, 2).slice(0, 80_000),
            });
          }
        }
      }
    }

    if (updatedSummaries.length > 0 && !disposed) {
      const merged = new Map(localState.getSnapshot().plugins.map((p) => [p.app, p]));
      for (const item of updatedSummaries) merged.set(item.app, item);
      updateLocal({ plugins: [...merged.values()].sort((a, b) => a.app.localeCompare(b.app)) });
    }

    const pluginSchemas = Object.keys(schemaMap).length > 0 ? JSON.stringify(schemaMap) : undefined;
    return {
      ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
      contextAttachments,
    };
  };

  const dispatch = async (options: DispatchOptions): Promise<ActionOutcome<DispatchResult>> => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const cityDid = view.did;
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    const snap = state.getSnapshot();

    let selectedBot: DemosBot | undefined;
    if (options.bot !== undefined && options.bot.trim() !== "") {
      const requestedId = options.bot.trim();
      const cityDefaultMatch = DEFAULT_CITY_BOTS.some((b) => b.id === requestedId) || requestedId.startsWith("city-");
      selectedBot = snap.bots.find((b) => b.id === requestedId);
      if (!selectedBot && cityDefaultMatch && !canManageCity) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            field: "bot",
            retryable: false,
            messageKey: "Only coordinators can dispatch City Demos tasks.",
            nextStep: "Use a Personal Demos bot or sign in with a coordinator account.",
          },
        };
      }
    }

    const scope: DemosScope = options.scope ?? selectedBot?.scope ?? snap.scope;
    if (scope === "city" && (!canManageCity || !cityDid)) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          field: "scope",
          retryable: false,
          messageKey: "Only coordinators can dispatch City Demos tasks.",
          nextStep: "Switch to a Personal Demos bot or sign in with a coordinator account.",
        },
      };
    }

    const role: AgentRoleId = options.role ?? selectedBot?.role ?? snap.activeRole;
    const targetBot: DemosBot =
      selectedBot ??
      (options.scope !== undefined || options.role !== undefined
        ? (snap.bots.find((b) => b.scope === scope && b.role === role) ?? snap.bots.find((b) => b.scope === scope) ?? snap.activeBot)
        : snap.activeBot);

    const botId = options.bot?.trim() || targetBot.id;
    const owner = scope === "city" ? cityDid : me;
    const agent = ctx["svc.agent"];

    const { pluginSchemas, contextAttachments } = await collectGrantedPluginSchemasAndContext(
      targetBot.plugins,
      options.includeLocalPluginContext === true,
    );
    const allAttachments: readonly DemosAttachment[] = [...(options.attachments ?? []), ...contextAttachments].slice(0, 20);
    const trimmedPrompt = targetBot.prompt.trim().replace(/\]\n\n/g, "] \n\n");
    const effectiveAsk = trimmedPrompt !== "" ? `[Standing instructions: ${trimmedPrompt}]\n\n${options.ask}` : options.ask;

    const [agentUnconfigured, hasPersonalAi] = await Promise.all([
      agent ? probeAgentUnconfigured() : Promise.resolve(false),
      probePersonalAiBus(),
    ]);
    const preferPersonalAi = agent !== undefined && agentUnconfigured && hasPersonalAi && ctx["svc.ai"] !== undefined;

    if (agent && !preferPersonalAi) {
      updateLocal({ busy: true, activeBotId: botId, scope, activeRole: role, clearError: true });
      let fallThroughToPersonalAi = false;
      try {
        const clientId = options.idempotencyKey ?? `dm_${hexId(ctx.random.bytes(6))}`;
        const started = await agent.call("start", {
          id: clientId,
          bot: botId,
          ...(owner !== "" ? { owner } : {}),
          role,
          ask: effectiveAsk,
          ...(targetBot.plugins.length > 0 ? { plugins: [...targetBot.plugins] } : {}),
          ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
          ...(allAttachments.length > 0
            ? {
                attachments: allAttachments.map((att) => ({
                  name: att.name,
                  mime: att.mime,
                  ...(att.text !== undefined ? { text: att.text } : {}),
                  ...(att.base64 !== undefined ? { base64: att.base64 } : {}),
                  ...(att.cid !== undefined ? { cid: att.cid } : {}),
                })),
              }
            : {}),
          ...(options.fromJob !== undefined ? { fromJob: options.fromJob } : {}),
          ...(options.fromCheckpoint !== undefined ? { fromCheckpoint: options.fromCheckpoint } : {}),
        });
        if (disposed) {
          return {
            ok: false,
            error: { code: "unavailable", retryable: true, messageKey: "Demos studio was unloaded." },
          };
        }
        const now = ctx.clock.now();
        const resolvedOwner = started.owner ?? owner;
        const resolvedRole: AgentRoleId = isAgentRole(started.role) ? started.role : role;
        const resolvedBot = started.bot ?? botId;
        const detail: DemosTaskDetail = {
          job: started.job,
          bot: resolvedBot,
          owner: resolvedOwner,
          scope,
          role: resolvedRole,
          state: started.state,
          ask: options.ask,
          steps: 0,
          tokens: 0,
          plan: [],
          checkpoints: [],
          deliverables: [],
          events: [
            {
              seq: 1,
              kind: "user",
              at: now,
              data: JSON.stringify({
                text: options.ask,
                attachments: allAttachments.map((a) => a.name),
                localContext: options.includeLocalPluginContext === true,
              }),
            },
          ],
          createdAt: now,
          updatedAt: now,
        };
        await upsertTask(detail, true);
        updateLocal({ activeJobId: started.job, activeBotId: resolvedBot });
        void watch(started.job, 0);
        return {
          ok: true,
          data: {
            job: started.job,
            bot: resolvedBot,
            state: started.state,
            mode: "agent",
            owner: resolvedOwner,
            scope,
            role: resolvedRole,
          },
        };
      } catch (err) {
        const msg = errorMessage(err);
        if ((isMissingAiKeyText(msg) || isAiQuotaText(msg)) && isPersonalAiActive(hasPersonalAi) && ctx["svc.ai"] !== undefined) {
          if (!disposed) updateLocal({ agentUnconfigured: true, mode: "ai", clearError: true });
          fallThroughToPersonalAi = true;
        } else {
          if (!disposed) updateLocal({ error: msg });
          return {
            ok: false,
            error: { code: "external_failed", retryable: true, messageKey: msg },
          };
        }
      } finally {
        if (!disposed && !fallThroughToPersonalAi) updateLocal({ busy: false });
      }
    }

    const ai = ctx["svc.ai"];
    if (!ai) {
      const msg = "Cloud Agent and AI services are unavailable.";
      updateLocal({ error: msg });
      return {
        ok: false,
        error: {
          code: "offline",
          retryable: true,
          messageKey: msg,
          nextStep: "Enable Cloud Agent or AI in Services, or reconnect to the city server.",
        },
      };
    }

    updateLocal({ busy: true, activeBotId: botId, scope, activeRole: role, clearError: true });
    try {
      const now = ctx.clock.now();
      const jobId = `ai_${hexId(ctx.random.bytes(6))}`;
      const roleSpec = DEMOS_ROLES.find((r) => r.id === role) ?? DEMOS_ROLES[0];
      const attachmentBlock =
        allAttachments.length > 0
          ? `\n\nAttached inputs:\n${allAttachments
              .map((a) => `- ${a.name} (${a.mime})${a.text ? `:\n${a.text.slice(0, 4000)}` : ""}`)
              .join("\n")}`
          : "";
      const res = await ai.call("chat", {
        messages: [
          {
            role: "system",
            content: `You are ${targetBot.name} (${roleSpec?.title ?? "Demos"}: ${targetBot.prompt || roleSpec?.summary || ""}). Draft clean, ready-to-sign content without filler.`,
          },
          { role: "user", content: `${options.ask}${attachmentBlock}` },
        ],
      });
      if (disposed) {
        return {
          ok: false,
          error: { code: "unavailable", retryable: true, messageKey: "Demos studio was unloaded." },
        };
      }
      const doneAt = ctx.clock.now();
      const deliverable = synthesizeAiDeliverable(`deliv_${hexId(ctx.random.bytes(4))}`, role, options.ask, res.text, doneAt);
      const detail: DemosTaskDetail = {
        job: jobId,
        bot: botId,
        owner,
        scope,
        role,
        state: "done",
        ask: options.ask,
        steps: 1,
        tokens: Number(res.tokens),
        text: res.text,
        plan: [{ title: "Draft deliverable", status: "done" }],
        checkpoints: [],
        deliverables: [deliverable],
        events: [
          {
            seq: 1,
            kind: "user",
            at: now,
            data: JSON.stringify({
              text: options.ask,
              attachments: allAttachments.map((a) => a.name),
              localContext: options.includeLocalPluginContext === true,
            }),
          },
          { seq: 2, kind: "done", at: doneAt, data: JSON.stringify({ text: res.text, steps: 1, tokens: Number(res.tokens) }) },
        ],
        createdAt: now,
        updatedAt: doneAt,
      };
      await upsertTask(detail, true);
      updateLocal({ activeJobId: jobId, activeBotId: botId });
      return {
        ok: true,
        data: {
          job: jobId,
          bot: botId,
          state: "done",
          mode: "ai",
          owner,
          scope,
          role,
        },
      };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return {
        ok: false,
        error: { code: "external_failed", retryable: true, messageKey: msg },
      };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const resolveTargetTask = (jobId?: string): DemosTaskDetail | undefined => {
    const cur = localState.getSnapshot();
    const id = jobId ?? cur.activeJobId;
    return id !== undefined ? cur.byJob.get(id) : undefined;
  };

  const answer = async (input: {
    readonly choice: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>> => {
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No parked question or approval request was found." },
      };
    }
    const callId = input.callId ?? target.question?.callId ?? target.pending?.callId;
    if (!callId) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No parked question or approval request was found." },
      };
    }
    const allow = input.allow ?? true;
    const trimmedChoice = input.choice.trim();
    const isQuestion = target.question !== undefined || target.pending?.tool === "ask_owner";
    if (isQuestion && allow && trimmedChoice === "") {
      return {
        ok: false,
        error: {
          code: "invalid",
          field: "choice",
          retryable: false,
          messageKey: "Choose or enter an answer.",
        },
      };
    }

    let overrideInput: string | undefined;
    if (isQuestion) {
      if (trimmedChoice !== "") {
        overrideInput = JSON.stringify({ answer: trimmedChoice });
      }
    } else if (allow && trimmedChoice.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmedChoice);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "choice",
              retryable: false,
              messageKey: "Tool argument override must be a valid JSON object.",
            },
          };
        }
        overrideInput = trimmedChoice;
      } catch {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "choice",
            retryable: false,
            messageKey: "Tool argument override must be a valid JSON object.",
          },
        };
      }
    }

    updateLocal({ busy: true, clearError: true });
    try {
      const res = await agent.call("approve", {
        job: target.job,
        callId,
        allow,
        ...(overrideInput !== undefined ? { input: overrideInput } : {}),
      });
      if (!disposed) {
        const cleared: DemosTaskDetail = {
          job: target.job,
          bot: target.bot,
          owner: target.owner,
          scope: target.scope,
          role: target.role,
          state: res.state,
          ask: target.ask,
          steps: target.steps,
          tokens: target.tokens,
          ...(target.text !== undefined ? { text: target.text } : {}),
          ...(target.error !== undefined ? { error: target.error } : {}),
          plan: target.plan,
          checkpoints: target.checkpoints,
          deliverables: target.deliverables,
          events: target.events,
          createdAt: target.createdAt,
          updatedAt: ctx.clock.now(),
        };
        await upsertTask(cleared, true);
        const lastSeq = lastPositiveSeq(target.events);
        void watch(target.job, lastSeq);
      }
      return { ok: true, data: { job: target.job, callId, allow, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const steer = async (input: {
    readonly text: string;
    readonly job?: string;
  }): Promise<ActionOutcome<{ readonly sent: boolean; readonly job: string; readonly state: string }>> => {
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const target = resolveTargetTask(input.job);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No active task to steer." },
      };
    }
    updateLocal({ busy: true, clearError: true });
    try {
      const res = await agent.call("say", { job: target.job, text: input.text });
      if (!disposed) {
        const lastSeq = lastPositiveSeq(target.events);
        const optimisticEvent: DemosEventItem = {
          seq: -ctx.clock.now(),
          kind: "steer",
          at: ctx.clock.now(),
          data: JSON.stringify({ text: input.text }),
        };
        await upsertTask(
          {
            ...target,
            state: res.state,
            events: [...target.events, optimisticEvent],
            updatedAt: ctx.clock.now(),
          },
          true,
        );
        void watch(target.job, lastSeq);
      }
      return { ok: true, data: { sent: true, job: target.job, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const checkpoints = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly job?: string; readonly checkpoints: readonly DemosCheckpoint[] }>> => {
    const cur = localState.getSnapshot();
    const targetId = jobId ?? cur.activeJobId;
    if (targetId === undefined) {
      return { ok: true, data: { checkpoints: [] } };
    }
    const agent = ctx["svc.agent"];
    const cached = cur.byJob.get(targetId);
    if (agent) {
      try {
        const callPromise = agent.call("checkpoints", { job: targetId });
        const res = cached
          ? await (async () => {
              const raced = await raceClockPause(callPromise, ctx.clock.pause);
              return raced.ok ? raced.value : undefined;
            })()
          : await callPromise;
        if (!res && cached) {
          return { ok: true, data: { job: cached.job, checkpoints: cached.checkpoints } };
        }
        if (res) {
          const list = parseCheckpointList(res.checkpoints);
          if (cached && !disposed) {
            await upsertTask({ ...cached, checkpoints: list }, true);
          }
          return { ok: true, data: { job: res.job, checkpoints: list } };
        }
      } catch (err) {
        if (cached) return { ok: true, data: { job: cached.job, checkpoints: cached.checkpoints } };
        return {
          ok: false,
          error: { code: "not_found", retryable: false, messageKey: errorMessage(err) },
        };
      }
    }
    if (!cached) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No task matches that job identifier." },
      };
    }
    return { ok: true, data: { job: cached.job, checkpoints: cached.checkpoints } };
  };

  const restore = async (input: {
    readonly seq: number;
    readonly ask?: string;
    readonly job?: string;
  }): Promise<ActionOutcome<{ readonly job: string; readonly restoredSeq: number; readonly state: string }>> => {
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const targetId = input.job ?? localState.getSnapshot().activeJobId;
    if (!targetId) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No task or checkpoint matches that identifier." },
      };
    }
    updateLocal({ busy: true, clearError: true });
    try {
      const trimmedAsk = input.ask?.trim();
      const res = await agent.call("restore", {
        job: targetId,
        seq: input.seq,
        ...(trimmedAsk ? { ask: trimmedAsk } : {}),
      });
      const restoredSeq = Number(res.restoredSeq);
      if (!disposed) {
        updateLocal({ activeJobId: res.job });
        await openTask(res.job, false);
      }
      return { ok: true, data: { job: res.job, restoredSeq, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const runAction = async (input: RunPluginActionInput): Promise<ActionOutcome<RunPluginActionResult>> => {
    const targetApp = input.app.trim();
    if (targetApp === "demos") {
      return {
        ok: false,
        error: {
          code: "forbidden",
          field: "app",
          retryable: false,
          messageKey: "Demos cannot invoke its own commands via runAction.",
        },
      };
    }

    const snap = state.getSnapshot();
    const explicitJobId = input.job?.trim();
    const task = resolveTargetTask(explicitJobId);
    if (explicitJobId !== undefined && explicitJobId !== "" && !task) {
      return {
        ok: false,
        error: {
          code: "not_found",
          field: "job",
          retryable: false,
          messageKey: "No task matches that job identifier.",
        },
      };
    }

    const botId = task?.bot ?? snap.activeBot.id;
    const targetBot =
      snap.bots.find((b) => b.id === botId) ??
      DEFAULT_PERSONAL_BOTS.find((b) => b.id === botId) ??
      DEFAULT_CITY_BOTS.find((b) => b.id === botId) ??
      snap.activeBot;

    if (!targetBot.plugins.includes(targetApp)) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          field: "app",
          retryable: false,
          messageKey: `Plugin "${targetApp}" is not granted to ${targetBot.name}.`,
          nextStep: "Grant this plugin in Demos Settings before running its commands.",
        },
      };
    }

    const bus = ctx.commandBus;
    if (!bus) {
      return {
        ok: false,
        error: {
          code: "unavailable",
          retryable: false,
          messageKey: "Device command bus is unavailable.",
          nextStep: "Open Demos inside a running Pol device profile.",
        },
      };
    }

    let parsedArgs: Record<string, unknown> = {};
    if (input.argsJson !== undefined && input.argsJson.trim() !== "") {
      try {
        const raw: unknown = JSON.parse(input.argsJson);
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "argsJson",
              retryable: false,
              messageKey: "Action arguments must be a valid JSON object.",
            },
          };
        }
        parsedArgs = raw as Record<string, unknown>;
      } catch {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "argsJson",
            retryable: false,
            messageKey: "Action arguments must be a valid JSON object.",
          },
        };
      }
    }

    const dryRun = input.dryRun === true;
    const outcome = await bus.invoke(targetApp, input.command, parsedArgs, {
      confirmed: true,
      ...(dryRun ? { dryRun: true } : {}),
    });
    if (!outcome.ok) return outcome;

    const deliverableId = input.deliverableId?.trim() || input.actionId?.trim() || `${targetApp}.${input.command}`;

    let receiptKey: string | undefined;
    if (!dryRun) {
      receiptKey = await recordPluginActionReceipt({
        data: ctx.data,
        city: ctx.city.source.getSnapshot(),
        now: ctx.clock.now(),
        job: task?.job ?? "direct",
        bot: targetBot.id,
        role: task?.role ?? targetBot.role,
        scope: task?.scope ?? targetBot.scope,
        deliverableId,
        title: `${targetApp}.${input.command}`,
        targetKeys: [`${targetApp}.${input.command}`],
        onLocalReceipt: recordLocalReceiptInState,
      });
    }

    return {
      ok: true,
      data: {
        executed: !dryRun,
        app: targetApp,
        command: input.command,
        ...(input.deliverableId ? { deliverableId: input.deliverableId } : {}),
        ...(input.actionId ? { actionId: input.actionId } : {}),
        resultJson: JSON.stringify(outcome.data ?? {}),
        ...(receiptKey ? { receiptKey } : {}),
        ...(dryRun ? { dryRun: true } : {}),
      },
    };
  };

  const adopt = async (input: {
    readonly deliverableId: string;
    readonly target?: AdoptTarget;
    readonly job?: string;
  }): Promise<ActionOutcome<AdoptResult>> => {
    let task = resolveTargetTask(input.job);
    if (!task && input.job !== undefined && ctx["svc.agent"] !== undefined) {
      task = await openTask(input.job, false);
    }
    if (!task) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No deliverable matches that identifier." },
      };
    }
    const deliverable = task.deliverables.find((d) => d.id === input.deliverableId);
    if (!deliverable) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No deliverable matches that identifier." },
      };
    }
    return adoptDeliverable({
      store: ctx.store,
      data: ctx.data,
      city: ctx.city.source.getSnapshot(),
      now: ctx.clock.now(),
      task,
      deliverable,
      onLocalReceipt: recordLocalReceiptInState,
      ...(input.target !== undefined ? { target: input.target } : {}),
    });
  };

  const stop = async (
    jobId?: string,
  ): Promise<ActionOutcome<{ readonly stopped: boolean; readonly job: string; readonly state: string }>> => {
    const agent = ctx["svc.agent"];
    if (!agent) {
      return {
        ok: false,
        error: { code: "offline", retryable: true, messageKey: "Cloud Agent service is not connected." },
      };
    }
    const target = resolveTargetTask(jobId);
    if (!target) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No active task to stop." },
      };
    }
    cancelJobWatch(target.job);
    try {
      const res = await agent.call("stop", { job: target.job });
      if (!disposed) {
        await upsertTask({ ...target, state: res.state, updatedAt: ctx.clock.now() }, true);
        updateLocal({ clearError: true });
      }
      return { ok: true, data: { stopped: true, job: target.job, state: res.state } };
    } catch (err) {
      const msg = errorMessage(err);
      if (!disposed) updateLocal({ error: msg });
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: msg } };
    }
  };

  const remove = async (
    jobId: string,
    dryRun?: boolean,
  ): Promise<ActionOutcome<{ readonly removed: boolean; readonly job: string; readonly dryRun?: boolean }>> => {
    const cur = localState.getSnapshot();
    if (!cur.byJob.has(jobId)) {
      return {
        ok: false,
        error: { code: "not_found", retryable: false, messageKey: "No cached task matches that job identifier." },
      };
    }
    if (dryRun === true) {
      return { ok: true, data: { removed: false, job: jobId, dryRun: true } };
    }
    cancelJobWatch(jobId);
    const now = ctx.clock.now();
    const nextMap = new Map(cur.byJob);
    nextMap.delete(jobId);

    const nextDeleted = new Map(cur.deletedJobs);
    nextDeleted.set(jobId, now);
    const evictedDeleted: string[] = [];
    if (nextDeleted.size > MAX_DELETED_TASKS_ITEMS) {
      const sortedDeleted = [...nextDeleted.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
      const excess = nextDeleted.size - MAX_DELETED_TASKS_ITEMS;
      for (let i = 0; i < excess; i++) {
        const entry = sortedDeleted[i];
        if (entry) {
          nextDeleted.delete(entry[0]);
          evictedDeleted.push(entry[0]);
        }
      }
    }

    updateLocal({
      byJob: nextMap,
      deletedJobs: nextDeleted,
      ...(cur.activeJobId === jobId ? { clearActiveJob: true } : {}),
    });
    await Promise.all([
      ctx.data.remove(TASKS_STORE_TYPE, jobId).catch(() => {}),
      ctx.data.write(DELETED_TASKS_STORE_TYPE, jobId, { job: jobId, deletedAt: now }).catch(() => {}),
      ...evictedDeleted.map((evictedId) => ctx.data.remove(DELETED_TASKS_STORE_TYPE, evictedId).catch(() => {})),
    ]);
    return { ok: true, data: { removed: true, job: jobId } };
  };

  const configure = async (input: {
    readonly bot?: string;
    readonly scope?: DemosScope;
    readonly role?: AgentRoleId;
    readonly clearActive?: boolean;
    readonly refresh?: boolean;
  }): Promise<ActionOutcome<{ readonly activeBot: string; readonly scope: DemosScope; readonly activeRole: AgentRoleId }>> => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const canManageCity = me !== "" && view.holders.coordinator.includes(me);
    const snap = state.getSnapshot();

    if (input.scope === "city" && !canManageCity) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          field: "scope",
          retryable: false,
          messageKey: "Only coordinators can switch to City Demos bots.",
          nextStep: "Use Personal scope or sign in with a coordinator account.",
        },
      };
    }

    let nextBot: DemosBot | undefined;
    let nextActiveJobId: string | undefined;
    let shouldClearActive = input.clearActive === true;

    if (input.bot !== undefined && input.bot.trim() !== "") {
      const requested = input.bot.trim();
      nextBot = snap.bots.find((b) => b.id === requested);
      if (!nextBot) {
        if (DEFAULT_CITY_BOTS.some((b) => b.id === requested) && !canManageCity) {
          return {
            ok: false,
            error: {
              code: "forbidden",
              field: "bot",
              retryable: false,
              messageKey: "Only coordinators can switch to City Demos bots.",
            },
          };
        }
        return {
          ok: false,
          error: {
            code: "not_found",
            field: "bot",
            retryable: false,
            messageKey: "No Demos bot matches that identifier.",
          },
        };
      }
      if (!shouldClearActive) {
        const latestForBot = snap.tasks.find((t) => t.bot === nextBot?.id);
        if (latestForBot) nextActiveJobId = latestForBot.job;
        else shouldClearActive = true;
      }
    }

    updateLocal({
      ...(nextBot ? { activeBotId: nextBot.id, scope: nextBot.scope, activeRole: nextBot.role } : {}),
      ...(!nextBot && input.scope !== undefined ? { scope: input.scope, clearActiveBot: true } : {}),
      ...(!nextBot && input.role !== undefined ? { activeRole: input.role } : {}),
      ...(nextActiveJobId !== undefined ? { activeJobId: nextActiveJobId, clearError: true } : {}),
      ...(shouldClearActive ? { clearActiveJob: true, clearError: true } : {}),
    });

    if (nextActiveJobId !== undefined && ctx["svc.agent"] !== undefined) {
      const latestDetail = localState.getSnapshot().byJob.get(nextActiveJobId);
      if (latestDetail && (latestDetail.state === "queued" || latestDetail.state === "running")) {
        if (!activeWatchers.has(latestDetail.job)) {
          void watch(latestDetail.job, lastPositiveSeq(latestDetail.events));
        }
      } else if (
        !latestDetail ||
        needsRemoteHydration(latestDetail) ||
        (latestDetail.events.length === 0 && latestDetail.deliverables.length === 0 && latestDetail.text === undefined)
      ) {
        await openTask(nextActiveJobId, false);
      }
    }

    if (input.refresh === true) {
      await refresh();
    }

    const updated = state.getSnapshot();
    return {
      ok: true,
      data: {
        activeBot: updated.activeBot.id,
        scope: updated.scope,
        activeRole: updated.activeRole,
      },
    };
  };

  const stopServices = ctx.on?.("services/changed", (svcName) => {
    if (svcName === "agent" || svcName === "ai") {
      updateLocal({ mode: modeOf(localState.getSnapshot().agentUnconfigured) });
      if (ctx["svc.agent"]) void refresh();
    }
  });

  ctx.effect(() => {
    void ensureReady().then(() => {
      if (disposed) return;
      void listPlugins();
      if (ctx["svc.agent"]) {
        resumeCachedRunningWatches();
        void refresh();
      }
    });
    return () => {
      disposed = true;
      cancelAllWatches();
      stopServices?.();
    };
  }, "demos.lifecycle");

  const commands = demosCommands(
    {
      ensureReady,
      snapshot: () => state.getSnapshot(),
      listPlugins,
      saveBot,
      configure,
      open,
      dispatch,
      answer,
      steer,
      checkpoints,
      restore,
      runAction,
      adopt,
      stop,
      remove,
    },
    () => ctx.clock.now(),
  );

  return {
    sources: { state },
    commands,
  };
}
