import { type LiveFields, readLive } from "@pol/boot/config";
import type { MeterModel, ModelRequest } from "@pol/srv-demos";
import { type AiBudget, type Meter, type MeterSpec, meterChat, ProviderError, type RoutedChatRequest, runChatAdapter } from "@pol/svc-kit";
import type { WorkLimits } from "./bot-lists.ts";
import type { Config } from "./config.ts";

export function demosMeter(config: Pick<LiveFields<Config>, "tokensPerDay" | "cityTokensPerDay" | "microsPerMillionTokens">): MeterSpec {
  return {
    service: "demos",
    id: "tokens",
    label: "Cloud agent",
    unit: "tokens",
    window: "day",
    perPerson: config.tokensPerDay,
    perCity: config.cityTokensPerDay,
    costMicrosPerUnit: () => readLive(config.microsPerMillionTokens) / 1_000_000,
  };
}

export const agentMeter = demosMeter;

export function payerOf(city: string, { ownerId, askerId }: { readonly ownerId: string; readonly askerId: string }): string {
  return ownerId === city ? city : askerId;
}

type Block = Exclude<ModelRequest["context"]["messages"][number]["content"], string>[number];

function isImage(block: Block): block is Extract<Block, { type: "image" }> {
  return block.type === "image";
}

function asChat({ messages, systemPrompt, tools }: ModelRequest["context"]): RoutedChatRequest {
  return {
    messages: messages.map((message) => {
      const pictures = typeof message.content === "string" ? [] : (message.content as readonly Block[]).filter(isImage);
      return {
        role: message.role === "toolResult" ? "tool" : message.role,
        content: JSON.stringify(message, (_key, value) => (pictures.includes(value) ? undefined : value)),
        images: pictures.map(({ mimeType, data }) => `data:${mimeType};base64,${data}`),
      };
    }),
    tools: [systemPrompt, tools],
  };
}

interface Billing {
  readonly city: string;
  readonly meter: Meter;
  readonly ledger: AiBudget | undefined;
  readonly microsPerMillionTokens: () => number;
  readonly limits?: Pick<WorkLimits, "get">;
}

export function billedModels({ city, meter, ledger, microsPerMillionTokens, limits }: Billing): MeterModel {
  return async ({ scope, provider, model, context }, send) => {
    const payer = payerOf(city, scope);
    meter.check(payer);
    const target = { provider: provider === "google" ? "gemini" : provider, model };
    const chat = asChat(context);
    const limit = limits?.get(scope.threadId);
    const billing = ledger && {
      ledger,
      payer,
      service: "demos",
      purpose: "chat",
      task: scope.threadId,
      bot: scope.botId,
      microsPerMillionTokens: microsPerMillionTokens(),
      ...(limit === undefined ? {} : { taskLimitMicros: limit }),
    };
    const sent: { answer?: Awaited<ReturnType<typeof send>> } = {};
    try {
      await runChatAdapter(target, { ...chat, ...(billing ? { billing } : {}) }, async () => {
        const answer = await send();
        sent.answer = answer;
        const { usage, content, stopReason } = answer;
        const cut = stopReason !== "stop" && stopReason !== "toolUse";
        if (usage.totalTokens === 0 && content.length === 0) {
          const refused = /\b4\d\d\b/.exec(answer.errorMessage ?? "");
          if (refused) throw new ProviderError(provider, Number(refused[0]));
          return { tokens: 0, cut };
        }
        const raw = usage.totalTokens > 0 && {
          input_tokens: usage.input,
          output_tokens: usage.output,
          cache_read_input_tokens: usage.cacheRead,
          cache_creation_input_tokens: usage.cacheWrite,
          ...(usage.cost.totalFromProvider ? { cost: usage.cost.total, cost_usd: usage.cost.total } : {}),
        };
        const metered = meterChat(target, chat, JSON.stringify(content), undefined, raw || {});
        meter.add(payer, metered.tokens, ledger ? 0 : undefined);
        return { ...metered, cut };
      });
    } catch (err) {
      if (!sent.answer || !(err instanceof ProviderError)) throw err;
    }
    if (!sent.answer) throw new Error("The model gave no answer.");
    return sent.answer;
  };
}
