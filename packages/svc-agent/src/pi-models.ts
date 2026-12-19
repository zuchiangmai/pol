import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  calculateCost,
  createAssistantMessageEventStream,
  createModels,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Message,
  type Model,
  type ModelCost,
  type Models,
  type Provider,
  type SimpleStreamOptions,
  type StreamOptions,
  type TextContent,
  type ThinkingContent,
  type ToolCall,
  ToolCallArgumentsStream,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import { stream as streamAnthropic, streamSimple as streamSimpleAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as streamGoogle, streamSimple as streamSimpleGoogle } from "@earendil-works/pi-ai/api/google-generative-ai";
import {
  stream as streamOpenAICompletions,
  streamSimple as streamSimpleOpenAICompletions,
} from "@earendil-works/pi-ai/api/openai-completions";
import {
  type AiBilling,
  type AiBudget,
  type AiSlot,
  asObject,
  type CustomProviderDef,
  type Meter,
  MODEL_STREAM_IDLE_TIMEOUT_MESSAGE,
  MODEL_STREAM_IDLE_TIMEOUT_MS,
  MODEL_STREAM_TIMEOUT_MS,
  type ModelUsage,
  modelMetadata,
  modelStreamIdleWatchdog,
  PROVIDER_BY_ID,
  REASONING_MODEL_MAX_TOKENS,
  type RoutedChatMessage,
  type RoutedChatRequest,
  type RoutedToolCallDelta,
  readMeterNumber,
  reliableProviderStreams,
  resolveCompletionMaxTokens,
} from "@pol/svc-kit";
import { READ_TOOL_RESULT } from "rakazo-context";
import { OMITTED_TOOL_IMAGE_CONTENT, SYNTHETIC_TOOL_IMAGE_CONTENT } from "./memory-revisions.ts";

export type PolPiKnownApi = "openai-completions" | "anthropic-messages" | "google-generative-ai";

export const DEFAULT_POL_PI_PROVIDER_ID = "deepseek";
export const MAX_TOOL_RESULT_IMAGE_MESSAGES = 2;

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
const MIN_CONTEXT_WINDOW_TOKENS = 4_096;
const MAX_CONTEXT_WINDOW_TOKENS = 10_000_000;
const ALL_SLOTS: readonly AiSlot[] = ["main", "fast", "vision", "writing", "assistant", "curation", "operations"];

export interface AgentChatRequest extends Pick<RoutedChatRequest, "liveDraft" | "onAttempt" | "idleTimeoutMs"> {
  readonly messages: readonly RoutedChatMessage[];
  readonly slot: AiSlot;
  readonly maxTokens: number;
  readonly explicitMaxTokens?: boolean;
  readonly think: boolean;
  readonly tools?: readonly PolPiToolDefinitionWire[];
  readonly timeoutMs?: number;
  readonly user: string;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string) => void;
  readonly onThinkingDelta?: (delta: string, signature?: string) => void;
  readonly onToolCallDelta?: (delta: RoutedToolCallDelta) => void;
  readonly onTextDelta?: (draftText: string) => void;
}

export interface AgentChatOptions {
  readonly billing?: AiBilling;
  readonly onDelta?: (delta: string) => void;
  readonly onThinkingDelta?: (delta: string, signature?: string) => void;
  readonly onToolCallDelta?: (delta: RoutedToolCallDelta) => void;
}

export interface AgentChatAnswer {
  readonly text: string;
  readonly thinking?: readonly ThinkingContent[];
  readonly calls?: readonly unknown[];
  readonly model: string;
  readonly tokens: number;
  readonly usage?: ModelUsage;
  readonly cut: boolean;
}

export interface AgentCompleter {
  readonly provider: string;
  readonly model: string;
  readonly metersAttempts?: boolean;
  chat(req: AgentChatRequest, key: string, opts?: AgentChatOptions): Promise<AgentChatAnswer>;
}

export function agentChatPurpose(req: Pick<AgentChatRequest, "messages" | "tools" | "slot">): string {
  const system = req.messages.find((m) => m.role === "system")?.content;
  if (!req.tools?.length && system?.startsWith("You are a context summarization assistant.")) return "compression";
  if (req.messages.some((m) => m.images?.length)) return "vision";
  return req.slot === "writing" ? "writing" : "chat";
}

export function agentBilling(
  opts: { readonly ledger?: AiBudget | undefined; readonly meter: Meter },
  payer: string,
  purpose: string,
  task: string,
  step: string,
  bot?: string,
): AiBilling | undefined {
  if (!opts.ledger) return undefined;
  const price = opts.meter.spec.costMicrosPerUnit;
  return {
    ledger: opts.ledger,
    payer,
    service: "agent",
    ...(bot ? { bot } : {}),
    purpose,
    task,
    step,
    ...(price !== undefined ? { microsPerMillionTokens: Math.round(readMeterNumber(price) * 1e6) } : {}),
  };
}

export interface PolPiToolCallWire {
  readonly id: string;
  readonly type: "function";
  readonly thoughtSignature?: string;
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

export interface PolPiToolDefinitionWire {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export type ModelSlot = AiSlot;

export interface PolPiProviderSpec {
  readonly id: string;
  readonly name: string;
  readonly api: PolPiKnownApi;
  readonly baseUrl: string;
}

export interface PolPiModelEntry {
  readonly id: string;
  readonly slot: AiSlot;
  readonly provider?: string;
  readonly api?: PolPiKnownApi;
  readonly baseUrl?: string;
  readonly name?: string;
  readonly reasoning?: boolean;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly cost?: ModelCost;
}

const BUILTIN_CODING_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "ls",
  "tool_search",
  "execute_javascript",
  "codemode",
  READ_TOOL_RESULT,
]);

const BUILTIN_PI_PROVIDERS: readonly PolPiProviderSpec[] = [
  { id: "deepseek", name: "DeepSeek", api: "openai-completions", baseUrl: "https://api.deepseek.com" },
  { id: "openrouter", name: "OpenRouter", api: "openai-completions", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "openai", name: "OpenAI", api: "openai-completions", baseUrl: "https://api.openai.com/v1" },
  { id: "anthropic", name: "Anthropic", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" },
  { id: "gemini", name: "Google Gemini", api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  { id: "groq", name: "Groq", api: "openai-completions", baseUrl: "https://api.groq.com/openai/v1" },
  { id: "zhipu", name: "Zhipu GLM", api: "openai-completions", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
];

const BUILTIN_PI_PROVIDER_BY_ID: ReadonlyMap<string, PolPiProviderSpec> = new Map(BUILTIN_PI_PROVIDERS.map((p) => [p.id, p]));

export function normalizePolPiProviderId(raw: string | undefined): string {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  return trimmed || DEFAULT_POL_PI_PROVIDER_ID;
}

export function resolvePolPiProviderSpec(
  rawProviderId: string | undefined,
  customProviders: readonly CustomProviderDef[] = [],
): PolPiProviderSpec {
  const id = normalizePolPiProviderId(rawProviderId);
  const builtin = BUILTIN_PI_PROVIDER_BY_ID.get(id);
  if (builtin) return builtin;
  if (id.startsWith("custom:")) {
    const customId = id.slice(7);
    const custom = customProviders.find((item) => item.id.toLowerCase() === customId);
    if (custom) {
      return {
        id: `custom:${custom.id}`,
        name: custom.label || custom.id,
        api: "openai-completions",
        baseUrl: custom.baseUrl,
      };
    }
  }
  const catalogMeta = PROVIDER_BY_ID.get(id);
  return {
    id,
    name: catalogMeta?.label ?? (rawProviderId?.trim() || "DeepSeek"),
    api: "openai-completions",
    baseUrl: catalogMeta?.defaultBase ?? "https://api.deepseek.com",
  };
}

export interface PolPiModelsOptions {
  readonly invoke?: (req: AgentChatRequest) => Promise<AgentChatAnswer>;
  readonly beforeInvoke?: (req: { readonly slot: AiSlot; readonly sessionId?: string }) => void | Promise<void>;
  readonly isConfigured?: (providerId?: string) => boolean;
  readonly resolveApiKey?: (providerId: string) => string | undefined | Promise<string | undefined>;
  readonly entries?: readonly PolPiModelEntry[];
  readonly providers?: readonly PolPiProviderSpec[];
  readonly resolveCustomProviders?: () => readonly CustomProviderDef[];
  readonly resolveTargets?: () => readonly { readonly slot: AiSlot; readonly provider: string; readonly model: string }[];
  readonly resolveSlotForSession?: (sessionId: string | undefined, modelId: string) => AiSlot | undefined;
  readonly defaultCostPerMillionMicros?: () => number;
  readonly resolveWireToolSchema?: (toolName: string, sessionId?: string) => Record<string, unknown> | undefined;
  readonly resolveContextWindow?: (slot: AiSlot) => number | undefined;
  readonly fetcher?: typeof fetch;
  readonly timeoutMs?: number | (() => number | undefined);
  readonly idleTimeoutMs?: number | (() => number | undefined);
}

function resolveValidContextWindow(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(MAX_CONTEXT_WINDOW_TOKENS, Math.max(MIN_CONTEXT_WINDOW_TOKENS, Math.trunc(value)));
}

function serializeToolCallArguments(args: unknown): string {
  if (args === undefined) return "{}";
  try {
    return JSON.stringify(args) ?? "{}";
  } catch {
    return "{}";
  }
}

function defaultEntries(defaultCostMicros: () => number): readonly PolPiModelEntry[] {
  const rate = () => Math.max(0, defaultCostMicros()) / 1_000_000;
  const costOf = (): ModelCost => {
    const r = rate();
    return { input: r, output: r, cacheRead: r * 0.1, cacheWrite: r };
  };
  return ALL_SLOTS.map((slot) => ({
    id: slot,
    slot,
    name: `DeepSeek (${slot})`,
    reasoning: true,
    contextWindow: DEFAULT_CONTEXT_WINDOW_TOKENS,
    maxTokens: REASONING_MODEL_MAX_TOKENS,
    cost: costOf(),
  }));
}

export function convertTranscriptToStoredMessages(
  messages: readonly Message[],
  resolveWireToolSchema?: (toolName: string) => Record<string, unknown> | undefined,
): {
  readonly stored: readonly RoutedChatMessage[];
  readonly tools: readonly PolPiToolDefinitionWire[];
  readonly activeToolNames: ReadonlySet<string>;
} {
  const systemText = getCurrentSystemPrompt(messages).trim();
  const activeTools = getCurrentTools(messages);
  const tools: PolPiToolDefinitionWire[] = activeTools.map((tool) => {
    const wireName = BUILTIN_CODING_TOOLS.has(tool.name) || tool.name.startsWith("pol_") ? tool.name : `pol_${tool.name}`;
    const wireParams =
      resolveWireToolSchema?.(tool.name) ?? ((asObject(tool.parameters) ?? { type: "object", properties: {} }) as Record<string, unknown>);
    return {
      type: "function",
      function: {
        name: wireName,
        description: tool.description,
        parameters: wireParams,
      },
    };
  });
  const activeToolNames = new Set(activeTools.map((tool) => tool.name));

  const out: RoutedChatMessage[] = [];
  if (systemText.length > 0) {
    out.push({ role: "system", content: systemText });
  }

  const toolImageMessageIndexes: number[] = [];
  let toolImages: string[] = [];
  function flushToolImages() {
    if (!toolImages.length) return;
    toolImageMessageIndexes.push(out.length);
    out.push({ role: "user", content: SYNTHETIC_TOOL_IMAGE_CONTENT, images: toolImages });
    toolImages = [];
  }
  for (const msg of messages) {
    if (msg.role === "system") continue;
    if (msg.role !== "toolResult") flushToolImages();
    if (msg.role === "user") {
      if (typeof msg.content === "string") {
        out.push({ role: "user", content: msg.content });
      } else {
        const images: string[] = [];
        const textLines: string[] = [];
        for (const block of msg.content) {
          if (block.type === "text") {
            textLines.push(block.text);
          } else if (block.type === "image") {
            images.push(`data:${block.mimeType};base64,${block.data}`);
          }
        }
        out.push({
          role: "user",
          content: textLines.join("\n"),
          ...(images.length > 0 ? { images } : {}),
        });
      }
      continue;
    }
    if (msg.role === "assistant") {
      const textParts: string[] = [];
      const thinkingBlocks: ThinkingContent[] = [];
      const calls: PolPiToolCallWire[] = [];
      for (const block of msg.content) {
        if (block.type === "thinking") {
          if (block.thinking.length > 0 || block.thinkingSignature || block.redacted) {
            thinkingBlocks.push({
              type: "thinking",
              thinking: block.thinking,
              ...(block.thinkingSignature !== undefined ? { thinkingSignature: block.thinkingSignature } : {}),
              ...(block.redacted !== undefined ? { redacted: block.redacted } : {}),
            });
          }
        } else if (block.type === "text" && block.text.length > 0) {
          textParts.push(block.text);
        } else if (block.type === "toolCall") {
          const wireCallName = BUILTIN_CODING_TOOLS.has(block.name) || block.name.startsWith("pol_") ? block.name : `pol_${block.name}`;
          calls.push({
            id: block.id,
            type: "function",
            ...(block.thoughtSignature ? { thoughtSignature: block.thoughtSignature } : {}),
            function: {
              name: wireCallName,
              arguments: serializeToolCallArguments(block.arguments),
            },
          });
        }
      }
      out.push({
        role: "assistant",
        content: textParts.join("\n"),
        ...(thinkingBlocks.length > 0 ? { thinking: thinkingBlocks } : {}),
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
      continue;
    }
    if (msg.role === "toolResult") {
      const texts: string[] = [];
      for (const block of msg.content) {
        if (block.type === "text") texts.push(block.text);
        else if (block.type === "image") {
          texts.push(`[image:${block.mimeType}]`);
          toolImages.push(`data:${block.mimeType};base64,${block.data}`);
        }
      }
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId,
        content: texts.join("\n"),
      });
    }
  }
  flushToolImages();

  const omitCount = toolImageMessageIndexes.length - MAX_TOOL_RESULT_IMAGE_MESSAGES;
  for (let i = 0; i < omitCount; i++) {
    const outIndex = toolImageMessageIndexes[i];
    if (outIndex !== undefined) {
      out[outIndex] = { role: "user", content: OMITTED_TOOL_IMAGE_CONTENT };
    }
  }

  return { stored: out, tools, activeToolNames };
}

function parseToolCallArgs(raw: string): Record<string, unknown> {
  try {
    return asObject(JSON.parse(raw || "{}")) ?? {};
  } catch {
    return {};
  }
}

function normalizeIncomingToolCall(
  rawName: string,
  parsedArgs: Record<string, unknown>,
  activeToolNames: ReadonlySet<string>,
): { readonly name: string; readonly args: Record<string, unknown> } {
  let name = rawName;
  if (!activeToolNames.has(name) && name.startsWith("pol_")) {
    const bare = name.slice(4);
    if (activeToolNames.has(bare)) {
      name = bare;
    }
  }
  if (name === "edit" && typeof parsedArgs.oldText === "string" && !Array.isArray(parsedArgs.edits)) {
    return {
      name,
      args: {
        path: parsedArgs.path,
        edits: [
          {
            oldText: parsedArgs.oldText,
            newText: typeof parsedArgs.newText === "string" ? parsedArgs.newText : "",
          },
        ],
      },
    };
  }
  return { name, args: parsedArgs };
}

function buildUsage(model: Model<Api>, answer: AgentChatAnswer): Usage {
  const reported = answer.usage;
  const totalFallback = Math.max(0, Math.trunc(answer.tokens || 0));
  const input = Math.max(0, Math.trunc(reported?.inputTokens ?? Math.ceil(totalFallback * 0.7)));
  const output = Math.max(0, Math.trunc(reported?.outputTokens ?? Math.max(0, totalFallback - input)));
  const cacheRead = Math.max(0, Math.trunc(reported?.cacheReadTokens ?? 0));
  const cacheWrite = Math.max(0, Math.trunc(reported?.cacheWriteTokens ?? 0));
  const reasoning = reported?.reasoningTokens !== undefined ? Math.max(0, Math.trunc(reported.reasoningTokens)) : undefined;
  const totalTokens = input + output + cacheRead + cacheWrite;
  const usage: Usage = {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(reasoning !== undefined ? { reasoning } : {}),
    totalTokens,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    },
  };
  calculateCost(model, usage);
  if (reported?.costMicros !== undefined && Number.isFinite(reported.costMicros)) {
    usage.cost.total = Math.max(0, reported.costMicros) / 1_000_000;
    usage.cost.totalFromProvider = reported.costSource === "provider";
  }
  return usage;
}

function resolveSlot(
  modelId: string,
  entries: readonly PolPiModelEntry[],
  sessionId: string | undefined,
  resolveSlotForSession?: (sessionId: string | undefined, modelId: string) => AiSlot | undefined,
): AiSlot {
  const fromSession = resolveSlotForSession?.(sessionId, modelId);
  if (fromSession) return fromSession;
  const matched = entries.find((e) => e.id === modelId);
  if (matched) return matched.slot;
  if (
    modelId === "fast" ||
    modelId === "vision" ||
    modelId === "writing" ||
    modelId === "assistant" ||
    modelId === "curation" ||
    modelId === "operations"
  ) {
    return modelId;
  }
  return "main";
}

function readDynamicMs(value: number | (() => number | undefined) | undefined, fallback: number): number {
  const raw = typeof value === "function" ? value() : value;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function createPolPiModels(options: PolPiModelsOptions = {}): Models {
  const entries = options.entries ?? defaultEntries(options.defaultCostPerMillionMicros ?? (() => 420_000));
  const requestedModelsByProvider = new Map<string, Set<string>>();

  const isModelOfApi = <T extends PolPiKnownApi>(model: Model<PolPiKnownApi>, api: T): model is Model<T> => model.api === api;

  const dispatchDirectStream = (
    mode: "stream" | "simple",
    model: Model<PolPiKnownApi>,
    context: TranscriptContext,
    streamOptions?: StreamOptions | SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    const reliability = {
      ...(options.fetcher ? { fetcher: options.fetcher } : {}),
      timeoutMs: readDynamicMs(options.timeoutMs, MODEL_STREAM_TIMEOUT_MS),
      idleTimeoutMs: readDynamicMs(options.idleTimeoutMs, MODEL_STREAM_IDLE_TIMEOUT_MS),
    };
    if (isModelOfApi(model, "anthropic-messages")) {
      const s = reliableProviderStreams({ stream: streamAnthropic, streamSimple: streamSimpleAnthropic }, reliability);
      return mode === "simple" ? s.streamSimple(model, context, streamOptions) : s.stream(model, context, streamOptions);
    }
    if (isModelOfApi(model, "google-generative-ai")) {
      const s = reliableProviderStreams({ stream: streamGoogle, streamSimple: streamSimpleGoogle }, reliability);
      return mode === "simple" ? s.streamSimple(model, context, streamOptions) : s.stream(model, context, streamOptions);
    }
    if (isModelOfApi(model, "openai-completions")) {
      const s = reliableProviderStreams({ stream: streamOpenAICompletions, streamSimple: streamSimpleOpenAICompletions }, reliability);
      return mode === "simple" ? s.streamSimple(model, context, streamOptions) : s.stream(model, context, streamOptions);
    }
    throw new Error(`Unsupported model API: ${String(model.api)}`);
  };

  const catalogCache = new Map<string, { readonly key: string; readonly models: readonly Model<PolPiKnownApi>[] }>();

  const buildProviderCatalog = (spec: PolPiProviderSpec): readonly Model<PolPiKnownApi>[] => {
    const fallbackMicros = options.defaultCostPerMillionMicros ? options.defaultCostPerMillionMicros() : 420_000;
    const activeTargets = (options.resolveTargets?.() ?? []).filter((t) => normalizePolPiProviderId(t.provider) === spec.id);
    const custom = spec.id.startsWith("custom:")
      ? (options.resolveCustomProviders?.() ?? []).find((c) => c.id.toLowerCase() === spec.id.slice(7))
      : undefined;
    const requested = requestedModelsByProvider.get(spec.id);
    const slotWindowSig = options.resolveContextWindow
      ? ALL_SLOTS.map((s) => String(options.resolveContextWindow?.(s) ?? "")).join(",")
      : "";
    const cacheKey = [
      spec.api,
      spec.baseUrl,
      String(fallbackMicros),
      slotWindowSig,
      activeTargets.map((t) => `${t.slot}:${t.model}`).join(","),
      custom?.models.join(",") ?? "",
      requested ? [...requested].join(",") : "",
    ].join("\u0001");
    const cached = catalogCache.get(spec.id);
    if (cached && cached.key === cacheKey) return cached.models;

    const rate = Math.max(0, fallbackMicros) / 1_000_000;
    const defaultCost: ModelCost = { input: rate, output: rate, cacheRead: rate * 0.1, cacheWrite: rate };
    const out = new Map<string, Model<PolPiKnownApi>>();

    const addModel = (
      id: string,
      slot: AiSlot,
      overrides?: {
        readonly name?: string;
        readonly api?: PolPiKnownApi;
        readonly baseUrl?: string;
        readonly reasoning?: boolean;
        readonly contextWindow?: number;
        readonly maxTokens?: number;
        readonly cost?: ModelCost;
      },
    ) => {
      if (!id || out.has(id)) return;
      const meta = modelMetadata({ provider: spec.id, model: id });
      const metaCost: ModelCost | undefined = meta.cost
        ? {
            input: meta.cost.input,
            output: meta.cost.output,
            cacheRead: meta.cost.cacheRead,
            cacheWrite: meta.cost.cacheWrite,
          }
        : undefined;
      const contextWindow =
        resolveValidContextWindow(options.resolveContextWindow?.(slot)) ??
        resolveValidContextWindow(overrides?.contextWindow) ??
        resolveValidContextWindow(meta.contextWindow) ??
        DEFAULT_CONTEXT_WINDOW_TOKENS;
      const reasoning = overrides?.reasoning ?? meta.reasoning !== false;
      const maxTokens = overrides?.maxTokens ?? meta.maxTokens ?? REASONING_MODEL_MAX_TOKENS;
      out.set(id, {
        id,
        name: overrides?.name ?? id,
        api: overrides?.api ?? spec.api,
        provider: spec.id,
        baseUrl: overrides?.baseUrl ?? spec.baseUrl,
        reasoning,
        input: ["text", "image"],
        cost: overrides?.cost ?? metaCost ?? defaultCost,
        contextWindow,
        maxTokens,
      });
    };

    for (const entry of entries) {
      if (entry.provider && normalizePolPiProviderId(entry.provider) !== spec.id) continue;
      addModel(entry.id, entry.slot, entry);
    }

    for (const target of activeTargets) {
      addModel(target.model, target.slot);
    }

    const catalogModels = PROVIDER_BY_ID.get(spec.id)?.models;
    if (catalogModels) {
      for (const [slotKey, list] of [
        ["main", catalogModels.main],
        ["writing", catalogModels.writing],
        ["fast", catalogModels.fast],
        ["vision", catalogModels.vision],
      ] as const) {
        for (const modelId of list ?? []) {
          addModel(modelId, slotKey);
        }
      }
    }

    for (const modelId of custom?.models ?? []) {
      addModel(modelId, "main");
    }

    if (requested) {
      for (const modelId of requested) {
        addModel(modelId, "main");
      }
    }

    const built = [...out.values()];
    catalogCache.set(spec.id, { key: cacheKey, models: built });
    return built;
  };

  const runRoutedStream = (
    model: Model<PolPiKnownApi>,
    context: TranscriptContext,
    streamOptions?: StreamOptions | SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    const invoke = options.invoke;
    if (!invoke) {
      return dispatchDirectStream("simple", model, context, streamOptions);
    }

    const configuredIdleMs = options.idleTimeoutMs !== undefined ? readDynamicMs(options.idleTimeoutMs, MODEL_STREAM_IDLE_TIMEOUT_MS) : 0;
    const stream = createAssistantMessageEventStream();
    const callerSignal = streamOptions?.signal;
    const watchdog = configuredIdleMs > 0 ? modelStreamIdleWatchdog(callerSignal, configuredIdleMs) : undefined;
    const signal = watchdog ? watchdog.signal : callerSignal;
    const startedAt = Date.now();
    const emptyUsage: Usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };

    const output: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: emptyUsage,
      stopReason: "pending",
      timestamp: startedAt,
    };

    const snapshotOutput = (): AssistantMessage => ({
      ...output,
      content: output.content.map((b) => (b.type === "toolCall" ? { ...b, arguments: { ...b.arguments } } : { ...b })),
    });

    void (async () => {
      stream.push({ type: "start", partial: snapshotOutput() });
      if (signal?.aborted) {
        const aborted: AssistantMessage = { ...snapshotOutput(), stopReason: "aborted", errorMessage: "Request aborted" };
        stream.push({ type: "error", reason: "aborted", error: aborted });
        stream.end(aborted);
        return;
      }

      const { stored, tools, activeToolNames } = convertTranscriptToStoredMessages(context.messages, (toolName) =>
        options.resolveWireToolSchema?.(toolName, streamOptions?.sessionId),
      );
      const slot = resolveSlot(model.id, entries, streamOptions?.sessionId, options.resolveSlotForSession);
      const reasoningOpt = streamOptions && "reasoning" in streamOptions ? streamOptions.reasoning : undefined;
      const think = reasoningOpt !== undefined && reasoningOpt !== "minimal";
      const reasoningEnabled = think && model.reasoning !== false;
      const explicitMaxTokens = streamOptions?.maxTokens !== undefined;
      const maxTokens = resolveCompletionMaxTokens(
        model.maxTokens,
        undefined,
        streamOptions?.maxTokens,
        reasoningEnabled,
        model.contextWindow,
        reasoningEnabled ? undefined : 8_000,
      );

      let streamedThinking: ThinkingContent | undefined;
      let streamedThinkingEnded = false;
      let streamedTextBlock: TextContent | undefined;
      let streamedTextEnded = false;
      const streamedToolCalls = new Map<
        number,
        {
          readonly block: ToolCall;
          readonly contentIndex: number;
          readonly argStream: ToolCallArgumentsStream;
          rawName: string;
          rawArgs: string;
          ended: boolean;
        }
      >();

      const indexOfBlock = (target: TextContent | ThinkingContent | ToolCall): number => output.content.indexOf(target);

      const closeStreamedThinking = () => {
        if (!streamedThinking || streamedThinkingEnded) return;
        streamedThinkingEnded = true;
        stream.push({
          type: "thinking_end",
          contentIndex: indexOfBlock(streamedThinking),
          content: streamedThinking.thinking,
          partial: snapshotOutput(),
        });
      };

      const closeStreamedText = () => {
        if (!streamedTextBlock || streamedTextEnded) return;
        streamedTextEnded = true;
        stream.push({
          type: "text_end",
          contentIndex: indexOfBlock(streamedTextBlock),
          content: streamedTextBlock.text,
          partial: snapshotOutput(),
        });
      };

      try {
        if (options.beforeInvoke) {
          await options.beforeInvoke({
            slot,
            ...(streamOptions?.sessionId ? { sessionId: streamOptions.sessionId } : {}),
          });
        }
        const answer = await invoke({
          messages: stored,
          slot,
          maxTokens,
          explicitMaxTokens,
          think,
          user: streamOptions?.sessionId ?? "pi-durable",
          ...(configuredIdleMs > 0 ? { idleTimeoutMs: configuredIdleMs } : {}),
          ...(tools.length > 0 ? { tools } : {}),
          ...(streamOptions?.sessionId ? { sessionId: streamOptions.sessionId } : {}),
          ...(streamOptions?.timeoutMs ? { timeoutMs: streamOptions.timeoutMs } : {}),
          ...(signal ? { signal } : {}),
          onThinkingDelta: (delta: string, signature?: string) => {
            if (!delta || signal?.aborted) return;
            if (!streamedThinking) {
              streamedThinking = {
                type: "thinking",
                thinking: "",
                ...(signature ? { thinkingSignature: signature } : {}),
              };
              output.content.push(streamedThinking);
              stream.push({
                type: "thinking_start",
                contentIndex: indexOfBlock(streamedThinking),
                partial: snapshotOutput(),
              });
            } else if (signature && !streamedThinking.thinkingSignature) {
              streamedThinking.thinkingSignature = signature;
            }
            streamedThinking.thinking += delta;
            stream.push({
              type: "thinking_delta",
              contentIndex: indexOfBlock(streamedThinking),
              delta,
              partial: snapshotOutput(),
            });
          },
          onDelta: (delta: string) => {
            if (!delta || signal?.aborted) return;
            closeStreamedThinking();
            if (!streamedTextBlock) {
              streamedTextBlock = { type: "text", text: "" };
              output.content.push(streamedTextBlock);
              stream.push({
                type: "text_start",
                contentIndex: indexOfBlock(streamedTextBlock),
                partial: snapshotOutput(),
              });
            }
            streamedTextBlock.text += delta;
            stream.push({
              type: "text_delta",
              contentIndex: indexOfBlock(streamedTextBlock),
              delta,
              partial: snapshotOutput(),
            });
          },
          onToolCallDelta: (tcDelta: RoutedToolCallDelta) => {
            if (signal?.aborted) return;
            closeStreamedThinking();
            closeStreamedText();
            let entry = streamedToolCalls.get(tcDelta.index);
            if (!entry) {
              const rawName = tcDelta.name ?? "";
              const normalizedName = rawName ? normalizeIncomingToolCall(rawName, {}, activeToolNames).name : "";
              const block: ToolCall = {
                type: "toolCall",
                id: tcDelta.id ?? "",
                name: normalizedName,
                arguments: {},
              };
              output.content.push(block);
              const contentIndex = indexOfBlock(block);
              entry = {
                block,
                contentIndex,
                argStream: new ToolCallArgumentsStream(),
                rawName,
                rawArgs: "",
                ended: false,
              };
              streamedToolCalls.set(tcDelta.index, entry);
              stream.push({
                type: "toolcall_start",
                contentIndex,
                partial: snapshotOutput(),
              });
            } else {
              if (!entry.block.id && tcDelta.id) entry.block.id = tcDelta.id;
              if (tcDelta.name) {
                entry.rawName += tcDelta.name;
                entry.block.name = normalizeIncomingToolCall(entry.rawName, {}, activeToolNames).name;
              }
            }
            if (tcDelta.argumentsDelta) {
              entry.rawArgs += tcDelta.argumentsDelta;
              entry.block.arguments = entry.argStream.append(tcDelta.argumentsDelta) as ToolCall["arguments"];
              stream.push({
                type: "toolcall_delta",
                contentIndex: entry.contentIndex,
                delta: tcDelta.argumentsDelta,
                partial: snapshotOutput(),
              });
            }
          },
        });

        if (signal?.aborted) {
          const aborted: AssistantMessage = { ...snapshotOutput(), stopReason: "aborted", errorMessage: "Request aborted" };
          stream.push({ type: "error", reason: "aborted", error: aborted });
          stream.end(aborted);
          return;
        }

        const answerThinking = answer.thinking ?? [];
        const firstThinking = answerThinking[0];
        if (firstThinking) {
          if (streamedThinking) {
            if (
              firstThinking.thinking.length > streamedThinking.thinking.length &&
              firstThinking.thinking.startsWith(streamedThinking.thinking)
            ) {
              const rem = firstThinking.thinking.slice(streamedThinking.thinking.length);
              streamedThinking.thinking = firstThinking.thinking;
              stream.push({
                type: "thinking_delta",
                contentIndex: indexOfBlock(streamedThinking),
                delta: rem,
                partial: snapshotOutput(),
              });
            }
            if (firstThinking.thinkingSignature !== undefined) streamedThinking.thinkingSignature = firstThinking.thinkingSignature;
            if (firstThinking.redacted !== undefined) streamedThinking.redacted = firstThinking.redacted;
            closeStreamedThinking();
            for (const rawExtra of answerThinking.slice(1)) {
              const extra = { ...rawExtra };
              output.content.push(extra);
              const idx = indexOfBlock(extra);
              stream.push({ type: "thinking_start", contentIndex: idx, partial: snapshotOutput() });
              if (extra.thinking.length > 0) {
                stream.push({ type: "thinking_delta", contentIndex: idx, delta: extra.thinking, partial: snapshotOutput() });
              }
              stream.push({ type: "thinking_end", contentIndex: idx, content: extra.thinking, partial: snapshotOutput() });
            }
          } else {
            for (const item of answerThinking) {
              const block: ThinkingContent = {
                type: "thinking",
                thinking: item.thinking,
                ...(item.thinkingSignature !== undefined ? { thinkingSignature: item.thinkingSignature } : {}),
                ...(item.redacted !== undefined ? { redacted: item.redacted } : {}),
              };
              output.content.push(block);
              const idx = indexOfBlock(block);
              stream.push({ type: "thinking_start", contentIndex: idx, partial: snapshotOutput() });
              if (block.thinking.length > 0) {
                stream.push({ type: "thinking_delta", contentIndex: idx, delta: block.thinking, partial: snapshotOutput() });
              }
              stream.push({ type: "thinking_end", contentIndex: idx, content: block.thinking, partial: snapshotOutput() });
            }
          }
        } else {
          closeStreamedThinking();
        }

        const finalText = answer.text ?? "";
        if (finalText.length > 0 || streamedTextBlock) {
          if (!streamedTextBlock) {
            streamedTextBlock = { type: "text", text: "" };
            output.content.push(streamedTextBlock);
            const idx = indexOfBlock(streamedTextBlock);
            stream.push({ type: "text_start", contentIndex: idx, partial: snapshotOutput() });
            streamedTextBlock.text = finalText;
            stream.push({ type: "text_delta", contentIndex: idx, delta: finalText, partial: snapshotOutput() });
          } else if (finalText !== streamedTextBlock.text && finalText.startsWith(streamedTextBlock.text)) {
            const remainder = finalText.slice(streamedTextBlock.text.length);
            streamedTextBlock.text = finalText;
            stream.push({
              type: "text_delta",
              contentIndex: indexOfBlock(streamedTextBlock),
              delta: remainder,
              partial: snapshotOutput(),
            });
          } else {
            streamedTextBlock.text = finalText;
          }
          closeStreamedText();
        }

        const rawCalls = answer.calls ?? [];
        for (let callIdx = 0; callIdx < rawCalls.length; callIdx++) {
          const rawCall = rawCalls[callIdx];
          const callObj = asObject(rawCall);
          const fnObj = asObject(callObj?.function);
          const callId = typeof callObj?.id === "string" && callObj.id ? callObj.id : `call_${output.content.length}`;
          const rawName = typeof fnObj?.name === "string" ? fnObj.name : "";
          if (!rawName) continue;
          const rawArgStr = typeof fnObj?.arguments === "string" ? fnObj.arguments : "{}";
          const thoughtSignature = typeof callObj?.thoughtSignature === "string" ? callObj.thoughtSignature : undefined;
          const normalized = normalizeIncomingToolCall(rawName, parseToolCallArgs(rawArgStr), activeToolNames);

          const streamedEntry = streamedToolCalls.get(callIdx);
          if (streamedEntry && !streamedEntry.ended) {
            streamedEntry.ended = true;
            streamedEntry.block.id = callId;
            streamedEntry.block.name = normalized.name;
            streamedEntry.block.arguments = normalized.args as ToolCall["arguments"];
            if (thoughtSignature) streamedEntry.block.thoughtSignature = thoughtSignature;
            if (!streamedEntry.rawArgs && rawArgStr && rawArgStr !== "{}") {
              stream.push({
                type: "toolcall_delta",
                contentIndex: streamedEntry.contentIndex,
                delta: rawArgStr,
                partial: snapshotOutput(),
              });
            }
            stream.push({
              type: "toolcall_end",
              contentIndex: streamedEntry.contentIndex,
              toolCall: { ...streamedEntry.block, arguments: { ...streamedEntry.block.arguments } },
              partial: snapshotOutput(),
            });
          } else {
            const toolBlock: ToolCall = {
              type: "toolCall",
              id: callId,
              name: normalized.name,
              arguments: {},
              ...(thoughtSignature ? { thoughtSignature } : {}),
            };
            output.content.push(toolBlock);
            const contentIndex = indexOfBlock(toolBlock);
            stream.push({ type: "toolcall_start", contentIndex, partial: snapshotOutput() });
            toolBlock.arguments = normalized.args as ToolCall["arguments"];
            if (rawArgStr.length > 0) {
              stream.push({
                type: "toolcall_delta",
                contentIndex,
                delta: rawArgStr,
                partial: snapshotOutput(),
              });
            }
            stream.push({
              type: "toolcall_end",
              contentIndex,
              toolCall: { ...toolBlock, arguments: { ...toolBlock.arguments } },
              partial: snapshotOutput(),
            });
          }
        }

        for (const [, entry] of streamedToolCalls) {
          if (!entry.ended) {
            entry.ended = true;
            const finished = entry.argStream.finish();
            const normalized = normalizeIncomingToolCall(
              entry.rawName || entry.block.name,
              (asObject(finished.arguments) ?? {}) as Record<string, unknown>,
              activeToolNames,
            );
            entry.block.name = normalized.name;
            entry.block.arguments = normalized.args as ToolCall["arguments"];
            stream.push({
              type: "toolcall_end",
              contentIndex: entry.contentIndex,
              toolCall: { ...entry.block, arguments: { ...entry.block.arguments } },
              partial: snapshotOutput(),
            });
          }
        }

        const hasCalls = output.content.some((b) => b.type === "toolCall");
        const stopReason = hasCalls ? "toolUse" : answer.cut ? "length" : "stop";
        output.stopReason = stopReason;
        if (answer.model) output.responseModel = answer.model;
        output.usage = buildUsage(model, answer);
        const completed = snapshotOutput();
        stream.push({ type: "done", reason: stopReason, message: completed });
        stream.end(completed);
      } catch (cause) {
        const timedOut = watchdog?.isTimedOut() === true;
        const isAbort = Boolean(callerSignal?.aborted) && !timedOut;
        output.stopReason = isAbort ? "aborted" : "error";
        output.errorMessage = timedOut ? MODEL_STREAM_IDLE_TIMEOUT_MESSAGE : cause instanceof Error ? cause.message : String(cause);
        const failed = snapshotOutput();
        stream.push({ type: "error", reason: isAbort ? "aborted" : "error", error: failed });
        stream.end(failed);
      }
    })();

    return watchdog ? watchdog.wrap(stream) : stream;
  };

  const makeProvider = (spec: PolPiProviderSpec): Provider<PolPiKnownApi> => ({
    id: spec.id,
    name: spec.name,
    baseUrl: spec.baseUrl,
    auth: {
      apiKey: {
        name: `${spec.name} API key`,
        async resolve() {
          if (options.resolveApiKey) {
            const key = await options.resolveApiKey(spec.id);
            if (!key) return undefined;
            return { auth: { apiKey: key } };
          }
          if (options.isConfigured && !options.isConfigured(spec.id)) return undefined;
          return { auth: { apiKey: spec.id } };
        },
      },
    },
    getModels: () => buildProviderCatalog(spec),
    stream: (model, context, streamOptions) => {
      if (!options.invoke) {
        return dispatchDirectStream("stream", model, context, streamOptions);
      }
      return runRoutedStream(model, context, streamOptions);
    },
    streamSimple: (model, context, streamOptions) => runRoutedStream(model, context, streamOptions),
  });

  const inner = createModels();
  const registeredProviderKeys = new Map<string, string>();

  const upsertProvider = (spec: PolPiProviderSpec) => {
    const key = `${spec.id}\u0000${spec.api}\u0000${spec.baseUrl}`;
    if (registeredProviderKeys.get(spec.id) === key) return;
    registeredProviderKeys.set(spec.id, key);
    inner.setProvider(makeProvider(spec));
  };

  let staticSynced = false;

  const syncProviders = (hintProviderId?: string, hintModelId?: string) => {
    const customProviders = options.resolveCustomProviders?.() ?? [];
    if (!staticSynced) {
      staticSynced = true;
      for (const builtin of BUILTIN_PI_PROVIDERS) {
        upsertProvider(builtin);
      }
      for (const explicit of options.providers ?? []) {
        upsertProvider(explicit);
      }
      for (const entry of entries) {
        if (entry.provider) {
          const base = resolvePolPiProviderSpec(entry.provider, customProviders);
          upsertProvider({
            ...base,
            ...(entry.api ? { api: entry.api } : {}),
            ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
          });
        }
      }
    }
    for (const custom of customProviders) {
      upsertProvider(resolvePolPiProviderSpec(`custom:${custom.id}`, customProviders));
    }
    for (const target of options.resolveTargets?.() ?? []) {
      const spec = resolvePolPiProviderSpec(target.provider, customProviders);
      upsertProvider(spec);
      let set = requestedModelsByProvider.get(spec.id);
      if (!set) {
        set = new Set<string>();
        requestedModelsByProvider.set(spec.id, set);
      }
      if (target.model) set.add(target.model);
    }
    if (hintProviderId && hintModelId) {
      const normalized = normalizePolPiProviderId(hintProviderId);
      if (registeredProviderKeys.has(normalized)) {
        let set = requestedModelsByProvider.get(normalized);
        if (!set) {
          set = new Set<string>();
          requestedModelsByProvider.set(normalized, set);
        }
        set.add(hintModelId);
      }
    }
  };

  syncProviders();

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "getModel") {
        return (providerId: string, modelId: string) => {
          const normalizedProvider = normalizePolPiProviderId(providerId);
          syncProviders(normalizedProvider, modelId);
          return target.getModel(normalizedProvider, modelId);
        };
      }
      if (prop === "getProvider") {
        return (providerId: string) => {
          const normalizedProvider = normalizePolPiProviderId(providerId);
          syncProviders();
          return target.getProvider(normalizedProvider);
        };
      }
      if (prop === "getModels" || prop === "getAllModels" || prop === "getProviders" || prop === "getAuth" || prop === "isAuthenticated") {
        return (...args: unknown[]) => {
          syncProviders();
          return (Reflect.get(target, prop, receiver) as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      if (prop === "stream" || prop === "streamSimple" || prop === "complete" || prop === "completeSimple") {
        return (...args: unknown[]) => {
          const first = asObject(args[0]);
          const providerId = typeof first?.provider === "string" ? first.provider : undefined;
          const modelId = typeof first?.id === "string" ? first.id : undefined;
          syncProviders(providerId, modelId);
          return (Reflect.get(target, prop, receiver) as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
