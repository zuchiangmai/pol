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
import { type AiSlot, asObject, type RoutedChatMessage } from "@pol/svc-kit";
import type { AgentChatAnswer, AgentChatRequest } from "./loop.ts";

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

export interface PolPiModelEntry {
  readonly id: string;
  readonly slot: AiSlot;
  readonly name?: string;
  readonly reasoning?: boolean;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly cost?: ModelCost;
}

export interface PolPiModelsOptions {
  readonly invoke: (req: AgentChatRequest & { readonly sessionId?: string; readonly signal?: AbortSignal }) => Promise<AgentChatAnswer>;
  readonly beforeInvoke?: (req: { readonly slot: AiSlot; readonly sessionId?: string }) => void | Promise<void>;
  readonly resolveToolParameters?: (req: { readonly sessionId?: string; readonly toolName: string }) => Record<string, unknown> | undefined;
  readonly resolveModelMetadata?: (
    slot: AiSlot,
  ) => { readonly reasoning?: boolean; readonly contextWindow?: number; readonly maxTokens?: number } | undefined;
  readonly isConfigured?: () => boolean;
  readonly entries?: readonly PolPiModelEntry[];
  readonly defaultCostPerMillionMicros?: () => number;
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
    contextWindow: 128_000,
    maxTokens: 16_384,
    cost: costOf(),
  }));
}

function replaySystemAndTools(
  messages: readonly Message[],
  resolveParams?: (toolName: string) => Record<string, unknown> | undefined,
): {
  readonly systemText: string;
  readonly tools: readonly PolPiToolDefinitionWire[];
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

  const tools: PolPiToolDefinitionWire[] = [...activeTools.values()].map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters:
        resolveParams?.(tool.name) ?? ((asObject(tool.parameters) ?? { type: "object", properties: {} }) as Record<string, unknown>),
    },
  }));

  return {
    systemText: systemParts.join("\n\n"),
    tools,
  };
}

export function agentChatPurpose(req: AgentChatRequest): string {
  const system = req.messages.find((m) => m.role === "system")?.content;
  if (
    !req.tools?.length &&
    (system?.startsWith("You are a context summarization assistant.") || system?.includes("context summarization"))
  ) {
    return "compression";
  }
  if (req.messages.some((m) => m.images?.length)) return "vision";
  return req.slot === "writing" ? "writing" : "chat";
}

export function pruneEarlierImagesInContext(messages: readonly Message[], supportsImages = true): readonly Message[] {
  if (!supportsImages) return messages;
  const hasImage = (m: Message): boolean =>
    (m.role === "toolResult" || m.role === "user") && Array.isArray(m.content) && m.content.some((part) => part.type === "image");
  const latestImage = messages.findLastIndex(hasImage);
  if (latestImage < 0) return messages;
  const hasText = (m: AssistantMessage): boolean => m.content.some((part) => part.type === "text" && part.text.trim() !== "");
  const answered = (m: Message): m is AssistantMessage =>
    m.role === "assistant" &&
    ((m.stopReason === "stop" && hasText(m)) || (m.stopReason === "toolUse" && m.content.some((part) => part.type === "toolCall")));
  const last = messages.findLastIndex(answered);
  if (last < 1) return messages;
  const reply = messages[last] as AssistantMessage;
  const batchStart = (index: number): number => messages.findLastIndex((m, i) => i < index && answered(m)) + 1;
  let keepFrom = last + 1;
  if (reply.stopReason === "toolUse" && !hasText(reply)) {
    keepFrom = batchStart(last);
  } else if (reply.stopReason === "stop" && latestImage < last && messages.slice(last + 1).some((m) => m.role === "user")) {
    const sinceImage = messages.slice(latestImage + 1, last);
    if (!sinceImage.some((m) => answered(m) && m.stopReason === "stop")) keepFrom = batchStart(latestImage);
  }
  const references = new Map<string, number>();
  return messages.map((m, i): Message => {
    if (i >= keepFrom || !hasImage(m)) return m;
    if (m.role === "user" && Array.isArray(m.content)) {
      const content = m.content.map((part) => {
        if (part.type !== "image") return part;
        if (!references.has(part.data)) references.set(part.data, references.size + 1);
        return { type: "text" as const, text: `[Earlier image ${references.get(part.data)} omitted.]` };
      });
      return { ...m, content };
    }
    if (m.role === "toolResult") {
      const content = m.content.map((part) => {
        if (part.type !== "image") return part;
        if (!references.has(part.data)) references.set(part.data, references.size + 1);
        return { type: "text" as const, text: `[Earlier image ${references.get(part.data)} omitted. Read the source again for details.]` };
      });
      return { ...m, content };
    }
    return m;
  });
}

function convertTranscriptToStoredMessages(
  rawMessages: readonly Message[],
  resolveParams?: (toolName: string) => Record<string, unknown> | undefined,
): {
  readonly stored: readonly RoutedChatMessage[];
  readonly tools: readonly PolPiToolDefinitionWire[];
  readonly activeToolNames: ReadonlySet<string>;
} {
  const messages = pruneEarlierImagesInContext(rawMessages);
  const { systemText, tools } = replaySystemAndTools(messages, resolveParams);
  const activeToolNames = new Set(tools.map((t) => t.function.name));
  const out: RoutedChatMessage[] = [];
  if (systemText.length > 0) {
    out.push({ role: "system", content: systemText });
  }

  for (const msg of messages) {
    if (msg.role === "system") continue;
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
          calls.push({
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: JSON.stringify(block.arguments ?? {}),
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
      const images: string[] = [];
      for (const block of msg.content) {
        if (block.type === "text") texts.push(block.text);
        else if (block.type === "image") images.push(`data:${block.mimeType};base64,${block.data}`);
      }
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId,
        content: texts.join("\n"),
        ...(images.length > 0 ? { images } : {}),
      });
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
    return entries.map((entry) => {
      const dynamic = options.resolveModelMetadata?.(entry.slot);
      return {
        id: entry.id,
        name: entry.name ?? entry.id,
        api: POL_PI_API_ID,
        provider: POL_PI_PROVIDER_ID,
        baseUrl: "https://pol.local",
        reasoning: dynamic?.reasoning ?? entry.reasoning ?? true,
        input: ["text", "image"],
        cost: entry.cost ?? { input: rate, output: rate, cacheRead: rate * 0.1, cacheWrite: rate },
        contextWindow: dynamic?.contextWindow ?? entry.contextWindow ?? 128_000,
        maxTokens: dynamic?.maxTokens ?? entry.maxTokens ?? 16_384,
      };
    });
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

      const { stored, tools, activeToolNames } = convertTranscriptToStoredMessages(
        context.messages,
        options.resolveToolParameters
          ? (toolName) =>
              options.resolveToolParameters?.({
                ...(streamOptions?.sessionId ? { sessionId: streamOptions.sessionId } : {}),
                toolName,
              })
          : undefined,
      );
      const slot = resolveSlot(model.id, entries);
      const reasoningOpt = streamOptions && "reasoning" in streamOptions ? streamOptions.reasoning : undefined;
      const think = reasoningOpt !== undefined && reasoningOpt !== "off" && reasoningOpt !== "minimal";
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
          const callName = activeToolNames.has(rawName)
            ? rawName
            : activeToolNames.has(`pol_${rawName}`)
              ? `pol_${rawName}`
              : rawName.startsWith("pol_") && activeToolNames.has(rawName.slice(4))
                ? rawName.slice(4)
                : rawName;
          const rawArgStr = typeof fnObj?.arguments === "string" ? fnObj.arguments : "{}";
          const contentIndex = finalBlocks.length;
          const parsedArgs = parseToolCallArgs(rawArgStr) as ToolCall["arguments"];
          const toolBlock: ToolCall = {
            type: "toolCall",
            id: callId,
            name: callName,
            arguments: parsedArgs,
          };
          finalBlocks.push({ type: "toolCall", id: callId, name: callName, arguments: {} });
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
