// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407:
// consolidated pure context types and constants from @rakazo/contracts, @rakazo/adapter-kit,
// @rakazo/core, and pi-local-provider-id.ts for standalone vendor use without Prisma/zod deps.

/** Connection-declared capabilities; omission means unknown, not a provider default. */
export interface CacheCapabilities {
  retentionMs?: number | undefined;
  minimumTokens?: number | undefined;
  scope: "account" | "connection";
  retentionMode?: "none" | "short" | "long" | undefined;
  inputCostPerMillion?: number | undefined;
  readCostPerMillion?: number | undefined;
  writeCostPerMillion?: number | undefined;
}

export type AgentContextStrategy = "current" | "retrieval" | "snapshots" | "cache-aware";

export const DEFAULT_CONTEXT_STRATEGY: AgentContextStrategy = "retrieval";

export interface ConnectorTool {
  name: string;
  deferred?: boolean | undefined;
  providerName?: string | undefined;
  previousName?: string | undefined;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean | undefined;
  toolDiscovery?: boolean | undefined;
  explicitApproval?: boolean | undefined;
  label?: string | undefined;
}

/** Servers whose tool results must stay whole. Ids cover catalog ids; slugs cover tool names. */
export interface VerbatimMcpServers {
  ids: readonly string[];
  slugs: readonly string[];
}

export interface AdapterContext {
  signal?: AbortSignal | undefined;
  operationId?: string | undefined;
  traceId?: string | undefined;
  spaceId?: string | undefined;
  userId?: string | undefined;
  botId?: string | undefined;
  runId?: string | undefined;
}

/** Provider-neutral per-call measurements. Null means unavailable, never free/zero. */
export interface AgentUsage {
  providerRequestId?: string | null | undefined;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens?: number | null | undefined;
  cacheWriteTokens?: number | null | undefined;
  cacheWrite1hTokens?: number | null | undefined;
  reasoningTokens?: number | null | undefined;
  totalTokens?: number | null | undefined;
}

export interface AgentHistoryEntry {
  id?: string | undefined;
  createdAt?: string | undefined;
  role: "user" | "assistant" | "system";
  content: string;
  speaker?: string | undefined;
}

export interface AgentRunModel {
  cacheCapabilities?: CacheCapabilities | undefined;
  provider: string;
  id: string;
  connectionId?: string | undefined;
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  headers?: Record<string, string> | undefined;
  reasoning?: boolean | undefined;
  acceptsImages?: boolean | undefined;
  maxImagesPerPrompt?: number | undefined;
  maxTokens?: number | undefined;
  contextWindow?: number | undefined;
  oauth?: { credential?: unknown } | undefined;
}

export interface AgentRunRequest {
  contextStrategy?: AgentContextStrategy | undefined;
  recentRoutineHistory?: boolean | undefined;
  contextBudgetTokens?: number | undefined;
  verbatimMcpServers?: VerbatimMcpServers | undefined;
  botId: string;
  threadId: string;
  runId?: string | undefined;
  prompt: string;
  instructions: string;
  history: AgentHistoryEntry[];
  tools: readonly (Pick<ConnectorTool, "name"> & Partial<Omit<ConnectorTool, "name">>)[];
  model: AgentRunModel;
  turnCheckpoint?: string | undefined;
  executeTool?:
    | ((
        name: string,
        args: Record<string, unknown>,
        executionId: string,
        ...rest: readonly unknown[]
      ) => Promise<unknown>)
    | undefined;
}

/** Default for attachments; base64 expands payload by 4/3. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MAX_BASE64_LENGTH = Math.ceil(ATTACHMENT_MAX_BYTES / 3) * 4;

/** Default maximum number of completion tokens for an OpenAI-compatible connection. */
export const DEFAULT_MODEL_MAX_TOKENS = 4_096;

export const OPENAI_COMPATIBLE_PROVIDER_ID = "openai-compatible";

/** Local OpenAI-compatible model server (Ollama, LM Studio, llama.cpp, MLX). */
export const LOCAL_PROVIDER_ID = "local";

/** `off` declares that the local server does not cache prompts. */
export const LOCAL_PROMPT_CACHE_ENV = "RAKAZO_LOCAL_PROMPT_CACHE";

/** Stands in for the opening turn when the window starts on a bot message (Bedrock needs a user first). */
export const CONVERSATION_START = "[Conversation start]";

/** The bot's instructions and tools alone do not fit the selected model's context window. */
export const MODEL_CONTEXT_TOO_SMALL_ERROR =
  "This model's context window is too small. Choose another model.";

export const MODEL_REQUIRED_CONTEXT_ERROR =
  "This request is too large for the model. Send less content or choose a model with a larger context window.";

/** An MCP server asked to keep tool results whole, and one result still does not fit. */
export const VERBATIM_TOOL_RESULT_TOO_LARGE_ERROR =
  "This server's tool result does not fit the model. Turn off Keep tool results whole for that server, or choose another model.";

const MODEL_IMAGE_LIMIT_ERROR =
  "This model's image limit is {limit}. Send fewer images or choose another model.";

/** The user's own images in one request outnumber the selected model's image limit. */
export function modelImageLimitError(limit: number): string {
  return MODEL_IMAGE_LIMIT_ERROR.replace("{limit}", String(limit));
}

/** Whether the operator declared that the server behind `providerId` does not cache prompts. */
export function promptCacheDeclaredOff(
  providerId: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    providerId === LOCAL_PROVIDER_ID && env[LOCAL_PROMPT_CACHE_ENV]?.trim().toLowerCase() === "off"
  );
}
