import {
  type AssistantMessage,
  type AssistantMessageEventStream,
  calculateCost,
  createAssistantMessageEventStream,
  createModels,
  getSystemMessageText,
  type Message,
  type Model,
  type ModelCost,
  type Models,
  type Provider,
  type StreamOptions,
  type TextContent,
  type ThinkingContent,
  type Tool,
  type ToolCall,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  type AiBilling,
  type AiBudget,
  type AiSlot,
  asObject,
  type Meter,
  type ModelUsage,
  type RoutedChatMessage,
  type RoutedChatRequest,
  readMeterNumber,
} from "@pol/svc-kit";
import { READ_TOOL_RESULT } from "rakazo-context";

export interface AgentChatRequest extends Pick<RoutedChatRequest, "liveDraft" | "onAttempt"> {
  readonly messages: readonly RoutedChatMessage[];
  readonly slot: AiSlot;
  readonly maxTokens: number;
  readonly think: boolean;
  readonly tools?: readonly PolPiToolDefinitionWire[];
  readonly timeoutMs?: number;
  readonly user: string;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string) => void;
  readonly onTextDelta?: (draftText: string) => void;
}

export interface AgentChatOptions {
  readonly billing?: AiBilling;
  readonly onDelta?: (delta: string) => void;
}

export interface AgentChatAnswer {
  readonly text: string;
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

export const POL_PI_PROVIDER_ID = "pol";
export const POL_PI_API_ID = "pol-chat";
export const MAX_TOOL_RESULT_IMAGE_MESSAGES = 2;

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
const MIN_CONTEXT_WINDOW_TOKENS = 4_096;
const MAX_CONTEXT_WINDOW_TOKENS = 10_000_000;
const OMITTED_TOOL_IMAGE_CONTENT = "[Earlier tool image omitted from context to preserve window budget.]";

export type ModelSlot = AiSlot;

export interface PolPiModelEntry {
  readonly id: string;
  readonly slot: AiSlot;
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

export interface PolPiModelsOptions {
  readonly invoke: (req: AgentChatRequest) => Promise<AgentChatAnswer>;
  readonly beforeInvoke?: (req: { readonly slot: AiSlot; readonly sessionId?: string }) => void | Promise<void>;
  readonly isConfigured?: () => boolean;
  readonly entries?: readonly PolPiModelEntry[];
  readonly defaultCostPerMillionMicros?: () => number;
  readonly resolveWireToolSchema?: (toolName: string, sessionId?: string) => Record<string, unknown> | undefined;
  readonly resolveContextWindow?: (slot: AiSlot) => number | undefined;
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
  const slots: readonly AiSlot[] = ["main", "fast", "vision", "writing", "assistant", "curation", "operations"];
  return slots.map((slot) => ({
    id: slot,
    slot,
    name: `Pol ${slot}`,
    reasoning: true,
    contextWindow: DEFAULT_CONTEXT_WINDOW_TOKENS,
    maxTokens: 16_384,
    cost: costOf(),
  }));
}

function replaySystemAndTools(
  messages: readonly Message[],
  resolveWireToolSchema?: (toolName: string) => Record<string, unknown> | undefined,
): {
  readonly systemText: string;
  readonly tools: readonly PolPiToolDefinitionWire[];
  readonly activeToolNames: ReadonlySet<string>;
} {
  const instructions: string[] = [];
  const sectionOrder: string[] = [];
  const sections = new Map<string, string>();
  const activeTools = new Map<string, Tool>();

  for (const msg of messages) {
    if (msg.role !== "system") continue;
    const baseText =
      typeof msg.content === "string"
        ? msg.content
        : msg.content
            .filter((part): part is TextContent => part.type === "text")
            .map((part) => part.text)
            .join("\n");
    if (baseText.trim().length > 0) instructions.push(baseText.trim());
    if (msg.sections) {
      for (const [key, val] of Object.entries(msg.sections)) {
        if (val === null) {
          sections.delete(key);
        } else {
          if (!sections.has(key) && !sectionOrder.includes(key)) sectionOrder.push(key);
          sections.set(key, val);
        }
      }
    }
    if (msg.toolsRemoved) {
      for (const ref of msg.toolsRemoved) {
        activeTools.delete(ref.name);
      }
    }
    if (msg.toolsAdded) {
      for (const tool of msg.toolsAdded) {
        activeTools.set(tool.name, tool);
      }
    }
  }

  const renderedSections: string[] = [];
  for (const key of sectionOrder) {
    const body = sections.get(key);
    if (body && body.trim().length > 0) renderedSections.push(body.trim());
  }

  const systemParts = [...instructions, ...renderedSections];
  if (systemParts.length === 0) {
    for (const msg of messages) {
      if (msg.role === "system") {
        const fallback = getSystemMessageText(msg).trim();
        if (fallback) systemParts.push(fallback);
      }
    }
  }

  const tools: PolPiToolDefinitionWire[] = [...activeTools.values()].map((tool) => {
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

  return {
    systemText: systemParts.join("\n\n"),
    tools,
    activeToolNames: new Set(activeTools.keys()),
  };
}

function convertTranscriptToStoredMessages(
  messages: readonly Message[],
  resolveWireToolSchema?: (toolName: string) => Record<string, unknown> | undefined,
): {
  readonly stored: readonly RoutedChatMessage[];
  readonly tools: readonly PolPiToolDefinitionWire[];
  readonly activeToolNames: ReadonlySet<string>;
} {
  const { systemText, tools, activeToolNames } = replaySystemAndTools(messages, resolveWireToolSchema);
  const out: RoutedChatMessage[] = [];
  if (systemText.length > 0) {
    out.push({ role: "system", content: systemText });
  }

  const toolImageMessageIndexes: number[] = [];
  let toolImages: string[] = [];
  function flushToolImages() {
    if (!toolImages.length) return;
    toolImageMessageIndexes.push(out.length);
    out.push({ role: "user", content: "Attached images from tool results.", images: toolImages });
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
      const calls: PolPiToolCallWire[] = [];
      for (const block of msg.content) {
        if (block.type === "text" && block.text.length > 0) {
          textParts.push(block.text);
        } else if (block.type === "toolCall") {
          const wireCallName = BUILTIN_CODING_TOOLS.has(block.name) || block.name.startsWith("pol_") ? block.name : `pol_${block.name}`;
          calls.push({
            id: block.id,
            type: "function",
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

function buildUsage(model: Model<string>, answer: AgentChatAnswer): Usage {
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

function resolveSlot(modelId: string, entries: readonly PolPiModelEntry[]): AiSlot {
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

export function createPolPiModels(options: PolPiModelsOptions): Models {
  const entries = options.entries ?? defaultEntries(options.defaultCostPerMillionMicros ?? (() => 420_000));
  const buildCatalog = (): readonly Model<string>[] => {
    const fallbackMicros = options.defaultCostPerMillionMicros ? options.defaultCostPerMillionMicros() : 420_000;
    const rate = Math.max(0, fallbackMicros) / 1_000_000;
    return entries.map((entry) => ({
      id: entry.id,
      name: entry.name ?? entry.id,
      api: POL_PI_API_ID,
      provider: POL_PI_PROVIDER_ID,
      baseUrl: "https://pol.local",
      reasoning: entry.reasoning ?? true,
      input: ["text", "image"],
      cost: entry.cost ?? { input: rate, output: rate, cacheRead: rate * 0.1, cacheWrite: rate },
      contextWindow:
        resolveValidContextWindow(options.resolveContextWindow?.(entry.slot)) ??
        resolveValidContextWindow(entry.contextWindow) ??
        DEFAULT_CONTEXT_WINDOW_TOKENS,
      maxTokens: entry.maxTokens ?? 16_384,
    }));
  };

  const runStream = (model: Model<string>, context: TranscriptContext, streamOptions?: StreamOptions): AssistantMessageEventStream => {
    const stream = createAssistantMessageEventStream();
    const signal = streamOptions?.signal;
    const startedAt = Date.now();
    const emptyUsage: Usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };

    const partial: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: emptyUsage,
      stopReason: "pending",
      timestamp: startedAt,
    };

    void (async () => {
      stream.push({ type: "start", partial: { ...partial, content: [] } });
      if (signal?.aborted) {
        const aborted: AssistantMessage = { ...partial, stopReason: "aborted", errorMessage: "Request aborted" };
        stream.push({ type: "error", reason: "aborted", error: aborted });
        stream.end(aborted);
        return;
      }

      const { stored, tools, activeToolNames } = convertTranscriptToStoredMessages(context.messages, (toolName) =>
        options.resolveWireToolSchema?.(toolName, streamOptions?.sessionId),
      );
      const slot = resolveSlot(model.id, entries);
      const reasoningOpt = streamOptions && "reasoning" in streamOptions ? streamOptions.reasoning : undefined;
      const think = reasoningOpt !== undefined && reasoningOpt !== "minimal";
      const maxTokens = streamOptions?.maxTokens ?? model.maxTokens ?? 8_000;

      let textStarted = false;
      let streamedText = "";

      try {
        if (options.beforeInvoke) {
          await options.beforeInvoke({
            slot,
            ...(streamOptions?.sessionId ? { sessionId: streamOptions.sessionId } : {}),
          });
        }
        const answer = await options.invoke({
          messages: stored,
          slot,
          maxTokens,
          think,
          user: streamOptions?.sessionId ?? "pol-durable",
          ...(tools.length > 0 ? { tools } : {}),
          ...(streamOptions?.sessionId ? { sessionId: streamOptions.sessionId } : {}),
          ...(streamOptions?.timeoutMs ? { timeoutMs: streamOptions.timeoutMs } : {}),
          ...(signal ? { signal } : {}),
          onDelta: (delta: string) => {
            if (!delta || signal?.aborted) return;
            if (!textStarted) {
              textStarted = true;
              partial.content = [{ type: "text", text: "" }];
              stream.push({ type: "text_start", contentIndex: 0, partial: { ...partial, content: [...partial.content] } });
            }
            streamedText += delta;
            partial.content = [{ type: "text", text: streamedText }];
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta,
              partial: { ...partial, content: [...partial.content] },
            });
          },
        });

        if (signal?.aborted) {
          const aborted: AssistantMessage = { ...partial, stopReason: "aborted", errorMessage: "Request aborted" };
          stream.push({ type: "error", reason: "aborted", error: aborted });
          stream.end(aborted);
          return;
        }

        const finalBlocks: Array<TextContent | ThinkingContent | ToolCall> = [];
        const finalText = answer.text ?? "";
        if (finalText.length > 0 || textStarted) {
          if (!textStarted) {
            partial.content = [{ type: "text", text: "" }];
            stream.push({ type: "text_start", contentIndex: 0, partial: { ...partial, content: [...partial.content] } });
            partial.content = [{ type: "text", text: finalText }];
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: finalText,
              partial: { ...partial, content: [...partial.content] },
            });
          } else if (finalText !== streamedText && finalText.startsWith(streamedText)) {
            const remainder = finalText.slice(streamedText.length);
            partial.content = [{ type: "text", text: finalText }];
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: remainder,
              partial: { ...partial, content: [...partial.content] },
            });
          }
          finalBlocks.push({ type: "text", text: finalText });
          partial.content = [...finalBlocks];
          stream.push({
            type: "text_end",
            contentIndex: 0,
            content: finalText,
            partial: { ...partial, content: [...finalBlocks] },
          });
        }

        const rawCalls = answer.calls ?? [];
        for (const rawCall of rawCalls) {
          const callObj = asObject(rawCall);
          const fnObj = asObject(callObj?.function);
          const callId = typeof callObj?.id === "string" ? callObj.id : `call_${finalBlocks.length}`;
          const rawName = typeof fnObj?.name === "string" ? fnObj.name : "";
          if (!rawName) continue;
          const rawArgStr = typeof fnObj?.arguments === "string" ? fnObj.arguments : "{}";
          const contentIndex = finalBlocks.length;
          const normalized = normalizeIncomingToolCall(rawName, parseToolCallArgs(rawArgStr), activeToolNames);
          const toolBlock: ToolCall = {
            type: "toolCall",
            id: callId,
            name: normalized.name,
            arguments: normalized.args as ToolCall["arguments"],
          };
          finalBlocks.push({ type: "toolCall", id: callId, name: normalized.name, arguments: {} });
          partial.content = [...finalBlocks];
          stream.push({ type: "toolcall_start", contentIndex, partial: { ...partial, content: [...finalBlocks] } });
          finalBlocks[contentIndex] = toolBlock;
          partial.content = [...finalBlocks];
          stream.push({
            type: "toolcall_end",
            contentIndex,
            toolCall: toolBlock,
            partial: { ...partial, content: [...finalBlocks] },
          });
        }

        const stopReason = rawCalls.length > 0 ? "toolUse" : answer.cut ? "length" : "stop";
        const completed: AssistantMessage = {
          role: "assistant",
          content: finalBlocks,
          api: model.api,
          provider: model.provider,
          model: model.id,
          ...(answer.model ? { responseModel: answer.model } : {}),
          usage: buildUsage(model, answer),
          stopReason,
          timestamp: startedAt,
        };
        stream.push({ type: "done", reason: stopReason, message: completed });
        stream.end(completed);
      } catch (cause) {
        const isAbort = Boolean(signal?.aborted);
        const failed: AssistantMessage = {
          ...partial,
          stopReason: isAbort ? "aborted" : "error",
          errorMessage: cause instanceof Error ? cause.message : String(cause),
        };
        stream.push({ type: "error", reason: isAbort ? "aborted" : "error", error: failed });
        stream.end(failed);
      }
    })();

    return stream;
  };

  const provider: Provider<string> = {
    id: POL_PI_PROVIDER_ID,
    name: "Pol AI Router",
    baseUrl: "https://pol.local",
    auth: {
      apiKey: {
        name: "Pol city key",
        async resolve() {
          if (options.isConfigured && !options.isConfigured()) return undefined;
          return { auth: { apiKey: "pol-managed" } };
        },
      },
    },
    getModels: () => buildCatalog(),
    stream: (model, context, streamOptions) => runStream(model, context, streamOptions),
    streamSimple: (model, context, streamOptions) => runStream(model, context, streamOptions),
  };

  const models = createModels();
  models.setProvider(provider);
  return models;
}
