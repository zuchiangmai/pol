import type { ValueMap } from "@pol/zu";
import {
  type AgentRoleId,
  DEFAULT_CITY_BOTS,
  DEFAULT_PERSONAL_BOTS,
  type DemosBot,
  type DemosCityBotRecord,
  type DemosScope,
  isAgentRole,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";

export interface StoredPersonalBot {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly role: AgentRoleId;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly updatedAt: number;
  readonly removed: boolean;
}

export const STARTER_PROMPTS_BY_ROLE: Readonly<Record<AgentRoleId, readonly [string, string, string]>> = {
  editor: [
    "Turn my latest talk notes into an illustrated article",
    "Summarize this week’s Archive transcripts with numbered sections",
    "Draft a concise salon recap and keep it in Post drafts",
  ],
  curator: [
    "Organize raw seminar links and notes into tagged Archive items",
    "Extract key references and takeaways from attached notes",
    "Watch for new Archive transcripts and prepare clean summaries",
  ],
  clerk: [
    "Check room availability and draft a Friday venue notice",
    "Prepare a weekly community events briefing for review",
    "Resolve schedule overlaps across upcoming sessions",
  ],
  general: [
    "Review my upcoming events and organize today’s schedule",
    "Audit an attached CSV and summarize key totals",
    "Draft a clean handoff brief for Editorial Writer",
  ],
};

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

export function defaultIconForRole(role: AgentRoleId, scope: DemosScope): string {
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

export function parseStoredPersonalBot(key: string, value: ValueMap): StoredPersonalBot | undefined {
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

export function serializePersonalBot(bot: StoredPersonalBot): ValueMap {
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

export function mergePersonalBots(stored: ReadonlyMap<string, StoredPersonalBot>): DemosBot[] {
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

export function mergeCityBots(records: readonly DemosCityBotRecord[], coordinators: ReadonlySet<string>): DemosBot[] {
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
        ...(override.pending ? { pending: true } : {}),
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
      ...(ext.pending ? { pending: true } : {}),
      custom: true,
    });
  }
  return out;
}

export function inferBotIdForTask(scope: DemosScope, role: AgentRoleId, explicitBot?: string): string {
  if (explicitBot?.trim()) return explicitBot.trim();
  if (scope === "city") {
    if (role === "editor") return "city-editor";
    if (role === "curator") return "city-curator";
    return "city-ops";
  }
  if (role === "editor") return "my-writer";
  return "my-assistant";
}
