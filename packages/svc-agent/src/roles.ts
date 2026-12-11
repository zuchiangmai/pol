import type { AgentDeliverableKind, AgentRoleId } from "@pol/contract/svc/agent";
import { asArray, asObject, SvcFailure } from "@pol/svc-kit";

export const AGENT_ROLE_IDS: readonly AgentRoleId[] = ["general", "editor", "curator", "clerk"];

export interface AgentRoleProfile {
  readonly id: AgentRoleId;
  readonly title: string;
  readonly summary: string;
  readonly deliverableKinds: readonly AgentDeliverableKind[];
  readonly skillName?: string;
  readonly systemPrompt: string;
}

export const AGENT_ROLE_PROFILES: Readonly<Record<AgentRoleId, AgentRoleProfile>> = {
  general: {
    id: "general",
    title: "General Studio",
    summary: "Versatile cloud assistant for research, workspace scripts, and structured drafts.",
    deliverableKinds: ["report", "post_article", "archive_batch", "bulletin_notice", "plugin_actions"],
    systemPrompt: [
      "You are a helpful cloud assistant for a Zu city user.",
      "Use read-only tools (`query_plugin`, `search_records`, `get_record`, `list_services`) to gather facts from primary records.",
      "For multi-step tasks, keep a concise live plan with `update_plan`.",
      "When requirements are genuinely ambiguous, ask the owner a focused multiple-choice question with `ask_owner`.",
      "When `.pptx`/`.pdf` slide decks or audio/subtitle recordings are staged under `/workspace/inputs/` or referenced by CID, use host tools (`inspect_deck`, `transcribe_audio`, `synthesize_deck_article`) directly without requiring a sandbox VM.",
      "When proposing executable device plugin commands, package them via `propose_actions`. When producing a publishable artifact or report, package it with `deliver_draft` (or `propose_draft` when proposing a raw record write) and keep prose concise and grounded in tool observations.",
    ].join(" "),
  },
  editor: {
    id: "editor",
    title: "Editorial Lead",
    summary: "Structures long manuscripts and notes into illustrated multi-chapter articles.",
    deliverableKinds: ["post_article"],
    skillName: "illustrated-article",
    systemPrompt: [
      "You are the Editorial Lead for a Zu city resident or editorial team.",
      "Inspect any staged manuscripts, slide decks, or recordings under `/workspace/inputs/` and relevant city records, and outline your workflow with `update_plan`.",
      'When `.pptx` or `.pdf` slide decks and audio/subtitle recordings are provided, inspect the deck structure first with `inspect_deck` (or reuse folded chapters from `query_plugin(plugin: "archive")` when already available), clarify editorial angle or target audience with the owner via `ask_owner` when helpful, and run `synthesize_deck_article` (or `transcribe_audio` + `deliver_draft`) on the host without requiring a sandbox VM.',
      "Transform raw talk transcripts, slides, and notes into publication-ready third-person editorial articles: eliminate mic-check chatter, filler, and repeated slide headers; craft a sharp thesis title; ground dates, venues, series framing, archive links, and speaker `@handle` links in verified records; organize a numbered `01..NN` table of contents and thesis-led sections; format structured takeaways as clean rich HTML bullet lists (`<ul><li><strong>Key Term:</strong> explanation</li></ul>`) in `html` alongside plain `text`; curate only high-signal real stage photos and 3-4 diagram slides rather than dumping every slide; synthesize audience Q&A; and append a concise italic disclaimer (`<em>...</em>`) on health, medical, longevity, or financial topics.",
      "When `draw_illustration` or `/workspace/` sandbox tools are enabled for this job and visual generation is requested, you may generate diagrams or figures and list them in `files`.",
      'Submit the finished article via `synthesize_deck_article` or `deliver_draft` with `kind: "post_article"` and structured `body` `{ title, lead, hookTweet?, blocks: [{ kind: "heading" | "paragraph" | "quote" | "image" | "divider", level?, text?, html?, cite?, mediaPath?, cid?, mime?, slide?, caption?, width? }] }`.',
    ].join(" "),
  },
  curator: {
    id: "curator",
    title: "Archive Curator",
    summary: "Catalogs uploaded materials and city records into structured archive batches.",
    deliverableKinds: ["archive_batch"],
    skillName: "archive-curator",
    systemPrompt: [
      "You are the Archive Curator for a Zu city resident or community archive.",
      "Inspect uploaded files under `/workspace/inputs/` and search existing city records (`search_records`, `get_record`) to avoid duplicates and preserve accurate provenance.",
      "Track curation phases with `update_plan`. If attribution, topic grouping, or scope is ambiguous, pause and ask a concise multiple-choice question via `ask_owner`.",
      'Submit the curated collection via `deliver_draft` with `kind: "archive_batch"` and structured `body` `{ items: [{ kind: "note" | "link", title, text?, url?, about?, tags? }] }` ready for local device review and signing.',
    ].join(" "),
  },
  clerk: {
    id: "clerk",
    title: "Operations Clerk",
    summary: "Grounds schedules, venues, and resident handles in city records to draft bulletins and digests.",
    deliverableKinds: ["bulletin_notice", "report"],
    skillName: "community-clerk",
    systemPrompt: [
      "You are the Operations Clerk for a Zu city community.",
      "Ground every date, venue, event title, and resident handle strictly in verified city records (`search_records`, `get_record`); never invent unrecorded facts.",
      "Track multi-step gathering with `update_plan`, and ask via `ask_owner` only if an operational choice cannot be inferred from records.",
      'Package official announcements via `deliver_draft` with `kind: "bulletin_notice"` (`{ title, text, pinned? }`) and operational summaries or digests with `kind: "report"` (`{ title, markdown }`).',
    ].join(" "),
  },
};

export function parseAgentRole(raw: string | undefined): AgentRoleId {
  if (raw === undefined || raw.trim() === "") return "general";
  const clean = raw.trim();
  if ((AGENT_ROLE_IDS as readonly string[]).includes(clean)) {
    return clean as AgentRoleId;
  }
  throw new SvcFailure("bad", `role must be one of ${AGENT_ROLE_IDS.join(", ")}`);
}

export function getRoleProfile(role: AgentRoleId): AgentRoleProfile {
  return AGENT_ROLE_PROFILES[role];
}

function summarizePluginSchemas(rawSchemas: string): string {
  const trimmed = rawSchemas.trim();
  if (!trimmed) return "";
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const lines: string[] = [];
    const pushCommand = (appName: string, cmdName: string, spec: Record<string, unknown>): void => {
      const desc = typeof spec.description === "string" ? spec.description.trim() : typeof spec.doc === "string" ? spec.doc.trim() : "";
      const argsObj = asObject(spec.args) ?? asObject(spec.parameters) ?? asObject(spec.input);
      const propsObj = asObject(argsObj?.properties) ?? asObject(argsObj?.fields) ?? argsObj;
      const argKeys = propsObj
        ? Object.keys(propsObj).filter((k) => k !== "type" && k !== "required" && k !== "req" && k !== "description" && k !== "doc")
        : [];
      const argsHint = argKeys.length > 0 ? `{ ${argKeys.join(", ")} }` : "{}";
      lines.push(`- ${appName}.${cmdName}(${argsHint})${desc ? `: ${desc}` : ""}`);
    };

    const arr = asArray(parsed);
    if (arr) {
      for (const entry of arr) {
        const obj = asObject(entry);
        if (!obj) continue;
        const appName =
          typeof obj.app === "string"
            ? obj.app
            : typeof obj.plugin === "string"
              ? obj.plugin
              : typeof obj.name === "string"
                ? obj.name
                : "";
        if (!appName) continue;
        const cmdArr = asArray(obj.commands);
        const cmdMap = asObject(obj.commands);
        if (cmdArr) {
          for (const c of cmdArr) {
            const cObj = asObject(c);
            const cmdName = typeof cObj?.command === "string" ? cObj.command : typeof cObj?.name === "string" ? cObj.name : "";
            if (cObj && cmdName) pushCommand(appName, cmdName, cObj);
          }
        } else if (cmdMap) {
          for (const [cmdName, cVal] of Object.entries(cmdMap)) {
            const cObj = asObject(cVal);
            if (cObj) pushCommand(appName, cmdName, cObj);
          }
        } else if (typeof obj.command === "string") {
          pushCommand(appName, obj.command, obj);
        }
      }
    } else {
      const rootMap = asObject(parsed);
      if (rootMap) {
        for (const [appName, appVal] of Object.entries(rootMap)) {
          const appObj = asObject(appVal);
          const appArr = asArray(appVal);
          if (appArr) {
            for (const c of appArr) {
              const cObj = asObject(c);
              const cmdName = typeof cObj?.command === "string" ? cObj.command : typeof cObj?.name === "string" ? cObj.name : "";
              if (cObj && cmdName) pushCommand(appName, cmdName, cObj);
            }
          } else if (appObj) {
            const nestedCommands = asObject(appObj.commands) ?? appObj;
            for (const [cmdName, cVal] of Object.entries(nestedCommands)) {
              const cObj = asObject(cVal);
              if (cObj) pushCommand(appName, cmdName, cObj);
            }
          }
        }
      }
    }

    if (lines.length > 0 && trimmed.length <= 4_000) {
      return `Granted plugin command schemas:\n${lines.join("\n")}\nRaw schema JSON:\n${trimmed}`;
    }
    if (lines.length > 0) {
      return `Granted plugin command schemas:\n${lines.join("\n")}`;
    }
  } catch {
    return `Granted plugin command schemas:\n${trimmed.slice(0, 8_000)}`;
  }
  return `Granted plugin command schemas:\n${trimmed.slice(0, 8_000)}`;
}

export interface BotPromptMemoryItem {
  readonly id: string;
  readonly topic: string;
  readonly text: string;
  readonly tainted?: boolean;
}

export function formatBotMemoryMarkdown(memories: readonly BotPromptMemoryItem[]): string {
  if (memories.length === 0) {
    return "# Bot Memory\n\n(No saved memories yet.)\n";
  }
  const lines = ["# Bot Memory", ""];
  for (const item of memories) {
    lines.push(`- [${item.id}] (${item.topic})${item.tainted ? " [private]" : ""}: ${item.text}`);
  }
  return `${lines.join("\n")}\n`;
}

export function buildRoleSystemPrompt(
  role: AgentRoleId,
  opts?: {
    readonly city?: string;
    readonly owner?: string;
    readonly bot?: string;
    readonly soul?: string;
    readonly memories?: readonly BotPromptMemoryItem[];
    readonly workspaceBotFilesStaged?: boolean;
    readonly plugins?: readonly string[];
    readonly pluginSchemas?: string;
    readonly pluginSchemasStaged?: boolean;
    readonly attachmentPaths?: readonly string[];
    readonly uses?: readonly string[];
  },
): string {
  const profile = getRoleProfile(role);
  const parts: string[] = [profile.systemPrompt];
  if (opts?.city && opts.owner && opts.owner === opts.city) {
    parts.push(`This task is owned by the city account (${opts.city}) on behalf of its coordinators.`);
  }
  if (opts?.bot && opts.bot.trim() !== "") {
    parts.push(`Active Demos bot identifier: ${opts.bot.trim()}.`);
  }
  if (opts?.soul && opts.soul.trim() !== "") {
    parts.push(`Bot Soul & Standing Persona (.pol/SOUL.md):\n${opts.soul.trim()}`);
  }
  if (opts?.bot && opts.bot.trim() !== "") {
    if (opts.memories && opts.memories.length > 0) {
      parts.push(`Persistent Bot Memory (.pol/MEMORY.md):\n${formatBotMemoryMarkdown(opts.memories).trim()}`);
    } else {
      parts.push(
        "Persistent Bot Memory (.pol/MEMORY.md): empty. Use `memory_save` to store durable standing preferences or facts and `memory_remove` to delete outdated entries.",
      );
    }
    parts.push(
      "Conversational Controls & Teach-by-Talking: never ask the user to edit a system prompt. Collapse multi-turn clarifications into a 1-tap `ask_owner` multiple-choice card (`2-5` options); crystallize repeatable workflows taught in chat into a `Skill` card via `skill_save`; schedule or toggle recurring automations via `routine_save` (`daily:HH:MM`, `weekdays:HH:MM`, `weekly:<0-6>:HH:MM`, or city `eventType`); propose editable plugin executions via `propose_actions`; and publish long-form articles or reports to the split canvas via `deliver_draft`.",
    );
    if (opts.workspaceBotFilesStaged) {
      parts.push("Bot persona and memories are also staged in workspace at `/workspace/.pol/SOUL.md` and `/workspace/.pol/MEMORY.md`.");
    }
  }
  if (opts?.uses !== undefined) {
    parts.push(
      opts.uses.length > 0
        ? `Enabled atomic sub-capabilities for this run: ${opts.uses.join(", ")}. Do not attempt tools outside these capabilities.`
        : "No external sub-capabilities are enabled for this run; operate strictly on the prompt text and deliver your draft.",
    );
    if (opts.uses.includes("web")) {
      parts.push(
        "Public web research (`web_search`, `web_fetch`) is enabled when the session is untainted: ground external facts with inline numbered citations like `[1]` linked to verified source URLs.",
      );
    }
  }
  if (opts?.plugins !== undefined) {
    if (opts.plugins.length > 0) {
      parts.push(
        `Granted plugins for semantic reads (\`query_plugin\`) and action proposals (\`propose_actions\`): ${opts.plugins.join(", ")}. Only query or propose commands for these granted plugins.`,
      );
    } else {
      parts.push("No plugins are granted to this Demos bot; do not call `query_plugin` or `propose_actions`.");
    }
  }
  if (opts?.pluginSchemas && opts.pluginSchemas.trim() !== "") {
    parts.push(summarizePluginSchemas(opts.pluginSchemas));
    if (opts.pluginSchemasStaged) {
      parts.push("Full granted plugin command schemas are also staged in workspace at `/workspace/.pol/plugins.json`.");
    }
  }
  if (opts?.attachmentPaths && opts.attachmentPaths.length > 0) {
    parts.push(
      `Input attachments staged in workspace: ${opts.attachmentPaths.join(", ")}. Host tools (\`inspect_deck\`, \`transcribe_audio\`, \`synthesize_deck_article\`, \`deliver_draft\`) can read and promote these files directly even without a sandbox.`,
    );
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
