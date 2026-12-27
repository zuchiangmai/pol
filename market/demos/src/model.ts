import {
  type ActionOutcome,
  type AppCommandSummary,
  type ArchiveTextKind,
  type DeliveryPhase,
  detectArticleLang,
  type ExecutionPhase,
  isArchiveText,
  isRecapBold,
  type ManuscriptPara,
  type Model,
  manuscriptInlineMarkdown,
  manuscriptSubtitle,
  normalizeArticleLang,
  type RecapSource,
  recapBoldHtml,
  recapSource,
  requiresSecretInput,
  type ServiceReadinessState,
  type Source,
  translationLang,
} from "@pol/app-kit";
import type { AgentDeliverableKind, AgentRoleId, AgentRoutineTriggerKind } from "@pol/contract/svc/demos";
import type { SlideSource } from "./adopt.ts";
import type { DemosCommands, EventReminderSettings } from "./commands.ts";
import type { CalendarEntry } from "./event-calendar.ts";
import type { LiveTurnSnapshot } from "./turn-store.ts";

export type { AgentDeliverableKind, AgentRoleId };

type DemosMode = "agent" | "none";
export type DemosScope = "self" | "city";
export type AdoptTarget = "post_draft" | "post_note" | "archive_item" | "bulletin_notice";
type DemosReceiptTarget = AdoptTarget | "plugin_command";
export type DemosPlanStatus = "pending" | "in_progress" | "done" | "skipped";
export type DemosAgentTone =
  | "charcoal"
  | "walnut"
  | "terracotta"
  | "amber"
  | "gold"
  | "crimson"
  | "emerald"
  | "forest"
  | "teal"
  | "aegean"
  | "violet"
  | "slate";

export type DemosBotShape =
  | "tholos"
  | "stylus"
  | "seal"
  | "symbolon"
  | "clepsydra"
  | "salpinx"
  | "lampas"
  | "stele"
  | "scrolls"
  | "olive"
  | "amphora"
  | "astrolabe";

export const DEMOS_AGENT_TONES: readonly DemosAgentTone[] = [
  "charcoal",
  "walnut",
  "terracotta",
  "amber",
  "gold",
  "crimson",
  "emerald",
  "forest",
  "teal",
  "aegean",
  "violet",
  "slate",
] as const;

export const DEMOS_BOT_SHAPES: readonly DemosBotShape[] = [
  "tholos",
  "stylus",
  "seal",
  "symbolon",
  "clepsydra",
  "salpinx",
  "lampas",
  "stele",
  "scrolls",
  "olive",
  "amphora",
  "astrolabe",
] as const;

export const SYSTEM_PLUGIN_APPS: ReadonlySet<string> = new Set([
  "agent",
  "demos",
  "hall",
  "identity",
  "log",
  "passport",
  "push",
  "services",
  "upgrade",
  "vault",
  "workshop",
]);

export const CORE_CITY_MCP_PLUGINS = [
  "events",
  "spaces",
  "archive",
  "bulletin",
  "who",
  "embassy",
  "post",
  "role",
  "live",
  "garden",
] as const;

export function resolveBotConnectedPlugins(
  bot: Pick<DemosBot, "plugins" | "restored">,
  availablePlugins: readonly AppCommandSummary[],
  disabledPlugins: readonly string[] = [],
): readonly string[] {
  if (bot.restored) return [];
  const disabled = new Set(disabledPlugins);
  if (bot.plugins.length > 0) {
    return bot.plugins.filter((app) => !SYSTEM_PLUGIN_APPS.has(app) && !disabled.has(app));
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const app of [...CORE_CITY_MCP_PLUGINS, ...availablePlugins.map((p) => p.app)]) {
    const clean = app.trim();
    if (!clean || SYSTEM_PLUGIN_APPS.has(clean) || disabled.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export interface DemosBot {
  readonly replyMode?: "chat" | "messages";
  readonly restored?: boolean;
  readonly preferredApps?: readonly string[];
  readonly profile?: string;
  readonly uses?: readonly string[];
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly updatedAt: number;
  readonly custom?: boolean;
  readonly pending?: boolean;
}

export interface DemosBotStatus {
  readonly hasOpenWork?: boolean;
  readonly bot: string;
  readonly owner: string;
  readonly job?: string;
  readonly state?: string;
  readonly unread: number;
  readonly memoryCount: number;
  readonly routineCount: number;
  readonly lastSummary?: string;
  readonly workspaceSeq?: number;
  readonly workspaceBytes?: number;
  readonly updatedAt: number;
}

export const SHARED_MEMORY_BOT = "shared";

export const MEMORY_KINDS = ["general", "profile", "project", "article"] as const;
export type DemosMemoryKind = (typeof MEMORY_KINDS)[number];

export const ARTICLE_OPENINGS = ["Open with a speaker example.", "Open with a question.", "Open with the main idea."] as const;

export function isLearnedMemory(id?: string): boolean {
  return id?.trim().startsWith("obs_") === true;
}

export interface DemosMemoryItem {
  readonly kind?: DemosMemoryKind;
  readonly origin?: "owner" | "agent" | "unknown";
  readonly id: string;
  readonly bot: string;
  readonly topic: string;
  readonly text: string;
  readonly updatedAt: number;
}

export interface DemosRoutineItem {
  readonly id: string;
  readonly bot: string;
  readonly owner: string;
  readonly role: AgentRoleId;
  readonly name: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly triggerKind: AgentRoutineTriggerKind;
  readonly schedule?: string;
  readonly timezone?: string;
  readonly eventType?: string;
  readonly plugins?: readonly string[];
  readonly lastRunAt?: number;
  readonly lastStatus?: string;
  readonly lastJob?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

const TONE_SET: ReadonlySet<string> = new Set(DEMOS_AGENT_TONES);
const SHAPE_SET: ReadonlySet<string> = new Set(DEMOS_BOT_SHAPES);

function isDemosAgentTone(value: string): value is DemosAgentTone {
  return TONE_SET.has(value);
}

function isDemosBotShape(value: string): value is DemosBotShape {
  return SHAPE_SET.has(value);
}

export function encodeBotIconSpec(shape: DemosBotShape, tone: DemosAgentTone): string {
  return `${shape}:${tone}`;
}

export function parseBotIconSpec(bot: Pick<DemosBot, "id" | "icon">): {
  readonly shape: DemosBotShape;
  readonly tone: DemosAgentTone;
} {
  const raw = bot.icon.trim();
  const sep = raw.indexOf(":");
  if (sep > 0) {
    const rawShape = raw.slice(0, sep);
    const rawTone = raw.slice(sep + 1);
    if (isDemosBotShape(rawShape) && isDemosAgentTone(rawTone)) {
      return { shape: rawShape, tone: rawTone };
    }
  }
  if (bot.id === "demos") return { shape: "tholos", tone: "emerald" };
  if (bot.id === "content") return { shape: "stylus", tone: "terracotta" };
  let hash = 0;
  for (let i = 0; i < bot.id.length; i++) {
    hash = (hash * 31 + bot.id.charCodeAt(i)) >>> 0;
  }
  return {
    shape: DEMOS_BOT_SHAPES[hash % DEMOS_BOT_SHAPES.length] ?? "seal",
    tone: DEMOS_AGENT_TONES[hash % DEMOS_AGENT_TONES.length] ?? "aegean",
  };
}

export function agentToneOf(bot: Pick<DemosBot, "id"> & { readonly icon?: string }): DemosAgentTone {
  return parseBotIconSpec({ id: bot.id, icon: bot.icon ?? "" }).tone;
}

export const RETIRED_PRESET_BOT_IDS: ReadonlySet<string> = new Set([
  "my-writer",
  "my-assistant",
  "city-ops",
  "city-editor",
  "city-curator",
]);

export const DEFAULT_PERSONAL_BOTS: readonly DemosBot[] = [
  {
    id: "demos",
    name: "Demos",
    icon: "tholos:emerald",
    scope: "self",
    role: "general",
    prompt: "",
    plugins: [],
    updatedAt: 0,
  },
];

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isAgentRole(value: unknown): value is AgentRoleId {
  return value === "editor" || value === "curator" || value === "clerk" || value === "general";
}

export function isDeliverableKind(value: unknown): value is AgentDeliverableKind {
  return (
    value === "post_article" || value === "archive_batch" || value === "bulletin_notice" || value === "report" || value === "plugin_actions"
  );
}

export function isAdoptTarget(value: unknown): value is AdoptTarget {
  return value === "post_draft" || value === "post_note" || value === "archive_item" || value === "bulletin_notice";
}

export function isDemosReceiptTarget(value: unknown): value is DemosReceiptTarget {
  return isAdoptTarget(value) || value === "plugin_command";
}

export type DemosImPlatformId = "telegram";
export type DemosImChannelStatus = "pending_claim" | "connected" | "error";

export interface DemosImChannel {
  readonly platform: DemosImPlatformId;
  readonly bot: string;
  readonly owner: string;
  readonly enabled: boolean;
  readonly status: DemosImChannelStatus;
  readonly botUsername?: string;
  readonly botDisplayName?: string;
  readonly linkedAccountLabel?: string;
  readonly chatTitle?: string;
  readonly claimUrl?: string;
  readonly claimExpiresAt?: number;
  readonly notify?: "review" | "all" | "reply";
  readonly inlineApproval?: boolean;
  readonly routedBots?: readonly string[];
  readonly managedCreateUrl?: string;
  readonly lastError?: string;
  readonly createdAt?: number;
  readonly updatedAt: number;
}

export function isImPlatformId(value: unknown): value is DemosImPlatformId {
  return value === "telegram";
}

export function isImChannelStatus(value: unknown): value is DemosImChannelStatus {
  return value === "pending_claim" || value === "connected" || value === "error";
}

export function isRoutineTriggerKind(value: unknown): value is AgentRoutineTriggerKind {
  return value === "schedule" || value === "event";
}

export function defaultTargetFor(kind: AgentDeliverableKind): AdoptTarget {
  if (kind === "post_article") return "post_draft";
  if (kind === "archive_batch") return "archive_item";
  if (kind === "bulletin_notice") return "bulletin_notice";
  if (kind === "plugin_actions") return "post_draft";
  return "archive_item";
}

export function cloudSetupIssue(text: string | undefined): "key" | "url" | undefined {
  switch (text) {
    case "The assistant needs a cloud computer: this city has no exe.dev key.":
      return "key";
    case "The assistant needs a cloud computer: this city has no public site URL.":
    case "The assistant needs a cloud computer: this city's site URL is not a public https address.":
      return "url";
    default:
      return undefined;
  }
}

export function isAiQuotaText(text: string | undefined): boolean {
  if (!text) return false;
  return /allowance for this period is used up|usage limit/i.test(text);
}

export function isMissingAiKeyText(text: string | undefined): boolean {
  if (!text) return false;
  return /no .+ key is configured|missing .*key|api key .*not configured/i.test(text);
}

export function stripStandingInstructionsPrefix(raw: string): string {
  if (!raw.startsWith("[Standing instructions:")) return raw;
  const end = raw.indexOf("]\n\n");
  return end >= 0 ? raw.slice(end + 3) : raw;
}

export function botPreviewText(raw: string | undefined, job?: string): string {
  const text = stripStandingInstructionsPrefix(raw?.trim() ?? "").trim();
  if (!text || text === job || text.startsWith("[Standing instructions:")) return "";
  return /^\[Routine: ([^\]\r\n]+)\]\r?\n/.exec(text)?.[1] ?? text;
}

export interface DemosDraftRef {
  readonly job: string;
  readonly deliverableId: string;
}

export interface DemosAttachment {
  readonly name: string;
  readonly mime: string;
  readonly text?: string;
  readonly base64?: string;
  readonly cid?: string;
  readonly localId?: string;
  readonly uploadId?: string;
  readonly artifactId?: string;
}

export interface UploadAttachmentInput {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly bot?: string;
  readonly threadId?: string;
  readonly clientNonce?: string;
  readonly uploadId?: string;
  readonly offset?: number;
  readonly totalSize?: number;
  readonly done?: boolean;
}

export interface UploadAttachmentResult {
  readonly uploadId: string;
  readonly artifactId?: string;
  readonly size: number;
  readonly mime: string;
  readonly offset?: number;
  readonly complete?: boolean;
}

export interface DemosPlanStep {
  readonly title: string;
  readonly status: DemosPlanStatus;
}

export interface DemosCheckpoint {
  readonly seq: number;
  readonly label: string;
  readonly createdAt: number;
  readonly bytes: number;
}

export interface DemosBlobItem {
  readonly path: string;
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly alt?: string;
}

export interface DemosDeliverable {
  readonly id: string;
  readonly kind: AgentDeliverableKind;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly createdAt: number;
  readonly blobs: readonly DemosBlobItem[];
}

export function archiveDeckCid(draft: DemosDeliverable): string | undefined {
  if (draft.kind !== "archive_batch") return;
  const decks = new Set(
    (draft.blobs ?? []).filter((b) => b.mime.split(";", 1)[0]?.trim().toLowerCase() === "application/pdf").map((b) => b.cid),
  );
  return decks.size === 1 ? decks.values().next().value : undefined;
}

export interface DemosQuestion {
  readonly callId: string;
  readonly prompt: string;
  readonly options: readonly string[];
}

export interface DemosPending {
  readonly callId: string;
  readonly tool: string;
  readonly input: string;
}

export interface DemosEventItem {
  readonly seq: number;
  readonly kind: string;
  readonly at: number;
  readonly data: string;
  readonly requestId?: string;
}

export interface DemosPendingSubmission {
  readonly requestId: string;
  readonly operation: string;
  readonly bot: string;
  readonly job?: string;
  readonly text?: string;
  readonly afterSeq?: number;
  readonly attachments?: readonly string[];
  readonly localContext?: boolean;
  readonly delivery: DeliveryPhase;
  readonly execution: ExecutionPhase;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly unsaved?: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export function eventReceiptCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,119}$/.test(value) ? value : undefined;
}

export function safeLocalRoute(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("..")) return undefined;
  if (/[\p{Cc}\p{Cf}\s]/u.test(trimmed)) return undefined;
  return trimmed.slice(0, 200);
}

function cleanRouteHandle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^@+/, "");
  if (!cleaned || /^(?:did|visa):/i.test(cleaned) || /^[0-9a-f]{32,}$/i.test(cleaned)) return "";
  return cleaned;
}

export function resolveReceiptRoute(
  routeTemplate: string | undefined,
  result: unknown,
  args?: Readonly<Record<string, unknown>>,
): string | undefined {
  const res = isPlainRecord(result) ? result : undefined;
  const directHref = safeLocalRoute(res?.href) ?? safeLocalRoute(res?.url) ?? safeLocalRoute(res?.archiveHref);
  if (!routeTemplate) return directHref;
  if (routeTemplate === "{href}") return directHref;
  if (!routeTemplate.includes("{")) return safeLocalRoute(routeTemplate) ?? directHref;
  let unresolved = false;
  const resolved = routeTemplate.replace(/\{([A-Za-z][A-Za-z0-9_-]{0,63})\}/g, (_match, key: string) => {
    const fromResult = res && Object.hasOwn(res, key) ? res[key] : undefined;
    const fromArgs = args && Object.hasOwn(args, key) ? args[key] : undefined;
    let candidate = "";
    if (key === "handle") {
      candidate = cleanRouteHandle(fromResult) || cleanRouteHandle(fromArgs) || cleanRouteHandle(args?.seat);
    } else if (typeof fromResult === "string" && fromResult.trim()) {
      candidate = fromResult.trim();
    } else if (typeof fromArgs === "string" && fromArgs.trim()) {
      candidate = fromArgs.trim();
    }
    if (!candidate || /[/\\\s]/.test(candidate) || candidate.includes("..")) {
      unresolved = true;
      return "";
    }
    return encodeURIComponent(candidate);
  });
  if (unresolved) return directHref;
  return safeLocalRoute(resolved) ?? directHref;
}

export function pluginRefusalReason(data: unknown): string | undefined {
  if (!isPlainRecord(data) || data.status !== "refused") return;
  return typeof data.reason === "string" && data.reason ? data.reason : "Action refused.";
}

export function pluginOutcome(app: string, command: string, data: unknown): DemosReceipt["outcome"] {
  if (!isPlainRecord(data)) return;
  if (data.status === "refused") return "declined";
  if (app === "events" && command === "create" && Array.isArray(data.unfinished) && data.unfinished.length) return "partial";
  if (app === "events" && command === "join" && data.status === "pending") return "waiting";
  if (app === "spaces" && command === "book") {
    if (data.standing === "wait") return "waiting";
    if (data.standing === "no") return "declined";
  }
}

export interface DemosReceipt {
  readonly outcome?: "partial" | "waiting" | "declined";
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly job: string;
  readonly deliverableId: string;
  readonly bot?: string;
  readonly role: AgentRoleId;
  readonly scope: DemosScope;
  readonly kind: AgentDeliverableKind;
  readonly target: DemosReceiptTarget;
  readonly title: string;
  readonly targetKeys: readonly string[];
}

export interface DemosTaskSummary {
  readonly job: string;
  readonly bot: string;
  readonly owner: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly state: string;
  readonly ask: string;
  readonly steps: number;
  readonly tokens: number;
  readonly deliverableCount: number;
  readonly checkpointCount: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosTurnEntry {
  readonly entryId: number;
  readonly kind: string;
  readonly at: number;
  readonly text?: string;
  readonly mode?: string;
  readonly callId?: string;
  readonly tool?: string;
  readonly isError?: boolean;
  readonly requestId?: string;
  readonly data?: string;
}

export interface DemosLiveToolSlot {
  readonly callId: string;
  readonly name: string;
  readonly status: string;
  readonly detail?: string;
  readonly app?: string;
  readonly participants?: readonly string[];
}

export interface DemosLiveState {
  readonly phase: string;
  readonly text?: string;
  readonly tools?: readonly DemosLiveToolSlot[];
  readonly retryAt?: number;
  readonly compacting?: boolean;
  readonly startedAt?: number;
}

export interface DemosQueuedInputItem {
  readonly submissionId: number;
  readonly mode: string;
  readonly requestId?: string;
  readonly text?: string;
}

export interface DemosRecapProvenance {
  readonly triggerJson: string;
  readonly cityEditorial?: boolean;
  readonly manual?: boolean;
  readonly eventPath?: string;
  readonly eventTitle?: string;
  readonly verified?: boolean;
}

export interface DemosTaskDetail {
  readonly accessError?: boolean;
  readonly profile?: string;
  readonly roomId?: string;
  readonly timing?: { readonly turn: string; readonly seq: number; readonly acceptedMs: number; readonly snapshotMs: number };
  readonly postDraftId?: string;
  readonly job: string;
  readonly conversationId?: number;
  readonly revision?: number;
  readonly bot: string;
  readonly owner: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly state: string;
  readonly replyMode?: "chat" | "messages";
  readonly ask: string;
  readonly steps: number;
  readonly tokens: number;
  readonly text?: string;
  readonly draftText?: string;
  readonly stopReason?: string;
  readonly unread?: number;
  readonly error?: string;
  readonly errorKind?: string;
  readonly inChat?: boolean;
  readonly hasBackgroundOrigin?: boolean;
  readonly delegatedChildren?: readonly string[];
  readonly pending?: DemosPending;
  readonly question?: DemosQuestion;
  readonly live?: DemosLiveState;
  readonly queued?: readonly DemosQueuedInputItem[];
  readonly recapProvenance?: DemosRecapProvenance;
  readonly eventCursor?: number;
  readonly beforeEntryId?: number;
  readonly hasMoreBefore?: boolean;
  readonly hasMoreAfter?: boolean;
  readonly entries?: readonly DemosTurnEntry[];
  readonly plan: readonly DemosPlanStep[];
  readonly checkpoints: readonly DemosCheckpoint[];
  readonly deliverables: readonly DemosDeliverable[];
  readonly eventsTruncated?: true;
  readonly summaryOnly?: true;
  readonly events: readonly DemosEventItem[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type DemosRichInlineNode =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly children: readonly DemosRichInlineNode[] }
  | { readonly kind: "em"; readonly children: readonly DemosRichInlineNode[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly href: string; readonly children: readonly DemosRichInlineNode[] }
  | { readonly kind: "br" };

export type DemosRichBlockNode =
  | { readonly kind: "paragraph"; readonly inlines: readonly DemosRichInlineNode[] }
  | { readonly kind: "ul"; readonly items: readonly (readonly DemosRichInlineNode[])[] }
  | { readonly kind: "ol"; readonly items: readonly (readonly DemosRichInlineNode[])[] };

const HTML_ENTITY_TABLE: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

function decodeBasicHtmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return HTML_ENTITY_TABLE[code.toLowerCase()] ?? whole;
  });
}

function stripDangerousHtmlBlocks(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(?:script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*\/?>/gi, "");
}

function parseSafeHref(attrs: string): string | undefined {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs);
  const raw = decodeBasicHtmlEntities((match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim());
  return /^https?:\/\/[^\s<>"]+$/i.test(raw) ? raw : undefined;
}

function parseRichInlineHtml(raw: string): DemosRichInlineNode[] {
  const clean = stripDangerousHtmlBlocks(raw);
  const tokenRe = /<(\/?)([a-zA-Z0-9]+)(\s[^>]*)?>/g;
  interface StackFrame {
    readonly tag: string;
    readonly href?: string;
    readonly nodes: DemosRichInlineNode[];
  }
  const root: DemosRichInlineNode[] = [];
  const stack: StackFrame[] = [];
  const currentTarget = (): DemosRichInlineNode[] => stack.at(-1)?.nodes ?? root;

  let lastIdx = 0;
  for (const m of clean.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      const text = decodeBasicHtmlEntities(clean.slice(lastIdx, idx));
      if (text) currentTarget().push({ kind: "text", text });
    }
    lastIdx = idx + m[0].length;
    const closing = m[1] === "/";
    const tag = (m[2] ?? "").toLowerCase();
    const attrs = m[3] ?? "";

    if (!closing && tag === "br") {
      currentTarget().push({ kind: "br" });
      continue;
    }
    if (!closing && (tag === "strong" || tag === "b" || tag === "em" || tag === "i" || tag === "code" || tag === "a")) {
      const href = tag === "a" ? parseSafeHref(attrs) : undefined;
      stack.push({ tag, ...(href ? { href } : {}), nodes: [] });
      continue;
    }
    if (closing && stack.length > 0) {
      const matchIdx = stack.map((f) => f.tag).lastIndexOf(tag);
      if (matchIdx >= 0) {
        while (stack.length > matchIdx) {
          const popped = stack.pop();
          if (!popped) break;
          if (popped.tag === "strong" || popped.tag === "b") {
            currentTarget().push({ kind: "strong", children: popped.nodes });
          } else if (popped.tag === "em" || popped.tag === "i") {
            currentTarget().push({ kind: "em", children: popped.nodes });
          } else if (popped.tag === "code") {
            const codeText = popped.nodes.map((n) => (n.kind === "text" || n.kind === "code" ? n.text : "")).join("");
            currentTarget().push({ kind: "code", text: codeText });
          } else if (popped.tag === "a" && popped.href) {
            currentTarget().push({ kind: "link", href: popped.href, children: popped.nodes });
          } else {
            currentTarget().push(...popped.nodes);
          }
        }
      }
    }
  }
  if (lastIdx < clean.length) {
    const tail = decodeBasicHtmlEntities(clean.slice(lastIdx));
    if (tail) currentTarget().push({ kind: "text", text: tail });
  }
  while (stack.length > 0) {
    const popped = stack.pop();
    if (popped) currentTarget().push(...popped.nodes);
  }
  return root;
}

function sanitizeRichHtmlBlocks(rawHtml: string): readonly DemosRichBlockNode[] {
  const stripped = stripDangerousHtmlBlocks(rawHtml).trim();
  if (!stripped) return [];
  const out: DemosRichBlockNode[] = [];
  const blockRe = /<(ul|ol|p)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let lastIdx = 0;

  const pushLooseInline = (segment: string): void => {
    const trimmed = segment.trim();
    if (!trimmed) return;
    const inlines = parseRichInlineHtml(trimmed);
    if (inlines.length > 0) out.push({ kind: "paragraph", inlines });
  };

  for (const m of stripped.matchAll(blockRe)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      pushLooseInline(stripped.slice(lastIdx, idx));
    }
    lastIdx = idx + m[0].length;
    const tag = (m[1] ?? "").toLowerCase();
    const inner = m[2] ?? "";
    if (tag === "ul" || tag === "ol") {
      const items: (readonly DemosRichInlineNode[])[] = [];
      for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const parsedLi = parseRichInlineHtml((li[1] ?? "").trim());
        if (parsedLi.length > 0) items.push(parsedLi);
      }
      if (items.length > 0) {
        out.push({ kind: tag === "ol" ? "ol" : "ul", items });
      }
    } else {
      pushLooseInline(inner);
    }
  }
  if (lastIdx < stripped.length) {
    pushLooseInline(stripped.slice(lastIdx));
  }
  return out;
}

function richBlocksToPlainText(nodes: readonly DemosRichBlockNode[]): string {
  const inlineToText = (list: readonly DemosRichInlineNode[]): string =>
    list
      .map((n) => {
        if (n.kind === "text" || n.kind === "code") return n.text;
        if (n.kind === "br") return "\n";
        return inlineToText(n.children);
      })
      .join("");
  return nodes
    .map((b) => {
      if (b.kind === "paragraph") return inlineToText(b.inlines);
      return b.items.map((it, idx) => `${b.kind === "ol" ? `${idx + 1}.` : "-"} ${inlineToText(it)}`).join("\n");
    })
    .filter((s) => s.trim() !== "")
    .join("\n\n");
}

interface DemosArticlePreviewBlock {
  readonly cover?: boolean;
  readonly timeLabel?: string;
  readonly slide?: number;
  readonly id: string;
  readonly kind: "heading" | "paragraph" | "quote" | "image" | "divider";
  readonly text?: string;
  readonly marks?: ManuscriptPara["marks"];
  readonly richBlocks?: readonly DemosRichBlockNode[];
  readonly level?: 2 | 3;
  readonly cite?: string;
  readonly caption?: string;
  readonly width?: "column" | "wide";
  readonly blob?: DemosBlobItem;
}

interface DemosArticlePreview {
  readonly kind: "post_article";
  readonly transcriptSlides?: number;
  readonly title: string;
  readonly subtitle?: string;
  readonly lead: string;
  readonly blocks: readonly DemosArticlePreviewBlock[];
}

interface DemosArchivePreviewItem {
  readonly id: string;
  readonly itemKind: "link" | ArchiveTextKind;
  readonly title: string;
  readonly url?: string;
  readonly text?: string;
  readonly about?: string;
  readonly desc?: string;
  readonly tags: readonly string[];
}

export interface DemosArchivePreview {
  readonly kind: "archive_batch";
  readonly items: readonly DemosArchivePreviewItem[];
  readonly manuscript?: string;
  readonly lead?: string;
  readonly lang?: string;
}

export function archiveEntries(body: Record<string, unknown>): readonly unknown[] | undefined {
  if (!("markdown" in body)) return Array.isArray(body.items) ? body.items : undefined;
  if (
    typeof body.markdown !== "string" ||
    !body.markdown.trim() ||
    !Object.entries(body).every(([key, value]) => ["title", "lead", "lang", "markdown"].includes(key) && typeof value === "string")
  )
    return undefined;
  return [{ kind: "text", title: body.title, text: body.markdown }];
}

interface DemosNoticePreview {
  readonly kind: "bulletin_notice";
  readonly title?: string;
  readonly text: string;
  readonly pinned: boolean;
}

interface DemosReportPreview {
  readonly kind: "report";
  readonly activity?: unknown;
  readonly title: string;
  readonly text: string;
  readonly tags: readonly string[];
}

interface DemosPluginActionChoice {
  readonly id: string;
  readonly label: string;
  readonly badge?: string;
  readonly args?: Readonly<Record<string, unknown>>;
}

interface DemosPluginField {
  readonly key: string;
  readonly label: string;
  readonly control?: "text" | "textarea";
}

export interface DemosPluginActionItem {
  readonly fields?: readonly DemosPluginField[];
  readonly id: string;
  readonly app: string;
  readonly command: string;
  readonly label: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly choices?: readonly DemosPluginActionChoice[];
}

export interface DemosPluginActionsPreview {
  readonly kind: "plugin_actions";
  readonly title: string;
  readonly summary: string;
  readonly actions: readonly DemosPluginActionItem[];
}

type DemosDeliverablePreview =
  | DemosArticlePreview
  | DemosArchivePreview
  | DemosNoticePreview
  | DemosReportPreview
  | DemosPluginActionsPreview;

export function parseBodyJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed)) return parsed;
    if (Array.isArray(parsed)) return { actions: parsed };
    return undefined;
  } catch {
    return undefined;
  }
}

function normalizePreviewBlobPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("image:")) return `image:${trimmed.slice(6).trim()}`;
  return trimmed.replace(/^\/workspace\/+/, "").replace(/^(?:\.\/)+/, "");
}

function findBlobRef(raw: Record<string, unknown>, blobs: readonly DemosBlobItem[]): DemosBlobItem | undefined {
  const media = isPlainRecord(raw.media) ? raw.media : undefined;
  const cid = typeof raw.cid === "string" ? raw.cid.trim() : typeof media?.cid === "string" ? media.cid.trim() : "";
  const rawPath =
    typeof raw.src === "string" && raw.src.trim() !== ""
      ? raw.src.trim()
      : typeof raw.mediaPath === "string" && raw.mediaPath.trim() !== ""
        ? raw.mediaPath.trim()
        : typeof raw.path === "string"
          ? raw.path.trim()
          : "";
  const path = rawPath !== "" ? normalizePreviewBlobPath(rawPath) : "";
  if (cid !== "") {
    const matched = blobs.find((b) => b.cid === cid);
    if (matched) return matched;
    const mime = typeof raw.mime === "string" ? raw.mime : typeof media?.mime === "string" ? media.mime : "image/png";
    const size = typeof raw.size === "number" ? raw.size : typeof media?.size === "number" ? media.size : 0;
    const alt = typeof raw.alt === "string" ? raw.alt : typeof media?.alt === "string" ? media.alt : undefined;
    return { path: path || cid, cid, mime, size, ...(alt ? { alt } : {}) };
  }
  if (path !== "") {
    return blobs.find((b) => {
      const bNorm = normalizePreviewBlobPath(b.path);
      return bNorm === path || (!path.startsWith("image:") && bNorm.endsWith(`/${path}`));
    });
  }
  return undefined;
}

function paragraphsToBlocks(text: string): DemosArticlePreviewBlock[] {
  const out: DemosArticlePreviewBlock[] = [];
  for (const rawChunk of text.split(/\n{2,}/)) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    const id = `p-${out.length}`;
    if (chunk.startsWith("### ")) {
      out.push({ id, kind: "heading", level: 3, text: chunk.slice(4).trim() });
    } else if (chunk.startsWith("## ")) {
      out.push({ id, kind: "heading", level: 2, text: chunk.slice(3).trim() });
    } else if (chunk.startsWith("# ")) {
      out.push({ id, kind: "heading", level: 2, text: chunk.slice(2).trim() });
    } else if (chunk.startsWith("> ")) {
      out.push({ id, kind: "quote", text: chunk.replace(/^>\s?/gm, "").trim() });
    } else {
      out.push({ id, kind: "paragraph", text: chunk });
    }
  }
  return out;
}

function parseArgsObject(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainRecord(parsed)) return parsed;
    } catch {
      return {};
    }
  }
  if (isPlainRecord(raw)) return raw;
  return {};
}

function isPrivateField(key: string): boolean {
  return /(?:password|passphrase|token|secret|privatekey|apikey|accesskey|credential|authorization|cookie|seedphrase|mnemonic)$/i.test(
    key.replace(/[\s_-]/g, ""),
  );
}

export function hasPrivateValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasPrivateValue);
  return (
    typeof value === "object" &&
    value !== null &&
    Object.entries(value).some(([key, nested]) => isPrivateField(key) || hasPrivateValue(nested))
  );
}

export function normalizePersistentRoomId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const id = raw.trim();
  if (!id || id.startsWith("event:") || id.startsWith("handoff:")) return undefined;
  return id;
}

export const SIGNING_REQUEST = "pol_record_sign";

const UNSCOPED_APPROVAL_TOOLS: ReadonlySet<string> = new Set([
  "publish_city_notice",
  "publish_city_archive",
  "propose_draft",
  "personal_memory",
  "ask_owner",
  "echo_setproviderkey",
  "embassy_setkey",
  "embassy_setappkeys",
  "embassy_setprovidercredentials",
  "embassy_savecustomprovider",
]);

function isSecretApprovalKey(key: string): boolean {
  const norm = key.replace(/[\s_-]/g, "");
  return (
    isPrivateField(key) ||
    /(?:password|passphrase|token|secret|privatekey|apikey|accesskey|secretkey|providerkey|credential|authorization|cookie|seedphrase|mnemonic)s?$/i.test(
      norm,
    ) ||
    /^(?:secret|password|passphrase|credential|apikey|privatekey|seedphrase|mnemonic)/i.test(norm)
  );
}

function hasSecretApprovalField(value: unknown): boolean {
  if (hasPrivateValue(value)) return true;
  if (Array.isArray(value)) return value.some(hasSecretApprovalField);
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.app === "string" &&
    typeof value.command === "string" &&
    (requiresSecretInput(value.app, value.command) || value.app === "box-env")
  ) {
    return true;
  }
  return Object.entries(value).some(([key, nested]) => isSecretApprovalKey(key) || hasSecretApprovalField(nested));
}

export function canScopeToolApproval(tool: string, rawInput: unknown): boolean {
  const cleanTool = tool.trim();
  if (!cleanTool || UNSCOPED_APPROVAL_TOOLS.has(cleanTool)) return false;
  if (cleanTool.startsWith("box_env_") || cleanTool.startsWith("box-env")) return false;
  if (cleanTool.includes(".")) {
    const [app, cmd] = cleanTool.split(".", 2);
    if (app && cmd && (requiresSecretInput(app, cmd) || app === "box-env")) return false;
  }
  if (isSecretApprovalKey(cleanTool)) return false;
  let parsed: unknown = rawInput;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (!trimmed) parsed = {};
    else {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return false;
      }
    }
  }
  return !hasSecretApprovalField(parsed) && !(isPlainRecord(parsed) && parsed.kind === SIGNING_REQUEST);
}

export function isActionField(key: string): boolean {
  return (
    /^[a-z][a-z0-9_-]{0,63}$/i.test(key) &&
    !isPrivateField(key) &&
    !["constructor", "prototype", "limit", "cursor", "idempotencyKey", "dryRun"].includes(key)
  );
}

function parsePluginFields(raw: unknown): readonly DemosPluginField[] {
  if (!Array.isArray(raw) || raw.length > 24) return [];
  const fields: DemosPluginField[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const key = typeof item.key === "string" ? item.key : "";
    const label = typeof item.label === "string" ? item.label.trim() : "";
    const control = item.control;
    if (
      Object.keys(item).some((name) => !["key", "label", "control"].includes(name)) ||
      !isActionField(key) ||
      fields.some((field) => field.key === key) ||
      !label ||
      label.length > 80 ||
      isPrivateField(label) ||
      /[<>\p{Cc}\p{Cf}]|(?:https?:|javascript:|data:|www\.)/iu.test(label) ||
      (control !== undefined && control !== "text" && control !== "textarea")
    )
      continue;
    fields.push({ key, label, ...(control ? { control } : {}) });
  }
  return fields;
}

function parsePluginChoices(raw: unknown): readonly DemosPluginActionChoice[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosPluginActionChoice[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    if (!label) continue;
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `choice-${out.length}`;
    const badge = typeof item.badge === "string" && item.badge.trim() ? item.badge.trim() : undefined;
    const args = item.args !== undefined ? parseArgsObject(item.args) : undefined;
    out.push({
      id,
      label,
      ...(badge ? { badge } : {}),
      ...(args ? { args } : {}),
    });
  }
  return out;
}

function blobUrlOf(cid: string): string {
  return `/.well-known/rasl/${encodeURIComponent(cid)}`;
}

export function deliverableEditableText(d: DemosDeliverable): string {
  const preview = previewDeliverable(d);
  if (preview.kind === "bulletin_notice") return preview.text;
  if (preview.kind === "report") return preview.text;
  if (preview.kind === "archive_batch") {
    if (preview.manuscript) return preview.manuscript;
    return preview.items
      .map((item) => item.text ?? item.desc ?? item.about ?? "")
      .filter(Boolean)
      .join("\n\n");
  }
  if (preview.kind === "post_article") {
    return preview.blocks
      .filter((block) => block.kind !== "image" && block.kind !== "divider")
      .map((block) => {
        const text = (block.text ?? (block.richBlocks ? richBlocksToPlainText(block.richBlocks) : "")).trim();
        if (!text) return "";
        if (block.kind === "heading") return `${block.level === 3 ? "###" : "##"} ${text}`;
        if (block.kind === "quote") return `> ${text}`;
        return text;
      })
      .filter(Boolean)
      .join("\n\n");
  }
  return d.summary;
}

export function applyEditedDeliverableText(d: DemosDeliverable, editedText: string): DemosDeliverable {
  const trimmed = editedText.trim();
  const parsed = parseBodyJson(d.body);
  if (d.kind === "bulletin_notice") {
    const body = parsed
      ? JSON.stringify({ ...parsed, text: trimmed })
      : JSON.stringify({ ...(d.title.trim() ? { title: d.title.trim() } : {}), text: trimmed });
    return { ...d, summary: trimmed.slice(0, 280), body };
  }
  if (d.kind === "report") {
    const body = parsed ? JSON.stringify({ ...parsed, text: trimmed }) : JSON.stringify({ title: d.title, text: trimmed });
    return { ...d, summary: trimmed.slice(0, 280), body };
  }
  if (d.kind === "archive_batch") {
    if (parsed && "markdown" in parsed) {
      return { ...d, body: JSON.stringify({ ...parsed, markdown: trimmed }) };
    }
    if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0 && isPlainRecord(parsed.items[0])) {
      const first = { ...parsed.items[0], text: trimmed };
      return { ...d, body: JSON.stringify({ ...parsed, items: [first, ...parsed.items.slice(1)] }) };
    }
    return { ...d, body: JSON.stringify({ title: d.title, markdown: trimmed }) };
  }
  if (d.kind === "post_article") {
    const imageBlocks = Array.isArray(parsed?.blocks) ? parsed.blocks.filter((item) => isPlainRecord(item) && item.kind === "image") : [];
    const textBlocks = paragraphsToBlocks(trimmed).map((block) => ({
      kind: block.kind,
      ...(block.level ? { level: block.level } : {}),
      ...(block.text ? { text: block.text } : {}),
    }));
    const { text: _text, html: _html, markdown: _markdown, ...baseParsed } = parsed ?? { title: d.title };
    const body = JSON.stringify({
      ...baseParsed,
      lead: "",
      blocks: [...imageBlocks, ...textBlocks],
    });
    return { ...d, summary: trimmed.slice(0, 280), body };
  }
  return d;
}

export function deliverableToCleanArticleText(d: DemosDeliverable): string {
  const preview = previewDeliverable(d);
  if (preview.kind === "post_article") {
    const parts: string[] = [];
    if (preview.title.trim()) parts.push(preview.title.trim());
    if (preview.subtitle) parts.push(preview.subtitle);
    if (preview.lead.trim()) parts.push(preview.lead.trim());
    for (const block of preview.blocks) {
      if (block.kind === "image" || block.kind === "divider") continue;
      const blockText = (block.text ?? (block.richBlocks ? richBlocksToPlainText(block.richBlocks) : "")).trim();
      if (!blockText) continue;
      if (block.timeLabel && !blockText.startsWith(`[${block.timeLabel}]`)) parts.push(`[${block.timeLabel}]`);
      if (block.kind === "heading") {
        parts.push(`${block.level === 3 ? "###" : "##"} ${blockText}`);
      } else if (block.kind === "quote") {
        const cleanedQuote = blockText.replace(/^[“"]+|[”"]+$/g, "").trim();
        parts.push(`“${cleanedQuote}”${block.cite ? `\n— ${block.cite}` : ""}`);
      } else {
        parts.push(blockText);
      }
    }
    return parts.join("\n\n");
  }
  if (preview.kind === "bulletin_notice") {
    return [preview.title, preview.text].filter(Boolean).join("\n\n");
  }
  if (preview.kind === "archive_batch") {
    if (preview.manuscript) return [d.title, preview.manuscript].join("\n\n");
    return [d.title, ...preview.items.map((it) => [it.title, it.text ?? it.desc ?? it.about ?? ""].filter(Boolean).join("\n"))]
      .filter(Boolean)
      .join("\n\n");
  }
  if (preview.kind === "plugin_actions") {
    return [preview.title, preview.summary].filter(Boolean).join("\n\n");
  }
  return [preview.title, preview.text].filter(Boolean).join("\n\n");
}

export interface PostArticleMeta {
  readonly lang?: string;
  readonly workKind?: "recap" | "article";
  readonly eventRef?: string;
  readonly speakers?: readonly string[];
  readonly recap?: RecapSource;
}

export function postArticleMetaOf(d: Pick<DemosDeliverable, "kind" | "body">): PostArticleMeta {
  if (d.kind !== "post_article") return {};
  const parsed = parseBodyJson(d.body);
  const embeddedRecap = recapSource(d.body);
  const lang = typeof parsed?.lang === "string" && parsed.lang.length <= 35 ? normalizeArticleLang(parsed.lang) : undefined;
  const explicitWorkKind = parsed?.workKind === "recap" || parsed?.workKind === "article" ? parsed.workKind : undefined;
  const workKind = explicitWorkKind ?? (embeddedRecap ? "recap" : undefined);
  const rawEventRef =
    typeof parsed?.eventRef === "string" && parsed.eventRef.trim()
      ? parsed.eventRef.trim()
      : typeof parsed?.event === "string" && parsed.event.trim()
        ? parsed.event.trim()
        : undefined;
  const eventRef = rawEventRef ?? (workKind !== "article" ? embeddedRecap?.event : undefined);
  const speakers =
    typeof parsed?.speaker === "string" && parsed.speaker.trim()
      ? [parsed.speaker.trim().slice(0, 160)]
      : Array.isArray(parsed?.speakers)
        ? parsed.speakers
            .filter((s): s is string => typeof s === "string" && s.trim() !== "")
            .map((s) => s.trim().slice(0, 160))
            .slice(0, 12)
        : undefined;
  return {
    ...(workKind ? { workKind } : {}),
    ...(lang ? { lang } : {}),
    ...(eventRef ? { eventRef } : {}),
    ...(speakers && speakers.length > 0 ? { speakers } : {}),
    ...(embeddedRecap && workKind !== "article" ? { recap: embeddedRecap } : {}),
  };
}

export function normalizeDeliverableWork(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw
    .trim()
    .replace(/^work:/i, "")
    .toLowerCase();
  const slug = trimmed
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "");
  if (slug.length < 2) return undefined;
  return slug.slice(0, 80);
}

export function deliverableWorkOf(d: Pick<DemosDeliverable, "kind" | "body">): string | undefined {
  if (d.kind !== "post_article") return undefined;
  const parsed = parseBodyJson(d.body);
  if (!parsed || parsed.edition === "manuscript" || parsed.verbatim === true) return undefined;
  return normalizeDeliverableWork(parsed.work);
}

export function deliverableLangOf(d: Pick<DemosDeliverable, "kind" | "body">): string {
  const data = parseBodyJson(d.body);
  const blocks = Array.isArray(data?.blocks)
    ? data.blocks.flatMap((b) => {
        if (!b || typeof b !== "object" || !("kind" in b) || typeof b.kind !== "string") return [];
        const text = "text" in b && typeof b.text === "string" ? b.text : undefined;
        return [{ kind: b.kind, ...(text !== undefined ? { text } : {}) }];
      })
    : [];
  const lead = typeof data?.lead === "string" ? data.lead : undefined;
  const explicitLang = typeof data?.lang === "string" && data.lang.trim() ? data.lang.trim() : undefined;
  return translationLang(detectArticleLang(blocks, lead, explicitLang));
}

export function workEditionsOf(
  deliverables: readonly DemosDeliverable[],
  selected: DemosDeliverable,
  override?: { readonly id: string; readonly deliverable: DemosDeliverable },
): readonly DemosDeliverable[] {
  const effectiveSelected = override && selected.id === override.id ? override.deliverable : selected;
  const work = deliverableWorkOf(effectiveSelected);
  if (!work) return [];
  const langOrder: string[] = [];
  const latestByLang = new Map<string, { readonly item: DemosDeliverable; readonly index: number }>();

  for (const [index, raw] of deliverables.entries()) {
    const item = override && raw.id === override.id ? override.deliverable : raw;
    if (deliverableWorkOf(item) !== work) continue;
    const lang = deliverableLangOf(item);
    const prev = latestByLang.get(lang);
    if (!prev) {
      langOrder.push(lang);
      latestByLang.set(lang, { item, index });
    } else if (item.createdAt >= prev.item.createdAt) {
      latestByLang.set(lang, { item, index });
    }
  }

  const selectedLang = deliverableLangOf(effectiveSelected);
  const existing = latestByLang.get(selectedLang);
  if (!existing) {
    langOrder.push(selectedLang);
    latestByLang.set(selectedLang, { item: effectiveSelected, index: -1 });
  } else if (existing.item.id !== effectiveSelected.id) {
    latestByLang.set(selectedLang, { item: effectiveSelected, index: existing.index });
  }

  return langOrder.flatMap((lang) => {
    const entry = latestByLang.get(lang);
    return entry ? [entry.item] : [];
  });
}

export function selectCanvasDeliverables(
  task: Pick<DemosTaskDetail, "deliverables" | "entries">,
  selected: DemosDeliverable,
): readonly DemosDeliverable[] {
  if (task.deliverables.length <= 1) return task.deliverables;
  const sameWork = workEditionsOf(task.deliverables, selected);
  if (sameWork.length > 1) return sameWork;
  const entries = task.entries ?? [];
  let userTurns = 0;
  const groups: Set<string>[] = [new Set()];
  const addDeliverableRef = (group: Set<string> | undefined, rawId: string) => {
    if (!group || !rawId) return;
    group.add(rawId);
    const prefix = `${rawId}:`;
    for (const d of task.deliverables) {
      if (d.id.startsWith(prefix)) group.add(d.id);
    }
  };
  for (const entry of entries) {
    if (entry.kind === "user" && entry.mode !== "steer") {
      userTurns += 1;
      if (userTurns > 1) groups.push(new Set());
      continue;
    }
    if (entry.kind === "deliverable" && entry.data) {
      const parsed = parseBodyJson(entry.data);
      const ids = Array.isArray(parsed?.ids) ? parsed.ids : typeof parsed?.id === "string" ? [parsed.id] : [];
      for (const id of ids) if (typeof id === "string") addDeliverableRef(groups[groups.length - 1], id);
    } else if (entry.kind === "assistant" && entry.data) {
      const parsed = parseBodyJson(entry.data);
      if (Array.isArray(parsed?.artifacts)) {
        for (const id of parsed.artifacts) if (typeof id === "string") addDeliverableRef(groups[groups.length - 1], id);
      }
    }
  }
  if (userTurns <= 1) return task.deliverables;
  const matchedGroup = groups.find((g) => g.has(selected.id));
  if (!matchedGroup) return [selected];
  const scoped = task.deliverables.filter((d) => matchedGroup.has(d.id));
  return scoped.length > 0 ? scoped : [selected];
}

export function isRecapPostArticle(d: Pick<DemosDeliverable, "kind" | "body">, hasRoutineRecap = false): boolean {
  if (d.kind !== "post_article") return false;
  const parsed = parseBodyJson(d.body);
  if (parsed?.edition === "manuscript" || parsed?.verbatim === true) return false;
  const meta = postArticleMetaOf(d);
  if (meta.workKind === "recap") return true;
  if (meta.workKind === "article") return false;
  return hasRoutineRecap;
}

export function deliverableToMarkdown(
  d: DemosDeliverable,
  opts?: {
    readonly frontmatter?: boolean;
    readonly hasRoutineRecap?: boolean;
    readonly defaultEventRef?: string;
  },
): string {
  const preview = previewDeliverable(d);
  if (preview.kind === "post_article") {
    const isRecap = isRecapPostArticle(d, opts?.hasRoutineRecap === true);
    const meta = postArticleMetaOf(d);
    const parts: string[] = [];
    const frontmatter = opts?.frontmatter && (isRecap || Boolean(meta.eventRef || meta.speakers?.length || preview.subtitle));
    if (frontmatter) {
      const fmLines = [`workKind: ${isRecap ? "recap" : "article"}`];
      const eventRef = meta.eventRef ?? (isRecap ? opts.defaultEventRef : undefined);
      if (eventRef) fmLines.push(`eventRef: ${JSON.stringify(eventRef)}`);
      if (meta.lang) fmLines.push(`lang: ${JSON.stringify(meta.lang)}`);
      if (preview.subtitle) fmLines.push(`subtitle: ${JSON.stringify(preview.subtitle)}`);
      if (meta.speakers?.length) fmLines.push(`speakers: ${JSON.stringify(meta.speakers)}`);
      parts.push(`---\n${fmLines.join("\n")}\n---`);
    }
    parts.push(`# ${preview.title}`);
    if (!frontmatter && preview.subtitle) parts.push(preview.subtitle);
    if (preview.lead) parts.push(preview.lead);
    for (const block of preview.blocks) {
      if (block.timeLabel && block.kind !== "image" && !block.text?.startsWith(`[${block.timeLabel}]`)) parts.push(`[${block.timeLabel}]`);
      if (block.kind === "divider") {
        parts.push("---");
      } else if (block.kind === "heading" && block.text) {
        parts.push(`${block.level === 3 ? "###" : "##"} ${block.text}`);
      } else if (block.kind === "quote" && block.text) {
        parts.push(`> ${block.text}${block.cite ? `\n> — ${block.cite}` : ""}`);
      } else if (block.kind === "image" && block.blob) {
        const isRoomPhoto = isRecap && !block.slide && !block.caption;
        const label = isRoomPhoto ? "" : (block.caption ?? block.blob.alt ?? preview.title);
        parts.push(`![${label}](${blobUrlOf(block.blob.cid)})`);
      } else if (block.text) {
        parts.push(block.marks ? manuscriptInlineMarkdown({ text: block.text, marks: block.marks }) : block.text);
      }
    }
    return parts.join("\n\n");
  }
  if (preview.kind === "archive_batch") {
    if (preview.manuscript) return preview.manuscript;
    return [
      `# ${d.title}`,
      ...preview.items.map((it) => {
        const header = it.url ? `- [${it.title}](${it.url})` : `- **${it.title}**`;
        const body = it.text ?? it.desc ?? it.about ?? "";
        return body ? `${header}\n  ${body}` : header;
      }),
    ].join("\n\n");
  }
  if (preview.kind === "bulletin_notice") {
    return [preview.title ? `# ${preview.title}` : "", preview.text].filter(Boolean).join("\n\n");
  }
  if (preview.kind === "plugin_actions") {
    return [`# ${preview.title}`, preview.summary, ...preview.actions.map((a) => `- \`${a.app}.${a.command}\`: ${a.label}`)]
      .filter(Boolean)
      .join("\n\n");
  }
  return [`# ${preview.title}`, preview.text].filter(Boolean).join("\n\n");
}

export function previewDeliverable(d: DemosDeliverable): DemosDeliverablePreview {
  const parsed = parseBodyJson(d.body);

  if (d.kind === "plugin_actions") {
    const rawList = Array.isArray(parsed?.actions)
      ? parsed.actions
      : Array.isArray(parsed?.items)
        ? parsed.items
        : parsed && (typeof parsed.app === "string" || typeof parsed.tool === "string" || typeof parsed.name === "string")
          ? [parsed]
          : [];
    const actions: DemosPluginActionItem[] = [];
    for (const item of rawList) {
      if (!isPlainRecord(item)) continue;
      let app = typeof item.app === "string" ? item.app.trim() : "";
      let command = typeof item.command === "string" ? item.command.trim() : "";
      const compound = typeof item.tool === "string" ? item.tool.trim() : typeof item.name === "string" ? item.name.trim() : "";
      if ((!app || !command) && compound.includes(".")) {
        const dot = compound.indexOf(".");
        app = app || compound.slice(0, dot).trim();
        command = command || compound.slice(dot + 1).trim();
      }
      if (!app || !command) continue;
      const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `${d.id}-act-${actions.length}`;
      const label =
        typeof item.label === "string" && item.label.trim()
          ? item.label.trim()
          : typeof item.title === "string" && item.title.trim()
            ? item.title.trim()
            : `${app}.${command}`;
      const args = parseArgsObject(item.args ?? item.arguments ?? item.input);
      const choices = parsePluginChoices(item.choices);
      const fields = parsePluginFields(item.fields);
      actions.push({
        id,
        app,
        command,
        label,
        args,
        ...(choices.length > 0 ? { choices } : {}),
        ...(fields.length ? { fields } : {}),
      });
    }
    return {
      kind: "plugin_actions",
      title: (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 200),
      summary: (typeof parsed?.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : d.summary).slice(0, 400),
      actions,
    };
  }

  if (d.kind === "post_article") {
    const title = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 300);
    const transcriptSlides =
      parsed?.edition === "manuscript" &&
      parsed.verbatim === true &&
      typeof parsed.slideCount === "number" &&
      Number.isSafeInteger(parsed.slideCount) &&
      parsed.slideCount > 0
        ? parsed.slideCount
        : undefined;
    const isRecapBody = parsed?.workKind === "recap" || Boolean(recapSource(d.body));
    const summary = transcriptSlides || isRecapBody || d.summary.trim() === title.trim() ? "" : d.summary;
    const explicitLead = typeof parsed?.lead === "string" ? parsed.lead.trim() : "";
    const usedSummaryAsLead = !explicitLead && Boolean(summary.trim());
    const subtitle = manuscriptSubtitle(parsed?.subtitle, title, explicitLead);
    const lead = (explicitLead || (summary.trim() === subtitle ? "" : summary)).slice(0, 2000);
    const blocks: DemosArticlePreviewBlock[] = [];
    const usedCids = new Set<string>();

    if (Array.isArray(parsed?.blocks)) {
      for (const item of parsed.blocks) {
        if (!isPlainRecord(item)) continue;
        const kind = item.kind;
        const timeLabel =
          typeof item.timeLabel === "string" && /^\d{1,4}:\d\d(?::\d\d)?$/.test(item.timeLabel) ? item.timeLabel : undefined;
        if (kind === "divider") {
          blocks.push({ id: `${d.id}-b-${blocks.length}`, kind: "divider" });
          continue;
        }
        if (kind === "image") {
          const blob = findBlobRef(item, d.blobs ?? []);
          if (!blob) continue;
          const slide = typeof item.slide === "number" && Number.isSafeInteger(item.slide) && item.slide > 0 ? item.slide : undefined;
          const alt = typeof item.alt === "string" ? item.alt.trim().slice(0, 1000) : "";
          const isRoomPhoto = isRecapBody && !slide;
          const caption = isRoomPhoto
            ? undefined
            : typeof item.caption === "string" && item.caption.trim()
              ? item.caption.trim()
              : isRecapBody
                ? undefined
                : blob.alt;
          const width = item.width === "wide" ? "wide" : "column";
          usedCids.add(blob.cid);
          blocks.push({
            id: `${d.id}-b-${blocks.length}`,
            kind: "image",
            width,
            ...(slide ? { slide } : {}),
            ...(typeof item.cover === "boolean" ? { cover: item.cover } : {}),
            ...(timeLabel ? { timeLabel } : {}),
            ...(caption ? { caption } : {}),
            blob: alt ? { ...blob, alt } : blob,
          });
          continue;
        }
        if (kind === "heading" || kind === "paragraph" || kind === "quote") {
          const rawText = typeof item.text === "string" ? item.text : "";
          const marks = kind === "paragraph" && isRecapBold(rawText, item.marks) ? item.marks : undefined;
          const explicitText = marks ? rawText : rawText.trim();
          const rawHtml = recapBoldHtml(rawText, marks) ?? (typeof item.html === "string" ? item.html.trim() : undefined);
          const richBlocks = rawHtml ? sanitizeRichHtmlBlocks(rawHtml) : undefined;
          const text = explicitText || (richBlocks && richBlocks.length > 0 ? richBlocksToPlainText(richBlocks) : "");
          if (!text && (!richBlocks || richBlocks.length === 0)) continue;
          const level = item.level === 3 ? 3 : 2;
          const cite = typeof item.cite === "string" && item.cite.trim() ? item.cite.trim() : undefined;
          blocks.push({
            id: `${d.id}-b-${blocks.length}`,
            kind,
            ...(text ? { text } : {}),
            ...(marks ? { marks } : {}),
            ...(richBlocks && richBlocks.length > 0 ? { richBlocks } : {}),
            ...(kind === "heading" ? { level } : {}),
            ...(kind === "quote" && cite ? { cite } : {}),
            ...(typeof item.slide === "number" && Number.isSafeInteger(item.slide) && item.slide > 0 ? { slide: item.slide } : {}),
            ...(kind !== "heading" && timeLabel ? { timeLabel } : {}),
          });
        }
      }
    } else if (typeof parsed?.html === "string" && parsed.html.trim()) {
      const richBlocks = sanitizeRichHtmlBlocks(parsed.html);
      const plain = richBlocksToPlainText(richBlocks);
      if (richBlocks.length > 0) {
        blocks.push({
          id: `${d.id}-b-0`,
          kind: "paragraph",
          text: plain,
          richBlocks,
        });
      }
    } else if (typeof parsed?.text === "string" && parsed.text.trim()) {
      blocks.push(...paragraphsToBlocks(parsed.text));
    } else if (d.body.trim() && !parsed) {
      blocks.push(...paragraphsToBlocks(d.body));
    }

    if (!Array.isArray(parsed?.blocks)) {
      for (const blob of d.blobs ?? []) {
        if (!usedCids.has(blob.cid) && blob.mime.startsWith("image/")) {
          blocks.push({
            id: `${d.id}-b-${blocks.length}`,
            kind: "image",
            width: "column",
            blob,
            ...(blob.alt ? { caption: blob.alt } : {}),
          });
        }
      }
    }

    if (!isRecapBody && blocks.length === 0 && !usedSummaryAsLead && d.summary.trim()) {
      blocks.push({ id: `${d.id}-b-0`, kind: "paragraph", text: d.summary.trim() });
    }

    let finalLead = lead;
    const firstBlock = blocks[0];
    if (
      !isRecapBody &&
      finalLead.trim() !== "" &&
      firstBlock?.kind === "paragraph" &&
      firstBlock.text !== undefined &&
      firstBlock.text.trim() !== "" &&
      firstBlock.text.trim().replace(/\s+/gu, " ") === finalLead.trim().replace(/\s+/gu, " ")
    ) {
      if (blocks.length === 1 || !explicitLead) {
        finalLead = "";
      } else if (!firstBlock.marks && !firstBlock.timeLabel) {
        blocks.shift();
      }
    }

    return {
      kind: "post_article",
      title,
      ...(subtitle && subtitle !== finalLead ? { subtitle } : {}),
      lead: finalLead,
      blocks,
      ...(transcriptSlides ? { transcriptSlides } : {}),
    };
  }

  if (d.kind === "archive_batch") {
    const items: DemosArchivePreviewItem[] = [];
    const rawItems = parsed ? (archiveEntries(parsed) ?? [parsed]) : [];
    for (const entry of rawItems) {
      if (!isPlainRecord(entry)) continue;
      const url = typeof entry.url === "string" && /^https?:\/\//i.test(entry.url.trim()) ? entry.url.trim() : undefined;
      const itemKind =
        typeof entry.kind === "string" && isArchiveText(entry.kind)
          ? entry.kind
          : entry.kind === "link" || url !== undefined
            ? "link"
            : "text";
      const title = (typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : d.title).slice(0, 120);
      const text = typeof entry.text === "string" && entry.text.trim() ? entry.text : undefined;
      const about = typeof entry.about === "string" && entry.about.trim() ? entry.about.trim() : undefined;
      const desc = typeof entry.desc === "string" && entry.desc.trim() ? entry.desc.trim() : undefined;
      const tags = Array.isArray(entry.tags)
        ? entry.tags
            .filter((t): t is string => typeof t === "string" && t.trim() !== "")
            .map((t) => t.trim().slice(0, 40))
            .slice(0, 12)
        : [];
      items.push({
        id: `${d.id}-item-${items.length}`,
        itemKind,
        title,
        ...(url ? { url } : {}),
        ...(text ? { text } : {}),
        ...(about ? { about } : {}),
        ...(desc ? { desc } : {}),
        tags,
      });
    }
    if (items.length === 0) {
      items.push({
        id: `${d.id}-item-0`,
        itemKind: "text",
        title: d.title.slice(0, 120) || "Untitled Text",
        text: d.body.trim() ? d.body : d.summary,
        tags: [],
      });
    }
    const only = items.length === 1 ? items[0] : undefined;
    return {
      kind: "archive_batch",
      items,
      ...(only?.itemKind === "text" && only.text && !only.url && only.title === d.title.slice(0, 120) ? { manuscript: only.text } : {}),
      ...(typeof parsed?.lead === "string" ? { lead: parsed.lead } : {}),
      ...(typeof parsed?.lang === "string" ? { lang: parsed.lang } : {}),
    };
  }

  if (d.kind === "bulletin_notice") {
    const rawTitle = typeof parsed?.title === "string" ? parsed.title.trim() : d.title.trim();
    const text = (
      typeof parsed?.text === "string" && parsed.text.trim()
        ? parsed.text.trim()
        : !parsed && d.body.trim()
          ? d.body.trim()
          : d.summary.trim()
    ).slice(0, 4000);
    const pinned = parsed?.pinned === true;
    return {
      kind: "bulletin_notice",
      ...(rawTitle ? { title: rawTitle.slice(0, 80) } : {}),
      text: text || rawTitle || "Notice",
      pinned,
    };
  }

  const reportTitle = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 120);
  const reportText =
    typeof parsed?.text === "string" && parsed.text.trim()
      ? parsed.text.trim()
      : typeof parsed?.markdown === "string" && parsed.markdown.trim()
        ? parsed.markdown.trim()
        : !parsed && d.body.trim()
          ? d.body.trim()
          : parsed?.garden === true || parsed?.activity
            ? d.summary.trim()
            : "";
  const reportTags = Array.isArray(parsed?.tags)
    ? parsed.tags
        .filter((t): t is string => typeof t === "string" && t.trim() !== "")
        .map((t) => t.trim().slice(0, 40))
        .slice(0, 12)
    : [];
  return {
    kind: "report",
    title: reportTitle || "Report",
    text: reportText,
    tags: reportTags,
    ...(parsed?.activity ? { activity: parsed.activity } : {}),
  };
}

export function extractStoppedReason(events: readonly DemosEventItem[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev?.kind !== "stopped") continue;
    try {
      const parsed: unknown = JSON.parse(ev.data);
      if (isPlainRecord(parsed) && typeof parsed.reason === "string" && parsed.reason.trim() !== "") {
        return parsed.reason.trim();
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function extractErrorEventText(events: readonly DemosEventItem[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev?.kind !== "error") continue;
    try {
      const parsed: unknown = JSON.parse(ev.data);
      if (!isPlainRecord(parsed)) continue;
      if (typeof parsed.error === "string" && parsed.error.trim() !== "") {
        return parsed.error.trim();
      }
      if (typeof parsed.message === "string" && parsed.message.trim() !== "") {
        return parsed.message.trim();
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface DemosSnapshot {
  readonly residents?: readonly string[];
  readonly syncingHistory?: boolean;
  readonly activeChatLoading?: boolean;
  readonly ready: boolean;
  readonly mode: DemosMode;
  readonly readiness?: ServiceReadinessState;
  readonly workflowReadiness?: ServiceReadinessState;
  readonly pendingSubmissions?: readonly DemosPendingSubmission[];
  readonly connection: "absent" | "checking" | "offline" | "setup" | "ready";
  readonly busy: boolean;
  readonly webEnabled: boolean;
  readonly me: string;
  readonly city: string | null;
  readonly cityClosed: boolean;
  readonly canManageCity: boolean;
  readonly canUseAssistant?: boolean;
  readonly waitingForWorkflow?: boolean;
  readonly scope: DemosScope;
  readonly activeBot: DemosBot;
  readonly bots: readonly DemosBot[];
  readonly deletedBots: readonly DemosBot[];
  readonly managedBotIds: readonly string[];
  readonly botStatuses: Readonly<Record<string, DemosBotStatus>>;
  readonly memories: readonly DemosMemoryItem[];
  readonly sharedMemories?: readonly DemosMemoryItem[];
  readonly routines: readonly DemosRoutineItem[];
  readonly imChannels?: readonly DemosImChannel[];
  readonly managedTelegramBotUsername?: string;
  readonly maxAttachmentBytes?: number;
  readonly maxAttachmentChunkBytes?: number;
  readonly maxAttachmentHttpStreamBytes?: number;
  readonly maxAttachmentInlineBytes?: number;
  readonly maxAttachments?: number;
  readonly plugins: readonly AppCommandSummary[];
  readonly disabledPlugins: readonly string[];
  readonly pinnedBots: readonly string[];
  readonly hiddenBots: readonly string[];
  readonly unreadBots: readonly string[];
  readonly botOrder: readonly string[];
  readonly mainBot?: string;
  readonly botGroups?: Readonly<Record<string, string>>;
  readonly libraryTasks: readonly DemosTaskDetail[];
  readonly starredItems: readonly string[];
  readonly eventReminders?: EventReminderSettings;
  readonly tasks: readonly DemosTaskSummary[];
  readonly receipts: readonly DemosReceipt[];
  readonly active?: DemosTaskDetail;
  readonly error?: string;
}

export interface DemosLocalStore {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
}

export type CachedJobMeta = Omit<
  DemosTaskDetail,
  | "events"
  | "entries"
  | "live"
  | "queued"
  | "draftText"
  | "timing"
  | "accessError"
  | "eventsTruncated"
  | "summaryOnly"
  | "beforeEntryId"
  | "revision"
> & { readonly cityDid: string };

export interface TurnCachePort {
  loadJobs(cityDid: string): Promise<readonly CachedJobMeta[]>;
  loadLatestEntries(cityDid: string, job: string, conversationId: number | undefined, limit: number): Promise<readonly DemosTurnEntry[]>;
  appendEntries(cityDid: string, job: string, conversationId: number | undefined, entries: readonly DemosTurnEntry[]): Promise<void>;
  putJob(meta: CachedJobMeta): Promise<void>;
  deleteJob(cityDid: string, job: string): Promise<void>;
  clearAccount?(account?: string): Promise<void>;
}

export interface DemosModel extends Model {
  readonly cards?: import("./interaction-loop.ts").CardBridge;
  readonly watchAgent?: (job: string, emit: (event: import("./agent-events.ts").ClientEvent) => void) => () => void;
  readonly wake: () => void;
  readonly loadEarlier?: (job: string) => Promise<boolean>;
  readonly prefetchBot?: (botId: string) => void;
  readonly setInitialBotHint?: (botId: string | undefined) => void;
  readonly registerLocalStore?: (store: DemosLocalStore) => () => void;
  readonly registerTurnCache?: (cache: TurnCachePort) => () => void;
  readonly registerSlideRenderer?: (open: SlideSource["open"]) => () => void;
  readonly readDeck?: (job: string, deliverableId: string, cid: string) => Promise<Uint8Array | undefined>;
  readonly retrySubmission?: (
    requestId: string,
    uiLang?: string,
  ) => Promise<ActionOutcome<{ readonly requestId: string; readonly job: string; readonly state: string }>>;
  readonly dismissSubmission?: (requestId: string) => Promise<ActionOutcome<{ readonly dismissed: boolean }>>;
  readonly uploadAttachment?: (input: UploadAttachmentInput) => Promise<ActionOutcome<UploadAttachmentResult>>;
  readonly sources: {
    readonly state: Source<DemosSnapshot>;
    readonly live: Source<ReadonlyMap<string, LiveTurnSnapshot>>;
    readonly searchStatus: Source<{ readonly revision: number; readonly syncing: boolean }>;
    readonly calendar: Source<readonly CalendarEntry[] | null>;
  };
  readonly commands: DemosCommands;
}

declare module "cordis" {
  interface Context {
    "model.demos": DemosModel;
  }
}
