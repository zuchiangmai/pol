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
import { type AdoptResult, adoptDeliverable, recordPluginActionReceipt } from "./adopt.ts";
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
  type DemosScope,
  type DemosSnapshot,
  type DemosTaskDetail,
  type DemosTaskSummary,
  isAgentRole,
  isDeliverableKind,
  isDemosScope,
  previewDeliverable,
} from "./model.ts";
import { CityBots, demosBotsUnit, demosReceiptsUnit } from "./units.ts";

export type DemosCtx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "random", "svc.agent" | "svc.ai" | "commandBus">;

const TASKS_STORE_TYPE = "demos/tasks";
const BOTS_STORE_TYPE = "demos/bots";
const MAX_CACHED_TASKS_ITEMS = 50;
const POLL_INTERVAL_MS = 400;
const CACHED_READ_PAUSE_MS = 40;
const CACHED_READ_PAUSE_STEPS = 3;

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
    if (!trimmed || trimmed === "demos" || seen.has(trimmed)) continue;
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
  if (explicitBot && explicitBot.trim()) return explicitBot.trim();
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
  const ask = typeof value.ask === "string" ? value.ask : "";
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
    ...(typeof value.model === "string" && value.model ? { model: value.model } : {}),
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
    ...(task.model !== undefined ? { model: task.model } : {}),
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
    ...(detail.model !== undefined ? { model: detail.model } : {}),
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
  readonly busy: boolean;
  readonly scope: DemosScope;
  readonly activeRole: AgentRoleId;
  readonly activeBotId?: string;
  readonly activeJobId?: string;
  readonly byJob: ReadonlyMap<string, DemosTaskDetail>;
  readonly personalBots: ReadonlyMap<string, StoredPersonalBot>;
  readonly plugins: readonly AppCommandSummary[];
  readonly error?: string;
}

const FALLBACK_BOT: DemosBot = DEFAULT_PERSONAL_BOTS[0] as DemosBot;

const EMPTY_SNAPSHOT: DemosSnapshot = {
  ready: false,
  mode: "none",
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
  const modeOf = (): DemosMode => (ctx["svc.agent"] !== undefined ? "agent" : ctx["svc.ai"] !== undefined ? "ai" : "none");
  const initialCityDid = ctx.city.now().did;
  const receiptSlice = ctx.projections.register(demosReceiptsUnit(initialCityDid));
  const cityBotSlice = ctx.projections.register(demosBotsUnit(initialCityDid));

  const localState = cell<LocalDemosState>({
    hydrated: false,
    mode: modeOf(),
    busy: false,
    scope: "self",
    activeRole: "editor",
    byJob: new Map(),
    personalBots: new Map(),
    plugins: [],
  });

  let disposed = false;
  let pollGen = 0;

  const updateLocal = (
    patch: Partial<LocalDemosState> & {
      readonly clearError?: boolean;
      readonly clearActiveJob?: boolean;
      readonly clearActiveBot?: boolean;
    },
  ): void => {
    const cur = localState.getSnapshot();
    const nextError = patch.clearError ? undefined : patch.error !== undefined ? patch.error : cur.error;
    const nextActiveJob = patch.clearActiveJob ? undefined : patch.activeJobId !== undefined ? patch.activeJobId : cur.activeJobId;
    const nextActiveBot = patch.clearActiveBot ? undefined : patch.activeBotId !== undefined ? patch.activeBotId : cur.activeBotId;
    localState.set({
      hydrated: patch.hydrated ?? cur.hydrated,
      mode: patch.mode ?? modeOf(),
      busy: patch.busy ?? cur.busy,
      scope: patch.scope ?? cur.scope,
      activeRole: patch.activeRole ?? cur.activeRole,
      byJob: patch.byJob ?? cur.byJob,
      personalBots: patch.personalBots ?? cur.personalBots,
      plugins: patch.plugins ?? cur.plugins,
      ...(nextActiveBot !== undefined ? { activeBotId: nextActiveBot } : {}),
      ...(nextActiveJob !== undefined ? { activeJobId: nextActiveJob } : {}),
      ...(nextError !== undefined ? { error: nextError } : {}),
    });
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
        if (!have.has(act.app) && act.app !== "demos") missing.add(act.app);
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
    const filtered = listed.filter((entry) => entry.app !== "demos");
    if (!disposed) {
      updateLocal({ plugins: filtered });
    }
    return filtered;
  };

  const upsertTask = async (task: DemosTaskDetail, persist = true): Promise<void> => {
    const cur = localState.getSnapshot();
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
    const [taskRows, botRows] = await Promise.all([
      ctx.data.read(TASKS_STORE_TYPE).catch(() => []),
      ctx.data.read(BOTS_STORE_TYPE).catch(() => []),
    ]);
    if (disposed) return;
    const cityDid = ctx.city.source.getSnapshot().did;
    const cur = localState.getSnapshot();
    const nextTasks = new Map(cur.byJob);
    for (const row of taskRows) {
      const parsed = parseStoredTask(row.key, row.value, cityDid);
      if (parsed && !nextTasks.has(parsed.job)) {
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
    updateLocal({ hydrated: true, byJob: nextTasks, personalBots: nextPersonalBots });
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

      return {
        ready: true,
        mode: local.mode,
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
        receipts,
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
      readonly model?: string;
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
        if (typeof parsed.text === "string") return parsed.text;
        if (typeof parsed.ask === "string") return parsed.ask;
        return "";
      } catch {
        return "";
      }
    })();

    const plan = remote.plan !== undefined ? parsePlanList(remote.plan) : (existing?.plan ?? []);
    const checkpoints = remote.checkpoints !== undefined ? parseCheckpointList(remote.checkpoints) : (existing?.checkpoints ?? []);
    const deliverables = remote.deliverables !== undefined ? parseDeliverableList(remote.deliverables) : (existing?.deliverables ?? []);
    const question = remote.question !== undefined ? parseQuestion(remote.question) : undefined;
    const pending = remote.pending !== undefined ? parsePending(remote.pending) : undefined;
    const mergedModel = remote.model ?? existing?.model;
    const mergedText = remote.text ?? existing?.text;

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
      ...(mergedModel !== undefined ? { model: mergedModel } : {}),
      ...(mergedText !== undefined ? { text: mergedText } : {}),
      ...(remote.error !== undefined ? { error: remote.error } : {}),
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
    const gen = ++pollGen;
    let cursor = startCursor;
    while (!disposed && gen === pollGen) {
      const agent = ctx["svc.agent"];
      if (!agent) return;
      try {
        const snap = await agent.call("get", { job: jobId, after: cursor });
        if (disposed || gen !== pollGen) return;
        const detail = await applyRemoteSnapshot(jobId, snap, true);
        const lastSeq = detail.events.at(-1)?.seq ?? cursor;
        if (lastSeq > cursor) cursor = lastSeq;
        if (detail.state !== "queued" && detail.state !== "running") return;
      } catch (err) {
        if (disposed || gen !== pollGen) return;
        updateLocal({ error: errorMessage(err) });
        return;
      }
      if (ctx.clock.pause) await ctx.clock.pause(POLL_INTERVAL_MS);
      else return;
    }
  };

  const refresh = async (): Promise<void> => {
    updateLocal({ mode: modeOf() });
    void listPlugins();
    const agent = ctx["svc.agent"];
    if (!agent) return;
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
      const curMap = new Map(localState.getSnapshot().byJob);
      const toPersist: DemosTaskDetail[] = [];

      for (const res of results) {
        for (const j of res.jobs) {
          const existing = curMap.get(j.job);
          const owner = j.owner ?? existing?.owner ?? me;
          const scope: DemosScope = cityDid !== "" && owner === cityDid ? "city" : (existing?.scope ?? "self");
          const role: AgentRoleId = isAgentRole(j.role) ? j.role : (existing?.role ?? "editor");
          const bot = inferBotIdForTask(scope, role, j.bot ?? existing?.bot);
          const mergedModel = j.model ?? existing?.model;
          const merged: DemosTaskDetail = {
            job: j.job,
            bot,
            owner,
            scope,
            role,
            state: j.state,
            ask: j.ask || existing?.ask || j.job,
            steps: Number(j.steps),
            tokens: Number(j.tokens),
            ...(mergedModel !== undefined ? { model: mergedModel } : {}),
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
        }
      }
      updateLocal({ byJob: curMap, clearError: true });
      for (const item of toPersist.slice(0, 15)) {
        void ctx.data.write(TASKS_STORE_TYPE, item.job, serializeTask(item)).catch(() => {});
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

  const open = async (jobId: string): Promise<DemosTaskDetail | undefined> => {
    pollGen++;
    const agent = ctx["svc.agent"];
    const cached = localState.getSnapshot().byJob.get(jobId);
    if (!agent) {
      if (cached) {
        updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, activeRole: cached.role, clearError: true });
      }
      return cached;
    }

    if (cached) {
      updateLocal({ activeJobId: cached.job, activeBotId: cached.bot, scope: cached.scope, activeRole: cached.role, clearError: true });
      const raced = await raceClockPause(agent.call("get", { job: jobId, after: 0 }), ctx.clock.pause);
      if (!raced.ok) {
        return cached;
      }
      if (disposed) return cached;
      const detail = await applyRemoteSnapshot(jobId, raced.value, false);
      updateLocal({ activeJobId: detail.job, activeBotId: detail.bot, scope: detail.scope, activeRole: detail.role });
      const lastSeq = detail.events.at(-1)?.seq ?? 0;
      if (detail.state === "queued" || detail.state === "running") {
        void watch(jobId, lastSeq);
      }
      return detail;
    }

    updateLocal({ busy: true, clearError: true });
    try {
      const snap = await agent.call("get", { job: jobId, after: 0 });
      if (disposed) return undefined;
      const detail = await applyRemoteSnapshot(jobId, snap, false);
      updateLocal({ activeJobId: detail.job, activeBotId: detail.bot, scope: detail.scope, activeRole: detail.role });
      const lastSeq = detail.events.at(-1)?.seq ?? 0;
      if (detail.state === "queued" || detail.state === "running") {
        void watch(jobId, lastSeq);
      }
      return detail;
    } catch (err) {
      if (!disposed) updateLocal({ error: errorMessage(err) });
      return undefined;
    } finally {
      if (!disposed) updateLocal({ busy: false });
    }
  };

  const collectGrantedPluginSchemasAndContext = async (
    grantedPlugins: readonly string[],
    includeLocalContext: boolean,
  ): Promise<{
    readonly pluginSchemas?: string;
    readonly contextAttachments: readonly DemosAttachment[];
    readonly tainted: boolean;
  }> => {
    const bus = ctx.commandBus;
    if (!bus || grantedPlugins.length === 0) {
      return {
        contextAttachments: [],
        tainted: includeLocalContext,
      };
    }

    const schemaMap: Record<string, unknown> = {};
    const contextAttachments: DemosAttachment[] = [];
    const updatedSummaries: AppCommandSummary[] = [];

    for (const pluginName of grantedPlugins) {
      if (pluginName === "demos") continue;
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
      tainted: includeLocalContext || contextAttachments.length > 0,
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

    const { pluginSchemas, contextAttachments, tainted } = await collectGrantedPluginSchemasAndContext(
      targetBot.plugins,
      options.includeLocalPluginContext === true,
    );
    const allAttachments: readonly DemosAttachment[] = [...(options.attachments ?? []), ...contextAttachments].slice(0, 20);
    const effectiveAsk =
      targetBot.custom === true && targetBot.prompt.trim() !== ""
        ? `[Standing instructions: ${targetBot.prompt.trim()}]\n\n${options.ask}`
        : options.ask;

    if (agent) {
      updateLocal({ busy: true, activeBotId: botId, scope, activeRole: role, clearError: true });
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
          ...(tainted ? { tainted: true } : {}),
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
          sandbox: options.sandbox ?? true,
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
                tainted,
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
        if (!disposed) updateLocal({ error: msg });
        return {
          ok: false,
          error: { code: "external_failed", retryable: true, messageKey: msg },
        };
      } finally {
        if (!disposed) updateLocal({ busy: false });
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
        model: res.model,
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
              tainted,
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
    updateLocal({ busy: true, clearError: true });
    try {
      const res = await agent.call("approve", {
        job: target.job,
        callId,
        allow,
        ...(input.choice !== "" ? { input: JSON.stringify({ answer: input.choice }) } : {}),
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
          ...(target.model !== undefined ? { model: target.model } : {}),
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
        const lastSeq = target.events.at(-1)?.seq ?? 0;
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
        const lastSeq = target.events.reduce((max, ev) => (ev.seq > max ? ev.seq : max), 0);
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
        if (res.state === "queued" || res.state === "running") {
          const existing = localState.getSnapshot().byJob.get(res.job);
          void watch(res.job, existing?.events.reduce((max, ev) => (ev.seq > max ? ev.seq : max), 0) ?? 0);
        } else {
          await open(res.job);
        }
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
    const outcome = await bus.invoke(input.app, input.command, parsedArgs, {
      confirmed: true,
      ...(dryRun ? { dryRun: true } : {}),
    });
    if (!outcome.ok) return outcome;

    const snap = state.getSnapshot();
    const task = resolveTargetTask(input.job);
    const deliverableId = input.deliverableId?.trim() || input.actionId?.trim() || `${input.app}.${input.command}`;

    let receiptKey: string | undefined;
    if (!dryRun) {
      receiptKey = await recordPluginActionReceipt({
        store: ctx.store,
        city: ctx.city.source.getSnapshot(),
        job: task?.job ?? "direct",
        bot: task?.bot ?? snap.activeBot.id,
        role: task?.role ?? snap.activeRole,
        scope: task?.scope ?? snap.scope,
        deliverableId,
        title: `${input.app}.${input.command}`,
        targetKeys: [`${input.app}.${input.command}`],
      });
    }

    return {
      ok: true,
      data: {
        executed: !dryRun,
        app: input.app,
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
      task = await open(input.job);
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
    pollGen++;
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
    const nextMap = new Map(cur.byJob);
    nextMap.delete(jobId);
    if (cur.activeJobId === jobId) pollGen++;
    updateLocal({
      byJob: nextMap,
      ...(cur.activeJobId === jobId ? { clearActiveJob: true } : {}),
    });
    await ctx.data.remove(TASKS_STORE_TYPE, jobId).catch(() => {});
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
      pollGen++;
      if (!shouldClearActive) {
        const latestForBot = snap.tasks.find((t) => t.bot === nextBot?.id);
        if (latestForBot) nextActiveJobId = latestForBot.job;
        else shouldClearActive = true;
      }
    }

    if (shouldClearActive) {
      pollGen++;
    }

    updateLocal({
      ...(nextBot ? { activeBotId: nextBot.id, scope: nextBot.scope, activeRole: nextBot.role } : {}),
      ...(!nextBot && input.scope !== undefined ? { scope: input.scope, clearActiveBot: true } : {}),
      ...(!nextBot && input.role !== undefined ? { activeRole: input.role } : {}),
      ...(nextActiveJobId !== undefined ? { activeJobId: nextActiveJobId, clearError: true } : {}),
      ...(shouldClearActive ? { clearActiveJob: true, clearError: true } : {}),
    });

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
      updateLocal({ mode: modeOf() });
      if (svcName === "agent" && ctx["svc.agent"]) void refresh();
    }
  });

  ctx.effect(() => {
    void ensureReady().then(() => {
      if (disposed) return;
      void listPlugins();
      if (ctx["svc.agent"]) void refresh();
    });
    return () => {
      disposed = true;
      pollGen++;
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
