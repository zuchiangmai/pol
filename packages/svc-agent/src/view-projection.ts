import { type AssistantMessage, contentText, type ToolCall } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  CompactionEntry,
  type EntryRecord,
  type InboxState,
  type JsonObject,
  type LiveState,
  ResetEntry,
  SystemEntry,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import type { AgentLiveState, LiveToolSlot, PolTurnEntry, QueuedInputItem, RecapProvenance } from "@pol/contract/svc/agent";
import { asArray, asObject } from "@pol/svc-kit";
import { RecapWait } from "@pol/svc-kit/archive-materials";
import { clampUserProgressMessage } from "rakazo-context/reply";
import { isAutomatedContinuationMessage, joinStreamingCutReply } from "./continuation.ts";
import {
  extractClientRequestId,
  PolApprovalEntry,
  PolCheckpointEntry,
  PolDelegationEntry,
  PolDeliverableEntry,
  PolRoutineEntry,
  PolStatusEntry,
  PolUserEntry,
  type RecapProvenanceState,
} from "./pi-extensions.ts";
import { isSyntheticToolImageMessage } from "./pi-models.ts";
import type { AgentJobRow } from "./store.ts";

const MAX_TOOL_DETAIL_CHARS = 600;
const MAX_CITATIONS = 12;
const MAX_CITATION_SNIPPET_CHARS = 240;
const MAX_CITATION_TITLE_CHARS = 200;
const MAX_SUBAGENT_RESULT_CHARS = 12_288;
const MAX_MAIL_TEXT_CHARS = 2_000;
const PLUGIN_DENIED_RE = /plugin\s+"?([a-z0-9-]+)"?\s+is\s+not\s+(?:granted|enabled|connected|allowed)/i;

export function isPrivateMemoryTool(name: string): boolean {
  return name === "personal_memory" || name === "pol_personal_memory" || name === "reflect" || name === "pol_reflect";
}

export function isShortTextTool(name: unknown): boolean {
  return name === "message_user" || name === "pol_message_user";
}

export function extractAssistantText(msg: AssistantMessage): string {
  return contentText(msg.content.filter((part) => part.type === "text" && part.text)).trim();
}

export function parseToolResult(rawResultText: string, isError: boolean): unknown {
  try {
    return JSON.parse(rawResultText.replace(/^Tool call blocked:\s*/, ""));
  } catch {
    return isError ? { error: rawResultText } : { output: rawResultText };
  }
}

export interface ToolCallLookupItem {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

interface ProjectEntryOptions {
  readonly delegated: boolean;
  readonly isOwner: boolean;
  readonly direct: boolean;
  readonly inChat?: boolean;
  readonly replyMode?: "chat" | "messages";
  readonly syncedCalls?: ReadonlySet<string>;
  readonly fallbackAt: number;
}

interface ProjectLiveOptions {
  readonly delegated: boolean;
  readonly withheld: boolean;
  readonly replyMode?: "chat" | "messages";
  readonly cutReplyPrefix?: string;
  readonly streamEnabled?: boolean;
}

interface ProjectQueuedOptions {
  readonly asker: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly submissionRequestIds?: ReadonlyMap<number, string>;
}

function cleanLine(value: string, maxLen = MAX_TOOL_DETAIL_CHARS): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length <= maxLen ? normalized : `${normalized.slice(0, Math.max(0, maxLen - 1))}…`;
}

function clampString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
}

function stringList(value: unknown, maxItems = 16, maxItemLen = 300): string[] | undefined {
  const arr = asArray(value);
  if (!arr) return undefined;
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    out.push(trimmed.length <= maxItemLen ? trimmed : trimmed.slice(0, maxItemLen));
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

function bareToolName(name: string): string {
  return name.startsWith("pol_") ? name.slice(4) : name;
}

function isArchiveReceiptTool(name: string): boolean {
  const bare = bareToolName(name);
  return bare === "archive_translate" || bare === "archive_transcribe";
}

function isWebCitationTool(name: string): boolean {
  const bare = bareToolName(name);
  return bare === "web_search" || bare === "web_fetch";
}

function isSkillSaveTool(name: string): boolean {
  return bareToolName(name) === "skill_save";
}

function isMailTool(name: string): boolean {
  return bareToolName(name) === "assistant_mail";
}

function isPublicationTool(name: string): boolean {
  const bare = bareToolName(name);
  return bare === "publish_city_notice" || bare === "publish_city_archive";
}

function inferToolApp(name: string, args: Record<string, unknown>): string | undefined {
  if (typeof args.app === "string" && args.app.trim()) return args.app.trim().slice(0, 64);
  if (typeof args.plugin === "string" && args.plugin.trim()) return args.plugin.trim().slice(0, 64);
  const sep = name.indexOf("__");
  if (sep > 0) return name.slice(0, sep).slice(0, 64);
  const dot = name.indexOf(".");
  if (dot > 0) return name.slice(0, dot).slice(0, 64);
  return undefined;
}

function inferToolDetail(name: string, args: Record<string, unknown>): string | undefined {
  if (isPrivateMemoryTool(name) || isShortTextTool(name)) return undefined;
  for (const key of ["path", "query", "url", "command", "title", "name", "prompt", "event", "key", "type"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) return cleanLine(val);
  }
  return undefined;
}

function inferToolParticipants(name: string, args: Record<string, unknown>): string[] | undefined {
  const bare = bareToolName(name);
  if (bare === "subagents") return stringList(args.botIds, 8, 64);
  if (bare === "assistant_mail" && typeof args.bot === "string" && args.bot.trim()) return [args.bot.trim().slice(0, 64)];
  return undefined;
}

function sanitizeQuestionSteps(raw: unknown): JsonObject[] | undefined {
  const arr = asArray(raw);
  if (!arr || arr.length === 0) return undefined;
  const out: JsonObject[] = [];
  for (const step of arr.slice(0, 8)) {
    const obj = asObject(step);
    if (!obj || typeof obj.prompt !== "string") continue;
    const options = stringList(obj.options, 8, 120);
    out.push({
      prompt: cleanLine(obj.prompt, 300),
      ...(options ? { options } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeToolCallArgs(name: string, rawArgs: unknown): JsonObject {
  const args = (asObject(rawArgs) ?? {}) as Record<string, unknown>;
  if (isPrivateMemoryTool(name) || isShortTextTool(name)) return {};
  const bare = bareToolName(name);
  const app = inferToolApp(name, args);
  const detail = inferToolDetail(name, args);
  const out: JsonObject = {
    ...(app ? { app } : {}),
    ...(detail ? { detail } : {}),
  };

  if (bare === "subagents") {
    if (typeof args.mode === "string") out.mode = args.mode;
    if (typeof args.background === "boolean") out.background = args.background;
    const botIds = stringList(args.botIds, 8, 64);
    if (botIds) out.botIds = botIds;
    const tasks = stringList(args.tasks, 8, MAX_SUBAGENT_RESULT_CHARS);
    if (tasks) out.tasks = tasks;
    return out;
  }

  if (bare === "assistant_mail") {
    const bot = clampString(args.bot, 64);
    const to = clampString(args.to, 200);
    const kind = clampString(args.kind, 32);
    const text = clampString(args.text, MAX_MAIL_TEXT_CHARS);
    if (bot) out.bot = bot;
    if (to) out.to = to;
    if (kind) out.kind = kind;
    if (text) out.text = text;
    return out;
  }

  if (isPublicationTool(name)) {
    const title = clampString(args.title, 200);
    const kind = clampString(args.kind, 32);
    if (title) out.title = title;
    if (kind) out.kind = kind;
    if (typeof args.pinned === "boolean") out.pinned = args.pinned;
    return out;
  }

  if (bare === "ask_owner") {
    const prompt = clampString(args.prompt, 600);
    const options = stringList(args.options, 10, 160);
    const steps = sanitizeQuestionSteps(args.steps);
    const waitForApps = stringList(args.waitForApps, 12, 64);
    const waitForFiles = stringList(args.waitForFiles, 12, 160);
    if (prompt) out.prompt = prompt;
    if (options) out.options = options;
    if (steps) out.steps = steps;
    if (waitForApps) out.waitForApps = waitForApps;
    if (waitForFiles) out.waitForFiles = waitForFiles;
    return out;
  }

  if (isSkillSaveTool(name)) {
    const slug = clampString(args.slug, 120);
    const skillName = clampString(args.name, 160);
    const summary = clampString(args.summary, 400);
    const steps = stringList(args.steps, 20, 300);
    if (slug) out.slug = slug;
    if (skillName) out.name = skillName;
    if (summary) out.summary = summary;
    if (steps) out.steps = steps;
    return out;
  }

  if (bare === "propose_draft") {
    const type = clampString(args.type, 120);
    const key = clampString(args.key, 120);
    const summary = clampString(args.summary, 300);
    const title = clampString(args.title, 200);
    if (type) out.type = type;
    if (key) out.key = key;
    if (summary) out.summary = summary;
    if (title) out.title = title;
    return out;
  }

  if (bare === "routine_save") {
    const routineName = clampString(args.name, 160);
    const triggerKind = clampString(args.triggerKind, 32);
    const schedule = clampString(args.schedule, 120);
    const eventType = clampString(args.eventType, 120);
    if (routineName) out.name = routineName;
    if (triggerKind) out.triggerKind = triggerKind;
    if (schedule) out.schedule = schedule;
    if (eventType) out.eventType = eventType;
    return out;
  }

  return out;
}

function validHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2_000) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function extractSanitizedCitations(parsed: Record<string, unknown>): JsonObject[] | undefined {
  const out: JsonObject[] = [];
  const seen = new Set<string>();
  const add = (candidate: Record<string, unknown>) => {
    if (out.length >= MAX_CITATIONS) return;
    const url = validHttpUrl(candidate.url);
    if (!url || seen.has(url)) return;
    seen.add(url);
    const title = clampString(candidate.title, MAX_CITATION_TITLE_CHARS);
    const site = clampString(candidate.site, 120);
    const snippet = clampString(candidate.snippet ?? candidate.desc, MAX_CITATION_SNIPPET_CHARS);
    out.push({
      url,
      ...(title ? { title } : {}),
      ...(site ? { site } : {}),
      ...(snippet ? { snippet } : {}),
    });
  };
  const results = asArray(parsed.results);
  if (results) {
    for (const item of results) {
      const rec = asObject(item);
      if (rec) add(rec);
    }
  } else {
    add(parsed);
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeSkillSnapshot(raw: unknown): JsonObject | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  const slug = clampString(obj.slug, 120);
  const revision = clampString(obj.revision, 120);
  const name = clampString(obj.name, 160);
  const summary = clampString(obj.summary, 400);
  const steps = stringList(obj.steps, 20, 300);
  const out: JsonObject = {
    ...(slug ? { slug } : {}),
    ...(revision ? { revision } : {}),
    ...(name ? { name } : {}),
    ...(summary ? { summary } : {}),
    ...(steps ? { steps } : {}),
    ...(typeof obj.canRestore === "boolean" ? { canRestore: obj.canRestore } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizePeerRounds(raw: unknown): JsonObject[] | undefined {
  const arr = asArray(raw);
  if (!arr || arr.length === 0) return undefined;
  const out: JsonObject[] = [];
  for (const item of arr.slice(0, 12)) {
    const obj = asObject(item);
    if (!obj) continue;
    const request = clampString(obj.request, MAX_MAIL_TEXT_CHARS);
    const answer = clampString(obj.answer, MAX_SUBAGENT_RESULT_CHARS);
    if (request || answer) {
      out.push({
        ...(request ? { request } : {}),
        ...(answer ? { answer } : {}),
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeToolResultCard(
  toolName: string,
  parsed: unknown,
  isError: boolean,
  callArgs: Record<string, unknown> | undefined,
  memorySynced: boolean,
): JsonObject | undefined {
  const bare = bareToolName(toolName);
  const obj = asObject(parsed);
  const rawError = typeof obj?.error === "string" ? obj.error : "";
  const blockedMatch = rawError ? PLUGIN_DENIED_RE.exec(rawError) : null;
  const blockedApp = blockedMatch?.[1] ? blockedMatch[1].toLowerCase() : undefined;

  if (isPrivateMemoryTool(toolName)) {
    const action = callArgs?.action === "save" || callArgs?.action === "forget" ? callArgs.action : undefined;
    return {
      ok: !isError,
      ...(action ? { action } : {}),
      ...(memorySynced ? { memorySynced: true } : {}),
    };
  }

  const out: JsonObject = {};
  if (blockedApp) out.blockedApp = blockedApp;
  if (memorySynced) out.memorySynced = true;

  if (isWebCitationTool(toolName) && obj && !isError) {
    const citations = extractSanitizedCitations(obj);
    if (citations) out.citations = citations;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (isArchiveReceiptTool(toolName) && obj && !isError) {
    const receipt = asObject(obj.receipt);
    if (receipt && typeof receipt.id === "string" && typeof receipt.job === "string") {
      out.receipt = { id: receipt.id, job: receipt.job };
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if ((bare === "routine_save" || obj?.widget === "routine") && obj) {
    const rt = asObject(obj.routine);
    if (rt) {
      const id = clampString(rt.id, 128);
      const bot = clampString(rt.bot, 64);
      const name = clampString(rt.name, 160);
      const prompt = clampString(rt.prompt, 2_000);
      const schedule = clampString(rt.schedule, 120);
      const eventType = clampString(rt.eventType, 120);
      out.routine = {
        ...(id ? { id } : {}),
        ...(bot ? { bot } : {}),
        ...(name ? { name } : {}),
        ...(prompt ? { prompt } : {}),
        enabled: rt.enabled !== false,
        triggerKind: rt.triggerKind === "event" ? "event" : "schedule",
        ...(schedule ? { schedule } : {}),
        ...(eventType ? { eventType } : {}),
      };
    }
    if (obj.approved === true) out.approved = true;
    if (obj.denied === true) out.denied = true;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (isPublicationTool(toolName) && obj) {
    if (typeof obj.published === "boolean") out.published = obj.published;
    const type = clampString(obj.type, 120);
    const key = clampString(obj.key, 200);
    const cid = clampString(obj.cid, 200);
    if (type) out.type = type;
    if (key) out.key = key;
    if (cid) out.cid = cid;
    if (obj.denied === true) out.denied = true;
    if (obj.pending === true) out.pending = true;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (isSkillSaveTool(toolName) && obj) {
    if (obj.approved === true) out.approved = true;
    if (obj.denied === true) out.denied = true;
    const skill = sanitizeSkillSnapshot(obj.skill);
    const previousSkill = sanitizeSkillSnapshot(obj.previousSkill ?? obj.previous);
    if (skill) out.skill = skill;
    if (previousSkill) out.previousSkill = previousSkill;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (bare === "propose_draft" && obj) {
    if (obj.approved === true) out.approved = true;
    if (obj.denied === true) out.denied = true;
    const draft = asObject(obj.draft);
    if (draft) {
      const type = clampString(draft.type, 120);
      const key = clampString(draft.key, 120);
      const summary = clampString(draft.summary, 300);
      const title = clampString(draft.title, 200);
      const cleanDraft: JsonObject = {
        ...(type ? { type } : {}),
        ...(key ? { key } : {}),
        ...(summary ? { summary } : {}),
        ...(title ? { title } : {}),
      };
      if (Object.keys(cleanDraft).length > 0) out.draft = cleanDraft;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (bare === "subagents" && obj && !isError) {
    if (obj.queued === true && typeof obj.job === "string") {
      const rawParticipants = asArray(obj.participants);
      const participants = rawParticipants
        ?.map((p) => asObject(p))
        .filter((p): p is Record<string, unknown> => p !== undefined)
        .slice(0, 8)
        .map(
          (p): JsonObject => ({
            ...(typeof p.bot === "string" ? { bot: p.bot.slice(0, 64) } : {}),
            ...(typeof p.name === "string" ? { name: p.name.slice(0, 120) } : {}),
          }),
        );
      out.queued = true;
      out.job = obj.job;
      if (participants?.length) out.participants = participants;
      return out;
    }
    const results = asArray(obj.results);
    if (results) {
      if (typeof obj.mode === "string") out.mode = obj.mode;
      out.results = results
        .map((r) => asObject(r))
        .filter((r): r is Record<string, unknown> => r !== undefined)
        .slice(0, 8)
        .map(
          (r): JsonObject => ({
            ...(typeof r.bot === "string" ? { bot: r.bot.slice(0, 64) } : {}),
            ...(typeof r.name === "string" ? { name: r.name.slice(0, 120) } : {}),
            ...(typeof r.index === "number" ? { index: Math.trunc(r.index) } : {}),
            ...(typeof r.status === "string" ? { status: r.status.slice(0, 32) } : {}),
            ...(typeof r.reason === "string" ? { reason: r.reason.slice(0, 64) } : {}),
            ...(typeof r.result === "string" ? { result: r.result.slice(0, MAX_SUBAGENT_RESULT_CHARS) } : {}),
          }),
        );
      return out;
    }
  }

  if (isMailTool(toolName) && !isError) {
    const arr = asArray(parsed);
    if (arr) {
      const items = arr
        .map((item) => asObject(item))
        .filter((item): item is Record<string, unknown> => item !== undefined && typeof item.id === "string")
        .slice(0, 20)
        .map((item): JsonObject => {
          const reply = clampString(item.reply, MAX_SUBAGENT_RESULT_CHARS);
          const rounds = sanitizePeerRounds(item.rounds);
          return {
            id: String(item.id).slice(0, 128),
            ...(typeof item.state === "string" ? { state: item.state.slice(0, 32) } : {}),
            ...(reply ? { reply } : {}),
            ...(rounds ? { rounds } : {}),
          };
        });
      if (items.length > 0) out.items = items;
      return Object.keys(out).length > 0 ? out : undefined;
    }
    if (obj) {
      const id = clampString(obj.id, 128);
      const bot = clampString(obj.bot, 64);
      const state = clampString(obj.state, 32);
      const reply = clampString(obj.reply, MAX_SUBAGENT_RESULT_CHARS);
      const rounds = sanitizePeerRounds(obj.rounds);
      if (id) out.id = id;
      if (bot) out.bot = bot;
      if (state) out.state = state;
      if (reply) out.reply = reply;
      if (rounds) out.rounds = rounds;
      return Object.keys(out).length > 0 ? out : undefined;
    }
  }

  if (bare === "event_materials" && obj && !isError) {
    const draft = asObject(obj.draft);
    if (draft && typeof draft.job === "string" && draft.job.trim()) {
      out.draft = { job: draft.job.trim() };
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (bare === "ask_owner" && obj) {
    const answer = clampString(obj.answer, 4_000);
    if (answer) out.answer = answer;
    if (typeof obj.answered === "boolean") out.answered = obj.answered;
    if (typeof obj.declined === "boolean") out.declined = obj.declined;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  if (obj && (obj.approved === true || obj.denied === true)) {
    if (obj.approved === true) out.approved = true;
    if (obj.denied === true) out.denied = true;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

function readToolResultText(
  entry: EntryRecord,
):
  | { readonly rawText: string; readonly isError: boolean; readonly callId: string; readonly tool: string; readonly at: number }
  | undefined {
  const msg = entry.model?.[0];
  if (!ToolResultEntry.is(entry) || msg?.role !== "toolResult") return undefined;
  const diagnostics = entry.data?.diagnostics ?? [];
  const content = diagnostics.length > 0 ? msg.content.slice(0, -1) : msg.content;
  const textParts = content.filter((part) => part.type === "text");
  const text = contentText(textParts);
  const diagText = diagnostics
    .map((d) => d.message)
    .filter(Boolean)
    .join("\n");
  return {
    rawText: text || diagText,
    isError: Boolean(msg.isError),
    callId: msg.toolCallId,
    tool: msg.toolName,
    at: msg.timestamp || 0,
  };
}

function recordAssistantCalls(msg: AssistantMessage, callMap: Map<string, ToolCallLookupItem>): ToolCall[] {
  const calls = msg.content.filter((part): part is ToolCall => part.type === "toolCall");
  for (const tc of calls) {
    callMap.set(tc.id, {
      tool: tc.name,
      args: (asObject(tc.arguments) ?? {}) as Record<string, unknown>,
    });
  }
  return calls;
}

export function collectToolCallArgs(entries: readonly EntryRecord[]): Map<string, ToolCallLookupItem> {
  const map = new Map<string, ToolCallLookupItem>();
  for (const entry of entries) {
    if (!AssistantEntry.is(entry)) continue;
    const msg = entry.model?.[0];
    if (msg?.role === "assistant") recordAssistantCalls(msg, map);
  }
  return map;
}

function isAutomatedNotice(entry: EntryRecord): boolean {
  const msg = UserEntry.is(entry) ? entry.model?.[0] : undefined;
  return msg?.role === "user" && isAutomatedContinuationMessage(contentText(msg.content));
}

export function isHiddenRawEntry(entry: EntryRecord): boolean {
  if (
    SystemEntry.is(entry) ||
    CompactionEntry.is(entry) ||
    ResetEntry.is(entry) ||
    entry.kind === "pol.display" ||
    entry.kind === "pol.job.event"
  ) {
    return true;
  }
  if (PolUserEntry.is(entry) && asObject(entry.data)?.delegated === true) {
    return true;
  }
  if (UserEntry.is(entry)) {
    const msg = entry.model?.[0];
    if (msg?.role !== "user") return true;
    const text = contentText(msg.content);
    return isAutomatedContinuationMessage(text) || isSyntheticToolImageMessage({ role: "user", content: text });
  }
  if (AssistantEntry.is(entry)) {
    const msg = entry.model?.[0];
    if (msg?.role !== "assistant") return true;
    const hasCalls = msg.content.some((b) => b.type === "toolCall");
    if (!hasCalls && extractAssistantText(msg) === "") return true;
    return false;
  }
  return false;
}

function sanitizeAttachments(raw: unknown): JsonObject[] | undefined {
  const arr = asArray(raw);
  if (!arr || arr.length === 0) return undefined;
  const out: JsonObject[] = [];
  for (const item of arr.slice(0, 32)) {
    const obj = asObject(item);
    if (!obj || typeof obj.name !== "string" || typeof obj.mime !== "string") continue;
    out.push({
      name: obj.name.slice(0, 256),
      mime: obj.mime.slice(0, 128),
      ...(typeof obj.size === "number" && Number.isFinite(obj.size) ? { size: Math.trunc(obj.size) } : {}),
      ...(typeof obj.cid === "string" && obj.cid.trim() ? { cid: obj.cid.trim().slice(0, 200) } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function projectEntryForClient(
  entry: EntryRecord,
  opts: ProjectEntryOptions,
  callMap: Map<string, ToolCallLookupItem>,
): PolTurnEntry | undefined {
  if (isHiddenRawEntry(entry)) return undefined;
  const entryId = Number(entry.id);

  if (PolUserEntry.is(entry) || UserEntry.is(entry)) {
    const msg = entry.model?.[0];
    if (msg?.role !== "user") return undefined;
    const rawData = PolUserEntry.is(entry) ? entry.data : undefined;
    const dataObj = asObject(rawData);
    const rawText = contentText(msg.content);
    if (
      (UserEntry.is(entry) &&
        (isAutomatedContinuationMessage(rawText) || isSyntheticToolImageMessage({ role: "user", content: rawText }))) ||
      rawText.trimStart().startsWith("<helper_result ")
    ) {
      return undefined;
    }
    const visibleText = typeof dataObj?.visibleText === "string" ? dataObj.visibleText : rawText;
    const requestId = typeof dataObj?.requestId === "string" && dataObj.requestId.trim() ? dataObj.requestId.trim() : undefined;
    const isSteer = dataObj?.isSteer === true;
    const replyMode = dataObj?.replyMode === "messages" ? "messages" : undefined;
    const attachments = sanitizeAttachments(dataObj?.attachments);
    const metaOut: JsonObject = {};
    if (isSteer) metaOut.isSteer = true;
    if (dataObj?.resumed === true) metaOut.resumed = true;
    if (typeof dataObj?.resumeSeq === "number") metaOut.resumeSeq = Math.trunc(dataObj.resumeSeq);
    if (typeof dataObj?.restoredSeq === "number") metaOut.restoredSeq = Math.trunc(dataObj.restoredSeq);
    if (replyMode) metaOut.replyMode = replyMode;
    if (attachments) metaOut.attachments = attachments;
    if (!opts.delegated && dataObj?.localContext && asObject(dataObj.localContext)) {
      metaOut.localContext = dataObj.localContext as JsonObject;
    }
    if (opts.inChat) {
      metaOut.inChat = opts.direct && dataObj?.inChat !== false;
    }
    const at = msg.timestamp || (typeof dataObj?.at === "number" ? dataObj.at : opts.fallbackAt);
    const mode = isSteer ? "steer" : replyMode;
    return {
      entryId,
      kind: "user",
      at,
      ...(requestId ? { requestId } : {}),
      ...(visibleText ? { text: visibleText } : {}),
      ...(mode ? { mode } : {}),
      ...(Object.keys(metaOut).length > 0 ? { data: JSON.stringify(metaOut) } : {}),
    };
  }

  if (AssistantEntry.is(entry)) {
    const msg = entry.model?.[0];
    if (msg?.role !== "assistant") return undefined;
    const calls = recordAssistantCalls(msg, callMap);
    const text = extractAssistantText(msg);
    const at = msg.timestamp || opts.fallbackAt;
    if (calls.length === 0) {
      if (!text) return undefined;
      const modelName = msg.responseModel ?? msg.model;
      const tokens = Math.max(0, Math.trunc(msg.usage?.totalTokens || 0));
      const meta: JsonObject = {
        ...(modelName ? { model: modelName } : {}),
        ...(tokens > 0 ? { tokens } : {}),
        ...(msg.stopReason === "length" ? { awaitingVerification: true } : {}),
      };
      return {
        entryId,
        kind: "assistant",
        at,
        text,
        mode: msg.stopReason === "length" ? "interim" : "final",
        ...(Object.keys(meta).length > 0 ? { data: JSON.stringify(meta) } : {}),
      };
    }
    const first = calls[0]!;
    if (opts.delegated) {
      return {
        entryId,
        kind: "tool_call",
        at,
        callId: first.id,
        tool: first.name,
        data: "{}",
      };
    }
    const primaryData = sanitizeToolCallArgs(first.name, first.arguments);
    const callData: JsonObject =
      calls.length === 1
        ? primaryData
        : {
            ...primaryData,
            calls: calls.map(
              (tc): JsonObject => ({
                callId: tc.id,
                tool: tc.name,
                ...sanitizeToolCallArgs(tc.name, tc.arguments),
              }),
            ),
          };
    const showNarration = text.length > 0 && opts.replyMode !== "messages";
    return {
      entryId,
      kind: "tool_call",
      at,
      callId: first.id,
      tool: first.name,
      ...(showNarration ? { text } : {}),
      ...(Object.keys(callData).length > 0 ? { data: JSON.stringify(callData) } : {}),
    };
  }

  if (ToolResultEntry.is(entry)) {
    const info = readToolResultText(entry);
    if (!info) return undefined;
    const at = info.at || opts.fallbackAt;
    if (isShortTextTool(info.tool)) {
      if (opts.delegated || info.isError) return undefined;
      const parsed = parseToolResult(info.rawText, false);
      if (asObject(parsed)?.ok !== true) return undefined;
      const callArgs = callMap.get(info.callId)?.args;
      const rawMessage = typeof callArgs?.message === "string" ? callArgs.message : undefined;
      const clamped = rawMessage ? clampUserProgressMessage(rawMessage) : undefined;
      if (!clamped) return undefined;
      return {
        entryId,
        kind: "assistant",
        at,
        mode: "interim",
        callId: info.callId,
        tool: info.tool,
        text: clamped,
      };
    }
    if (opts.delegated) {
      return {
        entryId,
        kind: "tool_result",
        at,
        callId: info.callId,
        tool: info.tool,
        ...(info.isError ? { isError: true } : {}),
        data: "{}",
      };
    }
    const parsed = parseToolResult(info.rawText, info.isError);
    const callArgs = callMap.get(info.callId)?.args;
    const memorySynced = opts.syncedCalls?.has(info.callId) === true;
    const card = sanitizeToolResultCard(info.tool, parsed, info.isError, callArgs, memorySynced);
    return {
      entryId,
      kind: "tool_result",
      at,
      callId: info.callId,
      tool: info.tool,
      ...(info.isError ? { isError: true } : {}),
      ...(card ? { data: JSON.stringify(card) } : {}),
    };
  }

  if (PolApprovalEntry.is(entry)) {
    const data = entry.data;
    const phase = data.phase === "req" ? "req" : "res";
    const tool = typeof data.tool === "string" ? data.tool : undefined;
    const callId = typeof data.callId === "string" ? data.callId : undefined;
    const requestId = typeof data.requestId === "string" && data.requestId.trim() ? data.requestId.trim() : undefined;
    const at = typeof data.at === "number" ? data.at : opts.fallbackAt;
    const kind = phase === "req" && tool === "ask_owner" ? "question" : "approval";
    const hideSecret = tool !== undefined && isPrivateMemoryTool(tool) && (opts.delegated || !opts.isOwner);
    const outData: JsonObject = hideSecret
      ? { phase }
      : {
          phase,
          ...(typeof data.signalCallId === "string" ? { signalCallId: data.signalCallId } : {}),
          ...(typeof data.allow === "boolean" ? { allow: data.allow } : {}),
          ...(typeof data.answer === "string" ? { answer: data.answer } : {}),
          ...(data.skipped === true ? { skipped: true } : {}),
          ...(data.revised === true ? { revised: true } : {}),
          ...(data.ready && asObject(data.ready) ? { ready: data.ready as JsonObject } : {}),
          ...(data.question && asObject(data.question) ? { question: data.question as JsonObject } : {}),
          ...(phase === "req" && typeof data.input === "string" && !isPrivateMemoryTool(tool ?? "") ? { input: data.input } : {}),
        };
    return {
      entryId,
      kind,
      at,
      ...(requestId ? { requestId } : {}),
      ...(callId ? { callId } : {}),
      ...(tool ? { tool } : {}),
      data: JSON.stringify(outData),
    };
  }

  if (PolDeliverableEntry.is(entry)) {
    const data = entry.data;
    const at = typeof data.at === "number" ? data.at : opts.fallbackAt;
    const id = typeof data.id === "string" ? data.id : undefined;
    if (!id) return undefined;
    const outData: JsonObject = {
      id,
      ...(typeof data.kind === "string" ? { kind: data.kind } : {}),
      ...(typeof data.title === "string" ? { title: data.title } : {}),
      ...(typeof data.model === "string" ? { model: data.model } : {}),
      ...(typeof data.botOwner === "string" ? { botOwner: data.botOwner } : {}),
    };
    return {
      entryId,
      kind: "deliverable",
      at,
      data: JSON.stringify(outData),
    };
  }

  if (PolCheckpointEntry.is(entry)) {
    const data = entry.data;
    const at = typeof data.at === "number" ? data.at : opts.fallbackAt;
    const requestId = typeof data.requestId === "string" && data.requestId.trim() ? data.requestId.trim() : undefined;
    if (opts.delegated) {
      return {
        entryId,
        kind: "checkpoint",
        at,
        data: "{}",
      };
    }
    const outData: JsonObject = {
      ...(typeof data.seq === "number" ? { seq: Math.trunc(data.seq) } : {}),
      ...(typeof data.label === "string" ? { label: data.label } : {}),
      ...(typeof data.bytes === "number" ? { bytes: Math.trunc(data.bytes) } : {}),
      ...(typeof data.restoredSeq === "number" ? { restoredSeq: Math.trunc(data.restoredSeq) } : {}),
    };
    return {
      entryId,
      kind: "checkpoint",
      at,
      ...(requestId ? { requestId } : {}),
      ...(Object.keys(outData).length > 0 ? { data: JSON.stringify(outData) } : {}),
    };
  }

  if (PolRoutineEntry.is(entry)) {
    const data = entry.data;
    const at = typeof data.at === "number" ? data.at : opts.fallbackAt;
    const { at: _at, ...rest } = data;
    return {
      entryId,
      kind: "routine",
      at,
      data: JSON.stringify(rest),
    };
  }

  if (PolDelegationEntry.is(entry)) {
    const data = entry.data;
    const at = typeof data.at === "number" ? data.at : opts.fallbackAt;
    const { at: _at, ...rest } = data;
    return {
      entryId,
      kind: "delegation",
      at,
      data: JSON.stringify(rest),
    };
  }

  if (PolStatusEntry.is(entry)) {
    const data = entry.data;
    const at = typeof data.at === "number" ? data.at : opts.fallbackAt;
    const state = typeof data.state === "string" ? data.state : undefined;
    const stitchedText = typeof data.stitchedText === "string" && data.stitchedText.trim() ? data.stitchedText.trim() : undefined;
    const outData: JsonObject = {
      ...(state ? { state } : {}),
      ...(typeof data.error === "string" ? { error: data.error } : {}),
      ...(typeof data.errorKind === "string" ? { errorKind: data.errorKind } : {}),
      ...(typeof data.stopReason === "string" ? { stopReason: data.stopReason } : {}),
      ...(data.verified === true ? { verified: true } : {}),
      ...(stitchedText ? { stitchedText } : {}),
      ...(typeof data.steps === "number" ? { steps: Math.trunc(data.steps) } : {}),
      ...(typeof data.tokens === "number" ? { tokens: Math.trunc(data.tokens) } : {}),
    };
    return {
      entryId,
      kind: "status",
      at,
      ...(state ? { mode: state } : {}),
      ...(stitchedText ? { text: stitchedText } : {}),
      data: JSON.stringify(outData),
    };
  }

  return undefined;
}

const isReply = (entry: PolTurnEntry | undefined) => entry?.kind === "assistant" && entry.mode === "final";

export const withoutLastReply = (entries: PolTurnEntry[]) => (isReply(entries.at(-1)) ? entries.slice(0, -1) : entries);

export function projectEntriesForClient(
  rawEntries: readonly EntryRecord[],
  opts: ProjectEntryOptions,
  seedCalls?: Map<string, ToolCallLookupItem>,
  earlier: readonly PolTurnEntry[] = [],
): { readonly entries: PolTurnEntry[]; readonly callMap: Map<string, ToolCallLookupItem> } {
  const callMap = seedCalls ?? new Map<string, ToolCallLookupItem>();
  const entries = [...earlier];
  for (const raw of rawEntries) {
    if (isAutomatedNotice(raw) && isReply(entries.at(-1))) entries.pop();
    const projected = projectEntryForClient(raw, opts, callMap);
    if (projected) entries.push(projected);
  }
  return { entries, callMap };
}

function extractLiveMessageText(liveDoc: Readonly<LiveState> | undefined): string {
  const msg = liveDoc?.generation?.message as AssistantMessage | undefined;
  if (!msg || !Array.isArray(msg.content)) return "";
  return contentText(msg.content.filter((part) => part.type === "text" && typeof part.text === "string"));
}

export function projectLiveState(
  job: Pick<AgentJobRow, "state" | "retryAt" | "replyMode">,
  liveDoc: Readonly<LiveState> | undefined,
  callMap: ReadonlyMap<string, ToolCallLookupItem>,
  opts: ProjectLiveOptions,
): AgentLiveState | undefined {
  if (opts.withheld) return undefined;
  if (job.state === "done" || job.state === "stopped" || job.state === "failed") return undefined;
  if (job.state === "queued") {
    return {
      phase: "queued",
      ...(job.retryAt > 0 ? { retryAt: job.retryAt } : {}),
    };
  }

  const tools: LiveToolSlot[] = [];
  for (const slot of liveDoc?.tools ?? []) {
    const lookup = callMap.get(slot.callId);
    const args = lookup?.args ?? {};
    const app = !opts.delegated ? inferToolApp(slot.name, args) : undefined;
    const detail = !opts.delegated ? inferToolDetail(slot.name, args) : undefined;
    const participants = !opts.delegated ? inferToolParticipants(slot.name, args) : undefined;
    tools.push({
      callId: slot.callId,
      name: slot.name,
      status: slot.status,
      ...(app ? { app } : {}),
      ...(detail ? { detail } : {}),
      ...(participants ? { participants } : {}),
    });
  }

  if (job.state === "waiting_approval") {
    return tools.length > 0 ? { phase: "tool", tools } : undefined;
  }

  const compacting = (liveDoc?.compactions?.length ?? 0) > 0;
  const allowStreamText = opts.streamEnabled !== false && opts.replyMode !== "messages";
  const rawLiveText = allowStreamText ? extractLiveMessageText(liveDoc) : "";
  const liveText =
    allowStreamText && opts.cutReplyPrefix !== undefined
      ? rawLiveText
        ? joinStreamingCutReply(opts.cutReplyPrefix, rawLiveText)
        : opts.cutReplyPrefix
      : rawLiveText;
  const retryAt = liveDoc?.generation?.retry?.at ?? (job.retryAt > 0 ? job.retryAt : undefined);
  const activeTool = tools.some((t) => t.status !== "done");
  const phase: AgentLiveState["phase"] = compacting ? "compacting" : activeTool ? "tool" : liveText.length > 0 ? "streaming" : "thinking";

  return {
    phase,
    ...(liveText.length > 0 ? { text: liveText } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(retryAt !== undefined ? { retryAt } : {}),
    ...(compacting ? { compacting: true } : {}),
  };
}

export function projectQueuedInputs(inboxDoc: Readonly<InboxState> | undefined, opts: ProjectQueuedOptions): QueuedInputItem[] {
  const items = inboxDoc?.items;
  if (!items || items.length === 0) return [];
  const out: QueuedInputItem[] = [];
  for (const item of items) {
    if (item.mode !== "steer" && item.mode !== "followUp") continue;
    const entryData = asObject(item.entry?.data);
    const fromEntry = typeof entryData?.requestId === "string" && entryData.requestId.trim() ? entryData.requestId.trim() : undefined;
    const fromSub = extractClientRequestId(opts.submissionRequestIds?.get(Number(item.id)), opts.asker, opts.holder, opts.cap);
    const requestId = fromEntry ?? fromSub;
    const rawContent = item.content as string | readonly { type: string; text?: string }[];
    const visible =
      typeof entryData?.visibleText === "string"
        ? entryData.visibleText
        : typeof rawContent === "string"
          ? rawContent
          : rawContent
              .filter((p): p is { type: "text"; text: string } => p.type === "text" && typeof p.text === "string")
              .map((p) => p.text)
              .join("");
    if (isAutomatedContinuationMessage(visible)) continue;
    out.push({
      submissionId: Number(item.id),
      mode: item.mode,
      ...(requestId ? { requestId } : {}),
      ...(visible ? { text: visible } : {}),
    });
  }
  return out;
}

export function buildRecapProvenance(triggerJson: string | undefined, verified: boolean): RecapProvenance | undefined {
  if (!triggerJson) return undefined;
  const trimmed = triggerJson.trim();
  if (!trimmed) return undefined;
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = asObject(JSON.parse(trimmed));
  } catch {
    return undefined;
  }
  if (!parsed) return undefined;
  const waitingFor = RecapWait.is(parsed.waitingFor) ? JSON.stringify(parsed.waitingFor) : undefined;
  const eventTitle = typeof parsed.eventTitle === "string" && parsed.eventTitle.trim() ? parsed.eventTitle.trim() : undefined;
  const eventPath = typeof parsed.eventPath === "string" && parsed.eventPath.trim() ? parsed.eventPath.trim() : undefined;
  return {
    triggerJson: trimmed,
    verified,
    ...(parsed.cityEditorial === true ? { cityEditorial: true } : {}),
    ...(typeof parsed.manual === "boolean" ? { manual: parsed.manual } : {}),
    ...(eventTitle ? { eventTitle } : {}),
    ...(eventPath ? { eventPath } : {}),
    ...(waitingFor ? { waitingFor } : {}),
  };
}

export function toRecapProvenanceState(value: RecapProvenance): RecapProvenanceState {
  return {
    triggerJson: value.triggerJson,
    verified: value.verified,
    ...(value.cityEditorial !== undefined ? { cityEditorial: value.cityEditorial } : {}),
    ...(value.manual !== undefined ? { manual: value.manual } : {}),
    ...(value.eventTitle !== undefined ? { eventTitle: value.eventTitle } : {}),
    ...(value.eventPath !== undefined ? { eventPath: value.eventPath } : {}),
    ...(value.waitingFor !== undefined ? { waitingFor: value.waitingFor } : {}),
  };
}
