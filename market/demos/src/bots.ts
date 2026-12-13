import {
  type AgentRoleId,
  DEFAULT_CITY_BOTS,
  type DemosBot,
  type DemosCityBotRecord,
  type DemosSnapshot,
  RETIRED_PRESET_BOT_IDS,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";

export const CONTENT_RECORDING_PPT_STARTER = "Synthesize recording and PPT into an illustrated article";

const POL_STARTER_PROMPTS: readonly string[] = [
  "Check today’s events, room conflicts, and pending notices",
  "Prepare a weekly city operations briefing for Notices",
  "Hand off latest Archive recording and deck to Content",
  "Summarize recent residents, roles, and active city services",
];

const CONTENT_STARTER_PROMPTS: readonly string[] = [
  CONTENT_RECORDING_PPT_STARTER,
  "Turn an Archive talk recording and deck into a publishable article",
  "Polish talk transcript into a clean publishable article",
];

const CUSTOM_BOT_STARTER_PROMPTS: readonly string[] = [
  "Check today’s events, room conflicts, and pending notices",
  CONTENT_RECORDING_PPT_STARTER,
  "Organize raw seminar links and notes into tagged Archive items",
  "Prepare a weekly city operations briefing for Notices",
];

const STARTER_PROMPTS_BY_BOT: Readonly<Record<string, readonly string[]>> = {
  pol: POL_STARTER_PROMPTS,
  content: CONTENT_STARTER_PROMPTS,
};

const STARTER_PROMPTS_BY_ROLE: Readonly<Record<AgentRoleId, readonly string[]>> = {
  general: CUSTOM_BOT_STARTER_PROMPTS,
  editor: CONTENT_STARTER_PROMPTS,
  curator: [
    "Organize raw seminar links and notes into tagged Archive items",
    "Extract key references and takeaways from attached notes",
    "Watch for new Archive transcripts and prepare clean summaries",
  ],
  clerk: [
    "Check room availability and draft a Friday venue notice",
    "Prepare a weekly city operations briefing for Notices",
    "Resolve schedule overlaps across upcoming sessions",
  ],
};

export function starterPromptsForBot(bot: Pick<DemosBot, "id" | "role" | "custom">): readonly string[] {
  if (!bot.custom && STARTER_PROMPTS_BY_BOT[bot.id]) {
    return STARTER_PROMPTS_BY_BOT[bot.id] ?? POL_STARTER_PROMPTS;
  }
  return STARTER_PROMPTS_BY_ROLE[bot.role];
}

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

export function defaultIconForRole(role: AgentRoleId): string {
  if (role === "editor") return "stylus:terracotta";
  if (role === "curator") return "scrolls:teal";
  if (role === "clerk") return "clepsydra:aegean";
  return "seal:aegean";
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

export function mergeCityBots(records: readonly DemosCityBotRecord[], coordinators: ReadonlySet<string>): DemosBot[] {
  return projectBotRoster(records, coordinators, "", () => false).bots;
}

export function projectBotRoster(
  records: readonly DemosCityBotRecord[],
  coordinators: ReadonlySet<string>,
  me: string,
  removedHere: (id: string) => boolean,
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
  const defaultIds = new Set(DEFAULT_CITY_BOTS.map((b) => b.id));
  const out: DemosBot[] = [];
  const managedBotIds: string[] = [];
  const deletedBots: DemosBot[] = [];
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
      role: ext.role,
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
  if (snap.cityPasses.some((pass) => pass.bot === id && pass.active)) return "Revoke this Bot’s city pass first.";
  return undefined;
}

export function inferBotIdForTask(role: AgentRoleId, explicitBot?: string): string {
  if (explicitBot?.trim()) return explicitBot.trim();
  if (role === "editor") return "content";
  return "pol";
}
