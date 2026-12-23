import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  contentText,
  createAssistantMessageEventStream,
  createModels,
  getCurrentSystemMessage,
  getSystemMessageText,
  type Message,
  type Model,
  type ModelCost,
  type Models,
  type Provider,
  type SimpleStreamOptions,
  type StreamOptions,
  type Tool,
  type ToolCall,
  type TranscriptContext,
  toToolDeclaration,
  type Usage,
} from "@earendil-works/pi-ai";
import { parsePiUsage } from "@earendil-works/pi-ai/api/json-request";
import { createEditTool } from "@earendil-works/pi-durable/tools";
import {
  type AiBilling,
  type AiBudget,
  type AiSlot,
  asObject,
  type CustomProviderDef,
  type Meter,
  MODEL_STREAM_IDLE_TIMEOUT_MS,
  modelMetadata,
  type OpenAiChatCompleterOptions,
  PROVIDER_BY_ID,
  PROVIDER_CATALOG,
  REASONING_MODEL_MAX_TOKENS,
  type RoutedChatAnswer,
  type RoutedChatMessage,
  type RoutedChatRequest,
  readMeterNumber,
  resolveCompletionMaxTokens,
  routedAssistantContent,
  routedAssistantMessage,
  routedMessage,
} from "@pol/svc-kit";
import { READ_TOOL_RESULT } from "rakazo-context";
import { isAutomatedContinuationMessage } from "./continuation.ts";

export const SYNTHETIC_TOOL_IMAGE_CONTENT = "Attached images from tool results.";

export const OMITTED_TOOL_IMAGE_CONTENT = "[Earlier tool image omitted from context to preserve window budget.]";

export function isSyntheticToolImageMessage(msg: { readonly role: string; readonly content: string }): boolean {
  return (
    msg.role === "user" &&
    (msg.content === SYNTHETIC_TOOL_IMAGE_CONTENT ||
      msg.content === OMITTED_TOOL_IMAGE_CONTENT ||
      isAutomatedContinuationMessage(msg.content))
  );
}

type KnownApi = "openai-completions" | "anthropic-messages" | "google-generative-ai";

export const DEFAULT_POL_PI_PROVIDER_ID = "deepseek";
export const MAX_TOOL_RESULT_IMAGE_MESSAGES = 2;

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
const MIN_CONTEXT_WINDOW_TOKENS = 4_096;
const MAX_CONTEXT_WINDOW_TOKENS = 10_000_000;
const ALL_SLOTS: readonly AiSlot[] = ["main", "fast", "vision", "writing", "assistant", "curation", "operations"];

export interface AgentChatRequest extends Omit<RoutedChatRequest, "billing" | "turnRoutes" | "json" | "temperature" | "tools"> {
  readonly slot: AiSlot;
  readonly maxTokens: number;
  readonly explicitMaxTokens?: boolean;
  readonly think: boolean;
  readonly tools?: readonly PolPiToolDefinitionWire[];
  readonly user: string;
  readonly sessionId?: string;
}

export type AgentChatOptions = OpenAiChatCompleterOptions;

export type AgentChatAnswer = Omit<RoutedChatAnswer, "provider" | "calls"> & { readonly calls?: readonly unknown[] };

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
  readonly function: Tool;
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

const BUILTIN_PI_PROVIDERS: readonly ProviderSpec[] = PROVIDER_CATALOG.flatMap(({ id, label, transport, defaultBase }) =>
  defaultBase && (transport === "anthropic" || transport === "openai-compatible")
    ? [
        {
          id,
          name: label,
          api: id === "gemini" ? "google-generative-ai" : transport === "anthropic" ? "anthropic-messages" : "openai-completions",
          baseUrl: id === "gemini" ? defaultBase.replace(/\/openai$/, "") : defaultBase,
        },
      ]
    : [],
);

export function normalizePolPiProviderId(raw: string | undefined): string {
  return raw?.trim().toLowerCase() || DEFAULT_POL_PI_PROVIDER_ID;
}

export interface PolPiModelsOptions {
  readonly invoke: (req: AgentChatRequest) => Promise<AgentChatAnswer>;
  readonly beforeInvoke?: (req: { readonly slot: AiSlot; readonly sessionId?: string }) => void | Promise<void>;
  readonly isConfigured?: (providerId?: string) => boolean;
  readonly resolveCustomProviders?: () => readonly CustomProviderDef[];
  readonly resolveTargets?: () => readonly { readonly slot: AiSlot; readonly provider: string; readonly model: string }[];
  readonly resolveSlotForSession?: (sessionId: string | undefined, modelId: string) => AiSlot | undefined;
  readonly defaultCostPerMillionMicros?: () => number;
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

function convertTranscript(messages: readonly Message[]): {
  readonly stored: readonly RoutedChatMessage[];
  readonly tools: readonly PolPiToolDefinitionWire[];
  readonly activeToolNames: ReadonlySet<string>;
} {
  const system = getCurrentSystemMessage(messages);
  const systemText = system ? getSystemMessageText(system).trim() : "";
  const activeTools = system?.toolsAdded ?? [];
  const tools: PolPiToolDefinitionWire[] = activeTools.map((tool) => ({
    type: "function",
    function: { ...toToolDeclaration(tool), name: toWireToolName(tool.name) },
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
      out.push(routedMessage(msg, { role: "user", content: contentText(msg.content), ...(images.length ? { images } : {}) }));
    } else if (msg.role === "assistant") {
      const content = msg.content.map((block) => (block.type === "toolCall" ? { ...block, name: toWireToolName(block.name) } : block));
      out.push(routedAssistantMessage({ ...msg, content }));
    } else if (msg.role === "toolResult") {
      const content = msg.content
        .map((block) => {
          if (block.type === "text") return block.text;
          toolImages.push(`data:${block.mimeType};base64,${block.data}`);
          return `[image:${block.mimeType}]`;
        })
        .join("\n");
      out.push(
        routedMessage(
          { ...msg, toolName: toWireToolName(msg.toolName), content: [{ type: "text", text: content }] },
          { role: "tool", tool_call_id: msg.toolCallId, content },
        ),
      );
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

const prepareEdit = createEditTool().prepareArguments;

function localToolCall(block: ToolCall, active: ReadonlySet<string>, fallbackId: string): ToolCall {
  const bare = block.name.startsWith("pol_") ? block.name.slice(4) : block.name;
  const name = !active.has(block.name) && active.has(bare) ? bare : block.name;
  return {
    ...block,
    id: block.id || fallbackId,
    name,
    arguments: name === "edit" && prepareEdit ? prepareEdit(block.arguments) : block.arguments,
  };
}

function buildUsage(model: Model<Api>, answer: AgentChatAnswer, native?: Usage): Usage {
  const reported = answer.usage;
  let usage = native?.totalTokens === answer.tokens ? native : undefined;
  if (!usage && reported) {
    const tokens = (value?: number) => Math.max(0, Math.trunc(value ?? 0));
    const cacheRead = tokens(reported.cacheReadTokens);
    const cacheWrite = tokens(reported.cacheWriteTokens);
    usage = parsePiUsage(
      {
        input: tokens(reported.inputTokens) - cacheRead - cacheWrite,
        output: tokens(reported.outputTokens),
        cacheRead,
        cacheWrite,
        reasoning: reported.reasoningTokens === undefined ? undefined : tokens(reported.reasoningTokens),
      },
      model,
    );
  }
  if (!usage) return { ...EMPTY_USAGE, cost: { ...EMPTY_USAGE.cost }, totalTokens: Math.max(0, Math.trunc(answer.tokens || 0)) };
  const cost = { ...usage.cost };
  if (reported?.costMicros !== undefined && Number.isFinite(reported.costMicros)) {
    cost.total = Math.max(0, reported.costMicros) / 1_000_000;
    cost.totalFromProvider = reported.costSource === "provider";
  }
  return { ...usage, cost };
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

  const buildProviderCatalog = (spec: ProviderSpec): readonly Model<KnownApi>[] => {
    const fallbackMicros = options.defaultCostPerMillionMicros ? options.defaultCostPerMillionMicros() : 420_000;
    const activeTargets = (options.resolveTargets?.() ?? []).filter((t) => normalizePolPiProviderId(t.provider) === spec.id);
    const custom = spec.id.startsWith("custom:")
      ? (options.resolveCustomProviders?.() ?? []).find((c) => c.id.toLowerCase() === spec.id.slice(7))
      : undefined;
    const requested = requestedModelsByProvider.get(spec.id);
    const windows = new Map(ALL_SLOTS.map((slot) => [slot, clampContextWindow(options.resolveContextWindow?.(slot))]));
    const rate = Math.max(0, fallbackMicros) / 1_000_000;
    const defaultCost: ModelCost = { input: rate, output: rate, cacheRead: rate * 0.1, cacheWrite: rate };
    const out = new Map<string, Model<KnownApi>>();

    const addModel = (id: string, slot: AiSlot, slotEntry = false) => {
      if (!id || out.has(id)) return;
      const meta = modelMetadata({ provider: spec.id, model: id });
      const cost: ModelCost = !slotEntry && meta.cost ? { ...meta.cost } : defaultCost;
      const contextWindow =
        windows.get(slot) ??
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
    for (const slot of ["main", "writing", "fast", "vision"] as const) {
      for (const modelId of catalogModels?.[slot] ?? []) addModel(modelId, slot);
    }
    for (const modelId of custom?.models ?? []) addModel(modelId, "main");
    for (const modelId of requested ?? []) addModel(modelId, "main");

    return [...out.values()];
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
        const { stored, tools, activeToolNames } = convertTranscript(context.messages);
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
        let sawPiAiEvent = false;
        let deltaText = "";
        let deltaStarted = false;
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
          sawPiAiEvent = true;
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
        const onDelta = (delta: string) => {
          if (sawPiAiEvent || signal?.aborted || !delta) return;
          deltaText += delta;
          const partial: AssistantMessage = {
            ...output,
            content: [{ type: "text", text: deltaText }],
          };
          if (!deltaStarted) {
            deltaStarted = true;
            stream.push({ type: "text_start", contentIndex: 0, partial });
          }
          stream.push({ type: "text_delta", contentIndex: 0, delta, partial });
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
          onDelta,
          onPiAiEvent,
        });

        if (signal?.aborted) {
          emitError("aborted", "Request aborted");
          return;
        }

        const message = local(latest ?? { ...output, content: routedAssistantContent(answer.text, answer.thinking, answer.calls) }, true);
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
            usage: buildUsage(model, answer, latest?.usage),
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
    stream: runRoutedStream,
    streamSimple: runRoutedStream,
  });

  const inner = createModels();

  const upsertProvider = (spec: ProviderSpec) => {
    const current = inner.getProvider(spec.id);
    if (current?.baseUrl === spec.baseUrl && current.name === spec.name) return;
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

  const syncProviders = () => {
    const allowed = new Set<string>();
    for (const custom of options.resolveCustomProviders?.() ?? []) {
      const id = normalizePolPiProviderId(`custom:${custom.id}`);
      if (allowed.has(id)) continue;
      allowed.add(id);
      upsertProvider({ id, name: custom.label || custom.id, api: "openai-completions", baseUrl: custom.baseUrl });
    }
    for (const { id } of inner.getProviders()) {
      if (!id.startsWith("custom:") || allowed.has(id)) continue;
      inner.deleteProvider(id);
      requestedModelsByProvider.delete(id);
    }
    for (const { provider, model } of options.resolveTargets?.() ?? []) {
      const id = normalizePolPiProviderId(provider);
      if (!inner.getProvider(id)) {
        if (id.startsWith("custom:")) continue;
        const meta = PROVIDER_BY_ID.get(id);
        upsertProvider({
          id,
          name: meta?.label ?? (provider.trim() || "DeepSeek"),
          api: "openai-completions",
          baseUrl: meta?.defaultBase ?? "https://api.deepseek.com",
        });
      }
      rememberRequestedModel(id, model);
    }
  };

  return new Proxy(inner, {
    get(target, prop) {
      const method = Reflect.get(target, prop);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        syncProviders();
        if (prop === "getModel" || prop === "getProvider")
          args[0] = normalizePolPiProviderId(typeof args[0] === "string" ? args[0] : undefined);
        const model = prop === "getModel" ? { provider: args[0], id: args[1] } : asObject(args[0]);
        if (typeof model?.provider === "string" && typeof model.id === "string" && target.getProvider(model.provider))
          rememberRequestedModel(model.provider, model.id);
        return Reflect.apply(method, target, args);
      };
    },
  });
}
