import {
  type AgentRoleId,
  DEFAULT_CITY_BOTS,
  DEFAULT_PERSONAL_BOTS,
  type DemosBot,
  type DemosCityBotRecord,
  type DemosSnapshot,
  LEGACY_CONTENT_BOT,
  RETIRED_PRESET_BOT_IDS,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";

export function hexId(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function slugBotId(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function cleanPluginsList(raw: unknown): readonly string[] {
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

export function cleanBotIdList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || RETIRED_PRESET_BOT_IDS.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed.slice(0, 64));
    if (out.length >= 64) break;
  }
  return out;
}

export function projectDockSidebarBots(params: {
  readonly bots: readonly DemosBot[];
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly botOrder: readonly string[];
  readonly activeBotId: string;
}): {
  readonly orderedAll: readonly DemosBot[];
  readonly visible: readonly DemosBot[];
  readonly pinned: readonly DemosBot[];
  readonly unpinned: readonly DemosBot[];
  readonly hidden: readonly DemosBot[];
} {
  const orderIndex = new Map<string, number>();
  params.botOrder.forEach((id, idx) => {
    if (!orderIndex.has(id)) orderIndex.set(id, idx);
  });
  const naturalIndex = new Map<string, number>();
  params.bots.forEach((bot, idx) => {
    naturalIndex.set(bot.id, idx);
  });
  const orderedAll = [...params.bots].sort((a, b) => {
    const ai = orderIndex.get(a.id);
    const bi = orderIndex.get(b.id);
    if (ai !== undefined && bi !== undefined) return ai - bi;
    if (ai !== undefined) return -1;
    if (bi !== undefined) return 1;
    return (naturalIndex.get(a.id) ?? 0) - (naturalIndex.get(b.id) ?? 0);
  });

  const hiddenSet = new Set(params.hiddenBots);
  let visible = orderedAll.filter((bot) => !hiddenSet.has(bot.id));
  if (visible.length === 0 && orderedAll.length > 0) {
    const fallback = orderedAll.find((bot) => bot.id === params.activeBotId) ?? orderedAll[0];
    if (fallback) visible = [fallback];
  }
  const visibleSet = new Set(visible.map((bot) => bot.id));
  const pinnedSet = new Set(params.pinnedBots);
  const pinned = visible.filter((bot) => pinnedSet.has(bot.id));
  const unpinned = visible.filter((bot) => !pinnedSet.has(bot.id));
  const hidden = orderedAll.filter((bot) => !visibleSet.has(bot.id));

  return { orderedAll, visible, pinned, unpinned, hidden };
}

export function computeReplaceBotSidebarPatch(params: {
  readonly bots: readonly DemosBot[];
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly botOrder: readonly string[];
  readonly sourceBotId: string;
  readonly targetBotId: string;
}): {
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly botOrder: readonly string[];
} {
  if (params.sourceBotId === params.targetBotId) {
    return {
      pinnedBots: params.pinnedBots,
      hiddenBots: params.hiddenBots.filter((id) => id !== params.targetBotId),
      botOrder: params.botOrder,
    };
  }
  const projected = projectDockSidebarBots({
    bots: params.bots,
    pinnedBots: params.pinnedBots,
    hiddenBots: params.hiddenBots,
    botOrder: params.botOrder,
    activeBotId: params.sourceBotId,
  });
  const baseIds = projected.orderedAll.map((b) => b.id);
  if (!baseIds.includes(params.targetBotId)) {
    baseIds.push(params.targetBotId);
  }
  const withoutTarget = baseIds.filter((id) => id !== params.targetBotId);
  const sourceIdx = withoutTarget.indexOf(params.sourceBotId);
  const nextOrder = [...withoutTarget];
  if (sourceIdx >= 0) {
    nextOrder.splice(sourceIdx, 0, params.targetBotId);
  } else {
    nextOrder.push(params.targetBotId);
  }

  const sourceWasPinned = params.pinnedBots.includes(params.sourceBotId);
  let nextPinned: string[];
  if (sourceWasPinned) {
    nextPinned = [];
    for (const id of params.pinnedBots) {
      if (id === params.sourceBotId) {
        if (!nextPinned.includes(params.targetBotId)) nextPinned.push(params.targetBotId);
      } else if (id !== params.targetBotId) {
        nextPinned.push(id);
      }
    }
    if (!nextPinned.includes(params.targetBotId)) nextPinned.push(params.targetBotId);
  } else {
    nextPinned = params.pinnedBots.filter((id) => id !== params.targetBotId && id !== params.sourceBotId);
  }

  const nextHidden = [...params.hiddenBots.filter((id) => id !== params.targetBotId && id !== params.sourceBotId), params.sourceBotId];
  return {
    pinnedBots: nextPinned,
    hiddenBots: nextHidden,
    botOrder: nextOrder,
  };
}

export interface DemosPersonalBotRecord {
  readonly restored?: boolean;
  readonly preferredApps?: readonly string[];
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly role: AgentRoleId;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly removed: boolean;
  readonly updatedAt: number;
}

export function projectPersonalBotRoster(
  records: readonly DemosPersonalBotRecord[],
  removedHere: (id: string) => boolean,
  studies: readonly string[] = [],
): { bots: DemosBot[]; deletedBots: DemosBot[]; managedBotIds: string[] } {
  const byId = new Map<string, DemosPersonalBotRecord>();
  for (const rec of records) {
    if (RETIRED_PRESET_BOT_IDS.has(rec.id)) continue;
    const prev = byId.get(rec.id);
    if (!prev || rec.updatedAt >= prev.updatedAt) byId.set(rec.id, rec);
  }
  const defaultIds = new Set(DEFAULT_PERSONAL_BOTS.map((b) => b.id));
  const out: DemosBot[] = [];
  const managedBotIds: string[] = [];
  const deletedBots: DemosBot[] = [];
  for (const def of DEFAULT_PERSONAL_BOTS) {
    const override = byId.get(def.id);
    if (override && !override.removed) {
      out.push({
        id: def.id,
        name: override.name,
        icon: override.icon,
        scope: "self",
        role: "general",
        prompt: override.prompt,
        ...(override.restored ? { restored: true } : {}),
        ...(override.preferredApps ? { preferredApps: override.preferredApps } : {}),
        plugins: cleanPluginsList(override.plugins),
        updatedAt: override.updatedAt,
        ...(override.name !== def.name ? { custom: true } : {}),
      });
    } else {
      out.push(def);
    }
  }
  const extras = [...byId.values()]
    .filter((b) => !defaultIds.has(b.id))
    .sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
  for (const ext of extras) {
    managedBotIds.push(ext.id);
    (ext.removed ? deletedBots : out).push({
      id: ext.id,
      name: ext.name,
      icon: ext.icon,
      scope: "self",
      role: "general",
      prompt: ext.prompt,
      plugins: cleanPluginsList(ext.plugins),
      ...(ext.restored ? { restored: true } : {}),
      ...(ext.preferredApps ? { preferredApps: ext.preferredApps } : {}),
      updatedAt: ext.updatedAt,
      custom: true,
    });
  }
  for (const id of new Set(studies)) {
    if (defaultIds.has(id) || byId.has(id) || RETIRED_PRESET_BOT_IDS.has(id) || !/^[a-z0-9-]{1,64}$/.test(id)) continue;
    out.push({
      id,
      name: id.replace(/^self-/, "").replaceAll("-", " "),
      icon: "seal:aegean",
      scope: "self",
      role: "general",
      prompt: "",
      plugins: [],
      restored: true,
      custom: true,
      updatedAt: 0,
    });
  }
  const bots = out.filter((bot) => {
    if (!removedHere(bot.id)) return true;
    deletedBots.push(bot);
    return false;
  });
  return { bots, deletedBots, managedBotIds };
}

export function mergeCityBots(records: readonly DemosCityBotRecord[], coordinators: ReadonlySet<string>): DemosBot[] {
  return projectBotRoster(records, coordinators, "", () => false).bots;
}

function projectBotRoster(
  records: readonly DemosCityBotRecord[],
  coordinators: ReadonlySet<string>,
  me: string,
  removedHere: (id: string) => boolean,
  hasContentHistory = false,
): { bots: DemosBot[]; deletedBots: DemosBot[]; managedBotIds: string[] } {
  const winningById = new Map<string, DemosCityBotRecord>();
  const shared = new Set<string>();
  for (const rec of records) {
    if (!coordinators.has(rec.by) || RETIRED_PRESET_BOT_IDS.has(rec.id)) continue;
    if (rec.by !== me) shared.add(rec.id);
    if (!winningById.has(rec.id)) {
      winningById.set(rec.id, rec);
    }
  }
  const legacy = LEGACY_CONTENT_BOT.id;
  const presets =
    hasContentHistory || winningById.has(legacy) || removedHere(legacy) ? [...DEFAULT_CITY_BOTS, LEGACY_CONTENT_BOT] : DEFAULT_CITY_BOTS;
  const defaultIds = new Set(presets.map((b) => b.id));
  const out: DemosBot[] = [];
  const managedBotIds: string[] = [];
  const deletedBots: DemosBot[] = [];
  for (const def of presets) {
    const override = winningById.get(def.id);
    if (override && !override.removed) {
      out.push({
        id: def.id,
        name: override.name,
        icon: override.icon,
        scope: "city",
        role: "general",
        prompt: override.prompt,
        plugins: cleanPluginsList(override.plugins),
        updatedAt: override.at,
        ...(override.pending ? { pending: true } : {}),
        ...(override.name !== def.name ? { custom: true } : {}),
      });
    } else {
      out.push(def);
    }
  }
  const extras = [...winningById.values()].filter((b) => !defaultIds.has(b.id)).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  for (const ext of extras) {
    const managed = ext.by === me && !shared.has(ext.id);
    if (ext.removed && !managed) continue;
    if (managed && (ext.removed || !removedHere(ext.id))) managedBotIds.push(ext.id);
    (ext.removed ? deletedBots : out).push({
      id: ext.id,
      name: ext.name,
      icon: ext.icon,
      scope: "city",
      role: "general",
      prompt: ext.prompt,
      plugins: cleanPluginsList(ext.plugins),
      updatedAt: ext.at,
      ...(ext.pending ? { pending: true } : {}),
      custom: true,
    });
  }
  const bots = out.filter((bot) => {
    if (!removedHere(bot.id)) return true;
    deletedBots.push(bot);
    return false;
  });
  return { bots, deletedBots, managedBotIds };
}

export function hasOpenTask(state?: string) {
  return state === "running" || state === "queued" || state === "waiting_approval";
}

export function botRemovalBlock(snap: DemosSnapshot, id: string): string | undefined {
  const status = snap.botStatuses[id];
  if (
    snap.busy ||
    status?.hasOpenWork ||
    hasOpenTask(status?.state) ||
    snap.tasks.some((task) => task.bot === id && hasOpenTask(task.state))
  ) {
    return "Finish or stop the current task first.";
  }
  const routines = snap.routines.filter((routine) => routine.bot === id);
  if (routines.some((routine) => routine.enabled)) return "Pause this Bot’s routines first.";
  if ((status?.routineCount ?? 0) > routines.length) return "Open this Bot to check its routines first.";
  return undefined;
}

export function inferBotIdForTask(role: AgentRoleId, explicitBot?: string): string {
  if (explicitBot?.trim()) return explicitBot.trim();
  if (role === "editor") return "content";
  return "pol";
}
