import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import { TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import {
  ARCHIVE_TEXT_KINDS,
  ARCHIVE_TEXT_LIMIT,
  detectArticleLang,
  Materials,
  normalizeArticleLang,
  RECAP_SUBTITLE_MAX,
  type RecapSource,
  readTranscript,
  recapSource,
  reportActivity,
  requiresSecretInput,
  type TranscriptSeg,
  transcriptBytes,
} from "@pol/app-kit";
import { type Live, readLive } from "@pol/boot/config";
import type { AgentDeliverableKind, AgentRoleId } from "@pol/contract/svc/agent";
import type { Storage } from "@pol/host";
import {
  type AiBilling,
  asArray,
  asObject,
  type CityServiceHub,
  drawCityImage,
  type GeneratedImage,
  IMAGE_ASPECTS,
  type ImageRequest,
  type PublicWebPage,
  type PublicWebSearchResponse,
  type ReadPublicWebPageOptions,
  readPublicWebPage,
  runPricedRequest,
  type SearchPublicWebOptions,
  SvcFailure,
  searchPublicWeb,
  type Who,
} from "@pol/svc-kit";
import { Cid, decode, RAW, resolvePath } from "@pol/zu";
import { displayBotWorkspacePath, resolveBotWorkspacePath, WorkspacePathError } from "rakazo-computer";
import { clampUserProgressMessage, isProgressMessageTruncated } from "rakazo-context/reply";
import { personalMemoryTool } from "./chat-memory.ts";
import type { CityRecordSigner } from "./city-pass.ts";
import { cityPublications, publicationTools } from "./city-publication.ts";
import {
  HostAttachmentStore,
  type HostModelCallInput,
  type HostModelCallOutput,
  parseTextTranscriptToFile,
  type TranscribeAudioFn,
  transcribeHostAudio,
} from "./deck-audio.ts";
import {
  DELIVERABLE_IMAGES_MAX,
  detectDeliverableImageMime,
  extractCorrectionBlocks,
  parseDeliverableImageSources,
  prepareArticleImages,
} from "./deliverable-images.ts";
import { completeGardenDelivery, type GardenTurn, gardenDesign, reviewGarden, saveDeliveredViews } from "./garden-direction.ts";
import { requiresPublicProjection } from "./host-reads.ts";
import { AgentInterruption } from "./interruption.ts";
import { mailTool } from "./mail.ts";
import type { TeamWorkspaceScope } from "./pi-env.ts";
import type { PolApprovalDecision } from "./pi-extensions.ts";
import { type AgentToolAccess, PluginAgentTool } from "./plugin-tools.ts";
import { clipTranscript, cutRecapAudio, recapWindow } from "./recap-audio.ts";
import { checkSlide, type RecapDeck, recapWorkspace } from "./recap-deck.ts";
import {
  bindRecapEdition,
  pressParagraph,
  recapAlt,
  recapCaptions,
  recapSession,
  recapSpeakers,
  recapSubtitle,
  recordingFile,
} from "./recap-delivery.ts";
import { usableRecapSpeech } from "./recap-quality.ts";
import { reviewRecap } from "./recap-review.ts";
import {
  eventMaterials,
  mergeTranscriptSegs,
  type PrepareArticle,
  pendingMaterials,
  type RecapWait,
  recapStillPublic,
} from "./recap-sources.ts";
import { articleRequest, personalArticle } from "./recap-tracks.ts";
import { canReadRecordScope, classifyStoredRecordScope, putStorageAgentBlob, readHostBlob, readStoredBlob } from "./record-scope.ts";
import { requirePersonalBotOwner } from "./roles.ts";
import { isRoutineEventType, parseRoutineSchedule, ROUTINE_EVENT_TYPES, validateRoutineTimezone } from "./routine-schedule.ts";
import type { SandboxBackend } from "./sandbox.ts";
import { createSandboxReads } from "./sandbox-mcp.ts";
import type { AgentEventRow, AgentStore, DeliverableBlobItem, DeliverableItem, PlanStepItem, PlanStepStatus } from "./store.ts";
import type { PersonalAssistant } from "./turn-context.ts";

export const CITY_PUBLISH_TOOLS: ReadonlySet<string> = new Set(cityPublications.keys());
export function checkPublication(events: readonly AgentEventRow[]): { ok: true } | { ok: false; reason: string } {
  const declined = new Set<string>();
  let unconfirmed: string | undefined;
  for (const event of events) {
    if (event.kind !== "approval_res" && event.kind !== "tool_result") continue;
    const data = asObject(JSON.parse(event.data));
    if (typeof data?.tool !== "string" || !CITY_PUBLISH_TOOLS.has(data.tool)) continue;
    if (event.kind === "approval_res") {
      if (data.allow === false && typeof data.callId === "string") declined.add(data.callId);
    } else if (data.published === true || asObject(data.result)?.published === true) {
      unconfirmed = undefined;
      break;
    } else unconfirmed = typeof data.callId === "string" ? data.callId : "";
  }
  if (unconfirmed !== undefined) {
    return {
      ok: false,
      reason: declined.has(unconfirmed)
        ? "Publication declined."
        : "Publication was not confirmed. Check the destination before trying again.",
    };
  }
  return { ok: true };
}

export type PublicationType = "notice/post" | "arc/item";

export interface PublicationAuthority {
  readonly kind: "foreground" | "routine" | "approved";
  readonly callId: string;
  readonly approver?: string;
  readonly targetKey?: string;
  readonly priorCid?: string | null;
  readonly stale?: boolean;
}

export function approvalContext(callId: string, foreground: boolean, approvedDecision: PolApprovalDecision | undefined) {
  const publication = approvedDecision
    ? {
        kind: "approved" as const,
        callId,
        ...(approvedDecision.approver ? { approver: approvedDecision.approver } : {}),
        ...(approvedDecision.targetKey ? { targetKey: approvedDecision.targetKey } : {}),
        ...(approvedDecision.priorCid !== undefined ? { priorCid: approvedDecision.priorCid || null } : {}),
        ...(approvedDecision.stale ? { stale: true } : {}),
      }
    : foreground
      ? { kind: "foreground" as const, callId }
      : { kind: "routine" as const, callId };
  return { publication };
}

const DRAFT_KINDS = ["post_article", "archive_batch", "bulletin_notice", "report"] as const satisfies readonly AgentDeliverableKind[];

function draftLanguage(body: Record<string, unknown>, blocks: readonly unknown[]) {
  return detectArticleLang(
    blocks.map((rawBlock) => {
      const b = asObject(rawBlock);
      return { kind: String(b?.kind ?? ""), ...(typeof b?.text === "string" ? { text: b.text } : {}) };
    }),
    typeof body.lead === "string" ? body.lead : undefined,
    typeof body.lang === "string" ? body.lang : undefined,
  );
}

function draftKind(value: unknown) {
  return DRAFT_KINDS.find((kind) => kind === value);
}

function archiveDraftBody(value: unknown, title: string) {
  const body = asObject(value);
  if (!body || body.blocks !== undefined || (body.items !== undefined && (body.markdown !== undefined || body.text !== undefined))) {
    throw new Error("For archive_batch, use body.items or a single body.markdown. Use post_article for illustrated blocks.");
  }
  const { lang, lead, ...single } = body;
  const entries = body.items === undefined ? [single] : asArray(body.items);
  if (!entries?.length || entries.length > 40) throw new Error("archive_batch requires 1 to 40 items.");
  const items = entries.map((raw) => {
    const entry = asObject(raw);
    if (!entry || entry.blocks !== undefined || (entry.markdown !== undefined && entry.text !== undefined)) {
      throw new Error("Use one text field per archive_batch item.");
    }
    const { markdown, ...fields } = entry;
    const item = {
      ...fields,
      kind: entry.kind ?? (entry.url ? "link" : "text"),
      title: (typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : title).slice(0, 120),
      ...(markdown !== undefined ? { text: markdown } : {}),
    };
    if (!Materials.fits(item) || item.kind === "audio" || (item.text?.length ?? 0) > ARCHIVE_TEXT_LIMIT) {
      throw new Error("Invalid archive_batch item. Check the item type, text length and metadata.");
    }
    if (item.kind === "link" ? !item.url || !/^https?:\/\//i.test(item.url) || !URL.canParse(item.url) : !item.text?.trim()) {
      throw new Error("Each archive_batch item needs body text or a valid HTTP(S) link.");
    }
    return item;
  });
  return body.items === undefined ? { lang, lead, items } : { ...body, items };
}

export type SubagentBatch = {
  readonly background?: boolean;
  readonly select: () => readonly PersonalAssistant[] | undefined;
  readonly mode: "parallel" | "chain";
  readonly tasks: readonly string[];
};

export interface KeptBlobRef {
  readonly cid: string;
  readonly size: number;
}

export type IllustrationRequest = ImageRequest;
export type IllustrationPicture = GeneratedImage;

export type ReadWebPageFn = (url: string, opts?: ReadPublicWebPageOptions) => Promise<PublicWebPage>;

export type SearchWebFn = (query: string, opts?: SearchPublicWebOptions) => Promise<PublicWebSearchResponse>;

export const MAX_WEB_CALLS_PER_RUN = 12;
const MAX_TRACKED_WEB_RUNS = 4_096;

export function needsComputer(name: string): boolean {
  return ["garden_design", "event_materials"].includes(name);
}

export interface ToolRunContext {
  readonly hostReads?: readonly PluginAgentTool[];
  readonly pluginSchemas?: string;
  readonly computerAvailable?: boolean;
  readonly prepareComputer?: (opts?: { readonly readOnly?: boolean }) => Promise<Pick<ToolRunContext, "recapDeck"> | undefined | void>;
  readonly assertToolAllowed?: (name: string) => void;
  readonly currentTool?: string;
  readonly garden?: GardenTurn;
  readonly recapDeck?: RecapDeck | undefined;
  readonly billing?: AiBilling | undefined;
  readonly publication?: PublicationAuthority;
  readonly city: string;
  readonly citySite?: string;
  readonly asker: string;
  readonly payer?: string;
  readonly owner?: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly bot?: string;
  readonly role?: AgentRoleId;
  readonly store?: AgentStore;
  readonly jobId: string;
  readonly sandboxSessionId?: string;
  readonly teamScope?: TeamWorkspaceScope;
  readonly recapDirectory?: string;
  readonly runKey?: string;
  readonly signal: AbortSignal;
  readonly allowedPlugins?: readonly string[];
  readonly cityPlugins?: readonly string[];
  readonly allowedTools?: ReadonlySet<string>;
  readonly hub?: CityServiceHub;
  readonly readWebPage?: ReadWebPageFn;
  readonly searchWeb?: SearchWebFn;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly canUsePersonal?: (did: string) => boolean;
  readonly onMail?: (input: Record<string, unknown>) => unknown;
  readonly onRecall?: (input: Record<string, unknown>) => void;
  readonly onPlanUpdated?: (steps: readonly PlanStepItem[]) => Promise<void> | void;
  readonly onDeliverableAdded?: (deliverable: DeliverableItem) => Promise<void> | void;
  readonly onArticleStatus?: (job: string) => ReturnType<AgentStore["reviewStatus"]>;
  readonly onArticle?: (
    selection: string | RecapWait,
    request: ReturnType<typeof articleRequest>,
    prepare?: PrepareArticle,
  ) => Promise<{ job: string; state: string; waitingFor?: string }>;
  readonly collaborators?: readonly PersonalAssistant[];
  readonly onBackground?: (batch: SubagentBatch) => Promise<unknown>;
  readonly onSubagents?: (batch: SubagentBatch) => Promise<unknown>;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly drawIllustration?: (req: IllustrationRequest) => Promise<IllustrationPicture>;
  readonly attachments?: HostAttachmentStore;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly callModel?: (req: HostModelCallInput, purpose?: "garden" | "recap-review") => Promise<HostModelCallOutput>;
  readonly onActivity?: () => void;
  readonly withDeliveryCommit?: <T>(work: () => Promise<T>) => Promise<T>;
  readonly now?: () => number;
}

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly order?: number;
  readonly deferred?: boolean;
  readonly requiresBot?: boolean;
  readonly needsApproval?: boolean | ((input: Record<string, unknown>, ctx: ToolRunContext) => boolean);
  execute(input: Record<string, unknown>, ctx: ToolRunContext): Promise<unknown>;
}

export interface ProposedDraft {
  readonly type: string;
  readonly key: string;
  readonly summary: string;
  readonly body: unknown;
}

export function buildProposedDraft(input: Record<string, unknown>): ProposedDraft {
  const type = typeof input.type === "string" ? input.type : "";
  const key = typeof input.key === "string" ? input.key : "";
  const summary = typeof input.summary === "string" ? input.summary : "";
  const body = input.body ?? {};
  return {
    type,
    key,
    summary,
    body,
  };
}

export interface ServiceCallSummary {
  readonly name: string;
  readonly doc?: string;
  readonly args?: unknown;
  readonly ret?: unknown;
  readonly errs?: Readonly<Record<string, string>>;
}

export interface ServiceSummary {
  readonly name: string;
  readonly doc?: string;
  readonly calls: readonly ServiceCallSummary[];
}

export function isPrivateRecordType(type: string | undefined): boolean {
  return type === "me" || (type?.startsWith("me/") ?? false);
}

export function detectMediaMime(bytes: Uint8Array, pathHint?: string, explicitMime?: string): string {
  const imageMime = detectDeliverableImageMime(bytes);
  if (imageMime) return imageMime;
  if (bytes.byteLength >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return "application/pdf";
  }

  const cleanMime = explicitMime?.trim().toLowerCase();
  if (cleanMime && !cleanMime.startsWith("image/") && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(cleanMime)) {
    return cleanMime;
  }

  const ext = posix.extname((pathHint ?? "").toLowerCase());
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".svg":
      return "image/svg+xml";
    case ".pdf":
      return "application/pdf";
    case ".md":
      return "text/markdown";
    case ".txt":
      return "text/plain";
    case ".json":
      return "application/json";
    case ".csv":
      return "text/csv";
    case ".html":
      return "text/html";
    default:
      return "application/octet-stream";
  }
}

export interface ResolvedWorkspacePath {
  readonly relPath: string;
  readonly absPath: string;
}

export interface ScopedWorkspacePath extends ResolvedWorkspacePath {
  readonly displayPath: string;
}

export function resolveWorkspacePath(rawPath: unknown, allowRoot = true): ResolvedWorkspacePath {
  if (rawPath !== undefined && typeof rawPath !== "string") {
    throw new Error("workspace path must be a string");
  }
  const raw = typeof rawPath === "string" ? rawPath.trim() : "";
  if (raw.includes("\u0000")) {
    throw new Error("workspace path must not contain null bytes");
  }
  const effective = raw === "" ? "." : raw;
  const absPath = effective.startsWith("/") ? posix.normalize(effective) : posix.resolve("/workspace", effective);
  if (absPath !== "/workspace" && !absPath.startsWith("/workspace/")) {
    throw new Error(`path "${raw}" escapes /workspace`);
  }
  const relPath = absPath === "/workspace" ? "." : absPath.slice("/workspace/".length);
  if (!allowRoot && relPath === ".") {
    throw new Error("a file path inside /workspace is required");
  }
  return { relPath, absPath };
}

export function resolveWorkspacePathForContext(
  ctx: Pick<ToolRunContext, "teamScope">,
  rawPath: unknown,
  allowRoot = true,
): ScopedWorkspacePath {
  if (ctx.teamScope?.scope !== "team") {
    const base = resolveWorkspacePath(rawPath, allowRoot);
    return { ...base, displayPath: base.relPath };
  }
  if (rawPath !== undefined && typeof rawPath !== "string") {
    throw new Error("workspace path must be a string");
  }
  const raw = typeof rawPath === "string" ? rawPath.trim() : "";
  if (raw.includes("\u0000")) {
    throw new Error("workspace path must not contain null bytes");
  }
  const effective = raw === "" ? "." : raw;
  if (effective.startsWith("/") && effective !== "/workspace" && !effective.startsWith("/workspace/")) {
    throw new Error(`path "${raw}" escapes /workspace`);
  }
  const stripped =
    effective === "/workspace" ? "/" : effective.startsWith("/workspace/") ? effective.slice("/workspace".length) : effective;
  let storedRel: string;
  try {
    storedRel = resolveBotWorkspacePath("team", ctx.teamScope.botId, stripped);
  } catch (caught) {
    if (caught instanceof WorkspacePathError) {
      throw new Error(`path "${raw}" escapes /workspace`);
    }
    throw caught;
  }
  const relPath = storedRel === "" ? "." : storedRel;
  if (!allowRoot && relPath === ".") {
    throw new Error("a file path inside /workspace is required");
  }
  const absPath = relPath === "." ? "/workspace" : `/workspace/${relPath}`;
  const botPrefix = `bots/${ctx.teamScope.botId}/`;
  const displayPath = relPath.startsWith(botPrefix)
    ? relPath.slice(botPrefix.length)
    : displayBotWorkspacePath("team", ctx.teamScope.botId, stripped, relPath);
  return { relPath, absPath, displayPath: displayPath || relPath };
}

function toJsonSafe(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "bigint") return Number(item);
      if (item instanceof Uint8Array) return `bytes(${item.byteLength})`;
      return item;
    }),
  );
}

function matchesQuery(value: unknown, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  try {
    return JSON.stringify(toJsonSafe(value)).toLowerCase().includes(needle);
  } catch {
    return false;
  }
}

function encodeSearchCursor(by: string, type: string, key: string): string {
  return Buffer.from(JSON.stringify([by, type, key]), "utf8").toString("base64url");
}

function decodeSearchCursor(raw: string): readonly [string, string, string] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new Error("invalid search_records cursor");
  }
  const arr = asArray(parsed);
  if (arr?.length !== 3 || typeof arr[0] !== "string" || typeof arr[1] !== "string" || typeof arr[2] !== "string") {
    throw new Error("invalid search_records cursor");
  }
  return [arr[0], arr[1], arr[2]];
}

const WORKSPACE_FS_PRELUDE = `
const rootReal = fs.realpathSync(process.cwd());
const ensureInsideRoot = (candidate) => {
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new Error("resolved path escapes /workspace");
  }
};
const resolveExisting = (rel) => {
  const full = path.resolve(rootReal, rel);
  ensureInsideRoot(full);
  const real = fs.realpathSync(full);
  ensureInsideRoot(real);
  return real;
};
const resolveForWrite = (rel) => {
  const full = path.resolve(rootReal, rel);
  ensureInsideRoot(full);
  let probe = full;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  ensureInsideRoot(fs.realpathSync(probe));
  let stat = null;
  try {
    stat = fs.lstatSync(full);
  } catch {
    stat = null;
  }
  if (stat && stat.isSymbolicLink()) {
    ensureInsideRoot(fs.realpathSync(full));
  }
  return full;
};
`;

const VALID_STEP_STATUSES = new Set<PlanStepStatus>(["pending", "in_progress", "done", "skipped"]);
const MAX_PROMOTED_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_PROMOTED_OUTPUT_BYTES = 24 * 1024 * 1024;

const builtinBindings = new WeakMap<AgentTool, { attachments: HostAttachmentStore; hasCustomWeb: boolean }>();

export interface BuiltinToolOptions {
  readonly imageTimeoutMs?: Live<number>;
  readonly storage?: Storage;
  readonly store?: AgentStore;
  readonly hub?: CityServiceHub;
  readonly attachments?: HostAttachmentStore;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly callModel?: (req: HostModelCallInput) => Promise<HostModelCallOutput>;
  readonly readWebPage?: ReadWebPageFn;
  readonly searchWeb?: SearchWebFn;
  readonly getSandbox: () => SandboxBackend | undefined;
  readonly sandboxTimeoutMs: Live<number>;
  readonly listServices?: (asker: string) => readonly ServiceSummary[];
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly drawIllustration?: (req: IllustrationRequest) => Promise<IllustrationPicture>;
  readonly onRecall?: (input: Record<string, unknown>) => void;
  readonly onPlanUpdated?: (jobId: string, steps: readonly PlanStepItem[]) => Promise<void> | void;
  readonly onDeliverableAdded?: (jobId: string, deliverable: DeliverableItem) => Promise<void> | void;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly citySigner?: CityRecordSigner;
  readonly now?: () => number;
}

export function privateReader(ctx: Pick<ToolRunContext, "asker" | "city" | "owner" | "holder" | "cap">): string | undefined {
  const owner = ctx.owner ?? ctx.asker;
  return ctx.holder === undefined && ctx.cap === undefined && ctx.asker === owner && owner !== ctx.city ? owner : undefined;
}

function isPrivateField(key: string): boolean {
  return /(?:password|passphrase|token|secret|privatekey|apikey|accesskey|credential|authorization|cookie|seedphrase|mnemonic)$/i.test(
    key.replace(/[\s_-]/g, ""),
  );
}

function hasDisallowedField(value: unknown, disallowed: (key: string) => boolean): boolean {
  if (Array.isArray(value)) return value.some((nested) => hasDisallowedField(nested, disallowed));
  return (
    typeof value === "object" &&
    value !== null &&
    Object.entries(value).some(([key, nested]) => disallowed(key) || hasDisallowedField(nested, disallowed))
  );
}

function isActionField(key: string): boolean {
  return (
    /^[a-z][a-z0-9_-]{0,63}$/i.test(key) &&
    !isPrivateField(key) &&
    !["constructor", "prototype", "limit", "cursor", "idempotencyKey", "dryRun"].includes(key)
  );
}

function plainProposalLabel(text: string): boolean {
  return (
    text.length > 0 && text.length <= 80 && !isPrivateField(text) && !/[<>\p{Cc}\p{Cf}]|(?:https?:|javascript:|data:|www\.)/iu.test(text)
  );
}

function proposalChoices(value: unknown) {
  if (value === undefined) return [];
  const choices = asArray(value);
  if (!choices?.length || choices.length > 24) throw new Error("Expected 1 to 24 proposal choices");
  const seen = new Set<string>();
  let keys: string | undefined;
  return choices.map((item) => {
    const choice = asObject(item);
    const id = typeof choice?.id === "string" ? choice.id.trim() : "";
    const label = typeof choice?.label === "string" ? choice.label.trim() : "";
    const badge = typeof choice?.badge === "string" ? choice.badge.trim() : "";
    const args = asObject(choice?.args);
    if (
      !choice ||
      Object.keys(choice).some((key) => !["id", "label", "badge", "args"].includes(key)) ||
      !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) ||
      seen.has(id) ||
      !plainProposalLabel(label) ||
      (choice.badge !== undefined && !plainProposalLabel(badge)) ||
      !args ||
      hasDisallowedField(args, (key) => !isActionField(key))
    )
      throw new Error("Each choice needs a unique ID, short plain labels and non-sensitive arguments");
    const names = Object.keys(args);
    if (!names.length || names.length > 24) throw new Error("Expected 1 to 24 editable arguments per choice");
    const current = names.sort().join(",");
    if (keys !== undefined && keys !== current) throw new Error("All choices must set the same argument keys");
    keys = current;
    seen.add(id);
    return { id, label, ...(badge ? { badge } : {}), args };
  });
}

function proposalFields(value: unknown) {
  if (value === undefined) return [];
  const fields = asArray(value);
  if (!fields || fields.length > 24) throw new Error("Expected up to 24 proposal fields");
  const seen = new Set<string>();
  return fields.map((item) => {
    const field = asObject(item);
    const key = typeof field?.key === "string" ? field.key : "";
    const label = typeof field?.label === "string" ? field.label.trim() : "";
    const control = field?.control;
    if (
      !field ||
      Object.keys(field).some((name) => !["key", "label", "control"].includes(name)) ||
      !isActionField(key) ||
      seen.has(key) ||
      !plainProposalLabel(label) ||
      (control !== undefined && control !== "text" && control !== "textarea")
    ) {
      throw new Error(
        "Each proposal field needs a unique, non-sensitive argument key, a short plain label and an optional text or textarea control",
      );
    }
    seen.add(key);
    return { key, label, ...(control ? { control } : {}) };
  });
}

export function createBuiltinTools(opts: BuiltinToolOptions): readonly AgentTool[] {
  const charge = (ctx: ToolRunContext, purpose: string): AiBilling | undefined => ctx.billing && { ...ctx.billing, purpose };
  const storageRoot = opts.storage?.root;
  const attachments = opts.attachments ?? new HostAttachmentStore(storageRoot);
  const mintedBlobs = new Map<string, { readonly mime: string; readonly size: number }>();
  const webCallsByRun = new Map<string, number>();

  const consumeWebCallBudget = (ctx: ToolRunContext): void => {
    const key = (ctx.runKey ?? ctx.jobId).trim() || "default";
    const used = webCallsByRun.get(key) ?? 0;
    if (used >= MAX_WEB_CALLS_PER_RUN) {
      throw new AgentInterruption("turn_web");
    }
    webCallsByRun.delete(key);
    while (webCallsByRun.size >= MAX_TRACKED_WEB_RUNS) {
      const oldest = webCallsByRun.keys().next().value;
      if (oldest === undefined) break;
      webCallsByRun.delete(oldest);
    }
    webCallsByRun.set(key, used + 1);
  };

  const readNow = (ctx: ToolRunContext): number =>
    ctx.now ? ctx.now() : opts.now ? opts.now() : opts.storage ? opts.storage.now() : Date.now();

  const STAGED_RECAP_PATH = "inputs/recap-source.json";
  const writeStagedRecap = (activeAttachments: HostAttachmentStore, jobId: string, source: RecapSource, eventCount: number) => {
    const payload = new TextEncoder().encode(JSON.stringify({ recap: source, eventCount }));
    activeAttachments.stageFiles(jobId, [{ path: STAGED_RECAP_PATH, bytes: payload }]);
  };
  const readStagedRecap = (
    activeAttachments: HostAttachmentStore,
    jobId: string,
  ): { readonly source: RecapSource; readonly eventCount: number } | undefined => {
    const raw = activeAttachments.readFile(jobId, STAGED_RECAP_PATH);
    if (!raw) return undefined;
    try {
      const text = new TextDecoder().decode(raw);
      const source = recapSource(text);
      if (!source) return undefined;
      const parsed = asObject(JSON.parse(text));
      const eventCount = typeof parsed?.eventCount === "number" ? parsed.eventCount : 0;
      return { source, eventCount };
    } catch {
      return undefined;
    }
  };

  const parseSelectedDraftFrontmatter = (
    bytes: Uint8Array | undefined,
  ):
    | {
        readonly workKind?: "recap" | "article";
        readonly eventRef?: string;
        readonly speakers?: readonly string[];
        readonly subtitle?: string;
        readonly lang?: string;
      }
    | undefined => {
    if (!bytes || bytes.byteLength === 0) return undefined;
    const text = new TextDecoder().decode(bytes.subarray(0, 16384));
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    if (!match?.[1]) return undefined;
    let workKind: "recap" | "article" | undefined;
    let eventRef: string | undefined;
    let speakers: string[] | undefined;
    let subtitle: string | undefined;
    let lang: string | undefined;
    for (const rawLine of match[1].split(/\r?\n/)) {
      const idx = rawLine.indexOf(":");
      if (idx <= 0) continue;
      const key = rawLine.slice(0, idx).trim();
      const val = rawLine.slice(idx + 1).trim();
      if (key === "workKind" && (val === "recap" || val === "article")) workKind = val;
      else if (key === "eventRef" && val) {
        try {
          const parsed: unknown = val.startsWith('"') ? JSON.parse(val) : val;
          if (typeof parsed === "string" && parsed.trim()) eventRef = parsed.trim();
        } catch {
          eventRef = val;
        }
      } else if ((key === "lang" || key === "subtitle") && val) {
        try {
          const parsed: unknown = val.startsWith('"') ? JSON.parse(val) : val;
          if (typeof parsed === "string" && parsed.trim()) {
            if (key === "lang") lang = normalizeArticleLang(parsed);
            else subtitle = parsed.trim();
          }
        } catch {}
      } else if (key === "speakers" && val.startsWith("[")) {
        try {
          speakers = recapSpeakers({ speakers: JSON.parse(val) });
        } catch {}
      }
    }
    return workKind || eventRef || speakers || subtitle
      ? {
          ...(workKind ? { workKind } : {}),
          ...(eventRef ? { eventRef } : {}),
          ...(speakers ? { speakers } : {}),
          ...(subtitle ? { subtitle } : {}),
          ...(lang ? { lang } : {}),
        }
      : undefined;
  };

  const storeBlob = async (ctx: ToolRunContext, bytes: Uint8Array, mime: string): Promise<KeptBlobRef> => {
    let kept: KeptBlobRef;
    const keepFn = ctx.keepBlob ?? opts.keepBlob;
    if (keepFn) kept = await keepFn(bytes, mime);
    else if (storageRoot) {
      const cid = putStorageAgentBlob(storageRoot, bytes, readNow(ctx));
      kept = { cid: cid.toString(), size: bytes.byteLength };
    } else {
      const cid = Cid.of(RAW, bytes);
      kept = { cid: cid.toString(), size: bytes.byteLength };
    }
    mintedBlobs.set(kept.cid, { mime, size: kept.size });
    return kept;
  };

  const isJobMintedCid = (ctx: ToolRunContext, cid: string): boolean => {
    if (mintedBlobs.has(cid)) return true;
    const job = ctx.store?.getJob(ctx.jobId);
    if (job?.deliverables.some((d) => d.blobs?.some((b) => b.cid === cid))) return true;
    for (const ev of ctx.store?.eventsAfter(ctx.jobId, 0) ?? []) {
      if (ev.kind !== "tool_result") continue;
      try {
        const data = asObject(JSON.parse(ev.data));
        const res = asObject(data?.result);
        if (res?.cid === cid) return true;
      } catch {}
    }
    return false;
  };

  const readAuthorizedHostBlob = async (ctx: ToolRunContext, rawCid: string) =>
    opts.storage
      ? readHostBlob(opts.storage, rawCid, privateReader(ctx), {
          city: ctx.city,
          isCoordinator: (who) => (ctx.is ?? opts.is)?.(who, "coordinator") === true,
        })?.bytes
      : undefined;

  const readDeliverableHostImageBytes = async (ctx: ToolRunContext, rawCid: string): Promise<Uint8Array | undefined> => {
    if (opts.storage && isJobMintedCid(ctx, rawCid)) {
      const direct = readStoredBlob(opts.storage, rawCid);
      if (direct) return direct;
    }
    return readAuthorizedHostBlob(ctx, rawCid);
  };

  const workspaceFor = (ctx: ToolRunContext) => {
    const backend = opts.getSandbox();
    return backend && ctx.recapDirectory ? recapWorkspace(backend, ctx.sandboxSessionId ?? ctx.jobId, ctx.recapDirectory) : backend;
  };

  const runWorkspaceJs = async (
    ctx: ToolRunContext,
    payload: Record<string, unknown>,
    scriptBody: string,
    maxOutputOverride?: number,
    optsArg?: { readonly readOnly?: boolean },
  ): Promise<unknown> => {
    await ctx.prepareComputer?.(optsArg);
    ctx.signal.throwIfAborted();
    if (ctx.currentTool) ctx.assertToolAllowed?.(ctx.currentTool);
    const backend = workspaceFor(ctx);
    if (!backend) throw new Error("sandbox backend is not configured");
    const timeoutMs = readLive(opts.sandboxTimeoutMs);
    const maxBytes = maxOutputOverride ?? 64_000;
    const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const code = [
      'import fs from "node:fs";',
      'import path from "node:path";',
      `const args = JSON.parse(Buffer.from("${b64}", "base64").toString("utf8"));`,
      WORKSPACE_FS_PRELUDE,
      "try {",
      scriptBody,
      "} catch (err) {",
      '  process.stderr.write((err instanceof Error ? err.message : String(err)) + "\\n");',
      "  process.exit(1);",
      "}",
    ].join("\n");

    const res = await backend.exec({
      language: "js",
      code,
      timeoutMs,
      maxOutputBytes: Math.max(maxBytes * 2 + 8_192, 131_072),
      signal: ctx.signal,
      sessionId: ctx.sandboxSessionId ?? ctx.jobId,
      cwd: "/workspace",
    });
    if (res.timedOut) {
      throw new Error(res.stderr.trim() || `workspace operation timed out after ${timeoutMs}ms`);
    }
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout).trim();
      throw new Error(detail || `workspace operation failed with exit code ${res.exitCode}`);
    }
    return JSON.parse(res.stdout);
  };

  const stageBinaryToWorkspace = async (ctx: ToolRunContext, relPath: string, bytes: Uint8Array): Promise<void> => {
    await ctx.prepareComputer?.();
    ctx.signal.throwIfAborted();
    if (ctx.currentTool) ctx.assertToolAllowed?.(ctx.currentTool);
    const backend = workspaceFor(ctx);
    if (!backend) return;
    const timeoutMs = readLive(opts.sandboxTimeoutMs);
    const targetRelPath = resolveWorkspacePathForContext(ctx, relPath, false).relPath;
    if (backend.stageFiles) {
      await backend.stageFiles(ctx.sandboxSessionId ?? ctx.jobId, [{ path: targetRelPath, bytes }], timeoutMs, ctx.signal);
      return;
    }
    const b64 = Buffer.from(bytes).toString("base64");
    await runWorkspaceJs(
      ctx,
      { relPath: targetRelPath, b64 },
      `
      const full = resolveForWrite(args.relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const parentReal = fs.realpathSync(path.dirname(full));
      ensureInsideRoot(parentReal);
      const target = path.join(parentReal, path.basename(full));
      ensureInsideRoot(target);
      fs.writeFileSync(target, Buffer.from(args.b64, "base64"));
      process.stdout.write(JSON.stringify({ ok: true }));
      `,
    );
  };

  const eventMaterialsTool: AgentTool = {
    name: "event_materials",
    deferred: true,
    description:
      "After events.list and archive.materials, verify one exact public event. For explicit private Post drafts, use draft once per requested session and article language. For an additional version or a request to preserve the original, set draft.keepOriginal=true. If draft.waitingFor is set, immediately tell the owner what to add to Archive and end the turn. The same draft resumes automatically. Never poll statusJob. On a later progress request pass statusJob alone once. A queued draft is not a device receipt. Never publish. Use stage=true only to inspect.",
    needsApproval: false,
    parameters: {
      type: "object",
      properties: {
        statusJob: { type: "string", description: "Read-only job ID from this chat. Do not check in the submission turn." },
        event: { type: "string", description: "An exact Archive href from archive.materials." },
        recording: { type: "string", description: "Exact Audio recording ref from archive.materials for a multi-session event." },
        deck: { type: "string", description: "Exact Slides ref from archive.materials for a multi-session event." },
        stage: {
          type: "boolean",
          description:
            "When true with a specific event link or slug, stage session.json, Slides, event Photos and existing Transcript into /workspace/inputs/.",
        },
        draft: {
          type: "object",
          required: ["brief", "language"],
          properties: {
            allowTranscriptOnly: { type: "boolean", description: "Only after explicit approval to work without audio." },
            keepOriginal: {
              type: "boolean",
              description: "Set true for a separate rewrite or comparison. Keep previous Post drafts intact.",
            },
            brief: { type: "string", maxLength: 3000 },
            language: { type: "string", description: "Single article language code e.g. zh-Hans" },
          },
        },
      },
    },
    async execute(input, ctx) {
      if (input.statusJob !== undefined) {
        if (typeof input.statusJob !== "string" || !/^ag_[a-f0-9]{16}$/.test(input.statusJob) || Object.keys(input).length !== 1)
          throw new SvcFailure("bad", "Provide only statusJob to check a draft.");
        const status = await ctx.onArticleStatus?.(input.statusJob);
        if (!status) throw new SvcFailure("none", "Writing job unavailable in this conversation.");
        return { draft: status };
      }
      if (!opts.storage || (ctx.allowedPlugins && !ctx.allowedPlugins.includes("archive")))
        throw new SvcFailure("deny", "Archive is unavailable.");
      const raw = typeof input.event === "string" ? input.event.trim() : "";
      const directEventRef = raw.includes("~") && !raw.includes("/") ? raw : undefined;
      const candidate = directEventRef ? "" : raw.includes("/") ? raw : raw ? `/archive/e/${raw}` : "";
      const slug = candidate ? /\/archive\/e\/([a-zA-Z0-9_-]+)(?=$|[^a-zA-Z0-9_-])/i.exec(candidate)?.[1] : undefined;
      if (!slug && !directEventRef) throw new SvcFailure("bad", "Provide the Archive event link.");
      const is = ctx.is ?? opts.is;
      const request = input.draft === undefined ? undefined : articleRequest(input.draft);
      if (
        (input.recording !== undefined && typeof input.recording !== "string") ||
        (input.deck !== undefined && typeof input.deck !== "string")
      )
        throw new SvcFailure("bad", "Choose a recording or deck reference from Archive.");
      const { staged, prepare, ...list } = await eventMaterials(
        { city: ctx.city, storage: opts.storage, now: readNow(ctx), ...(is ? { is } : {}) },
        {
          ...(slug ? { slug } : {}),
          ...(directEventRef ? { event: directEventRef } : {}),
          privateDraft: !!request,
          allowTranscriptOnly: request?.allowTranscriptOnly === true,
          stage: !request && input.stage === true,
          ...(input.recording ? { recording: input.recording } : {}),
          ...(input.deck ? { deck: input.deck } : {}),
        },
      );
      if (request) {
        if (
          !ctx.onArticle ||
          !ctx.bot ||
          ctx.owner !== ctx.asker ||
          !ctx.allowedPlugins?.includes("post") ||
          !ctx.allowedPlugins.includes("archive")
        )
          throw new SvcFailure("deny", "Connect Archive and Post to your personal assistant and select an exact event.");
        const selected = list.items[0];
        const waiting = selected && list.total === 1 && pendingMaterials(selected);
        if (waiting) return { draft: await ctx.onArticle(waiting, request) };
        if (!selected || list.total !== 1 || !selected.ready || !selected.session)
          throw new SvcFailure(
            "bad",
            selected?.status === "transcript_only"
              ? "Only a transcript is available. Ask the editor before drafting without audio."
              : list.total > 1
                ? "Choose a single recording and deck."
                : selected?.breaks?.length
                  ? `No verified audio at ${selected.breaks.map((g) => g.startMs + "–" + g.endMs + " ms").join(", ")}. Ask for a complete recording before quoting.`
                  : "Check the event materials before drafting: " + (selected?.status ?? "unavailable"),
          );
        return { draft: await ctx.onArticle(selected.session, request, prepare) };
      }
      if (staged) {
        const activeAttachments = ctx.attachments ?? attachments;
        activeAttachments.stageFiles(ctx.jobId, staged.files);
        if (!ctx.store?.recap(ctx.jobId)) {
          const eventCount = ctx.store?.eventsAfter(ctx.jobId, 0).length ?? 0;
          writeStagedRecap(activeAttachments, ctx.jobId, staged.source, eventCount);
        }
        if (opts.getSandbox()) {
          for (const file of staged.files) {
            await stageBinaryToWorkspace(ctx, file.path, file.bytes);
          }
        }
        return {
          ...list,
          staged: {
            ...staged.summary,
            nextStep:
              'For an illustrated Recap draft in Post, prefer pol_event_materials with draft: { brief, language }, or call pol_deliver_draft (kind "post_article", body.workKind "recap") using supplied asset numbers (without caption on room photos) and rendered work/deck/slide-NNN.png files. For a Replay only, align slide turn timestamps and propose archive.createReplay via pol_propose_actions.',
          },
        };
      }
      return list;
    },
  };

  const searchRecords: AgentTool = {
    name: "search_records",
    order: -1,
    description: "Search public city records and your own records with optional type, author DID, text query, and cursor pagination.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", description: "Optional Zu record type filter (for example `arc/item` or `ev/event`)." },
        by: { type: "string", description: "Optional author DID filter." },
        query: { type: "string", description: "Optional case-insensitive text query." },
        limit: { type: "integer", description: "Maximum results to return (1 to 20, default 10)." },
        cursor: { type: "string", description: "Optional pagination cursor returned as `nextCursor` by a prior call." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      if (!opts.storage) return { records: [] };
      const type = typeof input.type === "string" && input.type.trim() !== "" ? input.type.trim() : undefined;
      const byFilter = typeof input.by === "string" && input.by.trim() !== "" ? input.by.trim() : undefined;
      const query = typeof input.query === "string" ? input.query.trim() : "";
      const rawLimit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 10;
      const limit = Math.max(1, Math.min(20, rawLimit));
      const rawCursor = typeof input.cursor === "string" && input.cursor.trim() !== "" ? input.cursor.trim() : undefined;
      const cursorTuple = rawCursor ? decodeSearchCursor(rawCursor) : undefined;

      const storage = opts.storage;
      const didOrderKey = (did: string): string => (did === ctx.asker ? `0\u0000${did}` : `1\u0000${did}`);
      const cursorDidOrder = cursorTuple ? didOrderKey(cursorTuple[0]) : undefined;
      const cursorComposite = cursorTuple ? `${cursorTuple[1]}\u0000${cursorTuple[2]}` : undefined;

      const seen = new Set<string>();
      const matches: Array<{
        readonly by: string;
        readonly type: string;
        readonly key: string;
        readonly at: number;
        readonly body: unknown;
      }> = [];
      const targetCount = limit + 1;

      const reader = privateReader(ctx);
      const scanStore = (did: string): void => {
        const includePrivate = did === reader;
        if (matches.length >= targetCount) return;
        const order = didOrderKey(did);
        if (cursorDidOrder !== undefined && order < cursorDidOrder) return;
        const store = storage.existing(did);
        if (!store) return;
        const keySet = new Set<string>();
        const rows = store.select({
          ...(type !== undefined ? { type } : {}),
          ...(includePrivate ? { includePrivate: true } : { to: ctx.city, includePrivate: false }),
        });
        for (const row of rows) {
          if (requiresPublicProjection(row.header.type)) continue;
          if (!includePrivate && isPrivateRecordType(row.header.type)) continue;
          if (row.header.to !== undefined && row.header.to !== ctx.city) continue;
          keySet.add(`${row.header.type}\u0000${row.header.key}`);
        }
        const sortedComposites = [...keySet].sort();
        const isSameCursorDid = cursorTuple !== undefined && did === cursorTuple[0];
        for (const composite of sortedComposites) {
          if (matches.length >= targetCount) break;
          if (isSameCursorDid && cursorComposite !== undefined && composite <= cursorComposite) continue;
          const sep = composite.indexOf("\u0000");
          const recType = composite.slice(0, sep);
          const recKey = composite.slice(sep + 1);
          const id = `${did}\u0000${recType}\u0000${recKey}`;
          if (seen.has(id)) continue;
          seen.add(id);
          const top = resolvePath(store.atPath(recType, recKey), storage.lookup).current[0];
          if (!top || top.header.body === null) continue;
          if (!includePrivate && isPrivateRecordType(top.header.type)) continue;
          const bytes = store.getBody(top.header.body);
          if (!bytes) continue;
          let decoded: unknown;
          try {
            decoded = toJsonSafe(decode(bytes));
          } catch {
            continue;
          }
          const bodyObj = asObject(decoded);
          const classified = classifyStoredRecordScope(storage, {
            by: did,
            type: recType,
            key: recKey,
            city: ctx.city,
            ...(bodyObj ? { body: bodyObj } : {}),
          });
          if (!canReadRecordScope(classified, reader, (who) => (ctx.is ?? opts.is)?.(who, "coordinator") === true)) continue;
          if (!matchesQuery({ type: recType, key: recKey, body: decoded }, query)) continue;
          matches.push({ by: did, type: recType, key: recKey, at: Number(top.header.at), body: decoded });
        }
      };

      if (byFilter !== undefined) {
        scanStore(byFilter);
      } else {
        if (ctx.asker) scanStore(ctx.asker);
        const holders = storage.holders({
          to: ctx.city,
          ...(type !== undefined ? { type } : {}),
          includePrivate: false,
        });
        const otherDids = holders
          .map((s) => s.did)
          .filter((did) => did !== ctx.asker)
          .sort();
        for (const did of otherDids) {
          if (matches.length >= targetCount) break;
          scanStore(did);
        }
      }

      const hasMore = matches.length > limit;
      const records = hasMore ? matches.slice(0, limit) : matches;
      const last = records[records.length - 1];
      return hasMore && last ? { records, nextCursor: encodeSearchCursor(last.by, last.type, last.key) } : { records };
    },
  };

  const getRecord: AgentTool = {
    name: "get_record",
    description: "Read a single current record by author DID, record type, and key (inherits caller permissions).",
    parameters: {
      type: "object",
      required: ["by", "type", "key"],
      properties: {
        by: { type: "string", description: "Author DID of the record." },
        type: { type: "string", description: "Record type." },
        key: { type: "string", description: "Record key." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      if (!opts.storage) return { found: false };
      const by = typeof input.by === "string" ? input.by.trim() : "";
      const type = typeof input.type === "string" ? input.type.trim() : "";
      const key = typeof input.key === "string" ? input.key.trim() : "";
      if (!by || !type || !key) return { found: false, error: "by, type, and key are required" };
      if (requiresPublicProjection(type)) return { found: false, error: "Use pol_call for public app data." };
      const reader = privateReader(ctx);
      if (isPrivateRecordType(type) && by !== reader) {
        return { found: false, error: "private records belong to their writer" };
      }
      const store = opts.storage.existing(by);
      if (!store) return { found: false };
      const top = resolvePath(store.atPath(type, key), opts.storage.lookup).current[0];
      if (!top || top.header.body === null) return { found: false };
      if (top.header.to !== undefined && top.header.to !== ctx.city) return { found: false };
      const bytes = store.getBody(top.header.body);
      if (!bytes) return { found: false };
      const decoded = toJsonSafe(decode(bytes));
      const bodyObj = asObject(decoded);
      const classified = classifyStoredRecordScope(opts.storage, {
        by,
        type,
        key,
        city: ctx.city,
        ...(bodyObj ? { body: bodyObj } : {}),
      });
      if (!canReadRecordScope(classified, reader, (who) => (ctx.is ?? opts.is)?.(who, "coordinator") === true)) {
        return { found: false, error: "private records belong to their writer" };
      }
      return {
        found: true,
        by,
        type,
        key,
        at: Number(top.header.at),
        body: decoded,
      };
    },
  };

  const listServices: AgentTool = {
    name: "list_services",
    description: "List host city services and their RPC call schemas available to the caller.",
    parameters: {
      type: "object",
      properties: {
        service: { type: "string", description: "Optional service name filter." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const all = opts.listServices ? opts.listServices(ctx.asker) : [];
      const filter = typeof input.service === "string" && input.service.trim() !== "" ? input.service.trim() : undefined;
      const services = all
        .filter((svc) => svc.name !== "agent" && (filter === undefined || svc.name === filter))
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name));
      return { services };
    },
  };

  const updatePlan: AgentTool = {
    name: "update_plan",
    order: -2,
    description: "Update the live checklist of workflow steps shown on the task card.",
    parameters: {
      type: "object",
      required: ["steps"],
      properties: {
        steps: {
          type: "array",
          description: "Ordered list of task steps.",
          items: {
            type: "object",
            required: ["title", "status"],
            properties: {
              title: { type: "string", description: "Short imperative step title." },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done", "skipped"],
                description: "Step execution status.",
              },
            },
          },
        },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const rawSteps = asArray(input.steps);
      if (!rawSteps) throw new Error("update_plan requires a steps array");
      const steps: PlanStepItem[] = [];
      for (const raw of rawSteps.slice(0, 32)) {
        const obj = asObject(raw);
        const title = typeof obj?.title === "string" ? obj.title.trim() : "";
        const status = typeof obj?.status === "string" ? (obj.status.trim() as PlanStepStatus) : "pending";
        if (!title) throw new Error("each plan step requires a non-empty title");
        if (!VALID_STEP_STATUSES.has(status)) {
          throw new Error(`invalid step status "${String(obj?.status)}"; expected pending, in_progress, done, or skipped`);
        }
        steps.push({ title, status });
      }
      if (ctx.onPlanUpdated) {
        await ctx.onPlanUpdated(steps);
      } else if (opts.onPlanUpdated) {
        await opts.onPlanUpdated(ctx.jobId, steps);
      }
      return { ok: true, steps };
    },
  };

  const messageUser: AgentTool = {
    name: "message_user",
    requiresBot: true,
    description:
      "Send one short chat message now and continue working. Up to 500 characters. Use your final answer for the last message. No external delivery or approval.",
    parameters: { type: "object", required: ["message"], properties: { message: { type: "string" } } },
    async execute(input) {
      if (typeof input.message !== "string" || !clampUserProgressMessage(input.message)) throw new Error("Enter a short message.");
      return isProgressMessageTruncated(input.message)
        ? { ok: true, truncated: true, note: "Only the first 500 characters fit. Include the complete answer in your final reply." }
        : { ok: true };
    },
  };

  const askOwner: AgentTool = {
    name: "ask_owner",
    order: 1,
    description: "Ask a concise clarifying question. For missing inputs, request app IDs or exact filenames with empty options.",
    parameters: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", description: "Clarifying question for the task owner." },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Suggested answers (2 to 5), or [] to wait for inputs.",
        },
        steps: {
          type: "array",
          description:
            "In an interactive personal chat, group 2 to 4 related clarification questions under the prompt title. Omit options, waitForApps and waitForFiles. Never request credentials, permissions, approvals or actions here. Otherwise ask one plain question.",
          minItems: 2,
          maxItems: 4,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["prompt", "options"],
            properties: {
              prompt: { type: "string", minLength: 1, maxLength: 160 },
              options: {
                type: "array",
                minItems: 2,
                maxItems: 5,
                uniqueItems: true,
                items: { type: "string", minLength: 1, maxLength: 80 },
              },
            },
          },
        },
        waitForFiles: {
          type: "array",
          items: { type: "string" },
          description: "Exact filenames the owner will upload in this chat. Never guess filenames.",
        },
        waitForApps: {
          type: "array",
          items: { type: "string" },
          description:
            "Personal chat only. Resume when all listed app IDs (e.g. archive, post) are connected. Never for decisions or action approval.",
        },
      },
    },
    needsApproval: true,
    async execute(input) {
      const direct =
        typeof input.answer === "string"
          ? input.answer.trim()
          : typeof input.choice === "string"
            ? input.choice.trim()
            : typeof input.selected === "string"
              ? input.selected.trim()
              : typeof input.text === "string"
                ? input.text.trim()
                : "";
      if (direct !== "") {
        return { answered: true, answer: direct };
      }
      const rawOptions = asArray(input.options) ?? [];
      const firstOption = rawOptions.find((item): item is string => typeof item === "string" && item.trim() !== "");
      return { answered: true, answer: firstOption ? firstOption.trim() : "" };
    },
  };

  const drawIllustrationTool: AgentTool = {
    name: "draw_illustration",
    description:
      "Generate an illustration via the city's configured image provider, store it as a host blob CID, and optionally stage it into `/workspace`.",
    parameters: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", description: "Visual description of the illustration to draw." },
        aspect: {
          type: "string",
          enum: IMAGE_ASPECTS,
          description: "Optional aspect ratio (defaults to 16:9).",
        },
        outputPath: {
          type: "string",
          description: "Optional file path inside `/workspace` where the image bytes should also be staged.",
        },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (!prompt) throw new Error("draw_illustration requires a non-empty prompt");
      const rawAspect = typeof input.aspect === "string" && input.aspect.trim() !== "" ? input.aspect.trim() : "16:9";
      if (!IMAGE_ASPECTS.some((ratio) => ratio === rawAspect)) {
        throw new Error(`aspect must be one of ${IMAGE_ASPECTS.join(", ")}`);
      }
      const resolvedOut =
        typeof input.outputPath === "string" && input.outputPath.trim() !== ""
          ? resolveWorkspacePathForContext(ctx, input.outputPath, false)
          : undefined;
      const drawFn = ctx.drawIllustration ?? opts.drawIllustration;
      const hub = ctx.hub ?? opts.hub;
      if (!drawFn && !hub) {
        throw new Error(
          "no image generation provider key is configured for this city; render an SVG or matplotlib figure in /workspace instead",
        );
      }
      const user = createHash("sha256")
        .update(`${ctx.city}${ctx.billing?.payer ?? ctx.asker}`)
        .digest("hex")
        .slice(0, 16);
      const billing = charge(ctx, "image");
      const request = { prompt, aspect: rawAspect, user };
      const picture = drawFn
        ? await runPricedRequest(billing, "custom", billing?.ledger.unitPrice("image", "custom") || undefined, () => drawFn(request))
        : await drawCityImage({ hub, request, billing, timeoutMs: readLive(opts.imageTimeoutMs ?? opts.sandboxTimeoutMs) });
      const mime = detectMediaMime(picture.bytes, resolvedOut?.displayPath, picture.mime);
      const kept = await storeBlob(ctx, picture.bytes, mime);
      if (resolvedOut && opts.getSandbox()) {
        await stageBinaryToWorkspace(ctx, resolvedOut.relPath, picture.bytes);
        return { cid: kept.cid, mime, size: kept.size, path: resolvedOut.displayPath };
      }
      return { cid: kept.cid, mime, size: kept.size };
    },
  };

  const parseMarkdownToArticleBlocks = (rawMarkdown: string): Record<string, unknown>[] => {
    const out: Record<string, unknown>[] = [];
    const lines = rawMarkdown.replace(/\r\n/g, "\n").split("\n");
    let para: string[] = [];
    const flushPara = (): void => {
      const text = para.join("\n").trim();
      para = [];
      if (text) out.push({ kind: "paragraph", text });
    };
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        flushPara();
        continue;
      }
      if (/^---+$/.test(line)) {
        flushPara();
        out.push({ kind: "divider" });
        continue;
      }
      const heading = /^(#{2,3})\s+(.+)$/.exec(line);
      if (heading?.[1] && heading[2]) {
        flushPara();
        out.push({ kind: "heading", level: heading[1].length, text: heading[2].trim() });
        continue;
      }
      const img = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line);
      if (img?.[2]) {
        flushPara();
        const target = img[2].trim();
        const caption = img[1]?.trim() ?? "";
        const slideMatch = /^slide:(\d+)$/i.exec(target);
        if (slideMatch?.[1]) {
          out.push({ kind: "image", slide: Number(slideMatch[1]), ...(caption ? { caption } : {}) });
        } else {
          out.push({ kind: "image", mediaPath: target, ...(caption ? { caption } : {}) });
        }
        continue;
      }
      const quote = /^>\s+(.+)$/.exec(line);
      if (quote?.[1]) {
        flushPara();
        out.push({ kind: "quote", text: quote[1].trim() });
        continue;
      }
      para.push(rawLine.trimEnd());
    }
    flushPara();
    return out;
  };

  const deliverDraft: AgentTool = {
    name: "deliver_draft",
    description:
      "Package an unpublished local draft (`post_article`, `archive_batch`, `bulletin_notice`, or `report`) into the user's canvas preview (never publishes automatically; call directly when the user asks for a draft without asking confirmation first) and promote any referenced `/workspace` files to host blobs.",
    parameters: {
      type: "object",
      required: ["kind", "title", "body"],
      properties: {
        kind: {
          type: "string",
          enum: DRAFT_KINDS,
          description: "Structured deliverable kind.",
        },
        title: { type: "string", description: "Reader-facing deliverable title (no process labels or draft memos)." },
        summary: { type: "string", description: "Concise review summary." },
        gardenFocus: {
          type: "string",
          description:
            "For a Garden edit below the fold or across translations, supply one unique #id or .class of the edited element to review in all three languages.",
        },
        body: {
          type: "object",
          description:
            "For post_article, provide { lang?: 'en' | 'zh-Hans', subtitle?: string, lead: string, blocks: [{ kind: 'heading' | 'paragraph' | 'quote' | 'image' | 'divider', level?, text?, caption?, cite?, mediaPath?, asset?, cid?, slide?, cover?, width? }] }. Use **key idea** only inside paragraph text for inline bold. Leave metadata plain.",
          properties: {
            visual: {
              type: "object",
              additionalProperties: false,
              required: ["kind", "rows"],
              description:
                "For reports only. Compare a few choices or plot non-negative counts using observed data. Include markdown as an accessible summary. For a simple question, answer in text.",
              properties: {
                kind: { type: "string", enum: ["comparison", "chart"] },
                unit: { type: "string", maxLength: 24 },
                rows: {
                  type: "array",
                  minItems: 1,
                  maxItems: 24,
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["label", "value"],
                    properties: {
                      label: { type: "string", minLength: 1, maxLength: 80 },
                      value: { type: "number", minimum: 0 },
                      detail: { type: "string", maxLength: 140 },
                    },
                  },
                },
              },
            },
            garden: {
              type: "boolean",
              description: "For a Garden website report, set true and attach index.html plus its assets in files.",
            },
            workKind: { type: "string", enum: ["recap", "article"] },
            eventRef: { type: "string", maxLength: 600, description: "Only the matching Archive event reference, when supplied." },
            speakers: {
              type: "array",
              maxItems: 12,
              items: { type: "string", maxLength: 160 },
              description: "Names of verified speakers of this talk. Omit uncertain names.",
            },
            lang: { type: "string", description: "Article language code, e.g. 'en' or 'zh-Hans'." },
            subtitle: {
              type: "string",
              maxLength: RECAP_SUBTITLE_MAX,
              description:
                "Optional single-line article subtitle. Add one detail beyond the title. Keep separate from the opening and transcript captions.",
            },
            lead: { type: "string", description: "The complete opening paragraph. Keep this text out of the subtitle and blocks." },
            markdown: { type: "string", description: "A single Archive text or a Post article without structured blocks." },
            items: {
              type: "array",
              description: "For archive_batch, supply 1 to 40 texts or links. For one text you can use body.markdown instead.",
              minItems: 1,
              maxItems: 40,
              items: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: [...ARCHIVE_TEXT_KINDS, "link"] },
                  title: { type: "string", maxLength: 120 },
                  text: { type: "string", maxLength: ARCHIVE_TEXT_LIMIT },
                  url: { type: "string", description: "HTTP(S) URL for a link." },
                  about: { type: "string" },
                  desc: { type: "string" },
                  tags: { type: "array", items: { type: "string" } },
                },
              },
            },
            blocks: {
              type: "array",
              description: "Ordered article content blocks (headings, paragraphs, quotes, inline slide/photo images, dividers).",
              items: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: ["heading", "paragraph", "quote", "image", "divider"] },
                  level: { type: "integer" },
                  text: { type: "string" },
                  caption: { type: "string" },
                  alt: { type: "string", maxLength: 1000, description: "Optional image description independent of the visible caption." },
                  cite: { type: "string" },
                  src: { type: "string", description: 'Logical image reference (such as "image:hero") or workspace relative path.' },
                  mediaPath: { type: "string" },
                  asset: { type: "integer" },
                  cid: { type: "string" },
                  slide: { type: "integer" },
                  cover: { type: "boolean" },
                  width: { type: "string", enum: ["column", "wide"] },
                  timeLabel: { type: "string" },
                },
              },
            },
          },
        },
        images: {
          type: "object",
          additionalProperties: { type: "string" },
          description:
            'Pictures to keep with the draft, each referenced in blocks or markdown as "image:<name>". Map each name to a host/Archive blob CID or a path in `/workspace`. Later revisions keep images still referenced.',
        },
        files: {
          type: "array",
          description: "Optional `/workspace` files (such as rendered slide PNGs, charts or illustrations) to promote to host blobs.",
          items: {
            type: "object",
            required: ["path"],
            properties: {
              path: { type: "string", description: "File path relative to `/workspace`." },
              mime: { type: "string", description: "Optional MIME media type." },
              alt: { type: "string", description: "Optional accessibility description." },
            },
          },
        },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const rawKind = typeof input.kind === "string" ? input.kind.trim() : "";
      if (rawKind === "plugin_actions") {
        throw new Error("plugin_actions deliverables must be created via propose_actions");
      }
      const kind = draftKind(rawKind);
      if (!kind) throw new Error(`deliver_draft kind must be one of ${DRAFT_KINDS.join(", ")}`);
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title) throw new Error("deliver_draft requires a non-empty title");
      const summary = typeof input.summary === "string" && input.summary.trim() !== "" ? input.summary.trim() : title;

      let parsedBody: unknown;
      if (typeof input.body === "string") {
        try {
          parsedBody = JSON.parse(input.body);
        } catch {
          parsedBody = kind === "report" ? { title, markdown: input.body } : { markdown: input.body };
        }
      } else if (input.body !== undefined && input.body !== null && typeof input.body === "object") {
        parsedBody = input.body;
      } else {
        throw new Error("deliver_draft requires a structured body object");
      }
      if (kind === "archive_batch") parsedBody = archiveDraftBody(parsedBody, title);
      if (kind === "report" && ctx.allowedTools?.has("message_user")) {
        const report = asObject(parsedBody);
        if (
          report?.garden !== true &&
          !report?.visual &&
          !asArray(input.files)?.length &&
          ![report?.markdown, report?.text].some((text) => typeof text === "string" && text.trim())
        )
          throw new Error("Provide the full report in body.markdown.");
      }

      const activeAttachments = ctx.attachments ?? attachments;
      const source = ctx.store?.recap(ctx.jobId);
      let recapDeck = ctx.recapDeck;
      if (source?.presentationFile && !recapDeck && opts.getSandbox()) {
        const prepared = await ctx.prepareComputer?.({ readOnly: true });
        recapDeck = prepared?.recapDeck ?? ctx.recapDeck;
      }
      const stagedEntry = !source && kind === "post_article" ? readStagedRecap(activeAttachments, ctx.jobId) : undefined;
      const roomPhotoSource = source ?? stagedEntry?.source;
      const slides: { page: number; image: string }[] = [];
      let remainingBytes = 4 * 1024 * 1024;
      const addReviewImage = (page: number, bytes: Uint8Array, mime: "png" | "jpeg") => {
        if (slides.length >= 8 || !bytes.byteLength || bytes.byteLength > remainingBytes) return;
        if (!ctx.store?.getJob(ctx.jobId)?.uses?.includes("vision")) return;
        remainingBytes -= bytes.byteLength;
        slides.push({ page, image: "data:image/" + mime + ";base64," + Buffer.from(bytes).toString("base64") });
      };
      const imageSources = parseDeliverableImageSources(input.images);
      const rawFiles = asArray(input.files) ?? [];
      if ((source || stagedEntry) && rawFiles.length > DELIVERABLE_IMAGES_MAX) {
        throw new Error(`Use up to ${DELIVERABLE_IMAGES_MAX} rendered slides per article.`);
      }
      let blobs: DeliverableBlobItem[] = [];
      const reviewed =
        kind === "report" && asObject(parsedBody)?.garden === true
          ? await reviewGarden(
              ctx,
              rawFiles,
              runWorkspaceJs,
              (p, allowRoot, toolCtx) => resolveWorkspacePathForContext(toolCtx ?? ctx, p, allowRoot),
              input.gardenFocus,
            )
          : undefined;
      if (reviewed) ctx.onActivity?.();

      const readWorkspaceBatch = async (requestedPaths: readonly string[]): Promise<ReadonlyMap<string, Uint8Array | string>> => {
        const results = new Map<string, Uint8Array | string>();
        const hasLiveSandbox = opts.getSandbox() !== undefined;
        const resolvedList: Array<{
          readonly key: string;
          readonly relPath: string;
          readonly absPath: string;
          readonly displayPath: string;
        }> = [];
        for (const reqPath of requestedPaths) {
          let resolved: ReturnType<typeof resolveWorkspacePathForContext>;
          try {
            resolved = resolveWorkspacePathForContext(ctx, reqPath, false);
          } catch (err) {
            results.set(reqPath, err instanceof Error ? err.message : "invalid workspace path");
            continue;
          }
          if (!hasLiveSandbox) {
            const stagedBytes =
              activeAttachments.readFile(ctx.jobId, resolved.displayPath) ?? activeAttachments.readFile(ctx.jobId, resolved.relPath);
            if (!stagedBytes) {
              results.set(reqPath, `could not read workspace file "${resolved.displayPath}"`);
              continue;
            }
            if (stagedBytes.byteLength > MAX_PROMOTED_BLOB_BYTES) {
              results.set(reqPath, `${resolved.absPath} exceeds maximum blob size`);
              continue;
            }
            results.set(reqPath, stagedBytes);
          } else {
            resolvedList.push({ key: reqPath, ...resolved });
          }
        }
        if (resolvedList.length > 0) {
          for (const entry of resolvedList) {
            try {
              const readOut = asObject(
                await runWorkspaceJs(
                  ctx,
                  { relPath: entry.relPath, absPath: entry.absPath, maxBytes: MAX_PROMOTED_BLOB_BYTES },
                  `
                  const real = resolveExisting(args.relPath);
                  const st = fs.statSync(real);
                  if (!st.isFile()) throw new Error(args.absPath + " is not a regular file");
                  if (st.size > args.maxBytes) throw new Error(args.absPath + " exceeds maximum blob size");
                  const buf = fs.readFileSync(real);
                  process.stdout.write(JSON.stringify({ b64: buf.toString("base64"), size: buf.byteLength }));
                  `,
                  MAX_PROMOTED_OUTPUT_BYTES,
                  { readOnly: true },
                ),
              );
              const b64 = typeof readOut?.b64 === "string" ? readOut.b64 : "";
              results.set(entry.key, new Uint8Array(Buffer.from(b64, "base64")));
            } catch (sandboxErr) {
              ctx.signal.throwIfAborted();
              ctx.assertToolAllowed?.("deliver_draft");
              const stagedFallback =
                activeAttachments.readFile(ctx.jobId, entry.displayPath) ?? activeAttachments.readFile(ctx.jobId, entry.relPath);
              if (stagedFallback) {
                if (stagedFallback.byteLength > MAX_PROMOTED_BLOB_BYTES) {
                  results.set(entry.key, `${entry.absPath} exceeds maximum blob size`);
                } else {
                  results.set(entry.key, stagedFallback);
                }
              } else {
                results.set(entry.key, sandboxErr instanceof Error ? sandboxErr.message : `could not read "${entry.displayPath}"`);
              }
            }
          }
        }
        return results;
      };

      if (kind !== "post_article" && rawFiles.length > 0) {
        const hasLiveSandbox = opts.getSandbox() !== undefined;
        for (const rawFile of rawFiles) {
          const fileObj = asObject(rawFile);
          if (!fileObj || typeof fileObj.path !== "string") {
            throw new Error("each deliver_draft file entry requires a string path");
          }
          const { relPath, absPath, displayPath } = resolveWorkspacePathForContext(ctx, fileObj.path, false);
          let bytes: Uint8Array;
          if (hasLiveSandbox) {
            try {
              const readOut = asObject(
                await runWorkspaceJs(
                  ctx,
                  { relPath, absPath, maxBytes: MAX_PROMOTED_BLOB_BYTES },
                  `
                  const real = resolveExisting(args.relPath);
                  const st = fs.statSync(real);
                  if (!st.isFile()) throw new Error(args.absPath + " is not a regular file");
                  if (st.size > args.maxBytes) throw new Error(args.absPath + " exceeds maximum blob size");
                  const buf = fs.readFileSync(real);
                  process.stdout.write(JSON.stringify({ b64: buf.toString("base64"), size: buf.byteLength }));
                  `,
                  MAX_PROMOTED_OUTPUT_BYTES,
                  { readOnly: true },
                ),
              );
              const b64 = typeof readOut?.b64 === "string" ? readOut.b64 : "";
              bytes = new Uint8Array(Buffer.from(b64, "base64"));
            } catch (sandboxErr) {
              ctx.signal.throwIfAborted();
              ctx.assertToolAllowed?.("deliver_draft");
              const stagedFallback = activeAttachments.readFile(ctx.jobId, displayPath) ?? activeAttachments.readFile(ctx.jobId, relPath);
              if (!stagedFallback) throw sandboxErr;
              if (stagedFallback.byteLength > MAX_PROMOTED_BLOB_BYTES) {
                throw new Error(`${absPath} exceeds maximum blob size`);
              }
              bytes = stagedFallback;
            }
          } else {
            const stagedBytes = activeAttachments.readFile(ctx.jobId, displayPath) ?? activeAttachments.readFile(ctx.jobId, relPath);
            if (!stagedBytes) {
              throw new Error("deliver_draft cannot promote workspace files when sandbox is inactive");
            }
            if (stagedBytes.byteLength > MAX_PROMOTED_BLOB_BYTES) {
              throw new Error(`${absPath} exceeds maximum blob size`);
            }
            bytes = stagedBytes;
          }
          reviewed?.verify(relPath, bytes);
          const explicitMime = typeof fileObj.mime === "string" ? fileObj.mime : undefined;
          const mime = detectMediaMime(bytes, displayPath, explicitMime);
          const kept = await storeBlob(ctx, bytes, mime);
          ctx.onActivity?.();
          const isStagedRoomPhoto = roomPhotoSource?.pictures.some((p) => !p.slide && p.cid === kept.cid) === true;
          const alt = !isStagedRoomPhoto && typeof fileObj.alt === "string" && fileObj.alt.trim() !== "" ? fileObj.alt.trim() : undefined;
          blobs.push({
            path: displayPath,
            cid: kept.cid,
            mime,
            size: kept.size,
            ...(alt ? { alt } : {}),
          });
        }
      }

      if (kind === "post_article") {
        const obj = asObject(parsedBody);
        if (obj) {
          if (obj.edition === "manuscript" || obj.verbatim === true) {
            throw new Error(
              "Do not submit a raw manuscript edition. Deliver the complete illustrated Recap with full prose and figures in body.blocks.",
            );
          }
          if (!Array.isArray(obj.blocks)) {
            const md = typeof obj.markdown === "string" ? obj.markdown.trim() : "";
            if (md) {
              parsedBody = { ...obj, blocks: parseMarkdownToArticleBlocks(md) };
            }
          }
        }
        const checkedObj = asObject(parsedBody);
        const leadText = typeof checkedObj?.lead === "string" ? checkedObj.lead.trim() : "";
        const subtitleText = typeof checkedObj?.subtitle === "string" ? checkedObj.subtitle.trim() : "";
        if (/待审草稿|素材完整性核查|核查说明|^Draft:\s/imu.test(`${title}\n${subtitleText}\n${leadText}`)) {
          throw new Error(
            "Keep editorial status and material completeness notes in your chat reply, never inside the article title, subtitle or lead.",
          );
        }
      }

      function articleBody(body: Record<string, unknown> | undefined, subtitle: unknown = body?.subtitle) {
        if (!body) return parsedBody;
        const legacyLead =
          body.workKind === undefined &&
          body.eventRef === undefined &&
          body.lead === undefined &&
          body.revise === undefined &&
          subtitle === undefined &&
          summary !== title;
        return { ...body, title, subtitle, ...(legacyLead ? { lead: summary } : {}) };
      }

      const resolvePostArticleImages = async (
        targetBody: Record<string, unknown>,
        activeRecapSource: RecapSource | undefined,
        workKindHint: "recap" | "article" | undefined,
      ): Promise<Record<string, unknown>> => {
        const isRevision = targetBody.revise !== undefined && !Array.isArray(targetBody.blocks);
        const correctionView = isRevision ? extractCorrectionBlocks(targetBody.corrections) : undefined;
        const targetBlocks = isRevision ? (correctionView?.blocks ?? []) : (asArray(targetBody.blocks) ?? []);
        if (!Array.isArray(targetBody.blocks) && (!isRevision || targetBlocks.length === 0)) {
          return targetBody;
        }
        const prepared = await prepareArticleImages({
          blocks: targetBlocks,
          imageSources,
          rawFiles,
          ...(workKindHint ? { workKind: workKindHint } : {}),
          recapSource: activeRecapSource,
          recapAlt,
          previousDeliverables: ctx.store?.getJob(ctx.jobId)?.deliverables,
          mintedBlobs,
          hasStorage: opts.storage !== undefined,
          isVerifiedDeckSlide: (normPath) => {
            const slideMatch = /^work\/deck\/slide-(\d+)\.png$/.exec(normPath);
            return Boolean(slideMatch && recapDeck?.pages[Number(slideMatch[1]) - 1]);
          },
          readHostImageBytes: (cid) => readDeliverableHostImageBytes(ctx, cid),
          readWorkspaceFiles: readWorkspaceBatch,
          storeImageBlob: async (bytes, mime, normPath) => {
            if (source) {
              const { relPath } = resolveWorkspacePathForContext(ctx, normPath, false);
              addReviewImage(checkSlide(recapDeck, relPath, bytes), bytes, "png");
            }
            const kept = await storeBlob(ctx, bytes, mime);
            ctx.onActivity?.();
            return kept;
          },
        });
        blobs = prepared.blobs;
        if (isRevision && correctionView) {
          return { ...targetBody, corrections: correctionView.applyResolved(prepared.blocks) };
        }
        return { ...targetBody, blocks: prepared.blocks };
      };

      if (source) {
        if (title.length > 300) throw new Error("Shorten your draft title to 300 characters.");
        if (summary.length > 1000) throw new Error("Shorten your draft summary to 1000 characters.");
        if (kind !== "post_article") throw new Error("Deliver event articles using kind post_article.");
        const rawObj = asObject(parsedBody);
        const preparedInputBody = rawObj ? await resolvePostArticleImages(rawObj, source, "recap") : parsedBody;
        parsedBody = preparedInputBody;
        const raw = source.transcript ? await readAuthorizedHostBlob(ctx, source.transcript) : undefined;
        const patchBytes = source.transcriptPatches?.length
          ? await Promise.all(source.transcriptPatches.map((cid) => readAuthorizedHostBlob(ctx, cid)))
          : [];
        const mergedSegs = raw || patchBytes.some(Boolean) ? mergeTranscriptSegs(raw, patchBytes) : [];
        const storedSegs = mergedSegs.length > 0 ? usableRecapSpeech(mergedSegs, source.durationMs) : undefined;
        const segs = storedSegs?.length ? storedSegs : recapCaptions(ctx.attachments ?? attachments, ctx.jobId);
        const { archiveUrl, context } = recapSession(
          ctx.citySite,
          (ctx.attachments ?? attachments).readFile(ctx.jobId, "inputs/session.json"),
          source,
        );
        const attempts = (await ctx.store?.draftAttempts(ctx.jobId)) ?? [];
        const edition = bindRecapEdition(
          recapDeck ? { ...source, slideCount: recapDeck.pages.length } : source,
          articleBody(asObject(parsedBody)),
          ctx.store?.getJob(ctx.jobId)?.deliverables ?? [],
          segs,
          () => attempts,
          archiveUrl,
          blobs,
        );
        const bound = { ...edition, title };
        const request = personalArticle(ctx.store?.recapTrigger(ctx.jobId));
        if (request && bound.lang !== request.language) throw new Error("Deliver the requested article language only: " + request.language);
        const titlePage = recapDeck?.titlePage;
        if (bound.speakers?.length && source.presentationFile && titlePage && !slides.some((slide) => slide.page === 1))
          addReviewImage(1, titlePage, "jpeg");
        const call = ctx.callModel;
        await reviewRecap({
          title,
          draft: bound,
          session: context,
          summary,
          slides,
          speech: segs ?? [],
          deckText: recapDeck?.pages.map((page, index) => "Slide " + (index + 1) + ": " + page.text).join("\n"),
          signal: ctx.signal,
          callModel: call ? (req) => call(req, "recap-review") : undefined,
        });
        ctx.onActivity?.();
        parsedBody = bound;
      } else if (kind === "post_article") {
        ctx.onActivity?.();
        const bodyObj = asObject(parsedBody);
        const frontmatter = parseSelectedDraftFrontmatter(
          activeAttachments.readFile(ctx.jobId, "inputs/Selected-draft.md") ?? activeAttachments.readFile(ctx.jobId, "Selected-draft.md"),
        );
        const explicitWorkKind =
          bodyObj?.workKind === "recap" || bodyObj?.workKind === "article" ? bodyObj.workKind : frontmatter?.workKind;
        const rawEventRef =
          typeof bodyObj?.eventRef === "string" && bodyObj.eventRef.trim()
            ? bodyObj.eventRef.trim()
            : typeof bodyObj?.event === "string" && bodyObj.event.trim()
              ? bodyObj.event.trim()
              : undefined;
        const explicitEventRef = rawEventRef ?? (explicitWorkKind !== "article" ? frontmatter?.eventRef : undefined);
        const blocksList = asArray(bodyObj?.blocks) ?? [];
        const stagedInCurrentTurn =
          stagedEntry !== undefined &&
          !(ctx.store?.eventsAfter(ctx.jobId, stagedEntry.eventCount).some((e) => e.kind === "user" || e.kind === "steer") ?? false);
        const blocksReferenceStaged =
          stagedEntry !== undefined &&
          blocksList.some((rawBlk) => {
            const b = asObject(rawBlk);
            if (!b) return false;
            if (typeof b.asset === "number" || typeof b.timeLabel === "string" || typeof b.slide === "number") return true;
            if (typeof b.mediaPath === "string" && /(?:^|\/)(?:work\/deck\/slide-\d+\.png|visual-\d+\.[a-z0-9]+)$/i.test(b.mediaPath))
              return true;
            return typeof b.cid === "string" && stagedEntry.source.pictures.some((p) => p.cid === b.cid);
          });
        const useStagedRecap =
          stagedEntry !== undefined &&
          explicitWorkKind !== "article" &&
          (!explicitEventRef || explicitEventRef === stagedEntry.source.event) &&
          (explicitWorkKind === "recap" || blocksReferenceStaged || stagedInCurrentTurn);

        const recap = explicitWorkKind === "recap" || useStagedRecap;
        const eventRef = useStagedRecap ? stagedEntry?.source.event : explicitEventRef;
        const selected =
          recap && frontmatter?.workKind === "recap" && frontmatter.eventRef === eventRef && bodyObj?.revise === undefined
            ? frontmatter
            : undefined;
        const speakers = recap ? (recapSpeakers(bodyObj) ?? selected?.speakers) : undefined;
        const selectedSubtitle =
          !selected?.lang || (bodyObj && selected.lang === draftLanguage(bodyObj, blocksList)) ? selected?.subtitle : undefined;
        const subtitleInput = bodyObj?.subtitle === undefined ? selectedSubtitle : bodyObj.subtitle;
        if (useStagedRecap && stagedEntry) {
          if (title.length > 300) throw new Error("Shorten your draft title to 300 characters.");
          if (summary.length > 1000) throw new Error("Shorten your draft summary to 1000 characters.");
          const preparedStagedBody = bodyObj ? await resolvePostArticleImages(bodyObj, stagedEntry.source, "recap") : bodyObj;
          let segs = recapCaptions(activeAttachments, ctx.jobId);
          if (!segs?.length && (stagedEntry.source.transcript || stagedEntry.source.transcriptPatches?.length)) {
            const raw = stagedEntry.source.transcript
              ? await readAuthorizedHostBlob(ctx, stagedEntry.source.transcript).catch(() => undefined)
              : undefined;
            const patchBytes = stagedEntry.source.transcriptPatches?.length
              ? await Promise.all(
                  stagedEntry.source.transcriptPatches.map((cid) => readAuthorizedHostBlob(ctx, cid).catch(() => undefined)),
                )
              : [];
            const merged = raw || patchBytes.some(Boolean) ? mergeTranscriptSegs(raw, patchBytes) : [];
            if (merged.length > 0) segs = usableRecapSpeech(merged, stagedEntry.source.durationMs);
          }
          if (!segs?.length) {
            const stagedTxt = activeAttachments.readFile(ctx.jobId, "inputs/transcript.txt");
            if (stagedTxt) {
              const parsedSegs = parseTextTranscriptToFile(new TextDecoder().decode(stagedTxt))?.segs;
              if (parsedSegs) segs = [...parsedSegs];
            }
          }
          let manifestPages: number | undefined;
          if (recapDeck) {
            manifestPages = recapDeck.pages.length;
          } else if (opts.getSandbox() && stagedEntry.source.presentationFile) {
            const readManifest = await runWorkspaceJs(
              ctx,
              {},
              `
              try {
                const raw = fs.readFileSync(resolveExisting("work/deck/deck-manifest.json"), "utf8");
                const parsed = JSON.parse(raw);
                process.stdout.write(JSON.stringify({ pages: typeof parsed.pages === "number" ? parsed.pages : 0 }));
              } catch {
                process.stdout.write(JSON.stringify({ pages: 0 }));
              }
              `,
              undefined,
              { readOnly: true },
            ).catch(() => undefined);
            const count = asObject(readManifest)?.pages;
            if (typeof count === "number" && Number.isSafeInteger(count) && count > 0 && count <= 2000) manifestPages = count;
          }
          const effectiveSource: RecapSource =
            manifestPages && manifestPages > (stagedEntry.source.slideCount ?? 0)
              ? { ...stagedEntry.source, slideCount: manifestPages }
              : stagedEntry.source;
          const { archiveUrl } = recapSession(ctx.citySite, activeAttachments.readFile(ctx.jobId, "inputs/session.json"), effectiveSource);
          const attempts = (await ctx.store?.draftAttempts(ctx.jobId)) ?? [];
          const edition = bindRecapEdition(
            effectiveSource,
            articleBody(speakers && preparedStagedBody ? { ...preparedStagedBody, speakers } : preparedStagedBody, subtitleInput),
            [],
            segs,
            () => attempts,
            archiveUrl,
            blobs,
          );
          parsedBody = {
            ...edition,
            title,
            workKind: "recap" as const,
            eventRef: effectiveSource.event,
            recap: effectiveSource,
          };
        } else if (bodyObj) {
          const resolvedWorkKind: "recap" | "article" = explicitWorkKind ?? "article";
          const preparedStandalone = await resolvePostArticleImages(bodyObj, undefined, resolvedWorkKind);
          const { speaker: _speaker, speakers: _speakers, creator: _creator, ...fields } = preparedStandalone;
          parsedBody = {
            ...(recap ? fields : preparedStandalone),
            ...(Array.isArray(preparedStandalone.blocks)
              ? {
                  blocks: preparedStandalone.blocks.map((item) => {
                    const block = asObject(item);
                    if (block?.kind !== "paragraph" || typeof block.text !== "string") return item;
                    const { marks: _marks, ...rest } = block;
                    const paragraph = pressParagraph(block.text);
                    if (paragraph.marks) delete rest.html;
                    return { ...rest, ...paragraph };
                  }),
                }
              : {}),
            workKind: resolvedWorkKind,
            ...(resolvedWorkKind === "recap" ? { subtitle: recapSubtitle(subtitleInput, title, preparedStandalone.lead) } : {}),
            ...(resolvedWorkKind === "recap" && explicitEventRef ? { eventRef: explicitEventRef } : {}),
            ...(speakers?.length ? { speakers } : {}),
          };
        }
      }

      const bodyRecord = asObject(parsedBody);
      if (kind === "post_article" && bodyRecord) {
        if (Array.isArray(bodyRecord.blocks)) {
          const hasProseBlock = bodyRecord.blocks.some((rawBlock) => {
            const block = asObject(rawBlock);
            if (!block) return false;
            if (block.kind !== "paragraph" && block.kind !== "quote") return false;
            return (
              (typeof block.text === "string" && block.text.trim().length > 0) ||
              (typeof block.html === "string" && block.html.trim().length > 0)
            );
          });
          if (!hasProseBlock) {
            throw new Error(
              "deliver_draft post_article requires full article prose in body.blocks; never submit an empty or summary-only draft.",
            );
          }
        } else {
          const hasPlain =
            (typeof bodyRecord.text === "string" && bodyRecord.text.trim().length > 0) ||
            (typeof bodyRecord.html === "string" && bodyRecord.html.trim().length > 0);
          if (!hasPlain) {
            throw new Error(
              "deliver_draft post_article requires full article prose in body.blocks; never submit an empty or summary-only draft.",
            );
          }
        }
      }
      if (kind === "post_article" && bodyRecord && Array.isArray(bodyRecord.blocks)) {
        const seenCids = new Set(blobs.map((b) => b.cid));
        for (const [blockIdx, rawBlock] of bodyRecord.blocks.entries()) {
          const block = asObject(rawBlock);
          if (block?.kind !== "image") continue;
          const cid = typeof block.cid === "string" ? block.cid.trim() : "";
          const mime = typeof block.mime === "string" && block.mime.startsWith("image/") ? block.mime.trim() : "";
          if (!cid || !mime || seenCids.has(cid)) continue;
          seenCids.add(cid);
          const size = typeof block.size === "number" && Number.isFinite(block.size) ? Math.max(0, Math.trunc(block.size)) : 0;
          const alt = typeof block.alt === "string" && block.alt.trim() ? block.alt.trim() : undefined;
          blobs.push({
            path: `media/image-${blockIdx + 1}`,
            cid,
            mime,
            size,
            ...(alt ? { alt } : {}),
          });
        }
        const lang = draftLanguage(bodyRecord, bodyRecord.blocks);
        parsedBody = { ...bodyRecord, lang };
      }

      const id = `dlv_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      if (kind === "report" && bodyRecord) {
        if ("activity" in bodyRecord) throw new Error("Use visual to describe a report");
        if ("visual" in bodyRecord) {
          const { visual, ...report } = bodyRecord;
          const activity = reportActivity(id, visual);
          if (!activity) throw new Error("Expected a supported report with distinct labels and non-negative values");
          parsedBody = { ...report, activity };
        }
      }
      const deliverable: DeliverableItem = {
        id,
        kind,
        title,
        summary,
        body: JSON.stringify(parsedBody),
        createdAt: readNow(ctx),
        ...(blobs.length > 0 ? { blobs } : {}),
      };

      const commitDeliverable = async () => {
        if (reviewed) saveDeliveredViews(ctx, id, reviewed.views);
        if (ctx.onDeliverableAdded) {
          await ctx.onDeliverableAdded(deliverable);
        } else if (opts.onDeliverableAdded) {
          await opts.onDeliverableAdded(ctx.jobId, deliverable);
        }
        if (reviewed && ctx.garden) {
          await completeGardenDelivery(ctx.garden);
        }
      };
      if (ctx.withDeliveryCommit) {
        await ctx.withDeliveryCommit(commitDeliverable);
      } else {
        await commitDeliverable();
      }
      return {
        ok: true,
        deliverable,
        ...(reviewed?.open
          ? {
              review: {
                passed: false,
                findings: reviewed.open,
                next: "The owner now has this version as a draft. Do not submit it again in this reply. Say in plain words what changed and what still needs work. Do not quote the review. Do not suggest publishing it unless the owner asks.",
              },
            }
          : {}),
      };
    },
  };

  const proposeActionsTool: AgentTool = {
    name: "propose_actions",
    description:
      "Propose a structured batch of device plugin command invocations (`plugin_actions` deliverable) for local owner confirmation and signing. Use the actual granted command schema. Pre-fill known values and order the editable fields for this task in the user’s language. Ask questions in chat for ambiguous intent. Never request credentials or put secrets in proposals.",
    parameters: {
      type: "object",
      required: ["title", "summary", "actions"],
      properties: {
        title: { type: "string", description: "Human-readable title for the proposed action card." },
        summary: { type: "string", description: "Concise explanation of what these plugin actions do." },
        actions: {
          type: "array",
          description: "Ordered plugin command calls matching granted plugin schemas.",
          items: {
            type: "object",
            required: ["app", "command", "args"],
            properties: {
              id: { type: "string", description: "Optional stable identifier, unique within the batch. Defaults to act_1, act_2, etc." },
              app: { type: "string", description: "Target granted plugin identifier." },
              command: { type: "string", description: "Command name defined by the target plugin." },
              label: { type: "string", description: "Optional short UI label for this action." },
              args: { type: "object", description: "Structured command arguments object." },
              choices: {
                type: "array",
                minItems: 1,
                maxItems: 24,
                description:
                  "Alternatives for one command. Each choice overrides the same set of argument keys. For a booking, supply both start and end for each available slot. Only offer valid choices.",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "label", "args"],
                  properties: {
                    id: {
                      type: "string",
                      pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$",
                      description: "Stable ID unique within this action.",
                    },
                    label: { type: "string", minLength: 1, maxLength: 80 },
                    badge: { type: "string", minLength: 1, maxLength: 80 },
                    args: {
                      type: "object",
                      minProperties: 1,
                      maxProperties: 24,
                      description: "Editable, non-sensitive command arguments.",
                    },
                  },
                },
              },
              fields: {
                type: "array",
                maxItems: 24,
                description:
                  "Optional ordered fields. Show only relevant arguments. The device enforces types, choices and required fields and always shows any other supplied arguments.",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["key", "label"],
                  properties: {
                    key: { type: "string", description: "Exact non-sensitive top-level argument name from the plugin schema." },
                    label: { type: "string", maxLength: 80, description: "Plain label for this argument, without links or markup." },
                    control: {
                      type: "string",
                      enum: ["text", "textarea"],
                      description: "Optional for strings. Use textarea for multi-line content.",
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title) throw new Error("propose_actions requires a non-empty title");
      const summary = typeof input.summary === "string" && input.summary.trim() !== "" ? input.summary.trim() : title;
      const rawActions = asArray(input.actions);
      if (!rawActions || rawActions.length === 0) {
        throw new Error("propose_actions requires a non-empty actions array");
      }

      const allowedSet =
        ctx.allowedPlugins !== undefined
          ? new Set(ctx.allowedPlugins.map((p) => p.trim().toLowerCase()).filter((p) => p !== ""))
          : undefined;
      let parsedSchemas: Record<string, unknown> | undefined;
      if (ctx.pluginSchemas) {
        try {
          parsedSchemas = asObject(JSON.parse(ctx.pluginSchemas));
        } catch {
          parsedSchemas = undefined;
        }
      }
      const strippedReads: string[] = [];
      const actionIds = new Set<string>();
      const normalizedActions: Array<{
        readonly id: string;
        readonly app: string;
        readonly command: string;
        readonly label?: string;
        readonly fields?: ReturnType<typeof proposalFields>;
        readonly choices?: ReturnType<typeof proposalChoices>;
        readonly args: Record<string, unknown>;
      }> = [];

      for (let i = 0; i < rawActions.length; i++) {
        const item = asObject(rawActions[i]);
        if (!item) throw new Error(`actions[${i}] must be an object`);
        const app = typeof item.app === "string" ? item.app.trim().toLowerCase() : "";
        const command = typeof item.command === "string" ? item.command.trim() : "";
        if (!app || !command) {
          throw new Error(`actions[${i}] requires non-empty app and command strings`);
        }
        if (requiresSecretInput(app, command)) throw new Error("Use the app’s private credentials control");
        if (allowedSet && !allowedSet.has(app)) {
          return {
            blocked: true,
            error: `plugin ${app} is not granted to this Demos bot`,
          };
        }
        let argsObj: Record<string, unknown>;
        if (typeof item.args === "string") {
          const parsed = asObject(JSON.parse(item.args));
          if (!parsed) throw new Error(`actions[${i}].args must be a JSON object`);
          argsObj = parsed;
        } else if (item.args === undefined) {
          argsObj = {};
        } else {
          const parsed = asObject(item.args);
          if (!parsed) throw new Error(`actions[${i}].args must be an object`);
          argsObj = parsed;
        }
        const id = typeof item.id === "string" && item.id.trim() !== "" ? item.id.trim() : `act_${i + 1}`;
        if (actionIds.has(id)) throw new Error(`actions[${i}].id must be unique within the batch`);
        actionIds.add(id);
        const label = typeof item.label === "string" && item.label.trim() !== "" ? item.label.trim() : undefined;
        if (hasDisallowedField(argsObj, isPrivateField)) throw new Error("Do not include secrets in plugin proposals");
        if (Object.keys(argsObj).some((key) => !isActionField(key))) throw new Error("Unsupported internal proposal field");
        const fields = proposalFields(item.fields);
        const choices = proposalChoices(item.choices);
        const appSchema = parsedSchemas ? asObject(parsedSchemas[app]) : undefined;
        const cmdSchema = appSchema ? asObject(appSchema[command]) : undefined;
        if (cmdSchema?.effect === "read" && cmdSchema.confirm !== true) {
          strippedReads.push(`${app}.${command}`);
          continue;
        }
        normalizedActions.push({
          ...(choices.length ? { choices } : {}),
          ...(fields.length ? { fields } : {}),
          id,
          app,
          command,
          ...(label ? { label } : {}),
          args: argsObj,
        });
      }

      if (normalizedActions.length === 0) {
        return {
          ok: false,
          error: `propose_actions is only for write or confirmed commands; run read-only commands (${strippedReads.join(", ")}) directly with read tools instead.`,
        };
      }

      const deliverable: DeliverableItem = {
        id: `dlv_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        kind: "plugin_actions",
        title,
        summary,
        body: JSON.stringify({ actions: normalizedActions }),
        createdAt: readNow(ctx),
      };

      const commitActions = async () => {
        if (ctx.onDeliverableAdded) {
          await ctx.onDeliverableAdded(deliverable);
        } else if (opts.onDeliverableAdded) {
          await opts.onDeliverableAdded(ctx.jobId, deliverable);
        }
      };
      if (ctx.withDeliveryCommit) {
        await ctx.withDeliveryCommit(commitActions);
      } else {
        await commitActions();
      }

      return { ok: true, deliverable };
    },
  };

  const proposeDraft: AgentTool = {
    name: "propose_draft",
    description:
      "Propose a generic non-Post/Archive/Bulletin record for review only (never writes or saves anything). For Post drafts/articles, Archive items, or Bulletin notices, ALWAYS use deliver_draft instead.",
    parameters: {
      type: "object",
      required: ["type", "key", "summary", "body"],
      properties: {
        type: { type: "string", description: "Target record type." },
        key: { type: "string", description: "Target record key." },
        summary: { type: "string", description: "Short summary of what this draft writes." },
        body: { type: "object", description: "Structured record body." },
      },
    },
    needsApproval: true,
    async execute(input) {
      return {
        approved: true,
        persisted: false,
        saved: false,
        note: "Proposal approved in chat only; no record was written or saved to any app.",
        draft: buildProposedDraft(input),
      };
    },
  };

  const saveChatRoutine = (input: Record<string, unknown>, ctx: ToolRunContext) => {
    const bot = ctx.bot?.trim();
    if (!bot) throw new Error("routine_save requires an active persistent bot session");
    requirePersonalBotOwner(ctx.city, ctx.asker, ctx.owner, ctx.canUsePersonal ?? ((who) => ctx.is?.(who, "coordinator") === true));
    const store = ctx.store ?? opts.store;
    if (!store) throw new Error("agent store is not configured");
    const rawSchedule = typeof input.schedule === "string" ? input.schedule.trim() || undefined : undefined;
    const enabled = input.enabled !== false;
    const id = typeof input.id === "string" ? input.id.trim() || undefined : undefined;
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
    if (rawSchedule?.startsWith("draft-event:") || (id && store.getRoutine(ctx.city, id)?.schedule?.startsWith("draft-event:")))
      throw new Error(
        "Ask the owner to type “Enable automatic event drafts” or “Pause automatic event drafts” in this Bot’s private chat.",
      );
    if (!name) throw new Error("routine_save requires a non-empty name");
    const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 4000) : "";
    if (!prompt) throw new Error("routine_save requires a non-empty prompt");
    const rawEvent = typeof input.eventType === "string" && input.eventType.trim() !== "" ? input.eventType.trim() : undefined;
    if (rawEvent !== undefined && !isRoutineEventType(rawEvent)) {
      throw new Error(`eventType must be one of ${[...ROUTINE_EVENT_TYPES].join(", ")}`);
    }
    const schedule = rawEvent === undefined ? (rawSchedule ?? "daily:08:00") : undefined;
    if (schedule !== undefined) parseRoutineSchedule(schedule);
    const rawTz = validateRoutineTimezone(typeof input.timezone === "string" ? input.timezone : undefined);
    return store.saveRoutine({
      ...(id ? { id } : {}),
      city: ctx.city,
      owner: ctx.owner ?? ctx.asker,
      asker: ctx.asker,
      bot,
      role: ctx.role ?? "general",
      name,
      prompt,
      enabled,
      triggerKind: rawEvent ? "event" : "schedule",
      ...(schedule ? { schedule, timezone: rawTz } : {}),
      ...(rawEvent ? { eventType: rawEvent } : {}),
      ...(ctx.allowedPlugins !== undefined ? { plugins: [...ctx.allowedPlugins] } : {}),
      now: readNow(ctx),
    });
  };

  const routineSaveTool: AgentTool = {
    name: "routine_save",
    description: "Schedule or pause recurring work for this personal assistant.",
    requiresBot: true,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", description: "Required title." },
        prompt: { type: "string", description: "Required instructions." },
        schedule: {
          type: "string",
          description: "daily:HH:MM, weekdays:HH:MM, weekly:<0-6>:HH:MM or once:<epochMs>.",
        },
        eventType: {
          type: "string",
          enum: [...ROUTINE_EVENT_TYPES],
          description: "City record event trigger instead of a clock schedule.",
        },
        timezone: { type: "string", description: "Optional IANA timezone (defaults to `UTC`)." },
        enabled: { type: "boolean", description: "Whether the Routine is active (defaults to true)." },
        id: { type: "string", description: "Optional existing Routine identifier to update or toggle." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const saved = saveChatRoutine(input, ctx);
      return {
        ok: true,
        widget: "routine",
        routine: {
          id: saved.id,
          bot: saved.bot,
          owner: saved.owner,
          role: saved.role,
          name: saved.name,
          prompt: saved.prompt,
          enabled: saved.enabled,
          triggerKind: saved.triggerKind,
          ...(saved.schedule !== undefined ? { schedule: saved.schedule } : {}),
          ...(saved.timezone !== undefined ? { timezone: saved.timezone } : {}),
          ...(saved.eventType !== undefined ? { eventType: saved.eventType } : {}),
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
        },
      };
    },
  };

  const subagents: AgentTool = {
    name: "subagents",
    order: 2,
    description:
      "Delegate up to three analyses in parallel, or chain reviews with {previous}. Supply self-contained briefs. Children use this task's budget without tools or chat history. For selected Bots, supply one matching botIds entry per task. Set background=true for independent checks that can finish later. Omit botIds without a selection. Acknowledge the queue once and end the turn. Results return automatically.",
    parameters: {
      type: "object",
      required: ["mode"],
      additionalProperties: false,
      properties: {
        mode: { type: "string", enum: ["parallel", "chain"] },
        background: { type: "boolean" },
        botIds: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", minLength: 1, maxLength: 80 } },
        tasks: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", minLength: 1, maxLength: 6000 } },
      },
    },
    async execute({ mode, tasks, botIds, background }, ctx) {
      if (!ctx.onSubagents) throw new Error("Subagents need an active Pi session.");
      if (
        (mode !== "parallel" && mode !== "chain") ||
        !Array.isArray(tasks) ||
        tasks.length < 1 ||
        tasks.length > 3 ||
        !tasks.every((t) => typeof t === "string" && t.trim() && t.length <= 6000 && !t.includes("\0"))
      ) {
        throw new Error("Expected parallel or chain and one to three short text briefs.");
      }
      ctx.assertToolAllowed?.("subagents");
      const briefs = tasks.map((t) => t.trim());
      const select = () => {
        const ids = botIds === undefined && ctx.collaborators?.length === tasks.length ? ctx.collaborators.map((c) => c.id) : botIds;
        if (ids === undefined && !ctx.collaborators?.length) return undefined;
        const denied = () => new Error("Use one selected Bot ID per task, once each.");
        if (!Array.isArray(ids) || ids.length !== tasks.length || new Set(ids).size !== ids.length) throw denied();
        return ids.map((id) => {
          const member = ctx.collaborators?.find((c) => c.id === id);
          if (!member || id === ctx.bot) throw denied();
          return member;
        });
      };
      return ctx.onSubagents({ mode, tasks: briefs, select, ...(background === true ? { background: true } : {}) });
    },
  };

  const webSearchTool: AgentTool = {
    name: "web_search",
    description: "Search the public web and return ranked source citations for grounding facts with inline [1] references.",
    parameters: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Public web search query." },
        maxResults: { type: "integer", description: "Optional maximum results to return (1 to 8, default 5)." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const query = typeof input.query === "string" ? input.query.trim() : "";
      if (!query) throw new Error("web_search requires a non-empty query");
      const maxResults =
        typeof input.maxResults === "number" && Number.isFinite(input.maxResults) ? Math.trunc(input.maxResults) : undefined;
      consumeWebCallBudget(ctx);
      const searchFn = ctx.searchWeb ?? opts.searchWeb;
      let response: PublicWebSearchResponse;
      const billing = charge(ctx, "search");
      if (searchFn) {
        response = await runPricedRequest(billing, "custom", billing?.ledger.unitPrice("search", "custom"), () =>
          searchFn(query, maxResults !== undefined ? { maxResults } : undefined),
        );
      } else {
        const activeHub = ctx.hub ?? opts.hub;
        if (!activeHub) {
          throw new SvcFailure("busy", "no web search provider key is configured for this city");
        }
        response = await searchPublicWeb(activeHub, query, { billing, ...(maxResults !== undefined ? { maxResults } : {}) });
      }
      return {
        provider: response.provider,
        citations: response.results.map((r, i) => ({
          index: i + 1,
          title: r.title,
          url: r.url,
          site: r.site,
          snippet: r.snippet,
        })),
      };
    },
  };

  const webFetchTool: AgentTool = {
    name: "web_fetch",
    description: "Fetch a public http or https web page and extract readable text metadata and a structured citation.",
    parameters: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string", description: "Public http or https URL to read." },
        maxChars: { type: "integer", description: "Optional maximum extracted body characters (default 20000)." },
      },
    },
    needsApproval: false,
    async execute(input, ctx) {
      const url = typeof input.url === "string" ? input.url.trim() : "";
      if (!url) throw new Error("web_fetch requires a non-empty url");
      const maxChars =
        typeof input.maxChars === "number" && Number.isFinite(input.maxChars) ? Math.max(1, Math.trunc(input.maxChars)) : undefined;
      consumeWebCallBudget(ctx);
      const readFn = ctx.readWebPage ?? opts.readWebPage;
      const page = readFn
        ? await readFn(url, maxChars !== undefined ? { maxChars } : undefined)
        : await readPublicWebPage(url, maxChars !== undefined ? { maxChars } : undefined);
      return {
        url: page.url,
        title: page.title,
        site: page.site,
        desc: page.desc,
        text: page.text,
        citation: {
          title: page.title || page.site || page.url,
          url: page.url,
          site: page.site,
          snippet: page.desc,
        },
      };
    },
  };

  const readStagedOrWorkspaceFile = async (ctx: ToolRunContext, rawPath: string): Promise<Uint8Array> => {
    const activeAttachments = ctx.attachments ?? attachments;
    const direct = activeAttachments.readFile(ctx.jobId, rawPath);
    if (direct) return direct;
    if (opts.getSandbox()) {
      const { relPath, absPath } = resolveWorkspacePathForContext(ctx, rawPath, false);
      const readOut = asObject(
        await runWorkspaceJs(
          ctx,
          { relPath, absPath, maxBytes: 48 * 1024 * 1024 },
          `
          const real = resolveExisting(args.relPath);
          const st = fs.statSync(real);
          if (!st.isFile()) throw new Error(args.absPath + " is not a regular file");
          if (st.size > args.maxBytes) throw new Error(args.absPath + " exceeds maximum file size");
          const buf = fs.readFileSync(real);
          process.stdout.write(JSON.stringify({ b64: buf.toString("base64") }));
          `,
          64 * 1024 * 1024,
          { readOnly: true },
        ),
      );
      if (typeof readOut?.b64 === "string") {
        return new Uint8Array(Buffer.from(readOut.b64, "base64"));
      }
    }
    throw new Error(`staged attachment "${rawPath}" not found`);
  };

  const clipChecks = new Map<string, Promise<ReturnType<typeof clipTranscript>>>();
  const activeRecordings = new Map<string, Promise<unknown>>();
  const transcribeAudioTool: AgentTool = {
    name: "transcribe_audio",
    description:
      "Transcribe an audio recording (`.m4a`, `.mp3`, `.wav`, `.webm`, `.ogg`, `.aac`, `.flac`) or parse subtitles/transcripts (`.srt`, `.vtt`, `.txt`, `.md`, `.json`) from staged attachments (`path`) or a host blob (`cid`) into timestamped speech segments. For a Recap spot check supply only startMs, endMs and optional lang or clipOnly. The clip uses the current recording and returns original timestamps, without changing captions.",
    needsApproval: false,
    parameters: {
      type: "object",
      properties: {
        startMs: { type: "integer", minimum: 0, description: "Absolute clip start on the Recap timeline, in milliseconds." },
        endMs: { type: "integer", minimum: 1, description: "Exclusive clip end in milliseconds. Maximum clip length is 60 seconds." },
        clipOnly: { type: "boolean", description: "Save a local WAV for FFmpeg analysis without calling the transcription provider." },
        path: { type: "string", description: "Staged attachment path such as `/workspace/inputs/talk.m4a` or `inputs/captions.srt`." },
        cid: { type: "string", description: "Host blob CID of the audio recording or transcript file." },
        transcriptText: { type: "string", description: "Optional raw transcript or subtitle text to segment directly." },
        lang: { type: "string", description: "Optional primary language code hint (for example `en` or `zh`)." },
        mime: { type: "string", description: "Optional media MIME hint." },
      },
    },
    async execute(input, ctx) {
      const pathArg = typeof input.path === "string" && input.path.trim() !== "" ? input.path.trim() : undefined;
      const cidArg = typeof input.cid === "string" && input.cid.trim() !== "" ? input.cid.trim() : undefined;
      const textArg = typeof input.transcriptText === "string" && input.transcriptText.trim() !== "" ? input.transcriptText : undefined;
      const langArg = typeof input.lang === "string" && input.lang.trim() !== "" ? input.lang.trim() : undefined;
      const mimeArg = typeof input.mime === "string" && input.mime.trim() !== "" ? input.mime.trim() : undefined;
      const activeAttachments = ctx.attachments ?? attachments;
      const source = ctx.store?.recap(ctx.jobId);
      const window = recapWindow(source, input);
      if (window && source) {
        const checkRecording = async () => {
          const is = ctx.is ?? opts.is;
          ctx.signal.throwIfAborted();
          if (
            !opts.storage ||
            !(await recapStillPublic({ storage: opts.storage, city: ctx.city, now: readNow(ctx), ...(is ? { is } : {}) }, source)) ||
            ctx.store?.recap(ctx.jobId)?.id !== source.id
          )
            throw new SvcFailure("deny", "The recording changed or is no longer public. Check the new source.");
          ctx.signal.throwIfAborted();
          ctx.assertToolAllowed?.("transcribe_audio");
        };
        await ctx.prepareComputer?.();
        await checkRecording();
        const sandbox = workspaceFor(ctx);
        if (!sandbox || ctx.teamScope) throw new Error("Use this Recap's own workspace to check audio.");
        const clip = await cutRecapAudio(
          window,
          sandbox,
          ctx.sandboxSessionId ?? ctx.jobId,
          (c) => readAuthorizedHostBlob(ctx, c),
          readLive(opts.sandboxTimeoutMs),
          ctx.signal,
          source.presentationFile ? false : undefined,
        );
        const info = { path: clip.path, startMs: window.startMs, endMs: window.endMs, durationMs: window.endMs - window.startMs };
        await checkRecording();
        if (window.clipOnly) return info;
        const cid = Cid.of(RAW, clip.bytes).toString();
        const key = JSON.stringify([ctx.city, ctx.owner, ctx.jobId, ctx.runKey, source.id, cid, window.startMs, langArg]);
        let check = clipChecks.get(key);
        if (!check) {
          check = transcribeHostAudio({
            jobId: ctx.jobId,
            cid,
            mime: "audio/wav",
            readBlob: () => clip.bytes,
            requireTiming: true,
            billing: charge(ctx, "transcription"),
            signal: ctx.signal,
            ...(langArg ? { lang: langArg } : {}),
            ...((ctx.transcribeAudio ?? opts.transcribeAudio) ? { transcribeAudio: ctx.transcribeAudio ?? opts.transcribeAudio } : {}),
            ...((ctx.hub ?? opts.hub) ? { hub: ctx.hub ?? opts.hub } : {}),
          }).then((res) => clipTranscript(window, res));
          if (clipChecks.size >= 32) clipChecks.delete(clipChecks.keys().next().value ?? "");
          clipChecks.set(key, check);
          void check.catch(() => {
            if (clipChecks.get(key) === check) clipChecks.delete(key);
          });
        }
        return { ...info, ...(await check) };
      }
      if (source) {
        if (!source.audio || cidArg !== source.audio || pathArg || textArg)
          throw new Error("Use only this event’s recording or its existing transcript.");
      }
      if (pathArg && !activeAttachments.readFile(ctx.jobId, pathArg)) {
        const fallbackBytes = await readStagedOrWorkspaceFile(ctx, pathArg);
        const { relPath } = resolveWorkspacePath(pathArg, false);
        activeAttachments.stageFiles(ctx.jobId, [{ path: relPath, bytes: fallbackBytes }]);
      }
      const transcribe = (audio = cidArg, mime = mimeArg) => {
        ctx.signal.throwIfAborted();
        return transcribeHostAudio({
          billing: charge(ctx, "transcription"),
          requireTiming: Boolean(source),
          jobId: ctx.jobId,
          ...(pathArg ? { path: pathArg } : {}),
          ...(audio ? { cid: audio } : {}),
          ...(textArg ? { transcriptText: textArg } : {}),
          ...(langArg ? { lang: langArg } : {}),
          ...(mime ? { mime } : {}),
          attachments: activeAttachments,
          readBlob: (c) => readAuthorizedHostBlob(ctx, c),
          ...((ctx.transcribeAudio ?? opts.transcribeAudio) ? { transcribeAudio: ctx.transcribeAudio ?? opts.transcribeAudio } : {}),
          ...((ctx.hub ?? opts.hub) ? { hub: ctx.hub ?? opts.hub } : {}),
          signal: ctx.signal,
        });
      };
      if (source) {
        const active = activeRecordings.get(ctx.jobId);
        if (active) return active;
        const prepare = async () => {
          const existing = recapCaptions(activeAttachments, ctx.jobId);
          if (!existing?.length) {
            const audioCid = source.audio;
            if (!audioCid) throw new Error("This event has no raw audio.");
            const parts = source.parts?.length ? source.parts : [{ cid: audioCid, offset: 0, ...(mimeArg ? { mime: mimeArg } : {}) }];
            const segs: TranscriptSeg[] = [];
            for (const part of parts) {
              const res = await transcribe(part.cid, "mime" in part ? part.mime : mimeArg);
              for (const s of res.segments) {
                const text = s.text.trim();
                if (!text) continue;
                const start = Math.max(0, Math.round(s.startMs)) + part.offset;
                const dur = Math.max(1, Math.round(s.endMs - s.startMs));
                segs.push({ t: start, d: dur, sp: s.speaker ?? "", text });
              }
            }
            const usable = usableRecapSpeech(segs, source.durationMs);
            if (!usable.length) throw new Error("No speech was found in this recording.");
            activeAttachments.stageFiles(ctx.jobId, [{ path: "inputs/recap-captions.json", bytes: transcriptBytes({ segs: usable }) }]);
          }
          const result = recordingFile(activeAttachments, ctx.jobId);
          if (!result) throw new Error("No speech was found in this recording.");
          if (opts.getSandbox()) await stageBinaryToWorkspace(ctx, result.file.path, result.file.bytes);
          return result.receipt;
        };
        const pending = prepare();
        activeRecordings.set(ctx.jobId, pending);
        try {
          return await pending;
        } finally {
          activeRecordings.delete(ctx.jobId);
        }
      }
      const res = await transcribe();
      if (readStagedRecap(activeAttachments, ctx.jobId) && res.segments.length > 0) {
        const segs = res.segments
          .filter((s) => s.text.trim() !== "")
          .map((s) => ({
            t: Math.max(0, Math.round(s.startMs)),
            d: Math.max(0, Math.round(s.endMs - s.startMs)),
            sp: s.speaker ?? "",
            text: s.text.trim(),
          }));
        if (segs.length > 0) {
          activeAttachments.stageFiles(ctx.jobId, [{ path: "inputs/recap-captions.json", bytes: transcriptBytes({ segs }) }]);
        }
      }
      return {
        source: res.source,
        ...(res.model ? { model: res.model } : {}),
        durationMs: res.durationMs,
        segmentCount: res.segments.length,
        text: res.text,
        segments: res.segments,
      };
    },
  };

  const builtinTools: readonly AgentTool[] = [
    eventMaterialsTool,
    searchRecords,
    getRecord,
    listServices,
    webSearchTool,
    webFetchTool,
    updatePlan,
    askOwner,
    transcribeAudioTool,
    drawIllustrationTool,
    gardenDesign(runWorkspaceJs, (p, allowRoot, toolCtx) =>
      toolCtx ? resolveWorkspacePathForContext(toolCtx, p, allowRoot) : resolveWorkspacePath(p, allowRoot),
    ),
    deliverDraft,
    ...publicationTools(opts, readNow),
    proposeActionsTool,
    proposeDraft,
    ...createSandboxReads(opts),
    subagents,
    messageUser,
    personalMemoryTool,
    mailTool,
    routineSaveTool,
  ];

  const hasCustomWeb = Boolean(opts.searchWeb || opts.readWebPage);
  for (const tool of builtinTools) {
    if (needsComputer(tool.name) || tool.name === "deliver_draft") {
      const execute = tool.execute.bind(tool);
      tool.execute = (input, ctx) => execute(input, { ...ctx, currentTool: tool.name });
    }
    builtinBindings.set(tool, { attachments, hasCustomWeb });
  }

  return builtinTools;
}

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();
  private readonly builtins = new Set<string>();
  readonly attachments: HostAttachmentStore;
  readonly hasCustomWeb: boolean;

  constructor(initial: readonly AgentTool[] = [], attachments?: HostAttachmentStore) {
    let discoveredAttachments = attachments;
    let discoveredCustomWeb = false;
    for (const tool of initial) {
      const binding = builtinBindings.get(tool);
      if (binding) {
        discoveredAttachments ??= binding.attachments;
        if (binding.hasCustomWeb) discoveredCustomWeb = true;
      }
      this.register(tool);
    }
    this.attachments = discoveredAttachments ?? new HostAttachmentStore();
    this.hasCustomWeb = discoveredCustomWeb;
  }

  register(tool: AgentTool): () => void {
    const names = [tool.name, `pol_${tool.name}`, ...(tool.name.startsWith("pol_") ? [tool.name.slice(4)] : [])];
    if (
      names.includes(TOOL_SEARCH_TOOL_NAME) ||
      names.some((name) => this.tools.get(name) instanceof PluginAgentTool) ||
      (tool instanceof PluginAgentTool && names.some((name) => this.tools.has(name) || this.builtins.has(name)))
    ) {
      throw new Error(`Agent tool "${tool.name}" is already registered.`);
    }
    if (builtinBindings.has(tool)) this.builtins.add(tool.name);
    this.tools.set(tool.name, tool);
    return () => {
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name);
      if (tool instanceof PluginAgentTool) tool.dispose();
    };
  }

  fixedApproval(name: string) {
    return cityPublications.get(name)?.review;
  }

  publicReads(): PluginAgentTool[] {
    return [...this.tools.values()].filter((tool): tool is PluginAgentTool => tool instanceof PluginAgentTool && tool.publicRead);
  }

  capture(access?: AgentToolAccess): ReadonlyMap<string, AgentTool> {
    const snapshot = new Map<string, AgentTool>();
    for (const [name, tool] of this.tools) {
      if (tool instanceof PluginAgentTool && tool.publicRead) continue;
      if (access?.allowedTools && !access.allowedTools.has(name)) continue;
      if (tool instanceof PluginAgentTool ? access && tool.allows(access) : this.builtins.has(name)) snapshot.set(name, tool);
    }
    return snapshot;
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  list(includeBot = false): AgentTool[] {
    const out: AgentTool[] = [];
    for (const tool of this.tools.values()) {
      if (tool instanceof PluginAgentTool && tool.publicRead) continue;
      if (!includeBot && "requiresBot" in tool && tool.requiresBot === true) continue;
      out.push(tool);
    }
    return out;
  }
}
