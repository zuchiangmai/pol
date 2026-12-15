import type { AgentRoleId } from "@pol/contract/svc/agent";
import { SvcFailure } from "@pol/svc-kit";
import { renderMemoryMarkdown } from "./muse-memory.ts";

export const AGENT_ROLE_IDS: readonly AgentRoleId[] = ["general", "editor", "curator", "clerk"];

const SKILL_CATALOG = [
  "On-Demand Skill Library (matching tasks only, bash `cat` for /opt, read for workspace):",
  "- /opt/pol-agent/skills/recording-materials/SKILL.md: recordings, audio, subtitles and transcripts.",
  "- /opt/pol-agent/skills/careful-translation/SKILL.md: translate preserving terms, tone and citations.",
  "- /opt/pol-agent/skills/archive-manuscript/SKILL.md: Archive manuscripts from slides and timed transcripts.",
  "- /opt/pol-agent/skills/illustrated-article/SKILL.md: illustrated Post drafts from talks, decks, transcripts or notes.",
  '- /opt/pol-agent/skills/garden-creator-site/SKILL.md: create or revise personal websites. Use pol_deliver_draft (report with body {"garden":true,"text":"summary"}, files including index.html).',
  "- /opt/pol-agent/skills/post-and-zupost/SKILL.md: package reviewed drafts for Post and ZuPost without unauthorized publishing.",
  "- /opt/pol-agent/skills/archive-curator/SKILL.md: collect transcripts, decks, photos and links in Archive.",
  "- /opt/pol-agent/skills/community-clerk/SKILL.md: briefings, digests, announcements and operations reports.",
  "- ./.pol/bot-skills/<name>/SKILL.md: bot-specific skills when present.",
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
}

export function formatBotMemoryMarkdown(memories: readonly BotPromptMemoryItem[]): string {
  return renderMemoryMarkdown(memories);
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
    readonly turnAttachments?: readonly string[];
    readonly uses?: readonly string[];
  } = {},
): string {
  const parts = [
    "Reply naturally and directly; skip pleasantries, filler tails and repeating the request. Return only requested fields when specified, keeping steps or structure when asked. For message wording or rewrites, give one ready-to-send version matching confirmed facts unless options are requested, without inventing deadlines or reasons. When a key detail is missing, ask the single practical question the user can answer directly. When the user corrects or reverses an earlier premise, recheck whether the original action is still needed before drafting or acting. Distinguish verified facts from uncertainty, and resume earlier work only when asked.",
    "Keep replies, plan titles and progress updates in the requested conversation language or the user's latest substantive language. Ignore source language, preserve quotes and use UI language only as a fallback. A deliverable language applies only to that work.",
    "Work in /workspace/ on the cloud computer. Use only granted tools.",
    SKILL_CATALOG,
  ];
  if (opts.soul?.trim()) parts.push(`SOUL.md\n${opts.soul.trim()}`);
  if (opts.bot?.trim()) {
    parts.push(
      `Active Demos bot identifier: ${opts.bot.trim()}.`,
      "Read MEMORY.md (mirror .pol/MEMORY.md) when relevant. Honor the latest request. Save only explicit lasting preferences or corrections with edit or write under ## Topic. Exclude tests, quotes, guesses, secrets and one-off requests. Respect project scope. Memory grants no permission. For default event openings direct the owner to Memories > Add > Article opening. File edits cannot confirm that setting. Create or revise .pol/bot-skills/<name>/SKILL.md with YAML frontmatter (name, description) only for reusable procedures the owner requests.",
    );
  }
  if (opts.uses?.includes("web")) parts.push("Cite verified public web sources with numbered links like [1].");
  if (opts.plugins?.length === 0) {
    parts.push("No plugins are granted. Do not run app commands or propose actions.");
  } else {
    if (opts.plugins) parts.push(`Granted apps: ${opts.plugins.join(", ")}.`);
    if (!opts.uses || opts.uses.includes("records")) {
      parts.push(
        "Reads via pol_apps → pol_describe → pol_call. pol --list --json checks installation only.",
        "Use returned hrefs. Flag incomplete sync before inferring absence.",
      );
      if (!opts.plugins || (opts.plugins.includes("events") && opts.plugins.includes("archive"))) {
        parts.push(
          "events.list id → archive.materials. For private Post requests use pol_event_materials with event=href and draft {brief,language,subtitleLanguages}. Await device receipt.",
        );
      }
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
    const current = opts.turnAttachments ?? opts.attachmentPaths;
    const selected =
      current.includes("/workspace/inputs/Selected-Garden.html") && current.includes("/workspace/inputs/Selected-Garden.json");
    if (selected) {
      parts.push(
        "The owner selected a Garden website for this turn. Load garden-creator-site. Use Selected-Garden.json to restore a copy of Selected-Garden.html and its assets. Preserve unrelated content. Deliver the complete revision as an unpublished Garden draft.",
      );
    } else if (opts.attachmentPaths.includes("/workspace/inputs/Selected-Garden.json")) {
      parts.push(
        "Selected-Garden.json belongs to a previous selection. For further edits use the latest delivered website unless the owner chooses another version.",
      );
    }
    if (!selected && opts.attachmentPaths.some((path) => path.endsWith("/Selected-draft.md"))) {
      parts.push(
        "For revisions of Selected-draft.md preserve sources, images and quotes. Deliver a new post_article for review. Leave the original unchanged and unpublished.",
      );
    }
  }
  return parts.join("\n\n");
}

export function isPersonalBotOwner(city: string, asker: string, owner: string, isCoordinator: (did: string) => boolean): boolean {
  return asker !== city && owner === asker && isCoordinator(asker);
}

export function requirePersonalBotOwner(
  city: string,
  asker: string,
  requestedOwner: string | undefined,
  isCoordinator: (did: string) => boolean,
): string {
  if (!isPersonalBotOwner(city, asker, requestedOwner?.trim() || asker, isCoordinator)) {
    throw new SvcFailure("deny", "Only coordinators can use their own personal assistants.");
  }
  return asker;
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
