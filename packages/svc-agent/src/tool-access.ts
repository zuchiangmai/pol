import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { asObject } from "@pol/svc-kit";
import { type ArticleHost, articleHarnessAccess, articleTools } from "./article-tools.ts";
import { archiveReading, type BotSkill } from "./bot-skills.ts";
import { editorialSkills, pressSkill, writingSkill } from "./editorial-skills.ts";
import { gardenHarnessAccess } from "./garden-direction.ts";
import type { DurableToolStateAccess } from "./pi-extensions.ts";
import { PluginAgentTool } from "./plugin-tools.ts";
import { canClip } from "./recap-audio.ts";
import type { AgentRunnerOptions } from "./runner.ts";
import { MCP_READ_TOOLS } from "./sandbox-mcp.ts";
import type { AgentJobRow, AgentStore } from "./store.ts";
import { CITY_PUBLISH_TOOLS, needsComputer, type ToolRegistry } from "./tools.ts";

interface HostAccess {
  city: string;
  web: boolean;
  art: boolean;
  computer: boolean;
  publicReads: boolean;
  direct: boolean;
  recall: boolean;
  mail?: boolean;
  pending: string | undefined;
  returning: boolean;
  coordinator: boolean;
  is: AgentRunnerOptions["is"];
}

export function sharedSkills(store: AgentStore, job: AgentJobRow, allowedTools: ReadonlySet<string>): readonly BotSkill[] {
  if (!job.bot) return [];
  const recap = store.recap(job.id);
  if (recap) return editorialSkills;
  const base: BotSkill[] = [];
  const archiveAllowed = allowedTools.has("search_records") && (!job.plugins || job.plugins.includes("archive"));
  if (archiveAllowed && allowedTools.has("event_materials")) {
    base.push(...editorialSkills);
  } else {
    base.push(writingSkill, pressSkill);
  }
  if (archiveAllowed) {
    base.push(archiveReading);
  }
  return base;
}

export function availableTools(store: AgentStore, job: AgentJobRow, tools: ToolRegistry, host: HostAccess): ReadonlySet<string> {
  const recap = store.recap(job.id);
  const hasWeb = (job.uses === undefined || job.uses.includes("web")) && host.web;
  const hasArt = (job.uses === undefined || job.uses.includes("art")) && host.art;
  const hasBlobs = job.uses === undefined || job.uses.includes("blobs");
  const hasRecords = job.uses === undefined || job.uses.includes("records");
  const hasPass = Boolean(job.holder && job.cap && job.owner === host.city);

  const computer = host.computer;
  const publicReads = host.publicReads;
  const out = new Set<string>();
  for (const tool of tools.list(Boolean(job.bot))) {
    if (!computer && (needsComputer(tool.name) || (MCP_READ_TOOLS.has(tool.name) && !publicReads))) continue;
    if (tool.requiresBot && !job.bot) continue;
    if (tool.name === "message_user" && (job.replyMode !== "messages" || !host.direct || job.role !== "general" || !host.coordinator))
      continue;
    if (tool.name === "assistant_mail" && !host.mail) continue;
    if (tool.name === "personal_memory" && !host.recall && host.pending !== tool.name) continue;
    if (
      (tool.name === "web_search" || tool.name === "read_web_page" || tool.name === "fetch_url" || tool.name === "web_fetch") &&
      !hasWeb
    ) {
      continue;
    }
    if (tool.name === "draw_illustration" && !hasArt) continue;
    if (tool.name === "garden_design" && (!job.plugins?.includes("garden") || !hasBlobs || (job.uses && !job.uses.includes("vision"))))
      continue;
    if ((tool.name === "event_materials" || tool.name === "transcribe_audio") && !hasBlobs) continue;
    if ((tool.name === "search_records" || tool.name === "get_record" || tool.name === "list_services") && !hasRecords) continue;
    if (MCP_READ_TOOLS.has(tool.name) && (!hasRecords || job.plugins?.length === 0)) continue;
    if (CITY_PUBLISH_TOOLS.has(tool.name) && !hasPass) continue;
    if (tool instanceof PluginAgentTool) {
      if (job.uses !== undefined && !job.uses.includes(tool.capability)) continue;
      if (
        !tool.allows({
          city: host.city,
          asker: job.asker,
          owner: job.owner,
          isCoordinator: host.coordinator,
          ...(host.is ? { is: host.is } : {}),
          allowedTools: new Set([tool.name]),
          ...(job.plugins !== undefined ? { allowedPlugins: job.plugins } : {}),
        })
      ) {
        continue;
      }
    }
    out.add(tool.name);
  }
  if (host.returning) {
    return new Set(
      [...out].filter(
        (name) =>
          MCP_READ_TOOLS.has(name) ||
          ["update_plan", "propose_actions", "search_records", "get_record", "list_services", "subagents"].includes(name),
      ),
    );
  }
  if (job.plugins && !job.plugins.includes("archive")) {
    out.delete("event_materials");
  }
  if (recap) {
    return new Set(
      [...out].filter(
        (name) =>
          name === "update_plan" || name === "deliver_draft" || (name === "transcribe_audio" && (Boolean(recap.audio) || canClip(recap))),
      ),
    );
  }
  return out;
}

interface TurnTools extends Omit<ArticleHost, "styles"> {
  durableState: DurableToolStateAccess | undefined;
  harness: Harness | undefined;
  conversation: ConversationId | undefined;
}

function ownerRequest(store: AgentStore, job: AgentJobRow): string {
  let said: string[] = [];
  let ended = false;
  for (const { kind, data } of store.eventsAfter(job.id, 0)) {
    const { text, tool, answer, resumeSeq } = asObject(JSON.parse(data)) ?? {};
    const words = kind === "user" || kind === "steer" ? text : kind === "approval_res" && tool === "ask_owner" ? answer : undefined;
    if (kind === "done" || kind === "stopped" || kind === "error") ended = true;
    else if (resumeSeq !== undefined) ended = false;
    else if (typeof words === "string" && words.trim()) {
      said = ended ? [words.trim()] : [...said, words.trim()];
      ended = false;
    }
  }
  return said.join("\n\n") || job.ask;
}

export function toolContext(job: AgentJobRow, allowedTools: ReadonlySet<string>, host: TurnTools) {
  const { store, durableState, harness, conversation } = host;
  const callbacks = articleTools(job, { ...host, styles: durableState ?? articleHarnessAccess(harness, conversation) });
  if (!allowedTools.has("garden_design")) return callbacks;
  return {
    ...callbacks,
    garden: {
      get request() {
        return ownerRequest(store, job);
      },
      revision: false,
      ...(durableState ? { read: durableState.readGarden, write: durableState.writeGarden } : gardenHarnessAccess(harness, conversation)),
    },
  };
}
