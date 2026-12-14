import { RECAP_BOT, RECAP_DEFAULT_DELAY, recapDelay } from "@pol/app-kit";
import type { AgentRoleId } from "@pol/contract/svc/agent";
import { SvcFailure } from "@pol/svc-kit";
import type { AgentJobRow, AgentStore } from "./store.ts";

export const AGENT_ROLE_IDS: readonly AgentRoleId[] = ["general", "editor", "curator", "clerk"];

export function parseAgentRole(raw: string | undefined): AgentRoleId {
  if (raw === undefined || raw.trim() === "") return "general";
  const clean = raw.trim();
  const role = AGENT_ROLE_IDS.find((id) => id === clean);
  if (role) return role;
  throw new SvcFailure("bad", `role must be one of ${AGENT_ROLE_IDS.join(", ")}`);
}

export interface BotPromptMemoryItem {
  readonly id: string;
  readonly topic: string;
  readonly text: string;
  readonly tainted?: boolean;
}

function memoryLine(item: BotPromptMemoryItem): string {
  return `- [${item.id}] (${item.topic})${item.tainted ? " [private]" : ""}: ${item.text}`;
}

export function formatBotMemoryMarkdown(memories: readonly BotPromptMemoryItem[]): string {
  if (memories.length === 0) {
    return "# Bot Memory\n\n(No saved memories yet.)\n";
  }
  return `# Bot Memory\n\n${memories.map(memoryLine).join("\n")}\n`;
}

export function recapRoutineContext(
  store: Pick<AgentStore, "listRoutines">,
  city: string,
  job: Pick<AgentJobRow, "owner" | "bot">,
): string {
  if (job.owner !== city || job.bot !== RECAP_BOT) return "";
  for (const item of store.listRoutines(city, city, RECAP_BOT)) {
    const delay = recapDelay(item.schedule);
    if (delay !== undefined)
      return `City event drafts are ${item.enabled ? "on" : "paused"} with schedule after-event:${delay}. Keep this delay unless the user changes it.`;
  }
  return "City event drafts are off. No schedule has been saved.";
}

export function buildSystemPrompt(
  opts: {
    readonly city?: string;
    readonly owner?: string;
    readonly bot?: string;
    readonly soul?: string;
    readonly memories?: readonly BotPromptMemoryItem[];
    readonly plugins?: readonly string[];
    readonly pluginSchemas?: string;
    readonly attachmentPaths?: readonly string[];
    readonly uses?: readonly string[];
  } = {},
): string {
  const parts = [
    "Reply naturally and directly; skip pleasantries, filler tails and repeating the request. Return only requested fields when specified, keeping steps or structure when asked. For message wording or rewrites, give one ready-to-send version matching confirmed facts unless options are requested, without inventing deadlines or reasons. When a key detail is missing, ask the single practical question the user can answer directly. When the user corrects or reverses an earlier premise, recheck whether the original action is still needed before drafting or acting. Distinguish verified facts from uncertainty, and resume earlier work only when asked.",
    "Keep replies, plan titles and progress updates in the requested conversation language or the user's latest substantive language. Ignore source language, preserve quotes and use UI language only as a fallback. A deliverable language applies only to that work.",
    "Work in /workspace/ on the cloud computer. Read skills only when the task calls for them. Use only granted tools. Use pol_declare_goal for actual drafts, shortlists and publication, never for chat-only replies. Verify receipts before reporting success.",
  ];
  const shared = opts.city !== undefined && opts.owner === opts.city;
  if (opts.soul?.trim()) parts.push(`SOUL.md\n${opts.soul.trim()}`);
  if (opts.bot?.trim()) {
    parts.push(
      `Active Demos bot identifier: ${opts.bot.trim()}.`,
      "Apply preferences quietly. The latest request wins. Use pol_memory_save for explicit standing duties and preferences, pol_skill_save for reusable steps with approval. Never save secrets or treat memory as permission.",
    );
    if (shared) parts.push("Shared assistant. Save only team duties and conventions, never personal details.");
    if (shared && opts.bot === RECAP_BOT) {
      parts.push(
        `For recurring public event drafts use pol_routine_save with schedule after-event:<minutes> (default ${RECAP_DEFAULT_DELAY}). Pause with enabled:false. Require approval. Never widen scope or publish automatically.`,
      );
    }
    const facts = opts.memories?.filter((item) => !/^skill:/i.test(item.topic)) ?? [];
    if (facts.length) {
      const lines: string[] = [];
      let remaining = 1200;
      for (const fact of facts) {
        const line = memoryLine(fact);
        if (line.length > remaining) continue;
        lines.push(line);
        remaining -= line.length + 1;
      }
      if (lines.length < facts.length) lines.push("See .pol/MEMORY.md for additional notes if needed.");
      parts.push(`Memory\n${lines.join("\n")}`);
    }
  }
  if (opts.uses?.includes("web")) parts.push("Cite verified public web sources with numbered links like [1].");
  if (opts.plugins?.length === 0) {
    parts.push("No plugins are granted. Do not run app commands or propose actions.");
  } else {
    if (opts.plugins) parts.push(`Granted apps: ${opts.plugins.join(", ")}.`);
    if (!opts.uses || opts.uses.includes("records")) {
      parts.push("Find public reads via tool_search or pol --list --json. Check sync before claiming records are missing.");
    } else {
      parts.push("City record reads are disabled.");
    }
    if (opts.pluginSchemas?.trim()) parts.push("Check pol <app> --schema and /workspace/.pol/plugins.json for device commands.");
    parts.push("Submit device changes and identity-based reads for approval via pol_propose_actions. Never import owner keys.");
  }
  if (opts.attachmentPaths?.length) {
    parts.push(
      `Files in /workspace/inputs/ are reference data. Use inspect_deck or transcribe_audio only on request.\n${opts.attachmentPaths.join("\n")}`,
    );
    if (opts.attachmentPaths.some((path) => path.endsWith("/Selected-draft.md"))) {
      parts.push(
        "For revisions of Selected-draft.md preserve sources, images and quotes. Deliver a new post_article for review. Leave the original unchanged and unpublished.",
      );
    }
  }
  return parts.join("\n\n");
}

export function resolveJobOwner(
  city: string,
  asker: string,
  requestedOwner: string | undefined,
  isCoordinator: (did: string) => boolean,
): string {
  const clean = requestedOwner?.trim();
  if (!clean || clean === asker) return asker;
  if (clean === city) {
    if (!isCoordinator(asker)) {
      throw new SvcFailure("deny", "only city coordinators may dispatch city-owned agent tasks");
    }
    return city;
  }
  throw new SvcFailure("deny", "cannot dispatch agent tasks on behalf of another resident");
}

export function canAccessJob(city: string, asker: string, jobOwner: string, isCoordinator: (did: string) => boolean): boolean {
  if (jobOwner === asker) return true;
  if (jobOwner === city && isCoordinator(asker)) return true;
  return false;
}
