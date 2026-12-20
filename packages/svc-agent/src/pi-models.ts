import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  calculateCost,
  contentText,
  createAssistantMessageEventStream,
  createModels,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Message,
  type Model,
  type ModelCost,
  type Models,
  type Provider,
  parseToolCallArguments,
  type SimpleStreamOptions,
  type StreamOptions,
  type ThinkingContent,
  type ToolCall,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  type AiBilling,
  type AiBudget,
  type AiSlot,
  asObject,
  type CustomProviderDef,
  type Meter,
  MODEL_STREAM_IDLE_TIMEOUT_MS,
  type ModelUsage,
  modelMetadata,
  PROVIDER_BY_ID,
  REASONING_MODEL_MAX_TOKENS,
  type RoutedChatMessage,
  type RoutedChatRequest,
  type RoutedToolCallDelta,
  readMeterNumber,
  resolveCompletionMaxTokens,
} from "@pol/svc-kit";
import { READ_TOOL_RESULT } from "rakazo-context";
import { OMITTED_TOOL_IMAGE_CONTENT, SYNTHETIC_TOOL_IMAGE_CONTENT } from "./memory-revisions.ts";

type KnownApi = "openai-completions" | "anthropic-messages" | "google-generative-ai";

export const DEFAULT_POL_PI_PROVIDER_ID = "deepseek";
export const MAX_TOOL_RESULT_IMAGE_MESSAGES = 2;

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
const MIN_CONTEXT_WINDOW_TOKENS = 4_096;
const MAX_CONTEXT_WINDOW_TOKENS = 10_000_000;
const ALL_SLOTS: readonly AiSlot[] = ["main", "fast", "vision", "writing", "assistant", "curation", "operations"];

export interface AgentChatRequest extends Pick<RoutedChatRequest, "liveDraft" | "onAttempt" | "idleTimeoutMs" | "onPiAiEvent"> {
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

export interface PolPiToolDefinitionWire {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

interface ProviderSpec {
  readonly id: string;
  readonly name: string;
  readonly api: KnownApi;
  readonly baseUrl: string;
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

const BUILTIN_PI_PROVIDERS: readonly ProviderSpec[] = [
  { id: "deepseek", name: "DeepSeek", api: "openai-completions", baseUrl: "https://api.deepseek.com" },
  { id: "openrouter", name: "OpenRouter", api: "openai-completions", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "openai", name: "OpenAI", api: "openai-completions", baseUrl: "https://api.openai.com/v1" },
  { id: "anthropic", name: "Anthropic", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" },
  { id: "gemini", name: "Google Gemini", api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta" },
  { id: "groq", name: "Groq", api: "openai-completions", baseUrl: "https://api.groq.com/openai/v1" },
  { id: "zhipu", name: "Zhipu GLM", api: "openai-completions", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
];

const BUILTIN_PI_PROVIDER_BY_ID: ReadonlyMap<string, ProviderSpec> = new Map(BUILTIN_PI_PROVIDERS.map((p) => [p.id, p]));

export function normalizePolPiProviderId(raw: string | undefined): string {
  return raw?.trim().toLowerCase() || DEFAULT_POL_PI_PROVIDER_ID;
}

function resolveProviderSpec(rawProviderId: string | undefined, customProviders: readonly CustomProviderDef[] = []): ProviderSpec {
  const id = normalizePolPiProviderId(rawProviderId);
  const builtin = BUILTIN_PI_PROVIDER_BY_ID.get(id);
  if (builtin) return builtin;
  if (id.startsWith("custom:")) {
    const customId = id.slice(7);
    const custom = customProviders.find((item) => item.id.toLowerCase() === customId);
    if (custom) {
      return { id: `custom:${custom.id}`, name: custom.label || custom.id, api: "openai-completions", baseUrl: custom.baseUrl };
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
  readonly invoke: (req: AgentChatRequest) => Promise<AgentChatAnswer>;
  readonly beforeInvoke?: (req: { readonly slot: AiSlot; readonly sessionId?: string }) => void | Promise<void>;
  readonly isConfigured?: (providerId?: string) => boolean;
  readonly resolveCustomProviders?: () => readonly CustomProviderDef[];
  readonly resolveTargets?: () => readonly { readonly slot: AiSlot; readonly provider: string; readonly model: string }[];
  readonly resolveSlotForSession?: (sessionId: string | undefined, modelId: string) => AiSlot | undefined;
  readonly defaultCostPerMillionMicros?: () => number;
  readonly resolveWireToolSchema?: (toolName: string, sessionId?: string) => Record<string, unknown> | undefined;
  readonly resolveContextWindow?: (slot: AiSlot) => number | undefined;
  readonly idleTimeoutMs?: number | (() => number | undefined);
}

function clampContextWindow(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(MAX_CONTEXT_WINDOW_TOKENS, Math.max(MIN_CONTEXT_WINDOW_TOKENS, Math.trunc(value)));
}

function toWireToolName(name: string): string {
  return BUILTIN_CODING_TOOLS.has(name) || name.startsWith("pol_") ? name : `pol_${name}`;
}

function convertTranscript(
  messages: readonly Message[],
  resolveWireToolSchema?: (toolName: string) => Record<string, unknown> | undefined,
): {
  readonly stored: readonly RoutedChatMessage[];
  readonly tools: readonly PolPiToolDefinitionWire[];
  readonly activeToolNames: ReadonlySet<string>;
} {
  const systemText = getCurrentSystemPrompt(messages).trim();
  const activeTools = getCurrentTools(messages);
  const tools: PolPiToolDefinitionWire[] = activeTools.map((tool) => ({
    type: "function",
    function: {
      name: toWireToolName(tool.name),
      description: tool.description,
      parameters:
        resolveWireToolSchema?.(tool.name) ??
        ((asObject(tool.parameters) ?? { type: "object", properties: {} }) as Record<string, unknown>),
    },
  }));
  const activeToolNames = new Set(activeTools.map((tool) => tool.name));

  const out: RoutedChatMessage[] = [];
  if (systemText.length > 0) out.push({ role: "system", content: systemText });

  const toolImageMessageIndexes: number[] = [];
  let toolImages: string[] = [];
  const flushToolImages = () => {
    if (!toolImages.length) return;
    toolImageMessageIndexes.push(out.length);
    out.push({ role: "user", content: SYNTHETIC_TOOL_IMAGE_CONTENT, images: toolImages });
    toolImages = [];
  };

  for (const msg of messages) {
    if (msg.role === "system") continue;
    if (msg.role !== "toolResult") flushToolImages();
    if (msg.role === "user") {
      const images =
        typeof msg.content === "string"
          ? []
          : msg.content.filter((b) => b.type === "image").map((b) => `data:${b.mimeType};base64,${b.data}`);
      out.push({ role: "user", content: contentText(msg.content), ...(images.length ? { images } : {}) });
    } else if (msg.role === "assistant") {
      const thinking = msg.content.filter((b) => b.type === "thinking").filter((b) => b.thinking || b.thinkingSignature || b.redacted);
      const calls = msg.content
        .filter((b) => b.type === "toolCall")
        .map((b) => ({
          id: b.id,
          type: "function",
          ...(b.thoughtSignature ? { thoughtSignature: b.thoughtSignature } : {}),
          function: { name: toWireToolName(b.name), arguments: JSON.stringify(b.arguments) },
        }));
      out.push({
        role: "assistant",
        content: contentText(msg.content),
        ...(thinking.length ? { thinking } : {}),
        ...(calls.length ? { tool_calls: calls } : {}),
      });
    } else if (msg.role === "toolResult") {
      const texts: string[] = [];
      for (const block of msg.content) {
        if (block.type === "text") texts.push(block.text);
        else if (block.type === "image") {
          texts.push(`[image:${block.mimeType}]`);
          toolImages.push(`data:${block.mimeType};base64,${block.data}`);
        }
      }
      out.push({ role: "tool", tool_call_id: msg.toolCallId, content: texts.join("\n") });
    }
  }
  flushToolImages();

  const omitCount = toolImageMessageIndexes.length - MAX_TOOL_RESULT_IMAGE_MESSAGES;
  for (let i = 0; i < omitCount; i++) {
    const outIndex = toolImageMessageIndexes[i];
    if (outIndex !== undefined) out[outIndex] = { role: "user", content: OMITTED_TOOL_IMAGE_CONTENT };
  }

  return { stored: out, tools, activeToolNames };
}

function localToolCall(block: ToolCall, active: ReadonlySet<string>, fallbackId: string): ToolCall {
  const bare = block.name.startsWith("pol_") ? block.name.slice(4) : block.name;
  const name = !active.has(block.name) && active.has(bare) ? bare : block.name;
  const args = block.arguments;
  const oldText = args.oldText;
  const edit = name === "edit" && typeof oldText === "string" && !Array.isArray(args.edits);
  return {
    ...block,
    id: block.id || fallbackId,
    name,
    arguments: edit
      ? {
          ...(args.path !== undefined ? { path: args.path } : {}),
          edits: [{ oldText, newText: typeof args.newText === "string" ? args.newText : "" }],
        }
      : args,
  };
}

function completedContent(answer: AgentChatAnswer): AssistantMessage["content"] {
  const blocks: AssistantMessage["content"] = [...(answer.thinking ?? [])];
  if (answer.text) blocks.push({ type: "text", text: answer.text });
  for (const raw of answer.calls ?? []) {
    const call = asObject(raw);
    const fn = asObject(call?.function);
    if (typeof fn?.name !== "string" || !fn.name) continue;
    blocks.push({
      type: "toolCall",
      id: typeof call?.id === "string" ? call.id : "",
      name: fn.name,
      ...parseToolCallArguments(typeof fn.arguments === "string" ? fn.arguments : undefined),
      ...(typeof call?.thoughtSignature === "string" && { thoughtSignature: call.thoughtSignature }),
    });
  }
  return blocks;
}

function buildUsage(model: Model<Api>, answer: AgentChatAnswer): Usage {
  const reported = answer.usage;
  const input = Math.max(0, Math.trunc(reported?.inputTokens ?? 0));
  const output = Math.max(0, Math.trunc(reported?.outputTokens ?? 0));
  const cacheRead = Math.max(0, Math.trunc(reported?.cacheReadTokens ?? 0));
  const cacheWrite = Math.max(0, Math.trunc(reported?.cacheWriteTokens ?? 0));
  const reasoning = reported?.reasoningTokens !== undefined ? Math.max(0, Math.trunc(reported.reasoningTokens)) : undefined;
  const totalTokens = reported ? input + output + cacheRead + cacheWrite : Math.max(0, Math.trunc(answer.tokens || 0));
  const usage: Usage = {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(reasoning !== undefined ? { reasoning } : {}),
    totalTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  if (reported) {
    calculateCost(model, usage);
    if (reported.costMicros !== undefined && Number.isFinite(reported.costMicros)) {
      usage.cost.total = Math.max(0, reported.costMicros) / 1_000_000;
      usage.cost.totalFromProvider = reported.costSource === "provider";
    }
  }
  return usage;
}

function resolveSlot(
  modelId: string,
  sessionId: string | undefined,
  resolveSlotForSession?: (sessionId: string | undefined, modelId: string) => AiSlot | undefined,
): AiSlot {
  return resolveSlotForSession?.(sessionId, modelId) ?? ALL_SLOTS.find((slot) => slot === modelId) ?? "main";
}

function readDynamicMs(value: number | (() => number | undefined) | undefined, fallback: number): number {
  const raw = typeof value === "function" ? value() : value;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export function createPolPiModels(options: PolPiModelsOptions): Models {
  const requestedModelsByProvider = new Map<string, Set<string>>();
  const catalogCache = new Map<string, { readonly key: string; readonly models: readonly Model<KnownApi>[] }>();

  const buildProviderCatalog = (spec: ProviderSpec): readonly Model<KnownApi>[] => {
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
    const out = new Map<string, Model<KnownApi>>();

    const addModel = (id: string, slot: AiSlot, slotEntry = false) => {
      if (!id || out.has(id)) return;
      const meta = modelMetadata({ provider: spec.id, model: id });
      const cost: ModelCost =
        !slotEntry && meta.cost
          ? {
              input: meta.cost.input,
              output: meta.cost.output,
              cacheRead: meta.cost.cacheRead,
              cacheWrite: meta.cost.cacheWrite,
            }
          : defaultCost;
      const contextWindow =
        clampContextWindow(options.resolveContextWindow?.(slot)) ??
        (slotEntry ? DEFAULT_CONTEXT_WINDOW_TOKENS : (clampContextWindow(meta.contextWindow) ?? DEFAULT_CONTEXT_WINDOW_TOKENS));
      out.set(id, {
        id,
        name: slotEntry ? `${spec.name} (${slot})` : id,
        api: spec.api,
        provider: spec.id,
        baseUrl: spec.baseUrl,
        reasoning: slotEntry ? true : meta.reasoning !== false,
        input: ["text", "image"],
        cost,
        contextWindow,
        maxTokens: slotEntry ? REASONING_MODEL_MAX_TOKENS : (meta.maxTokens ?? REASONING_MODEL_MAX_TOKENS),
      });
    };

    for (const slot of ALL_SLOTS) addModel(slot, slot, true);
    for (const target of activeTargets) addModel(target.model, target.slot);
    const catalogModels = PROVIDER_BY_ID.get(spec.id)?.models;
    if (catalogModels) {
      for (const [slotKey, list] of [
        ["main", catalogModels.main],
        ["writing", catalogModels.writing],
        ["fast", catalogModels.fast],
        ["vision", catalogModels.vision],
      ] as const) {
        for (const modelId of list ?? []) addModel(modelId, slotKey);
      }
    }
    for (const modelId of custom?.models ?? []) addModel(modelId, "main");
    for (const modelId of requested ?? []) addModel(modelId, "main");

    const built = [...out.values()];
    catalogCache.set(spec.id, { key: cacheKey, models: built });
    return built;
  };

  const runRoutedStream = (
    model: Model<KnownApi>,
    context: TranscriptContext,
    streamOptions?: StreamOptions | SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    const configuredIdleMs = options.idleTimeoutMs !== undefined ? readDynamicMs(options.idleTimeoutMs, MODEL_STREAM_IDLE_TIMEOUT_MS) : 0;
    const stream = createAssistantMessageEventStream();
    const signal = streamOptions?.signal;

    const output: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: EMPTY_USAGE,
      stopReason: "pending",
      timestamp: Date.now(),
    };

    const emitError = (reason: "aborted" | "error", message: string) => {
      output.stopReason = reason;
      output.errorMessage = message;
      stream.push({ type: "error", reason, error: output });
    };

    void (async () => {
      stream.push({ type: "start", partial: { ...output } });
      if (signal?.aborted) {
        emitError("aborted", "Request aborted");
        return;
      }

      try {
        const { stored, tools, activeToolNames } = convertTranscript(context.messages, (toolName) =>
          options.resolveWireToolSchema?.(toolName, streamOptions?.sessionId),
        );
        const slot = resolveSlot(model.id, streamOptions?.sessionId, options.resolveSlotForSession);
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

        let latest: AssistantMessage | undefined;
        const pending = new Set<number>();
        const local = (message: AssistantMessage, final = false): AssistantMessage => ({
          ...message,
          content: message.content.map((b, i) =>
            b.type === "toolCall"
              ? localToolCall(b, activeToolNames, final ? `call_${i}` : "")
              : b.type === "thinking" && b.redacted
                ? { ...b, thinking: "" }
                : { ...b },
          ),
        });
        const onPiAiEvent = (ev: AssistantMessageEvent) => {
          if (signal?.aborted || ev.type === "error" || ev.type === "start") return;
          if (ev.type === "done") {
            latest = ev.message;
            return;
          }
          latest = ev.partial;
          if (ev.type === "toolcall_start") pending.add(ev.contentIndex);
          if (ev.type === "toolcall_end") pending.delete(ev.contentIndex);
          const partial = local(ev.partial, ev.type === "toolcall_end");
          stream.push(
            ev.type === "toolcall_end"
              ? { ...ev, partial, toolCall: localToolCall(ev.toolCall, activeToolNames, `call_${ev.contentIndex}`) }
              : { ...ev, partial },
          );
        };

        await options.beforeInvoke?.({ slot, ...(streamOptions?.sessionId ? { sessionId: streamOptions.sessionId } : {}) });
        const answer = await options.invoke({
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
          onPiAiEvent,
        });

        if (signal?.aborted) {
          emitError("aborted", "Request aborted");
          return;
        }

        const message = local(latest ?? { ...output, content: completedContent(answer) }, true);
        for (const contentIndex of pending) {
          const toolCall = message.content[contentIndex];
          if (toolCall?.type === "toolCall") stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
        }
        const stopReason =
          message.stopReason === "stop" || message.stopReason === "length" || message.stopReason === "toolUse"
            ? message.stopReason
            : answer.cut
              ? "length"
              : message.content.some((b) => b.type === "toolCall")
                ? "toolUse"
                : "stop";
        stream.push({
          type: "done",
          reason: stopReason,
          message: {
            ...message,
            stopReason,
            ...(answer.model ? { responseModel: answer.model } : {}),
            usage: buildUsage(model, answer),
          },
        });
      } catch (cause) {
        const isAbort = Boolean(signal?.aborted);
        emitError(isAbort ? "aborted" : "error", cause instanceof Error ? cause.message : String(cause));
      }
    })();

    return stream;
  };

  const makeProvider = (spec: ProviderSpec): Provider<KnownApi> => ({
    id: spec.id,
    name: spec.name,
    baseUrl: spec.baseUrl,
    auth: {
      apiKey: {
        name: `${spec.name} API key`,
        async resolve() {
          if (options.isConfigured && !options.isConfigured(spec.id)) return undefined;
          return { auth: { apiKey: spec.id } };
        },
      },
    },
    getModels: () => buildProviderCatalog(spec),
    stream: (model, context, streamOptions) => runRoutedStream(model, context, streamOptions),
    streamSimple: (model, context, streamOptions) => runRoutedStream(model, context, streamOptions),
  });

  const inner = createModels();
  const registeredProviderKeys = new Map<string, string>();

  const upsertProvider = (spec: ProviderSpec) => {
    const key = `${spec.id}\u0000${spec.api}\u0000${spec.baseUrl}`;
    if (registeredProviderKeys.get(spec.id) === key) return;
    registeredProviderKeys.set(spec.id, key);
    inner.setProvider(makeProvider(spec));
  };

  const rememberRequestedModel = (providerId: string, modelId: string) => {
    if (!modelId) return;
    let set = requestedModelsByProvider.get(providerId);
    if (!set) {
      set = new Set<string>();
      requestedModelsByProvider.set(providerId, set);
    }
    set.add(modelId);
  };

  for (const builtin of BUILTIN_PI_PROVIDERS) upsertProvider(builtin);

  const syncProviders = (hintProviderId?: string, hintModelId?: string) => {
    const customProviders = options.resolveCustomProviders?.() ?? [];
    for (const custom of customProviders) {
      upsertProvider(resolveProviderSpec(`custom:${custom.id}`, customProviders));
    }
    for (const target of options.resolveTargets?.() ?? []) {
      const spec = resolveProviderSpec(target.provider, customProviders);
      upsertProvider(spec);
      rememberRequestedModel(spec.id, target.model);
    }
    if (hintProviderId && hintModelId) {
      const normalized = normalizePolPiProviderId(hintProviderId);
      if (registeredProviderKeys.has(normalized)) rememberRequestedModel(normalized, hintModelId);
    }
  };

  syncProviders();

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "getModel") {
        return (providerId: string, modelId: string) => {
          const normalized = normalizePolPiProviderId(providerId);
          syncProviders(normalized, modelId);
          return target.getModel(normalized, modelId);
        };
      }
      if (prop === "getProvider") {
        return (providerId: string) => {
          syncProviders();
          return target.getProvider(normalizePolPiProviderId(providerId));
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
          syncProviders(
            typeof first?.provider === "string" ? first.provider : undefined,
            typeof first?.id === "string" ? first.id : undefined,
          );
          return (Reflect.get(target, prop, receiver) as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
