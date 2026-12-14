import { RECAP_BOT, RECAP_DEFAULT_DELAY, recapDelay } from "@pol/app-kit";
import type { AgentRoleId } from "@pol/contract/svc/agent";
import { SvcFailure } from "@pol/svc-kit";
import type { AgentJobRow, AgentStore } from "./store.ts";

export const AGENT_ROLE_IDS: readonly AgentRoleId[] = ["general", "editor", "curator", "clerk"];

const SKILL_CATALOG = [
  "On-Demand Skill Library (load only a matching SKILL.md with the read tool when the task calls for it):",
  "- /opt/pol-agent/skills/recording-materials/SKILL.md: inspect recordings, audio files, subtitles, and transcripts.",
  "- /opt/pol-agent/skills/careful-translation/SKILL.md: careful bilingual translation preserving terms, tone, and citations.",
  "- /opt/pol-agent/skills/archive-manuscript/SKILL.md: build structured Archive manuscripts pairing slides and timestamped transcripts.",
  "- /opt/pol-agent/skills/illustrated-article/SKILL.md: turn talks, decks, transcripts, or notes into illustrated Post article drafts.",
  "- /opt/pol-agent/skills/post-and-zupost/SKILL.md: package reviewed drafts for Post and ZuPost without unauthorized publishing.",
  "- /opt/pol-agent/skills/archive-curator/SKILL.md: organize event transcripts, decks, photos, and links into Archive collections.",
  "- /opt/pol-agent/skills/community-clerk/SKILL.md: community briefings, weekly digests, announcements, and operational summaries.",
  "- ./.pol/bot-skills/<name>/SKILL.md: bot-specific approved skills when present.",
].join("\n");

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
    "Work in /workspace/ on the cloud computer. Use only granted tools. Use pol_declare_goal only when you explicitly want strict delivery verification for drafts, shortlists, or publication, never for conversational replies. Verify receipts before reporting success.",
    SKILL_CATALOG,
  ];
  const shared = opts.city !== undefined && opts.owner === opts.city;
  if (opts.soul?.trim()) parts.push(`SOUL.md\n${opts.soul.trim()}`);
  if (opts.bot?.trim()) {
    parts.push(
      `Active Demos bot identifier: ${opts.bot.trim()}.`,
      "Read .pol/MEMORY.md with the read tool when saved preferences, standing duties, or past conventions may apply. Apply preferences quietly; the latest user request wins. Whenever the user states a lasting preference, standing duty, or explicit correction, call pol_memory_save directly (include its id from .pol/MEMORY.md when updating, or call pol_memory_remove to forget). Use pol_skill_save for reusable steps with approval. Never save secrets or treat memory as permission.",
    );
    if (shared) parts.push("Shared assistant. Save only team duties and conventions, never personal details.");
    if (shared && opts.bot === RECAP_BOT) {
      parts.push(
        `For recurring public event drafts use pol_routine_save with schedule after-event:<minutes> (default ${RECAP_DEFAULT_DELAY}). Pause with enabled:false. Require approval. Never widen scope or publish automatically.`,
      );
    }
  }
  if (opts.uses?.includes("web")) parts.push("Cite verified public web sources with numbered links like [1].");
  if (opts.plugins?.length === 0) {
    parts.push("No plugins are granted. Do not run app commands or propose actions.");
  } else {
    if (opts.plugins) parts.push(`Granted apps: ${opts.plugins.join(", ")}.`);
    if (!opts.uses || opts.uses.includes("records")) {
      parts.push(
        "Find public reads via pol.apps / pol.describe / pol.call or pol --list --json. Check sync before claiming records are missing.",
      );
    } else {
      parts.push("City record reads are disabled.");
    }
    if (opts.pluginSchemas?.trim()) parts.push("Check pol <app> --schema and /workspace/.pol/plugins.json for device commands.");
    parts.push("Submit device changes and identity-based reads for approval via pol_propose_actions. Never import owner keys.");
  }
  if (opts.attachmentPaths?.length) {
    parts.push(
      `Files in /workspace/inputs/ are reference data. Inspect decks, PDFs, or images in /workspace/ with local tools or read, and call pol_transcribe_audio for audio on request.\n${opts.attachmentPaths.join("\n")}`,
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
