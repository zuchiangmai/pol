import { automaticArticle, cityArticle, recapSource } from "@pol/app-kit";
import { hasOpenTask } from "./bots.ts";
import { isGardenSite } from "./garden.ts";
import {
  CORE_CITY_MCP_PLUGINS,
  type DemosDraftRef,
  type DemosSnapshot,
  type DemosTaskDetail,
  isPlainRecord,
  parseBodyJson,
  resolveBotConnectedPlugins,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";
import { childDrafts } from "./recap-delivery.ts";
import { committedTurnsForTask } from "./turn-store.ts";
import { type DemosHomeTurn, parseEventJson, projectHomeTurns } from "./turns.ts";

export interface ChatRow {
  readonly key: string;
  readonly task: DemosTaskDetail;
  readonly turn: DemosHomeTurn;
  readonly order: number;
}

function latestRoutineData(task: DemosTaskDetail): string | undefined {
  if (task.recapProvenance?.triggerJson) return task.recapProvenance.triggerJson;
  return task.entries?.findLast((e) => e.kind === "routine")?.data;
}

export function editorialEvent(task: DemosTaskDetail) {
  if (task.scope !== "self" || task.summaryOnly) return;
  const raw = latestRoutineData(task);
  if (!raw) return;
  const data = parseBodyJson(raw);
  if (data?.cityEditorial !== true || data.manual !== false) return;
  if (isPlainRecord(data.waitingFor) && typeof data.waitingFor.event === "string") return data.waitingFor.event;
  return cityArticle(raw)?.event;
}

export function assignedRecaps(tasks: readonly DemosTaskDetail[], owner: string, bot: string, eventRef = "") {
  const latest = new Map<string, { event: string; title: string; href: string; updated: number }>();
  if (!owner || !bot) return [];
  for (const task of tasks) {
    if (task.owner !== owner || task.bot !== bot || task.accessError) continue;
    const event = editorialEvent(task);
    if (!event || (eventRef && eventRef !== event)) continue;
    const key = eventRef ? task.job : event;
    if ((latest.get(key)?.updated ?? -1) >= task.updatedAt) continue;
    const raw = latestRoutineData(task);
    const title = task.recapProvenance?.eventTitle ?? (raw ? parseBodyJson(raw)?.eventTitle : undefined);
    if (typeof title !== "string" || !title.trim()) continue;
    const row = projectChat(task, [task]).rows.at(-1);
    if (!row) continue;
    latest.set(key, {
      event,
      title: title.slice(0, 120),
      href: `/demos?bot=${encodeURIComponent(bot)}&message=${encodeURIComponent(row.key)}`,
      updated: task.updatedAt,
    });
  }
  const rows = [...latest.values()].sort((a, b) => b.updated - a.updated);
  return eventRef ? rows : rows.slice(0, 12);
}

export function delegatedJobs(task: DemosTaskDetail) {
  const children = new Set(childDrafts(task));
  if (task.scope !== "self" || !task.owner) return children;
  if (task.delegatedChildren) {
    for (const child of task.delegatedChildren) {
      if (child && child !== task.job) children.add(child);
    }
  }
  for (const entry of task.entries ?? []) {
    if (entry.kind !== "delegation" || !entry.data) continue;
    const child = parseBodyJson(entry.data)?.child;
    if (typeof child === "string" && child && child !== task.job) children.add(child);
  }
  return children;
}

interface CachedInChat {
  readonly entriesRef: DemosTaskDetail["entries"];
  readonly entriesLen: number;
  readonly summaryOnly: boolean | undefined;
  readonly scope: DemosTaskDetail["scope"];
  readonly owner: string;
  readonly deliverablesLen: number;
  readonly inChatMeta: boolean | undefined;
  readonly value: boolean | undefined;
}

const inChatCache = new WeakMap<DemosTaskDetail, CachedInChat>();

function computeInChat(task: DemosTaskDetail): boolean | undefined {
  if (task.summaryOnly) return false;
  if (editorialEvent(task)) return true;
  if (task.recapProvenance) {
    const raw = task.recapProvenance.triggerJson;
    if (task.scope === "self" && (parseBodyJson(raw)?.manual === true || automaticArticle(raw)) && recapSource(raw)) return true;
  }
  const entries = task.entries ?? [];
  for (const entry of entries) {
    if (
      entry.kind === "routine" &&
      task.scope === "self" &&
      entry.data &&
      (parseBodyJson(entry.data)?.manual === true || automaticArticle(entry.data)) &&
      recapSource(entry.data)
    )
      return true;
    if (entry.kind !== "user") continue;
    const mine = entry.data ? parseBodyJson(entry.data)?.inChat : undefined;
    if (typeof mine === "boolean") return mine;
  }
  if (typeof task.inChat === "boolean") return task.inChat;
  if (task.scope === "self" && task.owner && delegatedJobs(task).size > 0) return true;
}

export function inChat(task: DemosTaskDetail): boolean | undefined {
  const cached = inChatCache.get(task);
  if (
    cached &&
    cached.entriesRef === task.entries &&
    cached.entriesLen === (task.entries?.length ?? 0) &&
    cached.summaryOnly === task.summaryOnly &&
    cached.scope === task.scope &&
    cached.owner === task.owner &&
    cached.deliverablesLen === task.deliverables.length &&
    cached.inChatMeta === task.inChat
  ) {
    return cached.value;
  }
  const value = computeInChat(task);
  inChatCache.set(task, {
    entriesRef: task.entries,
    entriesLen: task.entries?.length ?? 0,
    summaryOnly: task.summaryOnly,
    scope: task.scope,
    owner: task.owner,
    deliverablesLen: task.deliverables.length,
    inChatMeta: task.inChat,
    value,
  });
  return value;
}

export function directChat(task: DemosTaskDetail) {
  if (inChat(task) === false) return false;
  if (task.hasBackgroundOrigin === true) return false;
  const entries = task.entries ?? [];
  const origin = entries.find((entry) => entry.kind !== "user" && entry.kind !== "checkpoint");
  if (origin?.kind === "routine") return false;
  if (!hasOpenTask(task.state)) return true;
  const last = entries.findLast(
    (entry) => entry.kind === "status" && (entry.mode === "done" || entry.mode === "stopped" || entry.mode === "failed"),
  );
  return !entries.some((entry) => entry.kind === "routine" && entry.entryId > (last?.entryId ?? 0));
}

export function pendingInputs(task: DemosTaskDetail | undefined) {
  const pending = task?.pending;
  if (
    task?.state !== "waiting_approval" ||
    task.scope !== "self" ||
    pending?.tool !== "ask_owner" ||
    !pending.callId.startsWith("inputs-") ||
    !directChat(task)
  )
    return;
  const args = parseEventJson(pending.input);
  const apps = args?.waitForApps ?? [];
  const files = args?.waitForFiles ?? [];
  const options = args?.options ?? [];
  if (
    !Array.isArray(options) ||
    options.length ||
    !Array.isArray(apps) ||
    !Array.isArray(files) ||
    !(apps.length || files.length) ||
    apps.length > 12 ||
    files.length > 20 ||
    !apps.every((app): app is string => typeof app === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(app)) ||
    !files.every((file): file is string => typeof file === "string" && !!file.trim() && file.length <= 255)
  )
    return;
  const uploads = isPlainRecord(args?.uploads) ? Object.values(args.uploads) : [];
  const prompt = task.question?.prompt ?? (typeof args?.prompt === "string" ? args.prompt.trim() : "");
  return { job: task.job, callId: pending.callId, apps: [...new Set(apps)], files: [...new Set(files)], uploads, prompt };
}

export function appAccess(snap: DemosSnapshot, app: string) {
  const connected = resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins).includes(app);
  const device = snap.disabledPlugins.includes(app);
  const grantBot = !resolveBotConnectedPlugins(snap.activeBot, snap.plugins).includes(app);
  const available =
    !SYSTEM_PLUGIN_APPS.has(app) && (snap.plugins.some((p) => p.app === app) || CORE_CITY_MCP_PLUGINS.some((id) => id === app));
  return { connected, device, grantBot, available };
}

const READY_STATES = new Set(["done", "stopped", "failed"]);

export function selectedDraft(active: DemosTaskDetail | undefined, source: DemosTaskDetail | undefined, ref: DemosDraftRef) {
  if (
    !active ||
    !source ||
    !READY_STATES.has(active.state) ||
    !READY_STATES.has(source.state) ||
    active.scope !== source.scope ||
    active.bot !== source.bot ||
    active.owner !== source.owner ||
    source.job !== ref.job ||
    inChat(active) !== true ||
    inChat(source) !== true
  )
    return;
  return source.deliverables.find((item) => item.id === ref.deliverableId && (item.kind === "post_article" || isGardenSite(item)));
}

interface CachedTaskRows {
  readonly turnsRef: readonly DemosHomeTurn[];
  readonly createdAt: number;
  readonly rows: readonly ChatRow[];
}

const taskRowsCache = new WeakMap<readonly DemosHomeTurn[], CachedTaskRows>();

function projectTaskRows(task: DemosTaskDetail, entries: readonly DemosHomeTurn[]): readonly ChatRow[] {
  const cached = taskRowsCache.get(entries);
  if (cached && cached.turnsRef === entries && cached.createdAt === task.createdAt) {
    return cached.rows;
  }
  const out: ChatRow[] = [];
  let order = 0;
  const ready = new Set<string>();
  const covered = new Set<DemosHomeTurn>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const turn = entries[i];
    if (turn?.kind === "user") ready.clear();
    if (turn?.kind === "ask_card" && turn.ready) for (const app of turn.ready.apps) ready.add(app);
    if (turn?.kind === "permission_card" && turn.variant === "connector" && turn.app && ready.has(turn.app)) covered.add(turn);
  }
  for (const turn of entries) {
    if (turn.kind === "checkpoint" || covered.has(turn)) continue;
    order = Math.max(order, turn.at || task.createdAt);
    out.push({ key: `${task.job}:${turn.id}`, task, turn, order });
  }
  taskRowsCache.set(entries, { turnsRef: entries, createdAt: task.createdAt, rows: out });
  return out;
}

export function projectCommittedChat(
  current: DemosTaskDetail | undefined,
  tasks: readonly DemosTaskDetail[],
  viewer?: { owner: string; bot: string },
): { readonly turns: readonly DemosHomeTurn[]; readonly rows: readonly ChatRow[] } {
  const active = current ?? tasks.find((task) => viewer && task.bot === viewer.bot && task.owner === viewer.owner && editorialEvent(task));
  if (!active || inChat(active) === false) return { turns: [], rows: [] };
  const turns = committedTurnsForTask(active);
  const history = tasks.filter(
    (task) =>
      task.job !== active.job &&
      task.bot === active.bot &&
      task.scope === active.scope &&
      task.owner === active.owner &&
      inChat(task) === true,
  );
  if (history.length === 0) {
    return { turns, rows: projectTaskRows(active, turns) };
  }
  const rows: ChatRow[] = [];
  const ordered = [...history, active].sort((a, b) => a.createdAt - b.createdAt);
  for (const task of ordered) {
    const entries = task === active ? turns : committedTurnsForTask(task);
    for (const row of projectTaskRows(task, entries)) rows.push(row);
  }
  rows.sort((a, b) => a.order - b.order);
  return { turns, rows };
}

export function projectChat(
  current: DemosTaskDetail | undefined,
  tasks: readonly DemosTaskDetail[],
  viewer?: { owner: string; bot: string },
): { readonly turns: readonly DemosHomeTurn[]; readonly rows: readonly ChatRow[] } {
  const active = current ?? tasks.find((task) => viewer && task.bot === viewer.bot && task.owner === viewer.owner && editorialEvent(task));
  const rows: ChatRow[] = [];
  if (!active || inChat(active) === false) return { turns: [], rows };
  const turns = projectHomeTurns(active);
  const history = tasks.filter(
    (task) =>
      task.job !== active.job &&
      task.bot === active.bot &&
      task.scope === active.scope &&
      task.owner === active.owner &&
      inChat(task) === true,
  );
  const ordered = [...history, active].sort((a, b) => a.createdAt - b.createdAt);
  for (const task of ordered) {
    const entries = task === active ? turns : projectHomeTurns(task);
    for (const row of projectTaskRows(task, entries)) rows.push(row);
  }
  rows.sort((a, b) => a.order - b.order);
  return { turns, rows };
}
